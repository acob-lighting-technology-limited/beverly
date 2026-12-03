alter table public.pue_appliance_sales
  add column terms_version text,
  add column terms_accepted_at timestamptz,
  add constraint pue_appliance_terms_evidence check ((terms_version is null) = (terms_accepted_at is null));

-- A customer-portal enrolment alone is not a Management → Accounts mapping.
create function public.pue_management_account_meters()
returns table(customer_id uuid, meter_id text)
language sql stable security invoker set search_path = public as $$
  select c.id, b.meter_id
  from public.account_bindings b
  join public.customers c on c.upstream_id = b.customer_id
    and c.oem_id = b.oem_id and upper(c.site_code) = upper(b.station_id)
  where b.status = 'active' and c.status = 'active' and nullif(btrim(b.meter_id), '') is not null
  union
  select c.id, m.meter_sn
  from public.meters m
  join public.accounts a on a.id = m.account_id and a.customer_id = m.customer_id
    and a.oem_id = m.oem_id and a.site_code = m.site_code
  join public.customers c on c.id = a.customer_id and c.oem_id = a.oem_id
  where m.status = 'active' and a.status = 'active' and c.status = 'active'
    and nullif(btrim(m.meter_sn), '') is not null
$$;

create function public.pue_search_metered_customers(p_query text)
returns table(id uuid, full_name text, phone text, email text, status text, meters text[])
language sql stable security invoker set search_path = public as $$
  select c.id, coalesce(c.full_name, c.name, c.customer_name)::text, c.phone::text,
    c.email::text, c.status::text, array_agg(link.meter_id order by link.meter_id)
  from public.pue_management_account_meters() link
  join public.customers c on c.id = link.customer_id
  group by c.id
  having concat_ws(' ', c.full_name, c.name, c.customer_name, c.phone, c.email) ilike '%' || p_query || '%'
    or bool_or(link.meter_id ilike '%' || p_query || '%')
  order by bool_or(link.meter_id = p_query) desc, coalesce(c.full_name, c.name, c.customer_name), c.id
  limit 10
$$;

create function public.pue_register_appliance_sale(
  p_appliance_id uuid, p_customer_id uuid, p_meter_id text, p_sale_type text,
  p_total_minor bigint, p_deposit_minor bigint, p_deposit_method text, p_actor uuid,
  p_term_months integer, p_first_due_on date, p_overdue_action text, p_grace_days integer,
  p_contact_phone text, p_terms_version text
) returns public.pue_appliance_sales
language plpgsql security invoker set search_path = public as $$
declare
  v_sale public.pue_appliance_sales;
begin
  if p_terms_version is distinct from 'pue-sale-v1' then
    raise exception 'terms_required' using errcode = 'P0002';
  end if;
  if not exists (
    select 1 from public.pue_management_account_meters() link
    where link.customer_id = p_customer_id and link.meter_id = p_meter_id
  ) then
    raise exception 'meter_not_on_customer' using errcode = 'P0002';
  end if;
  v_sale := public.pue_sell_appliance_with_contact(p_appliance_id, p_customer_id, p_meter_id,
    p_sale_type, p_total_minor, p_deposit_minor, p_deposit_method, p_actor, p_term_months,
    p_first_due_on, p_overdue_action, p_grace_days, p_contact_phone);
  update public.pue_appliance_sales set terms_version = p_terms_version, terms_accepted_at = now()
    where id = v_sale.id returning * into v_sale;
  return v_sale;
end $$;

revoke execute on function public.pue_management_account_meters() from public, anon, authenticated;
grant execute on function public.pue_management_account_meters() to service_role;
revoke execute on function public.pue_search_metered_customers(text) from public, anon, authenticated;
grant execute on function public.pue_search_metered_customers(text) to service_role;
revoke execute on function public.pue_register_appliance_sale(uuid,uuid,text,text,bigint,bigint,text,uuid,integer,date,text,integer,text,text)
  from public, anon, authenticated;
