-- Happy Savings Pot: private participation ledger, automatic draw and public winner archive.
-- Amounts are stored in kopecks. The first target and every subsequent target are 500 RUB.

create table if not exists public.savings_pot_cycles (
  id uuid primary key default gen_random_uuid(),
  cycle_number bigint generated always as identity unique,
  target_kopecks integer not null default 50000 check (target_kopecks > 0),
  balance_kopecks bigint not null default 0 check (balance_kopecks >= 0),
  rollover_kopecks bigint not null default 0 check (rollover_kopecks >= 0),
  drawn_amount_kopecks bigint check (drawn_amount_kopecks is null or drawn_amount_kopecks >= 0),
  overflow_kopecks bigint not null default 0 check (overflow_kopecks >= 0),
  status text not null default 'active' check (status in ('active', 'drawn')),
  participant_count integer,
  winner_customer_id uuid references public.profiles(id) on delete set null,
  winner_display_name text,
  prize_choice text check (prize_choice is null or prize_choice in ('ozon', 'wildberries', 'yandex_market', 'cash')),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  check (
    (status = 'active' and completed_at is null and winner_customer_id is null)
    or
    (status = 'drawn' and completed_at is not null and winner_customer_id is not null and winner_display_name is not null)
  )
);

create unique index if not exists savings_pot_one_active_cycle
  on public.savings_pot_cycles ((status))
  where status = 'active';

create table if not exists public.savings_pot_participants (
  cycle_id uuid not null references public.savings_pot_cycles(id) on delete restrict,
  customer_id uuid not null references public.profiles(id) on delete restrict,
  public_display_name text not null check (char_length(btrim(public_display_name)) between 2 and 32),
  joined_at timestamptz not null default now(),
  primary key (cycle_id, customer_id)
);

