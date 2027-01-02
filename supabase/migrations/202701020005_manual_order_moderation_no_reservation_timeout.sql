-- Manual owner moderation: inventory reservations no longer expire after 30 minutes.
-- Existing active reservations are made non-expiring as well.
update public.inventory_reservations
set expires_at = 'infinity'::timestamptz,
    updated_at = now()
where status = 'active';

-- WELCOME50 eligibility reset: historical orders before campaign activation were test orders.
-- Only orders created from this activation timestamp onward consume first-order eligibility.
update public.promo_codes
set starts_at = now()
where upper(code) = 'WELCOME50';

-- Profile visibility: expose the first-order eligibility without exposing order history.
create or replace function public.can_use_welcome50()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and not exists (
      select 1
      from public.orders o
      where o.customer_id = auth.uid()
        and o.created_at >= (select pc.starts_at from public.promo_codes pc where upper(pc.code) = 'WELCOME50')
        and (
          o.status not in ('cancelled'::public.order_status, 'expired'::public.order_status)
          or exists (
            select 1
            from public.audit_log al
            where al.entity_type = 'order'
              and al.entity_id = o.id
              and al.action = 'order_status_changed'
              and al.details ->> 'to' in ('paid', 'transferring', 'completed')
          )
        )
    );
$$;

revoke all on function public.can_use_welcome50() from public, anon;
grant execute on function public.can_use_welcome50() to authenticated;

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
  v_prior_order_count integer := 0;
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

  if v_code = 'WELCOME50' then
    select count(*)::integer into v_prior_order_count
    from public.orders o
    where o.customer_id = v_user_id
      and o.created_at >= (select pc.starts_at from public.promo_codes pc where upper(pc.code) = 'WELCOME50')
      and (
        o.status not in ('cancelled'::public.order_status, 'expired'::public.order_status)
        or exists (
          select 1
          from public.audit_log al
          where al.entity_type = 'order'
            and al.entity_id = o.id
            and al.action = 'order_status_changed'
            and al.details ->> 'to' in ('paid', 'transferring', 'completed')
        )
      );
    if v_prior_order_count > 0 then
      return jsonb_build_object('valid', false, 'message', 'WELCOME50 доступен только для первого заказа.');
    end if;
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

-- Serialize checkout attempts by customer and idempotency key.
-- This ensures a concurrent retry sees the committed order before checking stock,
-- so it returns the existing order instead of failing with an insufficient-stock error.

