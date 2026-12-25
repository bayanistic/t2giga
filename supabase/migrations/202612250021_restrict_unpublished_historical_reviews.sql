-- Hide unpublished historical reviews from public and customer reads.
-- The separate historical_reviews_owner_read policy preserves owner access.
drop policy if exists "historical_reviews_public_read" on public.historical_reviews;

create policy "historical_reviews_public_read" on public.historical_reviews
for select to anon, authenticated
using (is_published);
