
# ERP E-Factory — Resumo do Projeto

> Documento de contexto. Cole isso no "Project knowledge" de um Claude Project
> pra qualquer chat novo já nascer sabendo do estado atual do projeto.
> Atualize este arquivo de vez em quando (peça pro Claude regenerar) conforme
> o sistema evoluir. **Última atualização: 2026-10-30** (Lote 9 — tags de canal/envio,
> varredura de pedidos do ML e tabela de Vendas larga; Lote 10a — base da
> integração Shopee e plano completo da Shopee; Lotes 4 a 8 antes disso).

## Visão geral

ERP customizado para a **E-Factory Group Ltda** (fabricante de caixas de
papelão, etiquetas térmicas e sacos de envio, Ribeirão Preto/SP), construído
do zero em HTML/JS puro (sem framework, sem build step) + Supabase (Postgres)
como backend, substituindo o Tiny ERP — exceto a emissão de nota fiscal, que
continua sendo feita pelo Tiny.

Operação: 3 contas de Mercado Livre (Conta 1 = E-Factory, Conta 2 = JG,
Conta 3 = Gustavo) + loja física + **Shopee (1 loja, integração em
construção desde 2026-10-22)**. Sócios: João Gabriel (JG),
Gustavo Baruffi, e outro(s). Dono do projeto não sabe programar — todo o
código é escrito e mantido pelo Claude, com o dono fazendo apenas
copiar/colar e cliques guiados passo a passo.

## Onde está cada coisa

- **Frontend**: um único arquivo `index.html` (autocontido: HTML+CSS+JS
  inline), hospedado no **GitHub Pages** a partir da branch `main` do
  repositório `efactoryltda/erp` (deploy automático a cada commit, ~1-2 min).
  Endereço de produção: **https://efactoryltda.github.io/erp/**. Edição de
  textos simples pode ser feita direto no GitHub, sem precisar do Claude.
- **Netlify foi aposentado** — nada do projeto usa mais Netlify.
- **Homolog**: a branch `homolog` existe no GitHub, mas **não tem endereço
  publicado** (o GitHub Pages publica só a `main`). Em 2026-10-05 o dono
  decidiu publicar as mudanças **direto em produção** (`main`). Padrão
  adotado: o Claude prepara cada lote numa branch própria
  (`lote1-correcoes`, `lote2-autocomplete`, `lote3-liquido`…), o dono roda
  o SQL/Edge Functions primeiro, e só depois o Claude envia o `index.html`
  pra `main`. Reverter = um commit de volta na `main`.
- **Backend**: **Supabase** (projeto `jrkuzyhobgzhjjyblmed`), Postgres +
  Edge Functions (Deno/TypeScript).
- **Fiscal**: continua no **Tiny ERP** (não integrado ainda ao novo sistema).
- **Histórico de SQL no repositório**: `sql/historico_completo.sql` (até a
  fundação/integração ML) + um arquivo por lote em `sql/` (ex:
  `sql/2026-10-05_lote1_peso_sku.sql`). O banco real tem mais objetos do que
  o histórico do repositório mostra (Ordem de Compra, dashboard etc.) — antes
  de alterar funções existentes, conferir a definição real no banco.

## Arquitetura de dados (tabelas principais)

- `produtos` — cadastro único (matéria-prima e produto acabado juntos,
  campo `tipo`). Tem `sku_interno` (único, obrigatório) e `sku_ml`
  (opcional, só quando o SKU do Mercado Livre diverge do interno).
  **Desde 2026-10-05**: `peso_kg` é `numeric(14,5)` (5 casas decimais) e
  existe `skus_alternativos text[]` — SKUs antigos/alternativos do ML
  (ex: SKU que o anúncio usava antes de ser renomeado), editável na aba
  Produtos e usado no vínculo pedido ↔ produto.
- `ficha_tecnica_itens` — BOM: quanto de cada matéria-prima um produto
  acabado consome.
- `estoque_saldos` — saldo atual por produto e por **local**: `fisico`,
  `materia_prima`, `full_conta1` (E-Factory), `full_conta2` (JG),
  `full_conta3` (Gustavo Baruffi). *(local "full" genérico é legado, não
  usar mais)*
- `movimentacoes_estoque` — histórico de toda movimentação (auditoria).
- `ordens_producao` — ordens de produção; ao concluir, baixa matéria-prima e
  gera produto acabado automaticamente (função `concluir_ordem_producao`).
- `clientes` — **existe no schema mas não é usada** (pedido guarda só nome
  avulso em texto). Pendência conhecida, ver seção Pendências.
- `pedidos_venda` / `pedido_itens` — pedidos de venda (ML automático ou loja
  física manual). `canal` identifica de onde veio (`ml_conta1/2/3`,
  `loja_fisica`). `ml_order_id` evita duplicar pedido importado.
  `pedido_itens.produto_id` é nullable — quando o SKU do pedido ML não bate
  com nenhum produto cadastrado, o item entra mesmo assim com
  `sku_ml_item` preenchido, pra revisão manual. `data_pedido` é
  `timestamptz`. **Desde 2026-10-05**:
  - `pedido_itens.ml_item_id` — ID do anúncio (MLB…) do item do pedido.
  - `pedido_itens.estoque_baixado` (boolean) — se a baixa de estoque desse
    item realmente aconteceu. Itens que entraram sem produto ficam `false`
    e continuam `false` mesmo se forem revinculados depois (não baixa
    estoque retroativo, pra não contar em dobro — o Full já é corrigido
    pela sincronização). Cancelar/excluir pedido só devolve estoque de
    itens com `estoque_baixado = true`.
  - `pedidos_venda.valor_liquido`, `liquido_tarifa_ml`,
    `liquido_frete_vendedor`, `liquido_taxas_mp`, `liquido_status`
    (`ok` | `estornado` | `reembolso_parcial` | `pendente` |
    `sem_pagamento` | `erro`), `liquido_atualizado_em` — valor líquido do
    ML (o que entra de fato), **ao lado** do faturamento. `valor_total`
    (faturamento/bruto) **não muda**. Ver nota técnica "Valor líquido do
    Mercado Livre".
- `integracoes_ml` — token de acesso de cada conta ML conectada. **Sem
  policy de acesso pra anon/authenticated de propósito** (só Edge Functions
  com service_role acessam — dados sensíveis).
- `produto_anuncios_ml` — mapeia cada produto ao ID do anúncio (`MLB...` ou
  `MLBU...`) em cada conta. Usado na sincronização de estoque Full e, desde
  2026-10-05, também como último recurso pra achar o produto de um item de
  pedido (pelo ID do anúncio). Em 2026-10-05 todos os anúncios cadastrados
  eram formato `MLB` (26 na conta 1, 7 na conta 2, 9 na conta 3).
- `ml_ads_metricas_diarias` — uma linha por campanha + conta + dia, com as
  métricas de Product Ads (impressões, cliques, custo, ACOS, ROAS, vendas
  diretas/indiretas/totais) já em colunas tipadas, mais a resposta bruta da
  API em `metrics_raw` (jsonb) como backup. `integracoes_ml` ganhou as
  colunas `ml_advertiser_id` e `ml_advertiser_site_id` (IDs do Mercado Ads,
  diferentes do `ml_user_id`, buscados e cacheados na primeira sincronização
  de cada conta).
- `ml_perguntas_abertas` — "retrato atual" das perguntas SEM RESPOSTA de
  cada conta (canal, question_id, item_id, produto_id, texto, status,
  comprador_id, data_pergunta). A cada sincronização a tabela é atualizada
  pra bater com a realidade: pergunta respondida (ou anúncio fechado) é
  removida automaticamente (mesmo padrão de reconciliação usado no estoque
  Full). Não guarda histórico de perguntas já respondidas — só o que está
  em aberto agora. É lida e respondida direto na aba **Gestão de Contas**
  do `index.html` (ver seção "Módulos construídos").
- `ml_promocoes_ativas` — "retrato atual" das promoções ATIVAS (status
  `started`) de cada anúncio das 3 contas (canal, item_id, produto_id,
  promotion_id, tipo, nome, status, preco_promocional, preco_original,
  data_inicio, data_fim). A cada sincronização a tabela de cada conta é
  refeita do zero com o que está ativo agora — promoção que terminou ou
  anúncio sem nenhuma promoção some da lista automaticamente (mesmo padrão
  de "retrato atual" das outras tabelas). É lida na aba **Gestão de
  Contas** do `index.html` (ver seção "Módulos construídos"). Criada em
  2026-09-06, ainda pendente de deploy (ver Pendências).
- `ml_anuncios_metricas` — **histórico** (uma linha por anúncio + dia, NÃO
  é "retrato atual" que se apaga) com visitas, nota de qualidade da
  publicação (`quality_score`, `quality_level`, `quality_pendencias` —
  lista das melhorias pendentes em texto), nota média de avaliações,
  e status de concorrência de preço (só relevante pra anúncios em
  Catálogo — `eh_catalogo=false` pros outros, campo `price_to_win` fica
  null). Criada em 2026-09-06, ainda pendente de deploy (ver Pendências).
  `produto_id` é `on delete set null` desde a criação.
- `ml_analises` — guarda cada análise gerada pelo **Gestor de Contas
  (IA)** (`tipo`: diaria/semanal/mensal, `periodo_inicio`, `periodo_fim`,
  `conteudo` — o texto da análise em português gerado pela IA —,
  `dados_brutos` — jsonb com os números crus usados, pra auditoria).
  Histórico completo, nunca se apaga sozinha. RLS **só permite leitura**
  pra anon/authenticated — só a Edge Function (service_role) escreve, pra
  ninguém conseguir fabricar uma "análise da IA" falsa direto do
  navegador. Criada em 2026-09-06, ainda pendente de deploy (ver
  Pendências).
- Ordem de Compra (`ordens_compra`, `ordem_compra_itens`, views
  `vw_ordens_compra_resumo`, `vw_oc_itens`, `vw_custo_ficha`) — módulo de
  Compras (aba "Compras"), no ar desde 2026-09-28. A view `vw_oc_itens`
  depende de `produtos.peso_kg` (por isso a mudança de tipo do peso em
  2026-10-05 recriou essa view com a mesma definição/opções/permissões).

## Funções do banco (RPC)

- `concluir_ordem_producao` — baixa matéria-prima, gera produto acabado,
  calcula custo.
  **Desde 2026-10-08 (Lote 8)** também grava na OP o custo/saldo do produto
  antes e depois (`custo_produto_antes/depois`, `saldo_produto_antes`,
  `custo_alterado_pela_op`) — só histórico; desde o Lote 20 o estorno não usa.
- `previa_estorno_ordem_producao(op)` / `estornar_ordem_producao(op, obs)` —
  estorno de OP concluída (Lote 8). Ver seção "Estorno de OP".
- `criar_pedido_venda` / `cancelar_pedido_venda` / `excluir_pedido_venda` —
  ciclo de vida do pedido, com baixa/devolução de estoque automática.
  **Desde 2026-10-05** cancelar/excluir só devolvem estoque dos itens com
  produto e `estoque_baixado = true` (antes, cancelar um pedido com item
  sem produto dava erro).
- `excluir_produto` — exclusão em cascata cuidadosa: bloqueia se o produto
  está em pedido de venda, ordem de produção, ou é matéria-prima usada na
  ficha técnica de outro produto (evita apagar relação escondida). Front-end
  exige digitar o SKU pra confirmar (proteção contra clique acidental de
  sócio).
- `transferir_estoque` — move estoque entre locais (ex: Físico → Full de
  uma conta), registrando os dois lados no histórico.
- `listar_integracoes_ml` — expõe só status de conexão (nunca os tokens).
- `dashboard_faturamento` (criada em 2026-09-23) — calcula faturamento
  hoje/mês/ano, pedidos no mês, e faturamento por canal (mês atual) direto
  no banco via `sum(...) filter (...)`, evitando o teto de ~1000 linhas
  por consulta do Supabase. Ver nota técnica "Faturamento do Dashboard"
  abaixo. `security definer`, `stable`, liberada pra `anon, authenticated`.
- `resumo_vendas_filtro(p_inicio, p_fim, p_canal)` — totais da lista de
  pedidos (total, confirmados, faturamento) com os filtros de data/canal.
- **Novas em 2026-10-05:**
  - `encontrar_produto_por_sku(p_sku, p_item_id)` — acha o produto de um
    item do ML, ignorando maiúsculas/espaços, nesta ordem: SKU do ML → SKU
    interno → SKUs alternativos → ID do anúncio em `produto_anuncios_ml`.
    Se achar mais de um produto no mesmo passo, não chuta (devolve vazio).
    Usada pelo `ml-webhook` e pelo revínculo.
  - `revincular_itens_sem_produto()` — liga ao produto os itens que estão
    sem produto; **não mexe em estoque**. Botão "Revincular itens sem
    produto" na aba Vendas. Devolve `{vinculados, ainda_sem_produto}`.
  - `filtrar_pedidos_venda(p_inicio, p_fim, p_canal, p_produto, p_texto)` —
    base única de filtro de pedidos (data, canal, produto, e texto em
    cliente / nº do pedido ML / SKU / nome do produto). `security invoker`.
  - `listar_pedidos_filtro_ids(...)` — IDs da página atual com esse filtro.
  - `resumo_vendas_filtro_v2(...)` — mesmos totais da
    `resumo_vendas_filtro`, mas aceitando produto/texto. O SQL de criação
    conferiu, em 6 combinações de data/canal, que sem produto/texto ela dá
    exatamente os mesmos números da função original. O front só usa a v2
    quando há filtro de produto/texto; sem isso, usa a consulta original.
  - `resumo_liquido_filtro(...)` — total do valor líquido com os mesmos
    filtros (líquido, vendas com líquido, vendas ML ainda sem líquido,
    bruto das que têm líquido).

## Edge Functions (Supabase, Deno)

Todas com **"Verify JWT" desligado** (obrigatório, senão o Mercado Livre não
consegue chamar — não tem crachá de autenticação Supabase). Esse toggle às
vezes volta a ligar sozinho após redeploy, checar sempre.

