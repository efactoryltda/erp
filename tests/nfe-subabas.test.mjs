// Teste de tela das sub-abas de Notas fiscais — navegador automático com o backend 100% SIMULADO.
// Toda requisição de rede é interceptada: nada chega ao Supabase nem a outro serviço.
// Uso: node tests/nfe-subabas.test.mjs index.html preview.html
//      (precisa do pacote playwright e de um Chrome; CHROME=/caminho/do/chrome se não for /usr/bin/google-chrome)
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

// playwright local ou global (NODE_PATH=$(npm root -g))
let chromium;
try { ({ chromium } = await import('playwright')); }
catch { ({ chromium } = createRequire(path.join(process.env.NODE_PATH || '.', 'x.js'))('playwright')); }

const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const SAIDA = process.env.SAIDA || '/tmp/nfe-subabas';

// ---------- dados de mentira ----------
const hoje = new Date();
const diasAtras = (d) => new Date(hoje.getTime() - d * 864e5).toISOString();
const pendentes = Array.from({ length: 23 }, (_, i) => ({
  id: 'p' + i, data_pedido: diasAtras(i), canal: 'loja_fisica', cliente_nome: 'Cliente ' + (i + 1),
  valor_total: 100 + i, ultima_nota_status: null,
}));
const CHAVE = '35261112345678000199550030000000121123456780';
const notas = Array.from({ length: 41 }, (_, i) => ({
  id: 'n' + i, pedido_id: 'p' + i, numero: 41 - i, serie: 3, chave: i === 0 ? CHAVE : null,
  status: i % 10 === 9 ? 'cancelada' : 'autorizada', codigo_status: '100', motivo: 'SIMULAÇÃO',
  data_emissao: diasAtras(i), data_autorizacao: diasAtras(i),
  destinatario_nome: i === 0 ? 'Doce e Festa Distribuidora Iazetta LTDA' : 'Cliente ' + (i + 1),
  destinatario_documento: i === 0 ? '13343910001000' : '12345678909', valor_total: 639.9,
  xml_path: 'simulacao/x.xml', pdf_path: null, ambiente: 'simulacao', provedor: 'simulacao', simulado: false,
  cancelada_em: i % 10 === 9 ? diasAtras(i) : null, protocolo_cancelamento: i % 10 === 9 ? 'SIMCANC1' : null,
  xml_cancelamento_path: i % 10 === 9 ? 'simulacao/c.xml' : null,
}));
const clientes = ['Doce e Festa Iazetta', 'Mercado Bom Preço', 'Gráfica Ribeirão'].map((nome, i) => ({
  id: 'c' + i, nome, documento: '1234567890' + i, municipio: 'Sertãozinho', uf: 'SP', email: '', ativo: true,
}));
const configCompleta = {
  id: 1, razao_social: 'E-FACTORY GROUP LTDA', cnpj: '12345678000199', ie: '154510870117', logradouro: 'Rua X', numero: '1',
  bairro: 'Centro', cep: '14015110', codigo_municipio: '3543402', municipio: 'Ribeirão Preto', uf: 'SP',
  ambiente: 'simulacao', provedor: 'simulacao', serie: 3, crt: 1,
};

// stub do supabase-js: um "cliente" que responde tudo a partir dos dados acima
function stubSupabase(config) {
  return `
  (function(){
    const DADOS = ${JSON.stringify({ pendentes, notas, clientes, config })};
    const sessao = { user: { email: 'teste@local', id: 'u1' }, access_token: 'falso' };
    function resultado(tabela, unico){
      let data = [];
      if (tabela === 'notas_fiscais') data = DADOS.notas;
      else if (tabela === 'clientes') data = DADOS.clientes;
      else if (tabela === 'fiscal_config') data = DADOS.config;
      if (unico && Array.isArray(data)) data = data[0] ?? null;
      return { data, error: null, count: Array.isArray(data) ? data.length : (data ? 1 : 0) };
    }
    function cadeia(tabela){
      let unico = false;
      const p = new Proxy(function(){}, {
        get(_, k){
          if (k === 'then') return (ok, erro) => Promise.resolve(resultado(tabela, unico)).then(ok, erro);
          if (k === 'single' || k === 'maybeSingle') return () => { unico = true; return p; };
          return () => p;
        },
      });
      return p;
    }
    window.supabase = { createClient(){
      return {
        auth: {
          onAuthStateChange(cb){ setTimeout(() => cb('INITIAL_SESSION', sessao), 0); return { data: { subscription: { unsubscribe(){} } } }; },
          getSession: async () => ({ data: { session: sessao } }),
          getUser: async () => ({ data: { user: sessao.user } }),
          signOut: async () => ({}),
        },
        from: (t) => cadeia(t),
        rpc: async (nome) => nome === 'nfe_pedidos_sem_nota' ? { data: DADOS.pendentes, error: null } : { data: [], error: null },
        storage: { from: () => ({ download: async () => ({ data: null, error: null }), list: async () => ({ data: [], error: null }) }) },
        functions: { invoke: async () => ({ data: {}, error: null }) },
        channel(){ const c = { on(){ return c; }, subscribe(){ return c; } }; return c; },
        removeChannel(){},
      };
    } };
  })();`;
}

