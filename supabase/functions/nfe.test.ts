// ============================================================
// Testes LOCAIS do fluxo de consulta/cancelamento de NF-e (sem rede, sem banco).
//   deno test --allow-env --allow-read supabase/functions/nfe.test.ts
// • fetch é substituído por um mock da SysVelox (qualquer outra URL falha);
// • o banco/storage são um "banco em memória" (deps do núcleo);
// • rodar SEM --allow-net prova que nada sai da máquina.
// ============================================================
import nodeAssert from 'node:assert/strict';
// asserts mínimos (sem baixar bibliotecas)
function assert(v: unknown, msg?: string): asserts v { nodeAssert.ok(v, msg); }
const assertEquals = (a: unknown, b: unknown, msg?: string) => nodeAssert.deepStrictEqual(a, b, msg);
const assertMatch = (a: string, re: RegExp) => nodeAssert.match(a, re);
const assertStringIncludes = (a: string, b: string) => nodeAssert.ok(a.includes(b), `"${a}" não contém "${b}"`);
import {
  type DepsNfe, type Nota, type Provedor,
  parseXmlSeguro, parseDataHoraFiscal, validarXmlAutorizacao, validarXmlEventoCancelamento,
  avaliarDataAutorizacao, prazoCancelamento, consultarNota, cancelarNota, executarPlano, planoEmissao,
  interpretarConsultaSysVelox,
} from './nfe-nucleo.ts';

// ---------- ambiente falso + import da Edge Function sem subir servidor ----------
Deno.env.set('SUPABASE_URL', 'http://supabase.invalid');
Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'chave-falsa-de-teste');
Deno.env.set('SYSVELOX_API_KEY', 'sk_test_LOCAL');
Deno.env.set('SYSVELOX_COMPANY_ID', '00000000-0000-0000-0000-000000000000');
Object.defineProperty(Deno, 'serve', { value: () => ({}), configurable: true, writable: true });

// ---------- mock da SysVelox ----------
type Rota = { status: number; json?: unknown; text?: string; erroRede?: boolean };
const sv = {
  doc: {} as Record<string, unknown> | null,
  xml: null as Rota | null,
  pdf: { status: 200, text: '%PDF-1.4 teste' } as Rota,
  cancel: null as Rota | null,
  docErroRede: false,
  chamadas: [] as string[],
};
function resetSv() {
  sv.doc = null; sv.xml = null; sv.cancel = null; sv.docErroRede = false; sv.chamadas = [];
  sv.pdf = { status: 200, text: '%PDF-1.4 teste' };
}
const resp = (r: Rota) => {
  if (r.erroRede) throw new TypeError('network down (mock)');
  return new Response(r.text ?? JSON.stringify(r.json ?? {}), { status: r.status });
};
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  const metodo = (init?.method || 'GET').toUpperCase();
  sv.chamadas.push(`${metodo} ${url.replace('https://api.sysvelox.com', '')}`);
  if (!url.startsWith('https://api.sysvelox.com/')) throw new Error('REDE BLOQUEADA NO TESTE: ' + url);
  const path = url.replace('https://api.sysvelox.com', '');
  if (metodo === 'POST' && path.endsWith('/cancelamento')) return resp(sv.cancel ?? { status: 500, json: {} });
  if (path.endsWith('/xml')) return resp(sv.xml ?? { status: 404, json: { error: { code: 'XML_NOT_AVAILABLE', message: 'XML indisponível' } } });
  if (path.includes('/danfe')) return resp(sv.pdf);
  if (metodo === 'GET' && /^\/v1\/notas\/[^/]+$/.test(path)) {
    if (sv.docErroRede) throw new TypeError('network down (mock)');
    return resp({ status: 200, json: sv.doc });
  }
  return resp({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'rota não mockada' } } });
}) as typeof fetch;

const { __teste } = await import('./nfe.ts');
const { provedorSimulacao, provedorSysVelox } = __teste;

// ---------- fixtures ----------
const CHAVE = '35261112345678000199550030000001231123456780';
const CHAVE_OUTRA = '35261112345678000199550030000009991123456789';
const PROT_AUT = '135260000000001';
const PROT_CANC = '135260000000777';
assertEquals(CHAVE.length, 44);
const NS = 'http://www.portalfiscal.inf.br/nfe';

