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
  interpretarConsultaSysVelox, validarUrlXmlEvento, buscarEventoCancelamento,
} from './nfe-nucleo.ts';

// ---------- ambiente falso + import da Edge Function sem subir servidor ----------
Deno.env.set('SUPABASE_URL', 'http://supabase.invalid');
Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'chave-falsa-de-teste');
Deno.env.set('SYSVELOX_API_KEY', 'sk_test_LOCAL');
Deno.env.set('SYSVELOX_COMPANY_ID', '00000000-0000-0000-0000-000000000000');
Object.defineProperty(Deno, 'serve', { value: () => ({}), configurable: true, writable: true });

// ---------- mock da SysVelox ----------
// • GET /v1/notas/{id}            → sv.doc
// • GET /v1/notas/{id}/xml        → sv.xml (XML AUTORIZADO; não muda depois do cancelamento)
// • GET /v1/notas/{id}/eventos    → sv.eventos (lista com xml_url)
// • qualquer caminho em sv.rotas  → resposta daquele caminho (ex.: XML de um evento)
// • redirect: se o código NÃO pedir redirect 'manual', o mock segue o Location como um
//   cliente ingênuo (e registra os headers) — assim um "seguir redirect" seria detectado.
// • Toda requisição é registrada com host e Authorization; fora de api.sysvelox.com a rede é bloqueada.
type Rota = { status: number; json?: unknown; text?: string; erroRede?: boolean; location?: string };
type Req = { metodo: string; url: string; host: string; auth: string | null; redirect: string };
const SV = 'https://api.sysvelox.com';
const sv = {
  doc: {} as Record<string, unknown> | null,
  xml: null as Rota | null,
  pdf: { status: 200, text: '%PDF-1.4 teste' } as Rota,
  cancel: null as Rota | null,
  eventos: null as Rota | null,
  rotas: {} as Record<string, Rota>,
  docErroRede: false,
  chamadas: [] as string[],
  reqs: [] as Req[],
};
function resetSv() {
  sv.doc = null; sv.xml = null; sv.cancel = null; sv.eventos = null; sv.rotas = {}; sv.docErroRede = false;
  sv.chamadas = []; sv.reqs = [];
  sv.pdf = { status: 200, text: '%PDF-1.4 teste' };
}
const resp = (r: Rota) => {
  if (r.erroRede) throw new TypeError('network down (mock)');
  const h = new Headers(); if (r.location) h.set('Location', r.location);
  return new Response(r.text ?? JSON.stringify(r.json ?? {}), { status: r.status, headers: h });
};
const URL_EVENTO = `${SV}/v1/notas/nf_1/eventos/ev_canc/xml`;      // caminho só do MOCK; o código não o monta
// lista de eventos com um item de cancelamento cujo xml_url aponta para a origem da API
function comEvento(xml = xmlEvento(), extra: Record<string, unknown>[] = []) {
  sv.eventos = { status: 200, json: [...extra, { xml_url: URL_EVENTO }] };
  sv.rotas['/v1/notas/nf_1/eventos/ev_canc/xml'] = { status: 200, text: xml };
}
async function mockFetch(input: RequestInfo | URL, init?: RequestInit, saltos = 0): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  const metodo = (init?.method || 'GET').toUpperCase();
  const h = new Headers(init?.headers);
  let host = '?'; try { host = new URL(url).host; } catch { /* */ }
  sv.reqs.push({ metodo, url, host, auth: h.get('Authorization'), redirect: init?.redirect ?? 'follow' });
  sv.chamadas.push(`${metodo} ${url.replace(SV, '')}`);
  if (!url.startsWith(SV + '/')) throw new Error('REDE BLOQUEADA NO TESTE: ' + url);
  const path = url.replace(SV, '');
  let r: Rota;
  if (sv.rotas[path]) r = sv.rotas[path];
  else if (metodo === 'POST' && path.endsWith('/cancelamento')) r = sv.cancel ?? { status: 500, json: {} };
  else if (/^\/v1\/notas\/[^/]+\/eventos$/.test(path)) r = sv.eventos ?? { status: 404, json: { error: { code: 'NOT_FOUND', message: 'sem eventos' } } };
  else if (/^\/v1\/notas\/[^/]+\/xml$/.test(path)) r = sv.xml ?? { status: 404, json: { error: { code: 'XML_NOT_AVAILABLE', message: 'XML indisponível' } } };
  else if (path.includes('/danfe')) r = sv.pdf;
  else if (metodo === 'GET' && /^\/v1\/notas\/[^/]+$/.test(path)) {
    if (sv.docErroRede) throw new TypeError('network down (mock)');
    r = { status: 200, json: sv.doc };
  } else r = { status: 404, json: { error: { code: 'NOT_FOUND', message: 'rota não mockada' } } };
  if (r.status >= 300 && r.status < 400 && r.location && (init?.redirect ?? 'follow') !== 'manual' && saltos < 3) {
    return mockFetch(new URL(r.location, url).toString(), init, saltos + 1);   // cliente ingênuo: reenviaria os headers
  }
  return resp(r);
}
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => mockFetch(input, init)) as typeof fetch;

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
  sv.xml = { status: 200, text: xmlAut() };          // /xml = autorização original
  comEvento();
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
  sv.xml = { status: 200, text: xmlAut() };
  sv.eventos = { status: 200, json: [] };            // evento ainda indisponível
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
  // agora o XML do evento aparece na lista
  comEvento();
  await consultarNota(b.deps, 'n1', 't');
  assertEquals(b.nota().protocolo_cancelamento, PROT_CANC);
  assertEquals(b.nota().cancelada_em, '2026-11-17T13:20:00.000Z');
  assertEquals(b.eventos.length, 2);
  // um XML diferente depois não sobrescreve o documento válido já arquivado
  const caminho = b.nota().xml_cancelamento_path;
  const conteudo = b.arquivos.get(caminho);
  comEvento(xmlEvento({ prot: '135260000000888' }));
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
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlAut() }; comEvento();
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
  comEvento();                                       // o evento está na lista de eventos
  const r = await cancelarNota(b.deps, 'n1', 'Cliente desistiu da compra antes', 't');
  assertEquals(r.ok, false);
  assert((r as any).pendente);
  assertStringIncludes(String((r as any).erro), 'CONFIRMADO');
  assertEquals(b.nota().status, 'cancelando');
  assertEquals(posts(), 1);
  // recuperação
  b.falhas.updateQuando = undefined;
  sv.doc = docSv('cancelled');
  await consultarNota(b.deps, 'n1', 't');
  assertEquals(b.nota().status, 'cancelada');
  assertEquals(b.nota().protocolo_cancelamento, PROT_CANC);
  assertEquals(posts(), 1);                                    // nenhum novo POST de cancelamento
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
  sv.xml = { status: 200, text: xmlAut() };
  comEvento();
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
  sv.xml = { status: 200, text: xmlAut() };
  sv.eventos = { status: 200, json: [] };                       // lista sem o evento → pendência
  const b = banco(notaSv());
  const r = await cancelarNota(b.deps, 'n1', 'Cliente desistiu da compra antes', 't');
  assert(r.ok);
  const nt = b.nota();
  assertEquals(nt.status, 'cancelada');
  assertEquals(nt.protocolo_cancelamento, null);
  assertEquals(nt.xml_cancelamento_path, null);
  assertEquals(nt.cancelada_em, '2026-11-17T13:20:07.000Z');    // data informada pelo provedor (documentada), sinalizada
  const pend = (r as any).pendencias as string[];
  assert(pend.some((p) => p.includes('Lista de eventos sem itens')));
  assert(pend.some((p) => p.includes('Protocolo do cancelamento')));
  assert(pend.some((p) => p.includes('informada pelo provedor')));
  // sem cancelado_em e sem XML → cancelada_em fica vazia
  resetSv();
  sv.doc = docSv('authorized'); sv.cancel = { status: 200, json: { id: 'nf_1', status: 'cancelled' } };
  sv.xml = { status: 200, text: xmlAut() };
  const b2 = banco(notaSv());
  comEvento('lixo');                                            // evento com conteúdo inválido
  const r2 = await cancelarNota(b2.deps, 'n1', 'Cliente desistiu da compra antes', 't');
  assert(r2.ok);
  assertEquals(b2.nota().cancelada_em, null);
  assertEquals(b2.nota().status, 'cancelada');
});

