-- Remove recipient Telegram chat IDs after successful delivery.
-- Keep IDs for pending/failed deliveries so campaigns remain resumable.
alter table public.telegram_broadcast_deliveries
  alter column chat_id drop not null;