- `ml-oauth-callback` — recebe o retorno do login OAuth de cada conta,
  troca código por token, salva em `integracoes_ml` (busca e grava também o
  `ml_nickname` da conta pra identificação visual).
- `ml-webhook` — recebe aviso de pedido novo (tópico `orders_v2`), busca
  detalhes do pedido, identifica se é Full (checa `logistic_type` do
  shipping) ou Físico, casa os itens por SKU, cria o pedido automaticamente
  com baixa de estoque. **Desde 2026-10-05**: casa os itens via RPC
  `encontrar_produto_por_sku` (SKU, SKU alternativo ou ID do anúncio),
  grava `ml_item_id` e `estoque_baixado`, e calcula o **valor líquido** do
  pedido novo (via Mercado Pago). Quando chega aviso de um pedido que já
  existe, só recalcula o líquido — e só pra pedidos importados depois do
  Lote 3 (`liquido_status` preenchido); pedidos antigos não são tocados.
- `ml-sync-liquido` (**nova em 2026-10-05**) — preenche o valor líquido de
  vendas ML que ainda não têm. Só grava as colunas de líquido (nunca
  faturamento, estoque ou status). Dois modos:
  - automático (`?dias=3`, chamado ao abrir o ERP): só re-tenta vendas que
    o webhook já tentou calcular e ficaram pendentes/erro;
  - **backfill** (`?desde=AAAA-MM-DD&execucao=<ISO>`): botão "Preencher
    líquido das vendas antigas" na aba Integrações, com confirmação e botão
    "Parar". **Só rodar com aprovação do dono** — em 2026-10-05 decidido
    esperar a primeira venda nova pra comparar com o "Você recebe" do ML.
- `ml-sync-full-stock` — consulta o estoque Full real de cada anúncio
  cadastrado em `produto_anuncios_ml` e corrige o saldo do ERP pra bater com
  o Mercado Livre. Suporta os dois formatos de anúncio (ver nota técnica
  abaixo). **Precisa de CORS habilitado**
  (`Access-Control-Allow-Origin`) porque é chamada via `fetch()` direto do
  navegador, diferente das outras funções que o ML chama. Desde 2026-09-05
  também é chamada automaticamente todo dia às 05:00 (horário de Brasília)
  por um job do `pg_cron` (`sync-full-diario` — script em
  `sql/011_cron_sync_full_stock.sql`), usando `timeout_milliseconds := 30000`
  na chamada via `net.http_post` (o padrão do pg_net, 5s, não é suficiente
  pra percorrer os anúncios das 3 contas). O botão manual "Sincronizar Full
  agora" continua funcionando normalmente também.
- `ml-sync-ads-metricas` — busca (e cacheia) o `advertiser_id`/`site_id` de
  cada conta e sincroniza as métricas diárias das campanhas de Product Ads
  em `ml_ads_metricas_diarias`. Também chamada automaticamente todo dia às
  05:10 (horário de Brasília) por um job do `pg_cron`
  (`sync-ads-diario` — script em `sql/013_cron_sync_ads_metricas.sql`),
  com `timeout_milliseconds := 30000` pelo mesmo motivo do Full. Confirmada
  funcionando em 2026-09-06 (números batendo com o Mercado Ads nas 3
  contas). Botão manual "Sincronizar Ads agora" no `index.html`, ao lado do
  de Full. Ver nota técnica abaixo sobre o endpoint (documentação oficial é
  difícil de acessar e tem endpoints antigos descontinuados).
- `ml-sync-perguntas` — busca as perguntas com `status=UNANSWERED` de cada
  conta (paginando por `total`/`limit`/`offset`), liga cada uma ao produto
  interno via `produto_anuncios_ml`, grava/atualiza em
  `ml_perguntas_abertas` e remove as que não estão mais em aberto. Botão
  manual "Sincronizar Perguntas agora" no `index.html`, logo abaixo do de
  Ads (mesmo card "Estoque Full"). Confirmada funcionando em 2026-09-06
  (13 perguntas em aberto encontradas nas 3 contas). Desde 2026-09-06
  também é chamada automaticamente todo dia às 05:20 (horário de Brasília)
  por um job do `pg_cron` (`sync-perguntas-diario` — script em
  `sql/015_cron_sync_perguntas.sql`), confirmado funcionando pelo dono.
  **Desde 2026-10-05** também é chamada pela aba Gestão de Contas: ao
  entrar no ERP, ao abrir a aba (no máximo a cada 5 min) e no botão
  "Atualizar lista" (antes esse botão só relia o banco).
- `ml-responder-pergunta` — recebe `{canal, question_id, texto}` do botão
  "Responder" da aba Gestão de Contas, pega o token válido da conta (com
  renovação automática, mesmo padrão das outras funções), chama
  `POST /answers` no Mercado Livre e, se der certo, remove a pergunta de
  `ml_perguntas_abertas` (ela já não está mais em aberto). Erro do Mercado
  Livre ou de token vem de volta como `{ok:false, erro}` pro front-end
  mostrar. **Confirmado funcionando de ponta a ponta em 2026-09-06**
  (deployada e respondendo perguntas de verdade — ver gotcha do escopo
  OAuth abaixo).
- `ml-sync-promocoes` (código pronto em 2026-09-06, **ainda não deployada**
  — ver Pendências) — pra cada anúncio de `produto_anuncios_ml`, consulta
  `GET /seller-promotions/items/{item_id}?app_version=v2` (retorna todas as
  promoções do item) e filtra as com `status === 'started'` (ativas agora).
  A cada rodada, refaz do zero a tabela `ml_promocoes_ativas` daquela conta
  com o que está ativo (mesmo padrão de "retrato atual"). Botão manual
  "Sincronizar Promoções agora" já colado no `index.html` (mesmo card
  "Estoque Full", abaixo do de Perguntas). **Exige a permissão funcional
  "Promoções, cupons e descontos"** habilitada no app do Mercado Livre Devs
  Center — ver nota técnica e gotcha abaixo.
- `ml-sync-anuncios-metricas` (código pronto em 2026-09-06, **ainda não
  deployada** — ver Pendências) — pra cada anúncio de
  `produto_anuncios_ml`, consulta em paralelo 4 endpoints (visitas,
  qualidade, avaliações, concorrência de preço — ver nota técnica abaixo)
  e grava/atualiza uma linha do dia em `ml_anuncios_metricas` (upsert por
  `canal,item_id,data` — roda de novo no mesmo dia sem duplicar). Cada
  consulta falha de forma independente (fica `null`) sem travar as outras
  — ex: anúncio sem avaliação ainda, ou fora do Catálogo. Botão manual
  "Sincronizar Métricas de Anúncios agora" já colado no `index.html`
  (mesmo card "Estoque Full"). Alimenta o Gestor de Contas (IA) abaixo.
- `ml-analise-ia` (código pronto em 2026-09-06, **ainda não deployada** —
  ver Pendências) — o **Gestor de Contas (IA)**: recebe `{tipo: 'diaria'
  | 'semanal' | 'mensal'}`, calcula o período (diária=ontem, semanal=
  últimos 7 dias, mensal=últimos 30 dias), reúne em paralelo os 6 domínios
  de dados das 3 contas (vendas, estoque **unificado** Full+Físico,
  anúncios, ads, promoções, perguntas), monta um prompt e chama a
  **Claude API** (`model: claude-sonnet-5`) pra gerar uma análise em
  português com insights e sugestões práticas, e grava o resultado em
  `ml_analises` (upsert por `tipo,periodo_inicio,periodo_fim`). **Esse
  agente só analisa e sugere — ele nunca age sozinho** (não pausa
  anúncio, não ativa promoção, não muda nada): decisão explícita do dono
  em 2026-09-06, ver seção "Gestor de Contas (IA)" abaixo pro escopo
  completo combinado. Precisa do segredo `ANTHROPIC_API_KEY` configurado
  na Edge Function (ver Credenciais). **Correção 2026-09-XX**: a seção
  "Anúncios" da análise sempre vinha vazia em qualquer período —
  `buscarAnuncios()` usava o mesmo corte "termina ontem" das outras
  buscas, mas `ml_anuncios_metricas` só tinha dados de hoje (sync manual)
  na época do teste, que ficava fora de qualquer período. Corrigido
  estendendo o fim da busca de anúncios até hoje (é uma métrica de estado
  atual, como Promoções/Perguntas, não um fluxo estritamente limitado ao
  período como vendas/ads).

### Nota técnica: dois formatos de anúncio ML

- `MLBU...` (user_product_id) → `GET /user-products/{id}/stock`, campo
  `locations[].type === 'meli_facility'`.
- `MLB...` (item clássico) → dois passos: `GET /items/{id}` pra pegar
  `inventory_id`, depois `GET /inventories/{inventory_id}/stock/fulfillment`,
  campo `available_quantity`.

A função detecta automaticamente pelo prefixo do ID.

### Nota técnica: Valor líquido do Mercado Livre (validado em 2026-10-05)

- O ERP importa o **bruto** (`valor_total` = Σ preço unitário × quantidade;
  frete e taxas ficam 0). Isso continua sendo o **faturamento**.
- O **líquido** vem do pagamento no **Mercado Pago**:
  `GET https://api.mercadopago.com/v1/payments/{payment_id}` com o **mesmo
  token do ML** (testado: HTTP 200 nas 3 contas). `payment_id` vem de
  `order.payments[].id`. Campo: `transaction_details.net_received_amount`.
- Detalhamento em `charges_details[]` (só os com `accounts.from =
  'collector'`, valor = `amounts.original − amounts.refunded`):
  `type = 'shipping'` (`shp_fulfillment`, `shp_cross_docking`…) → frete
  pago pelo vendedor; nome `ml_*` (`ml_sale_fee`) → tarifa ML; demais
  (`mp_processing_fee`, `mp_financing_1x_fee`) → taxas Mercado Pago.
- Conferido em 9 pedidos reais: líquido + descontos = bruto, centavo a
  centavo (ex: 59,75 − 6,81 − 9,75 − 0,06 = 43,13).
- **Não usar `order_items[].sale_fee`** pra tarifa: diverge do cobrado de
  fato (ex: 6,87 no pedido vs 6,81 no pagamento).
- `/orders/{id}/discounts` traz o desconto bancado pelo vendedor (404
  quando não há desconto); `/shipments/{id}/costs` traz `senders[].cost`.
  Não são necessários pro líquido (já embutido no Mercado Pago).
- Pagamento `refunded/cancelled/charged_back/rejected` → líquido 0
  (`estornado`). Pagamento ainda não aprovado → fica sem líquido
  (`pendente`) e é tentado de novo depois. O campo `net_received_amount`
  continua preenchido mesmo em pagamento estornado — por isso a regra
  olha o `status`.
- SKU no pedido: `order_items[].item.seller_sku` vem preenchido nas 3
  contas (ex: `ROLO200`, `FITAKINESIO`); `user_product_id` e
  `variation_id` vieram nulos nos testes.

### Nota técnica: agendamento com pg_cron + pg_net

- `pg_cron` **não é relocável** — não force `with schema extensions` na
  criação da extensão (`create extension pg_cron;` sem especificar schema),
  senão o comando falha silenciosamente sem travar o resto do script.
- As tabelas de resposta do `pg_net` ficam no schema `net` mesmo
  (`net._http_response`, `net.http_request_queue`), não em
  `extensions.net`.
- O timeout padrão do `net.http_post` é só 5000ms — qualquer Edge Function
  que demore mais que isso (como a `ml-sync-full-stock`, que percorre vários
  anúncios) precisa de `timeout_milliseconds` explícito e maior.

### Nota técnica: API do Mercado Ads (Product Ads)

- Documentação oficial (`developers.mercadolivre.com.br`) bloqueia acesso
  automatizado (fetch direto retorna 403) — só dá pra consultar abrindo no
  navegador de verdade. Página certa (o slug "óbvio" `product-ads-leitura`
  não existe/redireciona): **Product Ads para Catálogo e User Products**,
  `pt_br/product-ads-para-catalogo-e-user-products-leitura`.
- Muitos endpoints antigos de Product Ads foram **descontinuados em
  27/05/2026** (retornam 404 "no static resource"), incluindo os que
  pareciam óbvios pelo nome: `GET /advertising/advertisers/$ADVERTISER_ID/product_ads/campaigns`
  e `GET /advertising/product_ads/campaigns/$CAMPAIGN_ID`. Só os endpoints
  publicados na documentação atual têm suporte.
- Endpoint atual (o que a `ml-sync-ads-metricas` usa) pra listar campanhas
  com métricas:
  `GET /advertising/$ADVERTISER_SITE_ID/advertisers/$ADVERTISER_ID/product_ads/campaigns/search`
  — repare no `$ADVERTISER_SITE_ID` (ex: `MLB`) logo depois de
  `/advertising/`, antes de `/advertisers/`; sem ele dá 404 igual aos
  endpoints descontinuados.
- Header obrigatório: `api-version: 2` (além do `Authorization: Bearer`).
- `advertiser_id` **e** `site_id` vêm juntos na resposta de
  `GET /advertising/advertisers?product_id=PADS` (esse endpoint aceita
  qualquer valor de `Api-Version`, não é estrito feito o de campanhas).
- Parâmetros da busca de campanhas: `date_from`/`date_to` (obrigatórios se
  pedir métricas), `metrics` (lista separada por vírgula — ver a função
  pra lista completa aceita), `limit`/`offset`, `metrics_summary` (default
  false). Sem `aggregation_type=DAILY`, a métrica vem agregada por
  campanha no período pedido — como a sync roda com `date_from = date_to =
  ontem`, isso já dá o valor diário por campanha sem precisar desse
  parâmetro.

### Nota técnica: API de Perguntas e Respostas do ML

