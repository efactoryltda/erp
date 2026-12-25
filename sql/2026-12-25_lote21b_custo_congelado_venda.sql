-- ============================================================
-- ERP E-Factory — LOTE 21b — Custo congelado na venda (25/12/2026)
-- STATUS: aplicada em produção em 25/12/2026 (12:52, Brasília), com OK do JG.
-- Precisa do Lote 21a. Ordem: 21a → 21b → 21c → telas.
--
--   1. Cada item vendido grava o custo unitário que valia na DATA DO PEDIDO (qualquer
--      canal, por trigger) e a composição usada (quais itens de compra e quantos).
--   2. Sem custo na hora: fica ao vivo e congela quando o custo existir.
--      Ficha mexida há menos de 2 horas: espera, pra não congelar com ficha pela metade.
--   3. Vendas antigas recebem um carimbo com o custo da época (custo_historico).
--   4. contas_receber_base e dashboard_gerencial passam a ler o custo congelado.
-- Ninguém muda custo congelado na mão; só "Corrigir OC" (21c).
-- Rodar o arquivo INTEIRO de uma vez (tem begin/commit próprios).
-- ============================================================
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.custo_historico') is null then raise exception 'PARADO: rode o Lote 21a antes. Nada foi aplicado.'; end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'pedido_itens' and column_name = 'custo_unitario_venda') then
    raise exception 'PARADO: o Lote 21b já foi aplicado. Nada foi alterado.';
  end if;
end $$;

lock table pedidos_venda, pedido_itens in share row exclusive mode;

alter table pedido_itens
  add column custo_unitario_venda numeric,       -- custo congelado por unidade vendida
  add column custo_composicao     jsonb,         -- {produto_id: quantidade} que formou o custo
  add column custo_data_ref       timestamptz,   -- data do pedido usada pra achar o custo
  add column custo_congelado_em   timestamptz,
  add column custo_fonte          text check (custo_fonte in ('venda', 'carimbo', 'depois', 'correcao_oc'));
comment on column pedido_itens.custo_unitario_venda is 'Custo unitário congelado (Lote 21). Nulo = ainda sem custo: relatórios usam o custo ao vivo.';
create index idx_pedido_itens_sem_custo on pedido_itens (produto_id) where custo_unitario_venda is null and produto_id is not null;

-- ---------- custo de um produto numa data ----------
-- sem custo até aquela data → usa o primeiro que existiu depois (se já existe)
create function custo_em(p_produto uuid, p_quando timestamptz) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select nullif(greatest(x.custo, 0), 0) from (select h.custo from custo_historico h where h.produto_id = p_produto and h.vigente_desde <= p_quando
       order by h.vigente_desde desc, h.id desc limit 1) x),
    (select h.custo from custo_historico h where h.produto_id = p_produto and h.vigente_desde > p_quando and h.custo > 0
       order by h.vigente_desde, h.id limit 1));
$$;

