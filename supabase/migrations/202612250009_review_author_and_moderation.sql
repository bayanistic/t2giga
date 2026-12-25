-- Buyer-submitted reviews are private until the owner approves them.
alter table public.reviews
  add column if not exists author_name text,
  add column if not exists is_anonymous boolean not null default false;

alter table public.reviews
  alter column is_published set default false;

alter table public.reviews
  drop constraint if exists reviews_author_name_length_check;

alter table public.reviews
  add constraint reviews_author_name_length_check
  check (author_name is null or char_length(btrim(author_name)) between 1 and 60);

grant insert (author_name, is_anonymous) on public.reviews to authenticated;

drop policy if exists "reviews_insert_after_completion" on public.reviews;

create policy "reviews_insert_after_completion" on public.reviews
for insert to authenticated
with check (
  public.reviews.customer_id = (select auth.uid())
  and public.reviews.is_published = false
  and (
    (public.reviews.is_anonymous = true and public.reviews.author_name is null)
    or
    (public.reviews.is_anonymous = false and public.reviews.author_name is not null
      and char_length(btrim(public.reviews.author_name)) between 1 and 60)
  )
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
