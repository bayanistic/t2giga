-- Partner test-data reset and cascading offer deletion.
-- Existing partner orders are confirmed test data and are cleared on migration.
begin;

delete from public.notifications
where event_type in ('partner_order_created','partner_order_status')
  and event_key like 'partner-order:%';

delete from public.partner_orders;

select setval('public.partner_order_public_number_seq', 1, false);

alter table public.partner_orders
  drop constraint if exists partner_orders_offer_id_fkey;

alter table public.partner_orders
  add constraint partner_orders_offer_id_fkey
  foreign key (offer_id) references public.partner_offers(id) on delete cascade;

create or replace function public.owner_clear_partner_test_orders()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted integer;
begin
  if auth.uid() is null or not public.is_owner() then
    raise exception 'Owner access required' using errcode = '42501';
  end if;

  delete from public.notifications
  where event_type in ('partner_order_created','partner_order_status')
    and event_key like 'partner-order:%';

  delete from public.partner_orders;
  get diagnostics v_deleted = row_count;

  perform setval('public.partner_order_public_number_seq', 1, false);
  return v_deleted;
end;
$$;

revoke all on function public.owner_clear_partner_test_orders() from public, anon;
grant execute on function public.owner_clear_partner_test_orders() to authenticated;

commit;