- Endpoint: `GET https://api.mercadolibre.com/questions/search?seller_id=$SELLER_ID&api_version=4`,
  auth padrão `Authorization: Bearer` (sem header especial, diferente do
  Ads). Filtro usado: `status=UNANSWERED`. Paginação por `total`/`limit`/
  `offset` no corpo da resposta.
- `seller_id` = o `ml_user_id` que já fica salvo em `integracoes_ml` desde
  o OAuth — não precisa de nenhuma busca extra (diferente do
  `advertiser_id` do Ads).
- Responder uma pergunta: `POST /answers` com `{question_id, text}` — exige
  que o token tenha permissão de **escrita** (ver gotcha do escopo OAuth
  logo abaixo).
- Pergunta sem resposta há mais de 7 meses é apagada automaticamente pelo
  Mercado Livre.

### Nota técnica: API de Promoções do ML (`/seller-promotions`)

- Documentação oficial (mesmo bloqueio de fetch automatizado que a de Ads —
  só abre em navegador de verdade): **Central de promoções → Gerenciar
  promoções**, `pt_br/gerenciar-ofertas`.
- Endpoint usado pela `ml-sync-promocoes` — **consultar promoções de um
  item específico** (mais direto que teria que descobrir promoção por
  promoção):
  `GET https://api.mercadolibre.com/seller-promotions/items/$ITEM_ID?app_version=v2`
  — retorna um **array** com TODAS as promoções associadas àquele anúncio
  (candidatas, pendentes e ativas), cada uma com `type`, `status`, `price`,
  `original_price`, `start_date`/`finish_date` (nem toda promoção tem essas
  duas últimas), `name`. Filtramos só `status === 'started'` (ativa agora).
- Tipos de campanha possíveis no campo `type`: `DEAL`, `MARKETPLACE_CAMPAIGN`,
  `DOD` (oferta do dia), `LIGHTNING` (oferta relâmpago), `VOLUME` (desconto
  por quantidade), `PRICE_DISCOUNT` (desconto individual), `PRE_NEGOTIATED`,
  `SELLER_CAMPAIGN`, `SMART` (cofinanciada automatizada), `PRICE_MATCHING`,
  `UNHEALTHY_STOCK`, `SELLER_COUPON_CAMPAIGN`.
- **Exige a permissão funcional "Promoções, cupons e descontos"** habilitada
  no app do Mercado Livre Devs Center (dá acesso aos recursos `offers` e
  `deals`) — é uma permissão **separada** das já habilitadas (Vendas e
  envios, Publicação e sincronização, etc.). Como só fazemos `GET`, o
  escopo de **leitura** já é suficiente. **Como é permissão nova pro app,
  as 3 contas precisam ser reconectadas depois de habilitar** (ver gotcha
  do escopo OAuth abaixo — vale pra qualquer permissão nova).
- Não existe (pelo menos não documentado) um endpoint pra "listar todas as
  promoções ativas do vendedor de uma vez" de forma direta e barata — por
  isso a sincronização percorre item por item (mesmo padrão já usado pelo
  `ml-sync-full-stock`).

### Nota técnica: APIs de Métricas de Anúncio do ML (visitas, qualidade, avaliações, concorrência)

Documentação oficial com o mesmo bloqueio de fetch automatizado das
outras (só abre em navegador de verdade):

- **Visitas**: `GET /items/{ITEM_ID}/visits/time_window?last=1&unit=day`
  (doc `pt_br/recurso-visits` — o slug "óbvio" `pt_br/visitas` não existe,
  redireciona pra home). Retorna `total_visits` do último dia.
- **Qualidade da publicação**: `GET /item/{ITEM_ID}/performance` (anúncio
  clássico, prefixo `MLB...`) ou `GET /user-product/{ITEM_ID}/performance`
  (user product, prefixo `MLBU...`) — doc `pt_br/qualidade-das-publicacoes`.
  Substitui o endpoint antigo `/health`, **descontinuado em 07/02/2026**.
  Retorna `score` (0-100), `level`/`level_wording` (Básica/Satisfatória/
  Profissional), e uma árvore `buckets[].variables[].rules[]` — cada
  `rule` com `status` (PENDING/COMPLETED) e `wordings.title` descrevendo
  a melhoria específica (é esse texto que vira a lista de pendências que
  o Gestor de Contas (IA) usa pra sugerir o que melhorar em cada anúncio).
- **Avaliações**: `GET /reviews/item/{ITEM_ID}?limit=1` (doc
  `pt_br/opinioes-sobre-um-produto`) — mesmo com `limit=1`, o corpo da
  resposta já traz `rating_average`, `stars`, `rating_levels` e
  `paging.total` no nível raiz (não precisa paginar tudo). Sem permissão
  especial.
- **Concorrência de preço (Buy Box)**: `GET /items/{ITEM_ID}/price_to_win?version=v2`
  (doc `pt_br/concorrencia-em-catalogo` — o slug "óbvio" `pt_br/competicao`
  não existe). **Só funciona pra anúncios em modo Catálogo** — a maioria
  dos anúncios das 3 contas NÃO está em Catálogo (confirmado pelo dono em
  2026-09-06), então pra esses o endpoint retorna `reason:
  ["item_not_opted_in"]` e `price_to_win: null`. A função trata isso como
  "não aplicável" (`eh_catalogo=false`), nunca como erro. Quando aplica,
  retorna `status` (winning/competing/sharing_first_place/listed),
  `current_price`, `price_to_win`, `reason[]`.

### Nota técnica: integração com a Claude API (Anthropic) — Gestor de Contas (IA)

- Conta/chave em `platform.claude.com` → **Settings → API Keys**. A
  chave **nunca** é colada no chat com o Claude nem em nenhum arquivo do
  repositório — só como segredo direto no Supabase (Edge Functions →
  Secrets → `ANTHROPIC_API_KEY`), mesmo padrão já usado pra
  `ML_CLIENT_SECRET`.
- Endpoint: `POST https://api.anthropic.com/v1/messages`, headers
  `x-api-key`, `anthropic-version: 2023-06-01`, `content-type:
  application/json`; corpo `{model, max_tokens, system, messages}`.
- Model usado: `claude-sonnet-5`. Preço de referência (não cobrado do
  dono diretamente — é o custo de uso da API por trás da Edge Function):
  Claude Sonnet 5 = US$2/MTok entrada, US$10/MTok saída.

### Nota técnica: correção do Faturamento do Dashboard (2026-09-23)

O dono percebeu que o card "Faturamento hoje" do Dashboard mostrava um
valor **menor** do que somar manualmente os pedidos confirmados do dia.
Diagnóstico (seguindo o processo de dupla checagem/crosscheck antes de
implementar):

- Descartado: `data_pedido` não é uma coluna `date` simples que pudesse
  causar comparação de string errada — confirmado no schema
  (`sql/historico_completo.sql`) que é `timestamptz`.
- **Causa raiz confirmada**: `loadDashboard()` buscava TODOS os pedidos
  confirmados desde 1º de janeiro numa única consulta client-side, sem
  `.order()`/`.limit()`. O Supabase/PostgREST tem um teto padrão de
  **~1000 linhas por consulta** — com o volume atual (~270 pedidos
  confirmados/mês nas 3 contas, ou seja bem mais de 1000 desde janeiro),
  esse teto muito provavelmente já estava sendo ultrapassado, e o corte
  acontece **silenciosamente** (sem erro), sem garantia de que os pedidos
  de hoje estivessem no subconjunto retornado. Complicava ainda mais o
  fato de que o corte de "hoje"/"mês"/"ano" era feito com `new Date()` no
  navegador — dependente do fuso horário local de quem estivesse com o
  Dashboard aberto, não necessariamente o de Brasília.
- **Correção**: nova função `dashboard_faturamento()` (RPC no Postgres,
  ver seção "Funções do banco") que agrega tudo **dentro do banco** via
  `sum(...) filter (where ...)`, sem nenhum limite de linhas, e decide
  "hoje"/"mês"/"ano" sempre pelo horário de Brasília
  (`at time zone 'America/Sao_Paulo'`). O front-end (`loadDashboard()` em
  `index.html`) foi trocado pra só chamar
  `supabaseClient.rpc('dashboard_faturamento')` e ler o resultado, em vez
  de buscar e somar no navegador — mesmo padrão já usado em todo o resto
  do sistema (agregação/mutação sempre via função do banco).
- Script de deploy: `sql/022_dashboard_faturamento.sql` (cria/substitui a
  função + grant, e traz 2 queries de verificação: o resultado da própria
  função, e uma contagem total de pedidos confirmados desde janeiro pra
  confirmar se de fato passa de 1000). Front-end e SQL no ar (confirmado
  pelo dono em 2026-10-05).
- **Lição geral pra qualquer consulta futura no Dashboard/relatórios**:
  nunca somar/agregar no navegador buscando a tabela inteira sem
  `.order()` + `.limit()` explícito (ou, melhor ainda, sem uma função de
  agregação no banco) — o teto de linhas do Supabase corta
  silenciosamente, sem erro, e o resultado pode "parecer" certo mesmo
  estando incompleto.

### Gotcha importante: escopo OAuth fica fixo no token — mudar a permissão do app não atualiza contas já conectadas

Em 2026-09-06, ao testar o botão "Responder" pela primeira vez, deu
`Unauthorized`. Causa: as 3 contas foram conectadas via OAuth quando o app
do Mercado Livre Devs Center só tinha permissão de **Leitura**; o dono
mudou a permissão do app pra **Leitura e Escrita**, mas isso **não
atualiza os tokens já emitidos** — o escopo de um token OAuth é decidido
no momento da autorização, e a renovação automática via `refresh_token`
(usada em `getAccessToken()` de todas as Edge Functions) **reusa o mesmo
escopo antigo**, nunca herda uma permissão nova do app. **Resolvido**
reconectando (botão "Reconectar" na aba Integrações) as 3 contas, uma por
uma, gerando tokens novos já com o escopo de escrita. **Lição pra
qualquer permissão nova habilitada no app no futuro**: sempre reconectar
(reautorizar) todas as contas já ligadas — nunca basta mudar a permissão
do lado do Mercado Livre e esperar que o token existente reflita isso.
**Vale de novo agora pra promoções**: a permissão "Promoções, cupons e
descontos" é nova pro app, então as 3 contas precisam ser reconectadas
depois de habilitá-la, senão a Edge Function `ml-sync-promocoes` vai dar
erro de autorização nas 3 contas.

### Gotcha importante: como colar snippets de JS no `index.html`

Em 2026-09-06 o botão de Perguntas quebrou o site inteiro (caiu numa tela
de login que nunca saía) porque o snippet entregue envolvia o pedaço de JS
numa tag `<script>...</script>` só por clareza visual do arquivo — e o dono
colou isso literalmente dentro do `<script>` que já existia no
`index.html`, criando uma tag `<script>` aninhada. HTML não permite isso: o
parser fecha o script real no primeiro `</script>` que encontra (ainda que
seja o aninhado), e tudo que vem depois deixa de ser JS. O erro no console
era só `SyntaxError: Unexpected token '<'`, sem indicar a causa real.
**Lição pra próximos snippets**: nunca incluir as tags `<script>`/
`</script>` de novo num trecho que já vai ser colado dentro de um
`<script>` existente — mandar só o JS puro, deixando claríssimo que não é
pra copiar tag nenhuma. Debug de casos assim: baixar o `index.html` real
via `curl https://raw.githubusercontent.com/efactoryltda/erp/main/index.html`
(muito mais confiável que confiar em busca semântica desatualizada do
Project) e usar o Chrome (via `claude-in-chrome`, o dono já tem esse
navegador conectado) pra ler os erros de console (`read_console_messages`)
— a linha do erro aponta direto pro problema. A correção em si foi feita
com o dono direto no editor do GitHub (`Find`/`Replace` com Regexp
habilitado, usando `\n` pra casar quebra de linha), evitando reescrever o
arquivo inteiro.

### Aba "Gestão de Contas" (criada em 2026-09-06)

Primeira aba nova criada dentro da visão de longo prazo de "Gestão de
Contas" (que ainda vai ganhar histórico de análises diária/semanal/mensal
e várias outras seções no futuro). Tem hoje dois cards recolhíveis:

- **Perguntas em aberto**: lista cada pergunta das 3 contas (identificando
  a conta e o produto — ou avisa quando o SKU do anúncio não bate com
  nenhum produto cadastrado), com uma caixa de texto e botão "Responder"
  que chama a Edge Function `ml-responder-pergunta` e mostra na hora se deu
  certo (✅, remove o card da lista) ou deu erro (❌, mostra a mensagem,
  deixa tentar de novo). Botão "Atualizar lista" **busca no Mercado Livre
  (chama `ml-sync-perguntas`) e depois recarrega** a lista (desde
  2026-10-05; antes só relia `ml_perguntas_abertas`). A busca também roda
  ao entrar no ERP e ao abrir a aba (no máximo a cada 5 min). **Módulo
  confirmado funcionando de ponta a ponta pelo dono em 2026-09-06.**
- **Promoções ativas e vencendo** (criado em 2026-09-06): lista as
  promoções ativas das 3 contas, ordenadas pela data de término mais
  próxima, mostrando conta, tipo da campanha, produto (ou aviso de SKU não
  identificado), preço promocional vs. original, e a data de término em
  destaque vermelho quando falta 3 dias ou menos (⚠️ vencendo em breve).
  Botão "Atualizar lista" recarrega a leitura de `ml_promocoes_ativas`.
  **Front-end já no ar e confirmado funcionando** (renderiza o card, abre/
  fecha, e mostra corretamente a mensagem de erro enquanto a tabela não
  existe) — falta só o backend (tabela + Edge Function + agendamento),
  ver Pendências.

