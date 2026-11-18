// Teste local (sem rede) das funções de tela alteradas: extrai do HTML e roda com DOM falso.
// Uso: node tests/nfe-tela.test.mjs index.html preview.html
import fs from 'node:fs'; import vm from 'node:vm'; import assert from 'node:assert/strict';
for (const arquivo of process.argv.slice(2)) {
  const s = fs.readFileSync(arquivo, 'utf8');
  const pega = (nome) => { const i = s.indexOf(nome); assert(i >= 0, nome); let d = 0, j = s.indexOf('{', i);
    for (let k = j; k < s.length; k++) { if (s[k] === '{') d++; else if (s[k] === '}' && --d === 0) return s.slice(i, k + 1); } };
  const els = {}; const el = (id) => (els[id] ??= { innerHTML: '', textContent: '', value: '', disabled: false, style: {}, className: '' });
  const ctx = { document: { getElementById: el }, nfeNotasCache: [], nfeCancelarId: null, alertas: [], Date,
    esc: (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])),
    fmtMoeda: (v) => 'R$ ' + v, msgNfe: (id, t, tipo) => { el(id).innerHTML = t; el(id).className = tipo || ''; },
    alert: (m) => ctx.alertas.push(m), loadNotasFiscais(){}, loadNfePendentes(){}, loadPedidos(){}, chamarNfe: null };
  vm.createContext(ctx);
  vm.runInContext([pega('function pendenciasCancelamentoNfe('), pega('function abrirCancelarNfe('), pega('async function confirmarCancelarNfe('), pega('async function consultarNfe(')].join('\n')
    + '\nthis.f = { pendenciasCancelamentoNfe, abrirCancelarNfe, confirmarCancelarNfe, consultarNfe };', ctx);
  const { f } = ctx;
  assert.equal(JSON.stringify(f.pendenciasCancelamentoNfe({ status: 'cancelada' })), JSON.stringify(['protocolo do cancelamento', 'data/hora oficial', 'XML do evento']));
  assert.equal(JSON.stringify(f.pendenciasCancelamentoNfe({ status: 'cancelada', protocolo_cancelamento: '1', cancelada_em: 'x', xml_cancelamento_path: 'p' })), JSON.stringify([]));
  assert.equal(JSON.stringify(f.pendenciasCancelamentoNfe({ status: 'autorizada' })), JSON.stringify([]));
  // sem data de autorização: não usa data_emissao e bloqueia o botão
  vm.runInContext(`nfeNotasCache = [{ id: 'a', numero: 1, serie: 3, valor_total: 1, data_emissao: new Date().toISOString(), data_autorizacao: null }]`, ctx);
  f.abrirCancelarNfe('a');
  assert.equal(els['nfe-x-confirmar'].disabled, true);
  assert.match(els['nfe-x-info'].innerHTML, /não confirmada/);
  vm.runInContext(`nfeNotasCache = [{ id: 'b', numero: 1, serie: 3, valor_total: 1, data_autorizacao: new Date(Date.now() - 3600e3).toISOString() }]`, ctx);
  f.abrirCancelarNfe('b');
  assert.equal(els['nfe-x-confirmar'].disabled, false);
  // resposta "pendente": não reabilita o botão (evita reenvio)
  els['nfe-x-just'].value = 'Cliente desistiu da compra antes';
  ctx.chamarNfe = async () => ({ ok: false, pendente: true, erro: 'sem confirmação' });
  els['nfe-x-confirmar'].disabled = false;
  await f.confirmarCancelarNfe();
  assert.equal(els['nfe-x-confirmar'].disabled, true);
  assert.match(els['nfe-x-msg'].innerHTML, /⚠/);
  // recusa definitiva: reabilita
  ctx.chamarNfe = async () => ({ ok: false, erro: 'rejeitado' });
  await f.confirmarCancelarNfe();
  assert.equal(els['nfe-x-confirmar'].disabled, false);
  // sucesso com pendências documentais
  ctx.chamarNfe = async () => ({ ok: true, pendencias: ['Protocolo do cancelamento não recebido.'] });
  await f.confirmarCancelarNfe();
  assert.match(els['nfe-x-msg'].innerHTML, /Documentação incompleta/);
  // consulta mostra pendências
  ctx.chamarNfe = async () => ({ ok: true, pendencias: ['XML do evento: indisponível'] });
  await f.consultarNfe('a');
  assert.match(ctx.alertas.at(-1), /Pendências/);
  console.log(arquivo, 'UI OK');
}
