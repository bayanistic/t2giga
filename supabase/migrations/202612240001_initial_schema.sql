-- T2 Giga: core schema (Supabase PostgreSQL)
-- Apply in Supabase SQL Editor or with Supabase CLI.
-- No demo orders, stock, payments, or reviews are seeded by this migration.

create extension if not exists pgcrypto;

create type public.app_role as enum ('customer', 'owner');
create type public.order_status as enum (
  'reserved', 'awaiting_payment', 'paid', 'transferring',
  'completed', 'cancelled', 'expired', 'refunded'
);

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  telegram_id bigint unique,
  display_name text,
  role public.app_role not null default 'customer',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text,
  is_active boolean not null default true,
  sort_order integer not null default 100,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.package_catalog (
  id uuid primary key default gen_random_uuid(),
  gigabytes integer not null unique check (gigabytes > 0),
  is_active boolean not null default true,
  sort_order integer not null default 100
);

create table public.supplier_prices (
  id uuid primary key default gen_random_uuid(),
  supplier_id uuid not null references public.suppliers(id) on delete cascade,
  package_id uuid not null references public.package_catalog(id) on delete restrict,
  price_kopecks integer not null check (price_kopecks >= 0),
  is_active boolean not null default true,
  updated_at timestamptz not null default now(),
  unique (supplier_id, package_id)
);

-- Stock is expressed in whole GB. Reserved stock is not available for new orders.
create table public.supplier_inventory (
  supplier_id uuid primary key references public.suppliers(id) on delete cascade,
  total_gb integer not null default 0 check (total_gb >= 0),
  reserved_gb integer not null default 0 check (reserved_gb >= 0 and reserved_gb <= total_gb),
  updated_at timestamptz not null default now()
);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.profiles(id) on delete restrict,
  supplier_id uuid not null references public.suppliers(id) on delete restrict,
  package_id uuid not null references public.package_catalog(id) on delete restrict,
  gigabytes integer not null check (gigabytes > 0),
  amount_kopecks integer not null check (amount_kopecks >= 0),
  status public.order_status not null default 'reserved',
  idempotency_key uuid not null,
  customer_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (customer_id, idempotency_key)
);

create index orders_customer_created_idx on public.orders(customer_id, created_at desc);
create index orders_status_created_idx on public.orders(status, created_at);

