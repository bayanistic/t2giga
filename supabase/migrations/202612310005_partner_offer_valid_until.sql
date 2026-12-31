-- One promotion end date, copied into each partner order as an immutable snapshot.
alter table public.partner_offers
  add column if not exists valid_until date;

alter table public.partner_orders
  add column if not exists valid_until date;

create or replace function public.set_partner_order_valid_until()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.offer_id is not null then
    select valid_until into new.valid_until
    from public.partner_offers
    where id = new.offer_id;
  end if;
  return new;
end;
$$;

drop trigger if exists partner_order_snapshot_valid_until on public.partner_orders;
create trigger partner_order_snapshot_valid_until
before insert on public.partner_orders
for each row execute function public.set_partner_order_valid_until();

revoke all on function public.set_partner_order_valid_until() from public, anon, authenticated;
