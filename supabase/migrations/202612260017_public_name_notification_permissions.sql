-- Allow the notification Edge Function's service_role client to read moderation requests.
-- RLS remains enabled; service_role is used only by the trusted Edge Function.
grant select on table public.public_name_requests to service_role;
