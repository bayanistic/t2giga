-- Protect stock accounting from direct client-side table writes.
-- All customer stock mutations must go through create_order_with_promo and
-- owner_update_order_status; owner stock/catalog edits go through the validated
-- owner_save_supplier_catalog_with_restock_day RPC.
-- The sales journal is written transactionally only by owner_update_order_status.
revoke insert, update, delete
  on public.supplier_inventory,
     public.inventory_reservations,
     public.public_sales_journal
  from public, anon, authenticated;

comment on table public.supplier_inventory is
  'Stock balances are mutated only by trusted SECURITY DEFINER checkout, order-transition, and owner catalog RPCs.';

comment on table public.inventory_reservations is
  'Reservation lifecycle is mutated only by trusted SECURITY DEFINER checkout and order-transition RPCs.';

comment on table public.public_sales_journal is
  'Sales journal entries are created transactionally when an order transitions to completed.';
