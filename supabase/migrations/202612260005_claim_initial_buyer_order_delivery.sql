-- Track the buyer's initial order Telegram message independently from the owner's alert.
alter table public.owner_order_alerts
  add column if not exists buyer_telegram_delivery_status text not null default 'pending',
  add column if not exists buyer_telegram_error text,
  add column if not exists buyer_telegram_attempt_count integer not null default 0,
  add column if not exists buyer_telegram_last_attempt_at timestamptz;

alter table public.owner_order_alerts
  drop constraint if exists owner_order_alerts_buyer_telegram_status_check;
alter table public.owner_order_alerts
  add constraint owner_order_alerts_buyer_telegram_status_check
  check (buyer_telegram_delivery_status in ('pending','sending','sent','failed','not_linked'));

create or replace function public.claim_owner_order_buyer_delivery(p_order_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_order_id is null then
    raise exception 'Order ID is required' using errcode = '22023';
  end if;

  update public.owner_order_alerts
  set buyer_telegram_delivery_status = 'sending',
      buyer_telegram_error = null,
      buyer_telegram_attempt_count = buyer_telegram_attempt_count + 1,
      buyer_telegram_last_attempt_at = now()
  where order_id = p_order_id
    and (
      buyer_telegram_delivery_status in ('pending','failed','not_linked')
      or (buyer_telegram_delivery_status = 'sending'
          and coalesce(buyer_telegram_last_attempt_at, created_at) < now() - interval '5 minutes')
    )
  returning id into v_id;

  return v_id is not null;
end;
$$;

revoke all on function public.claim_owner_order_buyer_delivery(uuid) from public, anon, authenticated;
grant execute on function public.claim_owner_order_buyer_delivery(uuid) to service_role;
