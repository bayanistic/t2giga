-- Add indexes for foreign-key columns that do not have a covering index.
-- These indexes support parent-row updates/deletes and joins. No data is changed.
create index if not exists audit_log_actor_id_idx on public.audit_log (actor_id);
create index if not exists historical_reviews_supplier_id_idx on public.historical_reviews (supplier_id);
create index if not exists inventory_reservations_order_supplier_gigabytes_idx on public.inventory_reservations (order_id, supplier_id, gigabytes);
create index if not exists inventory_reservations_supplier_id_idx on public.inventory_reservations (supplier_id);
create index if not exists order_refunds_completed_by_idx on public.order_refunds (completed_by);
create index if not exists order_refunds_customer_id_idx on public.order_refunds (customer_id);
create index if not exists order_refunds_savings_pot_cycle_id_idx on public.order_refunds (savings_pot_cycle_id);
create index if not exists orders_package_gigabytes_idx on public.orders (package_id, gigabytes);
create index if not exists orders_promo_code_id_idx on public.orders (promo_code_id);
create index if not exists orders_supplier_id_idx on public.orders (supplier_id);
create index if not exists partner_order_refunds_completed_by_idx on public.partner_order_refunds (completed_by);
create index if not exists payment_settings_updated_by_idx on public.payment_settings (updated_by);
create index if not exists public_name_requests_reviewed_by_idx on public.public_name_requests (reviewed_by);
create index if not exists public_sales_journal_supplier_id_idx on public.public_sales_journal (supplier_id);
create index if not exists reviews_customer_id_idx on public.reviews (customer_id);
create index if not exists reviews_order_customer_supplier_idx on public.reviews (order_id, customer_id, supplier_id);
create index if not exists savings_pot_contributions_customer_id_idx on public.savings_pot_contributions (customer_id);
create index if not exists savings_pot_contributions_cycle_id_idx on public.savings_pot_contributions (cycle_id);
create index if not exists savings_pot_cycles_winner_customer_id_idx on public.savings_pot_cycles (winner_customer_id);
create index if not exists savings_pot_participants_customer_id_idx on public.savings_pot_participants (customer_id);
create index if not exists supplier_prices_package_id_idx on public.supplier_prices (package_id);
create index if not exists telegram_broadcast_deliveries_profile_id_idx on public.telegram_broadcast_deliveries (profile_id);
create index if not exists telegram_broadcasts_owner_id_idx on public.telegram_broadcasts (owner_id);