- **Gestor de Contas (IA)** (criado em 2026-09-06): terceiro card da
  aba. Escopo definido em conversa com o dono antes de construir (não foi
  direto pra implementação):
  - **Entrega**: card no ERP (não email/WhatsApp).
  - **Cadência**: diária + semanal + mensal, todas automáticas via
    pg_cron (sem intervenção manual, mas com botão "Gerar agora" pra
    forçar na hora).
  - **Interatividade**: só o relatório automático por enquanto — **sem
    chat** (pode virar um passo futuro, não nesta versão).
  - **Nível de autonomia — decisão importante**: o agente **só analisa e
    sugere, nunca age sozinho** — não pausa anúncio, não ativa/desativa
    promoção, não muda preço, nada. Decisão explícita do dono, escolhida
    entre as opções apresentadas.
  - **Visão**: consolidada das 3 contas + destaques por conta (nem tudo
    separado por conta, nem tudo 100% misturado).
  - **Estoque**: considera Full **e** Físico (Físico = o que alimenta
    Flex + Depósito ML) **juntos**, como um único risco de ruptura por
    produto — não precisa separar, por pedido explícito do dono.
  - **Anúncios**: novo tópico incluído a pedido do dono, cobrindo os 4
    sinais que ele escolheu (todos): visitas x conversão, qualidade da
    publicação, competitividade de preço (só Catálogo — a maioria dos
    anúncios não está, tratado como "não aplicável"), reputação e
    avaliações.
  - Interface: seletor Diária/Semanal/Mensal, um `<select>` de histórico
    (lê `ml_analises` por tipo, mais recente primeiro), área de texto com
    o conteúdo da análise, botão "Gerar agora" que chama `ml-analise-ia`
    na hora.
  - **Vínculo com produtos / longevidade**: reaproveita a mesma tabela
    `produto_anuncios_ml` já usada por Full/Perguntas/Promoções — nenhuma
    tabela de mapeamento nova. Todas as tabelas novas de análise
    (`ml_anuncios_metricas`) e as já existentes que referenciam produto
    (`ml_perguntas_abertas`, `ml_promocoes_ativas`) usam `produto_id ...
    on delete set null` — excluir um produto no ERP **nunca** trava por
    causa de uma linha de histórico/análise órfã (mantém o histórico, só
    perde o vínculo). `ml_analises` não referencia produto (é
    consolidada).
  - **Front-end já no ar e confirmado funcionando** (renderiza o card,
    abre/fecha, tabs Diária/Semanal/Mensal, mostra corretamente a
    mensagem de erro enquanto a tabela não existe) — falta só o backend,
    ver Pendências.

**Padrão de card recolhível (accordion), criado em 2026-09-06**: como a
aba vai crescer com várias seções, o card de Perguntas foi transformado no
primeiro "card recolhível" — um padrão genérico e reutilizável pra
qualquer card futuro dessa aba (o card de Promoções já nasceu usando esse
padrão). Estrutura: `<div class="card
collapsible-card" id="card-<key>">` com um `.collapsible-header` (clicável,
com `onclick="toggleCollapsible('<key>')"`) contendo um chevron
(`.collapsible-chevron`, gira 90° quando aberto), o título, e um badge
contador (`.badge-contador`, id `badge-<key>`) que fica com fundo/texto
vermelho (`.pendente`) quando há itens pendentes; o conteúdo fica dentro de
`.collapsible-content-wrap` > `.collapsible-content-inner` (animação via
CSS `grid-template-rows: 0fr → 1fr`, sem JS de altura). A função JS
genérica é `toggleCollapsible(key)` (só dá toggle na classe `.open` do
card) — qualquer card novo reaproveita o mesmo CSS/JS, só muda o `key` e o
conteúdo interno. O card de Perguntas usa `key = 'perguntas-abertas'`, o de
Promoções usa `key = 'promocoes-ativas'`; ambos começam **sempre recolhidos
por padrão**.

### Padrão de campo de busca com autocomplete (criado em 2026-10-05)

Função genérica `criarAutocomplete(select, {curto, placeholder})` no
`index.html`: transforma um `<select>` num campo de digitar com sugestões.
O `<select>` original continua existindo (escondido) e continua sendo a
"fonte da verdade" — o resto do sistema lê/escreve `.value` e escuta
`change` como antes. Busca ignora acentos/maiúsculas e aceita várias
palavras; setas + Enter; ao sair do campo com 1 sugestão só, escolhe ela;
`form.reset()` e atribuição de `.value` por código atualizam o campo
visível; `required` passa pro campo visível; recarregar as `<option>`
(MutationObserver) atualiza as sugestões. Opção de valor vazio vira o texto
de fundo (ex: "Todos"). Aplicado em: `v-item-produto`, `m-produto`,
`t-produto`, `f-acabado`, `f-materia`, `oc-i-produto`, `o-produto`,
`f-produto`, `f-canal`, `oc-filtro-status`. Os campos de produto agora
**começam em branco** (antes já vinha o 1º produto escolhido). Pra usar em
um campo novo: `criarAutocomplete(document.getElementById('id-do-select'))`.

### Gotcha importante: como aplicar edições grandes no `index.html` com segurança

Editar o arquivo inteiro ao vivo no editor do GitHub via Find/Replace
(mesmo em modo Regexp) é frágil pra edições grandes/múltiplos pontos —
já aconteceu de uma operação de Find/Replace corromper silenciosamente um
trecho não relacionado (um `id` de botão virou código JS literal), sem
nenhum erro visível, só descoberto depois com um `curl` fresco do arquivo
raw. **Técnica atual, mais segura, usada desde a aba Gestão de Contas**:

1. Baixar o `index.html` ao vivo (`curl raw.githubusercontent.com/.../index.html`).
2. Reconstruir o arquivo inteiro localmente com um script Python de
   substituição de string precisa, usando um `replace_once()` que garante
   (com `assert`) que cada âncora aparece exatamente 1 vez antes de
   substituir — nunca 0, nunca 2+.
3. Verificar a reconstrução: rodar `node --check` nos blocos `<script>`
   extraídos (garante que não quebrou sintaxe JS) e comparar contagem de
   `<div`/`</div>` antes/depois (garante que não desbalanceou HTML).
4. Aplicar o arquivo inteiro de uma vez no editor do GitHub — **não** via
   clipboard (o `navigator.clipboard.writeText()` trava indefinidamente
   quando chamado por automação, mesmo com a permissão do site já
   concedida — falta o "gesto de usuário" real que o Chrome exige; testado
   e confirmado que trava mesmo com `document.hasFocus()` true).
   Em vez disso, acessar direto a instância do CodeMirror 6 que o GitHub
   usa: `document.querySelector('.cm-content').cmTile.view` é a
   `EditorView`, e `view.dispatch({changes:{from:0, to:view.state.doc.length,
   insert: textoNovo}})` substitui o documento inteiro instantaneamente,
   sem precisar de clipboard nem de foco/gesto real. Depois só conferir
   que `view.state.doc.toString() === textoNovo` bate, clicar em "Commit
   changes..." e confirmar.
5. Verificar depois do commit: `curl` de novo o raw file e `diff` contra o
   arquivo local reconstruído (deve ser idêntico byte a byte), depois abrir
   o site ao vivo e checar `read_console_messages` (sem erros) + conferir
   visualmente a mudança.

**Atualização 2026-10-05**: quando a sessão do Claude tem acesso de
escrita ao repositório `efactoryltda/erp` (git push), o caminho preferido
é: clonar, editar localmente com `replace_once` + `node --check` + teste
num navegador automático (Playwright com Supabase simulado), commitar numa
branch do lote, e — depois que o dono confirmar que rodou o SQL/Edge
Functions — enviar pra `main` (conferindo antes que a `main` não andou:
`git merge-base --is-ancestor origin/main HEAD`) e checar que o deploy do
GitHub Pages terminou com sucesso.

### Gotcha importante: transferir o arquivo inteiro via base64 por chat é arriscado — prefira edição cirúrgica

Na edição do card recolhível de Perguntas (2026-09-06), a técnica de
transferir o arquivo inteiro em base64 (dividido em pedaços de ~20000
caracteres, remontados via `javascript_tool` no `window`) se mostrou
**não confiável**: mesmo quando o tamanho do pedaço batia exatamente (ex:
20000 caracteres), o *conteúdo* podia vir sutilmente corrompido (um
caractere trocado por outro em algum ponto do meio do blob) — porque
reproduzir uma string enorme e sem "sentido" (base64 não tem palavras,
só ruído) por geração de texto é propenso a erro, e um tamanho batendo não
garante que o conteúdo bate. Isso só foi pego porque cada pedaço foi
conferido com **SHA-256** contra o hash do arquivo original (`sha256sum`
local vs. `crypto.subtle.digest` no navegador) — sem essa checagem, o
arquivo teria sido commitado silenciosamente corrompido.

**Técnica corrigida, mais segura, adotada a partir daqui**: em vez de
reconstruir e transferir o arquivo inteiro, aplicar cada mudança como uma
edição cirúrgica diretamente na instância do CodeMirror do GitHub:

```js
const view = document.querySelector('.cm-content').cmTile.view;
function applyReplace(oldStr, newStr, label) {
  const text = view.state.doc.toString();
  const count = text.split(oldStr).length - 1;
  if (count !== 1) throw new Error(`[${label}] esperava 1 ocorrência, achou ${count}`);
  const idx = text.indexOf(oldStr);
  view.dispatch({changes: {from: idx, to: idx + oldStr.length, insert: newStr}});
}
```

Cada `oldStr`/`newStr` é curto (o mesmo par usado no script Python local
de `replace_once`), então o risco de erro de transcrição é muito menor, e
o próprio `count !== 1` já funciona como trava de segurança (se o texto
não bater exatamente com o que está ao vivo no editor, a função nem
tenta aplicar — falha alto e claro em vez de corromper). No final,
comparar `view.state.doc.toString()` (via SHA-256) contra o arquivo local
já verificado, garantindo bit a bit que o editor ficou idêntico ao
esperado antes de commitar. Use essa técnica cirúrgica como padrão pra
próximas edições — só cair pro "arquivo inteiro em base64" se for uma
reescrita tão grande/espalhada que não dá pra expressar como poucos pares
`oldStr`/`newStr` únicos.

**Reforço em 2026-09-06 (card de Promoções)**: pra evitar até o risco de
digitar errado um caractere acentuado/emoji dentro do próprio `oldStr`/
`newStr` na hora de montar a chamada do `javascript_tool`, os textos foram
gerados como strings **JSON-escapadas em ASCII puro** (`json.dumps(...,
ensure_ascii=True)` em Python — todo caractere não-ASCII vira `\uXXXX`),
eliminando qualquer ambiguidade de encoding na transcrição. A checagem
final por SHA-256 continua sendo a prova definitiva de que o resultado
bate exatamente com o esperado, independente de qualquer erro de digitação
no meio do processo (ou o hash bate, ou não bate — não existe meio-termo
"quase certo" que passe despercebido). **Confirmado de novo em 2026-09-23**
(correção do Faturamento do Dashboard): mesma técnica (curl do arquivo
vivo → replace único verificado em Python → payload JS ASCII → SHA-256
antes/depois/pós-commit), sem incidentes.

### Gotcha: aviso "Potential issue detected" (RLS) no SQL Editor do Supabase

Scripts que criam uma **tabela temporária** (`create temp table ... on
commit drop`, usada nos SQLs de lote pra tirar uma "foto" antes/depois e
conferir que nada mudou) disparam um aviso do Supabase dizendo que a tabela
não tem Row Level Security. É falso alarme: tabela temporária só existe
durante a execução e não é acessível pelo site. Clicar em **"Run without
RLS"** — não usar "Run and enable RLS" (modifica o script antes de rodar).

### Padrão dos SQLs de lote (adotado em 2026-10-05)

Cada SQL de alteração roda numa transação única (`begin … commit`) e
**se confere sozinho**, abortando tudo com uma mensagem "PARADO: …" se algo
não bater: (1) antes de substituir uma função existente, compara o corpo
atual (md5 sem espaços) com o esperado — se alguém mudou a função no banco
desde o histórico, para; (2) funções novas que espelham uma existente são
comparadas com a original em vários cenários; (3) mudanças que não podem
mexer no faturamento tiram uma foto dos totais antes/depois. O resultado
final do RUN mostra uma linha de conferência pro dono mandar de volta.

## Correções de 2026-10-05 (Lotes 1, 2 e 3)

Pedido do dono: 5 correções. Diagnóstico feito antes (SQL só leitura +
Edge Function temporária `ml-diagnostico` só leitura com 9 pedidos reais
das 3 contas). Tudo publicado em produção no mesmo dia.

- **Lote 1** (`sql/2026-10-05_lote1_peso_sku.sql`):
  1. **Peso com 5 casas** — `produtos.peso_kg` → `numeric(14,5)`; campo
     da tela com `step="0.00001"`.
  2. **"SKU não identificado"** — havia 1.213 itens de pedido sem produto.
     Causa principal: **pedidos que chegaram antes do produto ser
     cadastrado** (ex: TEKBOND5, FITAKINESIO, TEKBOND2 cadastrados em
     28/09) nunca eram religados; o casamento em si funcionava. Os outros
     285 itens usam **SKUs antigos que não existem mais no ERP**
     (KIT4ROLOETIQUETA200 153, ADESIVOACNE 84, ROLOETIQUET127 15,
     KIT4ETIQUETA127 8, ROLOETIQUETA200 6, KIT6ROLOETIQUETATERMICA127 6,
     KIT4ROLOETIQUETATÉRMICA127 5, 4ROLOETIQUETA200 4, KIT50CAIXAS191212 3,
     KIT25CAIXAS19X14X16 1). Correção: função `encontrar_produto_por_sku`,
     campo "SKUs antigos/alternativos (ML)" no produto, botão "Revincular
     itens sem produto" na aba Vendas (928 itens revinculáveis na hora),
     webhook usando a função nova, e regra `estoque_baixado` (revínculo não
     baixa estoque retroativo).
  3. **Perguntas não sincronizavam na Gestão de Contas** — o "Atualizar
     lista" só relia o banco. Agora chama `ml-sync-perguntas`.
