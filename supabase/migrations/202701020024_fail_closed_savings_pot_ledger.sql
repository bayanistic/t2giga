-- Fail closed when a savings-pot reversal or correction would exceed
-- the recorded active-cycle balance. Never clamp a financial ledger to zero:
-- a mismatch must abort the entire transaction and remain visible.

do $migration$
declare
  v_definition text;
  v_old text;
  v_new text;
  v_occurrences integer;
begin
  v_definition := pg_catalog.replace(
    pg_catalog.pg_get_functiondef(
      'public.owner_set_order_received_amount(uuid, integer)'::regprocedure
    ),
    pg_catalog.chr(13) || pg_catalog.chr(10),
    pg_catalog.chr(10)
  );

  v_old := 'update public.savings_pot_cycles
      set balance_kopecks = greatest(0, balance_kopecks + v_new_overpayment - v_contribution.amount_kopecks)';
  v_new := 'if v_cycle.balance_kopecks < v_contribution.amount_kopecks then
        raise exception ''Savings pot balance is below the contribution being adjusted''
          using errcode = ''23514'';
      end if;
      update public.savings_pot_cycles
      set balance_kopecks = balance_kopecks + v_new_overpayment - v_contribution.amount_kopecks';

  v_occurrences := (
    pg_catalog.length(v_definition) -
    pg_catalog.length(pg_catalog.replace(v_definition, v_old, ''))
  ) / pg_catalog.length(v_old);

  if v_occurrences <> 1 then
    raise exception 'Expected exactly one savings contribution adjustment anchor; found %', v_occurrences;
  end if;

  v_definition := pg_catalog.replace(v_definition, v_old, v_new);
  execute v_definition;

  v_definition := pg_catalog.replace(
    pg_catalog.pg_get_functiondef(
      'public.owner_mark_order_refund_completed(uuid, text)'::regprocedure
    ),
    pg_catalog.chr(13) || pg_catalog.chr(10),
    pg_catalog.chr(10)
  );

  v_old := 'update public.savings_pot_cycles
        set balance_kopecks = greatest(0, balance_kopecks - v_contribution.amount_kopecks)';
  v_new := 'if v_cycle.balance_kopecks < v_contribution.amount_kopecks then
          raise exception ''Savings pot balance is below the contribution being reversed''
            using errcode = ''23514'';
        end if;
        update public.savings_pot_cycles
        set balance_kopecks = balance_kopecks - v_contribution.amount_kopecks';

  v_occurrences := (
    pg_catalog.length(v_definition) -
    pg_catalog.length(pg_catalog.replace(v_definition, v_old, ''))
  ) / pg_catalog.length(v_old);

  if v_occurrences <> 1 then
    raise exception 'Expected exactly one savings contribution reversal anchor; found %', v_occurrences;
  end if;

  v_definition := pg_catalog.replace(v_definition, v_old, v_new);
  execute v_definition;
end;
$migration$;

comment on function public.owner_set_order_received_amount(uuid, integer) is
  'Owner-only receipt recording and savings-pot contribution adjustment. Aborts on ledger underflow.';
comment on function public.owner_mark_order_refund_completed(uuid, text) is
  'Owner-only manual refund completion. Aborts rather than masking savings-pot ledger underflow.';
