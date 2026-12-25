-- Remove recipient Telegram chat IDs after successful delivery.
-- Keep IDs for pending/failed deliveries so campaigns remain resumable.
alter table public.telegram_broadcast_deliveries
  alter column chat_id drop not null;

-- Purge identifiers from deliveries that were already completed before this migration.
update public.telegram_broadcast_deliveries
set chat_id = null
where status = 'sent' and chat_id is not null;
