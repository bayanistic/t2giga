-- Preserve partner order history when an offer is removed.
-- Commercial orders must never be deleted as a side effect of catalog maintenance.
alter table public.partner_orders
  drop constraint if exists partner_orders_offer_id_fkey;

alter table public.partner_orders
  add constraint partner_orders_offer_id_fkey
  foreign key (offer_id)
  references public.partner_offers(id)
  on delete restrict;

-- Support offer maintenance and FK checks without scanning the order history.
create index if not exists partner_orders_offer_id_idx
  on public.partner_orders(offer_id)
  where offer_id is not null;

-- This legacy helper was labelled as test cleanup but deleted every partner order.
-- Remove the dangerous bulk-delete RPC; production order history is retained.
drop function if exists public.owner_clear_partner_test_orders();
