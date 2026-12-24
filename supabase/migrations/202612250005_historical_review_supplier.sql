-- Allow the owner to assign a supplier to historical reviews after verification.
alter table public.historical_reviews
  add column if not exists supplier_id uuid
  references public.suppliers(id) on delete set null;

grant update (supplier_id) on public.historical_reviews to authenticated;
