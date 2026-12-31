-- Partner offers and a separate order flow, isolated from GB inventory accounting.
create sequence if not exists public.partner_order_public_number_seq;

create table if not exists public.partner_offers (
  id uuid primary key default gen_random_uuid(),
  partner_name text not null check (char_length(btrim(partner_name)) between 1 and 120),
  title text not null check (char_length(btrim(title)) between 1 and 160),
  description text not null default '',
  price_kopecks integer not null check (price_kopecks >= 0),
  logo_path text,
  cover_path text,
  is_active boolean not null default true,
  sort_order integer not null default 100,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists partner_offers_active_sort_idx
  on public.partner_offers(is_active, sort_order, created_at desc);

create table if not exists public.partner_orders (
  id uuid primary key default gen_random_uuid(),
  public_number bigint not null unique default nextval('public.partner_order_public_number_seq'),
  customer_id uuid not null references public.profiles(id) on delete restrict,
  offer_id uuid references public.partner_offers(id) on delete set null,
  offer_title text not null,
  partner_name text not null,
  amount_kopecks integer not null check (amount_kopecks >= 0),
  status public.order_status not null default 'reserved',
  idempotency_key uuid not null,
  cancellation_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(customer_id, idempotency_key)
);
create index if not exists partner_orders_customer_created_idx
  on public.partner_orders(customer_id, created_at desc);
create index if not exists partner_orders_status_created_idx
  on public.partner_orders(status, created_at desc);

alter table public.partner_offers enable row level security;
alter table public.partner_orders enable row level security;
revoke all on public.partner_offers, public.partner_orders from anon, authenticated;
grant select on public.partner_offers to anon, authenticated;
grant select on public.partner_orders to authenticated;

drop policy if exists partner_offers_public_read on public.partner_offers;
create policy partner_offers_public_read on public.partner_offers
  for select to anon, authenticated using (is_active or (select public.is_owner()));
drop policy if exists partner_offers_owner_manage on public.partner_offers;
create policy partner_offers_owner_manage on public.partner_offers
  for all to authenticated using ((select public.is_owner()))
  with check ((select public.is_owner()));
drop policy if exists partner_orders_read_own_or_owner on public.partner_orders;
create policy partner_orders_read_own_or_owner on public.partner_orders
  for select to authenticated using (customer_id = (select auth.uid()) or (select public.is_owner()));

grant select, insert, update, delete on public.partner_offers to authenticated;
grant select on public.partner_orders to authenticated;
grant usage, select on sequence public.partner_order_public_number_seq to service_role;

create or replace function public.create_partner_order(
  p_offer_id uuid,
  p_idempotency_key uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_order_id uuid;
  v_offer public.partner_offers%rowtype;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if p_offer_id is null or p_idempotency_key is null then
    raise exception 'Offer and idempotency key are required' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_user_id::text || ':' || p_idempotency_key::text, 0));
  select id into v_order_id from public.partner_orders
  where customer_id = v_user_id and idempotency_key = p_idempotency_key;
  if v_order_id is not null then return v_order_id; end if;

  select * into v_offer from public.partner_offers
  where id = p_offer_id and is_active for share;
  if not found then
    raise exception 'Partner offer is unavailable' using errcode = 'P0001';
  end if;

  insert into public.partner_orders(
    customer_id, offer_id, offer_title, partner_name, amount_kopecks, idempotency_key
  ) values (
    v_user_id, v_offer.id, v_offer.title, v_offer.partner_name, v_offer.price_kopecks, p_idempotency_key
  ) returning id into v_order_id;

  insert into public.notifications(user_id, title, body, event_type, event_key)
  values (
    v_user_id,
    'Заказ партнёрского промокода создан',
    'Заказ PRM-' || lpad((select public_number from public.partner_orders where id = v_order_id)::text, 6, '0') ||
    ' — ' || v_offer.partner_name || ': ' || v_offer.title || '. Ожидайте подтверждения владельцем.',
    'partner_order_created',
    'partner-order:' || v_order_id::text || ':created'
  ) on conflict (event_key) do nothing;

  return v_order_id;
end;
$$;
revoke all on function public.create_partner_order(uuid, uuid) from public, anon;
grant execute on function public.create_partner_order(uuid, uuid) to authenticated;

create or replace function public.owner_update_partner_order_status(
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
    (v_order.status = 'reserved' and p_new_status in ('awaiting_payment','cancelled','expired'))
    or (v_order.status = 'awaiting_payment' and p_new_status in ('paid','cancelled','expired'))
    or (v_order.status = 'paid' and p_new_status = 'transferring')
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
$$;
revoke all on function public.owner_update_partner_order_status(uuid, public.order_status, text) from public, anon;
grant execute on function public.owner_update_partner_order_status(uuid, public.order_status, text) to authenticated;
