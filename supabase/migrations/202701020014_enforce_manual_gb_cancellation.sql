-- Main GB orders do not expire automatically or through a manual "expired" action.
-- The owner must use the cancellation transition, which requires a reason and releases stock.
-- Partner coupon orders keep their separate expiry workflow.
create or replace function public.prevent_gb_order_expiry()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'expired'::public.order_status
     and old.status in ('reserved'::public.order_status, 'awaiting_payment'::public.order_status) then
    raise exception 'GB orders do not expire. The owner must cancel the order with a reason.'
      using errcode = '22023';
  end if;
  return new;
end;
$$;

drop trigger if exists orders_prevent_gb_order_expiry on public.orders;
create trigger orders_prevent_gb_order_expiry
before update of status on public.orders
for each row execute function public.prevent_gb_order_expiry();

revoke all on function public.prevent_gb_order_expiry() from public, anon, authenticated;
