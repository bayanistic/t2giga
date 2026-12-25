-- Owner-only Telegram broadcast campaigns and per-recipient delivery tracking.
create table if not exists public.telegram_broadcasts (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  owner_id uuid not null references public.profiles(id) on delete restrict,
  message text not null check (char_length(message) between 1 and 4096),
  status text not null default 'sending' check (status in ('sending','completed','completed_with_errors','failed')),
  total_recipients integer not null default 0,
  sent_count integer not null default 0,
  failed_count integer not null default 0,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create table if not exists public.telegram_broadcast_deliveries (
  id uuid primary key default gen_random_uuid(),
  broadcast_id uuid not null references public.telegram_broadcasts(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete restrict,
  chat_id bigint not null,
  status text not null default 'pending' check (status in ('pending','sent','failed')),
  error text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (broadcast_id, profile_id)
);
create index if not exists telegram_broadcasts_created_idx on public.telegram_broadcasts(created_at desc);
create index if not exists telegram_broadcast_deliveries_broadcast_idx on public.telegram_broadcast_deliveries(broadcast_id, status);
alter table public.telegram_broadcasts enable row level security;
alter table public.telegram_broadcast_deliveries enable row level security;
revoke all on public.telegram_broadcasts, public.telegram_broadcast_deliveries from public, anon, authenticated;
grant select, insert, update on public.telegram_broadcasts to service_role;
grant select, insert, update on public.telegram_broadcast_deliveries to service_role;
grant select on public.profiles to service_role;
