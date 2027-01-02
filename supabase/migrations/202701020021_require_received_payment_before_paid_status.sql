-- A GB order cannot enter the paid state without a recorded positive payment.
-- Enforce this in the database so every RPC/write path observes the same financial invariant.
create or replace function public.guard_paid_order_requires_received_amount()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'paid'::public.order_status
     and old.status is distinct from 'paid'::public.order_status
     and (new.received_amount_kopecks is null or new.received_amount_kopecks <= 0) then
    raise exception 'Сначала зафиксируйте фактически полученную сумму оплаты.' using errcode = '22023';
  end if;
  return new;
end;
$$;

drop trigger if exists orders_guard_paid_order_requires_received_amount on public.orders;
create trigger orders_guard_paid_order_requires_received_amount
before update of status on public.orders
for each row
execute function public.guard_paid_order_requires_received_amount();

revoke all on function public.guard_paid_order_requires_received_amount() from public, anon, authenticated;
