-- Save supplier details, inventory and package prices as one atomic operation.
-- Any validation or write failure rolls back the complete function call.
create or replace function public.owner_save_supplier_catalog(
  p_supplier_id uuid,
  p_name text,
  p_description text,
  p_next_restock_date date,
  p_total_gb integer,
  p_prices jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reserved_gb integer;
  v_price_count integer;
  v_distinct_price_count integer;
begin
  if not public.is_owner() then
    raise exception 'Owner access required' using errcode = '42501';
  end if;

  if p_supplier_id is null
     or nullif(btrim(p_name), '') is null
     or char_length(btrim(p_name)) > 80
     or char_length(coalesce(p_description, '')) > 120
     or p_total_gb is null
     or p_total_gb < 0
     or jsonb_typeof(p_prices) <> 'array' then
    raise exception 'Invalid supplier catalog input' using errcode = '22023';
  end if;

  select i.reserved_gb into v_reserved_gb
  from public.supplier_inventory i
  where i.supplier_id = p_supplier_id
  for update;

  if not found then
    raise exception 'Supplier inventory not found' using errcode = 'P0002';
  end if;
  if p_total_gb < v_reserved_gb then
    raise exception 'Total stock cannot be lower than reserved stock' using errcode = '23514';
  end if;

  select count(*), count(distinct x.package_id)
    into v_price_count, v_distinct_price_count
  from jsonb_to_recordset(p_prices) as x(package_id uuid, price_kopecks integer);

  if v_price_count = 0 or v_price_count <> v_distinct_price_count then
    raise exception 'Price list is empty or contains duplicate packages' using errcode = '22023';
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(p_prices) as x(package_id uuid, price_kopecks integer)
    left join public.package_catalog pc on pc.id = x.package_id
    where x.package_id is null
       or x.price_kopecks is null
       or x.price_kopecks < 0
       or pc.id is null
  ) then
    raise exception 'Price list contains an invalid package or price' using errcode = '22023';
  end if;

  update public.suppliers
  set name = btrim(p_name),
      description = nullif(btrim(coalesce(p_description, '')), ''),
      next_restock_date = p_next_restock_date,
      updated_at = now()
  where id = p_supplier_id;
  if not found then
    raise exception 'Supplier not found' using errcode = 'P0002';
  end if;

  update public.supplier_inventory
  set total_gb = p_total_gb, updated_at = now()
  where supplier_id = p_supplier_id;

  insert into public.supplier_prices (
    supplier_id, package_id, price_kopecks, is_active, updated_at
  )
  select p_supplier_id, x.package_id, x.price_kopecks, true, now()
  from jsonb_to_recordset(p_prices) as x(package_id uuid, price_kopecks integer)
  on conflict (supplier_id, package_id) do update
    set price_kopecks = excluded.price_kopecks,
        is_active = true,
        updated_at = now();
end;
$$;

revoke all on function public.owner_save_supplier_catalog(uuid, text, text, date, integer, jsonb) from public, anon;
grant execute on function public.owner_save_supplier_catalog(uuid, text, text, date, integer, jsonb) to authenticated;
