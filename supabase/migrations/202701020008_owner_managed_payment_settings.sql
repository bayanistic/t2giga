-- Owner-managed payment instructions used for every newly accepted order.
create table public.payment_settings (
  id smallint primary key default 1 check (id = 1),
  payment_phone text not null check (char_length(payment_phone) between 5 and 40),
  payment_methods text[] not null check (cardinality(payment_methods) between 1 and 10),
  buyer_instructions text not null check (char_length(buyer_instructions) between 20 and 1500),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null
);

insert into public.payment_settings(id, payment_phone, payment_methods, buyer_instructions)
values (
  1,
  '9087186465',
  array['Т-Банк','СберБанк','Ozon Банк','WB Банк','Пополнение баланса мобильного телефона'],
  E'❕ После оплаты напишите в личные сообщения канала:\n✓ Скриншот оплаты и название банка, куда вы перевели деньги.\n✓ Номер телефона, на который нужно передать ГБ.\n\nЕсли гигабайты не поступили, сообщите нам в поддержку.'
);

alter table public.payment_settings enable row level security;
revoke all on public.payment_settings from anon, authenticated;
grant select on public.payment_settings to authenticated;
create policy payment_settings_owner_read on public.payment_settings
  for select to authenticated using ((select public.is_owner()));

create or replace function public.owner_save_payment_settings(
  p_payment_phone text,
  p_payment_methods text[],
  p_buyer_instructions text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
begin
  if v_actor is null or not public.is_owner() then
    raise exception 'Owner access required' using errcode = '42501';
  end if;
  if p_payment_phone is null or char_length(btrim(p_payment_phone)) not between 5 and 40
     or p_payment_methods is null or cardinality(p_payment_methods) not between 1 and 10
     or exists (select 1 from unnest(p_payment_methods) m where char_length(btrim(m)) not between 2 and 80)
     or p_buyer_instructions is null or char_length(btrim(p_buyer_instructions)) not between 20 and 1500 then
    raise exception 'Invalid payment settings' using errcode = '22023';
  end if;

  update public.payment_settings
  set payment_phone = btrim(p_payment_phone),
      payment_methods = p_payment_methods,
      buyer_instructions = btrim(p_buyer_instructions),
      updated_at = now(),
      updated_by = v_actor
  where id = 1;

  insert into public.audit_log(actor_id, action, entity_type, details)
  values (v_actor, 'payment_settings_updated', 'payment_settings',
    jsonb_build_object('payment_phone', btrim(p_payment_phone),
      'payment_methods', p_payment_methods,
      'buyer_instructions_changed', true));
end;
$$;

revoke all on function public.owner_save_payment_settings(text, text[], text) from public, anon;
grant execute on function public.owner_save_payment_settings(text, text[], text) to authenticated;

-- Require a matching active inventory reservation for every owner status transition.
-- This protects acceptance/payment/transfer stages as well as release/consumption.
-- Allow the owner to cancel an order after payment or while transfer is in progress.
-- Cancellation releases the active reservation; total supplier inventory is not consumed.
create or replace function public.owner_update_order_status(
  p_order_id uuid,
  p_new_status public.order_status,
  p_reason text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_reservation public.inventory_reservations%rowtype;
  v_actor uuid := auth.uid();
  v_title text;
  v_body text;
  v_amount_text text;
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
  insert into public.audit_log(actor_id, action, entity_type, entity_id, details)
  values (
    v_actor, 'order_status_changed', 'order', v_order.id,
    jsonb_build_object('from', v_order.status, 'to', p_new_status,
      'gigabytes', v_order.gigabytes, 'amount_kopecks', v_order.amount_kopecks,
      'reason', case when p_new_status = 'cancelled' then btrim(p_reason) else null end)
  );

  select * into strict v_payment_settings from public.payment_settings where id = 1;
  select string_agg('• ' || method, E'\n' order by position(method in array_to_string(v_payment_settings.payment_methods, '|')))
    into v_methods_text
  from unnest(v_payment_settings.payment_methods) as method;

  v_amount_text := (v_order.amount_kopecks / 100)::text ||
    case when mod(v_order.amount_kopecks, 100) = 0 then ''
      else ',' || lpad(mod(v_order.amount_kopecks, 100)::text, 2, '0') end;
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
$$;

revoke all on function public.owner_update_order_status(uuid, public.order_status, text) from public, anon;
grant execute on function public.owner_update_order_status(uuid, public.order_status, text) to authenticated;
