-- Consolidate overlapping SELECT policies while preserving the same visibility
-- and owner write permissions. This reduces repeated permissive-policy evaluation.

-- Historical reviews: published rows remain public; owner retains access to all.
drop policy if exists historical_reviews_owner_read on public.historical_reviews;
drop policy if exists historical_reviews_public_read on public.historical_reviews;
create policy historical_reviews_read_public_or_owner on public.historical_reviews
  for select to anon, authenticated
  using (is_published or (select is_owner()));

-- GB refunds: customer sees own refunds; owner sees all.
drop policy if exists order_refunds_customer_read_own on public.order_refunds;
drop policy if exists order_refunds_owner_read on public.order_refunds;
create policy order_refunds_customer_or_owner_read on public.order_refunds
  for select to authenticated
  using (customer_id = (select auth.uid()) or (select is_owner()));

-- Package catalog: active packages are public; owner retains full management.
drop policy if exists packages_owner_all on public.package_catalog;
drop policy if exists packages_read_active on public.package_catalog;
create policy packages_read_active_or_owner on public.package_catalog
  for select to anon, authenticated
  using (is_active or (select is_owner()));
create policy packages_owner_insert on public.package_catalog
  for insert to authenticated with check ((select is_owner()));
create policy packages_owner_update on public.package_catalog
  for update to authenticated using ((select is_owner())) with check ((select is_owner()));
create policy packages_owner_delete on public.package_catalog
  for delete to authenticated using ((select is_owner()));

-- Partner offers: active offers are public; owner retains full management.
drop policy if exists partner_offers_owner_manage on public.partner_offers;
drop policy if exists partner_offers_public_read on public.partner_offers;
create policy partner_offers_read_active_or_owner on public.partner_offers
  for select to anon, authenticated
  using (is_active or (select is_owner()));
create policy partner_offers_owner_insert on public.partner_offers
  for insert to authenticated with check ((select is_owner()));
create policy partner_offers_owner_update on public.partner_offers
  for update to authenticated using ((select is_owner())) with check ((select is_owner()));
create policy partner_offers_owner_delete on public.partner_offers
  for delete to authenticated using ((select is_owner()));

-- Partner refunds: customer sees own refunds; owner sees all.
drop policy if exists partner_order_refunds_customer_read on public.partner_order_refunds;
drop policy if exists partner_order_refunds_owner_read on public.partner_order_refunds;
create policy partner_order_refunds_customer_or_owner_read on public.partner_order_refunds
  for select to authenticated
  using (customer_id = (select auth.uid()) or (select is_owner()));

-- Promo codes: preserve authenticated-only visibility and owner management.
drop policy if exists promos_owner_all on public.promo_codes;
drop policy if exists promos_read_public_or_owner on public.promo_codes;
create policy promos_read_public_or_owner on public.promo_codes
  for select to authenticated
  using (
    (promo_type = 'public' and is_active
      and (starts_at is null or starts_at <= now())
      and (ends_at is null or ends_at > now()))
    or (select is_owner())
  );
create policy promos_owner_insert on public.promo_codes
  for insert to authenticated with check ((select is_owner()));
create policy promos_owner_update on public.promo_codes
  for update to authenticated using ((select is_owner())) with check ((select is_owner()));
create policy promos_owner_delete on public.promo_codes
  for delete to authenticated using ((select is_owner()));

-- Public sales journal is already publicly readable. Keep public read and
-- replace the overlapping owner ALL policy with owner-only write policies.
drop policy if exists journal_owner_all on public.public_sales_journal;
create policy journal_owner_insert on public.public_sales_journal
  for insert to authenticated with check ((select is_owner()));
create policy journal_owner_update on public.public_sales_journal
  for update to authenticated using ((select is_owner())) with check ((select is_owner()));
create policy journal_owner_delete on public.public_sales_journal
  for delete to authenticated using ((select is_owner()));

-- Supplier prices: active supplier prices remain public; owner retains management.
drop policy if exists prices_owner_all on public.supplier_prices;
drop policy if exists prices_read_active on public.supplier_prices;
create policy prices_read_active_or_owner on public.supplier_prices
  for select to anon, authenticated
  using (
    (is_active and exists (
      select 1 from public.suppliers s
      where s.id = supplier_prices.supplier_id and s.is_active
    ))
    or (select is_owner())
  );
create policy prices_owner_insert on public.supplier_prices
  for insert to authenticated with check ((select is_owner()));
create policy prices_owner_update on public.supplier_prices
  for update to authenticated using ((select is_owner())) with check ((select is_owner()));
create policy prices_owner_delete on public.supplier_prices
  for delete to authenticated using ((select is_owner()));

-- Suppliers: active suppliers remain public; owner retains management.
drop policy if exists suppliers_owner_all on public.suppliers;
drop policy if exists suppliers_read_active on public.suppliers;
create policy suppliers_read_active_or_owner on public.suppliers
  for select to anon, authenticated
  using (is_active or (select is_owner()));
create policy suppliers_owner_insert on public.suppliers
  for insert to authenticated with check ((select is_owner()));
create policy suppliers_owner_update on public.suppliers
  for update to authenticated using ((select is_owner())) with check ((select is_owner()));
create policy suppliers_owner_delete on public.suppliers
  for delete to authenticated using ((select is_owner()));
