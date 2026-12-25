-- Enforce cross-table order consistency and monetary arithmetic at the database layer.
-- Preflight checks intentionally stop the migration if existing rows violate the rules.

do $$
begin
  if exists (
    select 1
    from public.inventory_reservations r
    join public.orders o on o.id = r.order_id
    where r.supplier_id <> o.supplier_id
  ) then
    raise exception 'Integrity check failed: an inventory reservation has a different supplier from its order';
  end if;

  if exists (
    select 1
    from public.reviews v
    join public.orders o on o.id = v.order_id
    where v.customer_id <> o.customer_id
       or v.supplier_id <> o.supplier_id
  ) then
    raise exception 'Integrity check failed: a review customer or supplier does not match its order';
  end if;

  if exists (
    select 1
    from public.orders o
    where o.amount_kopecks <> o.original_amount_kopecks - o.discount_kopecks
  ) then
    raise exception 'Integrity check failed: an order amount does not equal original amount minus discount';
  end if;
end;
$$;

-- Composite unique keys are referenced by the consistency foreign keys below.
create unique index if not exists orders_id_supplier_id_uidx
  on public.orders (id, supplier_id);

create unique index if not exists orders_id_customer_supplier_uidx
  on public.orders (id, customer_id, supplier_id);

-- A reservation must belong to the same supplier as its order.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.inventory_reservations'::regclass
      and conname = 'inventory_reservations_order_supplier_fkey'
  ) then
    alter table public.inventory_reservations
      add constraint inventory_reservations_order_supplier_fkey
      foreign key (order_id, supplier_id)
      references public.orders (id, supplier_id)
      on delete restrict;
  end if;
end;
$$;

-- A review's customer and supplier must be those recorded on its order.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.reviews'::regclass
      and conname = 'reviews_order_customer_supplier_fkey'
  ) then
    alter table public.reviews
      add constraint reviews_order_customer_supplier_fkey
      foreign key (order_id, customer_id, supplier_id)
      references public.orders (id, customer_id, supplier_id)
      on delete restrict;
  end if;
end;
$$;

-- Persisted order totals must always reconcile with their original amount and discount.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.orders'::regclass
      and conname = 'orders_amount_matches_discount_check'
  ) then
    alter table public.orders
      add constraint orders_amount_matches_discount_check
      check (amount_kopecks = original_amount_kopecks - discount_kopecks);
  end if;
end;
$$;
