-- One owner-side Telegram alert per newly created order.
create table if not exists public.owner_order_alerts (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.orders(id) on delete cascade,
  telegram_delivery_status text not null default 'pending'
    check (telegram_delivery_status in ('pending','sent','failed','not_linked')),
  telegram_error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);

alter table public.owner_order_alerts enable row level security;
revoke all on public.owner_order_alerts from public, anon, authenticated;
grant select, insert, update on public.owner_order_alerts to service_role;
