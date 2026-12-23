-- The view is intentionally owner-executed so clients can read only available_gb.
-- Direct access to supplier_inventory remains blocked by grants and RLS.
drop view if exists public.supplier_stock;
create view public.supplier_stock as
  select i.supplier_id, greatest(i.total_gb - i.reserved_gb, 0)::integer as available_gb
  from public.supplier_inventory i;
grant select on public.supplier_stock to anon, authenticated;
