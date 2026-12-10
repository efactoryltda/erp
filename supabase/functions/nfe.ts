// ============================================================
// ERP E-Factory — Edge Function: nfe  (Lote 11 — Nota Fiscal + SysVelox)
//
// Único ponto que GRAVA notas fiscais. O navegador só lê.
// Chamada pelo ERP (usuário logado) com POST { acao, ... }:
//   { acao: 'emitir',           pedido_id }
//   { acao: 'consultar',        nota_id }               (atualiza status)
//   { acao: 'cancelar',         nota_id, justificativa } (15 a 255 letras)
//   { acao: 'email',            nota_id, email? }
//   { acao: 'limpar_simulacao' }                         (só notas de simulação)
//   { acao: 'teste_sysvelox' }                           (emite 1 nota de TESTE no sandbox)
//   { acao: 'sysvelox_status' }                          (série e numeração da NF-e na SysVelox)
//   { acao: 'sysvelox_serie' }                           (grava na SysVelox a série configurada no ERP)
//
// Segurança: "Verify JWT" fica DESLIGADO no painel (padrão do projeto),
// mas esta função confere o login de verdade (auth.getUser) e recusa
// quem não estiver logado no ERP.
//
// Plataforma emissora ("provedor"): peça trocável.
//   • simulacao — não sai do ERP; XML marcado "SEM VALOR FISCAL".
//   • sysvelox  — SysVelox Fiscal API (https://api.sysvelox.com).
//     Segredos (Supabase → Edge Functions → Secrets, NUNCA no código):
//       SYSVELOX_API_KEY     chave sk_test_... (sandbox) ou sk_live_... (produção)
//       SYSVELOX_COMPANY_ID  UUID da empresa (Minha conta → Empresas)
//     A chave decide o ambiente (sk_test_ = sandbox, sk_live_ = SEFAZ). O ERP exige que ela
//     seja do mesmo ambiente da configuração/nota; o "Testar SysVelox" só roda com sk_test_.
//     Valores sempre em CENTAVOS inteiros; Idempotency-Key estável por nota.
// ============================================================
import { createClient } from 'npm:@supabase/supabase-js@2';
// Núcleo do fluxo de consulta/cancelamento (enviar JUNTO no deploy, mesmo diretório)
import {
  type Nota, type ResultadoEmissao, type ResultadoCancelamento, type Provedor, type DepsNfe,
  interpretarConsultaSysVelox, interpretarCancelamentoSysVelox, classificarErroCancelamento, buscarEventoCancelamento,
  type ArquivosConsulta, type DadosCancelamento,
  validarXmlAutorizacao, validarXmlEventoCancelamento, parseDataHoraFiscal,
  planoEmissao, executarPlano, consultarNota, cancelarNota,
} from './nfe-nucleo.ts';

// Proteção contra o erro intermitente "JWT issued at future" (PGRST303) —
// mesmo padrão das outras funções do projeto.
const ESPERAS_RETRY_SUPABASE_MS = [300, 1000, 2500, 5000, 10000];
async function fetchComRetrySupabase(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  for (let tentativa = 0; ; tentativa++) {
    const resp = await fetch(input, init);
    if (resp.status !== 401 || tentativa >= ESPERAS_RETRY_SUPABASE_MS.length) return resp;
    const corpo = await resp.clone().text();
    if (!corpo.includes('PGRST303') && !/issued at future/i.test(corpo)) return resp;
    await new Promise((r) => setTimeout(r, ESPERAS_RETRY_SUPABASE_MS[tentativa]));
  }
}

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const supabase = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  global: { fetch: fetchComRetrySupabase },
  auth: { persistSession: false },
});

const BUCKET = 'notas-fiscais';
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
function resposta(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), { status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } });
}

// ------------------------------------------------------------
// Tipos e utilidades
// ------------------------------------------------------------
// (tipos Nota / ResultadoEmissao / ResultadoCancelamento / Provedor: ver nfe-nucleo.ts)

function xmlEsc(v: unknown): string {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]!));
}
const n2 = (v: unknown) => Number(v ?? 0).toFixed(2);
const n4 = (v: unknown) => Number(v ?? 0).toFixed(4);
const soDigitos = (v: unknown) => String(v ?? '').replace(/\D/g, '');

// data/hora de Brasília no formato da NF-e (AAAA-MM-DDThh:mm:ss-03:00)
function agoraBrasilia(): { iso: string; aamm: string; anoMes: string } {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  const p = Object.fromEntries(f.formatToParts(new Date()).map((x) => [x.type, x.value]));
  return {
    iso: `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}-03:00`,
    aamm: `${p.year.slice(2)}${p.month}`,
    anoMes: `${p.year}-${p.month}`,
  };
}

// Chave de acesso (44 dígitos) com dígito verificador módulo 11 — layout oficial.
function montarChave(cUF: string, aamm: string, cnpj: string, modelo: number, serie: number, numero: number, tpEmis = 1): string {
  let cNF = '';
  do { cNF = String(Math.floor(Math.random() * 1e8)).padStart(8, '0'); } while (cNF === String(numero).padStart(8, '0').slice(-8));
  const base = cUF + aamm + cnpj.padStart(14, '0') + String(modelo).padStart(2, '0') + String(serie).padStart(3, '0')
    + String(numero).padStart(9, '0') + String(tpEmis) + cNF;
  if (base.length !== 43) throw new Error('Chave de acesso com tamanho errado: ' + base.length);
  let soma = 0, peso = 2;
  for (let i = base.length - 1; i >= 0; i--) { soma += Number(base[i]) * peso; peso = peso === 9 ? 2 : peso + 1; }
  const resto = soma % 11;
  const dv = resto < 2 ? 0 : 11 - resto;
  return base + dv;
}

const COD_UF: Record<string, string> = {
  RO: '11', AC: '12', AM: '13', RR: '14', PA: '15', AP: '16', TO: '17', MA: '21', PI: '22', CE: '23', RN: '24', PB: '25',
  PE: '26', AL: '27', SE: '28', BA: '29', MG: '31', ES: '32', RJ: '33', SP: '35', PR: '41', SC: '42', RS: '43', MS: '50',
  MT: '51', GO: '52', DF: '53',
};

// Forma de pagamento do ERP → código tPag da NF-e
function codigoPagamento(forma: string | null | undefined): string {
  const f = (forma || '').toLowerCase();
  if (f.includes('pix')) return '17';
  if (f.includes('dinheiro')) return '01';
  if (f.includes('crédito') || f.includes('credito')) return '03';
  if (f.includes('débito') || f.includes('debito')) return '04';
  if (f.includes('boleto')) return '15';
  if (f.includes('transfer')) return '18';
  return '99';
}

