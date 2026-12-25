-- Recorte do esquema de produção em 25/12/2026 (só estrutura, nenhum dado). Usado por tests/custo-lote21.test.mjs.
-- Não rodar em produção.
set check_function_bodies = off;
create type public.canal_venda as enum ('ml_conta1','ml_conta2','ml_conta3','loja_fisica','loja_online','shopee');
create type public.local_estoque as enum ('materia_prima','fisico','full','full_conta1','full_conta2','full_conta3');
create type public.status_ordem_compra as enum ('rascunho','recebida','cancelada');
create type public.status_ordem_producao as enum ('rascunho','em_producao','concluida','cancelada','estornada');
create type public.status_pedido as enum ('confirmado','cancelado');
create type public.tipo_movimento_estoque as enum ('entrada_manual','saida_manual','ajuste','transferencia','producao_consumo','producao_entrada','venda','devolucao','cancelamento_venda','compra','estorno_compra','consumo_proprio','estorno_op');
create type public.tipo_produto as enum ('materia_prima','produto_acabado');
create table public.clientes (id uuid default gen_random_uuid() not null, nome text not null, documento text, telefone text, email text, endereco text, created_at timestamp with time zone default now() not null, tipo_pessoa text, ie text, indicador_ie smallint default 9 not null, consumidor_final boolean default true not null, logradouro text, numero text, complemento text, bairro text, cep text, municipio text, codigo_municipio text, uf text, ativo boolean default true not null, updated_at timestamp with time zone default now() not null);
create table public.estoque_saldos (id uuid default gen_random_uuid() not null, produto_id uuid not null, local local_estoque not null, quantidade numeric(14,3) default 0 not null, quantidade_reservada numeric(14,3) default 0 not null, updated_at timestamp with time zone default now() not null);
create table public.ficha_tecnica_itens (id uuid default gen_random_uuid() not null, produto_acabado_id uuid not null, produto_materia_prima_id uuid not null, quantidade_necessaria numeric(14,6) not null, created_at timestamp with time zone default now() not null);
create table public.lancamentos_financeiros (id uuid default gen_random_uuid() not null, natureza text default 'receber'::text not null, origem text not null, canal text not null, categoria text default 'venda'::text not null, descricao text, pedido_id uuid, ml_order_id text, ml_payment_id text, data_competencia timestamp with time zone not null, data_liberacao timestamp with time zone, liberacao_editada boolean default false not null, status text not null, ml_payment_status text, ml_release_status text, parcelas integer, valor_bruto numeric(14,2) default 0 not null, tarifa numeric(14,2) default 0 not null, frete numeric(14,2) default 0 not null, taxas numeric(14,2) default 0 not null, outros_ajustes numeric(14,2) default 0 not null, valor_reembolsado numeric(14,2) default 0 not null, valor_liquido numeric(14,2) default 0 not null, imposto numeric(14,2), custo_manual numeric(14,2), observacao text, dados_ml jsonb, sincronizado_em timestamp with time zone, created_at timestamp with time zone default now() not null, updated_at timestamp with time zone default now() not null, parcela_num integer, parcela_total integer, recebido_em timestamp with time zone, forma_pagamento text);
create table public.ml_ads_metricas_diarias (id uuid default gen_random_uuid() not null, canal canal_venda not null, advertiser_id text not null, campaign_id text not null, campaign_name text, data date not null, impressoes numeric(14,0), cliques numeric(14,0), custo numeric(14,2), ctr numeric(8,4), acos numeric(8,4), roas numeric(8,4), vendas_diretas numeric(14,2), vendas_indiretas numeric(14,2), vendas_totais numeric(14,2), metrics_raw jsonb, created_at timestamp with time zone default now() not null, updated_at timestamp with time zone default now() not null);
create table public.ml_perguntas_abertas (id uuid default gen_random_uuid() not null, canal canal_venda not null, question_id bigint not null, item_id text not null, produto_id uuid, texto text, status text, comprador_id text, data_pergunta timestamp with time zone, created_at timestamp with time zone default now() not null, updated_at timestamp with time zone default now() not null);
create table public.ml_promocoes_ativas (id uuid default gen_random_uuid() not null, canal canal_venda not null, item_id text not null, produto_id uuid, promotion_id text, tipo text not null, nome text, status text not null, preco_promocional numeric, preco_original numeric, data_inicio timestamp with time zone, data_fim timestamp with time zone, created_at timestamp with time zone default now() not null, updated_at timestamp with time zone default now() not null);
create table public.movimentacoes_estoque (id uuid default gen_random_uuid() not null, produto_id uuid not null, local local_estoque not null, tipo_movimento tipo_movimento_estoque not null, quantidade numeric(14,3) not null, referencia_tipo text, referencia_id uuid, observacao text, created_at timestamp with time zone default now() not null, custo_unitario numeric(14,4), usuario_email text, data_referencia date);
create table public.ordem_compra_itens (id uuid default gen_random_uuid() not null, ordem_compra_id uuid not null, produto_id uuid not null, local_entrada local_estoque not null, unidade_compra text, quantidade_compra numeric(14,3) not null, fator_conversao numeric(14,6) default 1 not null, preco_unitario_compra numeric(14,4) not null, frete_rateado numeric(14,4), custo_unitario_final numeric(14,6), custo_anterior numeric(14,6), created_at timestamp with time zone default now() not null);
create table public.ordens_compra (id uuid default gen_random_uuid() not null, numero bigint generated always as identity, fornecedor text, data_compra date default ((now() AT TIME ZONE 'America/Sao_Paulo'::text))::date not null, numero_nf text, frete numeric(14,2) default 0 not null, outras_despesas numeric(14,2) default 0 not null, criterio_rateio text default 'valor'::text not null, forma_pagamento text, data_vencimento date, status status_ordem_compra default 'rascunho'::status_ordem_compra not null, observacao text, data_recebimento timestamp with time zone, created_at timestamp with time zone default now() not null, updated_at timestamp with time zone default now() not null);
create table public.ordens_producao (id uuid default gen_random_uuid() not null, produto_acabado_id uuid not null, quantidade_planejada numeric(14,3) not null, quantidade_produzida numeric(14,3) default 0, status status_ordem_producao default 'rascunho'::status_ordem_producao not null, custo_producao_total numeric(14,4), data_abertura timestamp with time zone default now() not null, data_conclusao timestamp with time zone, observacao text, created_at timestamp with time zone default now() not null, updated_at timestamp with time zone default now() not null, estornada_em timestamp with time zone, estornada_por uuid, estornada_por_email text, observacao_estorno text, custo_produto_antes numeric(14,6), custo_produto_depois numeric(14,6), saldo_produto_antes numeric(14,3), custo_alterado_pela_op boolean);
create table public.pedido_itens (id uuid default gen_random_uuid() not null, pedido_id uuid not null, produto_id uuid, quantidade numeric(14,3) not null, preco_unitario numeric(14,2) not null, subtotal numeric(14,2) not null, sku_ml_item text, ml_item_id text, estoque_baixado boolean default true not null, shopee_item_id text, shopee_model_id text);
create table public.pedidos_venda (id uuid default gen_random_uuid() not null, numero_pedido text, canal canal_venda not null, cliente_id uuid, cliente_nome_avulso text, local_baixa_estoque local_estoque default 'fisico'::local_estoque not null, data_pedido timestamp with time zone default now() not null, status status_pedido default 'confirmado'::status_pedido not null, valor_produtos numeric(14,2) default 0 not null, valor_frete numeric(14,2) default 0 not null, desconto numeric(14,2) default 0 not null, taxas_canal numeric(14,2) default 0 not null, valor_total numeric(14,2) default 0 not null, observacao text, created_at timestamp with time zone default now() not null, updated_at timestamp with time zone default now() not null, ml_order_id text, cliente_telefone text, metodo_frete text, valor_liquido numeric(14,2), liquido_tarifa_ml numeric(14,2), liquido_frete_vendedor numeric(14,2), liquido_taxas_mp numeric(14,2), liquido_status text, liquido_atualizado_em timestamp with time zone, cancelado_ml_em timestamp with time zone, cancelamento_estoque text, receber_sincronizado_em timestamp with time zone, condicao_pagamento text, forma_pagamento text, modalidade_envio text, shopee_order_sn text, shopee_status text);
create table public.produtos (id uuid default gen_random_uuid() not null, sku_interno text not null, nome text not null, descricao text, tipo tipo_produto not null, categoria text, ncm text, cest text, unidade_medida text not null, peso_kg numeric(14,5), custo_atual numeric(14,6) default 0, preco_venda numeric(14,2), estoque_minimo numeric(14,3) default 0, estoque_maximo numeric(14,3), ativo boolean default true not null, created_at timestamp with time zone default now() not null, updated_at timestamp with time zone default now() not null, sku_ml text, visivel_loja boolean default false not null, destaque boolean default false not null, promocao_preco numeric(14,2), promocao_inicio timestamp with time zone, promocao_fim timestamp with time zone, titulo_loja text, comprimento_cm numeric(10,2), largura_cm numeric(10,2), altura_cm numeric(10,2), skus_alternativos text[] default '{}'::text[] not null, csosn text, cfop_dentro_sp text, cfop_fora_sp text, origem smallint default 0 not null, ncm_validado boolean default false not null, ordem_vitrine integer);
alter table clientes add constraint clientes_pkey PRIMARY KEY (id);
alter table estoque_saldos add constraint estoque_saldos_pkey PRIMARY KEY (id);
alter table estoque_saldos add constraint estoque_saldos_produto_id_local_key UNIQUE (produto_id, local);
alter table ficha_tecnica_itens add constraint ficha_tecnica_itens_pkey PRIMARY KEY (id);
alter table lancamentos_financeiros add constraint lancamentos_financeiros_pkey PRIMARY KEY (id);
alter table ml_ads_metricas_diarias add constraint ml_ads_metricas_diarias_canal_campaign_id_data_key UNIQUE (canal, campaign_id, data);
alter table ml_ads_metricas_diarias add constraint ml_ads_metricas_diarias_pkey PRIMARY KEY (id);
alter table ml_perguntas_abertas add constraint ml_perguntas_abertas_canal_question_id_key UNIQUE (canal, question_id);
alter table ml_perguntas_abertas add constraint ml_perguntas_abertas_pkey PRIMARY KEY (id);
alter table movimentacoes_estoque add constraint movimentacoes_estoque_pkey PRIMARY KEY (id);
alter table ordem_compra_itens add constraint ordem_compra_itens_pkey PRIMARY KEY (id);
alter table ordens_compra add constraint ordens_compra_numero_key UNIQUE (numero);
alter table ordens_compra add constraint ordens_compra_pkey PRIMARY KEY (id);
alter table ordens_producao add constraint ordens_producao_pkey PRIMARY KEY (id);
alter table pedido_itens add constraint pedido_itens_pkey PRIMARY KEY (id);
alter table pedidos_venda add constraint pedidos_venda_ml_order_id_key UNIQUE (ml_order_id);
alter table pedidos_venda add constraint pedidos_venda_pkey PRIMARY KEY (id);
alter table produtos add constraint produtos_pkey PRIMARY KEY (id);
alter table produtos add constraint produtos_sku_interno_key UNIQUE (sku_interno);
alter table lancamentos_financeiros add constraint chk_lanc_custo CHECK (((custo_manual IS NULL) OR (custo_manual >= (0)::numeric)));
alter table lancamentos_financeiros add constraint chk_lanc_data CHECK (((data_liberacao IS NOT NULL) OR (status = ANY (ARRAY['aguardando'::text, 'estornado'::text]))));
alter table lancamentos_financeiros add constraint chk_lanc_ml CHECK (((origem <> 'ml'::text) OR ((ml_payment_id IS NOT NULL) AND (pedido_id IS NOT NULL))));
alter table lancamentos_financeiros add constraint chk_lanc_pedido CHECK (((origem <> 'pedido'::text) OR (pedido_id IS NOT NULL)));
alter table ordem_compra_itens add constraint chk_oc_local_entrada CHECK ((local_entrada = ANY (ARRAY['materia_prima'::local_estoque, 'fisico'::local_estoque])));
alter table ficha_tecnica_itens add constraint chk_produto_acabado_diferente CHECK ((produto_acabado_id <> produto_materia_prima_id));
alter table clientes add constraint clientes_cep_check CHECK (((cep IS NULL) OR (cep ~ '^\d{8}$'::text)));
alter table clientes add constraint clientes_codigo_municipio_check CHECK (((codigo_municipio IS NULL) OR (codigo_municipio ~ '^\d{7}$'::text)));
alter table clientes add constraint clientes_documento_formato CHECK (((documento IS NULL) OR (documento ~ '^(\d{11}|\d{14})$'::text)));
alter table clientes add constraint clientes_indicador_ie_check CHECK ((indicador_ie = ANY (ARRAY[1, 2, 9])));
alter table clientes add constraint clientes_tipo_pessoa_check CHECK ((tipo_pessoa = ANY (ARRAY['F'::text, 'J'::text])));
alter table clientes add constraint clientes_uf_check CHECK (((uf IS NULL) OR (uf ~ '^[A-Z]{2}$'::text)));
alter table lancamentos_financeiros add constraint lancamentos_financeiros_canal_check CHECK ((canal = ANY (ARRAY['ml_conta1'::text, 'ml_conta2'::text, 'ml_conta3'::text, 'shopee'::text, 'loja_fisica'::text, 'loja_online'::text, 'outros'::text])));
alter table lancamentos_financeiros add constraint lancamentos_financeiros_categoria_check CHECK ((categoria = ANY (ARRAY['venda'::text, 'aporte'::text, 'outros'::text])));
alter table lancamentos_financeiros add constraint lancamentos_financeiros_natureza_check CHECK ((natureza = ANY (ARRAY['receber'::text, 'pagar'::text])));
alter table lancamentos_financeiros add constraint lancamentos_financeiros_origem_check CHECK ((origem = ANY (ARRAY['ml'::text, 'shopee'::text, 'pedido'::text, 'manual'::text])));
alter table lancamentos_financeiros add constraint lancamentos_financeiros_status_check CHECK ((status = ANY (ARRAY['aguardando'::text, 'a_receber'::text, 'recebido'::text, 'estornado'::text])));
alter table ordem_compra_itens add constraint ordem_compra_itens_fator_conversao_check CHECK ((fator_conversao > (0)::numeric));
alter table ordem_compra_itens add constraint ordem_compra_itens_preco_unitario_compra_check CHECK ((preco_unitario_compra >= (0)::numeric));
alter table ordem_compra_itens add constraint ordem_compra_itens_quantidade_compra_check CHECK ((quantidade_compra > (0)::numeric));
alter table ordens_compra add constraint ordens_compra_criterio_rateio_check CHECK ((criterio_rateio = ANY (ARRAY['valor'::text, 'peso'::text])));
alter table ordens_compra add constraint ordens_compra_frete_check CHECK ((frete >= (0)::numeric));
alter table ordens_compra add constraint ordens_compra_outras_despesas_check CHECK ((outras_despesas >= (0)::numeric));
alter table pedidos_venda add constraint pedidos_venda_modalidade_envio_check CHECK (((modalidade_envio IS NULL) OR (modalidade_envio = ANY (ARRAY['full'::text, 'flex'::text, 'coleta'::text, 'agencia'::text, 'envio_proprio'::text, 'balcao'::text]))));
alter table produtos add constraint produtos_origem_check CHECK (((origem >= 0) AND (origem <= 8)));
alter table estoque_saldos add constraint estoque_saldos_produto_id_fkey FOREIGN KEY (produto_id) REFERENCES produtos(id);
alter table ficha_tecnica_itens add constraint ficha_tecnica_itens_produto_acabado_id_fkey FOREIGN KEY (produto_acabado_id) REFERENCES produtos(id);
alter table ficha_tecnica_itens add constraint ficha_tecnica_itens_produto_materia_prima_id_fkey FOREIGN KEY (produto_materia_prima_id) REFERENCES produtos(id);
alter table lancamentos_financeiros add constraint lancamentos_financeiros_pedido_id_fkey FOREIGN KEY (pedido_id) REFERENCES pedidos_venda(id) ON DELETE CASCADE;
alter table ml_perguntas_abertas add constraint ml_perguntas_abertas_produto_id_fkey FOREIGN KEY (produto_id) REFERENCES produtos(id) ON DELETE SET NULL;
alter table movimentacoes_estoque add constraint movimentacoes_estoque_produto_id_fkey FOREIGN KEY (produto_id) REFERENCES produtos(id);
alter table ordem_compra_itens add constraint ordem_compra_itens_ordem_compra_id_fkey FOREIGN KEY (ordem_compra_id) REFERENCES ordens_compra(id) ON DELETE CASCADE;
alter table ordem_compra_itens add constraint ordem_compra_itens_produto_id_fkey FOREIGN KEY (produto_id) REFERENCES produtos(id);
alter table ordens_producao add constraint ordens_producao_produto_acabado_id_fkey FOREIGN KEY (produto_acabado_id) REFERENCES produtos(id);
alter table pedido_itens add constraint pedido_itens_pedido_id_fkey FOREIGN KEY (pedido_id) REFERENCES pedidos_venda(id) ON DELETE CASCADE;
alter table pedido_itens add constraint pedido_itens_produto_id_fkey FOREIGN KEY (produto_id) REFERENCES produtos(id);
alter table pedidos_venda add constraint pedidos_venda_cliente_id_fkey FOREIGN KEY (cliente_id) REFERENCES clientes(id);
CREATE UNIQUE INDEX clientes_documento_unico ON public.clientes USING btree (documento) WHERE (documento IS NOT NULL);
CREATE INDEX idx_ads_metricas_canal_data ON public.ml_ads_metricas_diarias USING btree (canal, data);
CREATE INDEX idx_estoque_produto ON public.estoque_saldos USING btree (produto_id);
CREATE INDEX idx_ficha_tecnica_produto_acabado ON public.ficha_tecnica_itens USING btree (produto_acabado_id);
CREATE INDEX idx_lanc_competencia ON public.lancamentos_financeiros USING btree (natureza, data_competencia);
CREATE INDEX idx_lanc_liberacao ON public.lancamentos_financeiros USING btree (natureza, data_liberacao);
CREATE INDEX idx_lanc_pedido ON public.lancamentos_financeiros USING btree (pedido_id);
CREATE INDEX idx_lanc_status ON public.lancamentos_financeiros USING btree (status);
CREATE INDEX idx_lanc_vencidas ON public.lancamentos_financeiros USING btree (data_liberacao) WHERE ((origem = 'pedido'::text) AND (status = 'a_receber'::text));
CREATE INDEX idx_mov_consumo_proprio ON public.movimentacoes_estoque USING btree (created_at DESC) WHERE (tipo_movimento = 'consumo_proprio'::tipo_movimento_estoque);
CREATE INDEX idx_mov_referencia ON public.movimentacoes_estoque USING btree (referencia_id) WHERE (referencia_id IS NOT NULL);
CREATE INDEX idx_movimentacoes_produto ON public.movimentacoes_estoque USING btree (produto_id);
CREATE INDEX idx_oc_itens_ordem ON public.ordem_compra_itens USING btree (ordem_compra_id);
CREATE INDEX idx_oc_itens_produto ON public.ordem_compra_itens USING btree (produto_id);
CREATE INDEX idx_ordens_compra_data ON public.ordens_compra USING btree (data_compra);
CREATE INDEX idx_pedido_itens_pedido ON public.pedido_itens USING btree (pedido_id);
CREATE INDEX idx_pedido_itens_produto ON public.pedido_itens USING btree (produto_id);
CREATE INDEX idx_pedidos_canal ON public.pedidos_venda USING btree (canal);
CREATE INDEX idx_pedidos_data ON public.pedidos_venda USING btree (data_pedido);
CREATE INDEX idx_pedidos_ml_receber_sync ON public.pedidos_venda USING btree (receber_sincronizado_em) WHERE (ml_order_id IS NOT NULL);
CREATE INDEX idx_pedidos_ml_sem_liquido ON public.pedidos_venda USING btree (data_pedido) WHERE ((ml_order_id IS NOT NULL) AND (valor_liquido IS NULL));
CREATE INDEX idx_pedidos_status ON public.pedidos_venda USING btree (status);
CREATE INDEX idx_pedidos_venda_data_id ON public.pedidos_venda USING btree (data_pedido DESC, id DESC);
CREATE INDEX idx_pedidos_venda_modalidade ON public.pedidos_venda USING btree (modalidade_envio);
CREATE INDEX idx_perguntas_abertas_canal ON public.ml_perguntas_abertas USING btree (canal);
CREATE INDEX idx_perguntas_abertas_produto ON public.ml_perguntas_abertas USING btree (produto_id);
CREATE INDEX idx_produtos_sku_ml ON public.produtos USING btree (sku_ml);
CREATE INDEX idx_produtos_tipo ON public.produtos USING btree (tipo);
CREATE UNIQUE INDEX pedidos_venda_shopee_order_sn_key ON public.pedidos_venda USING btree (shopee_order_sn);
CREATE UNIQUE INDEX uq_lanc_ml_payment ON public.lancamentos_financeiros USING btree (ml_payment_id);
CREATE UNIQUE INDEX uq_lanc_pedido_parcela ON public.lancamentos_financeiros USING btree (pedido_id, parcela_num) WHERE (origem = 'pedido'::text);
CREATE UNIQUE INDEX uq_lanc_shopee_pedido ON public.lancamentos_financeiros USING btree (pedido_id) WHERE (origem = 'shopee'::text);
CREATE OR REPLACE FUNCTION public.calc_custo_medio(p_saldo_antes numeric, p_custo_antes numeric, p_qtd_entrada numeric, p_custo_entrada numeric)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select case
    when coalesce(p_saldo_antes, 0) <= 0 or coalesce(p_custo_antes, 0) <= 0
      then p_custo_entrada
    else (p_saldo_antes * p_custo_antes + p_qtd_entrada * p_custo_entrada)
         / nullif(p_saldo_antes + p_qtd_entrada, 0)
  end;