async function abrir(browser, arquivo, config, largura = 1440) {
  const ctx = await browser.newContext({ viewport: { width: largura, height: 900 } });
  const page = await ctx.newPage();
  const externas = [];
  const erros = [];
  page.on('pageerror', (e) => erros.push(String(e.message || e) + ' @ ' + String(e.stack || '').split('\n').slice(1, 3).map((l) => l.trim().replace(/\(file:.*?:(\d+):\d+\)/, '(linha $1)')).join(' < ')));
  await ctx.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith('file://')) return route.continue();
    if (url.includes('@supabase/supabase-js')) return route.fulfill({ contentType: 'text/javascript', body: stubSupabase(config) });
    externas.push(url);                                   // interceptada: NUNCA sai da máquina
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  await page.goto('file://' + path.resolve(arquivo));
  await page.waitForFunction(() => document.getElementById('login-overlay')?.style.display === 'none');
  return { ctx, page, externas, erros };
}
const visivel = (page, sel) => page.locator(sel).isVisible();
const irNotas = async (page) => { await page.click('.nav-item[data-view="notas-fiscais"]'); await page.waitForTimeout(300); };

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run'] });
let falhas = 0;
for (const arquivo of process.argv.slice(2)) {
  const nome = path.basename(arquivo, '.html');
  const passo = async (titulo, fn) => {
    try { await fn(); console.log(`  ok   ${titulo}`); }
    catch (e) { falhas++; console.log(`  FALHOU ${titulo}\n         ${String(e.message).split('\n')[0]}`); }
  };
  console.log(`\n${arquivo}`);
  const { ctx, page, externas, erros } = await abrir(browser, arquivo, configCompleta);
  await page.evaluate(() => localStorage.removeItem('erp.nfe.subaba'));
  await irNotas(page);

  await passo('abre na sub-aba "A emitir" e esconde as outras seções', async () => {
    assert.equal(await page.getAttribute('.nfe-subaba[data-sub="emitir"]', 'aria-selected'), 'true');
    assert(await visivel(page, '[data-nfe-sub="emitir"]'));
    for (const s of ['emitidas', 'clientes', 'config']) assert.equal(await visivel(page, `[data-nfe-sub="${s}"]`), false, s);
  });
  await passo('contador "A emitir" = 23 (destacado) e lista começa com 15 linhas', async () => {
    assert.equal((await page.textContent('#nfe-cont-emitir')).trim(), '23');
    assert(await page.locator('#nfe-cont-emitir.pendente').count());
    assert.equal(await page.locator('#nfe-p-tbody tr').count(), 15);
    assert.equal((await page.textContent('#nfe-p-mais-info')).trim(), 'Mostrando 15 de 23 vendas.');
    assert.equal((await page.textContent('#nfe-p-mais')).trim(), 'Ver mais 8');
  });
  await page.screenshot({ path: `${SAIDA}-${nome}-1-a-emitir.png`, fullPage: false });
  await passo('"Ver mais" mostra o resto e some quando não há mais', async () => {
    await page.click('#nfe-p-mais');
    assert.equal(await page.locator('#nfe-p-tbody tr').count(), 23);
    assert.equal(await visivel(page, '#nfe-p-mais-wrap'), false);
  });
  await passo('trocar o período volta para 15 linhas; "Ver todas" mostra as 23', async () => {
    await page.selectOption('#nfe-p-dias', '30'); await page.waitForTimeout(200);
    assert.equal(await page.locator('#nfe-p-tbody tr').count(), 15);
    await page.click('#nfe-p-todas');
    assert.equal(await page.locator('#nfe-p-tbody tr').count(), 23);
  });
  await passo('sub-aba "Emitidas": contador 41, lista aparece sem rolar', async () => {
    await page.click('.nfe-subaba[data-sub="emitidas"]');
    assert(await visivel(page, '[data-nfe-sub="emitidas"]'));
    assert.equal(await visivel(page, '[data-nfe-sub="emitir"]'), false);
    assert.equal((await page.textContent('#nfe-cont-emitidas')).trim(), '41');
    assert.equal(await page.locator('#nfe-tbody tr').count(), 41);
    const topo = await page.locator('#nfe-tabela').boundingBox();
    assert(topo && topo.y < 900, 'tabela de notas emitidas fora da primeira tela: y=' + topo?.y);
  });
  await page.mouse.move(5, 5); await page.waitForTimeout(400);
  await page.screenshot({ path: `${SAIDA}-${nome}-2-emitidas.png`, fullPage: false });
  await passo('busca nas emitidas: nome, CNPJ formatado, pedaço da chave e número', async () => {
    for (const [termo, esperado] of [['iazetta', 1], ['13.343.910', 1], ['55003000000012', 1], ['doce festa', 1], ['zzz', 0]]) {
      await page.fill('#nfe-f-busca', termo);
      assert.equal(await page.locator('#nfe-tbody tr').count(), esperado, termo);
    }
    assert.equal(await visivel(page, '#nfe-vazio'), true);
    assert.match(await page.textContent('#nfe-vazio'), /bate com a busca/);
    await page.fill('#nfe-f-busca', '');
    assert.equal(await page.locator('#nfe-tbody tr').count(), 41);
  });
  await passo('selecionar notas filtradas continua habilitando o ZIP', async () => {
    await page.fill('#nfe-f-busca', 'iazetta');
    await page.check('#nfe-tbody .nfe-sel');
    assert.equal(await page.isDisabled('#nfe-zip-selecionadas'), false);
    await page.fill('#nfe-f-busca', '');
  });
  await passo('sub-aba "Clientes": contador 3, lista e botão de novo cliente visíveis', async () => {
    await page.click('.nfe-subaba[data-sub="clientes"]');
    assert(await visivel(page, '#card-nfe-clientes'));
    assert.equal((await page.textContent('#badge-nfe-clientes')).trim(), '3');
    assert.equal(await page.locator('#nfe-cli-tbody tr').count(), 3);
    assert(await visivel(page, '#nfe-cli-novo'));
  });
  await page.screenshot({ path: `${SAIDA}-${nome}-3-clientes.png`, fullPage: false });
  await passo('sub-aba "Configuração": formulário aberto, sem contador quando está completa', async () => {
    await page.click('.nfe-subaba[data-sub="config"]');
    assert(await visivel(page, '#nfe-c-razao'));
    assert(await visivel(page, '#nfe-c-salvar'));
    assert.equal((await page.textContent('#badge-nfe-config')).trim(), '');
    assert.equal(await visivel(page, '#badge-nfe-config'), false);
  });
  await page.screenshot({ path: `${SAIDA}-${nome}-4-config.png`, fullPage: false });
  await passo('lembra a última sub-aba ao recarregar a página', async () => {
    await page.reload();
    await page.waitForFunction(() => document.getElementById('login-overlay')?.style.display === 'none');
    await irNotas(page);
    assert.equal(await page.getAttribute('.nfe-subaba[data-sub="config"]', 'aria-selected'), 'true');
    assert(await visivel(page, '#card-nfe-config'));
  });
  await passo('"Ver em Emitidas" a partir da aba Vendas leva direto às notas emitidas', async () => {
    await page.click('.nav-item[data-view="vendas"]');
    await page.evaluate(() => { document.getElementById('nfe-modal-emitir').style.display = 'flex'; irParaEmitidasNfe(); });
    await page.waitForTimeout(300);
    assert(await page.locator('#view-notas-fiscais.active').count());
    assert(await visivel(page, '[data-nfe-sub="emitidas"]'));
    assert.equal(await page.evaluate(() => document.getElementById('nfe-modal-emitir').style.display), 'none');
  });
  await passo('nada saiu para a rede de verdade (tudo interceptado) e nenhum erro de JS na aba', async () => {
    const naoInterceptadas = externas.filter((u) => !u.startsWith('http'));
    assert.equal(naoInterceptadas.length, 0);
    const errosNfe = erros.filter((m) => /nfe|subaba|Pendentes|Notas/i.test(m));
    assert.equal(errosNfe.length, 0, errosNfe.join(' | '));
  });
  console.log(`  (requisições interceptadas, nenhuma enviada: ${externas.length}; erros JS fora da aba de notas: ${erros.length})`);
  for (const m of erros) console.log('    erro JS (fora da aba de notas):', m.slice(0, 260));
  await ctx.close();

  // configuração incompleta: contador na sub-aba + link do aviso
  const inc = await abrir(browser, arquivo, { ...configCompleta, cnpj: '', ie: '' });
  await inc.page.evaluate(() => localStorage.setItem('erp.nfe.subaba', 'emitidas'));
  await irNotas(inc.page);
  await passo('configuração incompleta: contador "2" na sub-aba e o aviso abre a Configuração', async () => {
    assert.equal((await inc.page.textContent('#badge-nfe-config')).trim(), '2');
    assert(await inc.page.locator('#badge-nfe-config.pendente').count());
    await inc.page.click('#nfe-banner .nfe-link-sub');
    assert(await visivel(inc.page, '#card-nfe-config'));
  });
  await inc.ctx.close();

  // celular
  const cel = await abrir(browser, arquivo, configCompleta, 390);
  await irNotas(cel.page);
  await passo('celular (390px): sub-abas cabem/rolam sem empurrar a página para o lado', async () => {
    const larg = await cel.page.evaluate(() => document.documentElement.scrollWidth);
    assert(larg <= 392, 'página mais larga que a tela: ' + larg);
    const caixa = await cel.page.locator('.nfe-subaba[data-sub="config"]').boundingBox();
    assert(caixa && caixa.x + caixa.width <= 390, 'sub-aba Configuração fora da tela do celular: termina em ' + (caixa && Math.round(caixa.x + caixa.width)));
  });
  await cel.page.screenshot({ path: `${SAIDA}-${nome}-5-celular.png`, fullPage: false });
  await cel.ctx.close();
}
await browser.close();
console.log(falhas ? `\n${falhas} FALHA(S)` : '\nTodos os passos passaram.');
process.exit(falhas ? 1 : 0);
