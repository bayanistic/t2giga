-- Remove the legacy order-creation RPC.
-- The client uses create_order_with_promo(uuid, uuid, uuid, text).
-- No application references to create_order(...) were found in the repository.
drop function if exists public.create_order(uuid, uuid, uuid);
