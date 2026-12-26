-- Persist the amount actually received by the owner for each order.
-- The value is informational and does not change order status or process a payment.
alter table public.orders
  add column if not exists received_amount_kopecks integer
  check (received_amount_kopecks is null or received_amount_kopecks >= 0);

create or replace function public.owner_set_order_received_amount(
  p_order_id uuid,
  p_received_amount_kopecks integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_actor uuid := auth.uid();
begin
  if v_actor is null or not public.is_owner() then
    raise exception 'Owner access required' using errcode = '42501';
  end if;
  if p_order_id is null or p_received_amount_kopecks is null or p_received_amount_kopecks < 0 then
    raise exception 'Order and a non-negative received amount are required' using errcode = '22023';
  end if;

  select * into v_order
  from public.orders
  where id = p_order_id
  for update;

  if not found then
    raise exception 'Order not found' using errcode = 'P0002';
  end if;

  update public.orders
  set received_amount_kopecks = p_received_amount_kopecks,
      updated_at = now()
  where id = v_order.id;

  insert into public.audit_log(actor_id, action, entity_type, entity_id, details)
  values (
    v_actor,
    'order_received_amount_set',
    'order',
    v_order.id,
    jsonb_build_object(
      'previous_received_amount_kopecks', v_order.received_amount_kopecks,
      'received_amount_kopecks', p_received_amount_kopecks,
      'order_amount_kopecks', v_order.amount_kopecks,
      'overpayment_kopecks', greatest(p_received_amount_kopecks - v_order.amount_kopecks, 0)
    )
  );
end;
$$;

revoke all on function public.owner_set_order_received_amount(uuid, integer) from public, anon;
grant execute on function public.owner_set_order_received_amount(uuid, integer) to authenticated;