create or replace function public.create_order_with_promo(
  p_supplier_id uuid,
  p_package_id uuid,
  p_idempotency_key uuid,
  p_promo_code text,
  p_expected_amount_kopecks integer
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_order_id uuid;
  v_existing_supplier_id uuid;
  v_existing_package_id uuid;
  v_existing_amount integer;
  v_existing_promo_id uuid;
  v_requested_promo_id uuid;
  v_prior_order_count integer := 0;
  v_gb integer;
  v_price integer;
  v_available integer;
  v_promo_id uuid;
  v_discount_percent numeric(5,2) := 0;
  v_discount integer := 0;
  v_code text := nullif(upper(trim(coalesce(p_promo_code, ''))), '');
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if p_idempotency_key is null then
    raise exception 'Idempotency key is required' using errcode = '22023';
  end if;
  if p_expected_amount_kopecks is null or p_expected_amount_kopecks < 0 then
    raise exception 'A valid confirmed checkout amount is required' using errcode = '22023';
  end if;

  -- Serialize all checkouts for this customer so WELCOME50 cannot race with another first order.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_user_id::text, 1)
  );

  -- Serialize retries for this customer/key before reading existing orders or stock.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_user_id::text || ':' || p_idempotency_key::text, 0)
  );

  -- Resolve promo identity without revalidating its current active/expiry state:
  -- an exact retry of a committed request must remain idempotent.
  if v_code is not null then
    select pc.id into v_requested_promo_id
    from public.promo_codes pc
    where upper(pc.code) = v_code;
  end if;

  select o.id, o.supplier_id, o.package_id, o.amount_kopecks, o.promo_code_id
    into v_order_id, v_existing_supplier_id, v_existing_package_id,
         v_existing_amount, v_existing_promo_id
  from public.orders o
  where o.customer_id = v_user_id and o.idempotency_key = p_idempotency_key;

  if v_order_id is not null then
    if v_existing_supplier_id is distinct from p_supplier_id
       or v_existing_package_id is distinct from p_package_id
       or v_existing_amount is distinct from p_expected_amount_kopecks
       or v_existing_promo_id is distinct from v_requested_promo_id then
      raise exception 'Этот ключ запроса уже использован для другого состава заказа. Начните оформление заново.'
        using errcode = 'P0001';
    end if;
    return v_order_id;
  end if;

  begin
    select pc.gigabytes, sp.price_kopecks
      into v_gb, v_price
    from public.supplier_prices sp
    join public.package_catalog pc on pc.id = sp.package_id
    join public.suppliers s on s.id = sp.supplier_id
    where sp.supplier_id = p_supplier_id
      and sp.package_id = p_package_id
      and sp.is_active and pc.is_active and s.is_active;
    if not found then
      raise exception 'Предложение больше недоступно. Обновите каталог.'
        using errcode = 'P0001';
    end if;

    select greatest(i.total_gb - i.reserved_gb, 0)
      into v_available
    from public.supplier_inventory i
    where i.supplier_id = p_supplier_id
    for update;
    if not found or v_available < v_gb then
      raise exception 'Insufficient stock' using errcode = 'P0001';
    end if;

    if v_code is not null then
      if v_code = 'WELCOME50' then
        select count(*)::integer into v_prior_order_count
        from public.orders o
        where o.customer_id = v_user_id
          and o.created_at >= (select pc.starts_at from public.promo_codes pc where upper(pc.code) = 'WELCOME50')
          and (
            o.status not in ('cancelled'::public.order_status, 'expired'::public.order_status)
            or exists (
              select 1
              from public.audit_log al
              where al.entity_type = 'order'
                and al.entity_id = o.id
                and al.action = 'order_status_changed'
                and al.details ->> 'to' in ('paid', 'transferring', 'completed')
            )
          );
        if v_prior_order_count > 0 then
          raise exception 'WELCOME50 доступен только для первого заказа.'
            using errcode = 'P0001';
        end if;
      end if;

      update public.promo_codes
      set uses_count = uses_count + 1
      where upper(code) = v_code
        and is_active
        and (starts_at is null or starts_at <= now())
        and (ends_at is null or ends_at > now())
        and (max_uses is null or uses_count < max_uses)
        and (
          promo_type <> 'personal'
          or assigned_telegram_id = (
            select p.telegram_id
            from public.profiles p
            where p.id = v_user_id
          )
        )
      returning id, discount_percent into v_promo_id, v_discount_percent;
      if not found then
        raise exception 'Promo code is invalid, inactive, expired, or its usage limit has been reached'
          using errcode = 'P0001';
      end if;
      v_discount := least(v_price, round(v_price * v_discount_percent / 100)::integer);
    end if;

    if v_price - v_discount <> p_expected_amount_kopecks then
      raise exception 'Цена или скидка изменилась после проверки. Проверьте сумму и подтвердите заказ заново.'
        using errcode = 'P0001';
    end if;

    insert into public.orders (
      customer_id, supplier_id, package_id, gigabytes,
      amount_kopecks, original_amount_kopecks, status, idempotency_key, promo_code_id, discount_kopecks
    ) values (
      v_user_id, p_supplier_id, p_package_id, v_gb,
      v_price - v_discount, v_price, 'reserved', p_idempotency_key, v_promo_id, v_discount
    ) returning id into v_order_id;

    update public.supplier_inventory
    set reserved_gb = reserved_gb + v_gb, updated_at = now()
    where supplier_id = p_supplier_id;

    insert into public.inventory_reservations (
      order_id, supplier_id, gigabytes, expires_at
    ) values (
      v_order_id, p_supplier_id, v_gb, 'infinity'::timestamptz
    );

    return v_order_id;
  exception
    when unique_violation then
      select o.id, o.supplier_id, o.package_id, o.amount_kopecks, o.promo_code_id
        into v_order_id, v_existing_supplier_id, v_existing_package_id,
             v_existing_amount, v_existing_promo_id
      from public.orders o
      where o.customer_id = v_user_id
        and o.idempotency_key = p_idempotency_key;

      if v_order_id is not null then
        if v_existing_supplier_id is distinct from p_supplier_id
           or v_existing_package_id is distinct from p_package_id
           or v_existing_amount is distinct from p_expected_amount_kopecks
           or v_existing_promo_id is distinct from v_requested_promo_id then
          raise exception 'Этот ключ запроса уже использован для другого состава заказа. Начните оформление заново.'
            using errcode = 'P0001';
        end if;
        return v_order_id;
      end if;
      raise;
  end;
end;
$$;

revoke all on function public.create_order_with_promo(uuid, uuid, uuid, text, integer) from public, anon;
grant execute on function public.create_order_with_promo(uuid, uuid, uuid, text, integer) to authenticated;