grant execute on function public.pue_register_appliance_sale(uuid,uuid,text,text,bigint,bigint,text,uuid,integer,date,text,integer,text,text)
  to service_role;

alter table public.pue_appliance_paystack_attempts
  drop constraint pue_appliance_paystack_attempts_instalment_ids_check,
  add constraint pue_appliance_paystack_attempts_instalment_ids_check check (cardinality(instalment_ids) <= 24);

create table if not exists public.pue_appliance_stock_events (
  id bigint generated always as identity primary key,
  appliance_id uuid not null references public.pue_appliances(id) on delete cascade,
  from_status text,
  to_status text not null,
  from_site_id uuid,
  to_site_id uuid,
  created_at timestamptz not null default now()
);
create index pue_appliance_stock_events_unit_idx on public.pue_appliance_stock_events(appliance_id, created_at desc);
alter table public.pue_appliance_stock_events enable row level security;
create policy pue_appliance_stock_events_deny_clients on public.pue_appliance_stock_events
  for all to anon, authenticated using (false) with check (false);
revoke all on public.pue_appliance_stock_events from anon, authenticated;
grant select, insert on public.pue_appliance_stock_events to service_role;

create function public.pue_record_appliance_stock_event()
returns trigger language plpgsql security invoker set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into public.pue_appliance_stock_events(appliance_id,to_status,to_site_id)
      values(new.id,new.status,new.site_id);
  elsif (old.status, old.site_id) is distinct from (new.status, new.site_id) then
    insert into public.pue_appliance_stock_events(appliance_id,from_status,to_status,from_site_id,to_site_id)
      values(new.id,old.status,new.status,old.site_id,new.site_id);
  end if;
  return new;
end $$;
revoke execute on function public.pue_record_appliance_stock_event() from public, anon, authenticated;
grant execute on function public.pue_record_appliance_stock_event() to service_role;
create trigger pue_appliance_stock_event after insert or update of status, site_id on public.pue_appliances
  for each row execute function public.pue_record_appliance_stock_event();

-- Record the full balance and its receipt in the same transaction.
create function public.pue_record_appliance_balance(
  p_sale_id uuid, p_amount_minor bigint, p_method text, p_reference text,
  p_receipt_path text, p_note text, p_key text, p_actor uuid
) returns public.pue_appliance_sales
language plpgsql security invoker set search_path = public as $$
declare
  v_sale public.pue_appliance_sales;
  v_existing public.pue_appliance_payments;
  v_balance bigint;
begin
  select * into v_sale from public.pue_appliance_sales where id = p_sale_id for update;
  if not found then raise exception 'sale_not_found' using errcode = 'P0002'; end if;
  if v_sale.term_months is not null then raise exception 'instalments_required' using errcode = 'P0002'; end if;
  select * into v_existing from public.pue_appliance_payments where idempotency_key = p_key;
  if found then
    if v_existing.sale_id <> p_sale_id or v_existing.amount_minor <> p_amount_minor then
      raise exception 'idempotency_conflict' using errcode = 'P0002';
    end if;
    return v_sale;
  end if;
  if v_sale.status <> 'active' then raise exception 'sale_not_active' using errcode = 'P0002'; end if;
  select v_sale.total_minor - coalesce(sum(amount_minor), 0) into v_balance
    from public.pue_appliance_payments where sale_id = p_sale_id;
  if v_balance <= 0 or v_balance <> p_amount_minor then raise exception 'balance_changed' using errcode = 'P0002'; end if;
  if p_method <> 'paystack' and exists (
    select 1 from public.pue_appliance_paystack_attempts where sale_id = p_sale_id
    and status in ('initialized', 'needs_review')
  ) then raise exception 'checkout_pending' using errcode = 'P0002'; end if;
  insert into public.pue_appliance_payments
    (sale_id, amount_minor, method, reference, receipt_path, note, idempotency_key, recorded_by)
  values (p_sale_id, p_amount_minor, p_method, p_reference, p_receipt_path, p_note, p_key, p_actor);
  update public.pue_appliance_sales set status = 'completed', ended_at = now()
    where id = p_sale_id returning * into v_sale;
  return v_sale;
