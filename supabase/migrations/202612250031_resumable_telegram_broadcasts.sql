-- Resumable Telegram broadcasts: per-recipient leases allow recovery after Edge Function timeouts.
alter table public.telegram_broadcast_deliveries
  add column if not exists attempt_count integer not null default 0,
  add column if not exists claimed_at timestamptz;

alter table public.telegram_broadcast_deliveries
  drop constraint if exists telegram_broadcast_deliveries_status_check;
alter table public.telegram_broadcast_deliveries
  add constraint telegram_broadcast_deliveries_status_check
  check (status in ('pending','sending','sent','failed'));

create index if not exists telegram_broadcast_deliveries_recovery_idx
  on public.telegram_broadcast_deliveries (broadcast_id, status, claimed_at);

create or replace function public.claim_telegram_broadcast_deliveries(
  p_broadcast_id uuid,
  p_limit integer default 40
)
returns table(delivery_id uuid, recipient_profile_id uuid, recipient_chat_id bigint)
language sql
security definer
set search_path = ''
as $$
  with picked as (
    select d.id
    from public.telegram_broadcast_deliveries d
    where d.broadcast_id = p_broadcast_id
      and (
        d.status = 'pending'
        or (d.status = 'sending' and d.claimed_at < now() - interval '5 minutes')
      )
    order by d.profile_id
    for update skip locked
    limit greatest(1, least(coalesce(p_limit, 40), 100))
  )
  update public.telegram_broadcast_deliveries d
  set status = 'sending',
      claimed_at = now(),
      attempt_count = d.attempt_count + 1
  from picked
  where d.id = picked.id
  returning d.id, d.profile_id, d.chat_id;
$$;

revoke all on function public.claim_telegram_broadcast_deliveries(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_telegram_broadcast_deliveries(uuid, integer) to service_role;