Deno.test('C: data do evento no futuro (relógio incoerente) não é gravada', async () => {
  resetSv();
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlAut() }; comEvento(xmlEvento({ dh: '2026-11-17T11:00:00-03:00' }));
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
    sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlAut() }; comEvento(xml);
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
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlAut() }; comEvento();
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
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlAut() }; comEvento();
  const b = banco(notaSv());
  b.falhas.evento = true;
  const r = await consultarNota(b.deps, 'n1', 't');
  assert(r.ok);
  assertEquals(b.nota().status, 'cancelada');
  assert(((r as any).avisos as string[]).some((a) => a.includes('auditoria')));
});

Deno.test('F: falha ao persistir a reconciliação → nada parcial, nova consulta conclui', async () => {
  resetSv();
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlAut() }; comEvento();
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
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlAut() }; comEvento();
  const b = banco(notaSv({ data_autorizacao: '2026-11-17T12:50:00Z' }));
  await consultarNota(b.deps, 'n1', 't');
  for (const u of b.updates) for (const k of Object.keys(u)) assert(COLUNAS_NOTA.has(k), k);
  assert(sv.chamadas.every((c) => c.startsWith('GET /v1/notas/')), sv.chamadas.join(','));
  assert(!sv.chamadas.some((c) => c.startsWith('POST')));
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