- **Lote 2** (`sql/2026-10-05_lote2_filtro_pedidos.sql`):
  4. **Busca digitada com autocomplete** nos campos de produto e nos
     filtros (ver "Padrão de campo de busca com autocomplete"); filtro de
     pedidos ganhou **Produto** e **Cliente, nº do pedido ou SKU**; busca
     na tabela de Produtos (SKU, nome, SKU ML, SKUs alternativos) e no
     Saldo de estoque. Faturamento do filtro respeita os filtros novos.
- **Lote 3** (`sql/2026-10-05_lote3_valor_liquido.sql`):
  5. **Valor líquido do ML ao lado do faturamento** — colunas novas em
     `pedidos_venda`, coluna "Líquido" na lista de pedidos (tooltip com o
     detalhamento), linha "Líquido Mercado Livre" abaixo do faturamento do
     período, card "Valor líquido (Mercado Livre)" em Integrações com o
     botão de backfill. Faturamento intacto (conferido pelo SQL).

## Contas a receber (Lote 4 — 2026-10-05/06)

Aba **Contas a receber** (menu, logo abaixo de Vendas). Visão SEPARADA do
faturamento: o faturamento continua sendo `pedidos_venda.valor_total`.

- **Tabela `lancamentos_financeiros`** (`sql/2026-10-06_lote4_contas_receber.sql`):
  uma linha por **pagamento do ML** (origem `ml`, chave `ml_payment_id`), por
  **pedido do PDV/loja** (origem `pedido`, criada pelo trigger
  `trg_lancamento_pedido`) ou **lançamento manual** (origem `manual`:
  venda / aporte / outros, custo opcional). Campos separados pra evoluir pra
  DRE/contas a pagar: `natureza` (receber|pagar), bruto, tarifa, frete (já
  sem o que o comprador pagou), taxas, outros_ajustes, reembolsado, líquido,
  imposto (vazio por enquanto), custo_manual, `dados_ml` (jsonb de auditoria).
  RLS: só `authenticated` lê; pelo site só cria/edita/apaga lançamento manual
  e muda a data de pedido do PDV; linhas do ML só a Edge Function grava.
- **Data de liberação = a que o Mercado Pago informa** (`money_release_date`),
  sem calcular prazo. Enquanto pendente, o ML mostra ~28 dias, mas libera
  ANTES (logo depois da entrega) — por isso a sincronização reatualiza.
  Na tela aparece como "previsão ML". Parcelado: o ML libera de uma vez
  (`money_release_schema` sempre vazio — validado em 05/10).
- **Custo** (`vw_custo_unitario`): ficha técnica completa → custo da ficha
  (kit = soma dos componentes, todos os níveis, via `vw_custo_ficha`); ficha
  com componente sem custo → SEM CUSTO; sem ficha → `custo_atual` se > 0.
  Era calculado AO VIVO; desde o Lote 21 (25/12/2026) o custo é CONGELADO na venda e a origem do custo é
  explícita por produto — ver seção "Lote 21".
  Venda sem custo: aviso na tela e fica fora do lucro, mas soma no valor a
  receber. Lucro = líquido − custo (sem imposto). Pedido com 2+ pagamentos:
  custo dividido pelo bruto de cada pagamento. Aporte/outros: fora do lucro.
- **Status**: `a_receber`, `recebido`, `aguardando` (pagamento pendente),
  `estornado`. Pedido cancelado no ML conta como estornado mesmo antes de o MP
  estornar (Lote 4d, `sql/2026-10-06_lote4d_cancelado_estornado.sql`).
  PDV/manual: vira "recebido" quando passa a data.
- **Funções** (somam tudo no banco): `contas_receber_base` (base única de
  filtros), `contas_receber_listar` (paginada), `contas_receber_resumo`
  (cards), `contas_receber_mensal` (gráfico por mês de liberação × canal ×
  natureza). Filtros: período (`p_inicio`/`p_fim`), meses soltos (`p_meses`,
  Lote 4c), canais, status, texto.
- **Edge Function `ml-sync-receber`**: fila do banco (`receber_fila_sync`:
  vendas novas + não liberadas + liberadas há ≤30 dias, relidas a cada 6h),
  lê pedido + pagamentos no MP, grava as linhas, atualiza as colunas de
  líquido do Lote 3 com a MESMA conta e **registra cancelamento do ML**
  (`registrar_cancelamento_ml`): tira do faturamento; o estoque só volta se
  saiu do físico, o envio nunca saiu e o cancelamento é recente (≤3 dias);
  Full nunca (a sync do Full corrige). Agendada a cada 15 min (`sync-receber`,
  `sql/2026-10-06_lote4b_cron_receber.sql`, 40 vendas por rodada). Ao abrir a
  aba: 1 rodada leve; botão "Atualizar do Mercado Livre": até 5 rodadas.
- **Fórmula do líquido (corrigida no Lote 4, vale também pro Lote 3)**:
  frete do vendedor = cobrança de frete − `shipping_amount` (parte paga pelo
  comprador); taxas = taxas − créditos do comprador (ex: `financing_transfer`);
  líquido = `net_received_amount` − reembolsado + cobranças devolvidas. O MP
  NÃO atualiza o `net_received_amount` depois de reembolso.
- **`ml-webhook`**: pedido que já chega cancelado entra como cancelado e sem
  baixa de estoque; aviso de cancelamento de pedido existente →
  `registrar_cancelamento_ml`.
- **Backfill** rodado em 2026-10-06: 2.323 pedidos ML → 2.353 lançamentos;
  **119 vendas canceladas saíram do faturamento** (estoque não mexido).
- **Tela**: filtros (presets de período, meses soltos com busca digitada,
  canais e status em seleção múltipla com digitação, busca por texto), 4 cards
  (a receber, recebido, lucro, vendas sem custo), gráfico de barras
  empilhadas em SVG próprio (cor fixa por canal: Físico amarelo, ML 1 azul,
  ML 2 laranja, ML 3 verde-água, Loja online rosa, Outros violeta), tooltip,
  "Ver como tabela", checkbox "Lucro líquido", lista paginada com tooltip do
  detalhamento, lançamento manual e mudança de data de pedido do PDV.
  O layout de celular (abaixo de 760px o menu vira uma barra no topo) vale
  pro ERP todo.
- **Conferido em 06/10**: 23 de 26 pagamentos lidos ao vivo no MP batem
  centavo a centavo (dos 3 restantes: 1 cancelada já tratada pelo 4d e 2 com
  data mudada pelo ML ainda não relida); soma do gráfico = total do resumo;
  bruto dos lançamentos ML = faturamento ML (exceto 2 chargebacks, R$ 43,24);
  consultas em 160–350 ms com 2.369 lançamentos.

## Consumo próprio (Lote 5 — 2026-10-06)

Card **"Consumo próprio"** na aba Vendas (logo abaixo de "Registrar pedido").
Produto usado pela própria empresa — **não é venda**: não cria pedido, não
entra em faturamento, contas a receber nem lucro.
- Campos: produto (qualquer produto ATIVO, acabado ou matéria-prima — campo de
  texto com autocomplete), quantidade, data (padrão hoje, Brasília),
  observação. Mostra de qual estoque sai, o saldo atual e o saldo depois
  (avisa se vai ficar negativo — **saldo negativo é permitido**, decisão do dono).
- Estoque: produto acabado → **Físico**; matéria-prima → **Matéria-prima**
  (onde ela fica guardada). Nunca Full.
- Banco (`sql/2026-10-06_lote5a_consumo_proprio_tipo.sql` +
  `sql/2026-10-06_lote5b_consumo_proprio.sql`): tipo de movimentação novo
  `consumo_proprio`; colunas novas em `movimentacoes_estoque`:
  `custo_unitario` (custo do momento, via `vw_custo_unitario` — pra DRE),
  `usuario_email` (quem registrou), `data_referencia` (data informada).
  Funções `registrar_consumo_proprio` (baixa + movimentação numa operação só,
  sem risco de clique duplo errar o saldo), `desfazer_consumo_proprio`
  (devolve ao mesmo estoque com movimentação `referencia_tipo =
  'estorno_consumo_proprio'`; não deixa desfazer duas vezes; nada é apagado)
  e `listar_consumo_proprio` (últimos 30, com "desfeito"). Só `authenticated`.
- Kit consumido baixa o kit (não os componentes), igual venda.

## Produção em etapas (Lote 6 — 2026-10-06)

Ex: **Chapa → Chapa Cortada → Caixa** (rendimento 1:1 hoje; tamanhos que passam
por isso: 24x15x10, 19x12x12 — a automontável não —, 29x14x16). Os
**cadastros (chapas, cortadas, fichas) ficam com a equipe**; o sistema só foi
preparado (`sql/2026-10-06_lote6_producao_em_etapas.sql`).
- **Ficha técnica**: "Produto feito" aceita qualquer produto ativo, inclusive
  matéria-prima feita aqui (Chapa Cortada ← Chapa; Caixa ← Chapa Cortada).
  Trigger `trg_ficha_bloquear_ciclo` impede ficha em ciclo (A usa B que usa A).
- **Produção**: lista qualquer produto ativo com ficha. Destino automático pelo
  tipo — matéria-prima → estoque **Matéria-prima** (único destino, travado);
  produto acabado → Físico ou Full. Modo "Direto da matéria-prima" desce a ficha
  até a chapa (cortar e colar de uma vez, sem estoque intermediário).
- **Proteção de custo** em `concluir_ordem_producao`: se algum componente
  consumido tiver custo 0, a produção acontece mas o custo médio do produto
  feito NÃO muda (custo zero não contamina). A tela avisa antes de concluir.
  A função foi alterada só em 5 trechos (via replace verificado no próprio SQL);
  **ela está gravada no banco com quebra de linha Windows (\r\n)** — lembrar
  disso em alterações futuras por replace.
- **Atenção (custos)**: todas as chapas estão com custo 0. A Caixa D6 já está
  ligada à Chapa Cortada 24x15x10 → hoje D6 e Kit 4 Rolos 200 aparecem "sem
  custo". **Antes de ligar Caixa D3/D7 às cortadas, cadastrar o custo das
  chapas** (OC ou cadastro), senão Kit 6 Rolo 127 / Kit 6 Rolo 200 / Kit 8 Rolo
  200 também perdem o custo no lucro do contas a receber.

## Condição de pagamento (Lote 7 — 2026-10-06)

Venda da **Loja Física** escolhe a condição de pagamento e gera as parcelas
direto no Contas a receber (`sql/2026-10-06_lote7_condicao_pagamento.sql`).
Decisões do dono: baixa **manual** com alerta de vencida; forma de pagamento
**opcional** (padrão = última usada, guardada no navegador); dias **corridos**
a partir da data da venda, sem ajuste de dia útil.
- Tabela `condicoes_pagamento` (`nome` único, `parcelas` jsonb
  `[{pct, dias}]` somando 100%, `ativo`, `ordem`). Iniciais: À vista, 30 dias,
  30/60, 30/60/90, Entrada 30% + 30 dias. Tela "Gerenciar condições" no PDV
  (criar / desativar / reativar). Opção "Personalizada…" no PDV pra montar na
  hora.
- PDV: bloco "Pagamento" só aparece em Loja Física; padrão À vista; prévia
  das parcelas com data e valor **editáveis** (centavos que sobram vão pra
  última; não deixa registrar se a soma ≠ total do pedido). Grava com
  `criar_pedido_venda_parcelado(...9 params do criar_pedido_venda, p_parcelas
  [{valor, vencimento}], p_forma_pagamento, p_condicao)` — tudo numa
  transação. Outros canais continuam em `criar_pedido_venda`.
- `lancamentos_financeiros` ganhou `parcela_num`, `parcela_total`,
  `recebido_em`, `forma_pagamento`; `pedidos_venda` ganhou
  `condicao_pagamento`, `forma_pagamento`. Índice único agora é
  (`pedido_id`, `parcela_num`) para `origem = 'pedido'`. As 26 vendas físicas
  antigas viraram parcela 1/1 recebida.
- Parcela com vencimento no dia da venda já nasce **recebida**; as futuras
  ficam **a receber** até o botão **Recebi** (individual ou em lote com
  checkbox) → `baixar_parcelas(ids, data, forma)`; `desfazer_baixa_parcela(id)`
  desfaz. Para `origem = 'pedido'` o status vem do lançamento (não vira
  "recebido" sozinho pela data).
- **Vencida** = parcela do PDV em aberto com vencimento antes de hoje
  (Brasília). Faixa vermelha no topo do Contas a receber (todas as vencidas,
  qualquer filtro) com "Ver vencidas"; status "Vencidas (venda física)" no
  filtro; resumo traz `qtd_vencido` / `valor_vencido`.
- Trigger `sync_lancamento_pedido`: cancelar pedido → parcelas em aberto
  estornadas, recebidas ganham aviso "verificar devolução"; mudar o valor do
  pedido → parcela única acompanha, várias parcelas redistribuem só as em
  aberto.
- Conferido no SQL: contas a receber (resumo e gráfico) idênticos antes/depois;
  faturamento e estoque intactos; teste completo (30/70, soma errada recusada,
  vencida, baixa, baixa dupla, desfazer, mudança de valor, cancelamento) dentro
  de transação desfeita.

## Estorno de OP (Lote 8 — 2026-10-08)

Desfaz uma OP concluída sem apagar nada
(`sql/2026-10-08_lote8a_estorno_op_tipos.sql` + `sql/2026-10-08_lote8b_estorno_op.sql`).
Motivo: excluir OP concluída deixava as movimentações órfãs (estoque errado —
caso das 227 caixas 30x12,3x8 em 08/10).
- **Regras do dono**: estorno sempre **total**; OP vira status `estornada`
  (guarda `estornada_em`, `estornada_por`, `estornada_por_email`,
  `observacao_estorno` — observação opcional); OP já excluída não tem estorno;
  movimentos do estorno = `tipo_movimento 'estorno_op'`, `referencia_tipo
  'ordem_producao'`, `referencia_id` = OP.
