-- Reviews from unsuccessful contact stages remain public but do not affect seller rating.
-- Add the outcome column before granting column-level INSERT access.
alter table public.reviews
  add column if not exists deal_outcome text not null default 'completed'
  check (deal_outcome in ('completed', 'not_agreed', 'not_contacted'));

grant insert (deal_outcome) on public.reviews to authenticated;

drop policy if exists "reviews_insert_after_completion" on public.reviews;

create policy "reviews_insert_after_completion" on public.reviews
for insert to authenticated
with check (
  public.reviews.customer_id = (select auth.uid())
  and exists (
    select 1
    from public.orders o
    where o.id = public.reviews.order_id
      and o.customer_id = (select auth.uid())
      and o.supplier_id = public.reviews.supplier_id
      and (
        (public.reviews.deal_outcome = 'completed' and o.status = 'completed')
        or
        (public.reviews.deal_outcome in ('not_agreed', 'not_contacted')
          and o.status in ('cancelled', 'expired'))
      )
  )
);