function xmlAut(o: { chave?: string; prot?: string; dh?: string | null; cStat?: string } = {}) {
  const ch = o.chave ?? CHAVE;
  const dh = o.dh === null ? '' : `<dhRecbto>${o.dh ?? '2026-11-17T09:15:30-03:00'}</dhRecbto>`;
  return `<?xml version="1.0" encoding="UTF-8"?><nfeProc versao="4.00" xmlns="${NS}"><NFe><infNFe Id="NFe${ch}" versao="4.00"><ide><nNF>123</nNF></ide></infNFe><Signature xmlns="http://www.w3.org/2000/09/xmldsig#"><SignatureValue>abc</SignatureValue></Signature></NFe><protNFe versao="4.00"><infProt><tpAmb>2</tpAmb><chNFe>${ch}</chNFe>${dh}<nProt>${o.prot ?? PROT_AUT}</nProt><cStat>${o.cStat ?? '100'}</cStat><xMotivo>Autorizado o uso da NF-e</xMotivo></infProt></protNFe></nfeProc>`;
}
function xmlEvento(o: { chave?: string; retChave?: string; protAut?: string; prot?: string; dh?: string | null; cStat?: string; tp?: string; desc?: string; semRet?: boolean; ns?: string } = {}) {
  const ch = o.chave ?? CHAVE;
  const tp = o.tp ?? '110111';
  const dh = o.dh === null ? '' : `<dhRegEvento>${o.dh ?? '2026-11-17T10:20:00-03:00'}</dhRegEvento>`;
  const ret = o.semRet ? '' : `<retEvento versao="1.00"><infEvento><tpAmb>2</tpAmb><cStat>${o.cStat ?? '135'}</cStat><xMotivo>Evento registrado e vinculado a NF-e</xMotivo><chNFe>${o.retChave ?? ch}</chNFe><tpEvento>${tp}</tpEvento><nSeqEvento>1</nSeqEvento>${dh}<nProt>${o.prot ?? PROT_CANC}</nProt></infEvento></retEvento>`;
  return `<?xml version="1.0" encoding="UTF-8"?><procEventoNFe versao="1.00" xmlns="${o.ns ?? NS}"><evento versao="1.00"><infEvento Id="ID${tp}${ch}01"><tpAmb>2</tpAmb><chNFe>${ch}</chNFe><dhEvento>2026-11-17T10:19:58-03:00</dhEvento><tpEvento>${tp}</tpEvento><nSeqEvento>1</nSeqEvento><detEvento versao="1.00"><descEvento>${o.desc ?? 'Cancelamento'}</descEvento><nProt>${o.protAut ?? PROT_AUT}</nProt><xJust>Cliente desistiu da compra antes</xJust></detEvento></infEvento></evento>${ret}</procEventoNFe>`;
}
const HTML_ERRO = '<!DOCTYPE html><html><body><h1>502 Bad Gateway</h1></body></html>';
const XXE = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><procEventoNFe xmlns="${NS}">&xxe;</procEventoNFe>`;

const AUT_ISO = '2026-11-17T12:15:30.000Z';           // = 09:15:30-03:00
const docSv = (status: string, extra: Record<string, unknown> = {}) =>
  ({ id: 'nf_1', tipo: 'nfe', status, numero: 123, serie: 3, chave_acesso: CHAVE, protocolo: PROT_AUT, simulado: true, ...extra });

// ---------- banco em memória ----------
type Falhas = { arquivo?: boolean; evento?: boolean; updateQuando?: (upd: Record<string, unknown>) => boolean };
function banco(nota: Nota, agoraIso = '2026-11-17T13:30:00.000Z', provedores: Record<string, Provedor> = {}) {
  const notas = new Map<string, Nota>([[nota.id, { ...nota }]]);
  const arquivos = new Map<string, string | Uint8Array>();
  const eventos: { tipo: string; sucesso: boolean | null; mensagem: string; detalhe?: unknown }[] = [];
  const updates: Record<string, unknown>[] = [];
  const falhas: Falhas = {};
  let agora = new Date(agoraIso);
  const deps: DepsNfe = {
    async lerNota(id) { const n = notas.get(id); if (!n) throw new Error('Nota não encontrada.'); return { ...n }; },
    async atualizarNota(id, upd, exigir) {
      if (falhas.updateQuando?.(upd)) throw new Error('falha simulada de gravação');
      const n = notas.get(id)!;
      if (exigir && n.status !== exigir) return false;
      updates.push(upd);
      notas.set(id, { ...n, ...upd });
      return true;
    },
    async salvarArquivo(c, conteudo) { if (falhas.arquivo) throw new Error('storage fora do ar (simulado)'); arquivos.set(c, conteudo); },
    async evento(_id, tipo, sucesso, mensagem, _u, detalhe) { if (falhas.evento) throw new Error('insert falhou (simulado)'); eventos.push({ tipo, sucesso, mensagem, detalhe }); },
    provedor: (nome) => provedores[nome] ?? (nome === 'simulacao' ? provedorSimulacao : provedorSysVelox),
    agora: () => agora,
  };
  return {
    deps, notas, arquivos, eventos, updates, falhas,
    nota: () => notas.get(nota.id)!,
    avancar: (ms: number) => { agora = new Date(agora.getTime() + ms); },
  };
}
const notaSv = (extra: Partial<Nota> = {}): Nota => ({
  id: 'n1', provedor: 'sysvelox', ambiente: 'homologacao', status: 'autorizada', serie: 3, numero: 123,
  chave: CHAVE, protocolo: PROT_AUT, provedor_ref: 'nf_1', data_emissao: '2026-11-17T12:15:00.000Z',
  data_autorizacao: AUT_ISO, xml_path: 'homologacao/2026-11/' + CHAVE + '-nfe.xml', pdf_path: 'homologacao/2026-11/x.pdf',
  xml_cancelamento_path: null, protocolo_cancelamento: null, cancelada_em: null, motivo_cancelamento: null,
  updated_at: '2026-11-17T12:16:00.000Z', simulado: true, ...extra,
});
const posts = () => sv.chamadas.filter((c) => c.startsWith('POST')).length;
const COLUNAS_NOTA = new Set(['status', 'codigo_status', 'motivo', 'updated_at', 'chave', 'protocolo', 'data_autorizacao', 'provedor_ref',
  'numero', 'serie', 'simulado', 'idem_rodada', 'xml_path', 'pdf_path', 'xml_cancelamento_path', 'motivo_cancelamento',
  'protocolo_cancelamento', 'cancelada_em']);

// ============================================================
// A — cancelamento feito fora do ERP é reconciliado
// ============================================================
Deno.test('A: autorizada + provedor cancelled + evento válido → cancelada com protocolo/data oficiais; repetir não duplica', async () => {
  resetSv();
  sv.doc = docSv('cancelled');
  sv.xml = { status: 200, text: xmlEvento() };
  const b = banco(notaSv());
  const r = await consultarNota(b.deps, 'n1', 'teste');
  assert(r.ok);
  const n = b.nota();
  assertEquals(n.status, 'cancelada');
  assertEquals(n.protocolo_cancelamento, PROT_CANC);
  assertEquals(n.protocolo, PROT_AUT);                                  // autorização intacta
  assertEquals(n.cancelada_em, '2026-11-17T13:20:00.000Z');             // dhRegEvento 10:20-03:00
  assertMatch(String(n.xml_cancelamento_path), /-cancelamento\.xml$/);
  assertEquals(n.xml_path, notaSv().xml_path);                          // XML autorizado preservado
  assertStringIncludes(String(b.arquivos.get(n.xml_cancelamento_path)), '<procEventoNFe');
  assertEquals(b.eventos.length, 1);
  assertEquals(b.eventos[0].tipo, 'reconciliacao_cancelamento');
  assertEquals(posts(), 0);                                             // nunca pediu cancelamento
  // repetir: documentação completa → nem consulta o provedor, nada muda
  sv.chamadas = [];
  const r2 = await consultarNota(b.deps, 'n1', 'teste');
  assert(r2.ok);
  assertEquals(sv.chamadas.length, 0);
  assertEquals(b.eventos.length, 1);
  assertEquals(b.nota().status, 'cancelada');
});

Deno.test('A: documentação incompleta é completada numa consulta posterior, sem duplicar nem sobrescrever', async () => {
  resetSv();
  sv.doc = docSv('cancelled');
  sv.xml = { status: 404, json: { error: { code: 'XML_NOT_AVAILABLE', message: 'indisponível' } } };
  const b = banco(notaSv());
  const r1 = await consultarNota(b.deps, 'n1', 't');
  assertEquals(b.nota().status, 'cancelada');
  assertEquals(b.nota().protocolo_cancelamento, null);
  assertEquals(b.nota().cancelada_em, null);                            // nada inventado
  assert((r1 as any).pendencias.some((p: string) => p.includes('Protocolo do cancelamento')));
  assertEquals(b.eventos.length, 1);
  // repetir com o mesmo cenário: não grava nem cria evento novo
  await consultarNota(b.deps, 'n1', 't');
  assertEquals(b.eventos.length, 1);
  // agora o XML do evento aparece
  sv.xml = { status: 200, text: xmlEvento() };
  await consultarNota(b.deps, 'n1', 't');
  assertEquals(b.nota().protocolo_cancelamento, PROT_CANC);
  assertEquals(b.nota().cancelada_em, '2026-11-17T13:20:00.000Z');
  assertEquals(b.eventos.length, 2);
  // um XML diferente depois não sobrescreve o documento válido já arquivado
  const caminho = b.nota().xml_cancelamento_path;
  const conteudo = b.arquivos.get(caminho);
  sv.xml = { status: 200, text: xmlEvento({ prot: '135260000000888' }) };
  b.notas.set('n1', { ...b.nota(), protocolo_cancelamento: PROT_CANC });
  await consultarNota(b.deps, 'n1', 't');                                // completa → nem consulta
  assertEquals(b.arquivos.get(caminho), conteudo);
  assertEquals(b.nota().protocolo_cancelamento, PROT_CANC);
  assertEquals(posts(), 0);
});

// ============================================================
// B — falhas/estados intermediários não confirmam cancelamento
// ============================================================
for (const [nome, prep] of [
  ['erro de rede', () => { sv.docErroRede = true; }],
  ['status desconhecido', () => { sv.doc = docSv('archived_xyz'); }],
  ['provedor ainda processando', () => { sv.doc = docSv('processing'); }],
] as [string, () => void][]) {
  for (const local of ['autorizada', 'cancelando', 'processando']) {
    Deno.test(`B: nota ${local} + ${nome} → nada confirmado, estado mantido`, async () => {
      resetSv(); prep();
      const b = banco(notaSv({ status: local, updated_at: '2026-11-17T12:59:00.000Z', motivo_cancelamento: local === 'cancelando' ? 'justificativa de teste ok' : null }));
      const antes = { ...b.nota() };
      const r = await consultarNota(b.deps, 'n1', 't');
      assert(r.ok);
      assertEquals(b.nota().status, local);
      assertEquals(b.nota().cancelada_em, null);
      assertEquals(b.nota().protocolo_cancelamento, null);
      assertEquals(b.nota().data_autorizacao, antes.data_autorizacao);
      assertEquals(posts(), 0);
      if (local === 'cancelando') assert((r as any).pendencias.some((p: string) => /sem confirmação/i.test(p)));
    });
  }
}

Deno.test('B: processando + provedor cancelled → cancelada (sem reemitir)', async () => {
  resetSv();
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlEvento() };
  const b = banco(notaSv({ status: 'processando', chave: null, protocolo: null, data_autorizacao: null, xml_path: null, pdf_path: null }));
  await consultarNota(b.deps, 'n1', 't');
  assertEquals(b.nota().status, 'cancelada');
  assertEquals(b.nota().chave, CHAVE);
  assertEquals(b.nota().protocolo, PROT_AUT);                // veio do detEvento/nProt do evento validado
  assertEquals(b.nota().protocolo_cancelamento, PROT_CANC);
  assertEquals(posts(), 0);
  assert(!sv.chamadas.some((c) => c.startsWith('POST /v1/nfe')));
});

Deno.test('B: cancelando + provedor ainda autorizada → espera; depois de 5 min volta para autorizada', async () => {
  resetSv();
  sv.doc = docSv('authorized'); sv.xml = { status: 200, text: xmlAut() };
  const b = banco(notaSv({ status: 'cancelando', motivo_cancelamento: 'justificativa qualquer ok', updated_at: '2026-11-17T13:28:00.000Z' }));
  await consultarNota(b.deps, 'n1', 't');
  assertEquals(b.nota().status, 'cancelando');
  b.avancar(5 * 60_000);
  await consultarNota(b.deps, 'n1', 't');
  assertEquals(b.nota().status, 'autorizada');
  assertEquals(b.nota().motivo_cancelamento, null);
  assertEquals(posts(), 0);
});

Deno.test('B: cancelamento efetivado no provedor + falha ao gravar no ERP → recuperado por consulta, sem novo pedido', async () => {
  resetSv();
  sv.doc = docSv('authorized'); sv.xml = { status: 200, text: xmlAut() };
  sv.cancel = { status: 200, json: { id: 'nf_1', status: 'cancelled', cancelado_em: '2026-11-17T10:20:01-03:00' } };
  const b = banco(notaSv());
  b.falhas.updateQuando = (u) => u.status === 'cancelada';
  // o GET /xml depois do cancelamento devolve o evento
  const xmlOriginal = sv.xml;
  let chamadasXml = 0;
  sv.xml = { status: 200, get text() { chamadasXml++; return chamadasXml === 1 ? xmlAut() : xmlEvento(); } } as unknown as Rota;
  const r = await cancelarNota(b.deps, 'n1', 'Cliente desistiu da compra antes', 't');
  assertEquals(r.ok, false);
  assert((r as any).pendente);
  assertStringIncludes(String((r as any).erro), 'CONFIRMADO');
  assertEquals(b.nota().status, 'cancelando');
  assertEquals(posts(), 1);
  // recuperação
  b.falhas.updateQuando = undefined;
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlEvento() };
  await consultarNota(b.deps, 'n1', 't');
  assertEquals(b.nota().status, 'cancelada');
  assertEquals(b.nota().protocolo_cancelamento, PROT_CANC);
  assertEquals(posts(), 1);                                    // nenhum novo POST de cancelamento
  void xmlOriginal;
});

Deno.test('B: POST de cancelamento 502 (transmissão) / 409 / rede → fica cancelando, sem reenvio', async () => {
  for (const c of [
    { status: 502, json: { error: { code: 'CANCELLATION_TRANSMISSION_ERROR', message: 'falha SEFAZ' } } },
    { status: 409, json: { error: { code: 'DOCUMENT_NOT_CANCELLABLE', message: 'não cancelável' } } },
    { status: 0, erroRede: true },
  ] as Rota[]) {
    resetSv();
    sv.doc = docSv('authorized'); sv.xml = { status: 200, text: xmlAut() }; sv.cancel = c;
    const b = banco(notaSv());
    const r = await cancelarNota(b.deps, 'n1', 'Cliente desistiu da compra antes', 't');
    assertEquals(r.ok, false);
    assert((r as any).pendente, JSON.stringify(c));
    assertEquals(b.nota().status, 'cancelando');
    assertEquals(b.nota().cancelada_em, null);
    // segundo clique em cancelar não reenvia
    const r2 = await cancelarNota(b.deps, 'n1', 'Cliente desistiu da compra antes', 't');
    assert((r2 as any).pendente);
    assertEquals(posts(), 1);
  }
});

Deno.test('B: POST recusado (422 CANCELLATION_REJECTED) → volta para autorizada', async () => {
  resetSv();
  sv.doc = docSv('authorized'); sv.xml = { status: 200, text: xmlAut() };
  sv.cancel = { status: 422, json: { error: { code: 'CANCELLATION_REJECTED', message: 'Rejeição 501: prazo' } } };
  const b = banco(notaSv());
  const r = await cancelarNota(b.deps, 'n1', 'Cliente desistiu da compra antes', 't');
  assertEquals(r.ok, false);
  assertEquals(b.nota().status, 'autorizada');
  assertEquals(b.nota().motivo_cancelamento, null);
});

// ============================================================
// C — cancelamento iniciado pelo ERP
// ============================================================
Deno.test('C: ERP cancela → protocolo de autorização intacto, de cancelamento no campo certo, data do evento', async () => {
  resetSv();
  sv.doc = docSv('authorized');
  sv.cancel = { status: 200, json: { id: 'nf_1', status: 'cancelled', cancelado_em: '2026-11-17T10:20:07-03:00' } };
  let n = 0;
  sv.xml = { status: 200, get text() { n++; return n === 1 ? xmlAut() : xmlEvento(); } } as unknown as Rota;
  const b = banco(notaSv());
  const r = await cancelarNota(b.deps, 'n1', '  Cliente   desistiu da compra antes ', 't');
  assert(r.ok, JSON.stringify(r));
  const nt = b.nota();
  assertEquals(nt.status, 'cancelada');
  assertEquals(nt.protocolo, PROT_AUT);
  assertEquals(nt.protocolo_cancelamento, PROT_CANC);
  assertEquals(nt.cancelada_em, '2026-11-17T13:20:00.000Z');   // evento protocolado prevalece sobre cancelado_em
  assertEquals(nt.motivo_cancelamento, 'Cliente desistiu da compra antes');
  assertEquals(nt.xml_path, notaSv().xml_path);
  assertEquals(posts(), 1);
  const ev = b.eventos.find((e) => e.tipo === 'cancelamento')!;
  assertEquals(ev.sucesso, true);
  assertEquals((ev.detalhe as any).protocolo_cancelamento, PROT_CANC);
  assert(!JSON.stringify(b.eventos).includes('sk_test'));      // nada de credencial nos eventos
});

Deno.test('C: provedor confirma sem documento → pendência explícita, nada inventado', async () => {
  resetSv();
  sv.doc = docSv('authorized');
  sv.cancel = { status: 200, json: { id: 'nf_1', status: 'cancelled', cancelado_em: '2026-11-17T10:20:07-03:00' } };
  sv.xml = { status: 200, text: xmlAut() };                     // /xml continua devolvendo a AUTORIZAÇÃO
  const b = banco(notaSv());
  const r = await cancelarNota(b.deps, 'n1', 'Cliente desistiu da compra antes', 't');
  assert(r.ok);
  const nt = b.nota();
  assertEquals(nt.status, 'cancelada');
  assertEquals(nt.protocolo_cancelamento, null);
  assertEquals(nt.xml_cancelamento_path, null);
  assertEquals(nt.cancelada_em, '2026-11-17T13:20:07.000Z');    // data informada pelo provedor (documentada), sinalizada
  const pend = (r as any).pendencias as string[];
  assert(pend.some((p) => p.includes('AUTORIZAÇÃO')));
  assert(pend.some((p) => p.includes('Protocolo do cancelamento')));
  assert(pend.some((p) => p.includes('informada pelo provedor')));
  // sem cancelado_em e sem XML → cancelada_em fica vazia
  resetSv();
  sv.doc = docSv('authorized'); sv.cancel = { status: 200, json: { id: 'nf_1', status: 'cancelled' } };
  sv.xml = { status: 200, text: xmlAut() };
  const b2 = banco(notaSv());
  let k = 0;
  sv.xml = { status: 200, get text() { k++; return k === 1 ? xmlAut() : 'lixo'; } } as unknown as Rota;
  const r2 = await cancelarNota(b2.deps, 'n1', 'Cliente desistiu da compra antes', 't');
  assert(r2.ok);
  assertEquals(b2.nota().cancelada_em, null);
  assertEquals(b2.nota().status, 'cancelada');
});

Deno.test('C: data do evento no futuro (relógio incoerente) não é gravada', async () => {
  resetSv();
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlEvento({ dh: '2026-11-17T11:00:00-03:00' }) };
  const b = banco(notaSv(), '2026-11-17T13:30:00.000Z');          // evento às 14:00Z, agora 13:30Z
  const r = await consultarNota(b.deps, 'n1', 't');
  assertEquals(b.nota().status, 'cancelada');
  assertEquals(b.nota().cancelada_em, null);
  assert((r as any).pendencias.some((p: string) => p.includes('Data/hora oficial do cancelamento')));
});

// ============================================================
// D — validação do XML do evento
// ============================================================
Deno.test('D: só o evento de cancelamento aceito e desta chave é aceito', () => {
  assert(validarXmlEventoCancelamento(xmlEvento(), CHAVE, { protocoloAutorizacao: PROT_AUT }).ok);
  const casos: [string, string][] = [
    ['autorização', xmlAut()],
    ['chave divergente', xmlEvento({ chave: CHAVE_OUTRA })],
    ['chave divergente no retorno', xmlEvento({ retChave: CHAVE_OUTRA })],
    ['outro evento (CC-e 110110)', xmlEvento({ tp: '110110', desc: 'Carta de Correcao' })],
    ['rejeição 573', xmlEvento({ cStat: '573' })],
    ['pedido sem resposta', xmlEvento({ semRet: true })],
    ['malformado', xmlEvento().replace('</retEvento>', '')],
    ['HTML', HTML_ERRO],
    ['XXE', XXE],
    ['namespace errado', xmlEvento({ ns: 'http://exemplo.invalid/nfe' })],
    ['entidade não declarada', xmlEvento().replace('Cliente desistiu', 'Cliente &foo; desistiu')],
    ['protocolo de autorização diferente', xmlEvento({ protAut: '135260000000002' })],
    ['protocolo do evento = autorização', xmlEvento({ prot: PROT_AUT })],
    ['vazio', ''],
  ];
  for (const [nome, xml] of casos) {
    const v = validarXmlEventoCancelamento(xml, CHAVE, { protocoloAutorizacao: PROT_AUT });
    assertEquals(v.ok, false, nome);
  }
  // 155 (homologado fora de prazo) também é aceite
  assert(validarXmlEventoCancelamento(xmlEvento({ cStat: '155' }), CHAVE).ok);
});

Deno.test('D: parser recusa DTD/entidades e não resolve nada externo', () => {
  for (const x of [XXE, `<!DOCTYPE a SYSTEM "http://x.invalid/a.dtd"><a/>`, '<a>&#0;</a>', '<a><b></a></b>', '<a/><b/>', '<a x="1" x="2"/>', '<?php ?><a/>']) {
    let erro = false;
    try { parseXmlSeguro(x); } catch { erro = true; }
    assert(erro, x);
  }
  const r = parseXmlSeguro('<a xmlns="urn:x"><b>&lt;ok&gt; &#233;<![CDATA[<cru>]]></b></a>');
  assertEquals(r.filhos[0].texto, '<ok> é<cru>');
  assertEquals(r.filhos[0].ns, 'urn:x');
});

Deno.test('D: no fluxo, HTML/XML errado não é arquivado como evento e o XML autorizado fica intacto', async () => {
  for (const xml of [HTML_ERRO, xmlAut(), xmlEvento({ cStat: '573' }), XXE, xmlEvento({ chave: CHAVE_OUTRA })]) {
    resetSv();
    sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xml };
    const b = banco(notaSv());
    await consultarNota(b.deps, 'n1', 't');
    assertEquals(b.nota().status, 'cancelada');               // o status fiscal vem do provedor
    assertEquals(b.nota().xml_cancelamento_path, null);         // documento não aceito
    assertEquals(b.nota().protocolo_cancelamento, null);
    assertEquals(b.nota().xml_path, notaSv().xml_path);
    assertEquals(b.arquivos.size, 0);
  }
});

// ============================================================
// E — data real da autorização
// ============================================================
Deno.test('E: datas fiscais com offset', () => {
  assertEquals(parseDataHoraFiscal('2026-11-17T09:15:30-03:00')?.instante, AUT_ISO);
  assertEquals(parseDataHoraFiscal('2026-11-17T12:15:30Z')?.instante, AUT_ISO);
  assertEquals(parseDataHoraFiscal('2026-11-17T12:15:30+00:00')?.instante, AUT_ISO);
  assertEquals(parseDataHoraFiscal('2026-11-17T10:15:30-02:00')?.instante, AUT_ISO);
  assertEquals(parseDataHoraFiscal('2026-11-17T21:45:30+09:30')?.instante, AUT_ISO);
  assertEquals(parseDataHoraFiscal('2026-11-17T09:15:30.250-03:00')?.instante, '2026-11-17T12:15:30.250Z');
  assertEquals(parseDataHoraFiscal('2026-11-17T09:15:30-03:00')?.original, '2026-11-17T09:15:30-03:00');
  for (const x of ['2026-11-17T09:15:30', '2026-13-01T00:00:00-03:00', '2026-02-30T00:00:00-03:00', '2026-11-17T24:00:00-03:00',
    '17/11/2026 09:15', '', null, 123, '2026-11-17T09:15:30-15:00']) {
    assertEquals(parseDataHoraFiscal(x), null, String(x));
  }
});

Deno.test('E: emissão grava dhRecbto; consultas repetidas não renovam a data', async () => {
  resetSv();
  sv.doc = docSv('authorized'); sv.xml = { status: 200, text: xmlAut() };
  const b = banco(notaSv({ status: 'processando', data_autorizacao: null, xml_path: null, pdf_path: null }));
  await consultarNota(b.deps, 'n1', 't');
  assertEquals(b.nota().status, 'autorizada');
  assertEquals(b.nota().data_autorizacao, AUT_ISO);
  assert(b.nota().xml_path && b.nota().pdf_path);
  const eventos = b.eventos.length;
  for (let i = 0; i < 3; i++) { b.avancar(3 * 3600_000); await consultarNota(b.deps, 'n1', 't'); }
  assertEquals(b.nota().data_autorizacao, AUT_ISO);
  assertEquals(b.eventos.length, eventos);
});

Deno.test('E: XML autorizado com data/protocolo não confirmáveis ainda é arquivado; HTML não', async () => {
  for (const [xml, arquiva] of [[xmlAut({ dh: null }), true], [xmlAut({ prot: '999' }), true], [HTML_ERRO, false], [xmlEvento(), false], [xmlAut({ chave: CHAVE_OUTRA }), false]] as [string, boolean][]) {
    resetSv();
    sv.doc = docSv('authorized'); sv.xml = { status: 200, text: xml };
    const b = banco(notaSv({ status: 'processando', data_autorizacao: null, xml_path: null, pdf_path: null }));
    const r = await consultarNota(b.deps, 'n1', 't');
    assertEquals(b.nota().status, 'autorizada');
    assertEquals(b.nota().data_autorizacao, null);                         // nunca agora()
    assertEquals(!!b.nota().xml_path, arquiva, xml.slice(0, 60));
    assert((r as any).pendencias.some((p: string) => /autoriza/i.test(p)));
  }
});

Deno.test('E: prazo — limite de 24h preservado e não reinicia com consultas', () => {
  const ag = new Date(Date.parse(AUT_ISO) + 24 * 3600_000);
  assert(prazoCancelamento(AUT_ISO, ag).permitido);
  assertEquals(prazoCancelamento(AUT_ISO, new Date(ag.getTime() + 1000)).permitido, false);
});

Deno.test('E: correção pontual de registro antigo (data = hora da consulta) e bloqueio após o prazo real', async () => {
  resetSv();
  sv.doc = docSv('authorized'); sv.xml = { status: 200, text: xmlAut() };
  // gravado errado: hora de uma consulta 20h depois da autorização real
  const errada = new Date(Date.parse(AUT_ISO) + 20 * 3600_000).toISOString();
  const b = banco(notaSv({ data_autorizacao: errada }), new Date(Date.parse(AUT_ISO) + 25 * 3600_000).toISOString());
  const r = await cancelarNota(b.deps, 'n1', 'Cliente desistiu da compra antes', 't');
  assertEquals(r.ok, false);
  assertStringIncludes(String((r as any).erro), '24h');
  assertEquals(b.nota().data_autorizacao, AUT_ISO);
  assertEquals(b.nota().status, 'autorizada');
  assertEquals(posts(), 0);
  const ev = b.eventos.find((e) => e.tipo === 'data_autorizacao')!;
  assertEquals((ev.detalhe as any).anterior, errada);
  // a consulta também corrige uma vez só
  const b2 = banco(notaSv({ data_autorizacao: errada }));
  await consultarNota(b2.deps, 'n1', 't');
  await consultarNota(b2.deps, 'n1', 't');
  assertEquals(b2.nota().data_autorizacao, AUT_ISO);
  assertEquals(b2.eventos.filter((e) => e.tipo === 'data_autorizacao').length, 1);
});

Deno.test('E: data ausente / inválida / futura / protocolo divergente → cancelamento não é enviado', async () => {
  for (const [nome, xml] of [
    ['sem dhRecbto', xmlAut({ dh: null })],
    ['dhRecbto inválido', xmlAut({ dh: '2026-11-17 09:15' })],
    ['dhRecbto futuro', xmlAut({ dh: '2026-11-18T09:15:30-03:00' })],
    ['protocolo divergente', xmlAut({ prot: '135269999999999' })],
    ['XML de outra chave', xmlAut({ chave: CHAVE_OUTRA })],
    ['HTML', HTML_ERRO],
  ] as [string, string][]) {
    resetSv();
    sv.doc = docSv('authorized'); sv.xml = { status: 200, text: xml };
    sv.cancel = { status: 200, json: { id: 'nf_1', status: 'cancelled' } };
    const b = banco(notaSv({ data_autorizacao: null }));
    const r = await cancelarNota(b.deps, 'n1', 'Cliente desistiu da compra antes', 't');
    assertEquals(r.ok, false, nome);
    assertEquals(posts(), 0, nome);
    assertEquals(b.nota().status, 'autorizada', nome);
    assertEquals(b.nota().data_autorizacao, null, nome);       // nem agora(), nem data_emissao
  }
  // sem XML nenhum (404)
  resetSv(); sv.doc = docSv('authorized');
  const b = banco(notaSv());
  const r = await cancelarNota(b.deps, 'n1', 'Cliente desistiu da compra antes', 't');
  assertEquals(r.ok, false); assertEquals(posts(), 0);
});

Deno.test('E: avaliarDataAutorizacao', () => {
  const ag = new Date('2026-11-17T13:00:00Z');
  // evento futuro além da tolerância também não vira data de cancelamento (ver camposCancelamento)
  const ev = parseDataHoraFiscal('2026-11-17T09:15:30-03:00');
  assertEquals(avaliarDataAutorizacao(ev, null, ag).acao, 'gravar');
  assertEquals(avaliarDataAutorizacao(ev, AUT_ISO, ag).acao, 'manter');
  assertEquals(avaliarDataAutorizacao(ev, '2026-11-17T12:15:30.400+00:00', ag).acao, 'manter');
  assertEquals(avaliarDataAutorizacao(ev, '2026-11-17T12:59:00Z', ag).acao, 'corrigir');
  assertEquals(avaliarDataAutorizacao(null, AUT_ISO, ag).acao, 'pendente');
  assertEquals(avaliarDataAutorizacao(parseDataHoraFiscal('2026-11-17T13:10:00Z'), null, ag).acao, 'pendente');
});

// ============================================================
// F — falhas de arquivo / gravação / evento
// ============================================================
Deno.test('F: falha ao salvar XML do evento → status fiscal gravado, documento pendente e recuperável', async () => {
  resetSv();
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlEvento() };
  const b = banco(notaSv());
  b.falhas.arquivo = true;
  const r = await consultarNota(b.deps, 'n1', 't');
  assertEquals(b.nota().status, 'cancelada');
  assertEquals(b.nota().protocolo_cancelamento, PROT_CANC);
  assertEquals(b.nota().xml_cancelamento_path, null);
  assert((r as any).pendencias.some((p: string) => p.includes('xml_cancelamento_path')));
  b.falhas.arquivo = false;
  await consultarNota(b.deps, 'n1', 't');
  assertMatch(String(b.nota().xml_cancelamento_path), /-cancelamento\.xml$/);
  assertEquals(posts(), 0);
});

Deno.test('F: falha ao marcar "cancelando" → nada é enviado ao provedor', async () => {
  resetSv();
  sv.doc = docSv('authorized'); sv.xml = { status: 200, text: xmlAut() };
  sv.cancel = { status: 200, json: { id: 'nf_1', status: 'cancelled' } };
  const b = banco(notaSv());
  b.falhas.updateQuando = (u) => u.status === 'cancelando';
  let erro = '';
  try { await cancelarNota(b.deps, 'n1', 'Cliente desistiu da compra antes', 't'); } catch (e) { erro = (e as Error).message; }
  assertStringIncludes(erro, 'falha simulada');
  assertEquals(posts(), 0);
  assertEquals(b.nota().status, 'autorizada');
});

Deno.test('F: falha ao registrar evento não desfaz o estado fiscal confirmado', async () => {
  resetSv();
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlEvento() };
  const b = banco(notaSv());
  b.falhas.evento = true;
  const r = await consultarNota(b.deps, 'n1', 't');
  assert(r.ok);
  assertEquals(b.nota().status, 'cancelada');
  assert(((r as any).avisos as string[]).some((a) => a.includes('auditoria')));
});

Deno.test('F: falha ao persistir a reconciliação → nada parcial, nova consulta conclui', async () => {
  resetSv();
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlEvento() };
  const b = banco(notaSv());
  b.falhas.updateQuando = () => true;
  const r = await consultarNota(b.deps, 'n1', 't');
  assertEquals(r.ok, false);
  assertEquals(b.nota().status, 'autorizada');
  b.falhas.updateQuando = undefined;
  await consultarNota(b.deps, 'n1', 't');
  assertEquals(b.nota().status, 'cancelada');
  assertEquals(posts(), 0);
});

// ============================================================
// G — regressão
// ============================================================
Deno.test('G: simulação continua marcada SEM VALOR FISCAL e cancela pelo mesmo validador', async () => {
  const dados = {
    emitente: { cnpj: '12345678000199', uf: 'SP', razao_social: 'X', logradouro: 'R', numero: '1', bairro: 'B', codigo_municipio: '3543402', municipio: 'Ribeirão Preto', cep: '14000000', ie: '1', crt: 1 },
    destinatario: { documento: '12345678909', nome: 'Fulano', indicador_ie: 9 }, itens: [], totais: { produtos: 1, frete: 0, desconto: 0, total: 1 },
    transporte: { modalidade_frete: 9 }, pagamento: { forma: 'pix', valor: 1 }, natureza_operacao: 'Venda', destino: 1, consumidor_final: 1, indicador_presenca: 2,
  };
  const r = await provedorSimulacao.emitir({ id: 's1', serie: 3, numero: 7, dados });
  assertStringIncludes(String(r.xml), 'SEM VALOR FISCAL');
  const b = banco({ id: 's1', provedor: 'simulacao', ambiente: 'simulacao', status: 'processando', serie: 3, numero: 7, data_emissao: new Date().toISOString(), cnpj_emitente: '12345678000199' },
    new Date().toISOString());
  await executarPlano(b.deps, b.nota(), planoEmissao(b.nota(), r, new Date()), 't');
  assertEquals(b.nota().status, 'autorizada');
  assert(b.nota().data_autorizacao);
  resetSv();
  const c = await cancelarNota(b.deps, 's1', 'Teste de simulação do ERP ok', 't');
  assert(c.ok, JSON.stringify(c));
  assertEquals(b.nota().status, 'cancelada');
  assertMatch(String(b.nota().protocolo_cancelamento), /^SIMCANC\d+$/);
  assertStringIncludes(String(b.arquivos.get(b.nota().xml_cancelamento_path)), 'SEM VALOR FISCAL');
  assertEquals(sv.chamadas.length, 0);                                        // simulação não sai do ERP
  // consulta de simulação autorizada não muda nada
  const b2 = banco({ ...b.nota(), status: 'autorizada', protocolo_cancelamento: null, cancelada_em: null, xml_cancelamento_path: null });
  await consultarNota(b2.deps, 's1', 't');
  assertEquals(b2.nota().status, 'autorizada');
  assertEquals(b2.updates.length, 0);
});

Deno.test('G: trava de chave de produção continua — cancelar com sk_live não envia nada', async () => {
  resetSv();
  sv.doc = docSv('authorized'); sv.xml = { status: 200, text: xmlAut() };
  const b = banco(notaSv());
  Deno.env.set('SYSVELOX_API_KEY', 'sk_live_PROIBIDA');
  try {
    const r = await cancelarNota(b.deps, 'n1', 'Cliente desistiu da compra antes', 't');
    assertEquals(r.ok, false);
    assertEquals(posts(), 0);
    assertEquals(b.nota().status, 'autorizada');
  } finally { Deno.env.set('SYSVELOX_API_KEY', 'sk_test_LOCAL'); }
});

Deno.test('G: núcleo só grava colunas de notas_fiscais (nada de estoque/pedido/financeiro)', async () => {
  resetSv();
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlEvento() };
  const b = banco(notaSv({ data_autorizacao: '2026-11-17T12:50:00Z' }));
  await consultarNota(b.deps, 'n1', 't');
  for (const u of b.updates) for (const k of Object.keys(u)) assert(COLUNAS_NOTA.has(k), k);
  assert(sv.chamadas.every((c) => c.startsWith('GET /v1/notas/')), sv.chamadas.join(','));
});

Deno.test('G: tradução de status da SysVelox sem regressão (authorized/rejected/error/processando)', () => {
  const nota = notaSv({ status: 'processando', chave: null, protocolo: null });
  assertEquals(interpretarConsultaSysVelox(docSv('rejected', { rejeicao: { codigo: 539, motivo: 'dup' } }), {}, nota).status, 'rejeitada');
  assertEquals(interpretarConsultaSysVelox(docSv('error'), {}, nota).status, 'processando');
  assertEquals(interpretarConsultaSysVelox(docSv('processando'), {}, nota).status, 'processando');
  const a = interpretarConsultaSysVelox(docSv('authorized'), { xml: xmlAut() }, nota);
  assertEquals(a.status, 'autorizada');
  assertEquals(a.data_autorizacao, AUT_ISO);
  assertEquals(interpretarConsultaSysVelox(docSv('authorized'), {}, nota).data_autorizacao, undefined); // nunca "agora"
  assertEquals(interpretarConsultaSysVelox(docSv('authorized', { chave_acesso: CHAVE_OUTRA }), {}, notaSv()).status, 'indeterminado');
});
