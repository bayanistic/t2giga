-- Recover initial partner-order Telegram alerts if an Edge Function crashes mid-delivery.
alter table public.partner_orders
  add column if not exists owner_telegram_attempted_at timestamptz,
  add column if not exists buyer_telegram_attempted_at timestamptz;

create or replace function public.claim_partner_order_telegram_delivery(
  p_order_id uuid,
  p_audience text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_claimed boolean := false;
begin
  if p_order_id is null or p_audience is null or p_audience not in ('owner','buyer') then
    raise exception 'Invalid partner order alert claim' using errcode = '22023';
  end if;

  if p_audience = 'owner' then
    update public.partner_orders
    set owner_telegram_delivery_status = 'sending',
        owner_telegram_error = null,
        owner_telegram_attempted_at = now()
    where id = p_order_id
      and status = 'reserved'
      and (
        owner_telegram_delivery_status in ('pending','failed','not_linked')
        or (
          owner_telegram_delivery_status = 'sending'
          and coalesce(owner_telegram_attempted_at, '-infinity'::timestamptz) < now() - interval '5 minutes'
        )
      )
    returning true into v_claimed;
  else
    update public.partner_orders
    set buyer_telegram_delivery_status = 'sending',
        buyer_telegram_error = null,
        buyer_telegram_attempted_at = now()
    where id = p_order_id
      and status = 'reserved'
      and (
        buyer_telegram_delivery_status in ('pending','failed','not_linked')
        or (
          buyer_telegram_delivery_status = 'sending'
          and coalesce(buyer_telegram_attempted_at, '-infinity'::timestamptz) < now() - interval '5 minutes'
        )
      )
    returning true into v_claimed;
  end if;

  return coalesce(v_claimed, false);
end;
$$;

revoke all on function public.claim_partner_order_telegram_delivery(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_partner_order_telegram_delivery(uuid, text) to service_role;
