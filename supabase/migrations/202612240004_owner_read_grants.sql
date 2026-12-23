-- T2 Giga: grant owner read access to protected operational tables.
-- RLS policies from the initial migration restrict these rows to the owner.
-- Ordinary authenticated customers still cannot read inventory, reservations, or audit data.

grant select on public.supplier_inventory,
  public.inventory_reservations,
  public.audit_log
to authenticated;
