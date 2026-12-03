alter table public.pue_appliance_paystack_attempts add column assisted_instructions jsonb;

create index pue_paystack_review_queue_idx on public.pue_appliance_paystack_attempts (created_at desc, reference)
  where status in ('initialized', 'needs_review');

alter table public.pue_appliance_sales add column legacy_reconciliation jsonb;

create function public.pue_reconcile_legacy_plan(p_sale uuid, p_actor uuid, p_evidence text, p_term integer, p_months jsonb)
returns void language plpgsql security invoker set search_path = public as $$
declare
  v_sale public.pue_appliance_sales;
  v_count integer;
  v_balance bigint;
  v_sum bigint;
  v_first date;
  v_dates integer;
  v_min bigint;
begin
  select * into v_sale from public.pue_appliance_sales where id = p_sale for update;
  if not found or v_sale.status <> 'active' or v_sale.sale_type <> 'instalment' or v_sale.term_months is not null
    or nullif(btrim(p_evidence), '') is null or p_actor is null
    or exists (select 1 from public.pue_appliance_instalments where sale_id = p_sale)
    or exists (select 1 from public.pue_appliance_paystack_attempts where sale_id = p_sale and status in ('initialized','needs_review'))
  then raise exception 'legacy_plan_not_eligible' using errcode = 'P0002'; end if;
  select count(*), sum(amount_minor), min(due_on), count(distinct due_on), min(amount_minor)
    into v_count, v_sum, v_first, v_dates, v_min
    from jsonb_to_recordset(p_months) as month(due_on date, amount_minor bigint);
  select v_sale.total_minor - coalesce(sum(amount_minor), 0) into v_balance
    from public.pue_appliance_payments where sale_id = p_sale;
  if p_term is null or p_term not in (13,18,24) or v_count < 1 or v_count > p_term
    or v_dates <> v_count or v_min <= 0 or v_sum is distinct from v_balance
    or exists (select 1 from jsonb_to_recordset(p_months) as month(due_on date, amount_minor bigint) where amount_minor is null)
  then raise exception 'legacy_schedule_mismatch' using errcode = 'P0002'; end if;
  insert into public.pue_appliance_instalments(sale_id, instalment_number, due_on, amount_minor)
    select p_sale, row_number() over (order by due_on), due_on, amount_minor
    from jsonb_to_recordset(p_months) as month(due_on date, amount_minor bigint);
  update public.pue_appliance_sales set term_months = p_term, first_due_on = v_first,
    legacy_reconciliation = jsonb_build_object('actor', p_actor, 'at', now(), 'evidence', p_evidence, 'balance_minor', v_balance)
    where id = p_sale;
end $$;
revoke execute on function public.pue_reconcile_legacy_plan(uuid,uuid,text,integer,jsonb) from public, anon, authenticated;
grant execute on function public.pue_reconcile_legacy_plan(uuid,uuid,text,integer,jsonb) to service_role;