// ------------------------------------------------------------
// PROVEDOR: SIMULAÇÃO — não fala com a SEFAZ. Serve para testar o fluxo
// completo do ERP (status, numeração, XML, ZIP, cancelamento) sem custo.
// Tudo que ele gera é marcado "SIMULAÇÃO — SEM VALOR FISCAL".
// ------------------------------------------------------------
const provedorSimulacao: Provedor = {
  async emitir(nota) {
    const d = nota.dados;
    const t = agoraBrasilia();
    const chave = montarChave(COD_UF[d.emitente.uf] || '35', t.aamm, d.emitente.cnpj, 55, nota.serie, nota.numero);
    const protocolo = 'SIM' + Date.now();
    const itensXml = (d.itens as any[]).map((it) => `
      <det nItem="${it.n}">
        <prod>
          <cProd>${xmlEsc(it.codigo)}</cProd><cEAN>${xmlEsc(it.gtin || 'SEM GTIN')}</cEAN><xProd>${xmlEsc(it.descricao)}</xProd>
          <NCM>${xmlEsc(it.ncm)}</NCM>${it.cest ? `<CEST>${xmlEsc(it.cest)}</CEST>` : ''}<CFOP>${xmlEsc(it.cfop)}</CFOP>
          <uCom>${xmlEsc(it.unidade)}</uCom><qCom>${n4(it.quantidade)}</qCom><vUnCom>${Number(it.valor_unitario).toFixed(4)}</vUnCom>
          <vProd>${n2(it.valor_bruto)}</vProd><cEANTrib>${xmlEsc(it.gtin || 'SEM GTIN')}</cEANTrib><uTrib>${xmlEsc(it.unidade)}</uTrib>
          <qTrib>${n4(it.quantidade)}</qTrib><vUnTrib>${Number(it.valor_unitario).toFixed(4)}</vUnTrib>
          ${Number(it.valor_frete) > 0 ? `<vFrete>${n2(it.valor_frete)}</vFrete>` : ''}${Number(it.valor_desconto) > 0 ? `<vDesc>${n2(it.valor_desconto)}</vDesc>` : ''}
          <indTot>1</indTot>
        </prod>
        <imposto><ICMS><ICMSSN102><orig>${xmlEsc(it.origem)}</orig><CSOSN>${xmlEsc(it.csosn)}</CSOSN></ICMSSN102></ICMS></imposto>
      </det>`).join('');
    const dest = d.destinatario || {};
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!-- SIMULAÇÃO DO ERP E-FACTORY — SEM VALOR FISCAL — NÃO FOI ENVIADA À SEFAZ -->
<nfeProc versao="4.00" xmlns="http://www.portalfiscal.inf.br/nfe">
  <NFe>
    <infNFe Id="NFe${chave}" versao="4.00">
      <ide>
        <cUF>${chave.slice(0, 2)}</cUF><cNF>${chave.slice(35, 43)}</cNF><natOp>${xmlEsc(d.natureza_operacao)}</natOp>
        <mod>55</mod><serie>${nota.serie}</serie><nNF>${nota.numero}</nNF><dhEmi>${t.iso}</dhEmi><tpNF>1</tpNF>
        <idDest>${d.destino}</idDest><cMunFG>${xmlEsc(d.emitente.codigo_municipio)}</cMunFG><tpImp>1</tpImp><tpEmis>1</tpEmis>
        <cDV>${chave.slice(43)}</cDV><tpAmb>2</tpAmb><finNFe>1</finNFe><indFinal>${d.consumidor_final}</indFinal>
        <indPres>${d.indicador_presenca}</indPres><procEmi>0</procEmi><verProc>ERP-EFACTORY-SIMULACAO</verProc>
      </ide>
      <emit>
        <CNPJ>${xmlEsc(d.emitente.cnpj)}</CNPJ><xNome>${xmlEsc(d.emitente.razao_social)}</xNome>
        <enderEmit><xLgr>${xmlEsc(d.emitente.logradouro)}</xLgr><nro>${xmlEsc(d.emitente.numero)}</nro><xBairro>${xmlEsc(d.emitente.bairro)}</xBairro>
          <cMun>${xmlEsc(d.emitente.codigo_municipio)}</cMun><xMun>${xmlEsc(d.emitente.municipio)}</xMun><UF>${xmlEsc(d.emitente.uf)}</UF><CEP>${xmlEsc(d.emitente.cep)}</CEP></enderEmit>
        <IE>${xmlEsc(soDigitos(d.emitente.ie))}</IE><CRT>${d.emitente.crt}</CRT>
      </emit>
      <dest>
        ${String(dest.documento || '').length === 14 ? `<CNPJ>${xmlEsc(dest.documento)}</CNPJ>` : `<CPF>${xmlEsc(dest.documento)}</CPF>`}
        <xNome>${xmlEsc(dest.nome)}</xNome>
        <enderDest><xLgr>${xmlEsc(dest.logradouro)}</xLgr><nro>${xmlEsc(dest.numero)}</nro><xBairro>${xmlEsc(dest.bairro)}</xBairro>
          <cMun>${xmlEsc(dest.codigo_municipio)}</cMun><xMun>${xmlEsc(dest.municipio)}</xMun><UF>${xmlEsc(dest.uf)}</UF><CEP>${xmlEsc(dest.cep)}</CEP></enderDest>
        <indIEDest>${dest.indicador_ie}</indIEDest>${dest.ie && dest.indicador_ie === 1 ? `<IE>${xmlEsc(dest.ie)}</IE>` : ''}
        ${dest.email ? `<email>${xmlEsc(dest.email)}</email>` : ''}
      </dest>${itensXml}
      <total><ICMSTot><vProd>${n2(d.totais.produtos)}</vProd><vFrete>${n2(d.totais.frete)}</vFrete><vDesc>${n2(d.totais.desconto)}</vDesc><vNF>${n2(d.totais.total)}</vNF></ICMSTot></total>
      <transp><modFrete>${d.transporte.modalidade_frete}</modFrete></transp>
      <pag><detPag><tPag>${codigoPagamento(d.pagamento?.forma)}</tPag><vPag>${n2(d.pagamento?.valor)}</vPag></detPag></pag>
      <infAdic><infCpl>${xmlEsc('SIMULACAO - SEM VALOR FISCAL. ' + (d.informacoes_complementares || ''))}</infCpl></infAdic>
    </infNFe>
  </NFe>
  <protNFe versao="4.00"><infProt><tpAmb>2</tpAmb><chNFe>${chave}</chNFe><dhRecbto>${t.iso}</dhRecbto><nProt>${protocolo}</nProt><cStat>100</cStat><xMotivo>SIMULACAO - Autorizado o uso da NF-e (sem valor fiscal)</xMotivo></infProt></protNFe>
</nfeProc>
`;
    return {
      status: 'autorizada', codigo_status: '100', motivo: 'SIMULAÇÃO — autorizada (sem valor fiscal, não foi à SEFAZ)',
      chave, protocolo, data_autorizacao: new Date().toISOString(), provedor_ref: 'sim-' + nota.id, xml,
    };
  },
  async consultar(nota) {
    // Simulação não tem "outro lado": nada muda. Um "cancelando" que ficou para trás
    // (falha de gravação) volta para autorizada depois da espera — sem valor fiscal.
    if (nota.status === 'autorizada' || nota.status === 'cancelando') return { status: 'autorizada' };
    if (nota.status === 'cancelada') return { status: 'cancelada', cancelamento: {} };
    return { status: nota.status, codigo_status: nota.codigo_status, motivo: nota.motivo, chave: nota.chave, protocolo: nota.protocolo };
  },
  async verificarAutorizacao(nota) {
    // na simulação a "autorização" é o próprio ERP: a data gravada na emissão é a referência
    const data = parseDataHoraFiscal(nota.data_autorizacao);
    return data ? { ok: true, valor: { data } } : { ok: false, motivo: 'Nota de simulação sem data de autorização gravada.' };
  },
  async cancelar(nota, justificativa) {
    const t = agoraBrasilia();
    const protocolo = 'SIMCANC' + Date.now();
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!-- SIMULAÇÃO DO ERP E-FACTORY — SEM VALOR FISCAL — NÃO FOI ENVIADA À SEFAZ -->
<procEventoNFe versao="1.00" xmlns="http://www.portalfiscal.inf.br/nfe">
  <evento versao="1.00"><infEvento Id="ID110111${nota.chave}01"><tpAmb>2</tpAmb><CNPJ>${xmlEsc(nota.cnpj_emitente)}</CNPJ>
    <chNFe>${nota.chave}</chNFe><dhEvento>${t.iso}</dhEvento><tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento>
    <detEvento versao="1.00"><descEvento>Cancelamento</descEvento><nProt>${xmlEsc(nota.protocolo)}</nProt><xJust>${xmlEsc(justificativa)}</xJust></detEvento>
  </infEvento></evento>
  <retEvento versao="1.00"><infEvento><tpAmb>2</tpAmb><cStat>135</cStat><xMotivo>SIMULACAO - Evento registrado</xMotivo><chNFe>${nota.chave}</chNFe><tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento><dhRegEvento>${t.iso}</dhRegEvento><nProt>${protocolo}</nProt></infEvento></retEvento>
</procEventoNFe>
`;
    // passa pelo MESMO validador do evento real (aceitando só o protocolo "SIMCANC…" da simulação)
    const v = validarXmlEventoCancelamento(xml, nota.chave, { protocoloAutorizacao: nota.protocolo || null, simulacao: true });
    return {
      desfecho: 'confirmado', motivo: 'SIMULAÇÃO — cancelamento registrado (sem valor fiscal)',
      cancelamento: v.ok ? { evidencia: v.valor, xml } : { falha_documento: v.motivo },
    };
  },
  async enviarEmail(_nota, email) {
    return { ok: true, mensagem: `SIMULAÇÃO: nenhum e-mail foi enviado de verdade (seria para ${email}).` };
  },
};

