// ============================================================
// ERP E-Factory — núcleo do fluxo de consulta/cancelamento de NF-e
// (usado pela Edge Function "nfe"; precisa ser enviado JUNTO com nfe.ts
//  em cada deploy, no mesmo diretório — igual ao shopee.ts das funções Shopee).
//
// Este arquivo não fala com rede nem com banco: recebe tudo por parâmetro
// (deps), para poder ser testado localmente com mocks.
//
// O que ele resolve (correções de 17/11/2026):
//  1) consulta reconcilia nota AUTORIZADA / CANCELANDO com o provedor
//     (cancelamento feito fora do ERP) sem emitir nem pedir cancelamento;
//  2) protocolo e data/hora do cancelamento vêm do evento protocolado
//     (procEventoNFe/retEvento) — nunca do relógio local;
//  3) XML do evento só é arquivado depois de validado (estrutura, namespace,
//     tpEvento 110111, chave, cStat de aceite, protocolo);
//  4) data_autorizacao vem do protNFe/infProt/dhRecbto do XML autorizado —
//     nunca do momento da consulta.
//
// IMPORTANTE: a validação do XML é de CONTEÚDO/ESTRUTURA. A assinatura
// digital (XMLDSig) NÃO é verificada aqui.
// ============================================================

export const NS_NFE = 'http://www.portalfiscal.inf.br/nfe';
export const PRAZO_CANCELAMENTO_HORAS = 24;        // regra já existente (SP) — não alterada aqui
export const TOLERANCIA_FUTURO_MS = 5 * 60_000;    // relógio do provedor x Edge Function
export const ESPERA_CANCELANDO_MS = 5 * 60_000;    // pedido de cancelamento "em voo" antes de devolver para autorizada
const TAMANHO_MAX_XML = 2_000_000;

// ------------------------------------------------------------
// 1) Parser XML mínimo e seguro
//    • recusa DOCTYPE/ENTITY (sem DTD, sem entidades externas, sem rede);
//    • só aceita as 5 entidades predefinidas e referências numéricas;
//    • confere tags fechadas, raiz única e atributos sem repetição;
//    • resolve namespaces (xmlns / xmlns:prefixo).
// ------------------------------------------------------------
export class ErroXml extends Error {}
export type NoXml = { nome: string; ns: string | null; attrs: Record<string, string>; filhos: NoXml[]; texto: string };

const RE_NOME = /^[A-Za-z_][A-Za-z0-9_.\-]*(?::[A-Za-z_][A-Za-z0-9_.\-]*)?$/;

function decodificar(s: string): string {
  return s.replace(/&([^;&\s]*);?/g, (m, ent: string) => {
    if (!m.endsWith(';')) throw new ErroXml('"&" solto no XML.');
    switch (ent) {
      case 'lt': return '<';
      case 'gt': return '>';
      case 'amp': return '&';
      case 'quot': return '"';
      case 'apos': return "'";
    }
    let cp = NaN;
    if (/^#x[0-9a-fA-F]{1,6}$/.test(ent)) cp = parseInt(ent.slice(2), 16);
    else if (/^#[0-9]{1,7}$/.test(ent)) cp = parseInt(ent.slice(1), 10);
    if (!Number.isFinite(cp) || cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
      throw new ErroXml(`Entidade não permitida: &${ent};`);
    }
    return String.fromCodePoint(cp);
  });
}

export function parseXmlSeguro(entrada: string): NoXml {
  if (typeof entrada !== 'string') throw new ErroXml('Conteúdo não é texto.');
  if (entrada.length > TAMANHO_MAX_XML) throw new ErroXml('XML grande demais.');
  let s = entrada.replace(/^﻿/, '');
  if (/<!DOCTYPE/i.test(s) || /<!ENTITY/i.test(s)) throw new ErroXml('XML com DTD/entidades declaradas não é aceito.');
  let i = 0;
  const n = s.length;
  // declaração <?xml ...?> só no início
  const decl = /^\s*<\?xml\s[^?]*\?>/.exec(s);
  if (decl) i = decl[0].length;

  type Aberto = { no: NoXml; nomeBruto: string; escopo: Map<string, string> };
  const pilha: Aberto[] = [];
  let raiz: NoXml | null = null;
  let raizFechada = false;

  const resolver = (prefixo: string, escopo: Map<string, string>, ehElemento: boolean): string | null => {
    if (prefixo === 'xml') return 'http://www.w3.org/XML/1998/namespace';
    if (prefixo === '') return ehElemento ? (escopo.get('') || null) : null;
    const uri = escopo.get(prefixo);
    if (uri === undefined) throw new ErroXml(`Prefixo de namespace não declarado: ${prefixo}`);
    return uri;
  };

  while (i < n) {
    const lt = s.indexOf('<', i);
    const textoAte = lt === -1 ? n : lt;
    if (textoAte > i) {
      const bruto = s.slice(i, textoAte);
      if (bruto.includes('>') && /\]\]>/.test(bruto)) throw new ErroXml('"]]>" fora de CDATA.');
      if (pilha.length) pilha[pilha.length - 1].no.texto += decodificar(bruto);
      else if (bruto.trim()) throw new ErroXml('Texto fora do elemento raiz.');
      i = textoAte;
      continue;
    }
    if (s.startsWith('<!--', i)) {
      const fim = s.indexOf('-->', i + 4);
      if (fim === -1) throw new ErroXml('Comentário não fechado.');
      if (s.slice(i + 4, fim).includes('--')) throw new ErroXml('"--" dentro de comentário.');
      i = fim + 3;
      continue;
    }
    if (s.startsWith('<![CDATA[', i)) {
      if (!pilha.length) throw new ErroXml('CDATA fora do elemento raiz.');
      const fim = s.indexOf(']]>', i + 9);
      if (fim === -1) throw new ErroXml('CDATA não fechado.');
      pilha[pilha.length - 1].no.texto += s.slice(i + 9, fim);
      i = fim + 3;
      continue;
    }
    if (s.startsWith('<?', i) || s.startsWith('<!', i)) throw new ErroXml('Instrução/declaração não permitida no XML.');
    if (s.startsWith('</', i)) {
      const fim = s.indexOf('>', i);
      if (fim === -1) throw new ErroXml('Tag de fechamento incompleta.');
      const nome = s.slice(i + 2, fim).trim();
      const topo = pilha.pop();
      if (!topo || topo.nomeBruto !== nome) throw new ErroXml(`Fechamento </${nome}> não corresponde à tag aberta.`);
      if (!pilha.length) raizFechada = true;
      i = fim + 1;
      continue;
    }
    // tag de abertura
    let j = i + 1;
    let aspas: string | null = null;
    for (; j < n; j++) {
      const c = s[j];
      if (aspas) { if (c === aspas) aspas = null; else if (c === '<') throw new ErroXml('"<" dentro de atributo.'); }
      else if (c === '"' || c === "'") aspas = c;
      else if (c === '>') break;
      else if (c === '<') throw new ErroXml('Tag mal formada.');
    }
    if (j >= n) throw new ErroXml('Tag não fechada.');
    let corpo = s.slice(i + 1, j);
    const autoFecha = corpo.endsWith('/');
    if (autoFecha) corpo = corpo.slice(0, -1);
    const mNome = /^([^\s/>]+)/.exec(corpo);
    if (!mNome || !RE_NOME.test(mNome[1])) throw new ErroXml('Nome de elemento inválido.');
    const nomeBruto = mNome[1];
    let resto = corpo.slice(nomeBruto.length);
    const attrs: Record<string, string> = {};
    const reAttr = /^\s+([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/;
    for (;;) {
      if (!resto.trim()) break;
      const m = reAttr.exec(resto);
      if (!m) throw new ErroXml(`Atributo mal formado em <${nomeBruto}>.`);
      if (!RE_NOME.test(m[1])) throw new ErroXml('Nome de atributo inválido.');
      if (m[1] in attrs) throw new ErroXml(`Atributo repetido: ${m[1]}`);
      attrs[m[1]] = decodificar(m[3] ?? m[4] ?? '');
      resto = resto.slice(m[0].length);
    }
    if (raizFechada || (!pilha.length && raiz)) throw new ErroXml('Mais de um elemento raiz.');
    const escopo = new Map(pilha.length ? pilha[pilha.length - 1].escopo : []);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'xmlns') escopo.set('', v);
      else if (k.startsWith('xmlns:')) escopo.set(k.slice(6), v);
    }
    const [pre, local] = nomeBruto.includes(':') ? nomeBruto.split(':') : ['', nomeBruto];
    const no: NoXml = { nome: local, ns: resolver(pre, escopo, true), attrs, filhos: [], texto: '' };
    for (const k of Object.keys(attrs)) {
      if (k.includes(':') && !k.startsWith('xmlns:')) resolver(k.split(':')[0], escopo, false);
    }
    if (pilha.length) pilha[pilha.length - 1].no.filhos.push(no); else raiz = no;
    if (!autoFecha) pilha.push({ no, nomeBruto, escopo });
    else if (!pilha.length) raizFechada = true;
    i = j + 1;
  }
  if (pilha.length) throw new ErroXml(`Tag <${pilha[pilha.length - 1].nomeBruto}> não fechada.`);
  if (!raiz) throw new ErroXml('XML sem elemento raiz.');
  return raiz;
}