- **Como reverte**: lê as movimentações `producao_consumo`/`producao_entrada`
  daquela OP e faz o contrário no **mesmo produto e local** (não recalcula
  pela ficha — funciona com modo direto/da matéria-prima, destino Físico/Full/
  Matéria-prima e ficha alterada depois).
- **Bloqueio**: se algo que precisa SAIR (normalmente o produto feito) não tem
  saldo suficiente naquele local, bloqueia e diz quanto falta e onde mais o
  produto está (ex: transferido pro Full → transferir de volta antes).
  Componentes que voltam nunca bloqueiam.
- **Custo: o estorno NÃO mexe em custo** — regra do dono (Lote 20, 25/12/2026): estorno de OP mexe só em
  quantidades. Substitui a decisão antiga ("opção 2", desfazer o efeito no custo médio). Ver seção "Lote 20".
- **Travas** (trigger `trg_ordens_producao_proteger`): OP `concluida`/
  `estornada` **não pode ser excluída**; status de OP concluída/estornada não
  muda "na mão" (só `estornar_ordem_producao`, via flag de sessão
  `erp.op_estorno`). Efeito colateral aceito: produto com OP estornada não pode
  mais ser excluído (`excluir_produto` bloqueia por existir OP).
- **Tela Produção**: botão **Estornar** só em OP concluída → janela com prévia
  (volta / sai, saldo antes→depois, aviso de que o custo não muda, bloqueios) + observação
  opcional; badge roxo "estornada" com data/usuário/observação; botão Excluir
  some em OP concluída/estornada. Textos no bloco `TEXTOS` (`BTN_ESTORNAR_OP`,
  `ESTORNO_OP_*`).
- Funções `security definer`, liberadas só pra `authenticated`.

## Canal e modalidade de envio + varredura de pedidos (Lote 9 — 2026-10-29)

- **Coluna nova `pedidos_venda.modalidade_envio`**: `full`, `flex`, `coleta`,
  `agencia`, `envio_proprio` ou `balcao` (`sql/2026-10-29_lote9_modalidade_envio.sql`).
  - Pedido novo do ML: o `ml-webhook` grava a partir do `logistic_type` do envio
    (fulfillment→full, self_service→flex, cross_docking→coleta,
    drop_off/xd_drop_off→agencia, resto→envio_proprio).
  - Quem não informa (PDV, loja online): gatilho `trg_preencher_modalidade_envio`
    preenche (local Full→full, loja física→balcao, resto→envio_proprio).
  - Histórico NÃO foi consultado no ML (decisão do JG): ML com baixa no Full→full,
    ML com baixa no físico→envio_proprio, loja física→balcao.
- **Funções `_v3`** (`filtrar_pedidos_venda_v3`, `listar_pedidos_filtro_ids_v3`,
  `resumo_vendas_filtro_v3`, `resumo_liquido_filtro_v3`): iguais às v2 + `p_modalidade`.
  Sem modalidade, conferidas iguais às anteriores.
- **Tela**: tag de canal (selo da marca + dono da conta: ML · E-Factory / JG /
  Gustavo, Shopee, Loja física, Loja online) e tag de envio na lista de Vendas
  (coluna "Envio") e no Dashboard; filtro "Envio" em Vendas. Nomes/ícones nos
  dicionários `CANAL_TAG`, `ENVIO_LABEL`, `ENVIO_DICA` no topo do `index.html`.
  Contas: Conta 1 = E-Factory, Conta 2 = JG, Conta 3 = Gustavo (rótulos renomeados
  em toda a tela). Shopee já tem rótulo/cor, mas o canal `shopee` ainda NÃO existe
  no enum `canal_venda` (entra junto com a integração Shopee).
- **Edge Function `ml-sync-pedidos`** + pg_cron `sync-pedidos-ml`
  (minutos 7/22/37/52): rede de segurança do webhook. Olha os pedidos
  atualizados nas últimas 3h das 3 contas e reenvia ao `ml-webhook` só os que
  faltam no ERP ou foram cancelados no ML e seguem confirmados. Não grava nada
  direto. `?horas=N` (até 72) e `?simular=1` (só lista). No 1º teste achou 1
  pedido da conta JG que o webhook tinha perdido (cancelado de agosto).
- **Lote 9b (layout, 2026-10-29)**: a tela de Vendas usa até 1680px de largura
  (`#main:has(#view-vendas.active)`), a tabela de pedidos (`#tabela-pedidos-lista`)
  não rola de lado: Total/Líquido numa linha, cliente longo com reticências,
  Cancelar/Excluir como botões discretos (`button.acao-linha`) na mesma coluna;
  até 1400px os botões empilham. Testado em 1920, 1568, 1366 e 1280px.

## Integração Shopee — base no banco (Lote 10a — 2026-10-30)

- Decisões do JG: 1 loja Shopee (canal único `shopee` no enum `canal_venda`);
  SKUs dos anúncios iguais aos do ML / SKU interno; ERP NÃO envia estoque pra
  Shopee por enquanto; NF emitida no emissor gratuito da Shopee (o ERP só mostra
  "NF pendente" e um botão que abre o pedido na Central do Vendedor — "opção 1").
- `integracoes_shopee` (shop_id, tokens, validades; RLS sem política) + RPC
  `listar_integracoes_shopee()` (sem tokens) pra tela.
- `pedidos_venda.shopee_order_sn` (único) e `shopee_status`; `pedido_itens.shopee_item_id/shopee_model_id`.
- **Gatilho `trg_lancamento_pedido` agora tem `WHEN (new.shopee_order_sn is null)`**:
  pedido Shopee não gera o lançamento "à vista recebido" automático (o dinheiro
  sai da Shopee depois; será lançado pela integração, como no ML).
- `lancamentos_financeiros`: canal aceita `shopee`, origem aceita `shopee`.
- Ainda falta (depende das chaves do app Shopee): Edge Functions
  `shopee-oauth-callback`, `shopee-webhook`, `shopee-sync-pedidos`, tela de conexão.
  API Brasil: host `https://openplatform.shopee.com.br`; access_token 4h,
  refresh_token 30 dias, autorização da loja até 365 dias, Partner Key 180 dias.

## Integração Shopee — plano combinado (2026-10-22 a 2026-10-30)

**Fase 2 no ar (Lote 16 — 2026-11-19): taxas, líquido e Contas a receber.**
- Fórmula conferida em pedidos reais (`/api/v2/payment/get_escrow_detail`,
  campo `order_income`): **repasse = preço de venda − commission_fee − service_fee
  − shipping_seller_protection_fee_amount (R$ 0,49) − order_ams_commission_fee
  (afiliados, quando houver)**. Usar as taxas CHEIAS (não as `net_*`).
- Armadilhas vistas: `credit_card_transaction_fee` é paga pelo COMPRADOR (igual a
  `buyer_transaction_fee`) — não é custo do vendedor; `final_shipping_fee` vem
  negativo mesmo quando comprador/Shopee pagaram o frete — por isso o frete do
  vendedor só conta a parte que de fato saiu do repasse (resíduo limitado ao frete).
- SQL `sql/2026-11-19_lote16_shopee_liquido.sql`: índice único
  `uq_lanc_shopee_pedido (pedido_id) where origem='shopee'`; RPC
  `registrar_liquido_shopee(p_pedido_id, p_dados)` (service_role; grava colunas de
  líquido do pedido + 1 lançamento `origem/canal 'shopee'`, mesma convenção do ML:
  líquido = bruto − tarifa − frete − taxas − outros − reembolsado; respeita data
  editada à mão); RPC `fila_liquido_shopee(limite)` (sem lançamento, aguardando, ou
  cancelado ainda não estornado); `resumo_liquido_filtro_v3/v4` passam a contar
  Shopee em "ainda sem líquido".
- Edge Function `shopee-sync-liquido` (`?ver=<sn>`, `?simular=1`, `?limite=N`):
  data de liberação vem de `get_escrow_list` (últimos 60 dias). Liberado →
  `recebido` na data da Shopee; não liberado → `aguardando` (sem data); cancelado →
  `estornado` (reembolsado = bruto, líquido 0). pg_cron **`sync-liquido-shopee`
  no minuto 41 de cada hora** (limite 60).
- Backfill 19/11: 81 pedidos, bruto R$ 5.037,80 − tarifas R$ 1.378,09 − taxas
  R$ 48,12 = **líquido R$ 3.611,59** (51 recebidos R$ 2.263,86; 29 aguardando
  R$ 1.347,73; 1 estornado). Fechou centavo a centavo com o repasse da Shopee.
- Tela: Shopee entrou no filtro/gráfico de Contas a receber (`CR_CANAIS`);
  tooltips de líquido com rótulos da Shopee; tag "após entrega" nos aguardando.
- **Lote 16b (28/11)**: o `dashboard_gerencial` (Lote 13, feito antes da fase 2)
  tratava Shopee como "sem líquido" — aviso "pedidos sem valor líquido" e lucro
  Shopee zerado. Corrigido (`sql/2026-11-28_lote16b_dashboard_liquido_shopee.sql`):
  Shopee usa a mesma regra do ML. Nov/2026: Shopee R$ 5.621,30 → líquido
  R$ 4.045,90. ML/físico conferidos iguais antes/depois.
- Pendente (dono): SKU **KIT8ROLO127** chegou da Shopee e não existe no ERP
  (só KIT8ROLO200) — 3 pedidos sem produto/custo em 26–27/11.

**Status (2026-11-09): LOJA REAL NO AR.** Go Live aprovado (Live Partner_id
2051877; **Live Key vence em 03/05/2027** — gerar outra no Console antes disso e
atualizar `SHOPEE_PARTNER_KEY`). Loja "E-Factory Group" (shop_id 1677860524)
conectada em 09/11, autorização até 09/11/2027. Push ligado (`order_status_push`,
código 3, área Brazil; chave do push em `SHOPEE_PUSH_KEY`). O webhook responde
na hora (limite de 3 s da Shopee) e processa em segundo plano.
- **Lote 10e/10f** (`sql/2026-11-09_*`): trava `integracoes_shopee.importacao_liberada`
  (pedido real só grava com true) e `baixa_estoque_desde` (pedido criado antes
  disso entra SEM baixa: "Venda anterior à integração"). Liberado em 09/11 20:56.
  Histórico importado: **50 pedidos (20/10 a 09/11), R$ 3.114,80**, todos sem
  baixa de estoque (a equipe nunca registrava a Shopee no ERP — decisão do dono).
- SKUs da Shopee com "S" (KIT4ROLOS200, KIT6ROLOS200, KIT4ROLOS127, KIT6ROLOS127)
  viraram SKU alternativo dos produtos sem "S". Produto novo **Kit 2 Fita Kinesio**
  (`FITAKINESIO-K2`, ficha = 2 × FITAKINESIO, custo 2 × fita).
- Transportadoras vistas: "Shopee Xpress" e "Retirada pelo Comprador";
  `fulfillment_flag` = fulfilled_by_local_seller (todos "Envio próprio" por ora).
  Nenhum pedido veio com INVOICE_PENDING nos 15 dias.
- **Cuidado**: excluir um pedido Shopee no ERP não impede que a busca automática o
  traga de volta se ele mudar na Shopee nas últimas 3 h (aconteceu com o pedido de
  teste do sandbox). Para tirar uma venda, prefira cancelar.

**Status (2026-11-02)**: fase 1 construída e no ar (Lotes 10a/10b/10c).
Conta de desenvolvedor aprovada, app "Seller In House System" criado, chaves de
teste nos Secrets, **loja sandbox conectada** (shop_id 228007809) e testada:
assinatura aceita, `get_order_list` ok, renovação do token ok. Go Live pedido
(aguardando aprovação → chaves `SHOPEE_PARTNER_ID/KEY` → reconectar com a loja
real pelo botão "Conectar Shopee", que substitui a conexão sandbox; cadastrar a
URL de Push `.../functions/v1/shopee-webhook` no app). Ainda não testado com
pedido real: mapeamento de modalidade de envio Shopee (hoje só Full; resto vira
"Envio próprio") e o link exato da Central do Vendedor por pedido.

**Construído (Lote 10b/10c)**
- `importar_pedido_shopee(p_pedido, p_itens, p_baixar_estoque)` — pedido +
  itens + baixa do físico numa transação; order_sn repetido não duplica.
  `registrar_cancelamento_shopee(p_pedido_id, p_devolver_estoque)`. Só service_role.
- Edge Functions (Verify JWT off; código em `supabase/functions/shopee/`, módulo
  comum `shopee.ts` enviado junto em cada deploy): `shopee-auth` (monta o link
  assinado e redireciona; `?ambiente=sandbox`), `shopee-oauth-callback` (troca o
  code, grava tokens + nome/validade da loja, volta pro ERP com
  `?shopee=conectado|erro`), `shopee-webhook` (aviso code 3 → relê o pedido na
  API e aplica; assinatura só é logada), `shopee-sync-pedidos` (`?horas`,
  `?simular=1`; pg_cron `sync-pedidos-shopee` nos minutos 4/19/34/49, janela 3h).
- Regras: UNPAID não entra; cancelado sem pagamento não entra; pago entra e
  baixa do físico; Full Shopee entra sem baixa; cancelado depois devolve o
  estoque se `pickup_done_time` vazio. Sandbox: número "SANDBOX-…", sem baixa.
- Tela: cartão Shopee em Integrações; filtro Shopee; nº do pedido sob o cliente;
  coluna NF-e (do Lote 11) mostra, para Shopee, "NF pendente" + "Emitir na
  Shopee ↗" quando `shopee_status = INVOICE_PENDING`, senão "pela Shopee".

**Decisões do dono**
- 1 loja Shopee → canal único `shopee` (tag "S · Shopee", cor vermelha).
- SKUs dos anúncios Shopee = SKUs do ML / SKU interno → casamento pelo
  `encontrar_produto_por_sku` (sem tabela de anúncios Shopee por enquanto).
- ERP **não** atualiza estoque na Shopee por enquanto (fase opcional futura).
- Pedido pago baixa do estoque **físico**. Full da Shopee ainda não existe pra
  eles; quando existir: local `full_shopee` + sync diário (fase 4).
