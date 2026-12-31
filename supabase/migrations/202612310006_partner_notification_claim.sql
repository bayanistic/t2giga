-- Allow Telegram delivery claims for partner-order notifications, which intentionally
-- have no regular orders.id/order_status reference.
create or replace function public.claim_notification_telegram_delivery(p_notification_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order_id uuid;
  v_expected_status text;
  v_current_status text;
  v_delivery_status text;
  v_id uuid;
begin
  if p_notification_id is null then
    raise exception 'Notification ID is required' using errcode = '22023';
  end if;

  select n.order_id, n.order_status::text
    into v_order_id, v_expected_status
  from public.notifications n
  where n.id = p_notification_id;

  if not found then
    raise exception 'Notification not found' using errcode = 'P0002';
  end if;

  -- Partner-order status notifications use event_key and do not reference
  -- public.orders. Claim them directly with the same retry/stale-claim rules.
  if v_order_id is null then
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
  end if;

  select o.status::text into v_current_status
  from public.orders o
  where o.id = v_order_id
  for update;

  if not found then
    raise exception 'Order not found' using errcode = 'P0002';
  end if;

  select n.telegram_delivery_status into v_delivery_status
  from public.notifications n
  where n.id = p_notification_id
  for update;

  if v_current_status is distinct from v_expected_status then
    if v_delivery_status <> 'sent' then
      update public.notifications
      set telegram_delivery_status = 'superseded',
          telegram_error = 'Notification superseded by a newer order status.'
      where id = p_notification_id
        and telegram_delivery_status <> 'sent';
    end if;
    return false;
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

revoke all on function public.claim_notification_telegram_delivery(uuid) from public, anon, authenticated;
grant execute on function public.claim_notification_telegram_delivery(uuid) to service_role;