// ------------------------------------------------------------
// PROVEDOR: SYSVELOX — https://api.sysvelox.com (referência: llms-full.txt)
// ------------------------------------------------------------
const SV_BASE = 'https://api.sysvelox.com';
// Contrato de cancelamento/eventos (suporte SysVelox, 19/11/2026 + doc pública seção 14):
//   • GET /v1/notas/{id}/xml devolve SEMPRE o XML autorizado original (não muda após cancelar).
//   • O XML do evento de cancelamento (procEventoNFe) vem de GET /v1/notas/{id}/eventos;
//     cada item da lista tem "xml_url" (único campo da lista documentado publicamente).
//   • O "protocol" do WEBHOOK nfe.cancelled é o protocolo de AUTORIZAÇÃO; o protocolo do
//     cancelamento só existe no XML do evento (retEvento/infEvento/nProt).
//   • Não confirmado: o que o "protocolo" do GET /v1/notas/{id} carrega quando cancelada.
class ErroSysVelox extends Error {
  constructor(public http: number, public codigo: string, mensagem: string, public campo?: string) { super(mensagem); }
}
function svChave(): string {
  const k = Deno.env.get('SYSVELOX_API_KEY') || '';
  if (!k) throw new Error('Falta o segredo SYSVELOX_API_KEY no Supabase (Edge Functions → Secrets).');
  if (!k.startsWith('sk_test_') && !k.startsWith('sk_live_')) {
    throw new Error('A chave da SysVelox no Supabase não é reconhecida (precisa começar com sk_test_ ou sk_live_).');
  }
  return k;
}
// Ambiente da chave em uso: a SysVelox decide o ambiente PELA CHAVE (sk_test_ = sandbox, sk_live_ = produção/SEFAZ)
function svAmbienteChave(): 'homologacao' | 'producao' {
  svChave();
  return (Deno.env.get('SYSVELOX_API_KEY') || '').startsWith('sk_live_') ? 'producao' : 'homologacao';
}
const NOME_AMB: Record<string, string> = { homologacao: 'TESTE (sandbox)', producao: 'PRODUÇÃO' };
// Trava: a chave tem que ser do MESMO ambiente da nota/configuração — senão nada é enviado.
// Evita, por exemplo, que uma nota "de teste" saia na SEFAZ de verdade com a chave de produção.
function svExigirAmbiente(ambiente: string): void {
  const daChave = svAmbienteChave();
  if (ambiente !== daChave) {
    throw new Error(`A chave da SysVelox no Supabase é de ${NOME_AMB[daChave]}, mas ${ambiente === 'producao' || ambiente === 'homologacao' ? 'o ERP está em ' + NOME_AMB[ambiente] : 'esta nota é de ' + ambiente}. Nada foi enviado — deixe os dois iguais (Notas fiscais → Configuração, ou o secret SYSVELOX_API_KEY).`);
  }
}
// Chave em uso é de TESTE (sandbox)? Só isso libera o layout simplificado do evento de cancelamento.
function svSandbox(): boolean {
  return (Deno.env.get('SYSVELOX_API_KEY') || '').startsWith('sk_test_');
}
function svEmpresa(): string {
  const id = Deno.env.get('SYSVELOX_COMPANY_ID') || '';
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Falta (ou está errado) o segredo SYSVELOX_COMPANY_ID no Supabase.');
  return id;
}
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Chamada à API com tratamento de erro padronizado {"error":{"code","message","field"}}
async function svFetch(caminho: string, init: RequestInit & { idempotencia?: string; aceitar?: string } = {}, tentativa = 0): Promise<Response> {
  const headers: Record<string, string> = { 'Authorization': 'Bearer ' + svChave(), 'Accept': init.aceitar || 'application/json' };
  if (init.body) headers['Content-Type'] = 'application/json';
  if (init.idempotencia) headers['Idempotency-Key'] = init.idempotencia;
  let resp: Response;
  try {
    resp = await fetch(SV_BASE + caminho, { ...init, headers });
  } catch (e) {
    throw new ErroSysVelox(0, 'SEM_CONEXAO', 'Sem conexão com a SysVelox: ' + (e as Error).message);
  }
  if (resp.status === 429 && tentativa < 2) {
    const s = Math.min(Number(resp.headers.get('Retry-After')) || 2, 10);   // respeita o Retry-After (até 10 s aqui dentro)
    await espera(s * 1000);
    return svFetch(caminho, init, tentativa + 1);
  }
  if (resp.ok) return resp;
  let corpo: any = null;
  try { corpo = await resp.json(); } catch { /* sem corpo JSON */ }
  const e = corpo?.error || {};
  const msgs: Record<number, string> = {
    401: 'Chave da SysVelox inválida ou revogada.',
    402: 'Franquia mensal do plano gratuito da SysVelox esgotada (100 notas). Volta no dia 1º ou com upgrade.',
    429: 'Limite de pedidos da SysVelox atingido agora — tente de novo em instantes.',
  };
  throw new ErroSysVelox(resp.status, e.code || ('HTTP_' + resp.status), e.message || msgs[resp.status] || `Erro HTTP ${resp.status} da SysVelox.`, e.field);
}
async function svJson(caminho: string, init: RequestInit & { idempotencia?: string } = {}) {
  return await (await svFetch(caminho, init)).json();
}