// ============================================================
// Lote 15 (evento) — XML do evento pela lista GET /v1/notas/{id}/eventos
// ============================================================
const sóOrigemApi = () => {
  for (const r of sv.reqs) {
    assertEquals(r.host, 'api.sysvelox.com', 'requisição fora da origem: ' + r.url);
    assert(r.auth === null || r.url.startsWith(SV + '/'), 'Authorization fora da origem');
  }
};

Deno.test('Evento: cancelamento confirmado → lista eventos → baixa XML do evento → valida → grava protocolo/data e arquiva', async () => {
  resetSv();
  sv.doc = docSv('authorized'); sv.xml = { status: 200, text: xmlAut() };
  sv.cancel = { status: 200, json: { id: 'nf_1', status: 'cancelled', cancelado_em: '2026-11-17T10:20:07-03:00' } };
  comEvento();
  const b = banco(notaSv());
  const r = await cancelarNota(b.deps, 'n1', 'Cliente desistiu da compra antes', 't');
  assert(r.ok, JSON.stringify(r));
  const n = b.nota();
  assertEquals(n.protocolo_cancelamento, PROT_CANC);                 // retEvento/infEvento/nProt
  assertEquals(n.cancelada_em, '2026-11-17T13:20:00.000Z');          // retEvento/infEvento/dhRegEvento (não o cancelado_em)
  assertEquals(n.protocolo, PROT_AUT);
  assertStringIncludes(String(b.arquivos.get(n.xml_cancelamento_path)), '<procEventoNFe');
  // sequência: /xml só ANTES do POST (data da autorização); depois do POST, só a lista e o XML do evento
  const iPost = sv.chamadas.findIndex((c) => c.startsWith('POST'));
  const depois = sv.chamadas.slice(iPost + 1);
  assertEquals(depois, ['GET /v1/notas/nf_1/eventos', 'GET /v1/notas/nf_1/eventos/ev_canc/xml']);
  for (const q of sv.reqs.filter((q) => q.url.includes('/eventos'))) assertEquals(q.redirect, 'manual');
  sóOrigemApi();
});

Deno.test('Evento: escolha pelo conteúdo — "tipo" na lista só ordena, nunca prova', async () => {
  resetSv();
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlAut() };
  // item rotulado "cancelamento" mas com XML de CC-e; o cancelamento real vem sem rótulo
  sv.eventos = { status: 200, json: [
    { tipo: 'cancelamento', xml_url: `${SV}/v1/x/rotulado.xml` },
    { tipo: 'carta_correcao', xml_url: `${SV}/v1/x/cce.xml` },
    { xml_url: `${SV}/v1/x/real.xml` },
  ] };
  sv.rotas['/v1/x/rotulado.xml'] = { status: 200, text: xmlEvento({ tp: '110110', desc: 'Carta de Correcao' }) };
  sv.rotas['/v1/x/cce.xml'] = { status: 200, text: xmlEvento({ tp: '110110', desc: 'Carta de Correcao' }) };
  sv.rotas['/v1/x/real.xml'] = { status: 200, text: xmlEvento() };
  const b = banco(notaSv());
  await consultarNota(b.deps, 'n1', 't');
  assertEquals(b.nota().protocolo_cancelamento, PROT_CANC);
  const baixados = sv.chamadas.filter((c) => c.startsWith('GET /v1/x/'));
  assertEquals(baixados[0], 'GET /v1/x/rotulado.xml');            // o rótulo só puxou para a frente
  assertEquals(baixados.at(-1), 'GET /v1/x/real.xml');
  // ordem: item com rótulo de cancelamento é tentado primeiro mesmo estando depois
  resetSv();
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlAut() };
  sv.eventos = { status: 200, json: { qualquer_nome: [
    { tipo: 'carta_correcao', xml_url: `${SV}/v1/x/cce.xml` }, { tipo: '110111', xml_url: `${SV}/v1/x/real.xml` }] } };
  sv.rotas['/v1/x/cce.xml'] = { status: 200, text: xmlEvento({ tp: '110110', desc: 'Carta de Correcao' }) };
  sv.rotas['/v1/x/real.xml'] = { status: 200, text: xmlEvento() };
  const b2 = banco(notaSv());
  await consultarNota(b2.deps, 'n1', 't');
  assertEquals(b2.nota().protocolo_cancelamento, PROT_CANC);
  assert(!sv.chamadas.includes('GET /v1/x/cce.xml'));             // achou o válido antes
});

