-- Record actual partner-order receipts and require a traceable manual refund
-- when an owner cancels an order after receiving money.

alter table public.partner_orders
  add column if not exists received_amount_kopecks integer;

alter table public.partner_orders
  drop constraint if exists partner_orders_received_amount_nonnegative;

alter table public.partner_orders
  add constraint partner_orders_received_amount_nonnegative
  check (received_amount_kopecks is null or received_amount_kopecks >= 0);

create table if not exists public.partner_order_refunds (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.partner_orders(id) on delete restrict,
  customer_id uuid not null references auth.users(id) on delete restrict,
  amount_kopecks integer not null check (amount_kopecks > 0),
  overpayment_kopecks integer not null default 0 check (overpayment_kopecks >= 0),
  cancellation_reason text not null,
  status text not null default 'pending' check (status in ('pending','completed')),
  refund_confirmation text,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  completed_by uuid references auth.users(id) on delete set null
);

create index if not exists partner_order_refunds_customer_id_idx
  on public.partner_order_refunds(customer_id);

alter table public.partner_order_refunds enable row level security;
drop policy if exists partner_order_refunds_owner_read on public.partner_order_refunds;
create policy partner_order_refunds_owner_read
  on public.partner_order_refunds
  for select to authenticated
  using (public.is_owner());
drop policy if exists partner_order_refunds_customer_read on public.partner_order_refunds;
create policy partner_order_refunds_customer_read
  on public.partner_order_refunds
  for select to authenticated
  using (customer_id = (select auth.uid()));

revoke all on public.partner_order_refunds from public, anon, authenticated;
grant select on public.partner_order_refunds to authenticated;

create or replace function public.guard_partner_received_amount()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if new.received_amount_kopecks is distinct from old.received_amount_kopecks then
    if old.status not in ('awaiting_payment','paid','transferring') then
      raise exception 'Payment amount can only be recorded or corrected while awaiting payment or fulfilment'
        using errcode = '22023';
    end if;
    if new.received_amount_kopecks is not null and new.received_amount_kopecks <= 0 then
      raise exception 'Received amount must be positive' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$function$;

drop trigger if exists partner_orders_guard_received_amount on public.partner_orders;
create trigger partner_orders_guard_received_amount
before update of received_amount_kopecks on public.partner_orders
for each row execute function public.guard_partner_received_amount();

revoke all on function public.guard_partner_received_amount() from public, anon, authenticated;

drop function if exists public.owner_update_partner_order_status(uuid, public.order_status, text);