- **Nota fiscal — "opção 1"**: a equipe emite a NF-e no **emissor gratuito da
  Shopee** (Central do Vendedor), não no ERP. A API da Shopee NÃO tem comando
  para "emitir pelo emissor da Shopee" (só `upload_invoice_doc`, para quem emite
  fora). Então o ERP mostra a tag **"NF pendente"** no pedido Shopee + botão que
  abre o pedido na Central do Vendedor; depois lê de volta o número da nota
  (`invoice_data` do `get_order_detail` — confirmar campos no sandbox).
  Emitir pelo ERP (módulo NF) e subir o XML fica como opção futura; exigiria
  dados completos do comprador (IP fixo) e respeitar a espera de ~5 min após a
  emissão (a Shopee valida a chave na SERPRO). Contexto: antes de 22/10 as
  vendas da Shopee saíam sem NF; o dono foi orientado a falar com o contador
  sobre o passado; desde então a equipe emite pela Shopee.

**Fatos da API (Shopee Open Platform v2, Brasil)**
- Host Brasil: `https://openplatform.shopee.com.br` (sandbox:
  `https://openplatform.sandbox.test-stable.shopee.sg` ou
  `https://partner.test-stable.shopeemobile.com`, com chaves de teste).
- Assinatura: HMAC-SHA256 com a Partner Key sobre
  `partner_id + path + timestamp (+ access_token + shop_id)`; timestamp vale 5 min.
- Tokens: `code` vale 10 min (uso único); access_token **4 h**; refresh_token
  **30 dias**; autorização da loja até **365 dias** (escolhida pela loja);
  Partner Key vale **180 dias** (reset no Console, transição de até 72 h, não
  derruba autorizações) → ERP deve alertar vencimentos.
- Categoria do app define as permissões e não muda depois: **"Seller In
  House System"** (vendedor integrando a própria loja).
- Dados do comprador vêm **mascarados** sem IP Whitelist (e em alguns status
  mesmo com). Para vendas/estoque/taxas isso basta; IP Whitelist desligado.
- Pedidos: `get_order_list` (por `update_time`, cursor) + `get_order_detail`
  (`response_optional_fields`); status: UNPAID, READY_TO_SHIP, PROCESSED,
  SHIPPED, COMPLETED, IN_CANCEL, CANCELLED, INVOICE_PENDING (+ TO_RETURN).
- Taxas/líquido: `payment.get_escrow_detail` → `order_income` (escrow_amount,
  commission_fee, service_fee, seller_transaction_fee, actual_shipping_fee,
  shopee_shipping_rebate, vouchers...).
- Push (webhook): configurado no app (URL de callback + eventos); a função
  responde 2xx com corpo vazio e valida a assinatura.
- Full Shopee (FBS): pedido traz indicação de atendido pela Shopee; notas FBS
  em lote via `generate_fbs_invoices` / `get_fbs_invoices_result`.

**Arquitetura (mesmo padrão do ML)**
- Edge Functions (Verify JWT desligado): `shopee-oauth-callback` (grava em
  `integracoes_shopee`), `shopee-webhook` (aviso de status → importa/atualiza),
  `shopee-sync-pedidos` (pg_cron 15 min, rede de segurança, igual ao
  `ml-sync-pedidos`), `shopee-refresh-tokens` (renova antes de vencer),
  depois `shopee-sync-liquido` (escrow → colunas de líquido + lançamentos
  `origem = 'shopee'`).
- Ciclo: UNPAID não entra (ou entra sem baixa); pago (READY_TO_SHIP /
  INVOICE_PENDING) entra e baixa do físico; CANCELLED antes do despacho devolve
  ao físico; devoluções numa fase posterior.
- Lembrete: o gatilho `trg_lancamento_pedido` ignora pedidos Shopee (Lote 10a)
  — o lançamento em Contas a receber virá do escrow, não do gatilho.

**Fases**
0. Dono: cadastro (Registered Business Seller) + app + chaves (passo a passo
   entregue em 30/10: open.shopee.com → Console → Brazil → Shopee Seller →
   Registered Business Seller → dados da empresa → app "Seller In House System",
   Redirect URL Domain `https://jrkuzyhobgzhjjyblmed.supabase.co` → secrets
   `SHOPEE_TEST_PARTNER_ID/KEY` → Go Live (URL do ERP, usuário de teste criado
   só pra revisão e apagado depois, print da tela de Vendas) → secrets
   `SHOPEE_PARTNER_ID/KEY` → URL de Push → "Conectar Shopee" em Integrações,
   autorização de 365 dias).
1. Conexão, importação de pedidos, baixa do físico, cancelamentos, tag
   "NF pendente" + botão para a Central do Vendedor.
2. Taxas, líquido e Contas a receber.
3. Full Shopee.
4. Opcionais: enviar estoque físico pra Shopee, etiquetas, devoluções, Ads.

## Credenciais e onde ficam

- **Supabase URL + chave anon/publishable**: embutidas no `index.html`
  (são públicas por design, só permitem o que as regras do banco liberam).
- **Client ID do app Mercado Livre**: também no `index.html` (não é
  secreto).
- **Client Secret do Mercado Livre**: guardado em Supabase → Edge Functions
  → Secrets (`ML_CLIENT_SECRET`), nunca no front-end.
- **Chave da Claude API (Anthropic)**: guardada em Supabase → Edge
  Functions → Secrets (`ANTHROPIC_API_KEY`), mesmo padrão do
  `ML_CLIENT_SECRET` — nunca no front-end, nunca colada no chat com o
  Claude. Usada só pela Edge Function `ml-analise-ia`.
- **Shopee (quando o app existir)**: Supabase → Edge Functions → Secrets:
  `SHOPEE_TEST_PARTNER_ID` / `SHOPEE_TEST_PARTNER_KEY` (sandbox) e
  `SHOPEE_PARTNER_ID` / `SHOPEE_PARTNER_KEY` (produção). Partner Key nunca no
  chat nem no repositório; tokens da loja ficam em `integracoes_shopee`
  (sem acesso pelo site).
- **Permissões do app Mercado Livre habilitadas**: Métricas do negócio
  (leitura), Venda e envios de um produto (leitura e escrita), Orders_v2 +
  Stock-Locations + Shipments + Fbm Stock Operations (tópicos/webhooks).
  Publicação e sincronização também precisou ser habilitada (mesmo só pra
  leitura) pra sincronização de Full funcionar (consulta de `/items`
  também exige esse escopo). **Pendente de habilitar**: "Promoções, cupons
  e descontos" (necessária pra `ml-sync-promocoes` — ver Pendências).
  **Importante**: sempre que uma permissão nova for habilitada aqui, as 3
  contas precisam ser reconectadas na aba Integrações pra token novo pegar
  o escopo novo (ver gotcha acima). O token atual das 3 contas **já
  consegue ler pagamentos do Mercado Pago** (`/v1/payments/{id}`), usado
  pelo valor líquido — confirmado em 2026-10-05.

## Módulos construídos (status)

- ✅ Dashboard (faturamento, estoque baixo, vendas por canal) — faturamento
  via RPC `dashboard_faturamento` (sem risco de teto de linhas), SQL
  rodado e confirmado pelo dono
- ✅ Produtos (CRUD completo, com edição; peso com 5 casas; SKUs
  alternativos; busca na lista — 2026-10-05)
- ✅ Ficha Técnica (BOM)
- ✅ Estoque (saldo, movimentação manual, transferência entre locais,
  exclusão; busca no saldo — 2026-10-05)
- ✅ Compras / Ordem de Compra (no ar desde 2026-09-28)
- ✅ Produção (ordens, conclusão com baixa automática)
- ✅ Vendas (manual + importação automática via webhook ML; filtros por
  produto e texto; revínculo de itens sem produto; coluna e total de
  valor líquido do ML — 2026-10-05; tags de canal e envio, filtro "Envio",
  varredura de pedidos perdidos a cada 15 min e tabela sem rolagem lateral —
  2026-10-29)
- 🟡 Integração Shopee — banco pronto (Lote 10a, 2026-10-30); Edge Functions
  e tela aguardando as chaves do app (ver "Integração Shopee — plano combinado")
- ✅ Integrações ML (OAuth das 3 contas com renovação automática de token,
  sincronização de estoque Full automática via pg_cron diário + botão
  manual, sincronização de métricas de campanhas de Mercado Ads também
  automática via pg_cron diário + botão manual, sincronização de perguntas
  em aberto automática via pg_cron diário + botão manual; backfill do
  valor líquido — 2026-10-05)
- ✅ Gestão de Contas (aba criada em 2026-09-06): card recolhível de
  Perguntas em aberto das 3 contas, com resposta direto pelo ERP enviada
  pro Mercado Livre e feedback de sucesso/erro na hora — confirmado
  funcionando de ponta a ponta pelo dono
- 🟡 Gestão de Contas — Promoções ativas e vencendo (front-end pronto e no
  ar desde 2026-09-06; falta deployar a tabela + Edge Function +
  agendamento no Supabase, e habilitar/reconectar a permissão nova no
  Mercado Livre — ver Pendências)
- 🟡 Gestão de Contas — Métricas de Anúncios + Gestor de Contas (IA)
  (front-end pronto e no ar desde 2026-09-06; falta deployar as 2 tabelas
  + 2 Edge Functions + 3 agendamentos no Supabase, e criar/configurar a
  chave da Claude API — ver Pendências). Bug do bloco "Anúncios" sempre
  vazio (qualquer período) corrigido no código-fonte em `ml-analise-ia.ts`
  — só será testável depois do deploy inicial da função.
- ✅ Segurança básica: RLS + proteção de exclusão de produto por digitação
  de SKU
- ✅ Textos configuráveis: bloco único "PERSONALIZAÇÃO" no topo do
  `index.html` com nomes de conta, menu, e ~75 rótulos/títulos/botões

## Ainda não construído / Fase 2

- ✅ Contas a receber (2026-10-06) — ❌ contas a pagar (estrutura pronta: `natureza = 'pagar'`)
- ❌ Fluxo de caixa
- ❌ Integração fiscal com o Tiny (emissão de NF-e a partir do pedido)
- ❌ Login/permissões por usuário (hoje é acesso livre pra quem tem o link)
- ❌ Cadastro de clientes de verdade (tabela `clientes` existe mas não é
  usada — pedido guarda só nome em texto solto)
- 🟡 Revisão de itens de pedido sem produto — desde 2026-10-05 existe o
  botão "Revincular itens sem produto" + campo de SKUs alternativos; ainda
  não há uma tela dedicada listando só os itens pendentes.
- 🟡 Valor líquido no Dashboard — hoje aparece na aba Vendas e em Contas a receber.
- 🟡 Chat interativo com o Gestor de Contas (IA) — cogitado, decidido
  explicitamente que NÃO entra nesta versão (só o relatório automático
  por enquanto); pode ser um passo futuro

## Pendências específicas em aberto no momento

- **Nova (2026-10-30): Shopee** — dono fazendo o cadastro na Shopee Open
  Platform; quando as chaves de teste estiverem nos secrets do Supabase,
  construir a fase 1 (ver "Integração Shopee — plano combinado").
- **Nova (2026-10-29): Flex/Coleta/Agência** só são identificados em pedidos
  novos do ML; os 702 antigos sem detalhe ficaram como "Envio próprio"
  (decisão do dono: não consultar o histórico no ML).

- **Nova (2026-10-08): movimentações órfãs de OPs excluídas antes do Lote 8**
  — além das 227 caixas 30x12,3x8 (já corrigidas à mão em 08/10), há 3 OPs
  excluídas com movimentos ainda contando: 22/09 (+100 Rolo 200), 01/10 duas
  OPs (cada uma −1 Resma 10k, −50 Tubete, +50 Rolo 200). Rolo e Resma tiveram
  contagem/ajuste depois; **Tubete não** — saldo pode estar 100 abaixo do real.
  Conferir contagem de Tubete.
- **Nova (2026-10-06): 2 chargebacks** (contestação no cartão — conta 2,
  pedido 2000018543800388, R$ 19,90; conta 3, pedido 2000018302890224,
  R$ 23,34): o pagamento foi estornado mas o pedido no ML segue "pago" →
  ficam no faturamento e saem do contas a receber. Decidir se chargeback
  deve sair do faturamento.
- **Nova (2026-10-06): produção em etapas** — cadastrar Chapa para caixa 29x14x16, Chapa Cortada 19x12x12 e 29x14x16, custo das chapas e as fichas (equipe). Só ligar Caixa D3/D7 às cortadas depois que as chapas tiverem custo (ver Lote 6).
- **Nova (2026-10-06): custos** — ~70% das vendas ainda sem custo (19 dos 44
  produtos acabados ativos sem custo; 128 itens de pedido sem produto). O
  lucro só fica completo depois de cadastrar custo/ficha técnica.

- ✅ (2026-10-05) Valor líquido das vendas novas conferido pelo dono contra
  o "Você recebe" do painel do ML — batendo.
- ✅ (2026-10-06) Backfill do líquido e do contas a receber rodado nas
  2.323 vendas ML; os cancelados no ML saíram do faturamento (ver Lote 4).
- **Nova (2026-10-05): mapear os 285 itens com SKU antigo** — no produto
  certo, preencher "SKUs antigos/alternativos" e clicar em "Revincular
  itens sem produto" (aba Vendas). Sugestões do Claude, a confirmar pelo
  dono: KIT4ROLOETIQUETA200 e 4ROLOETIQUETA200 → KIT4ROLO200;
  ROLOETIQUETA200 → ROLO200; ROLOETIQUET127 → ROLO127; KIT4ETIQUETA127 e
  KIT4ROLOETIQUETATÉRMICA127 → KIT4ROLO127; KIT6ROLOETIQUETATERMICA127 →
  KIT6ROLO127; ADESIVOACNE, KIT50CAIXAS191212, KIT25CAIXAS19X14X16 → dono
  precisa indicar.