-- de quais itens de compra (e quanto de cada) sai o custo do produto, pela origem de cada um
create function custo_composicao(p_produto uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  with recursive ex as (
    select p_produto as id, 1::numeric as q, 0 as nivel
    union all
    select f.produto_materia_prima_id, e.q * f.quantidade_necessaria, e.nivel + 1
      from ex e
      join produtos p on p.id = e.id and p.origem_custo = 'ficha'
      join ficha_tecnica_itens f on f.produto_acabado_id = e.id
     where e.nivel < 10
  )
  select jsonb_object_agg(id, q) from (
    select e.id, sum(e.q) as q from ex e join produtos p on p.id = e.id
     where p.origem_custo <> 'ficha' or not exists (select 1 from ficha_tecnica_itens f where f.produto_acabado_id = e.id)
     group by e.id) x;
$$;

-- soma quantidade × custo na data; se faltar o custo de algum componente, nulo (não chuta)
create function custo_da_composicao(p_comp jsonb, p_quando timestamptz) returns numeric
language sql stable security definer set search_path = public as $$
  select case when count(*) > 0 and count(*) = count(c) then sum(q * c) end
    from (select value::numeric as q, custo_em(key::uuid, p_quando) as c from jsonb_each_text(p_comp)) x;
$$;

-- ficha (em qualquer nível) mexida há menos de 2 horas?
create function custo_ficha_em_edicao(p_produto uuid) returns boolean
language sql stable security definer set search_path = public as $$
  with recursive ex as (
    select p_produto as id, 0 as nivel
    union
    select f.produto_materia_prima_id, e.nivel + 1 from ex e
      join produtos p on p.id = e.id and p.origem_custo = 'ficha'
      join ficha_tecnica_itens f on f.produto_acabado_id = e.id
     where e.nivel < 10
  )
  select exists (select 1 from ex join produtos p on p.id = ex.id
                  where p.origem_custo = 'ficha' and p.ficha_alterada_em > now() - interval '2 hours');
$$;

-- ---------- carimbo das vendas antigas: custo da época ----------
create temp table _comp21 on commit drop as
  select id as produto_id, custo_composicao(id) as comp from produtos where id in (select produto_id from pedido_itens);
update pedido_itens pi
   set custo_unitario_venda = x.custo, custo_composicao = x.comp, custo_data_ref = x.data_pedido,
       custo_congelado_em = now(), custo_fonte = 'carimbo'
  from (select i.id, c.comp, v.data_pedido, custo_da_composicao(c.comp, v.data_pedido) as custo
          from pedido_itens i join pedidos_venda v on v.id = i.pedido_id join _comp21 c on c.produto_id = i.produto_id) x
 where x.id = pi.id and x.custo is not null;

-- ---------- venda nova congela sozinha ----------
create function pedido_itens_congelar() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_quando timestamptz; v_comp jsonb; v_custo numeric;
begin
  if coalesce(current_setting('erp.custo_interno', true), '') = '1' then return new; end if;
  if tg_op = 'UPDATE' and new.produto_id is not distinct from old.produto_id then
    if (new.custo_unitario_venda, new.custo_composicao, new.custo_data_ref, new.custo_congelado_em, new.custo_fonte)
       is distinct from (old.custo_unitario_venda, old.custo_composicao, old.custo_data_ref, old.custo_congelado_em, old.custo_fonte) then
      raise exception 'O custo da venda é congelado e não pode ser alterado à mão. Se o preço da compra estava errado, use "Corrigir OC".';
    end if;
    return new;
  end if;
  new.custo_unitario_venda := null; new.custo_composicao := null; new.custo_data_ref := null;
  new.custo_congelado_em := null; new.custo_fonte := null;
  if new.produto_id is null then return new; end if;
  perform custo_travar(false);
  if custo_ficha_em_edicao(new.produto_id) then return new; end if;
  select data_pedido into v_quando from pedidos_venda where id = new.pedido_id;
  v_quando := coalesce(v_quando, now());
  v_comp := custo_composicao(new.produto_id);
  v_custo := custo_da_composicao(v_comp, v_quando);
  if v_custo is not null then
    new.custo_unitario_venda := v_custo; new.custo_composicao := v_comp; new.custo_data_ref := v_quando;
    new.custo_congelado_em := now(); new.custo_fonte := 'venda';
  end if;
  return new;
end $$;
create trigger trg_pedido_itens_congelar before insert or update on pedido_itens
  for each row execute function pedido_itens_congelar();

-- pega a trava compartilhada logo no início da venda (antes de mexer no estoque), pra
-- nunca haver espera cruzada com "Corrigir OC"
create function pedidos_venda_custo_travar() returns trigger
language plpgsql security definer set search_path = public as $$
begin perform custo_travar(false); return null; end $$;
create trigger trg_pedidos_venda_custo_travar before insert on pedidos_venda
  for each statement execute function pedidos_venda_custo_travar();

-- ---------- venda sem custo congela quando o custo passar a existir ----------
create function congelar_vendas_pendentes() returns integer
language plpgsql security definer set search_path = public as $$
declare n integer; v_flag text := coalesce(current_setting('erp.custo_interno', true), '');
begin
  if not exists (select 1 from pedido_itens where custo_unitario_venda is null and produto_id is not null) then return 0; end if;
  perform set_config('erp.custo_interno', '1', true);
  with prod as materialized (
    select d.produto_id, custo_composicao(d.produto_id) as comp
      from (select distinct produto_id from pedido_itens where custo_unitario_venda is null and produto_id is not null) d
     where not custo_ficha_em_edicao(d.produto_id)
  ), x as (
    select i.id, p.comp, v.data_pedido, custo_da_composicao(p.comp, v.data_pedido) as custo
      from pedido_itens i join prod p on p.produto_id = i.produto_id join pedidos_venda v on v.id = i.pedido_id
     where i.custo_unitario_venda is null
  )
  update pedido_itens i
     set custo_unitario_venda = x.custo, custo_composicao = x.comp, custo_data_ref = x.data_pedido,
         custo_congelado_em = now(), custo_fonte = 'depois'
    from x where x.id = i.id and x.custo is not null;
  get diagnostics n = row_count;
  perform set_config('erp.custo_interno', v_flag, true);
  return n;
end $$;
create function congelar_pendentes_trg() returns trigger
language plpgsql security definer set search_path = public as $$
begin perform congelar_vendas_pendentes(); return null; end $$;
create trigger trg_custo_historico_congelar after insert on custo_historico
  for each statement execute function congelar_pendentes_trg();

revoke all on function custo_em(uuid, timestamptz), custo_composicao(uuid), custo_da_composicao(jsonb, timestamptz),
  custo_ficha_em_edicao(uuid), pedido_itens_congelar(), pedidos_venda_custo_travar(), congelar_vendas_pendentes(), congelar_pendentes_trg()
  from public, anon, authenticated;

-- de hora em hora: congela as que esperavam a ficha ficar pronta
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('congelar-custo-vendas', '17 * * * *', 'select public.congelar_vendas_pendentes()');
  end if;
end $$;

-- ---------- relatórios de lucro: custo congelado (ao vivo só enquanto não existe) ----------
do $$
declare r record; d text;
begin
  for r in select * from (values
    ('contas_receber_base', 'sum(pi.quantidade * cu.custo_unitario)', 'sum(pi.quantidade * coalesce(pi.custo_unitario_venda, cu.custo_unitario))', 1),
    ('contas_receber_base', 'where cu.custo_unitario is null', 'where coalesce(pi.custo_unitario_venda, cu.custo_unitario) is null', 2),
    ('dashboard_gerencial', 'sum(pi.quantidade * cu.custo_unitario)', 'sum(pi.quantidade * coalesce(pi.custo_unitario_venda, cu.custo_unitario))', 2),
    ('dashboard_gerencial', 'count(*) filter (where cu.custo_unitario is null) as sem_custo', 'count(*) filter (where coalesce(pi.custo_unitario_venda, cu.custo_unitario) is null) as sem_custo', 1)
  ) t(funcao, velho, novo, vezes) loop
    select pg_get_functiondef(p.oid) into strict d from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = r.funcao;
    if (length(d) - length(replace(d, r.velho, ''))) / length(r.velho) <> r.vezes then
      raise exception 'PARADO: % mudou (trecho não encontrado % vez(es)): %. Nada foi aplicado.', r.funcao, r.vezes, r.velho;
    end if;
    execute replace(d, r.velho, r.novo);
  end loop;
end $$;

-- ---------- conferência ----------
do $$
declare n int;
begin
  select count(*) into n from pedido_itens pi join vw_custo_unitario cu on cu.produto_id = pi.produto_id
   where pi.custo_unitario_venda is null and cu.custo_unitario is not null and not custo_ficha_em_edicao(pi.produto_id);
  if n > 0 then raise exception 'PARADO: % venda(s) com custo ficaram sem carimbo. Nada foi aplicado.', n; end if;
  if exists (select 1 from pedido_itens where custo_unitario_venda <= 0) then raise exception 'PARADO: carimbo zerado ou negativo. Nada foi aplicado.'; end if;
end $$;

commit;
