-- Enforce that an order's volume matches its package and its reservation.
-- Preflight checks stop deployment rather than silently accepting inconsistent history.

do $$
begin
  if exists (
    select 1
    from public.orders o
    join public.package_catalog p on p.id = o.package_id
    where o.gigabytes <> p.gigabytes
  ) then
    raise exception 'Integrity check failed: an order volume differs from its package volume';
  end if;

  if exists (
    select 1
    from public.inventory_reservations r
    join public.orders o on o.id = r.order_id
    where r.gigabytes <> o.gigabytes
  ) then
    raise exception 'Integrity check failed: a reservation volume differs from its order volume';
  end if;
end;
$$;

create unique index if not exists package_catalog_id_gigabytes_uidx
  on public.package_catalog (id, gigabytes);

create unique index if not exists orders_id_supplier_gigabytes_uidx
  on public.orders (id, supplier_id, gigabytes);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.orders'::regclass
      and conname = 'orders_package_gigabytes_fkey'
  ) then
    alter table public.orders
      add constraint orders_package_gigabytes_fkey
      foreign key (package_id, gigabytes)
      references public.package_catalog (id, gigabytes)
      on update restrict on delete restrict;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.inventory_reservations'::regclass
      and conname = 'inventory_reservations_order_supplier_volume_fkey'
  ) then
    alter table public.inventory_reservations
      add constraint inventory_reservations_order_supplier_volume_fkey
      foreign key (order_id, supplier_id, gigabytes)
      references public.orders (id, supplier_id, gigabytes)
      on update restrict on delete restrict;
  end if;
end;
$$;