const centavos = (v: unknown) => Math.round(Number(v) * 100);
function formaSysVelox(forma: string | null | undefined): string {
  const f = (forma || '').toLowerCase();
  if (!f) return 'sem_pagamento';              // é o que o Tiny manda hoje (tPag 90) quando não há forma
  if (f.includes('pix')) return 'pix';
  if (f.includes('dinheiro')) return 'dinheiro';
  if (f.includes('crédito') || f.includes('credito')) return 'cartao_credito';
  if (f.includes('débito') || f.includes('debito')) return 'cartao_debito';
  if (f.includes('boleto')) return 'boleto';
  if (f.includes('transfer')) return 'transferencia';
  return 'outros';
}

// Monta o corpo do POST /v1/nfe a partir da "foto" da nota (nfe_preparar)
function corpoNfeSysVelox(d: any): Record<string, unknown> {
  const dest = d.destinatario || {};
  const destinatario: Record<string, unknown> = {
    documento: String(dest.documento || ''),
    nome: dest.nome,
    endereco: {
      logradouro: dest.logradouro, numero: dest.numero, complemento: dest.complemento || undefined, bairro: dest.bairro,
      codigo_municipio: dest.codigo_municipio, municipio_nome: dest.municipio, uf: dest.uf, cep: dest.cep,
    },
  };
  if (Number(dest.indicador_ie) === 1 && dest.ie) destinatario.inscricao_estadual = dest.ie;
  const corpo: Record<string, unknown> = {
    company_id: svEmpresa(),
    nat_op: d.natureza_operacao,
    finalidade: 1,
    ind_final: Number(d.consumidor_final) === 1 ? 1 : 0,
    ind_pres: Number(d.indicador_presenca),
    modalidade_frete: Number(d.transporte?.modalidade_frete ?? 9),
    payment_method: formaSysVelox(d.pagamento?.forma),
    destinatario,
    items: (d.itens as any[]).map((it) => {
      const item: Record<string, unknown> = {
        description: it.descricao,
        ncm: it.ncm,
        cfop: it.cfop,
        unit: it.unidade,
        quantity: Number(it.quantidade),
        unit_price_cents: centavos(it.valor_unitario),
        csosn: it.csosn,
        cst_pis: it.cst_pis,
        cst_cofins: it.cst_cofins,
        origem_mercadoria: Number(it.origem ?? 0),
      };
      if (it.cest) item.cest = it.cest;
      return item;
    }),
  };
  const frete = centavos(d.totais?.frete), desconto = centavos(d.totais?.desconto);
  if (frete > 0) corpo.freight_cents = frete;          // a API rateia nos itens
  if (desconto > 0) corpo.discount_cents = desconto;   // a API rateia nos itens
  const info = textoComplementar(d.informacoes_complementares);
  if (info) corpo.informacoes_complementares = info;   // infCpl (ex.: texto do Simples Nacional)
  return corpo;
}

// Texto livre das "informações complementares" (infCpl): sem espaços sobrando, até 5000 caracteres (limite da API)
function textoComplementar(v: unknown): string {
  return String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 5000);
}

// ------------------------------------------------------------
// Série da NF-e na SysVelox
// A série usada na emissão é a "serie_nfe" do CADASTRO da empresa na SysVelox
// (o POST /v1/nfe não tem campo de série). O portal não mostra esse campo, e o
// PUT /v1/empresas/{cnpj} exige o cadastro COMPLETO — montado aqui a partir da
// configuração fiscal do ERP. A numeração de cada série fica em "numeracao".
// ------------------------------------------------------------
async function svStatusEmpresa() {
  const { data: c, error } = await supabase.from('fiscal_config').select('*').eq('id', 1).single();
  if (error || !c) throw new Error('Configuração fiscal não encontrada.');
  const r = await svJson(`/v1/empresas/${c.cnpj}`);
  const emp = r?.empresa ?? r;                                 // aceita a resposta com ou sem o envelope "empresa"
  const numeracao = (Array.isArray(emp.numeracao) ? emp.numeracao : [])
    .filter((n: any) => Number(n.modelo) === 55)
    .map((n: any) => ({ serie: Number(n.serie), ambiente: n.ambiente ?? null, ultimo_numero: Number(n.ultimo_numero ?? 0) }));
  return {
    c, emp,
    status: {
      ok: true, ambiente_chave: svAmbienteChave(), razao_social: emp.razao_social ?? null, cnpj: emp.cnpj ?? c.cnpj,
      serie_sysvelox: emp.serie_nfe ?? null, serie_erp: Number(c.serie),
      bate: Number(emp.serie_nfe) === Number(c.serie), numeracao,
    },
  };
}

