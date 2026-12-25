create index if not exists notifications_user_created_at_idx
on public.notifications (user_id, created_at desc);