-- Freeze the recipient set at campaign start so unlinking users cannot shift offset pagination.
create or replace function public.snapshot_telegram_broadcast_recipients(p_broadcast_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if p_broadcast_id is null then
    raise exception 'Broadcast ID is required' using errcode = '22023';
  end if;

  insert into public.telegram_broadcast_deliveries (broadcast_id, profile_id, chat_id, status)
  select p_broadcast_id, p.id, p.telegram_chat_id, 'pending'
  from public.profiles p
  where p.role = 'customer'::public.app_role
    and p.telegram_chat_id is not null
  on conflict (broadcast_id, profile_id) do nothing;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.snapshot_telegram_broadcast_recipients(uuid) from public, anon, authenticated;
grant execute on function public.snapshot_telegram_broadcast_recipients(uuid) to service_role;
