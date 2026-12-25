-- Preserve existing order transition and inventory semantics; add a required reason only for owner cancellations.
create table if not exists public.review_rejection_events (
  id uuid primary key default gen_random_uuid(),
  review_id uuid not null,
  customer_id uuid not null,
  order_id uuid not null,
  reason text not null check (char_length(btrim(reason)) between 1 and 1000),
  telegram_delivery_status text not null default 'pending'
    check (telegram_delivery_status in ('pending','sent','failed','not_linked')),
  telegram_error text,
  created_at timestamptz not null default now()
);
alter table public.review_rejection_events enable row level security;
revoke all on public.review_rejection_events from public, anon, authenticated;
grant select, insert, update on public.review_rejection_events to service_role;
grant select on public.profiles to service_role;

-- Replace the exact existing RPC signature; the transition/inventory body is retained.
drop function if exists public.owner_update_order_status(uuid, public.order_status);
create function public.owner_update_order_status(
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

  if not (
    (v_order.status = 'reserved' and p_new_status in ('awaiting_payment','cancelled','expired'))
    or (v_order.status = 'awaiting_payment' and p_new_status in ('paid','cancelled','expired'))
    or (v_order.status = 'paid' and p_new_status = 'transferring')
    or (v_order.status = 'transferring' and p_new_status = 'completed')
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

  v_title := case p_new_status
    when 'awaiting_payment' then 'Заказ принят'
    when 'paid' then 'Оплата подтверждена'
    when 'transferring' then 'Передача гигабайтов началась'
    when 'completed' then 'Заказ завершён'
    when 'cancelled' then 'Заказ отменён'
    when 'expired' then 'Заказ закрыт владельцем'
    else 'Обновление заказа'
  end;
  v_body := case p_new_status
    when 'awaiting_payment' then 'Владелец получил заказ и свяжется с вами для согласования оплаты.'
    when 'paid' then 'Оплата отмечена владельцем. Ожидайте передачи гигабайтов.'
    when 'transferring' then 'Владелец начал передачу гигабайтов. Следите за обновлением.'
    when 'completed' then 'Передача гигабайтов завершена. Спасибо за покупку!'
    when 'cancelled' then 'Заказ отменён владельцем. Причина: ' || btrim(p_reason) || '. Резерв освобождён.'
    when 'expired' then 'Заказ закрыт владельцем. Резерв освобождён.'
    else 'Статус вашего заказа обновлён.'
  end;
  insert into public.notifications(user_id, order_id, order_status, title, body)
  values (v_order.customer_id, v_order.id, p_new_status, v_title,
    v_body || ' Заказ ORD-' || lpad(v_order.public_number::text, 6, '0') ||
    ', объём ' || v_order.gigabytes::text || ' ГБ.')
  on conflict (order_id, order_status) do nothing;
end;
$$;
revoke all on function public.owner_update_order_status(uuid, public.order_status, text) from public, anon;
grant execute on function public.owner_update_order_status(uuid, public.order_status, text) to authenticated;

-- Atomically preserve the reason and remove the rejected review.
create or replace function public.owner_reject_review_with_reason(
  p_review_id uuid,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_review public.reviews%rowtype;
  v_event_id uuid;
begin
  if auth.uid() is null or not public.is_owner() then
    raise exception 'Owner access required' using errcode = '42501';
  end if;
  if p_review_id is null or p_reason is null
     or char_length(btrim(p_reason)) = 0 or char_length(p_reason) > 1000 then
    raise exception 'A rejection reason of 1-1000 characters is required' using errcode = '22023';
  end if;
  select * into v_review from public.reviews where id = p_review_id for update;
  if not found then raise exception 'Review not found' using errcode = 'P0002'; end if;
  if v_review.is_published then
    raise exception 'Published reviews cannot be rejected through moderation' using errcode = '22023';
  end if;
  insert into public.review_rejection_events(review_id, customer_id, order_id, reason)
  values (v_review.id, v_review.customer_id, v_review.order_id, btrim(p_reason))
  returning id into v_event_id;
  delete from public.reviews where id = v_review.id;
  return v_event_id;
end;
$$;
revoke all on function public.owner_reject_review_with_reason(uuid, text) from public, anon;
grant execute on function public.owner_reject_review_with_reason(uuid, text) to authenticated;
