-- Allow the owner to moderate historical reviews without changing their original content.
alter table public.historical_reviews
  add column if not exists is_published boolean not null default true;

grant update (is_published) on public.historical_reviews to authenticated;

drop policy if exists "historical_reviews_owner_read" on public.historical_reviews;
create policy "historical_reviews_owner_read" on public.historical_reviews
for select to authenticated using ((select public.is_owner()));

drop policy if exists "historical_reviews_owner_update" on public.historical_reviews;
create policy "historical_reviews_owner_update" on public.historical_reviews
for update to authenticated
using ((select public.is_owner()))
with check ((select public.is_owner()));
