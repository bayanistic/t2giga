-- A recorded partner payment must be a positive amount; NULL means no receipt recorded.
-- Normalize legacy zero placeholders to NULL before enforcing the invariant.
update public.partner_orders
set received_amount_kopecks = null
where received_amount_kopecks = 0;

alter table public.partner_orders
  drop constraint if exists partner_orders_received_amount_nonnegative;

alter table public.partner_orders
  add constraint partner_orders_received_amount_positive
  check (received_amount_kopecks is null or received_amount_kopecks > 0);