Deno.test('Evento: xml_url — origem exata, esquemas, portas, userinfo, IPs e rede interna', () => {
  const ok = ['https://api.sysvelox.com/v1/notas/a/eventos/b/xml', 'https://API.SYSVELOX.COM/v1/x', 'https://api.sysvelox.com:443/v1/x', '/v1/notas/a/eventos/b/xml'];
  for (const u of ok) { const v = validarUrlXmlEvento(u); assert(v.ok, u); if (v.ok) assertEquals(v.url.origin, 'https://api.sysvelox.com'); }
  const recusadas = [
    'http://api.sysvelox.com/v1/x', 'ftp://api.sysvelox.com/x', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/xml,<a/>',
    'https://api.sysvelox.com:8443/v1/x', 'https://user@api.sysvelox.com/v1/x', 'https://user:senha@api.sysvelox.com/v1/x',
    'https://api.sysvelox.com@evil.com/v1/x',
    'https://127.0.0.1/x', 'https://localhost/x', 'https://api.localhost/x', 'https://10.0.0.5/x', 'https://172.16.0.1/x', 'https://172.31.255.1/x',
    'https://192.168.1.10/x', 'https://169.254.169.254/latest/meta-data', 'https://[::1]/x', 'https://[fd00::1]/x',
    'https://0x7f.0.0.1/x', 'https://2130706433/x', 'https://intranet/x', '//evil.com/x', '', null, 42, 'não é url',
  ];
  for (const u of recusadas) {
    const v = validarUrlXmlEvento(u);
    assertEquals(v.ok, false, String(u));
  }
  for (const u of ['https://api.sysvelox.com.evil.com/v1/x', 'https://evil-api.sysvelox.com/x', 'https://sysvelox.com/x', 'https://api.sysvelox.com./x',
    'https://storage.googleapis.com/bucket/ev.xml?X-Goog-Signature=SEGREDO', 'https://s3.amazonaws.com/b/ev.xml?sig=SEGREDO']) {
    const v = validarUrlXmlEvento(u);
    assertEquals(v.ok, false, u);
    if (!v.ok) {
      assertEquals(v.tipo, 'host_nao_verificado', u);
      assertStringIncludes(v.motivo, 'host não verificado');
      assert(!v.motivo.includes('SEGREDO'), 'token da URL não pode ir para a mensagem');
    }
  }
});

Deno.test('Evento: xml_url fora da origem → pendência, nenhum download, nenhuma chave enviada', async () => {
  resetSv();
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlAut() };
  sv.eventos = { status: 200, json: [
    { xml_url: 'http://api.sysvelox.com/v1/x/ev.xml' },
    { xml_url: 'https://api.sysvelox.com.evil.com/v1/x/ev.xml' },
    { xml_url: 'https://api.sysvelox.com:8443/v1/x/ev.xml' },
    { xml_url: 'https://usuario@api.sysvelox.com/v1/x/ev.xml' },
    { xml_url: 'https://169.254.169.254/latest/meta-data' },
    { xml_url: 'https://storage.googleapis.com/b/ev.xml?sig=SEGREDO' },
  ] };
  const b = banco(notaSv());
  const r = await consultarNota(b.deps, 'n1', 't');
  assertEquals(b.nota().status, 'cancelada');                     // status fiscal vem do GET
  assertEquals(b.nota().protocolo_cancelamento, null);            // nada inventado
  assertEquals(b.nota().xml_cancelamento_path, null);
  const pend = ((r as any).pendencias as string[]).join(' | ');
  assertStringIncludes(pend, 'host não verificado');
  assertStringIncludes(pend, 'storage.googleapis.com');
  assert(!pend.includes('SEGREDO'));
  assertEquals(sv.chamadas.filter((c) => c.includes('ev.xml') || c.includes('meta-data')).length, 0);
  sóOrigemApi();
});

Deno.test('Evento: resposta 3xx não é seguida (nem a lista, nem o XML) → pendência', async () => {
  resetSv();
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlAut() };
  comEvento();
  sv.rotas['/v1/notas/nf_1/eventos/ev_canc/xml'] = { status: 302, location: 'https://evil.com/roubar', text: '' };
  const b = banco(notaSv());
  const r = await consultarNota(b.deps, 'n1', 't');
  assertEquals(b.nota().protocolo_cancelamento, null);
  assertStringIncludes(((r as any).pendencias as string[]).join(' '), 'redirecionamento (HTTP 302) não seguido');
  assert(!sv.reqs.some((q) => q.host === 'evil.com'), 'seguiu o redirect');
  sóOrigemApi();
  // a própria lista redirecionando
  resetSv();
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlAut() };
  sv.eventos = { status: 307, location: 'https://evil.com/lista', text: '' };
  const b2 = banco(notaSv());
  const r2 = await consultarNota(b2.deps, 'n1', 't');
  assertStringIncludes(((r2 as any).pendencias as string[]).join(' '), 'Lista de eventos indisponível: redirecionamento (HTTP 307)');
  assert(!sv.reqs.some((q) => q.host === 'evil.com'));
  sóOrigemApi();
});

