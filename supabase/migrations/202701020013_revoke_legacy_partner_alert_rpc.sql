-- This legacy owner-alert claim RPC is not used by the current app or Edge Functions.
-- The active partner-order delivery path uses claim_partner_order_telegram_delivery
-- with service_role only. Remove the obsolete authenticated API surface.
revoke execute on function public.claim_partner_order_owner_alert(uuid)
  from public, anon, authenticated;
