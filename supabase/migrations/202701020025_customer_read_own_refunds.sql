-- Allow customers to read only their own manual GB refund records.
-- No client write privileges are granted; refund completion remains owner-only.
grant select on table public.order_refunds to authenticated;

drop policy if exists order_refunds_customer_read_own on public.order_refunds;
create policy order_refunds_customer_read_own
on public.order_refunds
for select
to authenticated
using (customer_id = (select auth.uid()));

comment on policy order_refunds_customer_read_own on public.order_refunds
is 'Customers may read only their own refund status and confirmation; owners retain the separate owner-read policy.';