create table public.inventory_reservations (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.orders(id) on delete restrict,
  supplier_id uuid not null references public.suppliers(id) on delete restrict,
  gigabytes integer not null check (gigabytes > 0),
  status text not null default 'active' check (status in ('active', 'consumed', 'released')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.promo_codes (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  discount_percent numeric(5,2) not null check (discount_percent > 0 and discount_percent <= 100),
  max_uses integer check (max_uses is null or max_uses > 0),
  uses_count integer not null default 0 check (uses_count >= 0),
  starts_at timestamptz,
  ends_at timestamptz,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  check (ends_at is null or starts_at is null or ends_at > starts_at)
);

create table public.reviews (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.orders(id) on delete restrict,
  customer_id uuid not null references public.profiles(id) on delete restrict,
  supplier_id uuid not null references public.suppliers(id) on delete restrict,
  rating smallint not null check (rating between 1 and 5),
  body text not null check (char_length(body) between 1 and 2000),
  is_published boolean not null default true,
  created_at timestamptz not null default now()
);

create index reviews_supplier_created_idx on public.reviews(supplier_id, created_at desc);

-- Historical reviews are intentionally kept separate and are not linked to suppliers/orders.
create table public.historical_reviews (
  id bigint generated always as identity primary key,
  author text not null,
  review_date text not null,
  package_label text not null,
  body text not null,
  source_order integer not null unique
);

create table public.public_sales_journal (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.orders(id) on delete restrict,
  supplier_id uuid not null references public.suppliers(id) on delete restrict,
  gigabytes integer not null check (gigabytes > 0),
  public_label text not null,
  transferred_at timestamptz not null default now()
);

create table public.audit_log (
  id bigint generated always as identity primary key,
  actor_id uuid references public.profiles(id) on delete set null,
  action text not null,
  entity_type text not null,
  entity_id uuid,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- Helper avoids recursive RLS evaluation when checking the owner's role.
create or replace function public.is_owner()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'owner'::public.app_role
  );
$$;

revoke all on function public.is_owner() from public;
grant execute on function public.is_owner() to authenticated;

-- Public stock view exposes only the remaining amount, never internal reservation totals.
create or replace view public.supplier_stock
with (security_invoker = true)
as
  select i.supplier_id, greatest(i.total_gb - i.reserved_gb, 0)::integer as available_gb
  from public.supplier_inventory i;

-- Atomic order + inventory reservation. Payment is deliberately not processed here.
create or replace function public.create_order(
  p_supplier_id uuid,
  p_package_id uuid,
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
  v_gb integer;
  v_price integer;
  v_available integer;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if p_idempotency_key is null then
    raise exception 'Idempotency key is required' using errcode = '22023';
  end if;

  select o.id into v_order_id
  from public.orders o
  where o.customer_id = v_user_id and o.idempotency_key = p_idempotency_key;
  if v_order_id is not null then
    return v_order_id;
  end if;

  select pc.gigabytes, sp.price_kopecks
    into v_gb, v_price
  from public.supplier_prices sp
  join public.package_catalog pc on pc.id = sp.package_id
  join public.suppliers s on s.id = sp.supplier_id
  where sp.supplier_id = p_supplier_id
    and sp.package_id = p_package_id
    and sp.is_active
    and pc.is_active
    and s.is_active;

  if not found then
    raise exception 'Offer is unavailable' using errcode = 'P0001';
  end if;

  select greatest(i.total_gb - i.reserved_gb, 0)
    into v_available
  from public.supplier_inventory i
  where i.supplier_id = p_supplier_id
  for update;

  if not found or v_available < v_gb then
    raise exception 'Insufficient stock' using errcode = 'P0001';
  end if;

  insert into public.orders (
    customer_id, supplier_id, package_id, gigabytes,
    amount_kopecks, status, idempotency_key
  ) values (
    v_user_id, p_supplier_id, p_package_id, v_gb,
    v_price, 'reserved', p_idempotency_key
  ) returning id into v_order_id;

  update public.supplier_inventory
  set reserved_gb = reserved_gb + v_gb, updated_at = now()
  where supplier_id = p_supplier_id;

  insert into public.inventory_reservations (
    order_id, supplier_id, gigabytes, expires_at
  ) values (
    v_order_id, p_supplier_id, v_gb, now() + interval '30 minutes'
  );

  return v_order_id;
end;
$$;

revoke all on function public.create_order(uuid, uuid, uuid) from public, anon;
grant execute on function public.create_order(uuid, uuid, uuid) to authenticated;

alter table public.profiles enable row level security;
alter table public.suppliers enable row level security;
alter table public.package_catalog enable row level security;
alter table public.supplier_prices enable row level security;
alter table public.supplier_inventory enable row level security;
alter table public.orders enable row level security;
alter table public.inventory_reservations enable row level security;
alter table public.promo_codes enable row level security;
alter table public.reviews enable row level security;
alter table public.historical_reviews enable row level security;
alter table public.public_sales_journal enable row level security;
alter table public.audit_log enable row level security;

-- Remove broad defaults; grant only the operations used by the client.
revoke all on public.profiles, public.suppliers, public.package_catalog,
  public.supplier_prices, public.supplier_inventory, public.orders,
  public.inventory_reservations, public.promo_codes, public.reviews,
  public.historical_reviews, public.public_sales_journal, public.audit_log
from anon, authenticated;

grant select on public.suppliers, public.package_catalog, public.supplier_prices,
  public.reviews, public.historical_reviews, public.public_sales_journal
to anon, authenticated;
grant select on public.supplier_stock to anon, authenticated;
grant select on public.profiles, public.orders to authenticated;
grant insert (rating, body, order_id, customer_id, supplier_id) on public.reviews to authenticated;
grant update (display_name) on public.profiles to authenticated;

create policy "profiles_read_self_or_owner" on public.profiles
for select to authenticated using (id = (select auth.uid()) or public.is_owner());

create policy "profiles_update_self" on public.profiles
for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "suppliers_read_active" on public.suppliers
for select to anon, authenticated using (is_active or (select public.is_owner()));
create policy "suppliers_owner_all" on public.suppliers
for all to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));

create policy "packages_read_active" on public.package_catalog
for select to anon, authenticated using (is_active or (select public.is_owner()));
create policy "packages_owner_all" on public.package_catalog
for all to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));

create policy "prices_read_active" on public.supplier_prices
for select to anon, authenticated using (
  (is_active and exists (select 1 from public.suppliers s where s.id = supplier_id and s.is_active))
  or (select public.is_owner())
);
create policy "prices_owner_all" on public.supplier_prices
for all to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));

create policy "inventory_owner_only" on public.supplier_inventory
for all to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));

create policy "orders_read_own_or_owner" on public.orders
for select to authenticated using (customer_id = (select auth.uid()) or (select public.is_owner()));

create policy "reservations_owner_only" on public.inventory_reservations
for all to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));

create policy "promos_read_active" on public.promo_codes
for select to anon, authenticated using (
  (is_active and (starts_at is null or starts_at <= now()) and (ends_at is null or ends_at > now()))
  or (select public.is_owner())
);
create policy "promos_owner_all" on public.promo_codes
for all to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));

create policy "reviews_read_published" on public.reviews
for select to anon, authenticated using (is_published or customer_id = (select auth.uid()) or (select public.is_owner()));
create policy "reviews_insert_after_completion" on public.reviews
for insert to authenticated
with check (
  customer_id = (select auth.uid())
  and exists (
    select 1 from public.orders o
    where o.id = order_id
      and o.customer_id = (select auth.uid())
      and o.supplier_id = supplier_id
      and o.status = 'completed'
  )
);
create policy "reviews_owner_update" on public.reviews
for update to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));

create policy "historical_reviews_public_read" on public.historical_reviews
for select to anon, authenticated using (true);
create policy "journal_public_read" on public.public_sales_journal
for select to anon, authenticated using (true);
create policy "journal_owner_all" on public.public_sales_journal
for all to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));

create policy "audit_owner_read" on public.audit_log
for select to authenticated using ((select public.is_owner()));

-- Only the trusted server (service_role) should provision profiles and write audit records.
grant usage on schema public to anon, authenticated;
