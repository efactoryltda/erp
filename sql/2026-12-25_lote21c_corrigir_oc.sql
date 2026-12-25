-- ============================================================
-- ERP E-Factory — LOTE 21c — Corrigir OC recebida (25/12/2026)
-- STATUS: aplicada em produção em 25/12/2026 (13:40, Brasília), com OK do JG.
-- Precisa dos Lotes 21a e 21b. Ordem: 21a → 21b → 21c → telas.
--
--   previa_corrigir_ordem_compra(oc, dados)            → mostra tudo e NÃO grava nada
--   corrigir_ordem_compra(oc, dados, motivo, assinatura) → grava
-- Pode mudar: preço, quantidade, fator, frete, outras despesas e critério de rateio.
-- Trocar/incluir/remover produto continua exigindo estorno.
-- Refaz a média daquela OC em diante (compras, produções e estornos seguintes); custo
-- digitado depois prevalece e o recálculo para ali. Só mudam as vendas cujo custo
-- dependia daquela compra; o valor antigo fica guardado.
-- Não altera: registro das OPs (custo_producao_total), consumo próprio, faturamento.
-- Rodar o arquivo INTEIRO de uma vez (tem begin/commit próprios).
-- ============================================================
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.congelar_vendas_pendentes()') is null then raise exception 'PARADO: rode os Lotes 21a e 21b antes. Nada foi aplicado.'; end if;
  if to_regclass('public.oc_correcoes') is not null then raise exception 'PARADO: o Lote 21c já foi aplicado. Nada foi alterado.'; end if;
end $$;

create table oc_correcoes (
  id              uuid primary key default gen_random_uuid(),
  ordem_compra_id uuid not null references ordens_compra(id) on delete cascade,
  motivo          text not null,
  usuario_email   text,
  criado_em       timestamptz not null default now(),
  antes           jsonb not null,      -- cabeçalho e itens antes
  depois          jsonb not null,
  resumo          jsonb not null       -- custos, vendas e lucro por mês (o que a prévia mostrou)
);
create index idx_oc_correcoes_oc on oc_correcoes (ordem_compra_id, criado_em desc);
create table oc_correcoes_vendas (
  correcao_id    uuid not null references oc_correcoes(id) on delete cascade,
  pedido_item_id uuid not null references pedido_itens(id) on delete cascade,
  custo_antes    numeric not null,
  custo_depois   numeric not null,
  primary key (correcao_id, pedido_item_id)
);
create index idx_oc_correcoes_vendas_item on oc_correcoes_vendas (pedido_item_id);
alter table oc_correcoes enable row level security;
alter table oc_correcoes_vendas enable row level security;
create policy oc_correcoes_select on oc_correcoes for select to authenticated using (true);
create policy oc_correcoes_vendas_select on oc_correcoes_vendas for select to authenticated using (true);
revoke all on oc_correcoes, oc_correcoes_vendas from public, anon, authenticated;
grant select on oc_correcoes, oc_correcoes_vendas to authenticated, service_role;

