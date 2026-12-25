-- ============================================================
-- ERP E-Factory — LOTE 20 — Estorno de OP não mexe em custo (25/12/2026)
-- STATUS: aplicada em produção em 25/12/2026 (11:32, Brasília), com OK do JG.
--
-- Regra do dono: estorno de OP mexe SÓ em quantidades, nunca em custo.
-- O Lote 8b gravava produtos.custo_atual no estorno ("restaurado"/"recalculado").
--   1. previa_estorno_ordem_producao: sai todo o cálculo de custo.
--   2. estornar_ordem_producao: sai o UPDATE em produtos (e a trava dele).
-- Continua igual: devolve componentes, retira o produto, bloqueia sem saldo,
-- marca a OP estornada (data/usuário/observação) e as travas de exclusão/status.
-- Não toca em: concluir_ordem_producao, estornar_ordem_compra, nenhum dado.
--
-- Confere sozinha: se as funções no banco não forem exatamente as do Lote 8b
-- lidas em produção em 25/12/2026, PARA e nada é aplicado.
-- Rodar o arquivo INTEIRO de uma vez (tem begin/commit próprios).
-- Ordem: banco primeiro; index.html e preview.html publicados depois.
-- DESFAZER: recriar as duas funções com as seções 4 e 5 do Lote 8b.
-- ============================================================
begin;
set local lock_timeout = '5s';

do $$
declare r record; v_hash text;
begin
  for r in select * from (values
    ('public.previa_estorno_ordem_producao(uuid)',  '4b69bce8084ff029dde4af0695a49bbc'),
    ('public.estornar_ordem_producao(uuid, text)',  '34f193e225c93d2618d702dc78b9a1af')
  ) t(funcao, esperado) loop
    v_hash := md5(replace(pg_get_functiondef(r.funcao::regprocedure), E'\r', ''));   -- ignora quebra de linha Windows
    if v_hash <> r.esperado then
      raise exception 'PARADO: % não é a versão esperada do Lote 8b (já aplicado ou alterada depois?). Nada foi aplicado.', r.funcao;
    end if;
  end loop;
end $$;

