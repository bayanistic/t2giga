-- Idempotency for Telegram webhook updates.
create table if not exists public.telegram_webhook_updates (
  update_id bigint primary key,
  received_at timestamptz not null default now()
);

create index if not exists telegram_webhook_updates_received_at_idx
  on public.telegram_webhook_updates(received_at);

alter table public.telegram_webhook_updates enable row level security;
revoke all on public.telegram_webhook_updates from public, anon, authenticated;
grant select, insert, delete on public.telegram_webhook_updates to service_role;
