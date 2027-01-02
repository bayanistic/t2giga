-- Remove the duplicate notifications index and avoid per-row auth.uid() evaluation in RLS.
drop index if exists public.notifications_user_created_idx;

alter policy notifications_select_own
  on public.notifications
  using (user_id = (select auth.uid()));

alter policy notifications_update_own
  on public.notifications
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
