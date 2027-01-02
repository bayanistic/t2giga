-- Use PostgreSQL's cryptographically strong UUID generator for participant selection.
-- Keep the draw owner-only, atomic, and fully audited as before.
create or replace function public.savings_pot_draw()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_cycle public.savings_pot_cycles%rowtype;
  v_winner_id uuid;
  v_winner_name text;
  v_count integer;
  v_overflow bigint;
begin
  if v_actor is null or not public.is_owner() then
    raise exception 'Owner access required' using errcode = '42501';
  end if;

  select * into v_cycle
  from public.savings_pot_cycles
  where status = 'active'
  for update;
  if not found then
    raise exception 'No active savings pot cycle exists' using errcode = 'P0001';
  end if;
  if v_cycle.balance_kopecks < v_cycle.target_kopecks then
    raise exception 'The savings pot has not reached its target' using errcode = '55000';
  end if;

  select count(*)::integer into v_count
  from public.savings_pot_participants
  where cycle_id = v_cycle.id;
  if v_count < 1 then
    raise exception 'There are no participants in this cycle' using errcode = '55000';
  end if;

  select customer_id, public_display_name
    into v_winner_id, v_winner_name
  from public.savings_pot_participants
  where cycle_id = v_cycle.id
  order by pg_catalog.gen_random_uuid()
  limit 1;

  v_overflow := v_cycle.balance_kopecks - v_cycle.target_kopecks;
  update public.savings_pot_cycles
  set status = 'drawn',
      participant_count = v_count,
      winner_customer_id = v_winner_id,
      winner_display_name = v_winner_name,
      drawn_amount_kopecks = v_cycle.target_kopecks,
      overflow_kopecks = v_overflow,
      balance_kopecks = v_cycle.target_kopecks,
      completed_at = now()
  where id = v_cycle.id;

  insert into public.savings_pot_cycles(target_kopecks,balance_kopecks,rollover_kopecks)
  values (50000,v_overflow,v_overflow);

  insert into public.audit_log(actor_id,action,entity_type,entity_id,details)
  values (v_actor,'savings_pot_drawn','savings_pot_cycle',v_cycle.id,
    jsonb_build_object('cycle_number',v_cycle.cycle_number,'winner_display_name',v_winner_name,
      'target_kopecks',v_cycle.target_kopecks,'overflow_kopecks',v_overflow,'participant_count',v_count));

  return jsonb_build_object('cycle_number',v_cycle.cycle_number,'winner_display_name',v_winner_name,
    'drawn_amount_kopecks',v_cycle.target_kopecks,'overflow_kopecks',v_overflow,'participant_count',v_count);
end;
$$;
