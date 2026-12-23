-- RLS policies on public catalog tables call is_owner() for both anon
-- and authenticated users. The function is SECURITY DEFINER and returns
-- false for unauthenticated callers, so granting EXECUTE to anon is safe.
revoke all on function public.is_owner() from public;
grant execute on function public.is_owner() to anon, authenticated;
