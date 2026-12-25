// Lote 20 — estorno de OP não mexe em custo. Banco 100% ISOLADO (nunca usa a produção):
// Postgres 17 + PostgREST locais e as telas reais abertas num Chromium sem acesso à internet.
// Preparar as dependências: igual ao cabeçalho de tests/oc-numero-identity.test.mjs.
// Rodar na raiz do repositório:
//   DEPS=/tmp/deps POSTGREST=/caminho/postgrest node tests/estorno-op-sem-custo.test.mjs index.html preview.html
//   (opcional: CHROMIUM=/caminho/do/chrome)
// As 5 funções de produção são as reais (o teste 01 confere a impressão digital lida em 25/12/2026). Dados fictícios.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http';
import crypto from 'node:crypto'; import assert from 'node:assert/strict';
import { spawn } from 'node:child_process'; import { createRequire } from 'node:module'; import { pathToFileURL } from 'node:url';

const { DEPS, POSTGREST, CHROMIUM } = process.env; const TELAS = process.argv.slice(2);
assert(DEPS && POSTGREST && TELAS.length, 'Defina DEPS e POSTGREST e informe as telas (veja o cabeçalho).');
const req = createRequire(path.join(path.resolve(DEPS), 'x.js'));
const pg = req('pg'); const { chromium } = req('playwright');
const { default: EmbeddedPostgres } = await import(pathToFileURL(path.join(path.resolve(DEPS), 'node_modules/embedded-postgres/dist/index.js')).href);
const RAIZ = path.resolve(import.meta.dirname, '..'); const le = (f) => fs.readFileSync(path.resolve(RAIZ, f), 'utf8');
const MIGRACAO = le('sql/2026-12-25_lote20_estorno_op_sem_custo.sql'); const LOTE8B = le('sql/2026-10-08_lote8b_estorno_op.sql');
const SUPAJS = fs.readFileSync(path.join(path.resolve(DEPS), 'node_modules/@supabase/supabase-js/dist/umd/supabase.js'));
const HOST_PROD = 'jrkuzyhobgzhjjyblmed.supabase.co';
const PG = 55442, REST = 55443, GW = 55444, SEGREDO = crypto.randomBytes(32).toString('hex');
const EMAIL = 'teste@local.test', UID = '00000000-0000-4000-8000-000000000001';
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
// secções 3 a 6 do Lote 8b (rótulo, prévia, estorno, permissões e trigger), sem o autoteste
const FUNCOES_8B = LOTE8B.slice(LOTE8B.indexOf('-- ---------- 3. nome amigável'), LOTE8B.indexOf('-- ---------- teste completo'));