Deno.test('Evento: lista sem xml_url → pendência com o formato real, rota /eventos/{id}/xml não é inferida', async () => {
  resetSv();
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlAut() };
  sv.eventos = { status: 200, json: [{ id: 'ev_canc', tipo: 'cancelamento', criado_em: '2026-11-17T10:20:00-03:00' }] };
  sv.rotas['/v1/notas/nf_1/eventos/ev_canc/xml'] = { status: 200, text: xmlEvento() };   // existe, mas não pode ser "adivinhada"
  const b = banco(notaSv());
  const r = await consultarNota(b.deps, 'n1', 't');
  assertEquals(b.nota().protocolo_cancelamento, null);
  const pend = ((r as any).pendencias as string[]).join(' ');
  assertStringIncludes(pend, 'não traz xml_url');
  assertStringIncludes(pend, 'campos do item: id:string, tipo:string, criado_em:string');
  assert(!pend.includes('ev_canc'), 'valores não vão para a mensagem, só nomes de campos');
  assert(!sv.chamadas.includes('GET /v1/notas/nf_1/eventos/ev_canc/xml'));
});

Deno.test('Evento: indisponível (lista vazia, 404, 500, rede) → pendência explícita, nada inventado, sem novo POST', async () => {
  for (const ev of [
    { status: 200, json: [] }, { status: 404, json: { error: { code: 'NOT_FOUND', message: 'x' } } },
    { status: 500, json: {} }, { status: 0, erroRede: true },
  ] as Rota[]) {
    resetSv();
    sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlAut() }; sv.eventos = ev;
    const b = banco(notaSv());
    const r = await consultarNota(b.deps, 'n1', 't');
    assertEquals(b.nota().status, 'cancelada', JSON.stringify(ev));
    assertEquals(b.nota().protocolo_cancelamento, null);
    assertEquals(b.nota().cancelada_em, null);
    assertEquals(b.nota().xml_cancelamento_path, null);
    assert(((r as any).pendencias as string[]).some((p) => /evento/i.test(p)));
    assertEquals(posts(), 0);
  }
});

Deno.test('Evento: protocolo do evento fora de 15 dígitos (ex.: formato não confirmado do sandbox) → recusado, regra não afrouxa', async () => {
  for (const prot of ['99926000000077', '9992600000007777', 'SIMCANC123', '']) {
    resetSv();
    sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlAut() }; comEvento(xmlEvento({ prot }));
    const b = banco(notaSv());
    const r = await consultarNota(b.deps, 'n1', 't');
    assertEquals(b.nota().protocolo_cancelamento, null, prot);
    assertEquals(b.nota().xml_cancelamento_path, null, prot);
    assertStringIncludes(((r as any).pendencias as string[]).join(' '), 'Protocolo do evento ausente ou fora do formato');
  }
  // protocolo de sandbox com 15 dígitos (prefixo 999) é aceito
  resetSv();
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlAut() }; comEvento(xmlEvento({ prot: '999260000000777' }));
  const b = banco(notaSv());
  await consultarNota(b.deps, 'n1', 't');
  assertEquals(b.nota().protocolo_cancelamento, '999260000000777');
});

Deno.test('Evento: /xml depois do cancelamento continua sendo a autorização — só alimenta data_autorizacao', async () => {
  resetSv();
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlAut() }; sv.eventos = { status: 200, json: [] };
  const errada = '2026-11-17T12:59:00.000Z';
  const b = banco(notaSv({ data_autorizacao: errada }));
  await consultarNota(b.deps, 'n1', 't');
  assertEquals(b.nota().data_autorizacao, AUT_ISO);              // evidência da autorização
  assertEquals(b.nota().xml_cancelamento_path, null);             // a autorização nunca vira evento
  assertEquals(b.nota().xml_path, notaSv().xml_path);
});

Deno.test('Evento: buscarEventoCancelamento limita tentativas e não baixa nada sem URL válida', async () => {
  const baixados: string[] = [];
  const lista = Array.from({ length: 15 }, (_, i) => ({ xml_url: `${SV}/v1/x/${i}.xml` }));
  const r = await buscarEventoCancelamento(lista, async (u) => { baixados.push(u.pathname); return 'lixo'; }, CHAVE, PROT_AUT);
  assertEquals(baixados.length, 10);
  assertStringIncludes(String(r.falha_documento), 'só os 10 primeiros de 15');
  const r2 = await buscarEventoCancelamento('texto', async () => { throw new Error('não deveria baixar'); }, CHAVE, PROT_AUT);
  assertStringIncludes(String(r2.falha_documento), 'formato recebido: string');
});