end $$;
revoke execute on function public.pue_record_appliance_balance(uuid,bigint,text,text,text,text,text,uuid)
  from public, anon, authenticated;
grant execute on function public.pue_record_appliance_balance(uuid,bigint,text,text,text,text,text,uuid)
  to service_role;

-- Serialize checkout creation with payment and sale closure on the sale row.
create function public.pue_guard_appliance_checkout()
returns trigger language plpgsql security invoker set search_path = public as $$
declare
  v_sale public.pue_appliance_sales;
  v_balance bigint;
  v_months integer;
begin
  select * into v_sale from public.pue_appliance_sales where id = new.sale_id for update;
  if not found or v_sale.status <> 'active' then raise exception 'sale_not_active' using errcode = 'P0002'; end if;
  if exists (select 1 from public.pue_appliance_paystack_attempts
    where sale_id = new.sale_id and status in ('initialized','needs_review'))
  then raise exception 'checkout_pending' using errcode = 'P0002'; end if;
  if cardinality(new.instalment_ids) = 0 and v_sale.term_months is null then
    select v_sale.total_minor - coalesce(sum(amount_minor),0) into v_balance
      from public.pue_appliance_payments where sale_id = new.sale_id;
  else
    select count(*), coalesce(sum(amount_minor - paid_minor),0) into v_months, v_balance
      from public.pue_appliance_instalments where sale_id = new.sale_id
      and status = 'scheduled' and id = any(new.instalment_ids);
    if v_months = 0 or v_months <> cardinality(new.instalment_ids) then
      raise exception 'invalid_instalments' using errcode = 'P0002';
    end if;
  end if;
  if v_balance <= 0 or v_balance <> new.amount_minor then raise exception 'balance_changed' using errcode = 'P0002'; end if;
  return new;
end $$;
revoke execute on function public.pue_guard_appliance_checkout() from public, anon, authenticated;
grant execute on function public.pue_guard_appliance_checkout() to service_role;
create trigger pue_guard_appliance_checkout before insert on public.pue_appliance_paystack_attempts
  for each row execute function public.pue_guard_appliance_checkout();

create function public.pue_guard_manual_appliance_payment()
returns trigger language plpgsql security invoker set search_path = public as $$
begin
  perform 1 from public.pue_appliance_sales where id = new.sale_id for update;
  if exists (select 1 from public.pue_appliance_paystack_attempts
    where sale_id = new.sale_id and status in ('initialized','needs_review'))
  then raise exception 'checkout_pending' using errcode = 'P0002'; end if;
  return new;
end $$;
revoke execute on function public.pue_guard_manual_appliance_payment() from public, anon, authenticated;
grant execute on function public.pue_guard_manual_appliance_payment() to service_role;
create trigger pue_guard_manual_appliance_payment before insert on public.pue_appliance_payments
  for each row when (new.method <> 'paystack') execute function public.pue_guard_manual_appliance_payment();

create function public.pue_resolve_paid_month_followup()
returns trigger language plpgsql security invoker set search_path = public as $$
begin
  update public.pue_appliance_recovery_cases
    set status = 'resolved', resolved_at = now(), resolution = 'Scheduled repayment settled'
    where sale_id = new.sale_id and case_type = 'overdue' and reason = 'instalment:' || new.id
      and status not in ('resolved','cancelled');
  return new;
end $$;
revoke execute on function public.pue_resolve_paid_month_followup() from public, anon, authenticated;
grant execute on function public.pue_resolve_paid_month_followup() to service_role;
create trigger pue_resolve_paid_month_followup after update of status on public.pue_appliance_instalments
  for each row when (old.status is distinct from new.status and new.status = 'paid')
  execute function public.pue_resolve_paid_month_followup();
