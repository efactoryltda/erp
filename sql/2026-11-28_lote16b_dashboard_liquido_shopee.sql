-- ============================================================
-- ERP E-Factory — LOTE 16b — Dashboard passa a usar o líquido da Shopee (28/11/2026)
-- O dashboard_gerencial (Lote 13) foi feito antes da fase 2 e tratava a Shopee
-- como "sem líquido" (liq = null) → aviso "88 pedidos sem valor líquido" e lucro
-- da Shopee zerado. Agora a Shopee segue a mesma regra do ML (liquido_status
-- ok/reembolso_parcial/estornado + tarifa/frete/taxas das colunas de líquido).
-- Troca verificada: cada trecho precisa existir exatamente 1 vez, senão PARA.
-- Conferido: ML e loja física idênticos antes/depois (nov/2026).
-- ============================================================
do $$
declare
  d text := pg_get_functiondef('dashboard_gerencial(date,date,date)'::regprocedure);
  r record;
begin
  for r in select * from (values
    ($a$when v.canal::text = 'shopee' then null$a$,
     $a$when v.canal::text = 'shopee' then
               case when v.liquido_status in ('ok', 'reembolso_parcial', 'estornado') then coalesce(v.valor_liquido, 0) end$a$),
    ($a$case when v.canal::text like 'ml\_%' then coalesce(v.liquido_tarifa_ml, 0)$a$,
     $a$case when v.canal::text like 'ml\_%' or v.canal::text = 'shopee' then coalesce(v.liquido_tarifa_ml, 0)$a$),
    ($a$case when v.canal::text like 'ml\_%' then coalesce(v.liquido_frete_vendedor, 0)$a$,
     $a$case when v.canal::text like 'ml\_%' or v.canal::text = 'shopee' then coalesce(v.liquido_frete_vendedor, 0)$a$),
    ($a$case when v.canal::text like 'ml\_%' then coalesce(v.liquido_taxas_mp, 0)$a$,
     $a$case when v.canal::text like 'ml\_%' or v.canal::text = 'shopee' then coalesce(v.liquido_taxas_mp, 0)$a$)
  ) x(velho, novo) loop
    if (length(d) - length(replace(d, r.velho, ''))) / length(r.velho) <> 1 then
      raise exception 'PARADO: trecho não encontrado exatamente 1 vez: %', r.velho;
    end if;
    d := replace(d, r.velho, r.novo);
  end loop;
  execute d;
end $$;
