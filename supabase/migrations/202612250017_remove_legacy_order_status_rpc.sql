-- Remove the legacy two-argument overload.
-- The three-argument function requires a cancellation reason and is the only supported RPC.
drop function if exists public.owner_update_order_status(uuid, public.order_status);
