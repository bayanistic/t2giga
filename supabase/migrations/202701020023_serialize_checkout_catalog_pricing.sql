-- Serialize checkout price reads with owner catalog edits.
--
-- owner_save_supplier_catalog() locks supplier_inventory before changing supplier_prices.
-- Checkout previously read supplier_prices before acquiring that same inventory lock.
-- A checkout could therefore read the old price, wait for a catalog edit to commit,
-- then create an order using the stale price.
--
-- Acquire the supplier inventory row lock immediately before reading the price/package.
-- Keep the existing later stock read/lock and all current checkout logic unchanged.
do $migration$
declare
  v_definition text;
  v_needle constant text := 'select pc.gigabytes, sp.price_kopecks';
  v_replacement constant text :=
    'perform 1 from public.supplier_inventory i where i.supplier_id = p_supplier_id for update; '
    || 'select pc.gigabytes, sp.price_kopecks';
begin
  select pg_catalog.pg_get_functiondef(
    'public.create_order_with_promo(uuid,uuid,uuid,text,integer)'::regprocedure
  )
  into v_definition;

  if v_definition is null or pg_catalog.strpos(v_definition, v_needle) = 0 then
    raise exception 'Unexpected create_order_with_promo definition; refusing to patch';
  end if;

  if pg_catalog.length(v_definition)
       - pg_catalog.length(pg_catalog.replace(v_definition, v_needle, ''))
       <> pg_catalog.length(v_needle) then
    raise exception 'Expected exactly one pricing query; refusing to patch';
  end if;

  v_definition := pg_catalog.replace(v_definition, v_needle, v_replacement);
  execute v_definition;
end;
$migration$;

comment on function public.create_order_with_promo(uuid,uuid,uuid,text,integer) is
  'Creates an idempotent GB order; locks supplier inventory before reading supplier pricing so checkout serializes with owner catalog edits.';
