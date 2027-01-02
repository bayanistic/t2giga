-- Refund any money actually recorded as received, regardless of whether
-- the owner has already advanced the order status to "paid".
CREATE OR REPLACE FUNCTION public.owner_update_order_status(p_order_id uuid, p_new_status order_status, p_reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_order public.orders%rowtype;
  v_reservation public.inventory_reservations%rowtype;
  v_actor uuid := auth.uid();
  v_title text;
  v_body text;
  v_amount_text text;
  v_refund_amount_text text;
  v_discount_text text;
  v_payment_settings public.payment_settings%rowtype;
  v_methods_text text;
begin
  if v_actor is null or not public.is_owner() then
    raise exception 'Owner access required' using errcode = '42501';
  end if;
  if p_order_id is null or p_new_status is null then
    raise exception 'Order and target status are required' using errcode = '22023';
  end if;
  if p_new_status = 'cancelled' and (p_reason is null or char_length(btrim(p_reason)) = 0 or char_length(p_reason) > 1000) then
    raise exception 'A cancellation reason of 1-1000 characters is required' using errcode = '22023';
  end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'Order not found' using errcode = 'P0002';
  end if;
  if p_new_status = 'cancelled'
     and v_order.status in ('paid', 'transferring')
     and v_order.received_amount_kopecks is null then
    raise exception 'Сначала зафиксируйте фактически полученную сумму в заказе.' using errcode = '22023';
  end if;
  if v_order.status = p_new_status then return; end if;

  -- Every live order transition requires its matching active stock reservation.
  -- This prevents accepting or marking paid an order whose stock was released
  -- or whose reservation no longer matches the order.
  select * into v_reservation
  from public.inventory_reservations
  where order_id = v_order.id
  for update;
  if not found
     or v_reservation.status <> 'active'
     or v_reservation.supplier_id is distinct from v_order.supplier_id
     or v_reservation.gigabytes is distinct from v_order.gigabytes then
    raise exception 'Active matching inventory reservation not found' using errcode = 'P0001';
  end if;

  if not (
    (v_order.status = 'reserved' and p_new_status in ('awaiting_payment','cancelled','expired'))
    or (v_order.status = 'awaiting_payment' and p_new_status in ('paid','cancelled','expired'))
    or (v_order.status = 'paid' and p_new_status in ('transferring','cancelled'))
    or (v_order.status = 'transferring' and p_new_status in ('completed','cancelled'))
  ) then
    raise exception 'Invalid order status transition: % -> %', v_order.status, p_new_status
      using errcode = '22023';
  end if;

  if p_new_status in ('cancelled','expired','completed') then
    select * into v_reservation
    from public.inventory_reservations where order_id = v_order.id for update;
    if not found or v_reservation.status <> 'active' then
      raise exception 'Active inventory reservation not found' using errcode = 'P0001';
    end if;

    if p_new_status in ('cancelled','expired') then
      update public.supplier_inventory
      set reserved_gb = reserved_gb - v_reservation.gigabytes, updated_at = now()
      where supplier_id = v_reservation.supplier_id
        and reserved_gb >= v_reservation.gigabytes;
      if not found then
        raise exception 'Reserved inventory is inconsistent' using errcode = 'P0001';
      end if;
      update public.inventory_reservations
      set status = 'released', updated_at = now() where id = v_reservation.id;
    else
      update public.supplier_inventory
      set total_gb = total_gb - v_reservation.gigabytes,
          reserved_gb = reserved_gb - v_reservation.gigabytes,
          updated_at = now()
      where supplier_id = v_reservation.supplier_id
        and total_gb >= v_reservation.gigabytes
        and reserved_gb >= v_reservation.gigabytes;
      if not found then
        raise exception 'Inventory is inconsistent; completion was not applied' using errcode = 'P0001';
      end if;
      update public.inventory_reservations
      set status = 'consumed', updated_at = now() where id = v_reservation.id;
      insert into public.public_sales_journal(order_id, supplier_id, gigabytes, public_label, transferred_at)
      values (v_order.id, v_order.supplier_id, v_order.gigabytes, 'Передача завершена', now())
      on conflict (order_id) do nothing;
    end if;
  end if;

  update public.orders set status = p_new_status, updated_at = now() where id = v_order.id;

  -- Paid orders cancelled by the owner create a full, separately tracked refund obligation.
  -- Unpaid cancellations do not create refund records.
  if p_new_status = 'cancelled'
     and coalesce(v_order.received_amount_kopecks, 0) > 0 then
    insert into public.order_refunds(
      order_id, customer_id, amount_kopecks, overpayment_kopecks,
      savings_pot_cycle_id, cancellation_reason
    )
    values (
      v_order.id,
      v_order.customer_id,
      v_order.received_amount_kopecks,
      greatest(v_order.received_amount_kopecks - v_order.amount_kopecks, 0),
      (select c.cycle_id from public.savings_pot_contributions c where c.order_id = v_order.id),
      btrim(p_reason)
    )
    on conflict (order_id) do nothing;
  end if;

  insert into public.audit_log(actor_id, action, entity_type, entity_id, details)
  values (
    v_actor, 'order_status_changed', 'order', v_order.id,
    jsonb_build_object('from', v_order.status, 'to', p_new_status,
      'gigabytes', v_order.gigabytes, 'amount_kopecks', v_order.amount_kopecks,
      'reason', case when p_new_status = 'cancelled' then btrim(p_reason) else null end)
  );

  if p_new_status = 'awaiting_payment' then
    select * into strict v_payment_settings from public.payment_settings where id = 1;
    select string_agg('• ' || item.method, E'\n' order by item.ordinality)
      into v_methods_text
    from unnest(v_payment_settings.payment_methods) with ordinality as item(method, ordinality);
  end if;

  v_amount_text := (v_order.amount_kopecks / 100)::text ||
    case when mod(v_order.amount_kopecks, 100) = 0 then ''
      else ',' || lpad(mod(v_order.amount_kopecks, 100)::text, 2, '0') end;
  v_refund_amount_text := (coalesce(v_order.received_amount_kopecks, 0) / 100)::text ||
    case when mod(coalesce(v_order.received_amount_kopecks, 0), 100) = 0 then ''
      else ',' || lpad(mod(coalesce(v_order.received_amount_kopecks, 0), 100)::text, 2, '0') end;
  v_discount_text := (v_order.discount_kopecks / 100)::text ||
    case when mod(v_order.discount_kopecks, 100) = 0 then ''
      else ',' || lpad(mod(v_order.discount_kopecks, 100)::text, 2, '0') end;

  v_title := case when p_new_status = 'awaiting_payment' then 'Заказ принят! 🎉' else 'Изменение статуса заказа' end;
  v_body := case p_new_status
    when 'awaiting_payment' then
      'Заказ ORD-' || lpad(v_order.public_number::text, 6, '0') ||
      ' на ' || v_order.gigabytes::text || ' ГБ — принят владельцем.' || E'\n\n' ||
      'Владелец подтвердил ваш заказ. Теперь можно перейти к оплате.' || E'\n\n' ||
      'ОПЛАТА:' || E'\n' ||
      '┌────────────────────────┐' || E'\n' ||
      '│ 📦 ' || v_order.gigabytes::text || ' ГБ' || E'\n' ||
      '│ К оплате: ' || v_amount_text || ' ₽' ||
      case when v_order.discount_kopecks > 0
        then E'\n' || '│ Скидка: ' || v_discount_text || ' ₽'
        else '' end || E'\n' ||
      '└────────────────────────┘' || E'\n' ||
      'Способы оплаты:' || E'\n' || coalesce(v_methods_text, 'Уточните способ оплаты у поддержки.') || E'\n\n' ||
      'Номер для оплаты: ' || v_payment_settings.payment_phone || E'\n\n' ||
      v_payment_settings.buyer_instructions
    when 'paid' then 'Оплата подтверждена владельцем. Ожидайте передачи гигабайтов.'
    when 'transferring' then 'Владелец начал передачу гигабайтов.'
    when 'completed' then 'Передача гигабайтов завершена. Спасибо за покупку!'
    when 'cancelled' then 'Заказ отменён владельцем.' || E'\n' ||
      'Причина: ' || btrim(p_reason) || '.' || E'\n' ||
      case when coalesce(v_order.received_amount_kopecks, 0) > 0
        then 'Создан полный возврат на сумму ' || v_refund_amount_text || ' ₽ (вся полученная сумма, включая переплату). Возврат будет выполнен вручную; мы уведомим вас после подтверждения.' || E'\n'
        when v_order.status in ('paid', 'transferring')
        then 'Зафиксированная сумма оплаты равна нулю, денежный возврат не требуется.' || E'\n'
        else '' end ||
      'Резерв освобождён.' || E'\n' ||
      'Вы можете создать новый заказ в приложении T2 Giga.'
    when 'expired' then 'Заказ закрыт владельцем. Резерв освобождён.'
    else 'Статус вашего заказа обновлён.'
  end;

  insert into public.notifications(user_id, order_id, order_status, title, body)
  values (
    v_order.customer_id, v_order.id, p_new_status, v_title,
    case when p_new_status = 'awaiting_payment' then '' else
    'Заказ ORD-' || lpad(v_order.public_number::text, 6, '0') ||
    ' на ' || v_order.gigabytes::text || ' ГБ — ' ||
    case p_new_status
      when 'awaiting_payment' then 'подтверждён владельцем.'
      when 'paid' then 'оплачен.'
      when 'transferring' then 'передаётся.'
      when 'completed' then 'завершён.'
      when 'cancelled' then 'отменён.'
      when 'expired' then 'закрыт.'
      else 'обновлён.'
    end || E'\n\n' end || v_body
  )
  on conflict (order_id, order_status) do nothing;
end;
$function$
;

-- The owner may record a received payment only after accepting the order.
create or replace function public.guard_received_amount_order_stage()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.received_amount_kopecks is distinct from old.received_amount_kopecks
     and old.status not in (
       'awaiting_payment'::public.order_status,
       'paid'::public.order_status,
       'transferring'::public.order_status
     ) then
    raise exception 'Received payment can only be recorded after the owner accepts the order.'
      using errcode = '22023';
  end if;
  return new;
end;
$$;

drop trigger if exists orders_guard_received_amount_order_stage on public.orders;
create trigger orders_guard_received_amount_order_stage
before update of received_amount_kopecks on public.orders
for each row execute function public.guard_received_amount_order_stage();

revoke all on function public.guard_received_amount_order_stage() from public, anon, authenticated;