Deno.test('Evento: evento que cita OUTRO protocolo de autorização é recusado (também quando o ERP não tem o protocolo e ele vem do /xml)', async () => {
  for (const protocoloLocal of [PROT_AUT, null]) {
    resetSv();
    sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlAut() };
    comEvento(xmlEvento({ protAut: '135260000000002' }));
    const b = banco(notaSv({ protocolo: protocoloLocal }));
    const r = await consultarNota(b.deps, 'n1', 't');
    assertEquals(b.nota().protocolo_cancelamento, null, String(protocoloLocal));
    assertEquals(b.nota().xml_cancelamento_path, null);
    assertStringIncludes(((r as any).pendencias as string[]).join(' '), 'Protocolo de autorização citado no evento diferente');
  }
});

// ============================================================
// Lote 17 — layout simplificado do evento no SANDBOX da SysVelox (só com chave sk_test_)
// ============================================================
// XML REAL capturado pelo [DIAG-LOTE17] em 28/11/2026 (nota nº 2, série 3, sandbox), byte a byte.
// O nProt sob evento/infEvento é o protocolo de AUTORIZAÇÃO da nota (999780245199298);
// o retEvento NÃO traz nProt.
const CHAVE_REAL = '35261161352525000180550030000000021726391673';
const PROT_AUT_REAL = '999780245199298';
const XML_SANDBOX_REAL = '<procEventoNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00"><evento versao="1.00"><infEvento><chNFe>35261161352525000180550030000000021726391673</chNFe><tpEvento>110111</tpEvento><descEvento>Cancelamento</descEvento><nProt>999780245199298</nProt><xJust>teste simples de cancel</xJust></infEvento></evento><retEvento versao="1.00"><infEvento><cStat>135</cStat><xMotivo>Evento registrado e vinculado a NF-e (SANDBOX - SEM VALOR FISCAL)</xMotivo><chNFe>35261161352525000180550030000000021726391673</chNFe><dhRegEvento>2026-11-26T21:05:13-03:00</dhRegEvento></infEvento></retEvento></procEventoNFe>';

// mesmo formato do real, parametrizável (fixtures CHAVE / PROT_AUT)
function xmlEventoSandbox(o: { chave?: string; retChave?: string; protAut?: string; retProt?: string; dh?: string | null; cStat?: string; tp?: string; desc?: string; semRet?: boolean; ns?: string } = {}) {
  const ch = o.chave ?? CHAVE;
  const dh = o.dh === null ? '' : `<dhRegEvento>${o.dh ?? '2026-11-17T10:20:00-03:00'}</dhRegEvento>`;
  const retProt = o.retProt === undefined ? '' : `<nProt>${o.retProt}</nProt>`;
  const ret = o.semRet ? '' : `<retEvento versao="1.00"><infEvento><cStat>${o.cStat ?? '135'}</cStat><xMotivo>Evento registrado e vinculado a NF-e (SANDBOX - SEM VALOR FISCAL)</xMotivo><chNFe>${o.retChave ?? ch}</chNFe>${dh}${retProt}</infEvento></retEvento>`;
  return `<procEventoNFe xmlns="${o.ns ?? NS}" versao="1.00"><evento versao="1.00"><infEvento><chNFe>${ch}</chNFe><tpEvento>${o.tp ?? '110111'}</tpEvento><descEvento>${o.desc ?? 'Cancelamento'}</descEvento><nProt>${o.protAut ?? PROT_AUT}</nProt><xJust>teste simples de cancel</xJust></infEvento></evento>${ret}</procEventoNFe>`;
}
const PEND_SEM_PROT = 'Protocolo do cancelamento não informado no XML do evento';

Deno.test('Sandbox: XML REAL do sandbox é aceito com sandbox=true (data do dhRegEvento, protocolo do cancelamento nulo, nProt = autorização)', () => {
  const v = validarXmlEventoCancelamento(XML_SANDBOX_REAL, CHAVE_REAL, { protocoloAutorizacao: PROT_AUT_REAL, sandbox: true });
  assert(v.ok, JSON.stringify(v));
  assertEquals(v.valor.layout, 'sandbox_simplificado');
  assertEquals(v.valor.protocolo, null);                                   // nunca o protocolo de autorização
  assertEquals(v.valor.protocolo_autorizacao, PROT_AUT_REAL);
  assertEquals(v.valor.cStat, '135');
  assertEquals(v.valor.data, { instante: '2026-11-27T00:05:13.000Z', original: '2026-11-26T21:05:13-03:00' });
  assertEquals(v.valor.tpAmb, null);
});