const filho = (no: NoXml | undefined, nome: string): NoXml | undefined =>
  no?.filhos.find((f) => f.nome === nome && f.ns === NS_NFE);
const filhosNomeados = (no: NoXml | undefined, nome: string): NoXml[] =>
  (no?.filhos || []).filter((f) => f.nome === nome && f.ns === NS_NFE);
function txt(no: NoXml | undefined, ...caminho: string[]): string | undefined {
  let atual = no;
  for (const p of caminho) atual = filho(atual, p);
  return atual ? atual.texto.trim() : undefined;
}

// ------------------------------------------------------------
// 2) Datas fiscais (AAAA-MM-DDThh:mm:ss[.fff]±hh:mm) — o offset é obrigatório
// ------------------------------------------------------------
export type DataFiscal = { instante: string; original: string };
export function parseDataHoraFiscal(v: unknown): DataFiscal | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.exec(s);
  if (!m) return null;
  const [ano, mes, dia, h, mi, se] = m.slice(1, 7).map(Number);
  if (mes < 1 || mes > 12 || dia < 1 || h > 23 || mi > 59 || se > 59) return null;
  const diasMes = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  if (dia > diasMes) return null;
  let off = 0;
  if (m[8] !== 'Z') {
    const oh = Number(m[8].slice(1, 3)), om = Number(m[8].slice(4, 6));
    if (oh > 14 || om > 59) return null;
    off = (oh * 60 + om) * (m[8][0] === '-' ? -1 : 1);
  }
  const ms = m[7] ? Math.round(Number('0' + m[7]) * 1000) : 0;
  const t = Date.UTC(ano, mes - 1, dia, h, mi, se, ms) - off * 60_000;
  return { instante: new Date(t).toISOString(), original: s };
}

// ------------------------------------------------------------
// 3) Validação do XML AUTORIZADO (nfeProc + protNFe)
// ------------------------------------------------------------
export type EvidenciaAutorizacao = {
  chave: string; protocolo: string; cStat: string; data: DataFiscal | null; fonte: 'protNFe.dhRecbto';
};
export type Validacao<T> = { ok: true; valor: T } | { ok: false; motivo: string };

export function validarXmlAutorizacao(xml: unknown, chaveEsperada?: string | null): Validacao<EvidenciaAutorizacao> {
  let raiz: NoXml;
  try { raiz = parseXmlSeguro(String(xml ?? '')); } catch (e) { return { ok: false, motivo: 'XML inválido: ' + (e as Error).message }; }
  if (raiz.ns !== NS_NFE) return { ok: false, motivo: 'XML fora do namespace da NF-e.' };
  if (raiz.nome !== 'nfeProc') return { ok: false, motivo: `Esperado nfeProc (XML autorizado), veio ${raiz.nome}.` };
  const infNFe = filho(filho(raiz, 'NFe'), 'infNFe');
  const idNFe = String(infNFe?.attrs.Id || '');
  if (!/^NFe\d{44}$/.test(idNFe)) return { ok: false, motivo: 'XML sem infNFe/Id válido.' };
  const infProt = filho(filho(raiz, 'protNFe'), 'infProt');
  if (!infProt) return { ok: false, motivo: 'XML sem protocolo de autorização (protNFe).' };
  const chave = txt(infProt, 'chNFe') || '';
  if (!/^\d{44}$/.test(chave) || chave !== idNFe.slice(3)) return { ok: false, motivo: 'Chave do protocolo não confere com a da nota no XML.' };
  if (chaveEsperada && chave !== chaveEsperada) return { ok: false, motivo: 'Chave do XML diferente da chave da nota no ERP.' };
  const cStat = txt(infProt, 'cStat') || '';
  if (cStat !== '100' && cStat !== '150') return { ok: false, motivo: `Protocolo não é de autorização (cStat ${cStat || 'vazio'}).` };
  const protocolo = txt(infProt, 'nProt') || '';
  if (!/^\d{15}$/.test(protocolo)) return { ok: false, motivo: 'Protocolo de autorização ausente ou fora do formato.' };
  const dh = txt(infProt, 'dhRecbto');
  const data = parseDataHoraFiscal(dh);
  return { ok: true, valor: { chave, protocolo, cStat, data, fonte: 'protNFe.dhRecbto' } };
}

// O XML é a NF-e (nfeProc) desta chave? Usado só para ARQUIVAR o XML autorizado
// (comportamento anterior) mesmo quando a data/protocolo não puderem ser confirmados.
export function ehXmlNfeDaChave(xml: unknown, chave: string | null | undefined): boolean {
  if (!chave) return false;
  try {
    const raiz = parseXmlSeguro(String(xml ?? ''));
    if (raiz.ns !== NS_NFE || raiz.nome !== 'nfeProc') return false;
    return filho(filho(raiz, 'NFe'), 'infNFe')?.attrs.Id === 'NFe' + chave;
  } catch { return false; }
}

