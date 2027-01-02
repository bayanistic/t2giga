-- A recorded payment is an actual positive amount. NULL means no payment has been recorded.
-- Prevents a previously recorded payment from being overwritten with zero and bypassing refund accounting.
alter table public.orders
  add constraint orders_received_amount_positive
  check (received_amount_kopecks is null or received_amount_kopecks > 0);
