create table if not exists public.owner_review_alerts (
  review_id uuid primary key references public.reviews(id) on delete cascade,
  telegram_delivery_status text not null default 'pending'
    check (telegram_delivery_status in ('pending','sent','not_linked','failed')),
  telegram_error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);

alter table public.owner_review_alerts enable row level security;
revoke all on public.owner_review_alerts from anon, authenticated;
grant all on public.owner_review_alerts to service_role;
