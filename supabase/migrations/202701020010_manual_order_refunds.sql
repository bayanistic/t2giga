-- Track full manual refunds separately from cancellation.
-- Ensure the editable payment settings dependency exists even if migration 008
-- was not applied in this database. This block is safe to run repeatedly.
create table if not exists public.payment_settings (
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
)
on conflict (id) do nothing;

alter table public.payment_settings enable row level security;
revoke all on public.payment_settings from anon, authenticated;
grant select on public.payment_settings to authenticated;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'payment_settings'
      and policyname = 'payment_settings_owner_read'
  ) then
    create policy payment_settings_owner_read on public.payment_settings
      for select to authenticated using ((select public.is_owner()));
  end if;
end;
$$;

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

-- Only the owner can cancel paid orders (through owner_update_order_status) or confirm a refund.
create table public.order_refunds (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.orders(id) on delete restrict,
  customer_id uuid not null references public.profiles(id) on delete restrict,
  amount_kopecks integer not null check (amount_kopecks > 0),
  overpayment_kopecks integer not null default 0 check (overpayment_kopecks >= 0),
  savings_pot_cycle_id uuid references public.savings_pot_cycles(id) on delete set null,
  savings_pot_reversal_status text not null default 'not_applicable'
    check (savings_pot_reversal_status in ('not_applicable','reversed','already_drawn')),
  cancellation_reason text not null check (char_length(btrim(cancellation_reason)) between 1 and 1000),
  status text not null default 'pending' check (status in ('pending','completed')),
  refund_confirmation text,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  completed_by uuid references public.profiles(id) on delete set null,
  check (
    (status = 'pending' and completed_at is null and completed_by is null and refund_confirmation is null)
    or
    (status = 'completed' and completed_at is not null and completed_by is not null and refund_confirmation is not null)
  )
);

create index order_refunds_status_created_idx on public.order_refunds(status, created_at desc);

alter table public.order_refunds enable row level security;
revoke all on public.order_refunds from anon, authenticated;
grant select on public.order_refunds to authenticated;
create policy order_refunds_owner_read on public.order_refunds
  for select to authenticated using ((select public.is_owner()));

comment on table public.order_refunds is
  'Full manual refund obligations created when the owner cancels an order after payment confirmation.';

-- Load editable payment settings only when generating the buyer's payment instructions.
-- Later status changes must not depend on the settings singleton being available.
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
  if p_new_status = 'cancelled' and v_order.status in ('paid', 'transferring')
     and v_order.received_amount_kopecks > 0 then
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
      case when v_order.status in ('paid', 'transferring') and coalesce(v_order.received_amount_kopecks, 0) > 0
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
$$;

revoke all on function public.owner_update_order_status(uuid, public.order_status, text) from public, anon;
grant execute on function public.owner_update_order_status(uuid, public.order_status, text) to authenticated;


create or replace function public.guard_received_amount_after_order_cancellation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status in ('cancelled','refunded')
     and new.received_amount_kopecks is distinct from old.received_amount_kopecks then
    raise exception 'Фактически полученную сумму нельзя менять после отмены заказа.' using errcode = '55000';
  end if;
  return new;
end;
$$;

drop trigger if exists orders_guard_received_amount_after_cancellation on public.orders;
create trigger orders_guard_received_amount_after_cancellation
before update of received_amount_kopecks on public.orders
for each row execute function public.guard_received_amount_after_order_cancellation();

create or replace function public.owner_mark_order_refund_completed(
  p_order_id uuid,
  p_refund_confirmation text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_refund public.order_refunds%rowtype;
  v_order public.orders%rowtype;
  v_contribution public.savings_pot_contributions%rowtype;
  v_cycle public.savings_pot_cycles%rowtype;
  v_amount_text text;
  v_savings_reversal_status text := 'not_applicable';
begin
  if v_actor is null or not public.is_owner() then
    raise exception 'Owner access required' using errcode = '42501';
  end if;
  if p_order_id is null
     or p_refund_confirmation is null
     or char_length(btrim(p_refund_confirmation)) not between 3 and 500 then
    raise exception 'Укажите подтверждение фактически выполненного возврата (3–500 символов).' using errcode = '22023';
  end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'Order not found' using errcode = 'P0002';
  end if;
  if v_order.status <> 'cancelled' then
    raise exception 'Only a cancelled paid order can be marked as refunded.' using errcode = '22023';
  end if;

  select * into v_refund from public.order_refunds
  where order_id = p_order_id for update;
  if not found then
    raise exception 'No pending refund exists for this order.' using errcode = 'P0002';
  end if;
  if v_refund.status = 'completed' then
    raise exception 'Refund is already marked as completed.' using errcode = '22023';
  end if;

  -- Reverse an overpayment contribution if its savings-pot cycle is still active.
  -- If the draw is already completed, preserve its historical ledger and fund the full refund separately.
  if v_refund.savings_pot_cycle_id is not null then
    select * into v_contribution
    from public.savings_pot_contributions
    where order_id = v_order.id
    for update;
    if found then
      select * into v_cycle
      from public.savings_pot_cycles
      where id = v_contribution.cycle_id
      for update;
      if found and v_cycle.status = 'active' then
        update public.savings_pot_cycles
        set balance_kopecks = greatest(0, balance_kopecks - v_contribution.amount_kopecks)
        where id = v_cycle.id;
        delete from public.savings_pot_contributions where order_id = v_order.id;
        if not exists (
          select 1 from public.savings_pot_contributions
          where cycle_id = v_cycle.id and customer_id = v_order.customer_id
        ) then
          delete from public.savings_pot_participants
          where cycle_id = v_cycle.id and customer_id = v_order.customer_id;
        end if;
        v_savings_reversal_status := 'reversed';
      elsif found and v_cycle.status = 'drawn' then
        v_savings_reversal_status := 'already_drawn';
      end if;
    end if;
  end if;

  update public.order_refunds
  set status = 'completed',
      refund_confirmation = btrim(p_refund_confirmation),
      completed_at = now(),
      completed_by = v_actor,
      savings_pot_reversal_status = v_savings_reversal_status
  where id = v_refund.id;

  update public.orders
  set status = 'refunded', updated_at = now()
  where id = v_order.id;

  v_amount_text := (v_refund.amount_kopecks / 100)::text ||
    case when mod(v_refund.amount_kopecks, 100) = 0 then ''
      else ',' || lpad(mod(v_refund.amount_kopecks, 100)::text, 2, '0') end;

  insert into public.audit_log(actor_id, action, entity_type, entity_id, details)
  values (
    v_actor, 'order_refund_completed', 'order', v_order.id,
    jsonb_build_object(
      'refund_id', v_refund.id,
      'amount_kopecks', v_refund.amount_kopecks,
      'overpayment_kopecks', v_refund.overpayment_kopecks,
      'savings_pot_reversal_status', v_savings_reversal_status,
      'confirmation', btrim(p_refund_confirmation)
    )
  );

  insert into public.notifications(user_id, order_id, order_status, title, body)
  values (
    v_order.customer_id, v_order.id, 'refunded',
    'Возврат выполнен',
    'По заказу ORD-' || lpad(v_order.public_number::text, 6, '0') ||
    ' выполнен полный возврат ' || v_amount_text || ' ₽. Подтверждение: ' ||
    btrim(p_refund_confirmation)
  )
  on conflict (order_id, order_status) do nothing;
end;
$$;

revoke all on function public.owner_mark_order_refund_completed(uuid, text) from public, anon;
grant execute on function public.owner_mark_order_refund_completed(uuid, text) to authenticated;
