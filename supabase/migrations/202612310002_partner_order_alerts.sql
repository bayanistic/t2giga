-- Persistent, atomic owner Telegram alert delivery for partner orders.
alter table public.partner_orders
  add column if not exists owner_telegram_delivery_status text not null default 'pending'
    check (owner_telegram_delivery_status in ('pending','sending','sent','failed','not_linked')),
  add column if not exists owner_telegram_error text,
  add column if not exists owner_telegram_sent_at timestamptz;

create or replace function public.claim_partner_order_owner_alert(p_order_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  if auth.uid() is null or not public.is_owner() then
    raise exception 'Owner access required' using errcode = '42501';
  end if;
  update public.partner_orders
  set owner_telegram_delivery_status = 'sending', owner_telegram_error = null
  where id = p_order_id
    and status = 'reserved'
    and owner_telegram_delivery_status in ('pending','failed','not_linked')
  returning owner_telegram_delivery_status into v_status;
  return found;
end;
$$;
revoke all on function public.claim_partner_order_owner_alert(uuid) from public, anon;
grant execute on function public.claim_partner_order_owner_alert(uuid) to authenticated;
grant select, update on public.partner_orders to service_role;
