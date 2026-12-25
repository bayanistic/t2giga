-- Restrict direct promo-code reads to public codes and the owner.
-- Personal and private codes remain available through their scoped RPCs.
drop policy if exists "promos_read_active" on public.promo_codes;

create policy "promos_read_public_or_owner" on public.promo_codes
for select to authenticated
using (
  (
    promo_type = 'public'
    and is_active
    and (starts_at is null or starts_at <= now())
    and (ends_at is null or ends_at > now())
  )
  or (select public.is_owner())
);
