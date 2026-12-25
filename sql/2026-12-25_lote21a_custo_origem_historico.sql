-- ============================================================
-- ERP E-Factory — LOTE 21a — Origem do custo + histórico de custo (25/12/2026)
-- STATUS: aplicada em produção em 25/12/2026 (12:51, Brasília), com OK do JG.
-- Ordem: 21a → 21b → 21c (banco) e só depois index.html / preview.html.
--
--   1. produtos.origem_custo: 'ficha' (deriva dos componentes) ou 'compra_producao'
--      (vale o custo_atual). Quem tem ficha hoje começa em 'ficha', menos os dois
--      kits comprados prontos (KIT1000SACO1925 e KIT1000SACO2030).
--   2. custo_historico: toda mudança de custo_atual (compra, produção, estorno de OC,
--      digitado), com data, números usados e quem fez. Começa preenchido com o que dá
--      pra reconstruir das OCs e OPs já registradas (estimado = true).
--   3. receber_ordem_compra / concluir_ordem_producao: mesma conta de sempre, agora
--      registrando no histórico.
--   4. estornar_ordem_compra: continua devolvendo o custo anterior, mas bloqueia se
--      alguém digitou custo no produto depois do recebimento.
--   5. Produto com origem 'ficha': o banco recusa custo digitado.
--   6. vw_custo_ficha / vw_custo_unitario respeitam a origem.
-- Nenhum custo_atual e nenhuma OC é alterada por esta migração.
-- Confere sozinha: se as funções/dados não forem os esperados, PARA e nada é aplicado.
-- Rodar o arquivo INTEIRO de uma vez (tem begin/commit próprios).
-- ============================================================
begin;
set local lock_timeout = '5s';

do $$
declare r record; v_hash text;
begin
  if to_regclass('public.custo_historico') is not null then
    raise exception 'PARADO: o Lote 21a já foi aplicado. Nada foi alterado.';
  end if;
  for r in select * from (values
    ('public.receber_ordem_compra(uuid)', '76056423f21df6abda0031c72be29e40'),
    ('public.estornar_ordem_compra(uuid)', '2e572e139304f594dd5fc37587db7dfc'),
    ('public.concluir_ordem_producao(uuid, numeric, local_estoque, boolean)', '63ccb378108e32d81bfd6480bfd68688')
  ) t(funcao, esperado) loop
    v_hash := md5(replace(pg_get_functiondef(r.funcao::regprocedure), E'\r', ''));
    if v_hash <> r.esperado then
      raise exception 'PARADO: % não é a versão esperada (alterada depois de 25/12/2026?). Nada foi aplicado.', r.funcao;
    end if;
  end loop;
end $$;

lock table produtos, ficha_tecnica_itens, ordens_compra, ordem_compra_itens, ordens_producao, estoque_saldos, movimentacoes_estoque
  in share row exclusive mode;

create temp table _antes21 on commit drop as
  select md5(string_agg(id::text || coalesce(custo_atual::text, '-') || updated_at::text, '|' order by id)) as h from produtos;

-- ---------- 1. origem do custo ----------
alter table produtos add column origem_custo text not null default 'compra_producao'
  constraint produtos_origem_custo_check check (origem_custo in ('ficha', 'compra_producao'));
comment on column produtos.origem_custo is
  'De onde vem o custo usado no lucro: ficha = soma dos componentes; compra_producao = custo_atual (média de compras/produções ou digitado).';

update produtos p set origem_custo = 'ficha'
 where exists (select 1 from ficha_tecnica_itens f where f.produto_acabado_id = p.id)
   and p.sku_interno not in ('KIT1000SACO1925', 'KIT1000SACO2030');   -- comprados prontos