create table if not exists public.savings_pot_contributions (
  order_id uuid primary key references public.orders(id) on delete restrict,
  cycle_id uuid not null references public.savings_pot_cycles(id) on delete restrict,
  customer_id uuid not null references public.profiles(id) on delete restrict,
  amount_kopecks integer not null check (amount_kopecks > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.savings_pot_cycles enable row level security;
alter table public.savings_pot_participants enable row level security;
alter table public.savings_pot_contributions enable row level security;

revoke all on public.savings_pot_cycles, public.savings_pot_participants, public.savings_pot_contributions from anon, authenticated;
grant select on public.savings_pot_cycles, public.savings_pot_participants, public.savings_pot_contributions to authenticated;

drop policy if exists savings_pot_cycles_owner_read on public.savings_pot_cycles;
create policy savings_pot_cycles_owner_read on public.savings_pot_cycles
for select to authenticated using ((select public.is_owner()));

drop policy if exists savings_pot_participants_owner_read on public.savings_pot_participants;
create policy savings_pot_participants_owner_read on public.savings_pot_participants
for select to authenticated using ((select public.is_owner()));

drop policy if exists savings_pot_contributions_owner_read on public.savings_pot_contributions;
create policy savings_pot_contributions_owner_read on public.savings_pot_contributions
for select to authenticated using ((select public.is_owner()));

insert into public.savings_pot_cycles(target_kopecks, balance_kopecks, rollover_kopecks)
select 50000, 0, 0
where not exists (select 1 from public.savings_pot_cycles where status = 'active');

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

  if v_cycle.id is not null and v_cycle.status = 'active' then
    select c.* into v_cycle
    from public.savings_pot_cycles c
    where c.id = v_cycle.id
    for update;

    if v_cycle.balance_kopecks >= v_cycle.target_kopecks then
      select count(*)::integer into v_participant_count
      from public.savings_pot_participants p
      where p.cycle_id = v_cycle.id;

      if v_participant_count > 0 then
        select p.customer_id, p.public_display_name
          into v_winner_id, v_winner_name
        from public.savings_pot_participants p
        where p.cycle_id = v_cycle.id
        order by random()
        limit 1;

        v_rollover := v_cycle.balance_kopecks - v_cycle.target_kopecks;

        update public.savings_pot_cycles
        set status = 'drawn',
            participant_count = v_participant_count,
            winner_customer_id = v_winner_id,
            winner_display_name = v_winner_name,
            drawn_amount_kopecks = v_cycle.target_kopecks,
            overflow_kopecks = v_rollover,
            balance_kopecks = v_cycle.target_kopecks,
            completed_at = now()
        where id = v_cycle.id;

        insert into public.savings_pot_cycles(
          target_kopecks, balance_kopecks, rollover_kopecks
        ) values (50000, v_rollover, v_rollover);

        v_drawn := true;
        v_status := 'draw_completed';
      end if;
    end if;
  end if;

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

create or replace function public.savings_pot_public_state()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'active', (
      select jsonb_build_object(
        'target_kopecks', c.target_kopecks,
        'balance_kopecks', c.balance_kopecks,
        'rollover_kopecks', c.rollover_kopecks,
        'cycle_number', c.cycle_number
      )
      from public.savings_pot_cycles c
      where c.status = 'active'
      order by c.cycle_number desc
      limit 1
    ),
    'archive', coalesce((
      select jsonb_agg(jsonb_build_object(
        'cycle_number', c.cycle_number,
        'target_kopecks', c.target_kopecks,
        'balance_kopecks', c.balance_kopecks,
        'drawn_amount_kopecks', c.drawn_amount_kopecks,
        'overflow_kopecks', c.overflow_kopecks,
        'participant_count', c.participant_count,
        'winner_display_name', c.winner_display_name,
        'prize_choice', c.prize_choice,
        'is_winner', c.winner_customer_id = auth.uid(),
        'completed_at', c.completed_at
      ) order by c.cycle_number desc)
      from public.savings_pot_cycles c
      where c.status = 'drawn'
    ), '[]'::jsonb)
  );
$$;

create or replace function public.savings_pot_owner_state()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_owner() then
    raise exception 'Owner access required' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'active', (
      select jsonb_build_object(
        'id', c.id,
        'cycle_number', c.cycle_number,
        'target_kopecks', c.target_kopecks,
        'balance_kopecks', c.balance_kopecks,
        'rollover_kopecks', c.rollover_kopecks
      )
      from public.savings_pot_cycles c
      where c.status = 'active'
      order by c.cycle_number desc
      limit 1
    ),
    'participants', coalesce((
      select jsonb_agg(jsonb_build_object(
        'customer_id', p.customer_id,
        'public_display_name', p.public_display_name,
        'joined_at', p.joined_at
      ) order by p.joined_at)
      from public.savings_pot_participants p
      join public.savings_pot_cycles c on c.id = p.cycle_id
      where c.status = 'active'
    ), '[]'::jsonb),
    'archive', coalesce((
      select jsonb_agg(jsonb_build_object(
        'cycle_number', c.cycle_number,
        'balance_kopecks', c.balance_kopecks,
        'participant_count', c.participant_count,
        'winner_customer_id', c.winner_customer_id,
        'winner_display_name', c.winner_display_name,
        'prize_choice', c.prize_choice,
        'completed_at', c.completed_at,
        'participants', coalesce((
          select jsonb_agg(jsonb_build_object(
            'customer_id', p.customer_id,
            'public_display_name', p.public_display_name,
            'joined_at', p.joined_at
          ) order by p.joined_at)
          from public.savings_pot_participants p
          where p.cycle_id = c.id
        ), '[]'::jsonb)
      ) order by c.cycle_number desc)
      from public.savings_pot_cycles c
      where c.status = 'drawn'
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.savings_pot_choose_prize(
  p_cycle_number bigint,
  p_prize_choice text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if p_prize_choice is null or p_prize_choice not in ('ozon', 'wildberries', 'yandex_market', 'cash') then
    raise exception 'Unsupported prize choice' using errcode = '22023';
  end if;

  update public.savings_pot_cycles
  set prize_choice = p_prize_choice
  where cycle_number = p_cycle_number
    and status = 'drawn'
    and winner_customer_id = v_user_id
    and prize_choice is null;

  if not found then
    raise exception 'Prize cannot be selected for this draw' using errcode = '42501';
  end if;
end;
$$;

revoke all on function public.savings_pot_public_state() from public;
grant execute on function public.savings_pot_public_state() to anon, authenticated;
revoke all on function public.savings_pot_owner_state() from public, anon;
grant execute on function public.savings_pot_owner_state() to authenticated;
revoke all on function public.savings_pot_choose_prize(bigint, text) from public, anon;
grant execute on function public.savings_pot_choose_prize(bigint, text) to authenticated;
