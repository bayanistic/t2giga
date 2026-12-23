-- T2 Giga: initial real supplier catalog supplied by the owner.
-- Safe to re-run: supplier/package rows are matched by name/GB, prices are upserted,
-- and existing reserved stock is preserved.

insert into public.suppliers (name, description, is_active, sort_order)
select v.name, v.description, true, v.sort_order
from (values
  ('Никита', 'Основатель',  true, 10),
  ('Вениамин', 'Поставщик', true, 20),
  ('Роман', 'Поставщик',    true, 30),
  ('Елена', 'Поставщик',    true, 40)
) as v(name, description, is_active, sort_order)
where not exists (
  select 1 from public.suppliers s where lower(s.name) = lower(v.name)
);

insert into public.package_catalog (gigabytes, is_active, sort_order)
select g, true, g
from generate_series(1, 30) as g
on conflict (gigabytes) do update
set is_active = excluded.is_active,
    sort_order = excluded.sort_order;

insert into public.supplier_prices
  (supplier_id, package_id, price_kopecks, is_active, updated_at)
select
  s.id,
  p.id,
  p.gigabytes * case when lower(s.name) = lower('Никита') then 700 else 900 end,
  true,
  now()
from public.suppliers s
cross join public.package_catalog p
where lower(s.name) in (lower('Никита'), lower('Вениамин'), lower('Роман'), lower('Елена'))
  and p.gigabytes between 1 and 30
on conflict (supplier_id, package_id) do update
set price_kopecks = excluded.price_kopecks,
    is_active = excluded.is_active,
    updated_at = now();

insert into public.supplier_inventory (supplier_id, total_gb, reserved_gb, updated_at)
select s.id, 30, 0, now()
from public.suppliers s
where lower(s.name) in (lower('Никита'), lower('Вениамин'), lower('Роман'), lower('Елена'))
on conflict (supplier_id) do update
set total_gb = greatest(public.supplier_inventory.reserved_gb, excluded.total_gb),
    updated_at = now();
