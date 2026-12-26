-- Never claim initial-order Telegram alerts after the order leaves its initial reserved state.
-- This prevents stale "order accepted/reserved" messages for cancelled or progressed orders.

create or replace function public.claim_owner_order_alert(p_order_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status public.order_status;
  v_id uuid;
begin
  if p_order_id is null then
    raise exception 'Order ID is required' using errcode = '22023';
  end if;

  select o.status into v_status
  from public.orders o
  where o.id = p_order_id
  for update;

  if not found then
    raise exception 'Order not found' using errcode = 'P0002';
  end if;

  if v_status <> 'reserved' then
    insert into public.owner_order_alerts(order_id, telegram_delivery_status, telegram_error)
    values (p_order_id, 'superseded', 'Initial order notice is no longer applicable.')
    on conflict (order_id) do update
      set telegram_delivery_status = case
            when public.owner_order_alerts.telegram_delivery_status in ('pending','failed','not_linked')
              then 'superseded'
            else public.owner_order_alerts.telegram_delivery_status
          end,
          telegram_error = case
            when public.owner_order_alerts.telegram_delivery_status in ('pending','failed','not_linked')
              then 'Initial order notice is no longer applicable.'
            else public.owner_order_alerts.telegram_error
          end;
    return false;
  end if;

  insert into public.owner_order_alerts(order_id, telegram_delivery_status, attempt_count, last_attempt_at)
  values (p_order_id, 'pending', 1, now())
  on conflict (order_id) do nothing
  returning id into v_id;

  if v_id is not null then return true; end if;

  update public.owner_order_alerts
  set telegram_delivery_status = 'pending',
      telegram_error = null,
      attempt_count = attempt_count + 1,
      last_attempt_at = now()
  where order_id = p_order_id
    and (
      telegram_delivery_status in ('failed', 'not_linked')
      or (telegram_delivery_status = 'pending' and coalesce(last_attempt_at, created_at) < now() - interval '5 minutes')
    )
  returning id into v_id;

  return v_id is not null;
end;
$$;

create or replace function public.claim_owner_order_buyer_delivery(p_order_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status public.order_status;
  v_id uuid;
begin
  if p_order_id is null then
    raise exception 'Order ID is required' using errcode = '22023';
  end if;

  select o.status into v_status
  from public.orders o
  where o.id = p_order_id
  for update;

  if not found then
    raise exception 'Order not found' using errcode = 'P0002';
  end if;

  if v_status <> 'reserved' then
    update public.owner_order_alerts
    set buyer_telegram_delivery_status = case
          when buyer_telegram_delivery_status in ('pending','failed','not_linked') then 'superseded'
          else buyer_telegram_delivery_status
        end,
        buyer_telegram_error = case
          when buyer_telegram_delivery_status in ('pending','failed','not_linked')
            then 'Initial order notice is no longer applicable.'
          else buyer_telegram_error
        end
    where order_id = p_order_id;
    return false;
  end if;

  update public.owner_order_alerts
  set buyer_telegram_delivery_status = 'sending',
      buyer_telegram_error = null,
      buyer_telegram_attempt_count = buyer_telegram_attempt_count + 1,
      buyer_telegram_last_attempt_at = now()
  where order_id = p_order_id
    and (
      buyer_telegram_delivery_status in ('pending', 'failed', 'not_linked')
      or (
        buyer_telegram_delivery_status = 'sending'
        and coalesce(buyer_telegram_last_attempt_at, created_at) < now() - interval '5 minutes'
      )
    )
  returning id into v_id;

  return v_id is not null;
end;
$$;

revoke all on function public.claim_owner_order_alert(uuid) from public, anon, authenticated;
revoke all on function public.claim_owner_order_buyer_delivery(uuid) from public, anon, authenticated;
grant execute on function public.claim_owner_order_alert(uuid) to service_role;
grant execute on function public.claim_owner_order_buyer_delivery(uuid) to service_role;
