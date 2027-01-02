-- Publish only the computed available stock, never internal total/reserved quantities.
-- The snapshot is transactionally maintained by a trigger on supplier_inventory.
create table if not exists public.supplier_stock_public (
  supplier_id uuid primary key,
  available_gb integer not null check (available_gb >= 0),
  updated_at timestamptz not null default now()
);

alter table public.supplier_stock_public enable row level security;
revoke all on public.supplier_stock_public from public, anon, authenticated;
grant select on public.supplier_stock_public to anon, authenticated;

drop policy if exists supplier_stock_public_read on public.supplier_stock_public;
create policy supplier_stock_public_read
  on public.supplier_stock_public
  for select
  to anon, authenticated
  using (true);

create or replace function public.sync_supplier_stock_public()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    delete from public.supplier_stock_public where supplier_id = old.supplier_id;
    return old;
  end if;

  insert into public.supplier_stock_public(supplier_id, available_gb, updated_at)
  values (new.supplier_id, greatest(new.total_gb - new.reserved_gb, 0), now())
  on conflict (supplier_id) do update
    set available_gb = excluded.available_gb,
        updated_at = excluded.updated_at;
  return new;
end;
$$;

drop trigger if exists supplier_inventory_sync_public_stock on public.supplier_inventory;
create trigger supplier_inventory_sync_public_stock
after insert or update of total_gb, reserved_gb or delete
on public.supplier_inventory
for each row execute function public.sync_supplier_stock_public();

insert into public.supplier_stock_public(supplier_id, available_gb, updated_at)
select supplier_id, greatest(total_gb - reserved_gb, 0), updated_at
from public.supplier_inventory
on conflict (supplier_id) do update
  set available_gb = excluded.available_gb,
      updated_at = excluded.updated_at;

drop view if exists public.supplier_stock;
create view public.supplier_stock
with (security_invoker = true)
as
select supplier_id, available_gb
from public.supplier_stock_public;

grant select on public.supplier_stock to anon, authenticated;

-- is_owner is an internal authorization helper; clients must not call it anonymously.
revoke execute on function public.is_owner() from anon;

-- This is an event-trigger function, not an API RPC. Keep execution unavailable to API roles.
revoke all on function public.rls_auto_enable() from public, anon, authenticated;
