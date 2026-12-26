-- Configurable monthly supplier restock day.
alter table public.suppliers
  add column if not exists restock_day_of_month smallint
  check (restock_day_of_month between 1 and 31);

update public.suppliers
set restock_day_of_month = case lower(trim(name))
  when 'никита' then 7
  when 'роман' then 8
  when 'елена' then 23
  when 'вениамин' then 1
  else restock_day_of_month
end
where lower(trim(name)) in ('никита', 'роман', 'елена', 'вениамин');

create or replace function public.owner_save_supplier_catalog_with_restock_day(
  p_supplier_id uuid,
  p_name text,
  p_description text,
  p_restock_day_of_month integer,
  p_total_gb integer,
  p_prices jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_owner() then
    raise exception 'Owner access required' using errcode = '42501';
  end if;

  if p_restock_day_of_month is not null
     and (p_restock_day_of_month < 1 or p_restock_day_of_month > 31) then
    raise exception 'Restock day must be between 1 and 31' using errcode = '22023';
  end if;

  perform public.owner_save_supplier_catalog(
    p_supplier_id,
    p_name,
    p_description,
    null,
    p_total_gb,
    p_prices
  );

  update public.suppliers
  set restock_day_of_month = p_restock_day_of_month,
      updated_at = now()
  where id = p_supplier_id;

  if not found then
    raise exception 'Supplier not found' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.owner_save_supplier_catalog_with_restock_day(uuid, text, text, integer, integer, jsonb) from public, anon;
grant execute on function public.owner_save_supplier_catalog_with_restock_day(uuid, text, text, integer, integer, jsonb) to authenticated;
