-- Stable, human-readable public identifiers. UUID primary keys remain unchanged.
create sequence if not exists public.profile_public_number_seq;
create sequence if not exists public.supplier_public_number_seq;
create sequence if not exists public.package_public_number_seq;
create sequence if not exists public.order_public_number_seq;

alter table public.profiles add column if not exists public_number bigint;
alter table public.suppliers add column if not exists public_number bigint;
alter table public.package_catalog add column if not exists public_number bigint;
alter table public.orders add column if not exists public_number bigint;

alter table public.profiles alter column public_number set default nextval('public.profile_public_number_seq');
alter table public.suppliers alter column public_number set default nextval('public.supplier_public_number_seq');
alter table public.package_catalog alter column public_number set default nextval('public.package_public_number_seq');
alter table public.orders alter column public_number set default nextval('public.order_public_number_seq');

update public.profiles set public_number = nextval('public.profile_public_number_seq') where public_number is null;
update public.suppliers set public_number = nextval('public.supplier_public_number_seq') where public_number is null;
update public.package_catalog set public_number = nextval('public.package_public_number_seq') where public_number is null;
update public.orders set public_number = nextval('public.order_public_number_seq') where public_number is null;

select setval('public.profile_public_number_seq', coalesce((select max(public_number) from public.profiles), 0) + 1, false);
select setval('public.supplier_public_number_seq', coalesce((select max(public_number) from public.suppliers), 0) + 1, false);
select setval('public.package_public_number_seq', coalesce((select max(public_number) from public.package_catalog), 0) + 1, false);
select setval('public.order_public_number_seq', coalesce((select max(public_number) from public.orders), 0) + 1, false);

alter table public.profiles alter column public_number set not null;
alter table public.suppliers alter column public_number set not null;
alter table public.package_catalog alter column public_number set not null;
alter table public.orders alter column public_number set not null;

create unique index if not exists profiles_public_number_uidx on public.profiles(public_number);
create unique index if not exists suppliers_public_number_uidx on public.suppliers(public_number);
create unique index if not exists package_catalog_public_number_uidx on public.package_catalog(public_number);
create unique index if not exists orders_public_number_uidx on public.orders(public_number);

comment on column public.profiles.public_number is 'Stable display identifier, formatted as USR-000001.';
comment on column public.suppliers.public_number is 'Stable display identifier, formatted as SUP-0001.';
comment on column public.package_catalog.public_number is 'Stable display identifier, formatted as PKG-0001.';
comment on column public.orders.public_number is 'Stable display identifier, formatted as ORD-000001.';

-- Inserts are performed by the authenticated owner and the trusted Edge Function.
grant usage, select on sequence
  public.profile_public_number_seq,
  public.supplier_public_number_seq,
  public.package_public_number_seq,
  public.order_public_number_seq
to authenticated, service_role;