function corpoEmpresaSysVelox(c: any, serieNfe: number, emp: any): Record<string, unknown> {
  const t = (v: unknown) => { const s = String(v ?? '').trim(); return s === '' ? null : s; };
  const faltando: string[] = [];
  const obrig: Record<string, unknown> = {
    'razão social': t(c.razao_social), 'UF': t(c.uf), 'código IBGE do município': t(c.codigo_municipio),
    'rua': t(c.logradouro), 'número': t(c.numero), 'bairro': t(c.bairro), 'município': t(c.municipio), 'CEP': t(c.cep),
  };
  for (const [k, v] of Object.entries(obrig)) if (!v) faltando.push(k);
  if (faltando.length) throw new Error('Configuração fiscal incompleta para enviar à SysVelox: falta ' + faltando.join(', ') + '.');
  if (!/^\d{7}$/.test(String(c.codigo_municipio)) || !/^\d{8}$/.test(String(c.cep))) throw new Error('Código IBGE (7 dígitos) ou CEP (8 dígitos) inválido na configuração.');
  if (!Number.isInteger(serieNfe) || serieNfe < 1 || serieNfe > 999) throw new Error('A SysVelox aceita série de 1 a 999.');
  const corpo: Record<string, unknown> = {
    razao_social: t(c.razao_social), nome_fantasia: t(c.nome_fantasia),
    inscricao_estadual: t(c.ie), inscricao_municipal: t(c.im),
    crt: Number(c.crt), uf: t(c.uf), ibge_codigo_municipio: t(c.codigo_municipio),
    logradouro: t(c.logradouro), numero: t(c.numero), complemento: t(c.complemento), bairro: t(c.bairro),
    municipio_nome: t(c.municipio), cep: t(c.cep),
    serie_nfe: serieNfe,
  };
  // mantém as séries de NFC-e e NFS-e que já estão lá (o PUT substitui o cadastro inteiro)
  if (emp?.serie_nfce != null) corpo.serie_nfce = Number(emp.serie_nfce);
  if (emp?.serie_nfse != null) corpo.serie_nfse = Number(emp.serie_nfse);
  return corpo;
}

async function svConsultarEmpresa() {
  try {
    return (await svStatusEmpresa()).status;
  } catch (e) {
    const msg = e instanceof ErroSysVelox ? `${e.codigo}: ${e.message}` : (e as Error).message;
    return { ok: false, erro: msg };
  }
}

async function svDefinirSerie(usuario: string) {
  try {
    const { c, emp, status } = await svStatusEmpresa();
    if (status.bate) return { ...status, mensagem: `A SysVelox já está na série ${c.serie}. Nada foi alterado.` };
    const corpo = corpoEmpresaSysVelox(c, Number(c.serie), emp);
    await svJson(`/v1/empresas/${c.cnpj}`, { method: 'PUT', body: JSON.stringify(corpo) });
    const depois = (await svStatusEmpresa()).status;          // confere o que ficou gravado lá
    if (!depois.bate) {
      await evento(null, 'sysvelox_serie', false, `A SysVelox respondeu, mas a série continua ${depois.serie_sysvelox}.`, usuario);
      return { ...depois, ok: false, erro: `A SysVelox não confirmou a troca: a série lá continua ${depois.serie_sysvelox}.` };
    }
    await evento(null, 'sysvelox_serie', true, `Série da NF-e na SysVelox: ${status.serie_sysvelox ?? '?'} → ${depois.serie_sysvelox}.`, usuario,
      { antes: status.serie_sysvelox, depois: depois.serie_sysvelox });
    return { ...depois, mensagem: `Série da NF-e na SysVelox trocada de ${status.serie_sysvelox ?? '?'} para ${depois.serie_sysvelox}.` };
  } catch (e) {
    const msg = e instanceof ErroSysVelox ? `${e.codigo}: ${e.message}${e.campo ? ` (campo: ${e.campo})` : ''}` : (e as Error).message;
    await evento(null, 'sysvelox_serie', false, msg, usuario);
    return { ok: false, erro: msg };
  }
}

// Lê o documento na SysVelox e traduz o status para o do ERP.
// A tradução (incluindo validação dos XMLs e datas) fica em nfe-nucleo.ts.
//   estrito = emissão: falha ao baixar XML/PDF de nota autorizada continua sendo erro (comportamento anterior).
async function svResultado(id: string, nota: Nota, opcoes: { xml?: boolean; pdf?: boolean; estrito?: boolean } = {}): Promise<ResultadoEmissao> {
  const doc = await svJson(`/v1/notas/${encodeURIComponent(id)}`);
  const st = String(doc?.status || '');
  const arquivos: ArquivosConsulta = {};
  if (opcoes.xml && (st === 'authorized' || st === 'cancelled')) {
    try { arquivos.xml = await (await svFetch(`/v1/notas/${encodeURIComponent(id)}/xml`, { aceitar: 'application/xml' })).text(); }
    catch (e) {
      if (opcoes.estrito && st === 'authorized') throw e;
      arquivos.xmlErro = e instanceof ErroSysVelox ? `${e.codigo}: ${e.message}` : (e as Error).message;
    }
  }
  if (opcoes.pdf && st === 'authorized') {
    try { arquivos.pdf = new Uint8Array(await (await svFetch(`/v1/notas/${encodeURIComponent(id)}/danfe?tipo=a4`, { aceitar: 'application/pdf' })).arrayBuffer()); }
    catch (e) { if (opcoes.estrito) throw e; }
  }
  if (opcoes.xml && st === 'cancelled') {
    Object.assign(arquivos, await svEventoCancelamento(id, String(doc?.chave_acesso || nota.chave || ''), nota.protocolo || null, arquivos.xml));
  }
  return interpretarConsultaSysVelox(doc, arquivos, nota);
}

