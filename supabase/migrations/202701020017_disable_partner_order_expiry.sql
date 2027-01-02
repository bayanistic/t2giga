-- Partner promo-code orders are manually moderated and do not expire automatically
-- or through a manual "expired" status. Reservations remain until the owner
-- explicitly accepts or cancels the order. This does not affect GB orders.

create or replace function public.owner_update_partner_order_status(
  p_order_id uuid,
  p_new_status public.order_status,
  p_reason text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_order public.partner_orders%rowtype;
  v_actor uuid := auth.uid();
  v_title text;
  v_body text;
  v_status_label text;
begin
  if v_actor is null or not public.is_owner() then
    raise exception 'Owner access required' using errcode = '42501';
  end if;
  if p_order_id is null or p_new_status is null then
    raise exception 'Order and target status are required' using errcode = '22023';
  end if;
  if p_new_status = 'cancelled' and
    (p_reason is null or char_length(btrim(p_reason)) = 0 or char_length(p_reason) > 1000) then
    raise exception 'A cancellation reason of 1-1000 characters is required' using errcode = '22023';
  end if;

  select * into v_order from public.partner_orders where id = p_order_id for update;
  if not found then raise exception 'Partner order not found' using errcode = 'P0002'; end if;
  if v_order.status = p_new_status then return; end if;

  if not (
    (v_order.status = 'reserved' and p_new_status in ('awaiting_payment','cancelled'))
    or (v_order.status = 'awaiting_payment' and p_new_status in ('paid','cancelled'))
    or (v_order.status = 'paid' and p_new_status in ('transferring','cancelled'))
    or (v_order.status = 'transferring' and p_new_status = 'completed')
  ) then
    raise exception 'Invalid partner order status transition: % -> %', v_order.status, p_new_status
      using errcode = '22023';
  end if;

  update public.partner_orders
  set status = p_new_status,
      cancellation_reason = case when p_new_status = 'cancelled' then btrim(p_reason) else cancellation_reason end,
      updated_at = now()
  where id = v_order.id;

  insert into public.audit_log(actor_id, action, entity_type, entity_id, details)
  values (
    v_actor, 'partner_order_status_changed', 'partner_order', v_order.id,
    jsonb_build_object('from', v_order.status, 'to', p_new_status,
      'amount_kopecks', v_order.amount_kopecks,
      'reason', case when p_new_status = 'cancelled' then btrim(p_reason) else null end)
  );

  v_title := case when p_new_status = 'awaiting_payment' then 'Заказ подтверждён' else 'Изменение статуса заказа' end;
  v_status_label := case p_new_status
    when 'awaiting_payment' then 'подтверждён владельцем'
    when 'paid' then 'оплачен'
    when 'transferring' then 'выполняется'
    when 'completed' then 'завершён'
    when 'cancelled' then 'отменён'
    when 'expired' then 'закрыт'
    else 'обновлён'
  end;
  v_body := case p_new_status
    when 'awaiting_payment' then 'Владелец подтвердил заказ. Теперь можно согласовать оплату.'
    when 'paid' then 'Оплата подтверждена. Владелец подготовит и отправит вам промокод в личные сообщения Telegram.'
    when 'transferring' then 'Владелец готовит отправку вашего промокода.'
    when 'completed' then 'Промокод отправлен вам владельцем. Спасибо за покупку!'
    when 'cancelled' then 'Заказ отменён владельцем.' || E'\nПричина: ' || btrim(p_reason)
    when 'expired' then 'Заказ закрыт владельцем.'
    else 'Статус заказа обновлён.'
  end;

  insert into public.notifications(user_id, title, body, event_type, event_key)
  values (
    v_order.customer_id, v_title,
    'Заказ PRM-' || lpad(v_order.public_number::text, 6, '0') || ' — ' ||
    v_order.partner_name || ': ' || v_order.offer_title || ' — ' || v_status_label || '.' ||
    E'\n\n' || v_body,
    'partner_order_status',
    'partner-order:' || v_order.id::text || ':' || p_new_status::text
  ) on conflict (event_key) do nothing;
end;
$function$;

revoke all on function public.owner_update_partner_order_status(uuid, public.order_status, text) from public, anon;
grant execute on function public.owner_update_partner_order_status(uuid, public.order_status, text) to authenticated;