-- retrato do que pode ser corrigido
create function oc_retrato(p_ordem_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('frete', oc.frete, 'outras_despesas', oc.outras_despesas, 'criterio_rateio', oc.criterio_rateio,
    'itens', (select jsonb_agg(jsonb_build_object('id', i.id, 'produto', p.nome, 'quantidade_compra', i.quantidade_compra,
                'fator_conversao', i.fator_conversao, 'preco_unitario_compra', i.preco_unitario_compra,
                'frete_rateado', i.frete_rateado, 'custo_unitario_final', i.custo_unitario_final) order by i.created_at, i.id)
                from ordem_compra_itens i join produtos p on p.id = i.produto_id where i.ordem_compra_id = oc.id))
    from ordens_compra oc where oc.id = p_ordem_id;
$$;

-- ---------- motor (interno): aplica a correção e devolve o resumo ----------
create function oc_corrigir_aplicar(p_ordem_id uuid, p_dados jsonb, p_motivo text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp set client_min_messages = warning as $$
declare
  v_oc ordens_compra%rowtype;
  v_antes jsonb; v_depois jsonb; v_resumo jsonb; v_custos jsonb; v_meses jsonb;
  v_txt text; v_correcao uuid := gen_random_uuid();
  v_frete numeric; v_desp numeric; v_crit text; v_base numeric;
  i record; e record; st record;
  v_ini_t timestamptz; v_ini_id bigint;
  v_ant numeric; v_saldo numeric; v_q numeric; v_ent numeric; v_novo numeric; v_dq numeric; v_velho numeric; v_dif numeric;
  v_nova_compra boolean; v_n int; v_ped int; v_pend int;
begin
  perform custo_travar(true);   -- ninguém vende/recebe/produz no meio da conta
  select * into v_oc from ordens_compra where id = p_ordem_id for update;
  if not found then raise exception 'Ordem de compra não encontrada.'; end if;
  if v_oc.status <> 'recebida' then
    raise exception 'Só dá pra corrigir uma OC recebida (a OC #% está "%"). Em rascunho, é só editar.', v_oc.numero, v_oc.status;
  end if;

  -- ---- valida os dados
  v_frete := coalesce((p_dados ->> 'frete')::numeric, v_oc.frete);
  v_desp  := coalesce((p_dados ->> 'outras_despesas')::numeric, v_oc.outras_despesas);
  v_crit  := coalesce(p_dados ->> 'criterio_rateio', v_oc.criterio_rateio);
  if v_frete < 0 or v_desp < 0 then raise exception 'Frete e despesas não podem ser negativos.'; end if;
  if v_crit not in ('valor', 'peso') then raise exception 'Critério de rateio inválido: %.', v_crit; end if;
  drop table if exists pg_temp._dados; drop table if exists pg_temp._est; drop table if exists pg_temp._oc_ev; drop table if exists pg_temp._vendas;
  create temp table _dados on commit drop as
    select (x ->> 'id')::uuid as id, (x ->> 'quantidade_compra')::numeric(14,3) as q, (x ->> 'fator_conversao')::numeric(14,6) as fator,
           (x ->> 'preco_unitario_compra')::numeric(14,4) as preco
      from jsonb_array_elements(coalesce(p_dados -> 'itens', '[]'::jsonb)) x;
  if (select count(*) from _dados) <> (select count(distinct id) from _dados)
     or exists (select 1 from _dados d where not exists (select 1 from ordem_compra_itens oi where oi.id = d.id and oi.ordem_compra_id = p_ordem_id)) then
    raise exception 'Os itens enviados não são os desta OC. Pra trocar, incluir ou remover produto, estorne a OC.';
  end if;
  if exists (select 1 from _dados where q <= 0 or fator <= 0 or preco < 0) then
    raise exception 'Quantidade e fator precisam ser maiores que zero, e o preço não pode ser negativo.';
  end if;

  -- cada item precisa ter o registro do recebimento atual no histórico
  create temp table _oc_ev on commit drop as
    select oi.id as item_id, oi.produto_id, oi.local_entrada, oi.quantidade_compra * oi.fator_conversao as q_velha,
           (select max(h.id) from custo_historico h where h.item_id = oi.id and h.motivo = 'compra' and h.referencia_id = p_ordem_id) as ev_id
      from ordem_compra_itens oi where oi.ordem_compra_id = p_ordem_id;
  if exists (select 1 from _oc_ev where ev_id is null) then
    raise exception 'A OC #% não tem o recebimento no histórico de custos; não dá pra corrigir com segurança. Nada foi alterado.', v_oc.numero;
  end if;

  v_antes := oc_retrato(p_ordem_id);
  perform set_config('erp.oc_interno', '1', true);
  perform set_config('erp.custo_interno', '1', true);

  -- ---- grava os novos valores e refaz o rateio (mesma regra do recebimento)
  update ordens_compra set frete = v_frete, outras_despesas = v_desp, criterio_rateio = v_crit where id = p_ordem_id;
  update ordem_compra_itens oi
     set quantidade_compra = coalesce(d.q, oi.quantidade_compra), fator_conversao = coalesce(d.fator, oi.fator_conversao),
         preco_unitario_compra = coalesce(d.preco, oi.preco_unitario_compra)
    from _dados d where d.id = oi.id;
  if v_crit = 'peso' then
    select string_agg(p.nome, ', ') into v_txt from ordem_compra_itens oi join produtos p on p.id = oi.produto_id
     where oi.ordem_compra_id = p_ordem_id and coalesce(p.peso_kg, 0) <= 0;
    if v_txt is not null then raise exception 'Rateio por peso: estes produtos estão sem peso cadastrado: %.', v_txt; end if;
  end if;
  select sum(case when v_crit = 'peso' then oi.quantidade_compra * oi.fator_conversao * p.peso_kg
                  else oi.quantidade_compra * oi.preco_unitario_compra end) into v_base
    from ordem_compra_itens oi join produtos p on p.id = oi.produto_id where oi.ordem_compra_id = p_ordem_id;
  if v_frete + v_desp > 0 and coalesce(v_base, 0) <= 0 then raise exception 'Não há base para ratear o frete: todos os itens estão com valor zero.'; end if;
  update ordem_compra_itens oi
     set frete_rateado = f.rateio,
         custo_unitario_final = (oi.quantidade_compra * oi.preco_unitario_compra + f.rateio) / (oi.quantidade_compra * oi.fator_conversao)
    from (select x.id, case when v_frete + v_desp = 0 then 0
                 else (v_frete + v_desp) * (case when v_crit = 'peso' then x.quantidade_compra * x.fator_conversao * p.peso_kg
                                                 else x.quantidade_compra * x.preco_unitario_compra end) / v_base end as rateio
            from ordem_compra_itens x join produtos p on p.id = x.produto_id where x.ordem_compra_id = p_ordem_id) f
   where f.id = oi.id;

  v_depois := oc_retrato(p_ordem_id);
  if v_antes = v_depois then raise exception 'Nada mudou: os valores são os mesmos da OC.'; end if;

  -- ---- quantidade corrigida ajusta o estoque (no local em que a OC entrou)
  for i in select ev.*, oi.quantidade_compra * oi.fator_conversao - ev.q_velha as dif
             from _oc_ev ev join ordem_compra_itens oi on oi.id = ev.item_id
            where oi.quantidade_compra * oi.fator_conversao <> ev.q_velha order by ev.produto_id, ev.item_id loop
    insert into estoque_saldos (produto_id, local, quantidade) values (i.produto_id, i.local_entrada, i.dif)
      on conflict (produto_id, local) do update set quantidade = estoque_saldos.quantidade + excluded.quantidade, updated_at = now();
    insert into movimentacoes_estoque (produto_id, local, tipo_movimento, quantidade, referencia_tipo, referencia_id, observacao, usuario_email)
      values (i.produto_id, i.local_entrada, 'ajuste', i.dif, 'ordem_compra', p_ordem_id,
              'Correção da OC #' || v_oc.numero || ': ' || coalesce(p_motivo, ''), auth.jwt() ->> 'email');
  end loop;

  -- ---- refaz a média, registro por registro, desta OC em diante
  create temp table _est (produto_id uuid primary key, velho numeric, novo numeric, dq numeric) on commit drop;
  select h.vigente_desde, h.id into v_ini_t, v_ini_id from custo_historico h
   where h.id in (select ev_id from _oc_ev) or (h.motivo = 'inicial' and h.item_id in (select item_id from _oc_ev))
   order by h.vigente_desde, h.id limit 1;

  for e in select h.*, (h.id in (select ev_id from _oc_ev) or (h.motivo = 'inicial' and h.item_id in (select item_id from _oc_ev))) as desta_oc
             from custo_historico h where (h.vigente_desde, h.id) >= (v_ini_t, v_ini_id) order by h.vigente_desde, h.id loop
    select * into st from _est where produto_id = e.produto_id;
    v_dif := 0;
    if e.motivo = 'producao' and e.referencia_id is not null and exists (select 1 from _est where novo <> velho) then
      -- componentes desta OP que ficaram com outro custo mudam o custo do que ela fez
      select coalesce(sum(-m.quantidade * (s.novo - s.velho)), 0) into v_dif
        from movimentacoes_estoque m join _est s on s.produto_id = m.produto_id
       where m.referencia_tipo = 'ordem_producao' and m.referencia_id = e.referencia_id and m.tipo_movimento = 'producao_consumo';
    end if;
    if st.produto_id is null and not e.desta_oc and v_dif = 0 then continue; end if;

    v_dq := coalesce(st.dq, 0);
    -- se o registro não partiu do custo que vinha antes, ele tem base própria
    v_ant := case when st.produto_id is null or e.custo_anterior is distinct from st.velho then e.custo_anterior else st.novo end;
    v_saldo := e.saldo_antes; v_q := e.quantidade; v_ent := e.custo_entrada;
    if e.motivo = 'digitado' then
      v_novo := e.custo;                                   -- o digitado prevalece
    elsif e.motivo = 'inicial' then
      if e.desta_oc then
        select oi.custo_unitario_final, oi.quantidade_compra * oi.fator_conversao into v_ent, v_q from ordem_compra_itens oi where oi.id = e.item_id;
        v_novo := v_ent;
      else v_novo := e.custo; end if;
    elsif e.motivo = 'estorno_compra' then
      select h.custo_anterior into v_novo from custo_historico h where h.item_id = e.item_id and h.motivo = 'compra' and h.id < e.id order by h.id desc limit 1;
      v_novo := coalesce(v_novo, e.custo);
    else                                                   -- compra ou produção: média ponderada
      v_saldo := e.saldo_antes + v_dq;
      if e.desta_oc then
        select oi.custo_unitario_final, oi.quantidade_compra * oi.fator_conversao into v_ent, v_q from ordem_compra_itens oi where oi.id = e.item_id;
        v_dq := v_dq + v_q - e.quantidade;
      elsif v_dif <> 0 then
        v_ent := v_ent + v_dif / e.quantidade;
      end if;
      v_novo := round(calc_custo_medio(v_saldo, v_ant, v_q, v_ent) + e.residuo, 6);
      if e.motivo = 'compra' and v_ant is distinct from e.custo_anterior then   -- estornar aquela OC depois devolve o custo certo
        update ordem_compra_itens oi set custo_anterior = v_ant from ordens_compra o
         where oi.id = e.item_id and o.id = oi.ordem_compra_id and o.status = 'recebida'
           and e.id = (select max(h.id) from custo_historico h where h.item_id = e.item_id and h.motivo = 'compra');
      end if;
    end if;

    update custo_historico set custo = v_novo, custo_anterior = v_ant, saldo_antes = v_saldo, quantidade = v_q, custo_entrada = v_ent where id = e.id;
    insert into _est values (e.produto_id, e.custo, v_novo, v_dq)
      on conflict (produto_id) do update set velho = excluded.velho, novo = excluded.novo, dq = excluded.dq;
  end loop;

  -- segurança: a conta antiga tem que terminar no custo que está no cadastro
  select string_agg(p.nome, ', ') into v_txt from _est s join produtos p on p.id = s.produto_id where coalesce(p.custo_atual, 0) <> s.velho;
  if v_txt is not null then raise exception 'O histórico de custos não fecha com o custo atual de: %. Nada foi alterado.', v_txt; end if;

  select coalesce(jsonb_agg(jsonb_build_object('produto', p.nome, 'sku', p.sku_interno, 'origem_custo', p.origem_custo, 'antes', s.velho, 'depois', s.novo) order by p.nome), '[]')
    into v_custos from _est s join produtos p on p.id = s.produto_id;
  update produtos p set custo_atual = s.novo, updated_at = now() from _est s where s.produto_id = p.id and s.novo <> s.velho;

  -- ---- vendas cujo custo dependia desta compra (mesma composição e mesma data de antes)
  create temp table _vendas on commit drop as
    select pi.id, pi.pedido_id, pi.quantidade, pi.custo_unitario_venda as antes, custo_da_composicao(pi.custo_composicao, pi.custo_data_ref) as depois, pi.custo_data_ref
      from pedido_itens pi
     where pi.custo_unitario_venda is not null and pi.custo_composicao ?| (select array_agg(produto_id::text) from _est);
  delete from _vendas where depois is null or depois = antes;
  update pedido_itens pi set custo_unitario_venda = v.depois, custo_congelado_em = now(), custo_fonte = 'correcao_oc' from _vendas v where v.id = pi.id;

  select count(*), count(distinct v.pedido_id) into v_n, v_ped from _vendas v join pedidos_venda pv on pv.id = v.pedido_id and pv.status = 'confirmado';
  select coalesce(jsonb_agg(m order by m ->> 'mes'), '[]') into v_meses from (
    select jsonb_build_object('mes', to_char(v.custo_data_ref at time zone 'America/Sao_Paulo', 'YYYY-MM'), 'vendas', count(*),
             'custo_antes', round(sum(v.quantidade * v.antes), 2), 'custo_depois', round(sum(v.quantidade * v.depois), 2),
             'mudanca_lucro', round(sum(v.quantidade * (v.antes - v.depois)), 2)) as m
      from _vendas v join pedidos_venda pv on pv.id = v.pedido_id and pv.status = 'confirmado'
     group by to_char(v.custo_data_ref at time zone 'America/Sao_Paulo', 'YYYY-MM')) q;

  v_resumo := jsonb_build_object('numero', v_oc.numero, 'antes', v_antes, 'depois', v_depois, 'custos', v_custos,
    'vendas', v_n, 'pedidos', v_ped, 'meses', v_meses,
    'mudanca_lucro', (select coalesce(sum((m ->> 'mudanca_lucro')::numeric), 0) from jsonb_array_elements(v_meses) m),
    'estoque', (select coalesce(jsonb_agg(jsonb_build_object('produto', p.nome, 'diferenca', oi.quantidade_compra * oi.fator_conversao - ev.q_velha,
                  'saldo_depois', (select sum(quantidade) from estoque_saldos s where s.produto_id = ev.produto_id and s.local = ev.local_entrada)) order by p.nome), '[]')
                  from _oc_ev ev join ordem_compra_itens oi on oi.id = ev.item_id join produtos p on p.id = ev.produto_id
                 where oi.quantidade_compra * oi.fator_conversao <> ev.q_velha),
    -- muda se a OC ou os custos mudarem entre a prévia e a confirmação (vendas novas não atrapalham)
    'assinatura', md5(v_antes::text || v_depois::text || v_custos::text));

  insert into oc_correcoes (id, ordem_compra_id, motivo, usuario_email, antes, depois, resumo)
    values (v_correcao, p_ordem_id, coalesce(p_motivo, '(prévia)'), auth.jwt() ->> 'email', v_antes, v_depois, v_resumo - 'antes' - 'depois');
  insert into oc_correcoes_vendas select v_correcao, id, antes, depois from _vendas;
  perform set_config('erp.oc_interno', '', true);
  perform set_config('erp.custo_interno', '', true);
  return v_resumo;
end $$;

-- ---------- prévia: roda a MESMA conta e desfaz tudo ----------
create function previa_corrigir_ordem_compra(p_ordem_id uuid, p_dados jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v jsonb;
begin
  begin
    v := oc_corrigir_aplicar(p_ordem_id, p_dados, null);
    raise exception 'DESFAZER' using errcode = 'P2101';   -- desfaz tudo que foi gravado acima
  exception when sqlstate 'P2101' then null;
  end;
  return v;
end $$;

create function corrigir_ordem_compra(p_ordem_id uuid, p_dados jsonb, p_motivo text, p_assinatura text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v jsonb;
begin
  if length(btrim(coalesce(p_motivo, ''))) < 3 then raise exception 'Informe o motivo da correção.'; end if;
  v := oc_corrigir_aplicar(p_ordem_id, p_dados, btrim(p_motivo));
  if v ->> 'assinatura' is distinct from p_assinatura then
    raise exception 'Algo mudou depois da prévia (custo ou a própria OC). Veja a prévia de novo antes de confirmar. Nada foi alterado.';
  end if;
  return v;
end $$;

revoke all on function oc_retrato(uuid), oc_corrigir_aplicar(uuid, jsonb, text), previa_corrigir_ordem_compra(uuid, jsonb),
  corrigir_ordem_compra(uuid, jsonb, text, text) from public, anon, authenticated;
grant execute on function previa_corrigir_ordem_compra(uuid, jsonb), corrigir_ordem_compra(uuid, jsonb, text, text) to authenticated;

commit;