-- ---------- 1. prévia do estorno (não grava nada) ----------
create or replace function previa_estorno_ordem_producao(p_ordem_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_op ordens_producao%rowtype;
  v_itens jsonb;
  v_bloqueios jsonb;
  v_prod record;
begin
  select * into v_op from ordens_producao where id = p_ordem_id;
  if not found then
    raise exception 'Ordem de produção não encontrada (OP excluída não tem estorno).';
  end if;
  if v_op.status = 'estornada' then
    raise exception 'Esta OP já foi estornada em % por %. Não dá pra estornar de novo.',
      to_char(v_op.estornada_em at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI'),
      coalesce(v_op.estornada_por_email, '—');
  end if;
  if v_op.status <> 'concluida' then
    raise exception 'Só dá pra estornar OP concluída (esta está "%").', v_op.status;
  end if;

  -- o que a OP fez, por produto e local → o estorno é o contrário
  with mov as (
    select m.produto_id, m.local, sum(m.quantidade) as qtd_op
    from movimentacoes_estoque m
    where m.referencia_tipo = 'ordem_producao'
      and m.referencia_id = p_ordem_id
      and m.tipo_movimento in ('producao_consumo', 'producao_entrada')
    group by m.produto_id, m.local
    having sum(m.quantidade) <> 0
  ), x as (
    select mov.produto_id, mov.local, -mov.qtd_op as qtd, p.nome, p.sku_interno,
           coalesce(s.quantidade, 0) as saldo,
           (select string_agg(rotulo_local_estoque(s2.local) || ': '
                              || replace(trim_scale(s2.quantidade)::text, '.', ','), '; ' order by s2.local)
              from estoque_saldos s2
             where s2.produto_id = mov.produto_id and s2.local <> mov.local and s2.quantidade > 0) as outros
    from mov
    join produtos p on p.id = mov.produto_id
    left join estoque_saldos s on s.produto_id = mov.produto_id and s.local = mov.local
  )
  select
    jsonb_agg(jsonb_build_object(
        'produto_id', produto_id, 'produto', nome, 'sku', sku_interno,
        'local', local, 'local_nome', rotulo_local_estoque(local),
        'quantidade', qtd, 'saldo_atual', saldo, 'saldo_depois', saldo + qtd,
        'falta', case when qtd < 0 and saldo + qtd < 0 then -(saldo + qtd) else 0 end,
        'outros_locais', outros)
      order by qtd desc, nome),
    coalesce(jsonb_agg(
        format('%s (%s): o estorno precisa tirar %s do estoque "%s", que tem só %s — faltam %s.%s',
               nome, sku_interno,
               replace(trim_scale(-qtd)::text, '.', ','), rotulo_local_estoque(local),
               replace(trim_scale(saldo)::text, '.', ','),
               replace(trim_scale(-(saldo + qtd))::text, '.', ','),
               case when outros is not null
                    then ' Em outros locais: ' || outros || '. Se foi transferido, transfira de volta antes de estornar.'
                    else ' Provavelmente já foi vendido ou usado.' end)
        order by nome) filter (where qtd < 0 and saldo + qtd < 0), '[]'::jsonb)
  into v_itens, v_bloqueios
  from x;

  if v_itens is null then
    raise exception 'Esta OP não tem movimentações de estoque registradas — não há o que estornar.';
  end if;

  -- regra do dono: estorno mexe só em quantidades. O custo é apenas LIDO, pra mostrar na tela.
  select id, nome, custo_atual into v_prod from produtos where id = v_op.produto_acabado_id;

  return jsonb_build_object(
    'ordem_id', v_op.id,
    'produto', v_prod.nome,
    'quantidade_produzida', v_op.quantidade_produzida,
    'pode_estornar', jsonb_array_length(v_bloqueios) = 0,
    'bloqueios', v_bloqueios,
    'itens', v_itens,
    -- 'custo' continua na resposta só pra compatibilidade com a tela: nunca há custo novo
    'custo', jsonb_build_object('acao', 'mantido', 'custo_atual', v_prod.custo_atual, 'custo_novo', null,
                                'motivo', 'O estorno mexe só nas quantidades; o custo de "' || v_prod.nome || '" não muda.'));
end;
$$;

-- ---------- 2. estorno: só quantidades ----------
create or replace function estornar_ordem_producao(p_ordem_id uuid, p_observacao text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prev jsonb;
  v_obs text := nullif(btrim(p_observacao), '');
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  item record;
begin
  -- trava a OP (dois cliques ao mesmo tempo: o segundo espera e depois falha)
  perform 1 from ordens_producao where id = p_ordem_id for update;
  if not found then
    raise exception 'Ordem de produção não encontrada (OP excluída não tem estorno).';
  end if;

  -- trava os saldos envolvidos enquanto confere
  perform 1 from estoque_saldos s
   where (s.produto_id, s.local) in (
     select m.produto_id, m.local from movimentacoes_estoque m
      where m.referencia_tipo = 'ordem_producao' and m.referencia_id = p_ordem_id)
   for update;

  v_prev := previa_estorno_ordem_producao(p_ordem_id);

  if not (v_prev ->> 'pode_estornar')::boolean then
    raise exception 'Estorno bloqueado — saldo insuficiente. %',
      (select string_agg(b, ' | ') from jsonb_array_elements_text(v_prev -> 'bloqueios') b);
  end if;

  for item in
    select * from jsonb_to_recordset(v_prev -> 'itens') as t(produto_id uuid, local local_estoque, quantidade numeric)
  loop
    insert into estoque_saldos (produto_id, local, quantidade)
    values (item.produto_id, item.local, item.quantidade)
    on conflict (produto_id, local) do update
      set quantidade = estoque_saldos.quantidade + item.quantidade, updated_at = now();

    insert into movimentacoes_estoque
      (produto_id, local, tipo_movimento, quantidade, referencia_tipo, referencia_id,
       observacao, usuario_email, data_referencia)
    values
      (item.produto_id, item.local, 'estorno_op', item.quantidade, 'ordem_producao', p_ordem_id,
       'Estorno de OP' || coalesce(': ' || v_obs, ''), auth.jwt() ->> 'email', v_hoje);
  end loop;

  perform set_config('erp.op_estorno', '1', true);
  update ordens_producao
     set status = 'estornada',
         estornada_em = now(),
         estornada_por = auth.uid(),
         estornada_por_email = auth.jwt() ->> 'email',
         observacao_estorno = v_obs,
         updated_at = now()
   where id = p_ordem_id;
  perform set_config('erp.op_estorno', '', true);

  return v_prev || jsonb_build_object('estornada', true);
end;
$$;

commit;
