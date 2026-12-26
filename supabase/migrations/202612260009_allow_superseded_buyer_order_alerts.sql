-- Allow the initial buyer Telegram delivery to be marked superseded
-- when the order is no longer in its initial reserved state.

alter table public.owner_order_alerts
  drop constraint if exists owner_order_alerts_buyer_telegram_status_check;

alter table public.owner_order_alerts
  add constraint owner_order_alerts_buyer_telegram_status_check
  check (buyer_telegram_delivery_status in ('pending','sending','sent','failed','not_linked','superseded'));
