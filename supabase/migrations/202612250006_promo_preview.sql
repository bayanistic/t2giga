-- Preview a promo without consuming its usage or creating/reserving an order.
create or replace function public.preview_order_promo(
  p_supplier_id uuid,
  p_package_id uuid,
  p_promo_code text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_price integer;
  v_discount_percent numeric(5,2);
  v_code text := nullif(upper(trim(coalesce(p_promo_code, ''))), '');
  v_discount integer;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if v_code is null then
    return jsonb_build_object('valid', false, 'message', 'Введите промокод.');
  end if;

  select sp.price_kopecks into v_price
  from public.supplier_prices sp
  join public.package_catalog pc on pc.id = sp.package_id
  join public.suppliers s on s.id = sp.supplier_id
  where sp.supplier_id = p_supplier_id
    and sp.package_id = p_package_id
    and sp.is_active and pc.is_active and s.is_active;

  if not found then
    return jsonb_build_object('valid', false, 'message', 'Предложение больше недоступно.');
  end if;

  select pc.discount_percent into v_discount_percent
  from public.promo_codes pc
  where upper(pc.code) = v_code
    and pc.is_active
    and (pc.starts_at is null or pc.starts_at <= now())
    and (pc.ends_at is null or pc.ends_at > now())
    and (pc.max_uses is null or pc.uses_count < pc.max_uses)
    and (
      pc.promo_type <> 'personal'
      or pc.assigned_telegram_id = (
        select p.telegram_id from public.profiles p where p.id = v_user_id
      )
    )
  limit 1;

  if not found then
    return jsonb_build_object('valid', false, 'message', 'Промокод недействителен или недоступен для вашего аккаунта.');
  end if;

  v_discount := least(v_price, round(v_price * v_discount_percent / 100)::integer);
  return jsonb_build_object(
    'valid', true,
    'amount_kopecks', v_price - v_discount,
    'discount_kopecks', v_discount
  );
end;
$$;

revoke all on function public.preview_order_promo(uuid, uuid, text) from public, anon;
grant execute on function public.preview_order_promo(uuid, uuid, text) to authenticated;
