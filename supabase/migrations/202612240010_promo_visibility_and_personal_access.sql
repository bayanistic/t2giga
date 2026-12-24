-- T2 Giga: public, private and Telegram-personal promo codes.
alter table public.promo_codes
  add column if not exists promo_type text not null default 'private'
    check (promo_type in ('public', 'private', 'personal')),
  add column if not exists assigned_telegram_id bigint;

alter table public.promo_codes
  drop constraint if exists promo_codes_personal_recipient_check;
alter table public.promo_codes
  add constraint promo_codes_personal_recipient_check
  check (
    (promo_type = 'personal' and assigned_telegram_id is not null)
    or (promo_type in ('public', 'private') and assigned_telegram_id is null)
  );

create index if not exists promo_codes_personal_recipient_idx
  on public.promo_codes (assigned_telegram_id)
  where promo_type = 'personal';

-- Only public promo details are exposed to everyone through this function.
create or replace function public.list_public_promos()
returns table (
  id uuid,
  code text,
  discount_percent numeric,
  starts_at timestamptz,
  ends_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select pc.id, pc.code, pc.discount_percent, pc.starts_at, pc.ends_at
  from public.promo_codes pc
  where pc.promo_type = 'public'
    and pc.is_active
    and (pc.starts_at is null or pc.starts_at <= now())
    and (pc.ends_at is null or pc.ends_at > now())
    and (pc.max_uses is null or pc.uses_count < pc.max_uses)
  order by pc.created_at desc;
$$;

-- Personal codes are returned only for the currently authenticated Telegram profile.
create or replace function public.list_my_personal_promos()
returns table (
  id uuid,
  code text,
  discount_percent numeric,
  starts_at timestamptz,
  ends_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select pc.id, pc.code, pc.discount_percent, pc.starts_at, pc.ends_at
  from public.promo_codes pc
  join public.profiles p on p.telegram_id = pc.assigned_telegram_id
  where p.id = auth.uid()
    and pc.promo_type = 'personal'
    and pc.is_active
    and (pc.starts_at is null or pc.starts_at <= now())
    and (pc.ends_at is null or pc.ends_at > now())
    and (pc.max_uses is null or pc.uses_count < pc.max_uses)
  order by pc.created_at desc;
$$;

revoke all on function public.list_public_promos() from public;
grant execute on function public.list_public_promos() to anon, authenticated;
revoke all on function public.list_my_personal_promos() from public, anon;
grant execute on function public.list_my_personal_promos() to authenticated;

create or replace function public.create_order_with_promo(
  p_supplier_id uuid,
  p_package_id uuid,
  p_idempotency_key uuid,
  p_promo_code text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_order_id uuid;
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

  select o.id into v_order_id
  from public.orders o
  where o.customer_id = v_user_id and o.idempotency_key = p_idempotency_key;
  if v_order_id is not null then
    return v_order_id;
  end if;

  select pc.gigabytes, sp.price_kopecks
    into v_gb, v_price
  from public.supplier_prices sp
  join public.package_catalog pc on pc.id = sp.package_id
  join public.suppliers s on s.id = sp.supplier_id
  where sp.supplier_id = p_supplier_id
    and sp.package_id = p_package_id
    and sp.is_active and pc.is_active and s.is_active;
  if not found then
    raise exception 'Offer is unavailable' using errcode = 'P0001';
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
          select p.telegram_id from public.profiles p where p.id = v_user_id
        )
      )
    returning id, discount_percent into v_promo_id, v_discount_percent;
    if not found then
      raise exception 'Promo code is invalid, inactive, expired, or its usage limit has been reached'
        using errcode = 'P0001';
    end if;
    v_discount := least(v_price, round(v_price * v_discount_percent / 100)::integer);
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
    v_order_id, p_supplier_id, v_gb, now() + interval '30 minutes'
  );

  return v_order_id;
end;
$$;


revoke all on function public.create_order_with_promo(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.create_order_with_promo(uuid, uuid, uuid, text) to authenticated;