// ------------------------------------------------------------
// 4) Validação do XML do EVENTO DE CANCELAMENTO (procEventoNFe)
// ------------------------------------------------------------
// Dois layouts:
//  • 'oficial' — evento/infEvento/detEvento/{descEvento,nProt} + retEvento/infEvento/nProt.
//    É o ÚNICO aceito fora do sandbox (regras de sempre, nada afrouxado).
//  • 'sandbox_simplificado' — o que o SANDBOX da SysVelox devolve hoje (XML real capturado
//    em 28/11/2026 pelo [DIAG-LOTE17]): descEvento e nProt direto sob evento/infEvento, sem
//    detEvento, sem cOrgao/tpAmb/dhEvento/nSeqEvento/verEvento; o retEvento traz cStat,
//    xMotivo, chNFe e dhRegEvento, mas NÃO traz nProt. O nProt sob evento/infEvento é o
//    protocolo de AUTORIZAÇÃO (conferido: igual ao da nota) — nunca é usado como protocolo
//    do cancelamento. Só aceito com opcoes.sandbox = true (chave sk_test_, decidido em nfe.ts).
//    Sem nProt no retEvento → protocolo do cancelamento fica null (pendência, nada inventado).
export type EvidenciaCancelamento = {
  chave: string; protocolo: string | null; cStat: string; data: DataFiscal | null;
  protocolo_autorizacao: string; tpAmb: string | null; fonte: 'retEvento';
  layout: 'oficial' | 'sandbox_simplificado';
};
export function validarXmlEventoCancelamento(
  xml: unknown, chaveEsperada: string, opcoes: { protocoloAutorizacao?: string | null; simulacao?: boolean; sandbox?: boolean } = {},
): Validacao<EvidenciaCancelamento> {
  let raiz: NoXml;
  try { raiz = parseXmlSeguro(String(xml ?? '')); } catch (e) { return { ok: false, motivo: 'XML inválido: ' + (e as Error).message }; }
  if (raiz.ns !== NS_NFE) return { ok: false, motivo: 'XML fora do namespace da NF-e.' };
  if (raiz.nome !== 'procEventoNFe') {
    return { ok: false, motivo: raiz.nome === 'nfeProc'
      ? 'O XML devolvido é o da AUTORIZAÇÃO, não o do evento de cancelamento.'
      : `Esperado procEventoNFe, veio ${raiz.nome}.` };
  }
  const eventos = filhosNomeados(raiz, 'evento');
  const rets = filhosNomeados(raiz, 'retEvento');
  if (eventos.length !== 1) return { ok: false, motivo: 'XML sem (ou com mais de um) evento.' };
  if (rets.length !== 1) return { ok: false, motivo: 'XML sem retorno da SEFAZ (retEvento): pedido ainda sem resposta.' };
  const inf = filho(eventos[0], 'infEvento');
  const ret = filho(rets[0], 'infEvento');
  if (!inf || !ret) return { ok: false, motivo: 'Estrutura do evento incompleta.' };
  const tpEvento = txt(inf, 'tpEvento');
  if (tpEvento !== '110111') return { ok: false, motivo: `Evento não é cancelamento (tpEvento ${tpEvento || 'vazio'}).` };
  const chave = txt(inf, 'chNFe') || '';
  if (chave !== chaveEsperada) return { ok: false, motivo: 'Chave do evento diferente da chave da nota.' };
  const id = String(inf.attrs.Id || '');
  if (id && !id.startsWith('ID110111' + chave)) return { ok: false, motivo: 'Id do evento não confere com cancelamento desta chave.' };
  const temDet = filhosNomeados(inf, 'detEvento').length > 0;
  if (!temDet && !opcoes.sandbox) return { ok: false, motivo: 'Evento sem detEvento (layout simplificado só é aceito no sandbox, com chave sk_test_).' };
  const layout: EvidenciaCancelamento['layout'] = temDet ? 'oficial' : 'sandbox_simplificado';
  const base = temDet ? ['detEvento'] : [];
  const desc = (txt(inf, ...base, 'descEvento') || '').toLowerCase();
  if (desc !== 'cancelamento') return { ok: false, motivo: temDet ? 'detEvento não descreve cancelamento.' : 'descEvento não descreve cancelamento.' };
  const protAut = txt(inf, ...base, 'nProt') || '';
  if (opcoes.protocoloAutorizacao && protAut !== opcoes.protocoloAutorizacao) {
    return { ok: false, motivo: 'Protocolo de autorização citado no evento diferente do da nota.' };
  }
  const retChave = txt(ret, 'chNFe');
  if (retChave !== undefined && retChave !== chave) return { ok: false, motivo: 'Chave do retorno diferente da chave do evento.' };
  const retTp = txt(ret, 'tpEvento');
  if (retTp !== undefined && retTp !== '110111') return { ok: false, motivo: 'Retorno de outro tipo de evento.' };
  const cStat = txt(ret, 'cStat') || '';
  if (cStat !== '135' && cStat !== '155') {
    return { ok: false, motivo: `Evento não aceito pela SEFAZ (cStat ${cStat || 'vazio'}${txt(ret, 'xMotivo') ? ' — ' + txt(ret, 'xMotivo') : ''}).` };
  }
  const protocolo = txt(ret, 'nProt') || '';
  // layout simplificado do sandbox sem nProt no retorno: sem protocolo de cancelamento (não é inventado)
  const semProtocolo = layout === 'sandbox_simplificado' && protocolo === '';
  if (!semProtocolo) {
    const protOk = opcoes.simulacao ? /^SIMCANC\d+$/.test(protocolo) : /^\d{15}$/.test(protocolo);
    if (!protOk) return { ok: false, motivo: 'Protocolo do evento ausente ou fora do formato.' };
    if (protocolo === protAut) return { ok: false, motivo: 'Protocolo do evento igual ao da autorização.' };
  }
  return {
    ok: true,
    valor: { chave, protocolo: semProtocolo ? null : protocolo, cStat, data: parseDataHoraFiscal(txt(ret, 'dhRegEvento')),
      protocolo_autorizacao: protAut, tpAmb: txt(ret, 'tpAmb') ?? null, fonte: 'retEvento', layout },
  };
}

// ------------------------------------------------------------
// 5) Data de autorização: decidir manter / gravar / corrigir / pendente
// ------------------------------------------------------------
export type AvaliacaoData =
  | { acao: 'manter'; instante: string }
  | { acao: 'gravar' | 'corrigir'; instante: string; anterior: string | null; original: string }
  | { acao: 'pendente'; motivo: string };

export function avaliarDataAutorizacao(evid: DataFiscal | null | undefined, armazenada: string | null | undefined, agora: Date): AvaliacaoData {
  if (!evid) return { acao: 'pendente', motivo: 'Data/hora oficial de autorização ausente ou inválida no XML.' };
  const t = Date.parse(evid.instante);
  if (t > agora.getTime() + TOLERANCIA_FUTURO_MS) return { acao: 'pendente', motivo: `Data de autorização no futuro (${evid.original}).` };
  if (!armazenada) return { acao: 'gravar', instante: evid.instante, anterior: null, original: evid.original };
  const a = Date.parse(armazenada);
  if (Number.isFinite(a) && Math.abs(a - t) < 1000) return { acao: 'manter', instante: new Date(a).toISOString() };
  return { acao: 'corrigir', instante: evid.instante, anterior: armazenada, original: evid.original };
}

export function prazoCancelamento(dataAutorizacao: string, agora: Date): { horas: number; permitido: boolean; erro?: string } {
  const horas = (agora.getTime() - Date.parse(dataAutorizacao)) / 36e5;
  if (horas > PRAZO_CANCELAMENTO_HORAS) {
    return { horas, permitido: false,
      erro: `Passaram ${Math.floor(horas)}h da autorização. Em SP o cancelamento comum vale só até 24h — fale com o contador (pode ser preciso nota de devolução/estorno).` };
  }
  return { horas, permitido: true };
}

// ------------------------------------------------------------
// 6) Resultados dos provedores
// ------------------------------------------------------------
export type Nota = Record<string, any>;
export type DadosCancelamento = {
  evidencia?: EvidenciaCancelamento;      // evento validado
  xml?: string;                           // só presente se validado
  data_provedor?: DataFiscal | null;      // ex.: "cancelado_em" do POST da SysVelox
  falha_documento?: string;               // por que o XML do evento não foi aceito/baixado
};
export type ResultadoEmissao = {
  status: 'autorizada' | 'rejeitada' | 'processando' | 'erro' | 'cancelada' | 'indeterminado';
  codigo_status?: string; motivo?: string; chave?: string; protocolo?: string;
  data_autorizacao?: string; provedor_ref?: string; xml?: string; pdf?: Uint8Array;
  numero?: number; serie?: number; simulado?: boolean;
  nova_chave_idempotencia?: boolean;
  autorizacao?: EvidenciaAutorizacao;     // evidência oficial (XML autorizado validado)
  falha_autorizacao?: string;             // por que não há evidência
  cancelamento?: DadosCancelamento;
  status_remoto?: string;
};
export type ResultadoCancelamento = {
  desfecho: 'confirmado' | 'recusado' | 'pendente';
  motivo?: string; codigo?: string; cancelamento?: DadosCancelamento;
};
export interface Provedor {
  emitir(nota: Nota): Promise<ResultadoEmissao>;
  consultar(nota: Nota): Promise<ResultadoEmissao>;
  verificarAutorizacao(nota: Nota): Promise<Validacao<{ data: DataFiscal | null; evidencia?: EvidenciaAutorizacao }>>;
  cancelar(nota: Nota, justificativa: string): Promise<ResultadoCancelamento>;
  enviarEmail(nota: Nota, email: string): Promise<{ ok: boolean; mensagem: string }>;
}

