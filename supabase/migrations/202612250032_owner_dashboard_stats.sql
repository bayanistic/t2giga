-- Dashboard statistics are aggregated in PostgreSQL instead of downloading thousands of ratings.
create or replace function public.owner_dashboard_stats(
  p_day_start timestamptz,
  p_day_end timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if not public.is_owner() then
    raise exception 'Доступ запрещён';
  end if;

  if p_day_start is null or p_day_end is null or p_day_end <= p_day_start then
    raise exception 'Некорректный диапазон дат';
  end if;

  select jsonb_build_object(
    'totalOrders', (select count(*) from public.orders),
    'todayOrders', (select count(*) from public.orders where created_at >= p_day_start and created_at < p_day_end),
    'completedOrders', (select count(*) from public.orders where status = 'completed'),
    'cancelledOrders', (select count(*) from public.orders where status in ('cancelled', 'expired')),
    'customers', (select count(*) from public.profiles where role = 'customer'),
    'suppliers', (select count(*) from public.suppliers where is_active = true),
    'pendingReviews', (select count(*) from public.reviews where is_published = false),
    'averageRating', coalesce((select avg(rating)::numeric(10,2) from public.reviews where is_published = true), 0)
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.owner_dashboard_stats(timestamptz, timestamptz) from public, anon;
grant execute on function public.owner_dashboard_stats(timestamptz, timestamptz) to authenticated;
