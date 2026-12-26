-- Manual Happy Savings Pot draw and owner-recorded prize delivery.
-- Reaching the target never draws automatically; the owner starts each draw.

-- Migration 014 already created this function; replace its implementation safely.
drop function if exists public.owner_set_order_received_amount(uuid, integer);

create function public.owner_set_order_received_amount(
  p_order_id uuid,
  p_received_amount_kopecks integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_actor uuid := auth.uid();
  v_new_overpayment integer;
  v_old_overpayment integer;
  v_contribution public.savings_pot_contributions%rowtype;
  v_cycle public.savings_pot_cycles%rowtype;
  v_public_name text;
  v_winner_id uuid;
  v_winner_name text;
  v_participant_count integer;
  v_added boolean := false;
  v_drawn boolean := false;
  v_status text := 'saved';
  v_rollover bigint := 0;
begin
  if v_actor is null or not public.is_owner() then
    raise exception 'Owner access required' using errcode = '42501';
  end if;
  if p_order_id is null or p_received_amount_kopecks is null or p_received_amount_kopecks < 0 then
    raise exception 'Order and a non-negative received amount are required' using errcode = '22023';
  end if;

  select * into v_order
  from public.orders
  where id = p_order_id
  for update;

  if not found then
    raise exception 'Order not found' using errcode = 'P0002';
  end if;

  v_old_overpayment := greatest(coalesce(v_order.received_amount_kopecks, 0) - v_order.amount_kopecks, 0);
  v_new_overpayment := greatest(p_received_amount_kopecks - v_order.amount_kopecks, 0);

  select * into v_contribution
  from public.savings_pot_contributions
  where order_id = v_order.id
  for update;

  if found then
    select * into v_cycle
    from public.savings_pot_cycles
    where id = v_contribution.cycle_id
    for update;

    if v_cycle.status <> 'active' and v_new_overpayment <> v_contribution.amount_kopecks then
      raise exception 'A contribution in a completed draw cannot be changed' using errcode = '55000';
    end if;

    if v_cycle.status = 'active' then
      update public.savings_pot_cycles
      set balance_kopecks = greatest(0, balance_kopecks + v_new_overpayment - v_contribution.amount_kopecks)
      where id = v_cycle.id;

      if v_new_overpayment = 0 then
        delete from public.savings_pot_contributions where order_id = v_order.id;
      else
        update public.savings_pot_contributions
        set amount_kopecks = v_new_overpayment, updated_at = now()
        where order_id = v_order.id;
      end if;
      v_status := 'contribution_adjusted';
    end if;
  elsif v_new_overpayment > 0 then
    select p.public_display_name into v_public_name
    from public.profiles p
    where p.id = v_order.customer_id;

    if v_public_name is null or char_length(btrim(v_public_name)) not between 2 and 32 then
      v_status := 'public_name_required';
    else
      select * into v_cycle
      from public.savings_pot_cycles
      where status = 'active'
      for update;

      if not found then
        raise exception 'No active savings pot cycle exists' using errcode = 'P0001';
      end if;

      insert into public.savings_pot_participants(cycle_id, customer_id, public_display_name)
      values (v_cycle.id, v_order.customer_id, btrim(v_public_name))
      on conflict (cycle_id, customer_id)
      do update set public_display_name = excluded.public_display_name;

      insert into public.savings_pot_contributions(order_id, cycle_id, customer_id, amount_kopecks)
      values (v_order.id, v_cycle.id, v_order.customer_id, v_new_overpayment);

      update public.savings_pot_cycles
      set balance_kopecks = balance_kopecks + v_new_overpayment
      where id = v_cycle.id;

      v_added := true;
      v_status := 'contribution_added';
    end if;
  end if;

  update public.orders
  set received_amount_kopecks = p_received_amount_kopecks,
      updated_at = now()
  where id = v_order.id;

  -- Reaching the target only enables the owner's manual draw action.

  insert into public.audit_log(actor_id, action, entity_type, entity_id, details)
  values (
    v_actor,
    'order_received_amount_set',
    'order',
    v_order.id,
    jsonb_build_object(
      'previous_received_amount_kopecks', v_order.received_amount_kopecks,
      'received_amount_kopecks', p_received_amount_kopecks,
      'order_amount_kopecks', v_order.amount_kopecks,
      'overpayment_kopecks', v_new_overpayment,
      'savings_pot_status', v_status,
      'savings_pot_contribution_added', v_added,
      'savings_pot_draw_completed', v_drawn
    )
  );

  return jsonb_build_object(
    'status', v_status,
    'overpayment_kopecks', v_new_overpayment,
    'contribution_added', v_added,
    'draw_completed', v_drawn,
    'winner_display_name', v_winner_name,
    'rollover_kopecks', v_rollover,
    'public_name_required', v_status = 'public_name_required'
  );
end;
$$;


revoke all on function public.owner_set_order_received_amount(uuid, integer) from public, anon;
grant execute on function public.owner_set_order_received_amount(uuid, integer) to authenticated;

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
  order by random()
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

create or replace function public.savings_pot_set_actual_prize(
  p_cycle_number bigint,
  p_prize_choice text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_cycle public.savings_pot_cycles%rowtype;
begin
  if v_actor is null or not public.is_owner() then
    raise exception 'Owner access required' using errcode = '42501';
  end if;
  if p_prize_choice is null or p_prize_choice not in ('ozon','wildberries','yandex_market','cash') then
    raise exception 'Unsupported prize choice' using errcode = '22023';
  end if;
  select * into v_cycle from public.savings_pot_cycles
  where cycle_number = p_cycle_number and status = 'drawn'
  for update;
  if not found then
    raise exception 'Draw not found' using errcode = 'P0002';
  end if;
  update public.savings_pot_cycles set prize_choice = p_prize_choice where id = v_cycle.id;
  insert into public.audit_log(actor_id,action,entity_type,entity_id,details)
  values (v_actor,'savings_pot_actual_prize_set','savings_pot_cycle',v_cycle.id,
    jsonb_build_object('cycle_number',p_cycle_number,'prize_choice',p_prize_choice));
end;
$$;

revoke all on function public.savings_pot_draw() from public, anon;
grant execute on function public.savings_pot_draw() to authenticated;
revoke all on function public.savings_pot_set_actual_prize(bigint,text) from public, anon;
grant execute on function public.savings_pot_set_actual_prize(bigint,text) to authenticated;
drop function if exists public.savings_pot_choose_prize(bigint,text);
