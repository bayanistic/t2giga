-- Mark initial-order Telegram alerts as obsolete when their orders were cancelled.
-- This does not send Telegram messages or alter order/notification history.

alter table public.owner_order_alerts
  drop constraint if exists owner_order_alerts_telegram_delivery_status_check;
alter table public.owner_order_alerts
  add constraint owner_order_alerts_telegram_delivery_status_check
  check (telegram_delivery_status in ('pending','sending','sent','failed','not_linked','superseded'));

alter table public.owner_order_alerts
  drop constraint if exists owner_order_alerts_buyer_telegram_status_check;
alter table public.owner_order_alerts
  add constraint owner_order_alerts_buyer_telegram_status_check
  check (buyer_telegram_delivery_status in ('pending','sending','sent','failed','not_linked','superseded'));

-- Buyer initial-order message is obsolete only when a cancellation notice
-- for the same order was already recorded as sent or not_linked.
update public.owner_order_alerts a
set buyer_telegram_delivery_status = 'superseded',
    buyer_telegram_error = 'Initial order notice superseded by cancellation notice.'
from public.orders o
where o.id = a.order_id
  and o.status = 'cancelled'
  and a.buyer_telegram_delivery_status = 'pending'
  and exists (
    select 1
    from public.notifications n
    where n.order_id = o.id
      and n.order_status = 'cancelled'
      and n.telegram_delivery_status in ('sent','not_linked')
  );

-- Owner initial-order alerts are obsolete for cancelled orders.
-- No claim is made here that a separate owner cancellation message was sent.
update public.owner_order_alerts a
set telegram_delivery_status = 'superseded',
    telegram_error = 'Initial order notice superseded because the order was cancelled.'
from public.orders o
where o.id = a.order_id
  and o.status = 'cancelled'
  and a.telegram_delivery_status = 'pending';
