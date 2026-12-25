-- Query and foreign-key indexes identified in the database performance audit.
-- These indexes do not change application behavior or data.

-- Owner order history: ORDER BY created_at DESC with page ranges.
create index if not exists orders_created_at_desc_idx
  on public.orders (created_at desc);

-- Customer directory: filter by role, then newest first.
create index if not exists profiles_customer_created_at_idx
  on public.profiles (created_at desc)
  where role = 'customer'::public.app_role;

-- Public review feed: published rows ordered newest first.
create index if not exists reviews_published_created_at_idx
  on public.reviews (created_at desc)
  where is_published = true;

-- Foreign-key indexes not already covered by a primary key or a suitable
-- leading column of an existing unique/composite index.
create index if not exists orders_supplier_id_idx
  on public.orders (supplier_id);

create index if not exists orders_package_id_idx
  on public.orders (package_id);

create index if not exists inventory_reservations_supplier_id_idx
  on public.inventory_reservations (supplier_id);

create index if not exists reviews_customer_id_idx
  on public.reviews (customer_id);

create index if not exists public_sales_journal_supplier_id_idx
  on public.public_sales_journal (supplier_id);

create index if not exists notifications_order_id_idx
  on public.notifications (order_id);

create index if not exists supplier_prices_package_id_idx
  on public.supplier_prices (package_id);
