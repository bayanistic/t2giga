-- Reviews from unsuccessful contact stages remain public but do not affect seller rating.
grant insert (deal_outcome) on public.reviews to authenticated;

alter table public.reviews
  add column if not exists deal_outcome text not null default 'completed'
  check (deal_outcome in ('completed', 'not_agreed', 'not_contacted'));

drop policy if exists "reviews_insert_after_completion" on public.reviews;
create policy "reviews_insert_for_own_order_outcome" on public.reviews
for insert to authenticated
with check (
  customer_id = (select auth.uid())
  and exists (
    select 1 from public.orders o
    where o.id = order_id
      and o.customer_id = (select auth.uid())
      and o.supplier_id = supplier_id
      and (
        (deal_outcome = 'completed' and o.status = 'completed')
        or (deal_outcome in ('not_agreed', 'not_contacted') and o.status in ('cancelled', 'expired'))
      )
  )
);
