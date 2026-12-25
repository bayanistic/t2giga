alter table public.suppliers
  add column if not exists next_restock_date date;

comment on column public.suppliers.next_restock_date is
  'Owner-managed date of the supplier next assortment restock; no automatic stock changes are performed.';