// concluir_ordem_producao não está inteira no repositório: cópia da produção (25/12/2026, sem \r)
const CONCLUIR = String.raw`CREATE OR REPLACE FUNCTION public.concluir_ordem_producao(p_ordem_id uuid, p_quantidade_produzida numeric, p_local_destino local_estoque DEFAULT 'fisico'::local_estoque, p_consumir_da_materia_prima boolean DEFAULT false)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_produto_acabado_id uuid;
  v_status status_ordem_producao;
  v_custo_total numeric := 0;
  v_qtd_consumo numeric;
  v_local_componente local_estoque;
  v_saldo numeric;
  v_custo_ant numeric;
  v_obs text;
  item record;
  v_sem_custo integer := 0;   -- componentes consumidos sem custo (Lote 6)
begin
  select produto_acabado_id, status into v_produto_acabado_id, v_status
    from ordens_producao where id = p_ordem_id for update;

  if v_produto_acabado_id is null then
    raise exception 'Ordem de produção não encontrada';
  end if;
  if v_status not in ('rascunho', 'em_producao') then
    raise exception 'Esta ordem já está "%".', v_status;
  end if;
  if p_quantidade_produzida is null or p_quantidade_produzida <= 0 then
    raise exception 'A quantidade produzida precisa ser maior que zero.';
  end if;
  if ((select tipo from produtos where id = v_produto_acabado_id) = 'materia_prima' and p_local_destino <> 'materia_prima')
     or ((select tipo from produtos where id = v_produto_acabado_id) <> 'materia_prima'
         and p_local_destino not in ('fisico', 'full_conta1', 'full_conta2', 'full_conta3')) then
    raise exception 'Destino inválido: %', p_local_destino;
  end if;
  if not exists (select 1 from ficha_tecnica_itens where produto_acabado_id = v_produto_acabado_id) then
    raise exception 'Este produto não tem ficha técnica cadastrada.';
  end if;

  v_obs := case when p_consumir_da_materia_prima
                then 'Produzido direto da matéria-prima' else 'Produzido pela ficha direta' end;

  for item in
    with recursive explosao as (
      select f.produto_materia_prima_id as componente, f.quantidade_necessaria::numeric as qtd, 1 as nivel
      from ficha_tecnica_itens f
      where f.produto_acabado_id = v_produto_acabado_id
      union all
      select f.produto_materia_prima_id, e.qtd * f.quantidade_necessaria, e.nivel + 1
      from explosao e
      join ficha_tecnica_itens f on f.produto_acabado_id = e.componente
      where p_consumir_da_materia_prima and e.nivel < 10
    )
    select e.componente, sum(e.qtd) as qtd, p.tipo, p.custo_atual
    from explosao e
    join produtos p on p.id = e.componente
    where (not p_consumir_da_materia_prima and e.nivel = 1)
       or (p_consumir_da_materia_prima
           and not exists (select 1 from ficha_tecnica_itens f2 where f2.produto_acabado_id = e.componente))
    group by e.componente, p.tipo, p.custo_atual
  loop
    v_qtd_consumo := item.qtd * p_quantidade_produzida;
    v_local_componente := case when item.tipo = 'materia_prima'
                               then 'materia_prima'::local_estoque else 'fisico'::local_estoque end;
    v_custo_total := v_custo_total + v_qtd_consumo * coalesce(item.custo_atual, 0);
    if coalesce(item.custo_atual, 0) <= 0 then v_sem_custo := v_sem_custo + 1; end if;

    insert into estoque_saldos (produto_id, local, quantidade)
    values (item.componente, v_local_componente, -v_qtd_consumo)
    on conflict (produto_id, local) do update
      set quantidade = estoque_saldos.quantidade - v_qtd_consumo, updated_at = now();

    insert into movimentacoes_estoque
      (produto_id, local, tipo_movimento, quantidade, referencia_tipo, referencia_id, observacao)
    values
      (item.componente, v_local_componente, 'producao_consumo', -v_qtd_consumo,
       'ordem_producao', p_ordem_id, v_obs);
  end loop;

  -- custo médio do produto acabado (saldo somando todos os locais, antes da entrada)
  select coalesce(sum(quantidade), 0) into v_saldo
    from estoque_saldos where produto_id = v_produto_acabado_id;
  select custo_atual into v_custo_ant
    from produtos where id = v_produto_acabado_id for update;

  insert into estoque_saldos (produto_id, local, quantidade)
  values (v_produto_acabado_id, p_local_destino, p_quantidade_produzida)
  on conflict (produto_id, local) do update
    set quantidade = estoque_saldos.quantidade + p_quantidade_produzida, updated_at = now();

  insert into movimentacoes_estoque
    (produto_id, local, tipo_movimento, quantidade, referencia_tipo, referencia_id, observacao)
  values
    (v_produto_acabado_id, p_local_destino, 'producao_entrada', p_quantidade_produzida,
     'ordem_producao', p_ordem_id, v_obs);

  update produtos
    set custo_atual = case when v_sem_custo > 0 then custo_atual else calc_custo_medio(v_saldo, v_custo_ant, p_quantidade_produzida,
                                       v_custo_total / p_quantidade_produzida) end,
        updated_at = now()
    where id = v_produto_acabado_id;

  update ordens_producao
    set status = 'concluida',
        custo_produto_antes    = v_custo_ant,   -- Lote 8 (estorno)
        saldo_produto_antes    = v_saldo,
        custo_produto_depois   = (select custo_atual from produtos where id = v_produto_acabado_id),
        custo_alterado_pela_op = (v_sem_custo = 0),
        quantidade_produzida = p_quantidade_produzida,
        custo_producao_total = v_custo_total,
        data_conclusao = now(),
        updated_at = now()
    where id = p_ordem_id;
end;
$function$
`;
const CALC = `create function calc_custo_medio(p_saldo_antes numeric, p_custo_antes numeric, p_qtd_entrada numeric, p_custo_entrada numeric)
returns numeric language sql immutable as $function$
  select case
    when coalesce(p_saldo_antes, 0) <= 0 or coalesce(p_custo_antes, 0) <= 0
      then p_custo_entrada
    else (p_saldo_antes * p_custo_antes + p_qtd_entrada * p_custo_entrada)
         / nullif(p_saldo_antes + p_qtd_entrada, 0)
  end;
$function$;`;
const ESQUEMA = `
drop schema if exists public cascade; drop schema if exists auth cascade; create schema public; create schema auth;
grant usage on schema public, auth to authenticated;
alter default privileges in schema public grant all on tables to authenticated;
create function auth.jwt() returns jsonb language sql stable as $$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt() ->> 'sub')::uuid $$;
create type tipo_produto as enum ('materia_prima','produto_acabado');
create type local_estoque as enum ('materia_prima','fisico','full','full_conta1','full_conta2','full_conta3');
create type tipo_movimento_estoque as enum ('entrada_manual','saida_manual','ajuste','transferencia','producao_consumo','producao_entrada','venda','devolucao','cancelamento_venda','compra','estorno_compra','consumo_proprio','estorno_op');
create type status_ordem_producao as enum ('rascunho','em_producao','concluida','cancelada','estornada');
create table produtos (id uuid primary key default gen_random_uuid(), sku_interno text unique not null, nome text not null, tipo tipo_produto not null,
  unidade_medida text not null default 'UN', custo_atual numeric(14,6) default 0, ativo boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table ficha_tecnica_itens (id uuid primary key default gen_random_uuid(), produto_acabado_id uuid not null references produtos(id),
  produto_materia_prima_id uuid not null references produtos(id), quantidade_necessaria numeric(14,6) not null, created_at timestamptz not null default now(),
  check (produto_acabado_id <> produto_materia_prima_id));
create table estoque_saldos (id uuid primary key default gen_random_uuid(), produto_id uuid not null references produtos(id), local local_estoque not null,
  quantidade numeric(14,3) not null default 0, quantidade_reservada numeric(14,3) not null default 0, updated_at timestamptz not null default now(), unique (produto_id, local));
create table movimentacoes_estoque (id uuid primary key default gen_random_uuid(), produto_id uuid not null references produtos(id), local local_estoque not null,
  tipo_movimento tipo_movimento_estoque not null, quantidade numeric(14,3) not null, referencia_tipo text, referencia_id uuid, observacao text,
  created_at timestamptz not null default now(), custo_unitario numeric(14,4), usuario_email text, data_referencia date);
create table ordens_producao (id uuid primary key default gen_random_uuid(), produto_acabado_id uuid not null references produtos(id),
  quantidade_planejada numeric(14,3) not null, quantidade_produzida numeric(14,3) default 0, status status_ordem_producao not null default 'rascunho',
  custo_producao_total numeric(14,4), data_abertura timestamptz not null default now(), data_conclusao timestamptz, observacao text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), estornada_em timestamptz, estornada_por uuid,
  estornada_por_email text, observacao_estorno text, custo_produto_antes numeric(14,6), custo_produto_depois numeric(14,6), saldo_produto_antes numeric(14,3), custo_alterado_pela_op boolean);
create table ordens_compra (id uuid primary key default gen_random_uuid(), status text not null);
do $$ declare t text; begin foreach t in array array['produtos','ficha_tecnica_itens','estoque_saldos','movimentacoes_estoque','ordens_producao'] loop
  execute format('alter table %I enable row level security', t); execute format('create policy p on %I for all to authenticated using (true) with check (true)', t); end loop; end $$;
insert into produtos (sku_interno, nome, tipo, custo_atual) values ('CHAPA','Chapa','materia_prima',2), ('CAIXA','Caixa','produto_acabado',1),
  ('KIT','Kit 2 caixas','produto_acabado',5), ('CHAPA0','Chapa sem custo','materia_prima',0), ('CAIXA0','Caixa de chapa sem custo','produto_acabado',1.5);
insert into ficha_tecnica_itens (produto_acabado_id, produto_materia_prima_id, quantidade_necessaria)
  select a.id, b.id, q from (values ('CAIXA','CHAPA',1),('KIT','CAIXA',2),('CAIXA0','CHAPA0',1)) f(x,y,q) join produtos a on a.sku_interno=x join produtos b on b.sku_interno=y;
insert into estoque_saldos (produto_id, local, quantidade) select id, case when tipo='materia_prima' then 'materia_prima' else 'fisico' end::local_estoque, case when tipo='materia_prima' then 1000 else 100 end from produtos;
`;

