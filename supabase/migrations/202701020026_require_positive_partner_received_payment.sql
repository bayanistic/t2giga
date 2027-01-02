-- A recorded partner payment must be a positive amount; NULL means no payment recorded.
-- Do not silently rewrite legacy zero receipts: they require owner reconciliation.
do $migration$
begin
  if exists (
    select 1
    from public.partner_orders
    where received_amount_kopecks = 0
  ) then
    raise exception 'Partner orders contain zero-valued payment receipts; reconcile them before applying this constraint';
  end if;
end;
$migration$;

alter table public.partner_orders
  drop constraint if exists partner_orders_received_amount_nonnegative;

alter table public.partner_orders
  add constraint partner_orders_received_amount_positive
  check (received_amount_kopecks is null or received_amount_kopecks > 0);