Deno.test('Sandbox: XML REAL do sandbox é RECUSADO em produção (sem sandbox) — layout oficial continua obrigatório', () => {
  for (const opcoes of [{}, { sandbox: false }, { protocoloAutorizacao: PROT_AUT_REAL }, { protocoloAutorizacao: PROT_AUT_REAL, sandbox: false }]) {
    const v = validarXmlEventoCancelamento(XML_SANDBOX_REAL, CHAVE_REAL, opcoes);
    assertEquals(v.ok, false);
    if (!v.ok) assertMatch(v.motivo, /sem detEvento .*só é aceito no sandbox/);
  }
  assertEquals(validarXmlEventoCancelamento(xmlEventoSandbox(), CHAVE, { protocoloAutorizacao: PROT_AUT }).ok, false);
});

Deno.test('Sandbox: layout OFICIAL continua aceito nos dois modos, com as mesmas regras (15 dígitos, ≠ autorização)', () => {
  for (const sandbox of [false, true]) {
    const v = validarXmlEventoCancelamento(xmlEvento(), CHAVE, { protocoloAutorizacao: PROT_AUT, sandbox });
    assert(v.ok, JSON.stringify(v));
    assertEquals(v.valor.layout, 'oficial');
    assertEquals(v.valor.protocolo, PROT_CANC);
    for (const prot of ['', '999', '1352600000007770', PROT_AUT]) {          // oficial sem nProt no retorno continua recusado
      const x = prot === '' ? xmlEvento().replace(`<nProt>${PROT_CANC}</nProt>`, '') : xmlEvento({ prot });
      assertEquals(validarXmlEventoCancelamento(x, CHAVE, { protocoloAutorizacao: PROT_AUT, sandbox }).ok, false, `prot "${prot}" sandbox=${sandbox}`);
    }
  }
});

Deno.test('Sandbox: layout simplificado com sandbox=true mantém todas as outras checagens', () => {
  assert(validarXmlEventoCancelamento(xmlEventoSandbox(), CHAVE, { protocoloAutorizacao: PROT_AUT, sandbox: true }).ok);
  const casos: [string, string][] = [
    ['outro evento (110110)', xmlEventoSandbox({ tp: '110110' })],
    ['chave divergente', xmlEventoSandbox({ chave: CHAVE_OUTRA })],
    ['chave divergente no retorno', xmlEventoSandbox({ retChave: CHAVE_OUTRA })],
    ['descEvento errado', xmlEventoSandbox({ desc: 'Carta de Correcao' })],
    ['rejeição 573', xmlEventoSandbox({ cStat: '573' })],
    ['sem retEvento', xmlEventoSandbox({ semRet: true })],
    ['namespace errado', xmlEventoSandbox({ ns: 'http://exemplo.invalid/nfe' })],
    ['protocolo de autorização diferente', xmlEventoSandbox({ protAut: '135260000000002' })],
    ['nProt do retorno fora do formato', xmlEventoSandbox({ retProt: '999' })],
    ['nProt do retorno = autorização', xmlEventoSandbox({ retProt: PROT_AUT })],
    ['XML malformado', xmlEventoSandbox().replace('</retEvento>', '')],
    ['entidade', xmlEventoSandbox().replace('teste simples', 'teste &foo; simples')],
  ];
  for (const [nome, xml] of casos) {
    assertEquals(validarXmlEventoCancelamento(xml, CHAVE, { protocoloAutorizacao: PROT_AUT, sandbox: true }).ok, false, nome);
  }
  // se o sandbox passar a mandar nProt no retEvento (15 dígitos, ≠ autorização), ele é usado
  const v = validarXmlEventoCancelamento(xmlEventoSandbox({ retProt: PROT_CANC }), CHAVE, { protocoloAutorizacao: PROT_AUT, sandbox: true });
  assert(v.ok && v.valor.protocolo === PROT_CANC);
  // data sem fuso não vira data: evidência sem data (pendência), nada inventado
  const s = validarXmlEventoCancelamento(xmlEventoSandbox({ dh: '2026-11-17T10:20:00' }), CHAVE, { sandbox: true });
  assert(s.ok && s.valor.data === null);
});

Deno.test('Sandbox: buscarEventoCancelamento só aceita o simplificado com { sandbox: true }', async () => {
  const lista = [{ xml_url: '/v1/x/ev.xml' }];
  const baixar = async () => xmlEventoSandbox();
  const prod = await buscarEventoCancelamento(lista, baixar, CHAVE, PROT_AUT);
  assertEquals(prod.evidencia, undefined);
  assertMatch(String(prod.falha_documento), /só é aceito no sandbox/);
  const prod2 = await buscarEventoCancelamento(lista, baixar, CHAVE, PROT_AUT, { sandbox: false });
  assertEquals(prod2.evidencia, undefined);
  const sb = await buscarEventoCancelamento(lista, baixar, CHAVE, PROT_AUT, { sandbox: true });
  assertEquals(sb.evidencia?.layout, 'sandbox_simplificado');
  assertEquals(sb.xml, xmlEventoSandbox());
});