let db, embutido, rest, gw, nav, dirPg, telaAtual; const externos = []; const resultados = [];
const conecta = async () => { const c = new pg.Client({ host: '127.0.0.1', port: PG, user: 'postgres', password: 'local', database: 'postgres' }); c.on('error', () => {}); await c.connect(); return c; };
const um = async (sql, p) => (await db.query(sql, p)).rows[0];
const migrar = async () => { try { await db.query(MIGRACAO); } catch (e) { await db.query('rollback'); throw e; } };
const hashFn = async (nome) => (await um(`select md5(replace(pg_get_functiondef(oid), E'\\r', '')) h from pg_proc where proname=$1 and pronamespace='public'::regnamespace`, [nome])).h;
const falha = async (p, re) => { let e; try { await p; } catch (x) { e = x; } assert(e, 'deveria falhar'); assert.match(e.message, re); return e; };
// TUDO que é custo no banco: linha inteira de produtos (até updated_at) e os campos de custo das OPs e movimentações
const custos = async () => (await um(`select jsonb_build_object('produtos',(select jsonb_agg(to_jsonb(p) order by sku_interno) from produtos p),
  'ops',(select jsonb_agg(jsonb_build_array(id,custo_producao_total,custo_produto_antes,custo_produto_depois,saldo_produto_antes,custo_alterado_pela_op) order by id) from ordens_producao),
  'mov',(select count(*) from movimentacoes_estoque where custo_unitario is not null))::text c`)).c;