// Busca o XML do evento de cancelamento pela lista de eventos do documento.
// Sem redirect (3xx = falha); a chave só sai para a origem exata (validada em nfe-nucleo.ts).
async function svEventoCancelamento(id: string, chave: string, protocoloAut: string | null, xmlAutorizado?: string):
  Promise<{ evento?: DadosCancelamento; eventoErro?: string }> {
  if (!chave) return { eventoErro: 'Nota sem chave de acesso — evento não buscado.' };
  if (!protocoloAut && xmlAutorizado) {
    const a = validarXmlAutorizacao(xmlAutorizado, chave);
    if (a.ok) protocoloAut = a.valor.protocolo;
  }
  const msgErro = (e: unknown) => e instanceof ErroSysVelox
    ? (e.http >= 300 && e.http < 400 ? `redirecionamento (HTTP ${e.http}) não seguido` : `${e.codigo}: ${e.message}`)
    : (e as Error).message;
  let lista: unknown;
  try { lista = await svJson(`/v1/notas/${encodeURIComponent(id)}/eventos`, { redirect: 'manual' }); }
  catch (e) { return { eventoErro: 'Lista de eventos indisponível: ' + msgErro(e) }; }
  const baixar = async (u: URL) => {
    try { return await (await svFetch(u.pathname + u.search, { aceitar: 'application/xml', redirect: 'manual' })).text(); }
    catch (e) { throw new Error(msgErro(e)); }
  };
  // layout simplificado do sandbox só é aceito com chave de TESTE; com qualquer outra, só o layout oficial
  return { evento: await buscarEventoCancelamento(lista, baixar, chave, protocoloAut, { sandbox: svSandbox() }) };
}

// Consulta a cada 2 s até sair de "processando" (limite ~40 s nesta chamada)
async function svAcompanhar(id: string, nota: Nota): Promise<ResultadoEmissao> {
  const fim = Date.now() + 40_000;
  for (;;) {
    const r = await svResultado(id, nota);
    if (r.status !== 'processando' || Date.now() > fim) {
      if (r.status === 'autorizada') return await svResultado(id, nota, { xml: true, pdf: true, estrito: true });
      if (r.status === 'cancelada') return await svResultado(id, nota, { xml: true });
      return r;
    }
    await espera(2000);
  }
}

// Confere, antes de emitir, se a empresa na SysVelox bate com a configuração do ERP
async function svConferirEmpresa(nota: Nota) {
  const emp = await svJson(`/v1/empresas/${nota.cnpj_emitente}`);
  const serie = Number(emp.serie_nfe ?? emp?.empresa?.serie_nfe);
  if (Number.isFinite(serie) && serie > 0 && serie !== Number(nota.serie)) {
    throw new ErroSysVelox(409, 'SERIE_DIFERENTE',
      `Na SysVelox a série da NF-e desta empresa está ${serie}, mas no ERP é ${nota.serie}. Em Notas fiscais → Configuração, use o botão "Usar a série ${nota.serie} na SysVelox".`);
  }
}

const provedorSysVelox: Provedor = {
  async emitir(nota) {
    const chaveIdem = `erp-nfe-${nota.id}-${nota.idem_rodada || 1}`;
    svExigirAmbiente(nota.ambiente);          // lança antes de qualquer chamada: nada é enviado
    try {
      await svConferirEmpresa(nota);
      const r = await svJson('/v1/nfe', { method: 'POST', body: JSON.stringify(corpoNfeSysVelox(nota.dados)), idempotencia: chaveIdem });
      if (!r?.id) throw new ErroSysVelox(502, 'SEM_ID', 'A SysVelox não devolveu o id do documento.');
      await supabase.from('notas_fiscais').update({ provedor_ref: r.id }).eq('id', nota.id);
      return await svAcompanhar(r.id, nota);
    } catch (e) {
      if (!(e instanceof ErroSysVelox)) throw e;
      const validacao = e.http === 400 || e.http === 422;
      const reusada = e.codigo === 'IDEMPOTENCY_KEY_REUSED';
      return {
        status: 'erro',
        codigo_status: e.codigo,
        motivo: e.message + (e.campo ? ` (campo: ${e.campo})` : ''),
        // erro de validação (nada foi criado) ou chave reaproveitada com outro corpo → próxima tentativa usa chave nova;
        // queda de conexão / 5xx / 429 → mantém a MESMA chave (evita nota duplicada)
        nova_chave_idempotencia: validacao || reusada,
      };
    }
  },
  async consultar(nota) {
    if (!nota.provedor_ref) return { status: 'indeterminado', motivo: 'Nota sem referência na SysVelox — nada foi alterado.' };
    try { svExigirAmbiente(nota.ambiente); } catch (e) { return { status: 'indeterminado', motivo: (e as Error).message }; }
    if (nota.status === 'processando') return await svAcompanhar(nota.provedor_ref, nota);
    // autorizada / cancelando / cancelada: uma leitura só (sem emitir, sem pedir cancelamento)
    return await svResultado(nota.provedor_ref, nota, { xml: true, pdf: nota.status === 'autorizada' && !nota.pdf_path });
  },
  async verificarAutorizacao(nota) {
    if (!nota.provedor_ref) return { ok: false, motivo: 'Nota sem referência na SysVelox.' };
    let xml: string;
    try { xml = await (await svFetch(`/v1/notas/${encodeURIComponent(nota.provedor_ref)}/xml`, { aceitar: 'application/xml' })).text(); }
    catch (e) { return { ok: false, motivo: 'XML autorizado indisponível — ' + (e as Error).message }; }
    const v = validarXmlAutorizacao(xml, nota.chave);
    if (!v.ok) return { ok: false, motivo: v.motivo };
    if (!v.valor.data) return { ok: false, motivo: 'XML autorizado sem dhRecbto válido.' };
    return { ok: true, valor: { data: v.valor.data, evidencia: v.valor } };
  },
  async cancelar(nota, justificativa): Promise<ResultadoCancelamento> {
    if (!nota.provedor_ref) return { desfecho: 'recusado', motivo: 'Nota sem referência na SysVelox.' };
    try { svExigirAmbiente(nota.ambiente); } catch (e) { return { desfecho: 'recusado', motivo: (e as Error).message }; }   // nada foi enviado
    let corpo: any;
    try {
      corpo = await svJson(`/v1/notas/${encodeURIComponent(nota.provedor_ref)}/cancelamento`, {
        method: 'POST', body: JSON.stringify({ justificativa }) });
    } catch (e) {
      if (!(e instanceof ErroSysVelox)) return { desfecho: 'pendente', motivo: (e as Error).message };
      return { desfecho: classificarErroCancelamento(e.http, e.codigo), codigo: e.codigo,
        motivo: e.message + (e.campo ? ` (campo: ${e.campo})` : '') };
    }
    // cancelamento pela API é síncrono: confirmado no POST → busca o XML do evento na lista de eventos
    const arquivos = corpo?.status === 'cancelled'
      ? await svEventoCancelamento(nota.provedor_ref, String(nota.chave || ''), nota.protocolo || null)
      : {};
    return interpretarCancelamentoSysVelox(corpo, arquivos, nota);
  },
  async enviarEmail() {
    return { ok: false, mensagem: 'A SysVelox não envia nota por e-mail. Baixe o PDF (DANFE) e o XML e envie ao cliente.' };
  },
};

