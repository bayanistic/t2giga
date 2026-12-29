-- Private owner-only archive of individual Telegram messages.
create table if not exists public.telegram_direct_messages (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete restrict,
  recipient_id uuid not null references public.profiles(id) on delete restrict,
  message text not null,
  image_attached boolean not null default false,
  status text not null default 'sending' check (status in ('sending','sent','failed')),
  error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index if not exists telegram_direct_messages_owner_created_idx
  on public.telegram_direct_messages(owner_id, created_at desc);
create index if not exists telegram_direct_messages_recipient_idx
  on public.telegram_direct_messages(recipient_id, created_at desc);
alter table public.telegram_direct_messages enable row level security;
revoke all on public.telegram_direct_messages from public, anon, authenticated;
grant select, insert, update on public.telegram_direct_messages to service_role;