const custo = async (sku) => Number((await um('select custo_atual c from produtos where sku_interno=$1', [sku])).c);
const saldos = async () => (await um(`select jsonb_object_agg(sku_interno||'|'||local, quantidade::float) s from estoque_saldos s join produtos p on p.id=produto_id where quantidade<>0`)).s;
const tudo = async () => (await custos()) + JSON.stringify(await saldos()) + (await um(`select count(*)||(select string_agg(id::text||status,',' order by id) from ordens_producao) x from movimentacoes_estoque`)).x;
const novaOp = async (sku, q) => (await um(`insert into ordens_producao (produto_acabado_id, quantidade_planejada, status) select id, $2, 'em_producao' from produtos where sku_interno=$1 returning id`, [sku, q])).id;
const op = async (sku, q, local = 'fisico', mp = false) => { const id = await novaOp(sku, q); await db.query('select concluir_ordem_producao($1,$2,$3,$4)', [id, q, local, mp]); return id; };
const estorna = async (id, obs = null, c = db) => (await c.query('select estornar_ordem_producao($1,$2) j', [id, obs])).rows[0].j;
const previa = async (id) => (await um('select previa_estorno_ordem_producao($1) j', [id])).j;
const recria = async (migrado = true) => { await db.query(ESQUEMA); await db.query(CALC); await db.query(CONCLUIR);
  await db.query(FUNCOES_8B); await db.query(`revoke all on function concluir_ordem_producao(uuid,numeric,local_estoque,boolean) from public; grant execute on function concluir_ordem_producao(uuid,numeric,local_estoque,boolean) to authenticated;`);
  if (migrado) await migrar(); };
async function teste(nome, f) { try { await f(); resultados.push(true); console.log('PASSOU ', nome); } catch (e) { resultados.push(false); console.log('FALHOU ', nome, '\n       ', e.stack); } }
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function jwt() { const c = b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64({ role: 'authenticated', aud: 'authenticated', sub: UID, email: EMAIL, exp: Math.floor(Date.now() / 1000) + 3600 });
  return c + '.' + crypto.createHmac('sha256', SEGREDO).update(c).digest('base64url'); }
const api = async (metodo, caminho, corpo) => { const r = await fetch(`http://127.0.0.1:${REST}/${caminho}`, { method: metodo, headers: { Authorization: 'Bearer ' + jwt(), 'Content-Type': 'application/json', Prefer: 'return=representation' }, body: corpo && JSON.stringify(corpo) });
  const t = await r.text(); return { status: r.status, corpo: t ? JSON.parse(t) : null }; };

