-- Allow the owner to permanently delete rejected customer reviews.
-- Rejection is a manual moderation action; no automatic deletion is performed.
grant delete on public.reviews to authenticated;

drop policy if exists "reviews_delete_owner" on public.reviews;

create policy "reviews_delete_owner" on public.reviews
for delete to authenticated
using (public.is_owner());
