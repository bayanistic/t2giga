-- Track initial Telegram delivery to the buyer independently from the owner's alert.
alter table public.partner_orders
  add column if not exists buyer_telegram_delivery_status text not null default 'pending'
    check (buyer_telegram_delivery_status in ('pending','sending','sent','failed','not_linked')),
  add column if not exists buyer_telegram_error text,
  add column if not exists buyer_telegram_sent_at timestamptz;

grant select, update on public.partner_orders to service_role;