async function subir() {
  dirPg = fs.mkdtempSync(path.join(os.tmpdir(), 'op20-')); fs.chmodSync(dirPg, 0o755);
  embutido = new EmbeddedPostgres({ databaseDir: path.join(dirPg, 'd'), user: 'postgres', password: 'local', port: PG, persistent: false,
    createPostgresUser: process.getuid?.() === 0, onLog() {}, onError() {}, postgresFlags: ['-c', 'listen_addresses=127.0.0.1'] });
  await embutido.initialise(); await embutido.start(); db = await conecta();
  await db.query(`create role anon nologin; create role authenticated nologin; create role authenticator login password 'local' noinherit; grant authenticated to authenticator;`);
  await recria(false);
  rest = spawn(POSTGREST, [], { stdio: 'ignore', env: { PGRST_DB_URI: `postgres://authenticator:local@127.0.0.1:${PG}/postgres`, PGRST_DB_SCHEMAS: 'public', PGRST_JWT_SECRET: SEGREDO, PGRST_SERVER_PORT: String(REST), PGRST_SERVER_HOST: '127.0.0.1' } });
  for (let i = 0; ; i++) { try { if ((await api('GET', 'produtos?limit=1')).status === 200) break; } catch {} assert(i < 50, 'PostgREST não subiu'); await espera(200); }
  gw = http.createServer((q, s) => {
    const json = (c, o) => { s.writeHead(c, { 'Content-Type': 'application/json' }); s.end(JSON.stringify(o)); };
    if (q.url === '/') { const html = le(telaAtual).replaceAll('https://' + HOST_PROD, `http://127.0.0.1:${GW}`).replace('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2', '/supabase.js');
      assert(!html.includes(HOST_PROD)); s.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return s.end(html); }
    if (q.url === '/supabase.js') { s.writeHead(200, { 'Content-Type': 'text/javascript' }); return s.end(SUPAJS); }
    const user = { id: UID, aud: 'authenticated', role: 'authenticated', email: EMAIL };
    if (q.url.startsWith('/auth/v1/token')) return json(200, { access_token: jwt(), token_type: 'bearer', expires_in: 3600, refresh_token: 'local', user });
    if (q.url.startsWith('/auth/v1/user')) return json(200, user);
    if (!q.url.startsWith('/rest/v1/')) return json(404, { message: 'fora do teste' });
    const p = http.request({ host: '127.0.0.1', port: REST, path: q.url.slice(8), method: q.method, headers: q.headers }, (r) => { s.writeHead(r.statusCode, r.headers); r.pipe(s); });
    p.on('error', () => json(502, {})); q.pipe(p);
  }); await new Promise((r) => gw.listen(GW, '127.0.0.1', r));
  nav = await chromium.launch({ executablePath: CHROMIUM || undefined, args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
}
async function abreErp() {
  const ctx = await nav.newContext({ timezoneId: 'America/Sao_Paulo' }); const alertas = [], erros = [];
  await ctx.route('**/*', (r) => { const u = new URL(r.request().url()); if (u.hostname === '127.0.0.1' || !u.protocol.startsWith('http')) return r.continue(); externos.push(u.hostname); return r.abort(); });
  const p = await ctx.newPage(); p.on('dialog', (d) => { alertas.push(d.message()); d.accept(); });
  await p.goto(`http://127.0.0.1:${GW}/`); await p.fill('#login-email', EMAIL); await p.fill('#login-senha', 'local'); await p.press('#login-senha', 'Enter');
  await p.waitForFunction(() => document.getElementById('login-overlay').style.display === 'none');
  await p.evaluate(() => document.querySelector('.nav-item[data-view="producao"]').click());
  await p.waitForSelector('#tabela-ordens tr', { state: 'visible' }); await espera(500); alertas.length = 0; p.on('pageerror', (e) => erros.push(e.message));
  return { p, alertas, erros, fecha: () => ctx.close() };
}

try {
  await subir(); console.log((await um('select version() v')).v.split(' on ')[0], '\n--- ANTES da migração (reproduz o defeito)');
  await teste('01 as funções do teste são as de produção (impressão digital lida em 25/12)', async () => {
    assert.equal(await hashFn('concluir_ordem_producao'), '63ccb378108e32d81bfd6480bfd68688');
    // produção guarda o corpo com quebra de linha Windows: converte só o corpo e compara
    for (const [f, h] of [['estornar_ordem_producao', '6ca9b6d9336df07f6f029151930620d4'], ['previa_estorno_ordem_producao', '26c5c3f8861d55223da9546d53ed183b'], ['ordens_producao_proteger', 'c8cc1f8e37d07b0caecd279f420ad93c'], ['calc_custo_medio', '26b570c2060b1c24a42efd19625261b0']]) {
      const { d } = await um(`select pg_get_functiondef(oid) d from pg_proc where proname=$1 and pronamespace='public'::regnamespace`, [f]);
      const i = d.indexOf('AS $function$') + 13, j = d.lastIndexOf('$function$'); const crlf = d.slice(0, i) + d.slice(i, j).replaceAll('\n', '\r\n') + d.slice(j);
      assert.equal(crypto.createHash('md5').update(crlf).digest('hex'), h, f); } });
  await teste('02 defeito "restaurado": estorno muda o custo da Caixa de 1,5 para 1', async () => { const id = await op('CAIXA', 100); assert.equal(await custo('CAIXA'), 1.5); await estorna(id); assert.equal(await custo('CAIXA'), 1); });
  await teste('03 defeito "recalculado": com outra OP depois, o estorno também muda o custo', async () => { await recria(false); const a = await op('CAIXA', 100); await op('CAIXA', 100); const c = await custo('CAIXA'); await estorna(a); assert.notEqual(await custo('CAIXA'), c); });

  console.log('--- MIGRAÇÃO');
  await teste('04 aplica sem tocar em dado, permissões ou nas outras funções', async () => {
    await recria(false); await op('CAIXA', 10); const t = await tudo(); const outras = async () => { const r = []; for (const f of ['concluir_ordem_producao', 'calc_custo_medio', 'ordens_producao_proteger', 'rotulo_local_estoque']) r.push(await hashFn(f)); return r; };
    const acl = async () => (await um(`select string_agg(proname||proacl::text||prosecdef::text||provolatile::text||proconfig::text, ',' order by proname) a from pg_proc where proname like '%estorn%'`)).a; const h = await outras(), a = await acl();
    await migrar(); assert.equal(await tudo(), t); assert.deepEqual(await outras(), h); assert.equal(await acl(), a); assert(!a.includes('anon=')); });
  await teste('05 rodar de novo: PARA com aviso e nada muda', async () => { const h = await hashFn('estornar_ordem_producao'); await falha(migrar(), /PARADO/); assert.equal(await hashFn('estornar_ordem_producao'), h); });
  await teste('06 função alterada por fora: PARA e nenhuma das duas é trocada', async () => { await recria(false); const p = await hashFn('previa_estorno_ordem_producao');
    const { d } = await um(`select pg_get_functiondef(oid) d from pg_proc where proname='estornar_ordem_producao'`); await db.query(d.replace('Estorno de OP', 'Estorno da OP')); await falha(migrar(), /PARADO/); assert.equal(await hashFn('previa_estorno_ordem_producao'), p); });
  await teste('07 aceita as funções com quebra de linha Windows (como estão em produção)', async () => { await recria(false);
    for (const f of ['estornar_ordem_producao', 'previa_estorno_ordem_producao']) { const { d } = await um(`select pg_get_functiondef(oid) d from pg_proc where proname=$1`, [f]); await db.query(d.replaceAll('\n', '\r\n')); } await migrar(); });
  await teste('08 no banco inteiro, o fluxo de estorno de OP não escreve mais em produtos', async () => { const r = await um(`select string_agg(proname, ',') f from pg_proc where pronamespace='public'::regnamespace and prosrc ~* 'update\\s+produtos'`); assert.equal(r.f, 'concluir_ordem_producao'); });

  console.log('--- DEPOIS: estorno só em quantidades');
  // estorna e exige: custo idêntico em TUDO, saldos esperados, prévia sem custo novo
  const conferir = async (id, saldoEsperado, obs) => { const c = await custos(); const p = await previa(id); assert.equal(p.custo.acao, 'mantido'); assert.equal(p.custo.custo_novo, null); assert.match(p.custo.motivo, /só nas quantidades.*não muda/);
    const r = await estorna(id, obs); assert.equal(r.estornada, true); assert.equal(await custos(), c, 'algum custo mudou'); assert.deepEqual(await saldos(), saldoEsperado); };
  await teste('09 estorno logo após a OP: componentes voltam, produto sai, custo idêntico', async () => { await recria(); const s = await saldos(); const id = await op('CAIXA', 100); assert.equal(await custo('CAIXA'), 1.5); await conferir(id, s); assert.equal(await custo('CAIXA'), 1.5); });
  await teste('10 marca a OP com data, usuário e observação; movimentos estorno_op são o inverso exato', async () => {
    const id = await op('CAIXA', 30); const r = await api('POST', 'rpc/estornar_ordem_producao', { p_ordem_id: id, p_observacao: '  duplicada  ' }); assert.equal(r.status, 200);
    const o = await um('select * from ordens_producao where id=$1', [id]); assert.equal(o.status, 'estornada'); assert(Date.now() - o.estornada_em < 60000); assert.equal(o.observacao_estorno, 'duplicada'); assert.equal(o.estornada_por, UID); assert.equal(o.estornada_por_email, EMAIL);
    const m = await um(`select count(*) filter (where tipo_movimento='estorno_op')::int n, sum(quantidade)::float s, max(observacao) filter (where tipo_movimento='estorno_op') o, max(usuario_email) u from movimentacoes_estoque where referencia_id=$1`, [id]);
    assert.deepEqual(m, { n: 2, s: 0, o: 'Estorno de OP: duplicada', u: EMAIL }); });
  await teste('11 com outra OP depois: custo idêntico', async () => { await recria(); const a = await op('CAIXA', 100); await op('CAIXA', 50); const s = await saldos(); await conferir(a, { ...s, 'CAIXA|fisico': s['CAIXA|fisico'] - 100, 'CHAPA|materia_prima': s['CHAPA|materia_prima'] + 100 }); });
  await teste('12 com compra e custo digitado depois: custo idêntico', async () => { await recria(); const a = await op('CAIXA', 100); await db.query(`insert into movimentacoes_estoque (produto_id, local, tipo_movimento, quantidade, referencia_tipo, referencia_id) select id,'fisico','compra',10,'ordem_compra',gen_random_uuid() from produtos where sku_interno='CAIXA'; update produtos set custo_atual=7.123456 where sku_interno='CAIXA'; update produtos set custo_atual=3.3 where sku_interno='CHAPA'`);
    const s = await saldos(); await conferir(a, { ...s, 'CAIXA|fisico': 100, 'CHAPA|materia_prima': 1000 }); assert.equal(await custo('CAIXA'), 7.123456); });
  await teste('13 OP antiga (sem registro de custo) e componente sem custo: custo idêntico', async () => { await recria(); const s = await saldos(); const a = await op('CAIXA', 10); await db.query('update ordens_producao set custo_produto_antes=null, custo_produto_depois=null, saldo_produto_antes=null, custo_alterado_pela_op=null where id=$1', [a]); await conferir(a, s); await conferir(await op('CAIXA0', 5), s); });
  await teste('14 kit direto pro Full e kit direto da matéria-prima: custo idêntico, saldos voltam', async () => { await recria(); const s = await saldos(); await conferir(await op('KIT', 5, 'full_conta2'), s); await conferir(await op('KIT', 10, 'fisico', true), s); });
  await teste('15 saldo insuficiente: bloqueia, diz quanto falta e onde está, e nada muda', async () => { await recria(); const id = await op('CAIXA', 50); await db.query(`update estoque_saldos set quantidade=30 where local='fisico' and produto_id=(select id from produtos where sku_interno='CAIXA'); insert into estoque_saldos (produto_id, local, quantidade) select id,'full_conta1',120 from produtos where sku_interno='CAIXA'`);
    const t = await tudo(); const p = await previa(id); assert.equal(p.pode_estornar, false); await falha(estorna(id), /saldo insuficiente.*faltam 20.*ML Full - E-Factory: 120/); assert.equal(await tudo(), t); assert.equal((await um('select status::text s from ordens_producao where id=$1', [id])).s, 'concluida'); });
  await teste('16 a prévia sozinha não grava nada', async () => { await recria(); const id = await op('CAIXA', 5); const t = await tudo(); await previa(id); assert.equal(await tudo(), t); });
  await teste('17 OP estornada não pode ser estornada de novo', async () => { await recria(); const id = await op('CAIXA', 5); await estorna(id); const t = await tudo(); await falha(estorna(id), /já foi estornada/); assert.equal(await tudo(), t); });
  await teste('18 dois estornos simultâneos da mesma OP: só um acontece', async () => { await recria(); const s = await saldos(); const id = await op('CAIXA', 5); const a = await conecta(), b = await conecta(); const c = await custos();
    const r = await Promise.allSettled([estorna(id, 'a', a), estorna(id, 'b', b)]); assert.deepEqual(r.map((x) => x.status).sort(), ['fulfilled', 'rejected']); assert.match(r.find((x) => x.reason).reason.message, /já foi estornada/); assert.deepEqual(await saldos(), s); assert.equal(await custos(), c); await a.end(); await b.end(); });
  await teste('19 duas OPs do mesmo produto ao mesmo tempo, com saldo só pra uma: a outra é bloqueada', async () => { await recria(); const x = await op('CAIXA', 80), y = await op('CAIXA', 80); await db.query(`update estoque_saldos set quantidade=100 where local='fisico' and produto_id=(select id from produtos where sku_interno='CAIXA')`);
    const a = await conecta(), b = await conecta(); await a.query('begin'); await estorna(x, null, a); const pb = estorna(y, null, b).then(() => null, (e) => e); await espera(300); await a.query('commit'); assert.match((await pb).message, /saldo insuficiente/); assert.equal((await saldos())['CAIXA|fisico'], 20); await a.end(); await b.end(); });
  await teste('20 excluir OP concluída ou estornada: bloqueado (SQL e API); em produção continua podendo', async () => { await recria(); const c = await op('CAIXA', 5), e = await op('CAIXA', 5); await estorna(e);
    for (const id of [c, e]) { await falha(db.query('delete from ordens_producao where id=$1', [id]), /não pode ser excluída/); assert.equal((await api('DELETE', 'ordens_producao?id=eq.' + id)).status, 400); }
    assert.equal((await api('DELETE', 'ordens_producao?id=eq.' + await novaOp('CAIXA', 1))).status, 200); assert.equal((await um('select count(*)::int n from ordens_producao')).n, 2); });
  await teste('21 status não muda na mão; OP em produção ou inexistente não estorna', async () => { await recria(); const c = await op('CAIXA', 5), e = await op('CAIXA', 5); await estorna(e); await falha(db.query(`update ordens_producao set status='estornada' where id=$1`, [c]), /botão "Estornar"/); await falha(db.query(`update ordens_producao set status='concluida' where id=$1`, [e]), /não pode ser alterado/);
    await falha(estorna(await novaOp('CAIXA', 1)), /Só dá pra estornar OP concluída/); await falha(estorna(crypto.randomUUID()), /não encontrada/); });
  await teste('22 concluir OP continua atualizando o custo médio, inclusive depois de um estorno', async () => { await recria(); await estorna(await op('CAIXA', 100)); assert.equal(await custo('CAIXA'), 1.5); await op('CAIXA', 100); assert.equal(await custo('CAIXA'), 1.75); });

  let n = 23;
  for (const tela of TELAS) { telaAtual = tela; console.log('--- TELA', tela);
    await teste(`${n++} ${tela}: janela mostra que o custo não muda; confirmar estorna, só quantidades`, async () => { await recria(); await db.query(`notify pgrst, 'reload schema'`); await espera(700); const s = await saldos(); const id = await op('CAIXA', 100); const c = await custos();
      const t = await abreErp(); await t.p.click('#tabela-ordens button:has-text("Estornar")'); await t.p.waitForFunction(() => !document.getElementById('me-confirmar').disabled); const txt = await t.p.textContent('#me-custo');
      assert.match(txt, /O estorno mexe só nas quantidades; o custo de "Caixa" não muda\./); assert(!txt.includes('→')); assert.match(await t.p.textContent('#me-itens'), /Volta para o estoque.*100 × Chapa.*Sai do estoque.*100 × Caixa/s);
      await t.p.fill('#me-obs', 'teste tela'); await t.p.click('#me-confirmar'); await t.p.waitForSelector('#tabela-ordens .badge.estornada'); assert.equal(await t.p.isVisible('#modal-estorno-op'), false);
      assert.match(await t.p.textContent('#tabela-ordens'), /teste tela/); assert.equal(await t.p.locator('#tabela-ordens button').count(), 0); assert.equal(await custos(), c); assert.deepEqual(await saldos(), s); assert.deepEqual(t.alertas, []); assert.deepEqual(t.erros, []);
      assert.equal((await um('select status::text s from ordens_producao where id=$1', [id])).s, 'estornada'); await t.fecha(); });
    await teste(`${n++} ${tela}: sem saldo, mostra o bloqueio e o botão Confirmar fica travado`, async () => { await recria(); await op('CAIXA', 50); await db.query(`update estoque_saldos set quantidade=30 where local='fisico'`); const x = await tudo();
      const t = await abreErp(); await t.p.click('#tabela-ordens button:has-text("Estornar")'); await t.p.waitForSelector('#me-bloqueio', { state: 'visible' }); assert.match(await t.p.textContent('#me-bloqueio'), /saldo insuficiente.*faltam 20/s); assert.equal(await t.p.isDisabled('#me-confirmar'), true); assert.equal(await tudo(), x); await t.fecha(); });
  }
  await teste(`${n++} nenhuma chamada à produção`, async () => { console.log('        hosts externos bloqueados:', [...new Set(externos)].join(', ') || 'nenhum'); assert(!externos.some((h) => h.includes('supabase'))); });
} finally {
  await nav?.close(); gw?.close(); rest?.kill(); await db?.end().catch(() => {}); await embutido?.stop().catch(() => {}); if (dirPg) fs.rmSync(dirPg, { recursive: true, force: true });
}
const ok = resultados.filter(Boolean).length; console.log(`\n${ok}/${resultados.length} passaram`); process.exit(ok === resultados.length && ok ? 0 : 1);
