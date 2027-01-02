-- Enforce promotion expiry in the database, not only in the Mini App.
-- A stale client or a direct RPC call must never create an order for an expired offer.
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
  where id = p_offer_id
    and is_active
    and (valid_until is null or valid_until >= current_date)
  for share;
  if not found then
    raise exception 'Partner offer is unavailable or expired' using errcode = 'P0001';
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
