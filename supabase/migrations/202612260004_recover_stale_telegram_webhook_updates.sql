-- Allow Telegram webhook updates abandoned by a crashed Edge Function to be retried.
-- A currently processing update remains claimed for ten minutes.
create or replace function public.claim_telegram_webhook_update(p_update_id bigint)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_update_id bigint;
begin
  if p_update_id is null or p_update_id < 0 then
    raise exception 'A valid Telegram update ID is required' using errcode = '22023';
  end if;

  insert into public.telegram_webhook_updates(update_id, received_at)
  values (p_update_id, now())
  on conflict (update_id) do update
    set received_at = excluded.received_at
    where public.telegram_webhook_updates.received_at < now() - interval '10 minutes'
  returning update_id into v_update_id;

  return v_update_id is not null;
end;
$$;

revoke all on function public.claim_telegram_webhook_update(bigint) from public, anon, authenticated;
grant execute on function public.claim_telegram_webhook_update(bigint) to service_role;
