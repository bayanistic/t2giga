-- Prevent an old partner-order status notification from being delivered
-- after the order has already moved to a newer status.

create or replace function public.claim_notification_telegram_delivery(p_notification_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_order_id uuid;
  v_expected_status text;
  v_current_status text;
  v_delivery_status text;
  v_event_key text;
  v_partner_order_id uuid;
  v_partner_expected_status text;
  v_partner_current_status text;
  v_id uuid;
begin
  if p_notification_id is null then
    raise exception 'Notification ID is required' using errcode = '22023';
  end if;

  select n.order_id, n.order_status::text, n.event_key
    into v_order_id, v_expected_status, v_event_key
  from public.notifications n
  where n.id = p_notification_id;

  if not found then
    raise exception 'Notification not found' using errcode = 'P0002';
  end if;

  -- Partner-order status notifications use a stable event key instead of orders.id.
  if v_order_id is null then
    if v_event_key like 'partner-order:%' then
      begin
        v_partner_order_id := split_part(v_event_key, ':', 2)::uuid;
        v_partner_expected_status := split_part(v_event_key, ':', 3);
      exception when others then
        raise exception 'Invalid partner-order notification event key' using errcode = '22023';
      end;

      select po.status::text into v_partner_current_status
      from public.partner_orders po
      where po.id = v_partner_order_id
      for update;

      if not found or v_partner_current_status is distinct from v_partner_expected_status then
        update public.notifications
        set telegram_delivery_status = 'superseded',
            telegram_error = 'Notification superseded by a newer partner-order status.'
        where id = p_notification_id
          and telegram_delivery_status <> 'sent';
        return false;
      end if;
    end if;

    update public.notifications
    set telegram_delivery_status = 'sending',
        telegram_error = null,
        telegram_attempt_count = telegram_attempt_count + 1,
        telegram_last_attempt_at = now()
    where id = p_notification_id
      and (
        telegram_delivery_status in ('pending','failed','not_linked')
        or (
          telegram_delivery_status = 'sending'
          and coalesce(telegram_last_attempt_at, created_at) < now() - interval '5 minutes'
        )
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
      or (
        telegram_delivery_status = 'sending'
        and coalesce(telegram_last_attempt_at, created_at) < now() - interval '5 minutes'
      )
    )
  returning id into v_id;

  return v_id is not null;
end;
$function$;

revoke all on function public.claim_notification_telegram_delivery(uuid) from public, anon, authenticated;
grant execute on function public.claim_notification_telegram_delivery(uuid) to service_role;
