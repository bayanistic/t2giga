-- Allow event notifications that are not tied to an order.
alter table public.notifications
  alter column order_id drop not null,
  alter column order_status drop not null;

alter table public.notifications
  add column if not exists event_type text not null default 'order_status',
  add column if not exists event_key text;

drop index if exists public.notifications_event_key_unique;
create unique index notifications_event_key_unique
  on public.notifications(event_key);

grant select, insert, update on public.notifications to service_role;