-- ---------- 2. histórico de custo ----------
create table custo_historico (
  id             bigint generated always as identity primary key,
  produto_id     uuid not null references produtos(id) on delete cascade,
  vigente_desde  timestamptz not null,
  custo          numeric(14,6) not null,
  custo_anterior numeric(14,6),
  motivo         text not null check (motivo in ('inicial', 'compra', 'producao', 'estorno_compra', 'digitado')),
  referencia_id  uuid,                     -- OC ou OP
  item_id        uuid,                     -- item da OC
  saldo_antes    numeric,
  quantidade     numeric,
  custo_entrada  numeric,                  -- custo unitário do que entrou (com frete rateado)
  residuo        numeric not null default 0,  -- diferença de arredondamento dos registros reconstruídos
  estimado       boolean not null default false,
  usuario_email  text,
  criado_em      timestamptz not null default now()
);
create index idx_custo_historico_produto on custo_historico (produto_id, vigente_desde desc, id desc);
create index idx_custo_historico_ref on custo_historico (referencia_id);
alter table custo_historico enable row level security;
create policy custo_historico_select on custo_historico for select to authenticated using (true);
revoke all on custo_historico from public, anon, authenticated;
grant select on custo_historico to authenticated, service_role;

-- Trava de concorrência do custo: vendas/compras/produções usam a compartilhada (não
-- esperam umas às outras); "Corrigir OC" (21c) usa a exclusiva.
create function custo_travar(p_exclusiva boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_exclusiva then perform pg_advisory_xact_lock(2101);
  else perform pg_advisory_xact_lock_shared(2101); end if;
end $$;
revoke all on function custo_travar(boolean) from public, anon, authenticated;

-- ---------- 3. histórico reconstruído (só leitura das OCs e OPs) ----------
do $$
declare
  p record; e record;
  v_run numeric; v_t timestamptz; v_calc numeric; v_custo numeric; v_res numeric; v_prox numeric;
  v_bulk boolean; v_primeiro boolean;
begin
  create temp table _ev on commit drop as
    select i.produto_id, m.t, 'compra'::text as motivo, oc.id as ref, i.id as item_id, i.custo_anterior as ant,
           i.quantidade_compra * i.fator_conversao as q, i.custo_unitario_final as entrada, null::numeric as depois,
           -- saldo de antes = saldo de hoje menos tudo que se moveu do recebimento em diante
           (select coalesce(sum(s.quantidade), 0) from estoque_saldos s where s.produto_id = i.produto_id)
           - (select coalesce(sum(x.quantidade), 0) from movimentacoes_estoque x where x.produto_id = i.produto_id and x.created_at >= m.t) as saldo,
           oc.data_compra, oc.numero, i.created_at as ordem
      from ordem_compra_itens i
      join ordens_compra oc on oc.id = i.ordem_compra_id and oc.status = 'recebida'
      join lateral (select max(created_at) as t from movimentacoes_estoque
                     where referencia_tipo = 'ordem_compra' and referencia_id = oc.id
                       and tipo_movimento = 'compra' and produto_id = i.produto_id) m on m.t is not null
    union all
    select o.produto_acabado_id, o.data_conclusao, 'producao', o.id, null, o.custo_produto_antes, o.quantidade_produzida,
           o.custo_producao_total / nullif(o.quantidade_produzida, 0), o.custo_produto_depois, o.saldo_produto_antes,
           null, null, o.created_at
      from ordens_producao o
     where o.custo_produto_depois is not null and coalesce(o.custo_alterado_pela_op, false);

  for p in select id, sku_interno, coalesce(custo_atual, 0) as custo_atual from produtos order by id loop
    v_run := null; v_t := timestamptz '2000-01-01 00:00-03'; v_primeiro := true;
    -- OCs antigas digitadas todas em 29/09/2026: antes disso, vale o preço da última
    -- compra pela DATA DA OC (o custo do cadastro naquela época era só uma estimativa)
    v_bulk := coalesce((select (min(t) at time zone 'America/Sao_Paulo')::date = date '2026-09-29' from _ev
                         where produto_id = p.id and motivo = 'compra'), false);
    if v_bulk then
      insert into custo_historico (produto_id, vigente_desde, custo, motivo, referencia_id, item_id, quantidade, custo_entrada, estimado)
        select p.id, data_compra::timestamp at time zone 'America/Sao_Paulo', entrada, 'inicial', ref, item_id, q, entrada, true
          from _ev where produto_id = p.id and motivo = 'compra' and (t at time zone 'America/Sao_Paulo')::date = date '2026-09-29'
         order by data_compra, numero, ordem;
    end if;

    for e in select *, lead(ant) over (order by t, ordem, item_id) as prox from _ev where produto_id = p.id order by t, ordem, item_id loop
      if v_primeiro then
        if not v_bulk and coalesce(e.ant, 0) > 0 then
          -- decisão do JG (25/12/2026): a chapa 29x14x16 tinha R$ 1,15 no cadastro só como estimativa;
          -- antes da 1ª compra (OC #15, 09/10/2026) vale o preço dessa compra (R$ 0,8504)
          insert into custo_historico (produto_id, vigente_desde, custo, motivo, estimado)
            values (p.id, v_t, case when p.sku_interno = 'CHAPA291416' and e.motivo = 'compra' then e.entrada else e.ant end, 'inicial', true);
        end if;
      elsif e.ant is distinct from v_run then   -- mudou sem compra/produção registrada
        insert into custo_historico (produto_id, vigente_desde, custo, custo_anterior, motivo, estimado)
          values (p.id, v_t, coalesce(e.ant, 0), v_run, 'digitado', true);
      end if;
      v_calc := round(calc_custo_medio(e.saldo, e.ant, e.q, e.entrada), 6);
      v_prox := coalesce(e.prox, p.custo_atual);
      v_custo := case when e.motivo = 'producao' then e.depois
                      when abs(v_prox - v_calc) <= 0.00001 * greatest(v_calc, 0.000001) then v_prox   -- só arredondamento
                      else v_calc end;
      v_res := v_custo - v_calc;
      insert into custo_historico (produto_id, vigente_desde, custo, custo_anterior, motivo, referencia_id, item_id,
                                   saldo_antes, quantidade, custo_entrada, residuo, estimado)
        values (p.id, e.t, v_custo, e.ant, e.motivo, e.ref, e.item_id, e.saldo, e.q, e.entrada, v_res, true);
      v_run := v_custo; v_t := e.t; v_primeiro := false;
    end loop;

    if v_primeiro then
      if p.custo_atual > 0 then
        insert into custo_historico (produto_id, vigente_desde, custo, motivo, estimado) values (p.id, v_t, p.custo_atual, 'inicial', true);
      end if;
    elsif v_run is distinct from p.custo_atual then
      insert into custo_historico (produto_id, vigente_desde, custo, custo_anterior, motivo, estimado)
        values (p.id, v_t, p.custo_atual, v_run, 'digitado', true);
    end if;
  end loop;
end $$;

-- ---------- 4. custo digitado: registra; com origem "ficha", recusa ----------
create function produtos_custo_proteger() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_interno boolean := coalesce(current_setting('erp.custo_interno', true), '') = '1';
begin
  if tg_op = 'UPDATE' and new.origem_custo = 'ficha' and old.origem_custo <> 'ficha' and not v_interno
     and not exists (select 1 from ficha_tecnica_itens where produto_acabado_id = new.id) then
    raise exception '"%" não tem ficha técnica: a origem do custo precisa ser "Compra/produção". Cadastre a ficha primeiro.', new.nome;
  end if;
  if tg_op = 'INSERT' and new.origem_custo = 'ficha' then new.origem_custo := 'compra_producao'; end if;   -- ficha só existe depois
  if tg_op = 'UPDATE' and not v_interno and new.origem_custo = 'ficha' and new.custo_atual is distinct from old.custo_atual then
    raise exception 'O custo de "%" vem da ficha técnica e não pode ser digitado. Mude o custo dos componentes ou troque a origem do custo para "Compra/produção".', new.nome;
  end if;
  return new;
end $$;
create trigger trg_produtos_custo_proteger before insert or update of custo_atual, origem_custo on produtos
  for each row execute function produtos_custo_proteger();

create function produtos_custo_registrar() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('erp.custo_interno', true), '') = '1' then return null; end if;
  if tg_op = 'INSERT' then
    if coalesce(new.custo_atual, 0) <= 0 then return null; end if;
  elsif new.custo_atual is not distinct from old.custo_atual then return null;
  end if;
  insert into custo_historico (produto_id, vigente_desde, custo, custo_anterior, motivo, usuario_email)
    values (new.id, now(), coalesce(new.custo_atual, 0), case when tg_op = 'UPDATE' then old.custo_atual end, 'digitado', auth.jwt() ->> 'email');
  return null;
end $$;
-- trava ANTES de segurar a linha do produto (evita espera cruzada com "Corrigir OC")
create function produtos_custo_travar() returns trigger
language plpgsql security definer set search_path = public as $$
begin perform custo_travar(false); return null; end $$;
create trigger trg_produtos_custo_travar before insert or update of custo_atual on produtos
  for each statement execute function produtos_custo_travar();
create trigger trg_produtos_custo_registrar after insert or update of custo_atual on produtos
  for each row execute function produtos_custo_registrar();

-- primeira linha da ficha → origem "ficha" (como sempre foi); sem ficha → "compra_producao"
alter table produtos add column ficha_alterada_em timestamptz;
create function ficha_ajustar_origem() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_ids uuid[] := array[case when tg_op <> 'DELETE' then new.produto_acabado_id end, case when tg_op <> 'INSERT' then old.produto_acabado_id end];
        n int;
begin
  foreach v_id in array v_ids loop
    if v_id is null then continue; end if;
    select count(*) into n from ficha_tecnica_itens where produto_acabado_id = v_id;
    update produtos
       set ficha_alterada_em = now(),
           origem_custo = case when n = 0 then 'compra_producao'
                               when n = 1 and tg_op = 'INSERT' then 'ficha' else origem_custo end
     where id = v_id;
  end loop;
  return null;
end $$;
create trigger trg_ficha_ajustar_origem after insert or update or delete on ficha_tecnica_itens
  for each row execute function ficha_ajustar_origem();

revoke all on function produtos_custo_proteger(), produtos_custo_travar(), produtos_custo_registrar(), ficha_ajustar_origem() from public, anon, authenticated;

-- ---------- 5. custo pela ficha respeita a origem de cada componente ----------
create or replace view vw_custo_ficha with (security_invoker = true) as
with recursive explosao as (
  select f.produto_acabado_id as raiz, f.produto_materia_prima_id as componente, f.quantidade_necessaria::numeric as qtd, 1 as nivel
    from ficha_tecnica_itens f
  union all
  select e.raiz, f.produto_materia_prima_id, e.qtd * f.quantidade_necessaria, e.nivel + 1
    from explosao e
    join produtos c on c.id = e.componente and c.origem_custo = 'ficha'
    join ficha_tecnica_itens f on f.produto_acabado_id = e.componente
   where e.nivel < 10
), folhas as (
  select e.* from explosao e join produtos c on c.id = e.componente
   where c.origem_custo <> 'ficha'
      or not exists (select 1 from ficha_tecnica_itens f where f.produto_acabado_id = e.componente)
)
select fo.raiz as produto_id,
       sum(fo.qtd * coalesce(p.custo_atual, 0)) as custo_ficha,
       count(*) filter (where coalesce(p.custo_atual, 0) <= 0) as componentes_sem_custo,
       string_agg(distinct p.nome, ', ') filter (where coalesce(p.custo_atual, 0) <= 0) as nomes_sem_custo
  from folhas fo join produtos p on p.id = fo.componente
 group by fo.raiz;

create or replace view vw_custo_unitario with (security_invoker = true) as
select p.id as produto_id,
       case when p.origem_custo = 'ficha' and f.produto_id is not null then
              case when coalesce(f.componentes_sem_custo, 0) > 0 or coalesce(f.custo_ficha, 0) <= 0 then null else f.custo_ficha end
            when coalesce(p.custo_atual, 0) > 0 then p.custo_atual
       end as custo_unitario,
       case when p.origem_custo = 'ficha' and f.produto_id is not null then
              case when coalesce(f.componentes_sem_custo, 0) > 0 or coalesce(f.custo_ficha, 0) <= 0 then 'ficha_incompleta' else 'ficha' end
            when coalesce(p.custo_atual, 0) > 0 then 'cadastro'
            else 'sem_custo'
       end as fonte_custo
  from produtos p left join vw_custo_ficha f on f.produto_id = p.id;

-- ---------- 6. receber / estornar OC e concluir OP (mesma conta + histórico) ----------
CREATE OR REPLACE FUNCTION public.receber_ordem_compra(p_ordem_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_oc ordens_compra%rowtype;
  v_sem_peso text;
  v_base_total numeric;
  item record;
  v_saldo numeric;
  v_custo_ant numeric;
  v_custo_novo numeric;
begin
  perform custo_travar(false);   -- Lote 21
  select * into v_oc from ordens_compra where id = p_ordem_id for update;
  if not found then
    raise exception 'Ordem de compra não encontrada.';
  end if;
  if v_oc.status <> 'rascunho' then
    raise exception 'Só dá pra receber uma OC em rascunho (a OC #% está "%").', v_oc.numero, v_oc.status;
  end if;
  if not exists (select 1 from ordem_compra_itens where ordem_compra_id = p_ordem_id) then
    raise exception 'A OC #% não tem itens.', v_oc.numero;
  end if;

  if v_oc.criterio_rateio = 'peso' then
    select string_agg(produto_nome, ', ') into v_sem_peso
      from vw_oc_itens where ordem_compra_id = p_ordem_id and coalesce(peso_kg, 0) <= 0;
    if v_sem_peso is not null then
      raise exception 'Rateio por peso: estes produtos estão sem peso cadastrado: %. Cadastre o peso (aba Produtos) ou troque o rateio para "valor".', v_sem_peso;
    end if;
  end if;

  select max(base_total) into v_base_total from vw_oc_itens where ordem_compra_id = p_ordem_id;
  if (v_oc.frete + v_oc.outras_despesas) > 0 and coalesce(v_base_total, 0) <= 0 then
    raise exception 'Não há base para ratear o frete: todos os itens estão com valor zero.';
  end if;

  perform set_config('erp.oc_interno', '1', true);
  perform set_config('erp.custo_interno', '1', true);

  for item in
    select * from vw_oc_itens where ordem_compra_id = p_ordem_id order by created_at, id
  loop
    select coalesce(sum(quantidade), 0) into v_saldo
      from estoque_saldos where produto_id = item.produto_id;
    select custo_atual into v_custo_ant
      from produtos where id = item.produto_id for update;

    update ordem_compra_itens
      set frete_rateado = item.frete_rateado,
          custo_unitario_final = item.custo_unitario_final,
          custo_anterior = v_custo_ant
      where id = item.id;

    insert into estoque_saldos (produto_id, local, quantidade)
    values (item.produto_id, item.local_entrada, item.quantidade_estoque)
    on conflict (produto_id, local) do update
      set quantidade = estoque_saldos.quantidade + excluded.quantidade, updated_at = now();

    insert into movimentacoes_estoque
      (produto_id, local, tipo_movimento, quantidade, referencia_tipo, referencia_id, observacao)
    values
      (item.produto_id, item.local_entrada, 'compra', item.quantidade_estoque,
       'ordem_compra', p_ordem_id, 'OC #' || v_oc.numero);

    update produtos
      set custo_atual = calc_custo_medio(v_saldo, v_custo_ant, item.quantidade_estoque, item.custo_unitario_final),
          updated_at = now()
      where id = item.produto_id
      returning custo_atual into v_custo_novo;

    -- Lote 21: histórico de custo (quem mudou, por quê e com quais números)
    insert into custo_historico (produto_id, vigente_desde, custo, custo_anterior, motivo, referencia_id, item_id,
                                 saldo_antes, quantidade, custo_entrada, usuario_email)
    values (item.produto_id, now(), v_custo_novo, v_custo_ant, 'compra', p_ordem_id, item.id,
            v_saldo, item.quantidade_estoque, round(item.custo_unitario_final, 6), auth.jwt() ->> 'email');
  end loop;

  update ordens_compra
    set status = 'recebida', data_recebimento = now()
    where id = p_ordem_id;

  perform set_config('erp.oc_interno', '', true);
  perform set_config('erp.custo_interno', '', true);
end;
$function$

;
CREATE OR REPLACE FUNCTION public.estornar_ordem_compra(p_ordem_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_oc ordens_compra%rowtype;
  v_bloqueio text;
  item record;
  v_dig record;
begin
  perform custo_travar(false);   -- Lote 21
  select * into v_oc from ordens_compra where id = p_ordem_id for update;
  if not found then
    raise exception 'Ordem de compra não encontrada.';
  end if;
  if v_oc.status <> 'recebida' then
    raise exception 'Só dá pra estornar uma OC recebida (a OC #% está "%").', v_oc.numero, v_oc.status;
  end if;

  select string_agg(distinct p.nome, ', ') into v_bloqueio
  from ordem_compra_itens i
  join produtos p on p.id = i.produto_id
  where i.ordem_compra_id = p_ordem_id
    and exists (
      select 1 from movimentacoes_estoque m
      where m.produto_id = i.produto_id
        and m.tipo_movimento in ('compra', 'producao_entrada')
        and m.created_at > v_oc.data_recebimento
        and not (m.referencia_tipo = 'ordem_compra' and m.referencia_id = p_ordem_id)
    );
  if v_bloqueio is not null then
    raise exception 'Não dá pra estornar a OC #%: depois dela houve outra compra ou produção de: %. Estorne as mais recentes primeiro, ou corrija com um ajuste manual.', v_oc.numero, v_bloqueio;
  end if;

  -- Lote 21: alguém digitou custo depois do recebimento? Estornar apagaria esse custo.
  -- (se o custo já foi voltado para o valor que a OC deixou, não há o que perder)
  select p.nome, p.custo_atual, oc.custo as custo_da_oc, d.custo as digitado, d.vigente_desde, d.usuario_email, d.estimado
    into v_dig
    from ordem_compra_itens i
    join produtos p on p.id = i.produto_id
    join lateral (select h.id, h.custo from custo_historico h
                   where h.produto_id = i.produto_id and h.referencia_id = p_ordem_id and h.motivo = 'compra'
                   order by h.id desc limit 1) oc on true
    join lateral (select h.* from custo_historico h
                   where h.produto_id = i.produto_id and h.motivo = 'digitado' and h.id > oc.id
                   order by h.id desc limit 1) d on true
   where i.ordem_compra_id = p_ordem_id
     and p.custo_atual is distinct from oc.custo
   order by p.nome limit 1;
  if found then
    raise exception 'Não dá pra estornar a OC #%: o custo de "%" foi digitado depois do recebimento (R$ %, %). O estorno devolveria o custo de antes da compra e apagaria o valor digitado. Se quiser estornar mesmo assim, volte o custo para R$ % no cadastro do produto e tente de novo.',
      v_oc.numero, v_dig.nome, replace(trim_scale(v_dig.digitado)::text, '.', ','),
      case when v_dig.estimado then 'em data não registrada, antes do histórico de custos'
           else 'em ' || to_char(v_dig.vigente_desde at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI')
                || ' por ' || coalesce(v_dig.usuario_email, 'usuário não identificado') end,
      replace(trim_scale(v_dig.custo_da_oc)::text, '.', ',');
  end if;

  perform set_config('erp.oc_interno', '1', true);
  perform set_config('erp.custo_interno', '1', true);

  -- ordem inversa do recebimento: se o mesmo produto aparece 2x,
  -- o custo termina no valor de antes da OC inteira
  for item in
    select i.*, (i.quantidade_compra * i.fator_conversao) as quantidade_estoque
    from ordem_compra_itens i
    where i.ordem_compra_id = p_ordem_id
    order by i.created_at desc, i.id desc
  loop
    insert into estoque_saldos (produto_id, local, quantidade)
    values (item.produto_id, item.local_entrada, -item.quantidade_estoque)
    on conflict (produto_id, local) do update
      set quantidade = estoque_saldos.quantidade - item.quantidade_estoque, updated_at = now();

    insert into movimentacoes_estoque
      (produto_id, local, tipo_movimento, quantidade, referencia_tipo, referencia_id, observacao)
    values
      (item.produto_id, item.local_entrada, 'estorno_compra', -item.quantidade_estoque,
       'ordem_compra', p_ordem_id, 'Estorno OC #' || v_oc.numero);

    update produtos
      set custo_atual = item.custo_anterior, updated_at = now()
      where id = item.produto_id;

    insert into custo_historico (produto_id, vigente_desde, custo, custo_anterior, motivo, referencia_id, item_id, usuario_email)
    values (item.produto_id, now(), coalesce(item.custo_anterior, 0),
            (select h.custo from custo_historico h where h.produto_id = item.produto_id order by h.vigente_desde desc, h.id desc limit 1),
            'estorno_compra', p_ordem_id, item.id, auth.jwt() ->> 'email');

    update ordem_compra_itens
      set frete_rateado = null, custo_unitario_final = null, custo_anterior = null
      where id = item.id;
  end loop;

  update ordens_compra
    set status = 'rascunho', data_recebimento = null
    where id = p_ordem_id;

  perform set_config('erp.oc_interno', '', true);
  perform set_config('erp.custo_interno', '', true);
end;
$function$

;
CREATE OR REPLACE FUNCTION public.concluir_ordem_producao(p_ordem_id uuid, p_quantidade_produzida numeric, p_local_destino local_estoque DEFAULT 'fisico'::local_estoque, p_consumir_da_materia_prima boolean DEFAULT false)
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
  perform custo_travar(false);   -- Lote 21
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

  perform set_config('erp.custo_interno', '1', true);
  update produtos
    set custo_atual = case when v_sem_custo > 0 then custo_atual else calc_custo_medio(v_saldo, v_custo_ant, p_quantidade_produzida,
                                       v_custo_total / p_quantidade_produzida) end,
        updated_at = now()
    where id = v_produto_acabado_id;
  perform set_config('erp.custo_interno', '', true);

  if v_sem_custo = 0 then   -- Lote 21: histórico de custo
    insert into custo_historico (produto_id, vigente_desde, custo, custo_anterior, motivo, referencia_id,
                                 saldo_antes, quantidade, custo_entrada, usuario_email)
    select v_produto_acabado_id, now(), p.custo_atual, v_custo_ant, 'producao', p_ordem_id,
           v_saldo, p_quantidade_produzida, v_custo_total / p_quantidade_produzida, auth.jwt() ->> 'email'
      from produtos p where p.id = v_produto_acabado_id;
  end if;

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

;

-- ---------- conferência ----------
do $$
declare v_erro text;
begin
  if (select h from _antes21) is distinct from
     (select md5(string_agg(id::text || coalesce(custo_atual::text, '-') || updated_at::text, '|' order by id)) from produtos) then
    raise exception 'PARADO: algum custo mudou durante a migração. Nada foi aplicado.';
  end if;
  -- o último registro do histórico de cada produto tem que ser o custo atual
  select string_agg(p.sku_interno, ', ') into v_erro
    from produtos p
    left join lateral (select h.custo from custo_historico h where h.produto_id = p.id order by h.vigente_desde desc, h.id desc limit 1) u on true
   where coalesce(u.custo, 0) <> coalesce(p.custo_atual, 0);
  if v_erro is not null then raise exception 'PARADO: histórico não fecha com o custo atual de: %. Nada foi aplicado.', v_erro; end if;
end $$;

commit;