- Sincronização de estoque Full confirmada funcionando automaticamente via
  pg_cron (testada em 2026-09-05, `status_code: 200`).
- Sincronização de métricas de Mercado Ads confirmada funcionando
  automaticamente via pg_cron (testada em 2026-09-06, números batendo com
  o Mercado Ads nas 3 contas).
- Sincronização de perguntas em aberto confirmada funcionando via botão
  manual e via pg_cron diário (05:20 Brasília) — testada em 2026-09-06.
- Aba "Gestão de Contas" criada em 2026-09-06 com o card de Perguntas em
  aberto (listar + responder pelo ERP + feedback de sucesso/erro),
  **módulo confirmado funcionando de ponta a ponta pelo dono em
  2026-09-06** (Edge Function `ml-responder-pergunta` deployada e
  respondendo perguntas de verdade no Mercado Livre). Card transformado em
  card recolhível (accordion) no mesmo dia, como padrão reutilizável pra
  futuros cards da aba.
- **Gotcha resolvido (2026-09-06): `Unauthorized` ao responder pergunta**
  — o app do Mercado Livre estava só com permissão de Leitura quando as
  3 contas foram conectadas via OAuth; o dono mudou a permissão do app
  pra Leitura e Escrita, mas os tokens já emitidos continuaram só com
  Leitura (escopo OAuth fica fixo no token no momento da emissão —
  renovar via `refresh_token` reusa o mesmo escopo antigo, não pega
  escopo novo). Resolvido reconectando (botão "Reconectar") as 3 contas
  na aba Integrações, gerando tokens novos já com Leitura e Escrita.
  **Lição pra futuro**: sempre que uma permissão nova for habilitada no
  app do Mercado Livre Devs Center, as contas já conectadas precisam ser
  reconectadas (reautorizadas) — mudar a permissão do app sozinho não
  atualiza os tokens existentes.
- **Em andamento (2026-09-06): sincronização de Promoções ativas e
  vencendo.** Front-end (card recolhível "Promoções ativas e vencendo" em
  Gestão de Contas + botão "Sincronizar Promoções agora" na aba
  Integrações) já commitado no GitHub e confirmado funcionando ao vivo
  (verificado por SHA-256 + captura de tela + console sem erros). Falta,
  do lado do dono, pra fechar o ciclo:
  1. Rodar `016_promocoes_ativas.sql` no SQL Editor do Supabase (cria a
     tabela `ml_promocoes_ativas`).
  2. Criar a Edge Function `ml-sync-promocoes` no Supabase colando o
     código de `ml-sync-promocoes.ts` (**lembrar de desligar "Verify
     JWT"**, igual as outras).
  3. No Mercado Livre Devs Center, habilitar a permissão funcional
     "Promoções, cupons e descontos" (leitura já basta) no app, e depois
     **reconectar as 3 contas** na aba Integrações do ERP (gotcha do
     escopo OAuth se aplica de novo aqui).
  4. Rodar `017_cron_sync_promocoes.sql` no SQL Editor do Supabase (cria o
     agendamento diário às 05:30 Brasília, dez minutos depois do de
     Perguntas).
  Depois disso, testar o botão "Sincronizar Promoções agora" e conferir o
  card na aba Gestão de Contas.
- **Em andamento (2026-09-06): Métricas de Anúncios + Gestor de Contas
  (IA).** Front-end (card "Gestor de Contas (IA)" em Gestão de Contas +
  botão "Sincronizar Métricas de Anúncios agora" na aba Integrações) já
  commitado no GitHub e confirmado funcionando ao vivo (verificado por
  SHA-256 + captura de tela). Falta, do lado do dono, pra fechar o ciclo:
  1. Rodar `018_anuncios_metricas.sql` no SQL Editor do Supabase (cria a
     tabela `ml_anuncios_metricas` e corrige `produto_id` de
     `ml_perguntas_abertas`/`ml_promocoes_ativas` pra `on delete set
     null`).
  2. Criar a Edge Function `ml-sync-anuncios-metricas` colando o código
     de `ml-sync-anuncios-metricas.ts` (**lembrar de desligar "Verify
     JWT"**).
  3. Rodar `019_cron_sync_anuncios_metricas.sql` (agendamento diário às
     05:40 Brasília).
  4. Rodar `020_analises_ia.sql` (cria a tabela `ml_analises`).
  5. Criar a Edge Function `ml-analise-ia` colando o código **já
     corrigido** de `ml-analise-ia.ts` (**Verify JWT desligado**) e,
     **antes de testar**, criar uma chave em `platform.claude.com` →
     Settings → API Keys e colar como segredo `ANTHROPIC_API_KEY` em
     Supabase → Edge Functions → Secrets dessa função (nunca no chat,
     nunca no repositório).
  6. Rodar `021_cron_analises_ia.sql` (3 agendamentos: diária 05:50,
     semanal segunda 06:00, mensal dia 1 06:10, todos Brasília).
  Depois disso, testar o botão "Gerar agora" no card e conferir se a
  análise aparece (inclusive a seção "Anúncios", já corrigida).
- Produtos da linha "Little Tree" já estão marcados como `ativo = false`
  no cadastro — qualquer análise nova deve filtrar por `ativo = true`
  pra excluí-los automaticamente.

## Lote 12 — Aba "Site" (conteúdo do site editável pelo ERP) — 2026-11-12

- SQL: `sql/2026-11-12_lote12_site.sql` (aplicado). Tabelas `site_banners` (só 1 `ativo` por vez, índice único parcial) e
  `site_categorias` (slugs fixos caixas/etiquetas/sacos/fitas: nome, frase, imagem), coluna `produtos.ordem_vitrine`.
  RLS: só `authenticated` lê/escreve. O site público lê pela função `site_conteudo()` (security definer, liberada
  pro `anon`): banner ativo, categorias e a lista ordenada de ids da vitrine (`destaque` + `visivel_loja` + `ativo`).
  A categoria dos 18 produtos da loja foi preenchida pelo nome (Caixa/Rolo/Etiqueta/Resma/Saco/Fita).
- Imagens do site vão pro mesmo bucket público `produtos-fotos`, pasta `site/` (banners/, categorias/); trocar ou
  excluir apaga o arquivo antigo.
- ERP: aba **Site** (banners com foto de computador e de celular opcional, título, frase, texto e link do botão;
  "Usar no site" troca o ativo; fotos e frases das categorias; vitrine com ordem por setas). No modal da Loja Online
  entrou o campo "Categoria no site". Textos novos no dicionário TEXTOS (chaves SITE_* e CARD_SITE_*).
- Site novo (repo `efactoryltda/site`, pasta `novo/` → efactory.com.br/novo/, em aprovação): `site-dados.js` lê
  `site_conteudo()` + `listar_produtos_loja()` por fetch REST; sem banner ativo mostra a animação 3D padrão; a loja
  (`novo/loja.html`) usa o catálogo do ERP e cai num catálogo de reserva se o banco não responder.
  Banner rotativo foi descartado pelo JG: é uma foto fixa, escolhida no ERP.
- GitHub Pages do site precisa do arquivo `.nojekyll` na raiz (sem ele o Jekyll ignora pastas que começam com "_",
  como `assets/objects/_print-core`, e a animação some).

## Lote 19 — Número da Ordem de Compra só pelo banco — 2026-12-25

- **Status: aplicada em produção em 25/12/2026** (10:57, Brasília; rodada como SQL direto, por isso não aparece na
  lista de migrações do Supabase). Conferido: sequência em 26, 20 OCs e 29 itens idênticos antes e depois.
  SQL: `sql/2026-12-25_lote19_oc_numero_identity.sql`. Sem mudança no `index.html`.
- **Problema (15/12/2026)**: "Nova OC" falhava com número duplicado (`ordens_compra_numero_key`). As OCs #21 a #24
  foram gravadas com `numero` escrito à mão (SQL direto e API), o que não avança a `ordens_compra_numero_seq`.
  Ela ficou em 20 e passou a entregar 21 a 24, já ocupados. Cada falha consumiu um número; em 16/12 a criação
  voltou a funcionar sozinha com a #25.
- **Correção**: `numero` passou de `GENERATED BY DEFAULT` para `GENERATED ALWAYS`. O banco recusa número manual
  (erro `428C9`) ao criar e ao editar. A migração só avança a sequência, nunca volta.
- **Regra para qualquer automação/sessão do Claude**: ao criar OC, **nunca enviar `numero`** (nem `max(numero)+1`);
  inserir sem o campo e ler o número com `returning numero`. Não usar `overriding system value`.
- Números pulados são normais (OC excluída ou criação que falhou) e não são reaproveitados.
- **Se precisar rodar de novo**: antes, reler `last_value`/`is_called` da sequência e o maior `numero` (somente leitura, sem `nextval`).
- Teste em banco isolado: `tests/oc-numero-identity.test.mjs` (Postgres 17 + PostgREST locais + `index.html` real no
  navegador). Nunca apontar para a produção; o `preview.html` publicado usa a mesma base da produção.

## Lote 20 — Estorno de OP não mexe em custo — 2026-12-25

- **Status: aplicada em produção em 25/12/2026** (11:32, Brasília; rodada como SQL direto, por isso não aparece na
  lista de migrações do Supabase). Conferido: custos, saldos e OPs idênticos antes e depois.
  SQL: `sql/2026-12-25_lote20_estorno_op_sem_custo.sql`. Telas: `index.html` e `preview.html`.
- **Regra do dono**: estorno de OP mexe **só em quantidades, nunca em custo**. O Lote 8b gravava
  `produtos.custo_atual` no estorno.
- **O que mudou**: `estornar_ordem_producao` não faz mais `UPDATE` em `produtos`; `previa_estorno_ordem_producao` não
  calcula custo (devolve `custo.acao = 'mantido'`, `custo_novo = null` e o texto mostrado na janela). Devolução de
  componentes, retirada do produto, bloqueio por saldo, data/usuário/observação e travas continuam iguais.
- Conferido em produção (só leitura) em 25/12/2026: nenhum estorno de OP tinha sido executado; nada a corrigir.
- **Consequência**: depois do estorno, o custo do produto fica como a OP deixou. Se ela tinha deixado o custo errado,
  ajustar à mão no cadastro do produto.
- **Fora deste lote**: `estornar_ordem_compra` continua devolvendo o custo anterior dos produtos (o JG vai decidir à parte).
- `concluir_ordem_producao` não mudou: concluir OP continua atualizando o custo médio.
- Teste em banco isolado: `tests/estorno-op-sem-custo.test.mjs`. Nunca apontar para a produção.

## Lote 21 — Reforma de custo: origem, custo congelado na venda e Corrigir OC — 2026-12-25

- **Status: aplicado em produção em 25/12/2026** (21a 12:51, 21b 12:52, 21c 13:40, Brasília; rodado como SQL direto, por isso não aparece na lista de migrações do Supabase). Ordem: `sql/2026-12-25_lote21a…`
  → `21b…` → `21c…` (banco) e **só depois** `index.html`/`preview.html`. Antes de aplicar: refazer o resumo do carimbo com os dados do dia.
- **Dois custos por produto**: `produtos.custo_atual` (média de compras/produções ou digitado) e o custo do lucro
  (`vw_custo_unitario`), que segue `produtos.origem_custo`: `ficha` = soma dos componentes; `compra_producao` = `custo_atual`.
  Quem tem ficha começa em `ficha`, menos KIT1000SACO1925 e KIT1000SACO2030 (comprados prontos). Primeira linha de ficha
  muda a origem para `ficha`; sem ficha volta para `compra_producao`. Com origem `ficha` o banco recusa custo digitado.
- **`custo_historico`**: toda mudança de `custo_atual` (compra, producao, estorno_compra, digitado), com data, números e usuário.
  O passado foi reconstruído das OCs/OPs (`estimado = true`); as OCs lançadas em 29/09/2026 valem pela data da OC.
  Exceção decidida pelo JG: CHAPA291416 antes da OC #15 (09/10/2026) vale o preço dessa compra (R$ 0,8504), não os R$ 1,15 do cadastro.
  **Nunca** mudar `custo_atual` por fora sem querer: qualquer UPDATE direto entra como "digitado" e bloqueia o estorno da OC anterior.
- **Custo congelado**: `pedido_itens.custo_unitario_venda` (+ `custo_composicao`, `custo_data_ref`, `custo_fonte`), gravado por
  trigger em qualquer canal com o custo da DATA DO PEDIDO. Sem custo: fica ao vivo e congela quando existir (`congelar_vendas_pendentes`,
  chamada a cada mudança de custo e de hora em hora pelo cron `congelar-custo-vendas`). Ficha mexida há menos de 2 h: espera.
  Canal novo (ex.: TikTok) não precisa fazer nada: basta inserir em `pedidos_venda` e `pedido_itens`.
- **Relatórios** (`contas_receber_base`, `dashboard_gerencial`): `coalesce(custo congelado, custo ao vivo)`. "Valor em estoque" segue `custo_atual`.
- **Receber OC**: mesma média ponderada com frete rateado. **Estornar OC**: devolve o custo anterior; bloqueia se alguém digitou custo
  depois (libera se o custo for voltado ao valor que a OC deixou); vendas já feitas mantêm o custo congelado. **Estorno de OP**: só quantidades.
- **Corrigir OC** (`previa_corrigir_ordem_compra` / `corrigir_ordem_compra`): muda preço, quantidade, fator, frete, despesas e rateio de OC
  recebida; refaz as médias seguintes (compras e produções) e só as vendas que dependiam dela. A prévia roda a mesma conta e desfaz tudo.
  Custo digitado depois prevalece. Valores antigos em `oc_correcoes` / `oc_correcoes_vendas`. Não altera o registro das OPs nem consumo próprio.
- **Concorrência**: vendas/compras/produções usam trava compartilhada (`custo_travar(false)`); Corrigir OC usa a exclusiva.
- Teste em banco isolado: `tests/custo-lote21.test.mjs` (estrutura em `tests/fixtures/`). Nunca apontar para a produção.