$function$
;
CREATE OR REPLACE FUNCTION public.cancelar_pedido_venda(p_pedido_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
declare
  item record;
  v_local local_estoque;
  v_status status_pedido;
begin
  select status, local_baixa_estoque into v_status, v_local from pedidos_venda where id = p_pedido_id;

  if v_status is null then
    raise exception 'Pedido não encontrado';
  end if;

  if v_status = 'cancelado' then
    raise exception 'Pedido já está cancelado';
  end if;

  for item in
    select produto_id, quantidade from pedido_itens
    where pedido_id = p_pedido_id and produto_id is not null and estoque_baixado
  loop
    insert into estoque_saldos (produto_id, local, quantidade)
    values (item.produto_id, v_local, item.quantidade)
    on conflict (produto_id, local) do update
      set quantidade = estoque_saldos.quantidade + item.quantidade, updated_at = now();

    insert into movimentacoes_estoque (produto_id, local, tipo_movimento, quantidade, referencia_tipo, referencia_id)
    values (item.produto_id, v_local, 'cancelamento_venda', item.quantidade, 'pedido_venda', p_pedido_id);
  end loop;

  update pedidos_venda set status = 'cancelado', updated_at = now() where id = p_pedido_id;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.clientes_normalizar()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  new.documento := nullif(regexp_replace(coalesce(new.documento, ''), '\D', '', 'g'), '');
  new.cep       := nullif(regexp_replace(coalesce(new.cep, ''), '\D', '', 'g'), '');
  new.codigo_municipio := nullif(regexp_replace(coalesce(new.codigo_municipio, ''), '\D', '', 'g'), '');
  new.uf        := nullif(upper(trim(coalesce(new.uf, ''))), '');
  new.ie        := nullif(upper(regexp_replace(coalesce(new.ie, ''), '[^0-9A-Za-z]', '', 'g')), '');
  new.nome      := trim(new.nome);
  if new.documento is not null then
    new.tipo_pessoa := case when length(new.documento) = 14 then 'J' else 'F' end;
  end if;
  new.updated_at := now();
  return new;
end $function$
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
;
CREATE OR REPLACE FUNCTION public.contas_receber_base(p_inicio date DEFAULT NULL::date, p_fim date DEFAULT NULL::date, p_canais text[] DEFAULT NULL::text[], p_status text[] DEFAULT NULL::text[], p_texto text DEFAULT NULL::text, p_campo_data text DEFAULT 'liberacao'::text, p_natureza text DEFAULT 'receber'::text, p_meses date[] DEFAULT NULL::date[])
 RETURNS TABLE(id uuid, natureza text, origem text, canal text, categoria text, descricao text, produtos text, cliente text, pedido_id uuid, ml_order_id text, data_competencia timestamp with time zone, data_liberacao timestamp with time zone, mes_liberacao date, status text, ml_release_status text, ml_payment_status text, liberacao_editada boolean, parcelas integer, valor_bruto numeric, tarifa numeric, frete numeric, taxas numeric, outros_ajustes numeric, valor_reembolsado numeric, valor_liquido numeric, imposto numeric, custo numeric, custo_status text, nomes_sem_custo text, lucro numeric, observacao text, vencido boolean, parcela_num integer, parcela_total integer, recebido_em timestamp with time zone, forma_pagamento text, condicao_pagamento text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with lf as materialized (
    select l.*,
           case
             -- Lote 4d: venda que o ML cancelou conta como estornada mesmo antes do
             -- Mercado Pago registrar o estorno do pagamento
             when l.origem = 'ml' and pvs.status = 'cancelado' then 'estornado'
             when l.origem = 'ml' or l.status in ('estornado', 'aguardando') then l.status
             -- Lote 7: parcela de pedido do PDV só vira "recebido" com a baixa (botão "Recebi")
             when l.origem = 'pedido' then l.status
             when l.data_liberacao <= now() then 'recebido'
             else 'a_receber'
           end as status_ef,
           -- Lote 7: parcela do PDV vencida e ainda não recebida
           (l.origem = 'pedido' and l.status = 'a_receber'
            and (l.data_liberacao at time zone 'America/Sao_Paulo')::date
                < (now() at time zone 'America/Sao_Paulo')::date) as vencido,
           (case when p_campo_data = 'venda' then l.data_competencia else l.data_liberacao end
              at time zone 'America/Sao_Paulo')::date as data_ref
    from lancamentos_financeiros l
    left join pedidos_venda pvs on pvs.id = l.pedido_id
    where l.natureza = coalesce(p_natureza, 'receber')
      and (p_canais is null or cardinality(p_canais) = 0 or l.canal = any(p_canais))
  ),
  f as materialized (
    select * from lf
    where (p_inicio is null or data_ref >= p_inicio)
      and (p_fim is null or data_ref <= p_fim)
      and (p_status is null or cardinality(p_status) = 0 or status_ef = any(p_status)
           or ('vencido' = any(p_status) and vencido))   -- Lote 7: filtro "vencidas"
      and (p_meses is null or cardinality(p_meses) = 0
           or date_trunc('month', data_ref)::date = any (select date_trunc('month', m)::date from unnest(p_meses) m))
  ),
  cu as materialized (select produto_id, custo_unitario from vw_custo_unitario),
  cp as materialized (
    select pi.pedido_id,
           sum(pi.quantidade * cu.custo_unitario) as custo,
           count(*) filter (where cu.custo_unitario is null) as itens_sem_custo,
           string_agg(coalesce(p.nome, pi.sku_ml_item, '?') ||
                      case when pi.quantidade <> 1 then ' ×' || rtrim(rtrim(pi.quantidade::text, '0'), '.') else '' end,
                      ', ' order by coalesce(p.nome, pi.sku_ml_item)) as produtos,
           string_agg(distinct coalesce(p.nome, 'SKU ' || pi.sku_ml_item, 'item sem produto'), ', ')
             filter (where cu.custo_unitario is null) as nomes_sem_custo,
           string_agg(coalesce(p.sku_interno, '') || ' ' || coalesce(pi.sku_ml_item, ''), ' ') as skus
    from pedido_itens pi
    left join produtos p on p.id = pi.produto_id
    left join cu on cu.produto_id = pi.produto_id
    where pi.pedido_id in (select f.pedido_id from f where f.pedido_id is not null)
    group by pi.pedido_id
  ),
  j as (
    select f.*,
           cp.custo as custo_pedido, cp.itens_sem_custo, cp.produtos, cp.nomes_sem_custo, cp.skus,
           pv.cliente_nome_avulso, pv.numero_pedido, pv.condicao_pagamento as condicao_pv,
           -- pedido com mais de 1 pagamento: custo dividido pelo bruto de cada pagamento
           f.valor_bruto / nullif(sum(case when f.status_ef <> 'estornado' then f.valor_bruto end)
                                  over (partition by f.pedido_id), 0) as fatia
    from f
    left join cp on cp.pedido_id = f.pedido_id
    left join pedidos_venda pv on pv.id = f.pedido_id
  ),
  c as (
    select j.*,
           case
             when j.status_ef = 'estornado' then 'estornado'
             when j.categoria <> 'venda' then 'nao_aplica'
             when j.origem = 'manual' then case when j.custo_manual is null then 'sem_custo' else 'ok' end
             when j.custo_pedido is null and j.itens_sem_custo is null then 'sem_custo'   -- pedido sem itens
             when j.itens_sem_custo > 0 then 'sem_custo'
             else 'ok'
           end as cst
    from j
  )
  select c.id, c.natureza, c.origem, c.canal, c.categoria,
         coalesce(nullif(c.descricao, ''), c.produtos) as descricao,
         c.produtos,
         c.cliente_nome_avulso as cliente,
         c.pedido_id, c.ml_order_id,
         c.data_competencia, c.data_liberacao,
         date_trunc('month', c.data_liberacao at time zone 'America/Sao_Paulo')::date as mes_liberacao,
         c.status_ef as status, c.ml_release_status, c.ml_payment_status, c.liberacao_editada, c.parcelas,
         c.valor_bruto, c.tarifa, c.frete, c.taxas, c.outros_ajustes,
         c.valor_reembolsado, c.valor_liquido, c.imposto,
         case c.cst
           when 'estornado' then 0
           when 'ok' then case when c.origem = 'manual' then c.custo_manual
                               else round(c.custo_pedido * coalesce(c.fatia, 1), 2) end
           else null
         end as custo,
         c.cst as custo_status,
         case when c.cst = 'sem_custo' then coalesce(c.nomes_sem_custo, 'sem custo informado') end as nomes_sem_custo,
         case c.cst
           when 'estornado' then 0
           when 'ok' then c.valor_liquido - case when c.origem = 'manual' then c.custo_manual
                                                 else round(c.custo_pedido * coalesce(c.fatia, 1), 2) end
           else null
         end as lucro,
         c.observacao,
         c.vencido, c.parcela_num, c.parcela_total, c.recebido_em,
         c.forma_pagamento, c.condicao_pv
  from c
  where p_texto is null or btrim(p_texto) = '' or
        concat_ws(' ', c.descricao, c.produtos, c.skus, c.cliente_nome_avulso, c.ml_order_id,
                  c.numero_pedido, c.observacao, c.canal) ilike
        '%' || replace(replace(replace(btrim(p_texto), '\', '\\'), '%', '\%'), '_', '\_') || '%'
$function$
;
CREATE OR REPLACE FUNCTION public.contas_receber_resumo(p_inicio date DEFAULT NULL::date, p_fim date DEFAULT NULL::date, p_canais text[] DEFAULT NULL::text[], p_status text[] DEFAULT NULL::text[], p_texto text DEFAULT NULL::text, p_campo_data text DEFAULT 'liberacao'::text, p_meses date[] DEFAULT NULL::date[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'qtd',              count(*),
    'a_receber',        coalesce(sum(valor_liquido) filter (where status = 'a_receber'), 0),
    'recebido',         coalesce(sum(valor_liquido) filter (where status = 'recebido'), 0),
    'aguardando',       coalesce(sum(valor_liquido) filter (where status = 'aguardando'), 0),
    'estornado_bruto',  coalesce(sum(valor_bruto) filter (where status = 'estornado'), 0),
    'qtd_estornado',    count(*) filter (where status = 'estornado'),
    'bruto',            coalesce(sum(valor_bruto) filter (where status <> 'estornado'), 0),
    'liquido',          coalesce(sum(valor_liquido) filter (where status <> 'estornado'), 0),
    'custo',            coalesce(sum(custo) filter (where custo_status = 'ok'), 0),
    'lucro',            coalesce(sum(lucro) filter (where custo_status = 'ok'), 0),
    'lucro_a_receber',  coalesce(sum(lucro) filter (where custo_status = 'ok' and status = 'a_receber'), 0),
    'qtd_sem_custo',    count(*) filter (where custo_status = 'sem_custo'),
    'liquido_sem_custo',coalesce(sum(valor_liquido) filter (where custo_status = 'sem_custo'), 0),
    'qtd_vencido',      count(*) filter (where vencido),
    'valor_vencido',    coalesce(sum(valor_liquido) filter (where vencido), 0)
  )
  from contas_receber_base(p_inicio, p_fim, p_canais, p_status, p_texto, p_campo_data, 'receber', p_meses)
$function$
;
CREATE OR REPLACE FUNCTION public.criar_pedido_venda(p_canal canal_venda, p_cliente_nome text, p_local_baixa_estoque local_estoque, p_data_pedido timestamp with time zone, p_valor_frete numeric, p_desconto numeric, p_taxas_canal numeric, p_observacao text, p_itens jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
declare
  v_pedido_id uuid;
  v_valor_produtos numeric := 0;
  v_valor_total numeric;
  item jsonb;
  v_produto_id uuid;
  v_quantidade numeric;
  v_preco numeric;
begin
  for item in select * from jsonb_array_elements(p_itens)
  loop
    v_valor_produtos := v_valor_produtos + ((item->>'quantidade')::numeric * (item->>'preco_unitario')::numeric);
  end loop;

  v_valor_total := v_valor_produtos + coalesce(p_valor_frete,0) - coalesce(p_desconto,0);

  insert into pedidos_venda
    (canal, cliente_nome_avulso, local_baixa_estoque, data_pedido, status,
     valor_produtos, valor_frete, desconto, taxas_canal, valor_total, observacao)
  values
    (p_canal, p_cliente_nome, p_local_baixa_estoque, coalesce(p_data_pedido, now()), 'confirmado',
     v_valor_produtos, coalesce(p_valor_frete,0), coalesce(p_desconto,0), coalesce(p_taxas_canal,0), v_valor_total, p_observacao)
  returning id into v_pedido_id;

  for item in select * from jsonb_array_elements(p_itens)
  loop
    v_produto_id := (item->>'produto_id')::uuid;
    v_quantidade := (item->>'quantidade')::numeric;
    v_preco := (item->>'preco_unitario')::numeric;

    insert into pedido_itens (pedido_id, produto_id, quantidade, preco_unitario, subtotal)
    values (v_pedido_id, v_produto_id, v_quantidade, v_preco, v_quantidade * v_preco);

    update estoque_saldos
      set quantidade = quantidade - v_quantidade, updated_at = now()
      where produto_id = v_produto_id and local = p_local_baixa_estoque;

    insert into movimentacoes_estoque (produto_id, local, tipo_movimento, quantidade, referencia_tipo, referencia_id)
    values (v_produto_id, p_local_baixa_estoque, 'venda', -v_quantidade, 'pedido_venda', v_pedido_id);
  end loop;

  return v_pedido_id;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.dashboard_gerencial(p_inicio date, p_fim date, p_serie_desde date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with par as (
    select (now() at time zone 'America/Sao_Paulo')::date as hoje,
           least(coalesce(p_serie_desde, p_inicio), p_inicio,
                 (now() at time zone 'America/Sao_Paulo')::date - 8) as desde
  ),
  cu as materialized (select produto_id, custo_unitario from vw_custo_unitario),
  pv as materialized (
    select v.id,
           v.canal::text as canal,
           v.valor_total,
           coalesce(nullif(v.modalidade_envio, ''), 'envio_proprio') as envio,
           (v.data_pedido at time zone 'America/Sao_Paulo')::date as dia,
           case
             when v.canal::text like 'ml\_%' then
               case when v.liquido_status in ('ok', 'reembolso_parcial', 'estornado') then coalesce(v.valor_liquido, 0) end
             when v.canal::text = 'shopee' then
               case when v.liquido_status in ('ok', 'reembolso_parcial', 'estornado') then coalesce(v.valor_liquido, 0) end
             else v.valor_total
           end as liq,
           case when v.canal::text like 'ml\_%' or v.canal::text = 'shopee' then coalesce(v.liquido_tarifa_ml, 0) else 0 end as tarifa,
           case when v.canal::text like 'ml\_%' or v.canal::text = 'shopee' then coalesce(v.liquido_frete_vendedor, 0) else 0 end as frete,
           case when v.canal::text like 'ml\_%' or v.canal::text = 'shopee' then coalesce(v.liquido_taxas_mp, 0) else 0 end as taxas
    from pedidos_venda v, par
    where v.status = 'confirmado'
      and v.data_pedido >= (par.desde::timestamp at time zone 'America/Sao_Paulo')
      and v.data_pedido <  ((p_fim + 1)::timestamp at time zone 'America/Sao_Paulo')
  ),
  ci as materialized (
    select pi.pedido_id,
           sum(pi.quantidade * cu.custo_unitario) as custo,
           count(*) filter (where cu.custo_unitario is null) as sem_custo,
           sum(pi.subtotal) as sub
    from pedido_itens pi
    join pv on pv.id = pi.pedido_id
    left join cu on cu.produto_id = pi.produto_id
    group by pi.pedido_id
  ),
  ped as materialized (
    select pv.*, ci.custo, ci.sub,
           (ci.pedido_id is not null and ci.sem_custo = 0) as tem_custo,
           (pv.liq is not null) as tem_liq
    from pv left join ci on ci.pedido_id = pv.id
  ),
  serie as (
    select dia, canal,
           sum(valor_total) as f,
           count(*) as p,
           coalesce(sum(valor_total) filter (where tem_liq), 0) as fl,
           coalesce(sum(liq) filter (where tem_liq), 0) as l,
           coalesce(sum(valor_total) filter (where tem_liq and tem_custo), 0) as fc,
           coalesce(sum(liq) filter (where tem_liq and tem_custo), 0) as lc,
           coalesce(sum(custo) filter (where tem_liq and tem_custo), 0) as cc,
           coalesce(sum(tarifa) filter (where tem_liq and tem_custo), 0) as tc,
           coalesce(sum(frete) filter (where tem_liq and tem_custo), 0) as frc,
           coalesce(sum(taxas) filter (where tem_liq and tem_custo), 0) as txc,
           count(*) filter (where not tem_custo) as nsc,
           coalesce(sum(valor_total) filter (where not tem_custo), 0) as fsc,
           count(*) filter (where not tem_liq) as nsl,
           coalesce(sum(valor_total) filter (where not tem_liq), 0) as fsl
    from ped
    group by dia, canal
  ),
  prod as (
    select coalesce(pr.nome, 'SKU ' || pi.sku_ml_item, 'Item sem produto') as nome,
           pr.sku_interno as sku,
           ped.canal,
           sum(pi.quantidade) as q,
           sum(pi.subtotal) as f,
           coalesce(sum(pi.subtotal) filter (where ped.tem_liq and ped.tem_custo), 0) as fm,
           coalesce(sum(ped.liq * pi.subtotal / nullif(ped.sub, 0)) filter (where ped.tem_liq and ped.tem_custo), 0) as lm,
           coalesce(sum(pi.quantidade * cu.custo_unitario) filter (where ped.tem_liq and ped.tem_custo), 0) as cm
    from pedido_itens pi
    join ped on ped.id = pi.pedido_id
    left join produtos pr on pr.id = pi.produto_id
    left join cu on cu.produto_id = pi.produto_id
    where ped.dia between p_inicio and p_fim
    group by 1, 2, 3
  ),
  envio as (
    select envio, canal, count(*) as p, sum(valor_total) as f
    from ped
    where dia between p_inicio and p_fim
    group by 1, 2
  ),
  -- ---------- estoque (posição de agora) ----------
  saldo as (
    select s.produto_id,
           sum(s.quantidade) as total,
           sum(s.quantidade) filter (where s.local::text <> 'materia_prima') as vendavel
    from estoque_saldos s
    group by s.produto_id
  ),
  est_local as (
    select s.local::text as local, sum(coalesce(s.quantidade, 0) * coalesce(p.custo_atual, 0)) as valor
    from estoque_saldos s join produtos p on p.id = s.produto_id
    group by 1
  ),
  abaixo as (
    select p.nome, p.sku_interno as sku, coalesce(sa.total, 0) as total, coalesce(p.estoque_minimo, 0) as minimo
    from produtos p left join saldo sa on sa.produto_id = p.id
    where p.ativo and coalesce(sa.total, 0) < coalesce(p.estoque_minimo, 0)
  ),
  v30 as (
    select pi.produto_id, sum(pi.quantidade) as q
    from pedido_itens pi
    join pedidos_venda v on v.id = pi.pedido_id, par
    where v.status = 'confirmado' and pi.produto_id is not null
      and v.data_pedido >= ((par.hoje - 30)::timestamp at time zone 'America/Sao_Paulo')
      and v.data_pedido <  (par.hoje::timestamp at time zone 'America/Sao_Paulo')
    group by pi.produto_id
  ),
  cobertura as (
    select p.nome, p.sku_interno as sku,
           greatest(coalesce(sa.vendavel, 0), 0) as saldo,
           round(v30.q / 30.0, 2) as vd,
           round(greatest(coalesce(sa.vendavel, 0), 0) / (v30.q / 30.0), 1) as dias
    from v30
    join produtos p on p.id = v30.produto_id
    left join saldo sa on sa.produto_id = p.id
    where p.ativo and p.tipo::text = 'produto_acabado' and v30.q > 0
    order by 5, 4 desc, 1
    limit 8
  ),
  -- ---------- contas a receber (mesma base da aba) ----------
  cr as materialized (
    select b.valor_liquido, b.status, b.vencido,
           (b.data_liberacao at time zone 'America/Sao_Paulo')::date as d
    from contas_receber_base(null, null, null, null, null, 'liberacao', 'receber', null) b
    where b.status = 'a_receber'
  ),
  cr_sem as (
    select least(greatest((cr.d - par.hoje) / 7, 0), 4) as k, sum(cr.valor_liquido) as v, count(*) as n
    from cr, par
    where not coalesce(cr.vencido, false)
    group by 1
  ),
  -- ---------- anúncios (Mercado Ads) ----------
  ads as (
    select a.canal::text as canal, sum(a.custo) as custo, sum(a.vendas_totais) as vendas,
           sum(a.cliques) as cliques, sum(a.impressoes) as impressoes
    from ml_ads_metricas_diarias a
    where a.data between p_inicio and p_fim
    group by 1
  )
  select jsonb_build_object(
    'hoje', (select hoje from par),
    'agora', to_char(now() at time zone 'America/Sao_Paulo', 'HH24:MI'),
    'inicio', p_inicio, 'fim', p_fim, 'serie_desde', (select desde from par),
    'primeiro_pedido', (select min((data_pedido at time zone 'America/Sao_Paulo')::date) from pedidos_venda where status = 'confirmado'),
    'serie', coalesce((select jsonb_agg(jsonb_build_object(
        'd', dia, 'c', canal, 'f', f, 'p', p, 'fl', fl, 'l', l, 'fc', fc, 'lc', lc, 'cc', cc,
        'tc', tc, 'frc', frc, 'txc', txc, 'nsc', nsc, 'fsc', fsc, 'nsl', nsl, 'fsl', fsl) order by dia, canal) from serie), '[]'::jsonb),
    'produtos', coalesce((select jsonb_agg(jsonb_build_object(
        'n', nome, 'sku', sku, 'c', canal, 'q', q, 'f', f, 'fm', fm, 'lm', lm, 'cm', cm)) from prod), '[]'::jsonb),
    'envio', coalesce((select jsonb_agg(jsonb_build_object('e', envio, 'c', canal, 'p', p, 'f', f)) from envio), '[]'::jsonb),
    'estoque', jsonb_build_object(
      'locais', coalesce((select jsonb_object_agg(local, valor) from est_local), '{}'::jsonb),
      'abaixo', coalesce((select jsonb_agg(jsonb_build_object('n', nome, 'sku', sku, 'total', total, 'minimo', minimo) order by nome) from abaixo), '[]'::jsonb),
      'cobertura', coalesce((select jsonb_agg(jsonb_build_object('n', nome, 'sku', sku, 'saldo', saldo, 'vd', vd, 'dias', dias) order by dias, vd desc, nome) from cobertura), '[]'::jsonb)
    ),
    'receber', jsonb_build_object(
      'a_receber', coalesce((select sum(valor_liquido) from cr), 0),
      'prox7', coalesce((select sum(cr.valor_liquido) from cr, par where not coalesce(cr.vencido, false) and cr.d <= par.hoje + 6), 0),
      'qtd_vencido', (select count(*) from cr where coalesce(vencido, false)),
      'valor_vencido', coalesce((select sum(valor_liquido) from cr where coalesce(vencido, false)), 0),
      'semanas', coalesce((select jsonb_agg(jsonb_build_object('k', k, 'v', v, 'n', n) order by k) from cr_sem), '[]'::jsonb)
    ),
    'ads', jsonb_build_object(
      'ate', (select max(data) from ml_ads_metricas_diarias),
      'contas', coalesce((select jsonb_agg(jsonb_build_object('c', canal, 'custo', custo, 'vendas', vendas, 'cliques', cliques, 'impressoes', impressoes) order by canal) from ads), '[]'::jsonb)
    ),
    'pend', jsonb_build_object(
      'perguntas', (select count(*) from ml_perguntas_abertas),
      'pergunta_mais_antiga', (select min(data_pergunta) from ml_perguntas_abertas),
      'promo_vencendo', (select count(*) from ml_promocoes_ativas where data_fim is not null and data_fim <= now() + interval '3 days'),
      'sem_custo', (select count(*) from produtos p join cu on cu.produto_id = p.id where p.ativo and p.tipo::text = 'produto_acabado' and cu.custo_unitario is null),
      'ops', (select count(*) from ordens_producao where status::text = 'em_producao'),
      'shopee_nf', (select count(*) from pedidos_venda where status = 'confirmado' and shopee_status = 'INVOICE_PENDING'),
      'itens_sem_produto', (select count(*) from pedido_itens pi join pedidos_venda v on v.id = pi.pedido_id where v.status = 'confirmado' and pi.produto_id is null),
      'ml_sem_liquido', (select count(*) from pedidos_venda v where v.status = 'confirmado' and v.canal::text like 'ml\_%'
                          and (v.liquido_status is null or v.liquido_status not in ('ok', 'reembolso_parcial', 'estornado')))
    )
  )
$function$
;
CREATE OR REPLACE FUNCTION public.encontrar_produto_por_sku(p_sku text, p_item_id text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_sku text := upper(btrim(coalesce(p_sku, '')));
  v_item text := upper(btrim(coalesce(p_item_id, '')));
  v_ids uuid[];
begin
  if v_sku <> '' then
    select array_agg(id) into v_ids from produtos where upper(btrim(sku_ml)) = v_sku;
    if array_length(v_ids, 1) = 1 then return v_ids[1]; elsif array_length(v_ids, 1) > 1 then return null; end if;

    select array_agg(id) into v_ids from produtos where upper(btrim(sku_interno)) = v_sku;
    if array_length(v_ids, 1) = 1 then return v_ids[1]; elsif array_length(v_ids, 1) > 1 then return null; end if;

    select array_agg(id) into v_ids from produtos
      where exists (select 1 from unnest(skus_alternativos) a where upper(btrim(a)) = v_sku);
    if array_length(v_ids, 1) = 1 then return v_ids[1]; elsif array_length(v_ids, 1) > 1 then return null; end if;
  end if;

  if v_item <> '' then
    select array_agg(distinct produto_id) into v_ids from produto_anuncios_ml where upper(btrim(item_id)) = v_item;
    if array_length(v_ids, 1) = 1 then return v_ids[1]; end if;
  end if;

  return null;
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
begin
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

  perform set_config('erp.oc_interno', '1', true);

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

    update ordem_compra_itens
      set frete_rateado = null, custo_unitario_final = null, custo_anterior = null
      where id = item.id;
  end loop;

  update ordens_compra
    set status = 'rascunho', data_recebimento = null
    where id = p_ordem_id;

  perform set_config('erp.oc_interno', '', true);
end;
$function$
;
CREATE OR REPLACE FUNCTION public.estornar_ordem_producao(p_ordem_id uuid, p_observacao text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$
;
CREATE OR REPLACE FUNCTION public.excluir_pedido_venda(p_pedido_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
declare
  item record;
  v_status status_pedido;
  v_local local_estoque;
begin
  select status, local_baixa_estoque into v_status, v_local from pedidos_venda where id = p_pedido_id;

  if v_status is null then
    raise exception 'Pedido não encontrado';
  end if;

  if v_status = 'confirmado' then
    for item in
      select produto_id, quantidade from pedido_itens
      where pedido_id = p_pedido_id and produto_id is not null and estoque_baixado
    loop
      insert into estoque_saldos (produto_id, local, quantidade)
      values (item.produto_id, v_local, item.quantidade)
      on conflict (produto_id, local) do update
        set quantidade = estoque_saldos.quantidade + item.quantidade, updated_at = now();

      insert into movimentacoes_estoque (produto_id, local, tipo_movimento, quantidade, referencia_tipo, referencia_id)
      values (item.produto_id, v_local, 'cancelamento_venda', item.quantidade, 'pedido_venda_excluido', p_pedido_id);
    end loop;
  end if;

  delete from pedidos_venda where id = p_pedido_id;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.excluir_produto(p_produto_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
declare
  v_usado_como_ingrediente_em text;
begin
  if exists (select 1 from ordem_compra_itens where produto_id = p_produto_id) then
    raise exception 'Este produto está em ordens de compra registradas. Remova-o dessas ordens primeiro (aba Compras).';
  end if;

  if exists (select 1 from pedido_itens where produto_id = p_produto_id) then
    raise exception 'Este produto está em pedidos de venda registrados. Exclua esses pedidos primeiro (aba Vendas).';
  end if;

  if exists (select 1 from ordens_producao where produto_acabado_id = p_produto_id) then
    raise exception 'Este produto está em ordens de produção registradas. Exclua essas ordens primeiro (aba Produção).';
  end if;

  select string_agg(distinct p.nome, ', ')
    into v_usado_como_ingrediente_em
    from ficha_tecnica_itens fti
    join produtos p on p.id = fti.produto_acabado_id
    where fti.produto_materia_prima_id = p_produto_id;

  if v_usado_como_ingrediente_em is not null then
    raise exception 'Este produto é usado como componente na ficha técnica de: %. Remova essa relação primeiro (aba Ficha Técnica).', v_usado_como_ingrediente_em;
  end if;

  delete from movimentacoes_estoque where produto_id = p_produto_id;
  delete from estoque_saldos where produto_id = p_produto_id;
  delete from ficha_tecnica_itens where produto_acabado_id = p_produto_id;
  delete from produtos where id = p_produto_id;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.ficha_bloquear_ciclo()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  if exists (
    with recursive abaixo as (
      select new.produto_materia_prima_id as comp, 1 as n
      union all
      select f.produto_materia_prima_id, a.n + 1
      from abaixo a join ficha_tecnica_itens f on f.produto_acabado_id = a.comp
      where a.n < 20)
    select 1 from abaixo where comp = new.produto_acabado_id) then
    raise exception 'Não dá: esse componente já usa (direta ou indiretamente) o produto que está sendo feito — a ficha ficaria em ciclo.';
  end if;
  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.oc_proteger_cabecalho()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  if coalesce(current_setting('erp.oc_interno', true), '') = '1' then
    if tg_op = 'UPDATE' then new.updated_at := now(); end if;
    return coalesce(new, old);
  end if;

  if tg_op = 'DELETE' then
    if old.status = 'recebida' then
      raise exception 'OC #% já foi recebida e não pode ser excluída. Estorne primeiro.', old.numero;
    end if;
    return old;
  end if;

  -- UPDATE
  if new.status = 'recebida' and old.status <> 'recebida' then
    raise exception 'Para receber a OC use o botão "Receber" (ele dá entrada no estoque e atualiza o custo).';
  end if;

  if old.status = 'recebida' then
    if new.status <> old.status
       or new.frete <> old.frete
       or new.outras_despesas <> old.outras_despesas
       or new.criterio_rateio <> old.criterio_rateio
       or new.data_compra <> old.data_compra then
      raise exception 'OC #% já foi recebida: frete, despesas, rateio, data e status só mudam estornando. Fornecedor, NF, pagamento e observação podem ser editados.', old.numero;
    end if;
  end if;

  new.updated_at := now();
  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.oc_proteger_itens()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
declare
  v_status status_ordem_compra;
  v_numero bigint;
begin
  if coalesce(current_setting('erp.oc_interno', true), '') = '1' then
    return coalesce(new, old);
  end if;

  select status, numero into v_status, v_numero
    from ordens_compra where id = coalesce(new.ordem_compra_id, old.ordem_compra_id);

  -- se a OC inteira está sendo apagada, os itens vão junto (cascata)
  if v_status is null then return coalesce(new, old); end if;

  if v_status <> 'rascunho' then
    raise exception 'A OC #% está "%": itens só podem ser alterados em rascunho.', v_numero, v_status;
  end if;
  return coalesce(new, old);
end;
$function$
;
CREATE OR REPLACE FUNCTION public.ordens_producao_proteger()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  if tg_op = 'DELETE' then
    if old.status in ('concluida', 'estornada') then
      raise exception 'Esta OP está "%" e não pode ser excluída: ela já mexeu no estoque. Use "Estornar" — o histórico fica guardado.', old.status;
    end if;
    return old;
  end if;

  if new.status is distinct from old.status then
    if new.status = 'estornada' and coalesce(current_setting('erp.op_estorno', true), '') <> '1' then
      raise exception 'Para estornar uma OP use o botão "Estornar" (ele devolve o estoque).';
    end if;
    if old.status in ('concluida', 'estornada')
       and not (old.status = 'concluida' and new.status = 'estornada') then
      raise exception 'O status de uma OP "%" não pode ser alterado manualmente.', old.status;
    end if;
  end if;
  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.pedido_tem_nf_autorizada(p_pedido_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from notas_fiscais n
     where n.pedido_id = p_pedido_id and n.status = 'autorizada'
       and (n.origem = 'ml' or n.ambiente = (select ambiente from fiscal_config where id = 1)))
$function$
;
CREATE OR REPLACE FUNCTION public.preencher_modalidade_envio()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  if new.modalidade_envio is null then
    new.modalidade_envio := case
      when new.local_baixa_estoque::text like 'full%' then 'full'
      when new.canal = 'loja_fisica' then 'balcao'
      else 'envio_proprio'
    end;
  end if;
  return new;
end $function$
;
CREATE OR REPLACE FUNCTION public.previa_estorno_ordem_producao(p_ordem_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$
;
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
begin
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
      where id = item.produto_id;
  end loop;

  update ordens_compra
    set status = 'recebida', data_recebimento = now()
    where id = p_ordem_id;

  perform set_config('erp.oc_interno', '', true);
end;
$function$
;
CREATE OR REPLACE FUNCTION public.registrar_consumo_proprio(p_produto_id uuid, p_quantidade numeric, p_data date DEFAULT NULL::date, p_observacao text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_tipo   text;
  v_nome   text;
  v_local  local_estoque;
  v_custo  numeric;
  v_saldo  numeric;
  v_id     uuid;
begin
  if p_quantidade is null or p_quantidade <= 0 then
    raise exception 'Informe uma quantidade maior que zero.';
  end if;
  select tipo::text, nome into v_tipo, v_nome from produtos where id = p_produto_id;
  if v_tipo is null then raise exception 'Produto não encontrado.'; end if;

  v_local := case when v_tipo = 'materia_prima' then 'materia_prima'::local_estoque else 'fisico'::local_estoque end;
  select custo_unitario into v_custo from vw_custo_unitario where produto_id = p_produto_id;

  insert into estoque_saldos (produto_id, local, quantidade)
  values (p_produto_id, v_local, -p_quantidade)
  on conflict (produto_id, local) do update
    set quantidade = estoque_saldos.quantidade - p_quantidade, updated_at = now()
  returning quantidade into v_saldo;

  insert into movimentacoes_estoque
    (produto_id, local, tipo_movimento, quantidade, referencia_tipo, observacao,
     custo_unitario, usuario_email, data_referencia)
  values
    (p_produto_id, v_local, 'consumo_proprio', -p_quantidade, 'consumo_proprio', nullif(btrim(p_observacao), ''),
     v_custo, auth.jwt() ->> 'email',
     coalesce(p_data, (now() at time zone 'America/Sao_Paulo')::date))
  returning id into v_id;

  return jsonb_build_object('id', v_id, 'produto', v_nome, 'local', v_local, 'saldo', v_saldo);
end;
$function$
;
CREATE OR REPLACE FUNCTION public.revincular_itens_sem_produto()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_vinculados int;
  v_restantes int;
begin
  with achados as (
    select pi.id, encontrar_produto_por_sku(pi.sku_ml_item, pi.ml_item_id) as produto_id
    from pedido_itens pi
    where pi.produto_id is null
  )
  update pedido_itens pi
     set produto_id = a.produto_id
    from achados a
   where pi.id = a.id and a.produto_id is not null;
  get diagnostics v_vinculados = row_count;

  select count(*) into v_restantes from pedido_itens where produto_id is null;

  return jsonb_build_object('vinculados', v_vinculados, 'ainda_sem_produto', v_restantes);
end;
$function$
;
CREATE OR REPLACE FUNCTION public.rotulo_local_estoque(p_local local_estoque)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  select case p_local::text
    when 'fisico'        then 'Físico'
    when 'materia_prima' then 'Matéria-prima'
    when 'full_conta1'   then 'ML Full - E-Factory'
    when 'full_conta2'   then 'ML Full - JG'
    when 'full_conta3'   then 'ML Full - Gustavo Baruffi'
    when 'full'          then 'Full (genérico)'
    else p_local::text end;
$function$
;
CREATE OR REPLACE FUNCTION public.sync_lancamento_pedido()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_recebido numeric; v_alvo numeric; v_abertas numeric; v_n int; v_i int; v_acum numeric; v_val numeric; v_tax numeric;
  r record;
begin
  if new.ml_order_id is not null then
    return new;                      -- venda do ML: quem cuida é a Edge Function
  end if;

  if tg_op = 'INSERT' then
    -- padrão: à vista, 1 parcela já recebida (a venda com condição é refeita
    -- logo em seguida por criar_pedido_venda_parcelado, na mesma transação)
    insert into lancamentos_financeiros
      (origem, canal, categoria, pedido_id, data_competencia, data_liberacao, status, recebido_em,
       parcela_num, parcela_total, valor_bruto, taxas, valor_liquido, forma_pagamento, sincronizado_em)
    values
      ('pedido', new.canal::text, 'venda', new.id, new.data_pedido, new.data_pedido,
       case when new.status = 'cancelado' then 'estornado' else 'recebido' end,
       case when new.status = 'cancelado' then null else new.data_pedido end,
       1, 1, new.valor_total, new.taxas_canal, new.valor_total - coalesce(new.taxas_canal, 0),
       new.forma_pagamento, now())
    on conflict do nothing;
    return new;
  end if;

  -- canal / data da venda
  if new.canal is distinct from old.canal or new.data_pedido is distinct from old.data_pedido then
    update lancamentos_financeiros
       set canal = new.canal::text, data_competencia = new.data_pedido, updated_at = now()
     where pedido_id = new.id and origem = 'pedido';
    -- à vista de 1 parcela (data não ajustada à mão) acompanha a data da venda
    update lancamentos_financeiros
       set data_liberacao = new.data_pedido,
           recebido_em = case when recebido_em is not null then new.data_pedido end
     where pedido_id = new.id and origem = 'pedido' and parcela_total = 1
       and not liberacao_editada and data_liberacao = old.data_pedido;
  end if;

  -- valor / taxas
  if new.valor_total is distinct from old.valor_total or new.taxas_canal is distinct from old.taxas_canal then
    select count(*) into v_n from lancamentos_financeiros where pedido_id = new.id and origem = 'pedido';
    if v_n = 1 then
      -- 1 parcela só: acompanha o valor do pedido (como antes do Lote 7)
      update lancamentos_financeiros
         set valor_bruto = new.valor_total, taxas = new.taxas_canal,
             valor_liquido = new.valor_total - coalesce(new.taxas_canal, 0), updated_at = now()
       where pedido_id = new.id and origem = 'pedido';
    else
      -- várias parcelas: recebidas ficam como estão; abertas dividem o que falta
      select coalesce(sum(valor_bruto), 0) into v_recebido from lancamentos_financeiros
       where pedido_id = new.id and origem = 'pedido' and status = 'recebido';
      select coalesce(sum(valor_bruto), 0), count(*) into v_abertas, v_n from lancamentos_financeiros
       where pedido_id = new.id and origem = 'pedido' and status = 'a_receber';
      v_alvo := new.valor_total - v_recebido;
      if v_n > 0 and v_alvo > 0 then
        v_i := 0; v_acum := 0;
        for r in select id, valor_bruto from lancamentos_financeiros
                  where pedido_id = new.id and origem = 'pedido' and status = 'a_receber' order by parcela_num loop
          v_i := v_i + 1;
          v_val := case when v_i = v_n then v_alvo - v_acum
                        when v_abertas > 0 then round(v_alvo * r.valor_bruto / v_abertas, 2)
                        else round(v_alvo / v_n, 2) end;
          v_acum := v_acum + v_val;
          v_tax := case when new.valor_total > 0 then round(coalesce(new.taxas_canal, 0) * v_val / new.valor_total, 2) else 0 end;
          update lancamentos_financeiros set valor_bruto = v_val, taxas = v_tax, valor_liquido = v_val - v_tax, updated_at = now()
           where id = r.id;
        end loop;
      else
        update lancamentos_financeiros
           set observacao = concat_ws(' | ', nullif(observacao, ''),
                 '⚠ Valor do pedido mudou para R$ ' || new.valor_total || ' e não há parcela em aberto pra ajustar — conferir')
         where pedido_id = new.id and origem = 'pedido'
           and parcela_num = (select max(parcela_num) from lancamentos_financeiros where pedido_id = new.id and origem = 'pedido');
      end if;
    end if;
  end if;

  -- cancelamento / reativação
  if new.status = 'cancelado' and old.status is distinct from 'cancelado' then
    update lancamentos_financeiros set status = 'estornado', updated_at = now()
     where pedido_id = new.id and origem = 'pedido' and recebido_em is null and status <> 'estornado';
    update lancamentos_financeiros
       set observacao = concat_ws(' | ', nullif(observacao, ''), '⚠ Pedido cancelado — esta parcela já tinha sido recebida: verificar devolução'),
           updated_at = now()
     where pedido_id = new.id and origem = 'pedido' and recebido_em is not null;
  elsif new.status = 'confirmado' and old.status = 'cancelado' then
    update lancamentos_financeiros
       set status = case when recebido_em is not null then 'recebido' else 'a_receber' end, updated_at = now()
     where pedido_id = new.id and origem = 'pedido' and status = 'estornado';
  end if;
  return new;
end;
$function$
;
create view public.vw_custo_ficha with (security_invoker=true) as  WITH RECURSIVE explosao AS (
         SELECT f.produto_acabado_id AS raiz,
            f.produto_materia_prima_id AS componente,
            (f.quantidade_necessaria)::numeric AS qtd,
            1 AS nivel
           FROM ficha_tecnica_itens f
        UNION ALL
         SELECT e.raiz,
            f.produto_materia_prima_id,
            (e.qtd * f.quantidade_necessaria),
            (e.nivel + 1)
           FROM (explosao e
             JOIN ficha_tecnica_itens f ON ((f.produto_acabado_id = e.componente)))
          WHERE (e.nivel < 10)
        ), folhas AS (
         SELECT e.raiz,
            e.componente,
            e.qtd,
            e.nivel
           FROM explosao e
          WHERE (NOT (EXISTS ( SELECT 1
                   FROM ficha_tecnica_itens f
                  WHERE (f.produto_acabado_id = e.componente))))
        )
 SELECT fo.raiz AS produto_id,
    sum((fo.qtd * COALESCE(p.custo_atual, (0)::numeric))) AS custo_ficha,
    count(*) FILTER (WHERE (COALESCE(p.custo_atual, (0)::numeric) <= (0)::numeric)) AS componentes_sem_custo,
    string_agg(DISTINCT p.nome, ', '::text) FILTER (WHERE (COALESCE(p.custo_atual, (0)::numeric) <= (0)::numeric)) AS nomes_sem_custo
   FROM (folhas fo
     JOIN produtos p ON ((p.id = fo.componente)))
  GROUP BY fo.raiz;
create view public.vw_custo_unitario with (security_invoker=true) as  SELECT p.id AS produto_id,
        CASE
            WHEN (f.produto_id IS NOT NULL) THEN
            CASE
                WHEN ((COALESCE(f.componentes_sem_custo, (0)::bigint) > 0) OR (COALESCE(f.custo_ficha, (0)::numeric) <= (0)::numeric)) THEN NULL::numeric
                ELSE f.custo_ficha
            END
            WHEN (COALESCE(p.custo_atual, (0)::numeric) > (0)::numeric) THEN p.custo_atual
            ELSE NULL::numeric
        END AS custo_unitario,
        CASE
            WHEN (f.produto_id IS NOT NULL) THEN
            CASE
                WHEN ((COALESCE(f.componentes_sem_custo, (0)::bigint) > 0) OR (COALESCE(f.custo_ficha, (0)::numeric) <= (0)::numeric)) THEN 'ficha_incompleta'::text
                ELSE 'ficha'::text
            END
            WHEN (COALESCE(p.custo_atual, (0)::numeric) > (0)::numeric) THEN 'cadastro'::text
            ELSE 'sem_custo'::text
        END AS fonte_custo
   FROM (produtos p
     LEFT JOIN vw_custo_ficha f ON ((f.produto_id = p.id)));
create view public.vw_oc_itens with (security_invoker=true) as  WITH base AS (
         SELECT i.id,
            i.ordem_compra_id,
            i.produto_id,
            i.local_entrada,
            i.unidade_compra,
            i.quantidade_compra,
            i.fator_conversao,
            i.preco_unitario_compra,
            i.created_at,
            i.frete_rateado AS frete_salvo,
            i.custo_unitario_final AS custo_salvo,
            i.custo_anterior,
            oc.status,
            oc.numero,
            oc.data_compra,
            (oc.frete + oc.outras_despesas) AS despesas_oc,
            oc.criterio_rateio,
            p.nome AS produto_nome,
            p.sku_interno,
            p.tipo AS produto_tipo,
            p.unidade_medida,
            p.peso_kg,
            (i.quantidade_compra * i.fator_conversao) AS quantidade_estoque,
            (i.quantidade_compra * i.preco_unitario_compra) AS subtotal,
                CASE
                    WHEN (oc.criterio_rateio = 'peso'::text) THEN ((i.quantidade_compra * i.fator_conversao) * COALESCE(p.peso_kg, (0)::numeric))
                    ELSE (i.quantidade_compra * i.preco_unitario_compra)
                END AS base_rateio
           FROM ((ordem_compra_itens i
             JOIN ordens_compra oc ON ((oc.id = i.ordem_compra_id)))
             JOIN produtos p ON ((p.id = i.produto_id)))
        ), com_total AS (
         SELECT b.id,
            b.ordem_compra_id,
            b.produto_id,
            b.local_entrada,
            b.unidade_compra,
            b.quantidade_compra,
            b.fator_conversao,
            b.preco_unitario_compra,
            b.created_at,
            b.frete_salvo,
            b.custo_salvo,
            b.custo_anterior,
            b.status,
            b.numero,
            b.data_compra,
            b.despesas_oc,
            b.criterio_rateio,
            b.produto_nome,
            b.sku_interno,
            b.produto_tipo,
            b.unidade_medida,
            b.peso_kg,
            b.quantidade_estoque,
            b.subtotal,
            b.base_rateio,
            sum(b.base_rateio) OVER (PARTITION BY b.ordem_compra_id) AS base_total
           FROM base b
        ), calc AS (
         SELECT t.id,
            t.ordem_compra_id,
            t.produto_id,
            t.local_entrada,
            t.unidade_compra,
            t.quantidade_compra,
            t.fator_conversao,
            t.preco_unitario_compra,
            t.created_at,
            t.frete_salvo,
            t.custo_salvo,
            t.custo_anterior,
            t.status,
            t.numero,
            t.data_compra,
            t.despesas_oc,
            t.criterio_rateio,
            t.produto_nome,
            t.sku_interno,
            t.produto_tipo,
            t.unidade_medida,
            t.peso_kg,
            t.quantidade_estoque,
            t.subtotal,
            t.base_rateio,
            t.base_total,
                CASE
                    WHEN (t.status = 'recebida'::status_ordem_compra) THEN t.frete_salvo
                    WHEN (t.despesas_oc = (0)::numeric) THEN (0)::numeric
                    WHEN (t.base_total > (0)::numeric) THEN ((t.despesas_oc * t.base_rateio) / t.base_total)
                    ELSE NULL::numeric
                END AS frete_rateado
           FROM com_total t
        )
 SELECT c.id,
    c.ordem_compra_id,
    c.numero,
    c.status,
    c.data_compra,
    c.produto_id,
    c.produto_nome,
    c.sku_interno,
    c.produto_tipo,
    c.unidade_medida,
    c.peso_kg,
    c.local_entrada,
    c.unidade_compra,
    c.quantidade_compra,
    c.fator_conversao,
    c.quantidade_estoque,
    c.preco_unitario_compra,
    c.subtotal,
    c.criterio_rateio,
    c.base_rateio,
    c.base_total,
    c.frete_rateado,
    (c.subtotal + COALESCE(c.frete_rateado, (0)::numeric)) AS custo_total_item,
        CASE
            WHEN (c.status = 'recebida'::status_ordem_compra) THEN c.custo_salvo
            ELSE ((c.subtotal + COALESCE(c.frete_rateado, (0)::numeric)) / c.quantidade_estoque)
        END AS custo_unitario_final,
    c.custo_anterior,
    ant.custo_unitario_final AS custo_compra_anterior,
    c.created_at
   FROM (calc c
     LEFT JOIN LATERAL ( SELECT i2.custo_unitario_final
           FROM (ordem_compra_itens i2
             JOIN ordens_compra oc2 ON ((oc2.id = i2.ordem_compra_id)))
          WHERE ((i2.produto_id = c.produto_id) AND (oc2.status = 'recebida'::status_ordem_compra) AND (oc2.id <> c.ordem_compra_id) AND (ROW(oc2.data_compra, oc2.numero) < ROW(c.data_compra, c.numero)))
          ORDER BY oc2.data_compra DESC, oc2.numero DESC, i2.created_at DESC
         LIMIT 1) ant ON (true));
create view public.vw_ordens_compra_resumo with (security_invoker=true) as  SELECT oc.id,
    oc.numero,
    oc.fornecedor,
    oc.data_compra,
    oc.numero_nf,
    oc.status,
    oc.frete,
    oc.outras_despesas,
    oc.criterio_rateio,
    oc.forma_pagamento,
    oc.data_vencimento,
    oc.observacao,
    oc.data_recebimento,
    oc.created_at,
    COALESCE(t.qtd_itens, (0)::bigint) AS qtd_itens,
    COALESCE(t.total_produtos, (0)::numeric) AS total_produtos,
    (oc.frete + oc.outras_despesas) AS total_despesas,
    ((COALESCE(t.total_produtos, (0)::numeric) + oc.frete) + oc.outras_despesas) AS total_geral,
    t.produtos_resumo
   FROM (ordens_compra oc
     LEFT JOIN LATERAL ( SELECT count(*) AS qtd_itens,
            sum((i.quantidade_compra * i.preco_unitario_compra)) AS total_produtos,
            string_agg(p.nome, ', '::text ORDER BY i.created_at) AS produtos_resumo
           FROM (ordem_compra_itens i
             JOIN produtos p ON ((p.id = i.produto_id)))
          WHERE (i.ordem_compra_id = oc.id)) t ON (true));
CREATE TRIGGER trg_clientes_normalizar BEFORE INSERT OR UPDATE ON public.clientes FOR EACH ROW EXECUTE FUNCTION clientes_normalizar();
CREATE TRIGGER trg_ficha_bloquear_ciclo BEFORE INSERT OR UPDATE OF produto_acabado_id, produto_materia_prima_id ON public.ficha_tecnica_itens FOR EACH ROW EXECUTE FUNCTION ficha_bloquear_ciclo();
CREATE TRIGGER trg_lancamento_pedido AFTER INSERT OR UPDATE OF status, valor_total, taxas_canal, data_pedido, canal ON public.pedidos_venda FOR EACH ROW WHEN ((new.shopee_order_sn IS NULL)) EXECUTE FUNCTION sync_lancamento_pedido();
CREATE TRIGGER trg_oc_proteger_cabecalho BEFORE DELETE OR UPDATE ON public.ordens_compra FOR EACH ROW EXECUTE FUNCTION oc_proteger_cabecalho();
CREATE TRIGGER trg_oc_proteger_itens BEFORE INSERT OR DELETE OR UPDATE ON public.ordem_compra_itens FOR EACH ROW EXECUTE FUNCTION oc_proteger_itens();
CREATE TRIGGER trg_ordens_producao_proteger BEFORE DELETE OR UPDATE ON public.ordens_producao FOR EACH ROW EXECUTE FUNCTION ordens_producao_proteger();
CREATE TRIGGER trg_preencher_modalidade_envio BEFORE INSERT ON public.pedidos_venda FOR EACH ROW EXECUTE FUNCTION preencher_modalidade_envio();
alter table public.clientes enable row level security;
alter table public.estoque_saldos enable row level security;
alter table public.ficha_tecnica_itens enable row level security;
alter table public.lancamentos_financeiros enable row level security;
alter table public.ml_ads_metricas_diarias enable row level security;
alter table public.ml_perguntas_abertas enable row level security;
alter table public.movimentacoes_estoque enable row level security;
alter table public.ordem_compra_itens enable row level security;
alter table public.ordens_compra enable row level security;
alter table public.ordens_producao enable row level security;
alter table public.pedido_itens enable row level security;
alter table public.pedidos_venda enable row level security;
alter table public.produtos enable row level security;
create policy acesso_clientes on public.clientes as PERMISSIVE for ALL to authenticated using (true) with check (true);
create policy acesso_estoque on public.estoque_saldos as PERMISSIVE for ALL to authenticated using (true) with check (true);
create policy acesso_ficha_tecnica on public.ficha_tecnica_itens as PERMISSIVE for ALL to authenticated using (true) with check (true);
create policy acesso_ml_ads_metricas_diarias on public.ml_ads_metricas_diarias as PERMISSIVE for ALL to authenticated using (true) with check (true);
create policy acesso_ml_perguntas_abertas on public.ml_perguntas_abertas as PERMISSIVE for ALL to authenticated using (true) with check (true);
create policy acesso_movimentacoes on public.movimentacoes_estoque as PERMISSIVE for ALL to authenticated using (true) with check (true);
create policy acesso_ordens_producao on public.ordens_producao as PERMISSIVE for ALL to authenticated using (true) with check (true);
create policy acesso_pedido_itens on public.pedido_itens as PERMISSIVE for ALL to authenticated using (true) with check (true);
create policy acesso_pedidos_venda on public.pedidos_venda as PERMISSIVE for ALL to authenticated using (true) with check (true);
create policy acesso_produtos on public.produtos as PERMISSIVE for ALL to authenticated using (true) with check (true);
create policy authenticated_all_ordem_compra_itens on public.ordem_compra_itens as PERMISSIVE for ALL to authenticated using (true) with check (true);
create policy authenticated_all_ordens_compra on public.ordens_compra as PERMISSIVE for ALL to authenticated using (true) with check (true);
create policy lanc_delete on public.lancamentos_financeiros as PERMISSIVE for DELETE to authenticated using ((origem = 'manual'::text)) ;
create policy lanc_insert on public.lancamentos_financeiros as PERMISSIVE for INSERT to authenticated  with check ((origem = 'manual'::text));
create policy lanc_select on public.lancamentos_financeiros as PERMISSIVE for SELECT to authenticated using (true) ;
create policy lanc_update on public.lancamentos_financeiros as PERMISSIVE for UPDATE to authenticated using ((origem = ANY (ARRAY['manual'::text, 'pedido'::text]))) with check ((origem = ANY (ARRAY['manual'::text, 'pedido'::text])));
grant INSERT on public.clientes to authenticated; grant SELECT on public.clientes to authenticated; grant UPDATE on public.clientes to authenticated; grant DELETE on public.clientes to authenticated; grant TRUNCATE on public.clientes to authenticated; grant REFERENCES on public.clientes to authenticated; grant TRIGGER on public.clientes to authenticated; grant MAINTAIN on public.clientes to authenticated; grant INSERT on public.clientes to service_role; grant SELECT on public.clientes to service_role; grant UPDATE on public.clientes to service_role; grant DELETE on public.clientes to service_role; grant TRUNCATE on public.clientes to service_role; grant REFERENCES on public.clientes to service_role; grant TRIGGER on public.clientes to service_role; grant MAINTAIN on public.clientes to service_role;
grant INSERT on public.estoque_saldos to authenticated; grant SELECT on public.estoque_saldos to authenticated; grant UPDATE on public.estoque_saldos to authenticated; grant DELETE on public.estoque_saldos to authenticated; grant TRUNCATE on public.estoque_saldos to authenticated; grant REFERENCES on public.estoque_saldos to authenticated; grant TRIGGER on public.estoque_saldos to authenticated; grant MAINTAIN on public.estoque_saldos to authenticated; grant INSERT on public.estoque_saldos to service_role; grant SELECT on public.estoque_saldos to service_role; grant UPDATE on public.estoque_saldos to service_role; grant DELETE on public.estoque_saldos to service_role; grant TRUNCATE on public.estoque_saldos to service_role; grant REFERENCES on public.estoque_saldos to service_role; grant TRIGGER on public.estoque_saldos to service_role; grant MAINTAIN on public.estoque_saldos to service_role;
grant INSERT on public.ficha_tecnica_itens to authenticated; grant SELECT on public.ficha_tecnica_itens to authenticated; grant UPDATE on public.ficha_tecnica_itens to authenticated; grant DELETE on public.ficha_tecnica_itens to authenticated; grant TRUNCATE on public.ficha_tecnica_itens to authenticated; grant REFERENCES on public.ficha_tecnica_itens to authenticated; grant TRIGGER on public.ficha_tecnica_itens to authenticated; grant MAINTAIN on public.ficha_tecnica_itens to authenticated; grant INSERT on public.ficha_tecnica_itens to service_role; grant SELECT on public.ficha_tecnica_itens to service_role; grant UPDATE on public.ficha_tecnica_itens to service_role; grant DELETE on public.ficha_tecnica_itens to service_role; grant TRUNCATE on public.ficha_tecnica_itens to service_role; grant REFERENCES on public.ficha_tecnica_itens to service_role; grant TRIGGER on public.ficha_tecnica_itens to service_role; grant MAINTAIN on public.ficha_tecnica_itens to service_role;
grant INSERT on public.lancamentos_financeiros to authenticated; grant SELECT on public.lancamentos_financeiros to authenticated; grant UPDATE on public.lancamentos_financeiros to authenticated; grant DELETE on public.lancamentos_financeiros to authenticated; grant TRUNCATE on public.lancamentos_financeiros to authenticated; grant REFERENCES on public.lancamentos_financeiros to authenticated; grant TRIGGER on public.lancamentos_financeiros to authenticated; grant MAINTAIN on public.lancamentos_financeiros to authenticated; grant INSERT on public.lancamentos_financeiros to service_role; grant SELECT on public.lancamentos_financeiros to service_role; grant UPDATE on public.lancamentos_financeiros to service_role; grant DELETE on public.lancamentos_financeiros to service_role; grant TRUNCATE on public.lancamentos_financeiros to service_role; grant REFERENCES on public.lancamentos_financeiros to service_role; grant TRIGGER on public.lancamentos_financeiros to service_role; grant MAINTAIN on public.lancamentos_financeiros to service_role;
grant INSERT on public.ml_ads_metricas_diarias to authenticated; grant SELECT on public.ml_ads_metricas_diarias to authenticated; grant UPDATE on public.ml_ads_metricas_diarias to authenticated; grant DELETE on public.ml_ads_metricas_diarias to authenticated; grant TRUNCATE on public.ml_ads_metricas_diarias to authenticated; grant REFERENCES on public.ml_ads_metricas_diarias to authenticated; grant TRIGGER on public.ml_ads_metricas_diarias to authenticated; grant MAINTAIN on public.ml_ads_metricas_diarias to authenticated; grant INSERT on public.ml_ads_metricas_diarias to service_role; grant SELECT on public.ml_ads_metricas_diarias to service_role; grant UPDATE on public.ml_ads_metricas_diarias to service_role; grant DELETE on public.ml_ads_metricas_diarias to service_role; grant TRUNCATE on public.ml_ads_metricas_diarias to service_role; grant REFERENCES on public.ml_ads_metricas_diarias to service_role; grant TRIGGER on public.ml_ads_metricas_diarias to service_role; grant MAINTAIN on public.ml_ads_metricas_diarias to service_role;
grant INSERT on public.ml_perguntas_abertas to authenticated; grant SELECT on public.ml_perguntas_abertas to authenticated; grant UPDATE on public.ml_perguntas_abertas to authenticated; grant DELETE on public.ml_perguntas_abertas to authenticated; grant TRUNCATE on public.ml_perguntas_abertas to authenticated; grant REFERENCES on public.ml_perguntas_abertas to authenticated; grant TRIGGER on public.ml_perguntas_abertas to authenticated; grant MAINTAIN on public.ml_perguntas_abertas to authenticated; grant INSERT on public.ml_perguntas_abertas to service_role; grant SELECT on public.ml_perguntas_abertas to service_role; grant UPDATE on public.ml_perguntas_abertas to service_role; grant DELETE on public.ml_perguntas_abertas to service_role; grant TRUNCATE on public.ml_perguntas_abertas to service_role; grant REFERENCES on public.ml_perguntas_abertas to service_role; grant TRIGGER on public.ml_perguntas_abertas to service_role; grant MAINTAIN on public.ml_perguntas_abertas to service_role;
grant INSERT on public.movimentacoes_estoque to authenticated; grant SELECT on public.movimentacoes_estoque to authenticated; grant UPDATE on public.movimentacoes_estoque to authenticated; grant DELETE on public.movimentacoes_estoque to authenticated; grant TRUNCATE on public.movimentacoes_estoque to authenticated; grant REFERENCES on public.movimentacoes_estoque to authenticated; grant TRIGGER on public.movimentacoes_estoque to authenticated; grant MAINTAIN on public.movimentacoes_estoque to authenticated; grant INSERT on public.movimentacoes_estoque to service_role; grant SELECT on public.movimentacoes_estoque to service_role; grant UPDATE on public.movimentacoes_estoque to service_role; grant DELETE on public.movimentacoes_estoque to service_role; grant TRUNCATE on public.movimentacoes_estoque to service_role; grant REFERENCES on public.movimentacoes_estoque to service_role; grant TRIGGER on public.movimentacoes_estoque to service_role; grant MAINTAIN on public.movimentacoes_estoque to service_role;
grant INSERT on public.ordem_compra_itens to authenticated; grant SELECT on public.ordem_compra_itens to authenticated; grant UPDATE on public.ordem_compra_itens to authenticated; grant DELETE on public.ordem_compra_itens to authenticated; grant TRUNCATE on public.ordem_compra_itens to authenticated; grant REFERENCES on public.ordem_compra_itens to authenticated; grant TRIGGER on public.ordem_compra_itens to authenticated; grant MAINTAIN on public.ordem_compra_itens to authenticated; grant INSERT on public.ordem_compra_itens to service_role; grant SELECT on public.ordem_compra_itens to service_role; grant UPDATE on public.ordem_compra_itens to service_role; grant DELETE on public.ordem_compra_itens to service_role; grant TRUNCATE on public.ordem_compra_itens to service_role; grant REFERENCES on public.ordem_compra_itens to service_role; grant TRIGGER on public.ordem_compra_itens to service_role; grant MAINTAIN on public.ordem_compra_itens to service_role;
grant INSERT on public.ordens_compra to authenticated; grant SELECT on public.ordens_compra to authenticated; grant UPDATE on public.ordens_compra to authenticated; grant DELETE on public.ordens_compra to authenticated; grant TRUNCATE on public.ordens_compra to authenticated; grant REFERENCES on public.ordens_compra to authenticated; grant TRIGGER on public.ordens_compra to authenticated; grant MAINTAIN on public.ordens_compra to authenticated; grant INSERT on public.ordens_compra to service_role; grant SELECT on public.ordens_compra to service_role; grant UPDATE on public.ordens_compra to service_role; grant DELETE on public.ordens_compra to service_role; grant TRUNCATE on public.ordens_compra to service_role; grant REFERENCES on public.ordens_compra to service_role; grant TRIGGER on public.ordens_compra to service_role; grant MAINTAIN on public.ordens_compra to service_role;
grant INSERT on public.ordens_producao to authenticated; grant SELECT on public.ordens_producao to authenticated; grant UPDATE on public.ordens_producao to authenticated; grant DELETE on public.ordens_producao to authenticated; grant TRUNCATE on public.ordens_producao to authenticated; grant REFERENCES on public.ordens_producao to authenticated; grant TRIGGER on public.ordens_producao to authenticated; grant MAINTAIN on public.ordens_producao to authenticated; grant INSERT on public.ordens_producao to service_role; grant SELECT on public.ordens_producao to service_role; grant UPDATE on public.ordens_producao to service_role; grant DELETE on public.ordens_producao to service_role; grant TRUNCATE on public.ordens_producao to service_role; grant REFERENCES on public.ordens_producao to service_role; grant TRIGGER on public.ordens_producao to service_role; grant MAINTAIN on public.ordens_producao to service_role;
grant INSERT on public.pedido_itens to authenticated; grant SELECT on public.pedido_itens to authenticated; grant UPDATE on public.pedido_itens to authenticated; grant DELETE on public.pedido_itens to authenticated; grant TRUNCATE on public.pedido_itens to authenticated; grant REFERENCES on public.pedido_itens to authenticated; grant TRIGGER on public.pedido_itens to authenticated; grant MAINTAIN on public.pedido_itens to authenticated; grant INSERT on public.pedido_itens to service_role; grant SELECT on public.pedido_itens to service_role; grant UPDATE on public.pedido_itens to service_role; grant DELETE on public.pedido_itens to service_role; grant TRUNCATE on public.pedido_itens to service_role; grant REFERENCES on public.pedido_itens to service_role; grant TRIGGER on public.pedido_itens to service_role; grant MAINTAIN on public.pedido_itens to service_role;
grant INSERT on public.pedidos_venda to authenticated; grant SELECT on public.pedidos_venda to authenticated; grant UPDATE on public.pedidos_venda to authenticated; grant DELETE on public.pedidos_venda to authenticated; grant TRUNCATE on public.pedidos_venda to authenticated; grant REFERENCES on public.pedidos_venda to authenticated; grant TRIGGER on public.pedidos_venda to authenticated; grant MAINTAIN on public.pedidos_venda to authenticated; grant INSERT on public.pedidos_venda to service_role; grant SELECT on public.pedidos_venda to service_role; grant UPDATE on public.pedidos_venda to service_role; grant DELETE on public.pedidos_venda to service_role; grant TRUNCATE on public.pedidos_venda to service_role; grant REFERENCES on public.pedidos_venda to service_role; grant TRIGGER on public.pedidos_venda to service_role; grant MAINTAIN on public.pedidos_venda to service_role;
grant INSERT on public.produtos to authenticated; grant SELECT on public.produtos to authenticated; grant UPDATE on public.produtos to authenticated; grant DELETE on public.produtos to authenticated; grant TRUNCATE on public.produtos to authenticated; grant REFERENCES on public.produtos to authenticated; grant TRIGGER on public.produtos to authenticated; grant MAINTAIN on public.produtos to authenticated; grant INSERT on public.produtos to service_role; grant SELECT on public.produtos to service_role; grant UPDATE on public.produtos to service_role; grant DELETE on public.produtos to service_role; grant TRUNCATE on public.produtos to service_role; grant REFERENCES on public.produtos to service_role; grant TRIGGER on public.produtos to service_role; grant MAINTAIN on public.produtos to service_role;
grant INSERT on public.vw_custo_ficha to authenticated; grant SELECT on public.vw_custo_ficha to authenticated; grant UPDATE on public.vw_custo_ficha to authenticated; grant DELETE on public.vw_custo_ficha to authenticated; grant TRUNCATE on public.vw_custo_ficha to authenticated; grant REFERENCES on public.vw_custo_ficha to authenticated; grant TRIGGER on public.vw_custo_ficha to authenticated; grant MAINTAIN on public.vw_custo_ficha to authenticated; grant INSERT on public.vw_custo_ficha to service_role; grant SELECT on public.vw_custo_ficha to service_role; grant UPDATE on public.vw_custo_ficha to service_role; grant DELETE on public.vw_custo_ficha to service_role; grant TRUNCATE on public.vw_custo_ficha to service_role; grant REFERENCES on public.vw_custo_ficha to service_role; grant TRIGGER on public.vw_custo_ficha to service_role; grant MAINTAIN on public.vw_custo_ficha to service_role;
grant INSERT on public.vw_custo_unitario to authenticated; grant SELECT on public.vw_custo_unitario to authenticated; grant UPDATE on public.vw_custo_unitario to authenticated; grant DELETE on public.vw_custo_unitario to authenticated; grant TRUNCATE on public.vw_custo_unitario to authenticated; grant REFERENCES on public.vw_custo_unitario to authenticated; grant TRIGGER on public.vw_custo_unitario to authenticated; grant MAINTAIN on public.vw_custo_unitario to authenticated; grant INSERT on public.vw_custo_unitario to service_role; grant SELECT on public.vw_custo_unitario to service_role; grant UPDATE on public.vw_custo_unitario to service_role; grant DELETE on public.vw_custo_unitario to service_role; grant TRUNCATE on public.vw_custo_unitario to service_role; grant REFERENCES on public.vw_custo_unitario to service_role; grant TRIGGER on public.vw_custo_unitario to service_role; grant MAINTAIN on public.vw_custo_unitario to service_role;
grant INSERT on public.vw_oc_itens to authenticated; grant SELECT on public.vw_oc_itens to authenticated; grant UPDATE on public.vw_oc_itens to authenticated; grant DELETE on public.vw_oc_itens to authenticated; grant TRUNCATE on public.vw_oc_itens to authenticated; grant REFERENCES on public.vw_oc_itens to authenticated; grant TRIGGER on public.vw_oc_itens to authenticated; grant MAINTAIN on public.vw_oc_itens to authenticated; grant INSERT on public.vw_oc_itens to service_role; grant SELECT on public.vw_oc_itens to service_role; grant UPDATE on public.vw_oc_itens to service_role; grant DELETE on public.vw_oc_itens to service_role; grant TRUNCATE on public.vw_oc_itens to service_role; grant REFERENCES on public.vw_oc_itens to service_role; grant TRIGGER on public.vw_oc_itens to service_role; grant MAINTAIN on public.vw_oc_itens to service_role;
grant INSERT on public.vw_ordens_compra_resumo to authenticated; grant SELECT on public.vw_ordens_compra_resumo to authenticated; grant UPDATE on public.vw_ordens_compra_resumo to authenticated; grant DELETE on public.vw_ordens_compra_resumo to authenticated; grant TRUNCATE on public.vw_ordens_compra_resumo to authenticated; grant REFERENCES on public.vw_ordens_compra_resumo to authenticated; grant TRIGGER on public.vw_ordens_compra_resumo to authenticated; grant MAINTAIN on public.vw_ordens_compra_resumo to authenticated; grant INSERT on public.vw_ordens_compra_resumo to service_role; grant SELECT on public.vw_ordens_compra_resumo to service_role; grant UPDATE on public.vw_ordens_compra_resumo to service_role; grant DELETE on public.vw_ordens_compra_resumo to service_role; grant TRUNCATE on public.vw_ordens_compra_resumo to service_role; grant REFERENCES on public.vw_ordens_compra_resumo to service_role; grant TRIGGER on public.vw_ordens_compra_resumo to service_role; grant MAINTAIN on public.vw_ordens_compra_resumo to service_role;
revoke all on function calc_custo_medio(numeric,numeric,numeric,numeric) from public; grant execute on function calc_custo_medio(numeric,numeric,numeric,numeric) to authenticated; grant execute on function calc_custo_medio(numeric,numeric,numeric,numeric) to service_role;
revoke all on function cancelar_pedido_venda(uuid) from public; grant execute on function cancelar_pedido_venda(uuid) to authenticated; grant execute on function cancelar_pedido_venda(uuid) to service_role;
revoke all on function clientes_normalizar() from public; grant execute on function clientes_normalizar() to public; grant execute on function clientes_normalizar() to authenticated; grant execute on function clientes_normalizar() to service_role;
revoke all on function concluir_ordem_producao(uuid,numeric,local_estoque,boolean) from public; grant execute on function concluir_ordem_producao(uuid,numeric,local_estoque,boolean) to authenticated; grant execute on function concluir_ordem_producao(uuid,numeric,local_estoque,boolean) to service_role;
revoke all on function contas_receber_base(date,date,text[],text[],text,text,text,date[]) from public; grant execute on function contas_receber_base(date,date,text[],text[],text,text,text,date[]) to authenticated; grant execute on function contas_receber_base(date,date,text[],text[],text,text,text,date[]) to service_role;
revoke all on function contas_receber_resumo(date,date,text[],text[],text,text,date[]) from public; grant execute on function contas_receber_resumo(date,date,text[],text[],text,text,date[]) to authenticated; grant execute on function contas_receber_resumo(date,date,text[],text[],text,text,date[]) to service_role;
revoke all on function criar_pedido_venda(canal_venda,text,local_estoque,timestamp with time zone,numeric,numeric,numeric,text,jsonb) from public; grant execute on function criar_pedido_venda(canal_venda,text,local_estoque,timestamp with time zone,numeric,numeric,numeric,text,jsonb) to authenticated; grant execute on function criar_pedido_venda(canal_venda,text,local_estoque,timestamp with time zone,numeric,numeric,numeric,text,jsonb) to service_role;
revoke all on function dashboard_gerencial(date,date,date) from public; grant execute on function dashboard_gerencial(date,date,date) to authenticated; grant execute on function dashboard_gerencial(date,date,date) to service_role;
revoke all on function encontrar_produto_por_sku(text,text) from public; grant execute on function encontrar_produto_por_sku(text,text) to public; grant execute on function encontrar_produto_por_sku(text,text) to authenticated; grant execute on function encontrar_produto_por_sku(text,text) to service_role;
revoke all on function estornar_ordem_compra(uuid) from public; grant execute on function estornar_ordem_compra(uuid) to authenticated; grant execute on function estornar_ordem_compra(uuid) to service_role;
revoke all on function estornar_ordem_producao(uuid,text) from public; grant execute on function estornar_ordem_producao(uuid,text) to authenticated; grant execute on function estornar_ordem_producao(uuid,text) to service_role;
revoke all on function excluir_pedido_venda(uuid) from public; grant execute on function excluir_pedido_venda(uuid) to authenticated; grant execute on function excluir_pedido_venda(uuid) to service_role;
revoke all on function excluir_produto(uuid) from public; grant execute on function excluir_produto(uuid) to authenticated; grant execute on function excluir_produto(uuid) to service_role;
revoke all on function ficha_bloquear_ciclo() from public; grant execute on function ficha_bloquear_ciclo() to public; grant execute on function ficha_bloquear_ciclo() to anon; grant execute on function ficha_bloquear_ciclo() to authenticated; grant execute on function ficha_bloquear_ciclo() to service_role;
revoke all on function oc_proteger_cabecalho() from public; grant execute on function oc_proteger_cabecalho() to public; grant execute on function oc_proteger_cabecalho() to anon; grant execute on function oc_proteger_cabecalho() to authenticated; grant execute on function oc_proteger_cabecalho() to service_role;
revoke all on function oc_proteger_itens() from public; grant execute on function oc_proteger_itens() to public; grant execute on function oc_proteger_itens() to anon; grant execute on function oc_proteger_itens() to authenticated; grant execute on function oc_proteger_itens() to service_role;
revoke all on function ordens_producao_proteger() from public; grant execute on function ordens_producao_proteger() to public; grant execute on function ordens_producao_proteger() to authenticated; grant execute on function ordens_producao_proteger() to service_role;
revoke all on function pedido_tem_nf_autorizada(uuid) from public; grant execute on function pedido_tem_nf_autorizada(uuid) to authenticated; grant execute on function pedido_tem_nf_autorizada(uuid) to service_role;
revoke all on function preencher_modalidade_envio() from public; grant execute on function preencher_modalidade_envio() to public; grant execute on function preencher_modalidade_envio() to authenticated; grant execute on function preencher_modalidade_envio() to service_role;
revoke all on function previa_estorno_ordem_producao(uuid) from public; grant execute on function previa_estorno_ordem_producao(uuid) to authenticated; grant execute on function previa_estorno_ordem_producao(uuid) to service_role;
revoke all on function receber_ordem_compra(uuid) from public; grant execute on function receber_ordem_compra(uuid) to authenticated; grant execute on function receber_ordem_compra(uuid) to service_role;
revoke all on function registrar_consumo_proprio(uuid,numeric,date,text) from public; grant execute on function registrar_consumo_proprio(uuid,numeric,date,text) to authenticated; grant execute on function registrar_consumo_proprio(uuid,numeric,date,text) to service_role;
revoke all on function revincular_itens_sem_produto() from public; grant execute on function revincular_itens_sem_produto() to public; grant execute on function revincular_itens_sem_produto() to authenticated; grant execute on function revincular_itens_sem_produto() to service_role;
revoke all on function rotulo_local_estoque(local_estoque) from public; grant execute on function rotulo_local_estoque(local_estoque) to public; grant execute on function rotulo_local_estoque(local_estoque) to authenticated; grant execute on function rotulo_local_estoque(local_estoque) to service_role;
revoke all on function sync_lancamento_pedido() from public; grant execute on function sync_lancamento_pedido() to public; grant execute on function sync_lancamento_pedido() to authenticated; grant execute on function sync_lancamento_pedido() to service_role;
alter table public.ml_promocoes_ativas enable row level security;
grant INSERT on public.ml_promocoes_ativas to authenticated; grant SELECT on public.ml_promocoes_ativas to authenticated; grant UPDATE on public.ml_promocoes_ativas to authenticated; grant DELETE on public.ml_promocoes_ativas to authenticated; grant TRUNCATE on public.ml_promocoes_ativas to authenticated; grant REFERENCES on public.ml_promocoes_ativas to authenticated; grant TRIGGER on public.ml_promocoes_ativas to authenticated; grant MAINTAIN on public.ml_promocoes_ativas to authenticated; grant INSERT on public.ml_promocoes_ativas to service_role; grant SELECT on public.ml_promocoes_ativas to service_role; grant UPDATE on public.ml_promocoes_ativas to service_role; grant DELETE on public.ml_promocoes_ativas to service_role; grant TRUNCATE on public.ml_promocoes_ativas to service_role; grant REFERENCES on public.ml_promocoes_ativas to service_role; grant TRIGGER on public.ml_promocoes_ativas to service_role; grant MAINTAIN on public.ml_promocoes_ativas to service_role;
create policy acesso_ml_promocoes_ativas on public.ml_promocoes_ativas as PERMISSIVE for ALL to authenticated using (true) with check (true);