// --- SysVelox: tradução do documento (GET /v1/notas/{id}) + XML (GET /v1/notas/{id}/xml) ---
export function interpretarConsultaSysVelox(
  doc: any, arquivos: ArquivosConsulta, nota: Nota,
): ResultadoEmissao {
  const id = String(doc?.id || nota.provedor_ref || '');
  const st = String(doc?.status || '');
  const chaveRemota = doc?.chave_acesso ? String(doc.chave_acesso) : undefined;
  if (nota.chave && chaveRemota && chaveRemota !== nota.chave) {
    return { status: 'indeterminado', motivo: 'O provedor devolveu outra chave de acesso para esta nota — nada foi alterado.', status_remoto: st, provedor_ref: id };
  }
  if (st === 'authorized') {
    const r: ResultadoEmissao = {
      status: 'autorizada', codigo_status: '100',
      motivo: doc.simulado ? 'Autorizada no SANDBOX da SysVelox (simulada, sem valor fiscal)' : 'Autorizado o uso da NF-e',
      chave: chaveRemota, protocolo: doc.protocolo || undefined, provedor_ref: id,
      numero: doc.numero ?? undefined, serie: doc.serie ?? undefined, simulado: !!doc.simulado,
    };
    if (arquivos.xml !== undefined) {
      const v = validarXmlAutorizacao(arquivos.xml, chaveRemota || nota.chave);
      if (v.ok && r.protocolo && v.valor.protocolo !== r.protocolo) {
        r.falha_autorizacao = 'Protocolo do XML diferente do informado pelo provedor.';
      } else if (v.ok) {
        r.autorizacao = v.valor;
        if (v.valor.data) r.data_autorizacao = v.valor.data.instante;
        else r.falha_autorizacao = 'XML autorizado sem dhRecbto válido.';
      } else r.falha_autorizacao = v.motivo;
      // arquiva o XML autorizado (como antes) só se for de fato a NF-e desta chave — nunca HTML/evento
      if (ehXmlNfeDaChave(arquivos.xml, chaveRemota || nota.chave)) r.xml = arquivos.xml;
    } else if (arquivos.xmlErro) r.falha_autorizacao = 'XML autorizado indisponível: ' + arquivos.xmlErro;
    if (arquivos.pdf) r.pdf = arquivos.pdf;
    return r;
  }
  if (st === 'rejected') {
    return { status: 'rejeitada', codigo_status: doc.rejeicao?.codigo ? String(doc.rejeicao.codigo) : undefined,
      motivo: doc.rejeicao?.motivo || 'Rejeitada pela SEFAZ.', provedor_ref: id, simulado: !!doc.simulado, nova_chave_idempotencia: true };
  }
  if (st === 'error') {
    return { status: 'processando', codigo_status: doc.rejeicao?.codigo ? String(doc.rejeicao.codigo) : undefined,
      motivo: 'Falha temporária de transmissão — a SysVelox está tentando de novo' + (doc.rejeicao?.motivo ? ': ' + doc.rejeicao.motivo : '.'),
      provedor_ref: id };
  }
  if (st === 'cancelled') {
    // O GET não informa data nem protocolo do cancelamento. O "protocolo" do GET
    // de um documento cancelado NÃO é usado: não foi confirmado se é o da
    // autorização ou o do evento.
    const r: ResultadoEmissao = {
      status: 'cancelada', motivo: 'Cancelamento confirmado pelo provedor (SysVelox).', provedor_ref: id,
      chave: chaveRemota, numero: doc.numero ?? undefined, serie: doc.serie ?? undefined, simulado: !!doc.simulado,
      status_remoto: st,
    };
    const chave = chaveRemota || nota.chave;
    // GET /xml = sempre o XML AUTORIZADO original (suporte, 19/11/2026): só serve de
    // evidência da autorização (data_autorizacao), nunca como evento de cancelamento.
    if (arquivos.xml !== undefined && chave) {
      const aut = validarXmlAutorizacao(arquivos.xml, chave);
      if (aut.ok) r.autorizacao = aut.valor;
    }
    // evento de cancelamento: vem da lista GET /v1/notas/{id}/eventos (ver buscarEventoCancelamento)
    r.cancelamento = arquivos.evento ?? { falha_documento: arquivos.eventoErro ?? 'Eventos do documento não consultados.' };
    return r;
  }
  if (st === 'processando' || st === 'processing') return { status: 'processando', motivo: 'Processando na SysVelox…', provedor_ref: id };
  return { status: 'indeterminado', motivo: `Status desconhecido do provedor: "${st || 'vazio'}" — nada foi alterado.`, status_remoto: st, provedor_ref: id };
}

// ------------------------------------------------------------
// Eventos do documento na SysVelox (cancelamento)
//   • GET /v1/notas/{id}/eventos — lista; cada item tem "xml_url" (doc pública, seção 14).
//   • O restante do schema da lista NÃO é público: este código não depende de nenhum
//     outro nome de campo (nem do id do evento, nem do tipo, nem de datas) — por isso
//     a rota /eventos/{evento_id}/xml não é montada por inferência.
//   • O evento é escolhido pelo CONTEÚDO: baixa o XML de cada item e aceita o primeiro
//     que passar em validarXmlEventoCancelamento (tpEvento 110111, chave, cStat 135/155,
//     nProt 15 dígitos). Um valor "tipo" na lista só muda a ORDEM das tentativas.
//   • O protocolo do cancelamento só existe no XML do evento (retEvento/infEvento/nProt).
//     Segundo o suporte (19/11/2026), o "protocol" do webhook nfe.cancelled é o da
//     AUTORIZAÇÃO — não serve como protocolo do cancelamento.
// ------------------------------------------------------------
export const SV_ORIGEM = 'https://api.sysvelox.com';
export type ArquivosConsulta = { xml?: string; xmlErro?: string; pdf?: Uint8Array; evento?: DadosCancelamento; eventoErro?: string };
export type UrlEvento =
  | { ok: true; url: URL }
  | { ok: false; tipo: 'recusada' | 'host_nao_verificado'; motivo: string };

function ehHostInterno(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (h.startsWith('[') || h.includes(':')) return true;                         // IPv6 literal
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return true;                            // IPv4 literal (qualquer um)
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (!h.includes('.')) return true;                                              // nome sem domínio (rede interna)
  return false;
}

// Valida um xml_url vindo da resposta da API. Só a ORIGEM EXATA https://api.sysvelox.com
// (https, porta implícita 443, sem usuário/senha) pode ser baixada — e só ela recebe a chave.
export function validarUrlXmlEvento(valor: unknown): UrlEvento {
  if (typeof valor !== 'string' || !valor.trim()) return { ok: false, tipo: 'recusada', motivo: 'xml_url vazio ou não é texto.' };
  const bruto = valor.trim();
  let u: URL;
  try {
    // caminho relativo ("/v1/…") resolve na própria origem da API; qualquer outra forma precisa ser absoluta
    u = bruto.startsWith('/') && !bruto.startsWith('//') && !bruto.startsWith('/\\') ? new URL(bruto, SV_ORIGEM) : new URL(bruto);
  } catch { return { ok: false, tipo: 'recusada', motivo: 'xml_url não é uma URL válida.' }; }
  if (u.protocol !== 'https:') return { ok: false, tipo: 'recusada', motivo: `xml_url com esquema não permitido (${u.protocol.replace(':', '')}).` };
  if (u.username || u.password) return { ok: false, tipo: 'recusada', motivo: 'xml_url com usuário/senha na URL.' };
  if (ehHostInterno(u.hostname)) return { ok: false, tipo: 'recusada', motivo: 'xml_url aponta para IP, localhost ou rede interna.' };
  if (u.port !== '') return { ok: false, tipo: 'recusada', motivo: `xml_url com porta não permitida (${u.port}).` };
  if (u.origin !== SV_ORIGEM) {
    // sem allowlist verificada de storage: nada é baixado fora da origem exata (só o host vai para a mensagem — URL assinada pode ter token)
    return { ok: false, tipo: 'host_nao_verificado', motivo: `XML do evento aponta para host não verificado (${u.hostname}) — não baixado.` };
  }
  return { ok: true, url: u };
}