// Teste de ponta a ponta no SANDBOX: emite 1 nota de teste e confirma "authorized" + "simulado"
async function testeSysVelox(usuario: string) {
  const { data: c } = await supabase.from('fiscal_config').select('*').eq('id', 1).single();
  const passos: string[] = [];
  try {
    svEmpresa();
    if (svAmbienteChave() !== 'homologacao') {
      // com sk_live_ esta nota iria para a SEFAZ de verdade (com valor fiscal) — o teste só roda no sandbox
      throw new Error('A chave da SysVelox no Supabase é de PRODUÇÃO. O teste emitiria uma nota REAL, então não roda — use uma venda de verdade com o botão "Emitir NF-e".');
    }
    passos.push('Chave de TESTE e id da empresa encontrados nos segredos.');
    const emp = await svJson(`/v1/empresas/${c.cnpj}`);
    const serieSv = emp.serie_nfe ?? emp?.empresa?.serie_nfe;
    passos.push(`Empresa encontrada na SysVelox: ${emp.razao_social || emp?.empresa?.razao_social || c.cnpj} · série NF-e ${serieSv ?? '?'}.`);
    if (serieSv != null && Number(serieSv) !== Number(c.serie)) {
      passos.push(`⚠️ Série diferente: na SysVelox é ${serieSv}, no ERP é ${c.serie}. As vendas não saem enquanto não bater — use "Usar a série ${c.serie} na SysVelox".`);
    }
    const corpo = {
      company_id: svEmpresa(), nat_op: c.natureza_operacao, finalidade: 1, ind_final: 1, ind_pres: c.indicador_presenca_fisica,
      modalidade_frete: 9, payment_method: 'sem_pagamento',
      destinatario: { documento: c.cnpj, nome: 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL',
        endereco: { logradouro: c.logradouro, numero: c.numero, bairro: c.bairro, codigo_municipio: c.codigo_municipio,
                    municipio_nome: c.municipio, uf: c.uf, cep: c.cep } },
      items: [{ description: 'TESTE DE INTEGRACAO DO ERP', ncm: '48191000', cfop: c.cfop_padrao_dentro_uf, unit: 'UN', quantity: 1,
                unit_price_cents: 100, csosn: c.csosn_padrao, cst_pis: c.cst_pis_padrao, cst_cofins: c.cst_cofins_padrao, origem_mercadoria: 0 }],
    };
    const info = textoComplementar(c.info_complementar);
    if (info) (corpo as Record<string, unknown>).informacoes_complementares = info;
    const r = await svJson('/v1/nfe', { method: 'POST', body: JSON.stringify(corpo), idempotencia: `erp-teste-${Date.now()}` });
    passos.push(`Enviada (id ${r.id}) — status "${r.status}". Acompanhando a cada 2 s…`);
    const fim = Date.now() + 60_000;
    let doc: any;
    for (;;) {
      doc = await svJson(`/v1/notas/${encodeURIComponent(r.id)}`);
      if (!['processando', 'processing', 'error'].includes(doc.status) || Date.now() > fim) break;
      await espera(2000);
    }
    if (doc.status !== 'authorized') {
      passos.push(`❌ Terminou como "${doc.status}"${doc.rejeicao ? ` — ${doc.rejeicao.codigo}: ${doc.rejeicao.motivo}` : ''}.`);
      await evento(null, 'teste_sysvelox', false, passos.join(' | '), usuario);
      return { ok: false, passos, documento: doc };
    }
    const xml = await (await svFetch(`/v1/notas/${encodeURIComponent(r.id)}/xml`, { aceitar: 'application/xml' })).text();
    const infCpl = (xml.match(/<infCpl>([\s\S]*?)<\/infCpl>/) || [])[1] || '(sem informações complementares)';
    passos.push(`✅ AUTORIZADA nº ${doc.numero} série ${doc.serie} · protocolo ${doc.protocolo} · simulado: ${doc.simulado}.`);
    passos.push(`Informações complementares que a SysVelox colocou no XML: ${infCpl}`);
    await evento(null, 'teste_sysvelox', true, passos.join(' | '), usuario, { id: r.id, numero: doc.numero, serie: doc.serie, simulado: doc.simulado });
    return { ok: doc.simulado === true, passos, documento: { id: r.id, numero: doc.numero, serie: doc.serie, chave_acesso: doc.chave_acesso, protocolo: doc.protocolo, simulado: doc.simulado } };
  } catch (e) {
    const msg = e instanceof ErroSysVelox ? `${e.codigo}: ${e.message}${e.campo ? ` (campo: ${e.campo})` : ''}` : (e as Error).message;
    passos.push('❌ ' + msg);
    await evento(null, 'teste_sysvelox', false, passos.join(' | '), usuario);
    return { ok: false, passos };
  }
}

function provedorPara(nome: string): Provedor {
  if (nome === 'simulacao') return provedorSimulacao;
  if (nome === 'sysvelox') return provedorSysVelox;
  throw new Error(`A plataforma emissora "${nome}" ainda não foi integrada ao ERP. Volte a configuração para Simulação.`);
}