Deno.test('Sandbox (sk_test_): consulta reconcilia com o XML simplificado — cancelada_em do dhRegEvento, XML arquivado, protocolo pendente; repetir não duplica', async () => {
  resetSv();
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlAut() }; comEvento(xmlEventoSandbox());
  const b = banco(notaSv());
  const r = await consultarNota(b.deps, 'n1', 't');
  assert(r.ok, JSON.stringify(r));
  const n = b.nota();
  assertEquals(n.status, 'cancelada');
  assertEquals(n.cancelada_em, '2026-11-17T13:20:00.000Z');               // dhRegEvento (com fuso)
  assertEquals(n.protocolo_cancelamento, null);                            // não inventado, não copiado da autorização
  assertEquals(n.protocolo, PROT_AUT);                                     // autorização intacta
  assertEquals(b.arquivos.get(n.xml_cancelamento_path), xmlEventoSandbox());
  assertStringIncludes(((r as any).pendencias as string[]).join(' '), PEND_SEM_PROT);
  const ev = b.eventos.find((e) => e.tipo === 'reconciliacao_cancelamento');
  assertEquals((ev?.detalhe as any)?.layout_evento, 'sandbox_simplificado');
  assertEquals((ev?.detalhe as any)?.fonte_data, 'retEvento.dhRegEvento');
  // segunda consulta: nada muda, nada novo é gravado
  const nUpd = b.updates.length, nEv = b.eventos.length, nArq = b.arquivos.size;
  const r2 = await consultarNota(b.deps, 'n1', 't');
  assert(r2.ok);
  assertEquals([b.updates.length, b.eventos.length, b.arquivos.size], [nUpd, nEv, nArq]);
  assertEquals(posts(), 0);
  sóOrigemApi();
});

Deno.test('Sandbox (sk_test_): cancelamento pelo ERP com XML simplificado → data do evento (não o cancelado_em), protocolo do cancelamento pendente', async () => {
  resetSv();
  sv.doc = docSv('authorized'); sv.xml = { status: 200, text: xmlAut() };
  sv.cancel = { status: 200, json: { id: 'nf_1', status: 'cancelled', cancelado_em: '2026-11-17T10:20:07-03:00' } };
  comEvento(xmlEventoSandbox());
  const b = banco(notaSv());
  const r = await cancelarNota(b.deps, 'n1', 'Cliente desistiu da compra antes', 't');
  assert(r.ok, JSON.stringify(r));
  const n = b.nota();
  assertEquals(n.status, 'cancelada');
  assertEquals(n.cancelada_em, '2026-11-17T13:20:00.000Z');
  assertEquals(n.protocolo_cancelamento, null);
  assertEquals(n.protocolo, PROT_AUT);
  assertStringIncludes(String(b.arquivos.get(n.xml_cancelamento_path)), '<procEventoNFe');
  assertEquals(posts(), 1);
  sóOrigemApi();
});

Deno.test('Sandbox: sem dhRegEvento no simplificado → sem data inventada (nem relógio local)', async () => {
  resetSv();
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlAut() }; comEvento(xmlEventoSandbox({ dh: null }));
  const b = banco(notaSv());
  const r = await consultarNota(b.deps, 'n1', 't');
  assert(r.ok);
  assertEquals(b.nota().cancelada_em, null);
  assertStringIncludes(((r as any).pendencias as string[]).join(' '), 'Evento sem dhRegEvento válido.');
});

Deno.test('Produção (chave não sk_test_): XML simplificado nunca é aceito — nada baixado, nada gravado', async () => {
  resetSv();
  sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlAut() }; comEvento(xmlEventoSandbox());
  const b = banco(notaSv());
  Deno.env.set('SYSVELOX_API_KEY', 'sk_live_PROIBIDA');
  try {
    await consultarNota(b.deps, 'n1', 't');
    assertEquals(sv.reqs.length, 0);                                       // trava de chave: nem chega na SysVelox
    assertEquals(b.nota().status, 'autorizada');
    assertEquals(b.nota().xml_cancelamento_path, null);
    assertEquals(b.updates.length, 0);
  } finally { Deno.env.set('SYSVELOX_API_KEY', 'sk_test_LOCAL'); }
});

Deno.test('Lote 17: log [DIAG-LOTE17] removido — o fluxo não imprime XML nenhum', async () => {
  const linhas: string[] = [];
  const original = console.log;
  console.log = (...a: unknown[]) => { linhas.push(a.map(String).join(' ')); };
  try {
    resetSv();
    sv.doc = docSv('cancelled'); sv.xml = { status: 200, text: xmlAut() }; comEvento(xmlEventoSandbox());
    await consultarNota(banco(notaSv()).deps, 'n1', 't');
  } finally { console.log = original; }
  assertEquals(linhas.filter((l) => l.includes('DIAG') || l.includes('<procEventoNFe')).length, 0);
  assertEquals('diagLote17' in __teste, false);
});