create function public.owner_update_partner_order_status(
  p_order_id uuid,
  p_new_status public.order_status,
  p_reason text default null,
  p_received_amount_kopecks integer default null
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
  v_received_amount integer;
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
  if p_new_status = 'paid' and
    (p_received_amount_kopecks is null or p_received_amount_kopecks <= 0) then
    raise exception 'The actual received payment amount is required' using errcode = '22023';
  end if;
  if p_new_status not in ('paid','cancelled') and p_received_amount_kopecks is not null then
    raise exception 'Payment amount can only be recorded when confirming payment or cancelling an order' using errcode = '22023';
  end if;

  select * into v_order from public.partner_orders where id = p_order_id for update;
  if not found then raise exception 'Partner order not found' using errcode = 'P0002'; end if;
  if v_order.status = p_new_status then return; end if;
  v_received_amount := coalesce(v_order.received_amount_kopecks,0);
  if p_new_status = 'paid' then
    v_received_amount := p_received_amount_kopecks;
  elsif p_new_status = 'cancelled' and p_received_amount_kopecks is not null then
    if v_order.status <> 'awaiting_payment' then
      if v_order.received_amount_kopecks is distinct from p_received_amount_kopecks then
        raise exception 'Recorded payment amount cannot be changed during cancellation' using errcode = '22023';
      end if;
    else
      v_received_amount := p_received_amount_kopecks;
    end if;
  end if;
  if p_new_status = 'cancelled' and v_order.status = 'reserved' and p_received_amount_kopecks is not null then
    raise exception 'Payment cannot be recorded on an unmoderated reservation' using errcode = '22023';
  end if;

  if not (
    (v_order.status = 'reserved' and p_new_status in ('awaiting_payment','cancelled'))
    or (v_order.status = 'awaiting_payment' and p_new_status in ('paid','cancelled'))
    or (v_order.status = 'paid' and p_new_status in ('transferring','cancelled'))
    or (v_order.status = 'transferring' and p_new_status in ('completed','cancelled'))
  ) then
    raise exception 'Invalid partner order status transition: % -> %', v_order.status, p_new_status
      using errcode = '22023';
  end if;

  if p_new_status = 'cancelled' and v_order.status in ('paid','transferring')
     and v_received_amount <= 0 then
    raise exception 'Cannot cancel a paid partner order without a recorded received amount'
      using errcode = '22023';
  end if;

  update public.partner_orders
  set status = p_new_status,
      received_amount_kopecks = case when p_new_status = 'paid' or (p_new_status = 'cancelled' and p_received_amount_kopecks is not null) then v_received_amount else received_amount_kopecks end,
      cancellation_reason = case when p_new_status = 'cancelled' then btrim(p_reason) else cancellation_reason end,
      updated_at = now()
  where id = v_order.id;

  if p_new_status = 'cancelled' and v_received_amount > 0 then
    insert into public.partner_order_refunds(
      order_id, customer_id, amount_kopecks, overpayment_kopecks, cancellation_reason
    ) values (
      v_order.id, v_order.customer_id, v_received_amount,
      greatest(v_received_amount - v_order.amount_kopecks, 0), btrim(p_reason)
    ) on conflict (order_id) do nothing;
  end if;

  insert into public.audit_log(actor_id, action, entity_type, entity_id, details)
  values (
    v_actor, 'partner_order_status_changed', 'partner_order', v_order.id,
    jsonb_build_object('from', v_order.status, 'to', p_new_status,
      'amount_kopecks', v_order.amount_kopecks,
      'received_amount_kopecks', v_received_amount,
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
    when 'cancelled' then 'Заказ отменён владельцем.' || E'\nПричина: ' || btrim(p_reason) ||
      case when v_received_amount > 0
        then E'\nВозврат фактически полученной суммы будет выполнен владельцем вручную.'
        else '' end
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

revoke all on function public.owner_update_partner_order_status(uuid, public.order_status, text, integer) from public, anon;
grant execute on function public.owner_update_partner_order_status(uuid, public.order_status, text, integer) to authenticated;

create or replace function public.owner_mark_partner_order_refund_completed(
  p_order_id uuid,
  p_confirmation text
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_refund public.partner_order_refunds%rowtype;
  v_order public.partner_orders%rowtype;
begin
  if v_actor is null or not public.is_owner() then
    raise exception 'Owner access required' using errcode = '42501';
  end if;
  if p_order_id is null or p_confirmation is null
     or char_length(btrim(p_confirmation)) < 3
     or char_length(p_confirmation) > 500 then
    raise exception 'Refund confirmation (3-500 characters) is required' using errcode = '22023';
  end if;

  select * into v_refund from public.partner_order_refunds
    where order_id = p_order_id for update;
  if not found then raise exception 'Partner order refund not found' using errcode = 'P0002'; end if;
  if v_refund.status = 'completed' then return; end if;

  select * into v_order from public.partner_orders where id = p_order_id for update;
  if not found or v_order.status <> 'cancelled' then
    raise exception 'Partner order must be cancelled before refund completion' using errcode = '22023';
  end if;

  update public.partner_order_refunds
  set status = 'completed', refund_confirmation = btrim(p_confirmation),
      completed_at = now(), completed_by = v_actor
  where id = v_refund.id;

  update public.partner_orders set status = 'refunded', updated_at = now()
    where id = p_order_id and status = 'cancelled';

  insert into public.audit_log(actor_id, action, entity_type, entity_id, details)
  values (v_actor, 'partner_order_refund_completed', 'partner_order', p_order_id,
    jsonb_build_object('refund_amount_kopecks', v_refund.amount_kopecks,
      'confirmation', btrim(p_confirmation)));

  insert into public.notifications(user_id, title, body, event_type, event_key)
  values (v_order.customer_id, 'Возврат по партнёрскому заказу выполнен',
    'По заказу PRM-' || lpad(v_order.public_number::text, 6, '0') ||
    ' владелец подтвердил ручной возврат ' ||
    to_char(v_refund.amount_kopecks / 100.0, 'FM999999990.00') || ' ₽.',
    'partner_order_refund_completed',
    'partner-order:' || p_order_id::text || ':refunded'
  ) on conflict (event_key) do nothing;
end;
$function$;

revoke all on function public.owner_mark_partner_order_refund_completed(uuid, text) from public, anon;
grant execute on function public.owner_mark_partner_order_refund_completed(uuid, text) to authenticated;

-- Allow the owner to correct a recorded receipt before cancellation/refund.
-- This keeps the refund ledger based on the actual amount received.
create or replace function public.owner_set_partner_order_received_amount(
  p_order_id uuid,
  p_received_amount_kopecks integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_order public.partner_orders%rowtype;
begin
  if v_actor is null or not public.is_owner() then
    raise exception 'Owner access required' using errcode = '42501';
  end if;
  if p_order_id is null or p_received_amount_kopecks is null or p_received_amount_kopecks <= 0 then
    raise exception 'A positive received payment amount is required' using errcode = '22023';
  end if;

  select * into v_order
  from public.partner_orders
  where id = p_order_id
  for update;

  if not found then
    raise exception 'Partner order not found' using errcode = 'P0002';
  end if;
  if v_order.status not in ('awaiting_payment','paid','transferring') then
    raise exception 'Received payment can only be corrected before completion or cancellation'
      using errcode = '22023';
  end if;
  if exists (
    select 1 from public.partner_order_refunds r
    where r.order_id = v_order.id
  ) then
    raise exception 'Received payment cannot be changed after a refund has been created'
      using errcode = '22023';
  end if;

  if v_order.received_amount_kopecks is not distinct from p_received_amount_kopecks then
    return;
  end if;

  update public.partner_orders
  set received_amount_kopecks = p_received_amount_kopecks,
      updated_at = now()
  where id = v_order.id;

  insert into public.audit_log(actor_id, action, entity_type, entity_id, details)
  values (
    v_actor, 'partner_order_received_amount_corrected', 'partner_order', v_order.id,
    jsonb_build_object(
      'previous_received_amount_kopecks', v_order.received_amount_kopecks,
      'received_amount_kopecks', p_received_amount_kopecks
    )
  );
end;
$function$;

revoke all on function public.owner_set_partner_order_received_amount(uuid, integer) from public, anon;
grant execute on function public.owner_set_partner_order_received_amount(uuid, integer) to authenticated;