// ------------------------------------------------------------
// Gravação de arquivos e eventos
// ------------------------------------------------------------
async function salvarArquivo(caminho: string, conteudo: string | Uint8Array, tipo: string) {
  const { error } = await supabase.storage.from(BUCKET).upload(caminho, conteudo, { contentType: tipo, upsert: true });
  if (error) throw new Error('Não consegui guardar o arquivo ' + caminho + ': ' + error.message);
}
async function evento(nota_id: string | null, tipo: string, sucesso: boolean | null, mensagem: string, usuario: string, detalhe?: unknown) {
  await supabase.from('nfe_eventos').insert({ nota_id, tipo, sucesso, mensagem, usuario_email: usuario, detalhe: detalhe ?? null });
}
async function lerNota(id: string): Promise<Nota> {
  const { data, error } = await supabase.from('notas_fiscais').select('*').eq('id', id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error('Nota não encontrada.');
  return data;
}

// Dependências reais do núcleo (banco + storage + provedor)
const deps: DepsNfe = {
  lerNota,
  async atualizarNota(id, upd, exigirStatus) {
    let q = supabase.from('notas_fiscais').update(upd).eq('id', id);
    if (exigirStatus) q = q.eq('status', exigirStatus);
    const { data, error } = await q.select('id');
    if (error) throw new Error('Não consegui gravar a nota: ' + error.message);
    return (data || []).length > 0;
  },
  salvarArquivo,
  async evento(nota_id, tipo, sucesso, mensagem, usuario, detalhe) {
    const { error } = await supabase.from('nfe_eventos').insert({ nota_id, tipo, sucesso, mensagem, usuario_email: usuario, detalhe: detalhe ?? null });
    if (error) throw new Error(error.message);
  },
  provedor: (nome) => provedorPara(nome),
  agora: () => new Date(),
};

// Aplica o resultado da plataforma na linha da nota (+ guarda XML/PDF)
async function aplicarResultado(nota: Nota, r: ResultadoEmissao, usuario: string) {
  await executarPlano(deps, nota, planoEmissao(nota, r, new Date()), usuario);
}

// ------------------------------------------------------------
// Ações
// ------------------------------------------------------------
async function emitir(pedido_id: string, usuario: string) {
  // trava antes de registrar qualquer coisa: com SysVelox, a chave tem que ser do ambiente configurado
  const { data: cfg } = await supabase.from('fiscal_config').select('ambiente, provedor').eq('id', 1).single();
  if (cfg?.provedor === 'sysvelox') {
    try { svExigirAmbiente(cfg.ambiente); } catch (e) { return { ok: false, erro: (e as Error).message }; }
  }
  const { data: reg, error } = await supabase.rpc('nfe_registrar_tentativa', { p_pedido_id: pedido_id, p_usuario: usuario });
  if (error) return { ok: false, erro: error.message };
  if (!reg.ok) return { ok: false, pendencias: reg.pendencias };
  const nota = await lerNota(reg.nota_id);
  let resultado: ResultadoEmissao;
  try {
    resultado = await provedorPara(nota.provedor).emitir(nota);
  } catch (e) {
    // falha de comunicação: a nota fica "erro" com o MESMO número — "Tentar de novo" reaproveita
    resultado = { status: 'erro', motivo: 'Falha ao falar com a plataforma: ' + (e as Error).message };
  }
  await aplicarResultado(nota, resultado, usuario);
  return { ok: resultado.status === 'autorizada' || resultado.status === 'processando', nota: await lerNota(nota.id) };
}

// Consulta: processando → acompanha a emissão; autorizada / cancelando / cancelada
// (com documentação incompleta) → reconcilia com o provedor. Nunca emite nem pede cancelamento.
async function consultar(nota_id: string, usuario: string) {
  return await consultarNota(deps, nota_id, usuario);
}

async function cancelar(nota_id: string, justificativa: string, usuario: string) {
  return await cancelarNota(deps, nota_id, justificativa, usuario);
}

async function enviarEmail(nota_id: string, email: string | undefined, usuario: string) {
  const nota = await lerNota(nota_id);
  if (nota.status !== 'autorizada') return { ok: false, erro: 'Só nota autorizada pode ser enviada por e-mail.' };
  const destino = String(email || nota.destinatario_email || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(destino)) return { ok: false, erro: 'E-mail do cliente vazio ou inválido.' };
  const r = await provedorPara(nota.provedor).enviarEmail(nota, destino);
  if (r.ok && nota.ambiente !== 'simulacao') {
    await supabase.from('notas_fiscais').update({ email_enviado_em: new Date().toISOString(), email_enviado_para: destino }).eq('id', nota.id);
  }
  await evento(nota.id, 'email', r.ok, r.mensagem, usuario, { para: destino });
  return { ok: r.ok, mensagem: r.mensagem, nota: await lerNota(nota.id) };
}

async function limparSimulacao(usuario: string) {
  // apaga os arquivos da pasta simulacao/ (por mês) e depois as linhas
  const { data: meses } = await supabase.storage.from(BUCKET).list('simulacao', { limit: 1000 });
  let arquivos = 0;
  for (const m of meses || []) {
    for (;;) {
      const { data: lista } = await supabase.storage.from(BUCKET).list(`simulacao/${m.name}`, { limit: 1000 });
      if (!lista || !lista.length) break;
      await supabase.storage.from(BUCKET).remove(lista.map((a) => `simulacao/${m.name}/${a.name}`));
      arquivos += lista.length;
      if (lista.length < 1000) break;
    }
  }
  const { data: n, error } = await supabase.rpc('nfe_limpar_simulacao');
  if (error) return { ok: false, erro: error.message };
  await evento(null, 'simulacao', true, `Notas de simulação apagadas: ${n} (arquivos: ${arquivos}). Numeração de simulação voltou para 1.`, usuario);
  return { ok: true, notas: n, arquivos };
}

// Só para os testes locais (nfe.test.ts) — não muda o comportamento da função.
export const __teste = { provedorSimulacao, provedorSysVelox };

// ------------------------------------------------------------
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return resposta({ ok: false, erro: 'Use POST.' }, 405);

  // login obrigatório (o token do usuário vem no header Authorization)
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: u, error: errU } = token ? await supabase.auth.getUser(token) : { data: null, error: new Error('sem token') } as any;
  if (errU || !u?.user) return resposta({ ok: false, erro: 'Faça login no ERP para usar as notas fiscais.' }, 401);
  const usuario = u.user.email || u.user.id;

  let corpo: any = {};
  try { corpo = await req.json(); } catch { return resposta({ ok: false, erro: 'Corpo inválido.' }, 400); }

  try {
    switch (corpo.acao) {
      case 'emitir':           return resposta(await emitir(String(corpo.pedido_id || ''), usuario));
      case 'consultar':        return resposta(await consultar(String(corpo.nota_id || ''), usuario));
      case 'cancelar':         return resposta(await cancelar(String(corpo.nota_id || ''), corpo.justificativa, usuario));
      case 'email':            return resposta(await enviarEmail(String(corpo.nota_id || ''), corpo.email, usuario));
      case 'limpar_simulacao': return resposta(await limparSimulacao(usuario));
      case 'teste_sysvelox':   return resposta(await testeSysVelox(usuario));
      case 'sysvelox_status':  return resposta(await svConsultarEmpresa());
      case 'sysvelox_serie':   return resposta(await svDefinirSerie(usuario));
      default:                 return resposta({ ok: false, erro: 'Ação desconhecida.' }, 400);
    }
  } catch (e) {
    console.error(e);
    return resposta({ ok: false, erro: (e as Error).message || String(e) }, 500);
  }
});