// Descreve o formato encontrado (só nomes de campos e tipos, nunca valores) — para reportar.
export function formatoResposta(v: unknown): string {
  const tipo = (x: unknown) => Array.isArray(x) ? 'lista' : x === null ? 'null' : typeof x;
  if (Array.isArray(v)) {
    const obj = v.find((x) => x && typeof x === 'object' && !Array.isArray(x)) as Record<string, unknown> | undefined;
    return `lista com ${v.length} item(ns)` + (obj ? `; campos do item: ${Object.keys(obj).map((k) => `${k}:${tipo(obj[k])}`).join(', ')}` : '');
  }
  if (v && typeof v === 'object') return 'objeto com campos: ' + Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k}:${tipo(x)}`).join(', ');
  return tipo(v);
}

// Itens da lista sem depender do nome do "envelope": lista na raiz, objeto com xml_url,
// ou listas de objetos dentro do objeto da raiz.
function itensDaLista(resp: unknown): Record<string, unknown>[] {
  const ehObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
  if (Array.isArray(resp)) return resp.filter(ehObj);
  if (!ehObj(resp)) return [];
  if ('xml_url' in resp) return [resp];
  return Object.values(resp).filter(Array.isArray).flat().filter(ehObj);
}

const MAX_EVENTOS_TENTADOS = 10;

export async function buscarEventoCancelamento(
  listaResposta: unknown, baixar: (url: URL) => Promise<string>, chave: string, protocoloAutorizacao: string | null,
  opcoes: { sandbox?: boolean } = {},   // sandbox = chave sk_test_ (aceita também o layout simplificado do sandbox)
): Promise<DadosCancelamento> {
  const itens = itensDaLista(listaResposta);
  if (!itens.length) return { falha_documento: `Lista de eventos sem itens (formato recebido: ${formatoResposta(listaResposta)}).` };
  // prioridade só de ORDEM: item com algum texto igual a 110111 ou contendo "cancel" vem antes (não é prova)
  const pareceCancel = (it: Record<string, unknown>) =>
    Object.entries(it).some(([k, v]) => k !== 'xml_url' && typeof v === 'string' && (v.trim() === '110111' || /cancel/i.test(v)));
  const ordem = itens.map((it, i) => ({ it, i, p: pareceCancel(it) ? 0 : 1 })).sort((a, b) => a.p - b.p || a.i - b.i);
  const notas: string[] = [];
  let semUrl = 0;
  for (const { it } of ordem.slice(0, MAX_EVENTOS_TENTADOS)) {
    if (!('xml_url' in it) || it.xml_url == null || it.xml_url === '') { semUrl++; continue; }
    const vu = validarUrlXmlEvento(it.xml_url);
    if (!vu.ok) { notas.push(vu.motivo); continue; }
    let xml: string;
    try { xml = await baixar(vu.url); }
    catch (e) { notas.push('Falha ao baixar XML do evento: ' + (e as Error).message); continue; }
    const v = validarXmlEventoCancelamento(xml, chave, { protocoloAutorizacao, sandbox: !!opcoes.sandbox });
    if (v.ok) return { evidencia: v.valor, xml };
    notas.push('XML recusado: ' + v.motivo);
  }
  if (semUrl === itens.length) {
    return { falha_documento: `A lista de eventos não traz xml_url (formato recebido: ${formatoResposta(listaResposta)}). Evento não baixado.` };
  }
  if (semUrl) notas.push(`${semUrl} item(ns) sem xml_url`);
  if (itens.length > MAX_EVENTOS_TENTADOS) notas.push(`só os ${MAX_EVENTOS_TENTADOS} primeiros de ${itens.length} itens foram tentados`);
  return { falha_documento: 'Nenhum evento de cancelamento válido na lista de eventos — ' + [...new Set(notas)].join('; ') + '.' };
}

// Erro HTTP do POST /cancelamento → o pedido certamente NÃO valeu (recusado) ou pode ter valido (pendente)?
export function classificarErroCancelamento(http: number, codigo: string): 'recusado' | 'pendente' {
  if (http === 0 || http === 429 || http >= 500) return 'pendente';             // sem resposta / transmissão
  if (http === 409 || codigo === 'DOCUMENT_NOT_CANCELLABLE') return 'pendente'; // pode já estar cancelada → consultar
  if ([400, 401, 402, 403, 404, 422].includes(http)) return 'recusado';
  return 'pendente';
}

export function interpretarCancelamentoSysVelox(
  corpo: any, arquivos: { evento?: DadosCancelamento; eventoErro?: string }, nota: Nota,
): ResultadoCancelamento {
  if (corpo?.status !== 'cancelled') {
    return { desfecho: 'pendente', motivo: 'A SysVelox respondeu sem confirmar o cancelamento (status "' + String(corpo?.status ?? 'vazio') + '").' };
  }
  const dados: DadosCancelamento = { data_provedor: parseDataHoraFiscal(corpo?.cancelado_em) };
  if (arquivos.evento?.evidencia && arquivos.evento.xml) { dados.evidencia = arquivos.evento.evidencia; dados.xml = arquivos.evento.xml; }
  else dados.falha_documento = arquivos.evento?.falha_documento ?? arquivos.eventoErro ?? 'Eventos do documento não consultados.';
  return { desfecho: 'confirmado', motivo: 'Cancelamento registrado na SEFAZ' + (nota.simulado ? ' (sandbox, simulado)' : ''), cancelamento: dados };
}

// ------------------------------------------------------------
// 7) Montagem das atualizações (puro)
// ------------------------------------------------------------
export type Arquivo = { campo: 'xml_path' | 'pdf_path' | 'xml_cancelamento_path'; caminho: string; conteudo: string | Uint8Array; tipo: string };
export type Plano = {
  upd: Record<string, unknown>; arquivos: Arquivo[];
  eventos: { tipo: string; sucesso: boolean | null; mensagem: string; detalhe?: Record<string, unknown> }[];
  pendencias: string[]; exigirStatus?: string;
};
const pastaDa = (nota: Nota) => `${nota.ambiente}/${String(nota.data_emissao || '').slice(0, 7) || 'sem-data'}`;

export function pendenciasDocumentais(nota: Nota): string[] {
  const p: string[] = [];
  if (nota.status === 'cancelada') {
    if (!nota.protocolo_cancelamento) p.push('Protocolo do cancelamento não recebido.');
    if (!nota.cancelada_em) p.push('Data/hora oficial do cancelamento não recebida.');
    if (!nota.xml_cancelamento_path) p.push('XML do evento de cancelamento não arquivado.');
  }
  if ((nota.status === 'autorizada' || nota.status === 'cancelando') && !nota.data_autorizacao) {
    p.push('Data/hora de autorização não confirmada.');
  }
  return p;
}

// Campos de cancelamento a partir da evidência — idempotente, nunca apaga o que já foi confirmado.
export function camposCancelamento(nota: Nota, dados: DadosCancelamento | undefined, agora: Date): {
  upd: Record<string, unknown>; arquivo?: Arquivo; pendencias: string[]; detalhe: Record<string, unknown>;
} {
  const upd: Record<string, unknown> = {};
  const pend: string[] = [];
  const detalhe: Record<string, unknown> = {};
  const ev = dados?.evidencia;
  const xmlJaArquivado = !!nota.xml_cancelamento_path;
  const tAut = nota.data_autorizacao ? Date.parse(nota.data_autorizacao) : NaN;
  const dataAceitavel = (d: DataFiscal | null | undefined): string | null => {
    if (!d) return null;
    const t = Date.parse(d.instante);
    if (t > agora.getTime() + TOLERANCIA_FUTURO_MS) return null;
    if (Number.isFinite(tAut) && t < tAut) return null;
    return d.instante;
  };
  // protocolo do cancelamento: só do retEvento validado; nunca sobrescreve
  if (ev?.protocolo && !nota.protocolo_cancelamento) upd.protocolo_cancelamento = ev.protocolo;
  else if (ev?.protocolo && nota.protocolo_cancelamento !== ev.protocolo) {
    pend.push('Protocolo do cancelamento no XML diferente do já gravado — mantido o gravado.');
    detalhe.protocolo_divergente = ev.protocolo;
  }
  // protocolo da autorização: só preenche se estiver vazio (nunca troca)
  if (ev && !nota.protocolo && ev.protocolo_autorizacao) upd.protocolo = ev.protocolo_autorizacao;
  // data do cancelamento: XML (oficial) > data informada pelo provedor
  const dXml = dataAceitavel(ev?.data);
  const dProv = dataAceitavel(dados?.data_provedor);
  if (dXml) {
    if (!nota.cancelada_em) { upd.cancelada_em = dXml; detalhe.fonte_data = 'retEvento.dhRegEvento'; detalhe.data_original = ev!.data!.original; }
    else if (!xmlJaArquivado && Math.abs(Date.parse(nota.cancelada_em) - Date.parse(dXml)) >= 1000) {
      // a data gravada veio do provedor; o evento protocolado prevalece
      upd.cancelada_em = dXml; detalhe.fonte_data = 'retEvento.dhRegEvento'; detalhe.data_anterior = nota.cancelada_em;
      detalhe.data_original = ev!.data!.original;
    }
  } else if (!nota.cancelada_em && dProv) {
    upd.cancelada_em = dProv; detalhe.fonte_data = 'provedor.cancelado_em'; detalhe.data_original = dados!.data_provedor!.original;
    pend.push('Data do cancelamento informada pelo provedor, ainda não conferida no evento protocolado.');
  }
  if (ev?.data === null) pend.push('Evento sem dhRegEvento válido.');
  if (dados?.data_provedor === null && !dXml) pend.push('Data informada pelo provedor ausente ou inválida.');
  let arquivo: Arquivo | undefined;
  if (ev && dados?.xml && !xmlJaArquivado) {
    arquivo = { campo: 'xml_cancelamento_path', caminho: `${pastaDa(nota)}/${nota.chave || nota.id}-cancelamento.xml`, conteudo: dados.xml, tipo: 'application/xml' };
  }
  if (!ev && dados?.falha_documento) { pend.push('XML do evento: ' + dados.falha_documento); detalhe.falha_documento = dados.falha_documento; }
  const final = { ...nota, ...upd, ...(arquivo ? { xml_cancelamento_path: arquivo.caminho } : {}), status: 'cancelada' };
  for (const p of pendenciasDocumentais(final)) if (!pend.includes(p)) pend.push(p);
  if (ev?.protocolo) detalhe.protocolo_cancelamento = ev.protocolo;
  if (ev) detalhe.layout_evento = ev.layout;
  if (ev && !ev.protocolo && !nota.protocolo_cancelamento) {
    const p = 'Protocolo do cancelamento não informado no XML do evento (layout simplificado do sandbox, retEvento sem nProt).';
    if (!pend.includes(p)) pend.push(p);
  }
  return { upd, arquivo, pendencias: pend, detalhe };
}

function campoDataAutorizacao(nota: Nota, r: ResultadoEmissao, agora: Date, plano: Plano) {
  if (!r.autorizacao) {
    if (r.falha_autorizacao && !nota.data_autorizacao) plano.pendencias.push('Data de autorização não confirmada: ' + r.falha_autorizacao);
    return;
  }
  if (nota.protocolo && r.autorizacao.protocolo !== nota.protocolo) {
    plano.pendencias.push('Protocolo de autorização do XML diferente do gravado — data não alterada.');
    return;
  }
  const av = avaliarDataAutorizacao(r.autorizacao.data, nota.data_autorizacao, agora);
  if (av.acao === 'gravar' || av.acao === 'corrigir') {
    plano.upd.data_autorizacao = av.instante;
    if (av.acao === 'corrigir') {
      plano.eventos.push({ tipo: 'data_autorizacao', sucesso: true,
        mensagem: 'Data de autorização corrigida pelo protocolo oficial (protNFe/dhRecbto).',
        detalhe: { anterior: av.anterior, nova: av.instante, original: av.original } });
    }
  } else if (av.acao === 'pendente') plano.pendencias.push(av.motivo);
}

// Emissão / nota processando: mesmo comportamento de antes, sem relógio local na data de autorização.
export function planoEmissao(nota: Nota, r: ResultadoEmissao, agora: Date): Plano {
  const plano: Plano = { upd: {}, arquivos: [], eventos: [], pendencias: [] };
  if (r.status === 'indeterminado') {
    plano.pendencias.push(r.motivo || 'Consulta sem resposta conclusiva.');
    return plano;
  }
  if (r.status === 'cancelada') return planoCancelamentoConfirmado(nota, r, agora, 'reconciliacao');
  Object.assign(plano.upd, { status: r.status, codigo_status: r.codigo_status ?? null, motivo: r.motivo ?? null, updated_at: agora.toISOString() });
  if (r.chave) plano.upd.chave = r.chave;
  if (r.protocolo) plano.upd.protocolo = r.protocolo;
  if (r.provedor_ref) plano.upd.provedor_ref = r.provedor_ref;
  if (r.numero != null) plano.upd.numero = r.numero;
  if (r.serie != null) plano.upd.serie = r.serie;
  if (r.simulado != null) plano.upd.simulado = r.simulado;
  if (r.nova_chave_idempotencia) plano.upd.idem_rodada = Number(nota.idem_rodada || 1) + 1;
  if (r.status === 'autorizada') {
    if (r.autorizacao) campoDataAutorizacao({ ...nota, protocolo: nota.protocolo || r.protocolo }, r, agora, plano);
    else if (r.data_autorizacao && !nota.data_autorizacao) plano.upd.data_autorizacao = r.data_autorizacao;   // simulação
    else if (!nota.data_autorizacao) plano.pendencias.push('Data de autorização não confirmada' + (r.falha_autorizacao ? ': ' + r.falha_autorizacao : '.'));
  }
  const nomeBase = r.chave || `${nota.serie}-${r.numero ?? nota.numero ?? nota.id}`;
  if (r.xml && !nota.xml_path) plano.arquivos.push({ campo: 'xml_path', caminho: `${pastaDa(nota)}/${nomeBase}-nfe.xml`, conteudo: r.xml, tipo: 'application/xml' });
  if (r.pdf && !nota.pdf_path) plano.arquivos.push({ campo: 'pdf_path', caminho: `${pastaDa(nota)}/${nomeBase}-danfe.pdf`, conteudo: r.pdf, tipo: 'application/pdf' });
  plano.eventos.push({ tipo: r.status, sucesso: r.status === 'autorizada' ? true : r.status === 'processando' ? null : false,
    mensagem: `${r.codigo_status ? r.codigo_status + ' — ' : ''}${r.motivo || r.status}`,
    detalhe: plano.pendencias.length ? { pendencias: plano.pendencias } : undefined });
  return plano;
}

function planoCancelamentoConfirmado(nota: Nota, r: { cancelamento?: DadosCancelamento; motivo?: string; chave?: string; numero?: number; serie?: number; simulado?: boolean; autorizacao?: EvidenciaAutorizacao },
  agora: Date, origem: 'erp' | 'reconciliacao'): Plano {
  const plano: Plano = { upd: {}, arquivos: [], eventos: [], pendencias: [] };
  const base = { ...nota };
  if (!base.chave && r.chave) { plano.upd.chave = r.chave; base.chave = r.chave; }
  if (base.numero == null && r.numero != null) plano.upd.numero = r.numero;
  if (r.simulado != null && base.simulado == null) plano.upd.simulado = r.simulado;
  if (r.autorizacao) campoDataAutorizacao(base, r as ResultadoEmissao, agora, plano);
  const c = camposCancelamento(base, r.cancelamento, agora);
  Object.assign(plano.upd, c.upd);
  if (c.arquivo) plano.arquivos.push(c.arquivo);
  plano.pendencias.push(...c.pendencias);
  const jaCancelada = nota.status === 'cancelada';
  if (!jaCancelada) {
    plano.upd.status = 'cancelada';
    if (origem === 'reconciliacao' && nota.status !== 'cancelando') plano.upd.motivo = 'Cancelada fora do ERP — confirmado na consulta ao provedor.';
  }
  const mudou = Object.keys(plano.upd).length > 0 || plano.arquivos.length > 0;
  if (mudou) {
    plano.upd.updated_at = agora.toISOString();
    plano.eventos.push({
      tipo: origem === 'erp' ? 'cancelamento' : 'reconciliacao_cancelamento', sucesso: true,
      mensagem: (jaCancelada ? 'Documentação do cancelamento complementada.'
        : origem === 'erp' ? (r.motivo || 'Cancelamento confirmado.')
        : nota.status === 'cancelando' ? 'Cancelamento pendente confirmado na consulta ao provedor (pedido NÃO foi reenviado).'
        : 'Cancelamento feito fora do ERP reconciliado pela consulta.')
        + (plano.pendencias.length ? ' Documentação incompleta.' : ''),
      detalhe: { ...c.detalhe, pendencias: plano.pendencias },
    });
  }
  return plano;
}

// Consulta de nota já AUTORIZADA / CANCELANDO / CANCELADA (reconciliação).
export function planoReconciliacao(nota: Nota, r: ResultadoEmissao, agora: Date): Plano {
  const local = nota.status;
  if (r.status === 'cancelada') {
    const p = planoCancelamentoConfirmado(nota, r, agora, 'reconciliacao');
    p.exigirStatus = local;
    return p;
  }
  const plano: Plano = { upd: {}, arquivos: [], eventos: [], pendencias: [], exigirStatus: local };
  if (r.status === 'autorizada') {
    if (local === 'cancelada') {
      plano.eventos.push({ tipo: 'inconsistencia', sucesso: false,
        mensagem: 'O provedor informa a nota como AUTORIZADA, mas o ERP a tem como cancelada — nada foi alterado. Verifique no portal do provedor/SEFAZ.' });
      plano.pendencias.push('Situação divergente entre ERP (cancelada) e provedor (autorizada).');
      return plano;
    }
    campoDataAutorizacao(nota, r, agora, plano);
    if (r.xml && !nota.xml_path) plano.arquivos.push({ campo: 'xml_path', caminho: `${pastaDa(nota)}/${nota.chave || nota.id}-nfe.xml`, conteudo: r.xml, tipo: 'application/xml' });
    if (r.pdf && !nota.pdf_path) plano.arquivos.push({ campo: 'pdf_path', caminho: `${pastaDa(nota)}/${nota.chave || nota.id}-danfe.pdf`, conteudo: r.pdf, tipo: 'application/pdf' });
    if (local === 'cancelando') {
      const desde = Date.parse(nota.updated_at || '');
      if (Number.isFinite(desde) && agora.getTime() - desde < ESPERA_CANCELANDO_MS) {
        plano.pendencias.push('Pedido de cancelamento enviado há pouco e ainda sem confirmação — consulte de novo em alguns minutos.');
      } else {
        Object.assign(plano.upd, { status: 'autorizada', motivo_cancelamento: null,
          motivo: 'Cancelamento não confirmado pelo provedor — a nota segue AUTORIZADA.' });
        plano.eventos.push({ tipo: 'cancelamento', sucesso: false,
          mensagem: 'Consulta: o provedor mantém a nota autorizada; o pedido de cancelamento não foi efetivado. Status voltou para autorizada.' });
      }
    }
    if (Object.keys(plano.upd).length) plano.upd.updated_at = agora.toISOString();
    return plano;
  }
  // processando / rejeitada / erro / indeterminado: nunca confirma nem desfaz nada fiscal
  plano.pendencias.push(r.status === 'indeterminado'
    ? (r.motivo || 'Consulta sem resposta conclusiva.')
    : `Provedor respondeu "${r.status}" para uma nota ${local} — situação mantida.`);
  if (local === 'cancelando') plano.pendencias.push('Cancelamento ainda sem confirmação. Consulte de novo; o pedido não será reenviado.');
  if (r.status !== 'indeterminado') {
    plano.eventos.push({ tipo: 'inconsistencia', sucesso: false,
      mensagem: `Consulta: provedor respondeu "${r.status}" para nota ${local}. Nada foi alterado.` });
  }
  return plano;
}

export function planoCancelamentoErp(nota: Nota, r: ResultadoCancelamento, agora: Date): Plano {
  const p = planoCancelamentoConfirmado(nota, { cancelamento: r.cancelamento, motivo: r.motivo }, agora, 'erp');
  p.exigirStatus = 'cancelando';
  return p;
}

// ------------------------------------------------------------
// 8) Orquestração com dependências injetáveis
// ------------------------------------------------------------
export interface DepsNfe {
  lerNota(id: string): Promise<Nota>;
  /** atualiza; se exigirStatus vier, só atualiza se o status atual for esse. Devolve true se gravou. Lança em erro. */
  atualizarNota(id: string, upd: Record<string, unknown>, exigirStatus?: string): Promise<boolean>;
  salvarArquivo(caminho: string, conteudo: string | Uint8Array, tipo: string): Promise<void>;
  evento(nota_id: string | null, tipo: string, sucesso: boolean | null, mensagem: string, usuario: string, detalhe?: unknown): Promise<void>;
  provedor(nome: string): Provedor;
  agora(): Date;
}

async function eventoSeguro(deps: DepsNfe, avisos: string[], ...args: Parameters<DepsNfe['evento']>) {
  try { await deps.evento(...args); } catch (e) { avisos.push('Não consegui registrar o evento de auditoria: ' + (e as Error).message); }
}

export async function executarPlano(deps: DepsNfe, nota: Nota, plano: Plano, usuario: string): Promise<{ gravou: boolean; avisos: string[] }> {
  const avisos: string[] = [];
  const upd = { ...plano.upd };
  for (const a of plano.arquivos) {
    try { await deps.salvarArquivo(a.caminho, a.conteudo, a.tipo); upd[a.campo] = a.caminho; }
    catch (e) {
      const msg = `Arquivo ${a.campo} não foi guardado (${(e as Error).message}) — fica pendente; consulte de novo depois.`;
      plano.pendencias.push(msg);
      for (const ev of plano.eventos) ev.detalhe = { ...(ev.detalhe || {}), pendencias: plano.pendencias };
    }
  }
  let gravou = false;
  if (Object.keys(upd).length) {
    gravou = await deps.atualizarNota(nota.id, upd, plano.exigirStatus);
    if (!gravou) {
      avisos.push('A nota mudou de situação enquanto era atualizada — nada foi gravado. Consulte de novo.');
      return { gravou, avisos };
    }
  }
  for (const ev of plano.eventos) await eventoSeguro(deps, avisos, nota.id, ev.tipo, ev.sucesso, ev.mensagem, usuario, ev.detalhe);
  return { gravou, avisos };
}

export async function consultarNota(deps: DepsNfe, nota_id: string, usuario: string) {
  const nota = await deps.lerNota(nota_id);
  const reconciliavel = ['autorizada', 'cancelando'].includes(nota.status)
    || (nota.status === 'cancelada' && pendenciasDocumentais(nota).length > 0);
  if (nota.status !== 'processando' && !reconciliavel) return { ok: true, nota, pendencias: pendenciasDocumentais(nota) };
  let r: ResultadoEmissao;
  try { r = await deps.provedor(nota.provedor).consultar(nota); }
  catch (e) { r = { status: 'indeterminado', motivo: 'Falha ao consultar o provedor: ' + (e as Error).message }; }
  const agora = deps.agora();
  let plano: Plano;
  if (nota.status === 'processando') {
    const mudou = r.status !== nota.status || (r.chave ?? null) !== (nota.chave ?? null) || (r.motivo ?? null) !== (nota.motivo ?? null);
    plano = mudou || r.status === 'cancelada' ? planoEmissao(nota, r, agora) : { upd: {}, arquivos: [], eventos: [], pendencias: [] };
    plano.exigirStatus = 'processando';
  } else plano = planoReconciliacao(nota, r, agora);
  let res: { gravou: boolean; avisos: string[] };
  try { res = await executarPlano(deps, nota, plano, usuario); }
  catch (e) {
    return { ok: false, erro: 'Consulta feita, mas não consegui gravar no ERP: ' + (e as Error).message + '. Nada foi reenviado ao provedor; tente consultar de novo.' };
  }
  const atual = await deps.lerNota(nota_id);
  const pend = [...new Set([...plano.pendencias, ...pendenciasDocumentais(atual)])];
  return { ok: true, nota: atual, pendencias: pend, avisos: res.avisos };
}

export async function cancelarNota(deps: DepsNfe, nota_id: string, justificativa: unknown, usuario: string) {
  const just = String(justificativa || '').trim().replace(/\s+/g, ' ');
  if (just.length < 15 || just.length > 255) return { ok: false, erro: 'A justificativa precisa ter de 15 a 255 caracteres (regra da SEFAZ).' };
  const nota = await deps.lerNota(nota_id);
  if (nota.status === 'cancelando') {
    return { ok: false, pendente: true, erro: 'Já existe um pedido de cancelamento sem confirmação. Use "Atualizar status" para conferir no provedor — o pedido não será reenviado.' };
  }
  if (nota.status !== 'autorizada') return { ok: false, erro: `Só nota autorizada pode ser cancelada (esta está: ${nota.status}).` };
  const avisos: string[] = [];
  const prov = deps.provedor(nota.provedor);

  // data oficial da autorização (nunca o relógio local nem a data de criação)
  let verif: Awaited<ReturnType<Provedor['verificarAutorizacao']>>;
  try { verif = await prov.verificarAutorizacao(nota); }
  catch (e) { verif = { ok: false, motivo: (e as Error).message }; }
  const agora = deps.agora();
  if (!verif.ok) {
    await eventoSeguro(deps, avisos, nota.id, 'data_autorizacao', false, 'Cancelamento não enviado: data de autorização não confirmada — ' + verif.motivo, usuario);
    return { ok: false, erro: 'Não consegui confirmar a data/hora oficial da autorização (' + verif.motivo + '). O cancelamento NÃO foi enviado. Clique em "Atualizar status" e tente de novo; se persistir, verifique no portal do provedor.' };
  }
  if (verif.valor.evidencia && nota.protocolo && verif.valor.evidencia.protocolo !== nota.protocolo) {
    return { ok: false, erro: 'O protocolo de autorização no XML não confere com o gravado no ERP. O cancelamento NÃO foi enviado — verifique a nota.' };
  }
  const av = avaliarDataAutorizacao(verif.valor.data, nota.data_autorizacao, agora);
  if (av.acao === 'pendente') {
    await eventoSeguro(deps, avisos, nota.id, 'data_autorizacao', false, 'Cancelamento não enviado: ' + av.motivo, usuario);
    return { ok: false, erro: av.motivo + ' O cancelamento NÃO foi enviado.' };
  }
  if (av.acao === 'gravar' || av.acao === 'corrigir') {
    await deps.atualizarNota(nota.id, { data_autorizacao: av.instante, updated_at: agora.toISOString() }, 'autorizada');
    if (av.acao === 'corrigir') {
      await eventoSeguro(deps, avisos, nota.id, 'data_autorizacao', true, 'Data de autorização corrigida pelo protocolo oficial (protNFe/dhRecbto).', usuario,
        { anterior: av.anterior, nova: av.instante, original: av.original });
    }
  }
  const prazo = prazoCancelamento(av.instante, agora);
  if (!prazo.permitido) return { ok: false, erro: prazo.erro };

  // marca "cancelando" só se ainda estiver autorizada (evita dois pedidos ao mesmo tempo)
  const marcou = await deps.atualizarNota(nota.id, { status: 'cancelando', motivo_cancelamento: just, updated_at: agora.toISOString() }, 'autorizada');
  if (!marcou) return { ok: false, erro: 'A nota mudou de situação — atualize a lista. Nada foi enviado.' };
  const emCancelamento = { ...nota, status: 'cancelando', motivo_cancelamento: just, data_autorizacao: av.instante };

  let r: ResultadoCancelamento;
  try { r = await prov.cancelar(emCancelamento, just); }
  catch (e) { r = { desfecho: 'pendente', motivo: 'Sem resposta conclusiva do provedor: ' + (e as Error).message }; }

  if (r.desfecho === 'recusado') {
    await deps.atualizarNota(nota.id, { status: 'autorizada', motivo_cancelamento: null, updated_at: deps.agora().toISOString() }, 'cancelando');
    await eventoSeguro(deps, avisos, nota.id, 'cancelamento', false, r.motivo || 'Cancelamento não aceito.', usuario, { justificativa: just, codigo: r.codigo ?? null });
    return { ok: false, erro: r.motivo || 'Cancelamento não aceito.', avisos };
  }
  if (r.desfecho === 'pendente') {
    await eventoSeguro(deps, avisos, nota.id, 'cancelamento', null,
      'Cancelamento PENDENTE: ' + (r.motivo || 'sem confirmação') + ' — a nota fica "cancelando" até a consulta confirmar. Não reenviar.', usuario,
      { justificativa: just, codigo: r.codigo ?? null });
    return { ok: false, pendente: true, avisos,
      erro: 'O provedor não confirmou o cancelamento (' + (r.motivo || 'sem resposta') + '). A nota ficou "Cancelando": clique em "Atualizar status" em alguns minutos. NÃO peça o cancelamento de novo.' };
  }
  const plano = planoCancelamentoErp(emCancelamento, r, deps.agora());
  for (const ev of plano.eventos) ev.detalhe = { ...(ev.detalhe || {}), justificativa: just };
  try {
    const res = await executarPlano(deps, emCancelamento, plano, usuario);
    avisos.push(...res.avisos);
  } catch (e) {
    await eventoSeguro(deps, avisos, nota.id, 'cancelamento', true,
      'Cancelamento CONFIRMADO pelo provedor, mas a gravação no ERP falhou: ' + (e as Error).message + '. Recuperável por "Atualizar status".', usuario,
      { justificativa: just });
    return { ok: false, pendente: true, avisos,
      erro: 'O cancelamento foi CONFIRMADO pelo provedor, mas não consegui gravar no ERP. Clique em "Atualizar status" para concluir — NÃO cancele de novo.' };
  }
  return { ok: true, nota: await deps.lerNota(nota.id), pendencias: plano.pendencias, avisos };
}
