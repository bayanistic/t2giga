-- A recorded payment is an actual positive amount. NULL means no payment has been recorded.
-- Replace the previous non-negative constraint so a recorded payment cannot be overwritten with zero.
alter table public.orders
  drop constraint if exists orders_received_amount_kopecks_check;

alter table public.orders
  add constraint orders_received_amount_positive
  check (received_amount_kopecks is null or received_amount_kopecks > 0);
