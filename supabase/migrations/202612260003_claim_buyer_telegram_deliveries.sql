-- Prevent concurrent duplicate Telegram deliveries to buyers.
-- A stale sending claim becomes retryable after five minutes; Telegram itself
-- does not provide an idempotency key, so a timeout after acceptance can still
-- result in an at-least-once retry.
alter table public.notifications
  drop constraint if exists notifications_telegram_delivery_status_check;
alter table public.notifications
  add constraint notifications_telegram_delivery_status_check
  check (telegram_delivery_status in ('pending','sending','sent','failed','not_linked'));
alter table public.notifications
  add column if not exists telegram_attempt_count integer not null default 0,
  add column if not exists telegram_last_attempt_at timestamptz;

alter table public.review_rejection_events
  drop constraint if exists review_rejection_events_telegram_delivery_status_check;
alter table public.review_rejection_events
  add constraint review_rejection_events_telegram_delivery_status_check
  check (telegram_delivery_status in ('pending','sending','sent','failed','not_linked'));
alter table public.review_rejection_events
  add column if not exists telegram_attempt_count integer not null default 0,
  add column if not exists telegram_last_attempt_at timestamptz;

create or replace function public.claim_notification_telegram_delivery(p_notification_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_notification_id is null then
    raise exception 'Notification ID is required' using errcode = '22023';
  end if;
  update public.notifications
  set telegram_delivery_status = 'sending',
      telegram_error = null,
      telegram_attempt_count = telegram_attempt_count + 1,
      telegram_last_attempt_at = now()
  where id = p_notification_id
    and (
      telegram_delivery_status in ('pending','failed','not_linked')
      or (telegram_delivery_status = 'sending'
          and coalesce(telegram_last_attempt_at, created_at) < now() - interval '5 minutes')
    )
  returning id into v_id;
  return v_id is not null;
end;
$$;

create or replace function public.claim_review_rejection_telegram_delivery(p_event_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_event_id is null then
    raise exception 'Event ID is required' using errcode = '22023';
  end if;
  update public.review_rejection_events
  set telegram_delivery_status = 'sending',
      telegram_error = null,
      telegram_attempt_count = telegram_attempt_count + 1,
      telegram_last_attempt_at = now()
  where id = p_event_id
    and (
      telegram_delivery_status in ('pending','failed','not_linked')
      or (telegram_delivery_status = 'sending'
          and coalesce(telegram_last_attempt_at, created_at) < now() - interval '5 minutes')
    )
  returning id into v_id;
  return v_id is not null;
end;
$$;

revoke all on function public.claim_notification_telegram_delivery(uuid) from public, anon, authenticated;
revoke all on function public.claim_review_rejection_telegram_delivery(uuid) from public, anon, authenticated;
grant execute on function public.claim_notification_telegram_delivery(uuid) to service_role;
grant execute on function public.claim_review_rejection_telegram_delivery(uuid) to service_role;
