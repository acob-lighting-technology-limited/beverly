-- Preserve existing agreements while allowing 1–36 repayments after the deposit.
alter table public.pue_appliance_payments add column paid_on date;

alter table public.pue_appliance_paystack_attempts
  drop constraint pue_appliance_paystack_attempts_instalment_ids_check,
  add constraint pue_appliance_paystack_attempts_instalment_ids_check
    check (cardinality(instalment_ids) <= 36);

alter table public.pue_appliance_sales drop constraint pue_appliance_sales_term_check;
alter table public.pue_appliance_sales add constraint pue_appliance_sales_term_check check (
  (sale_type = 'full' and term_months is null and first_due_on is null) or
  (sale_type = 'instalment' and ((term_months between 2 and 37 and first_due_on is not null) or (term_months is null and first_due_on is null)))
);

create function public.pue_register_flexible_appliance_sale(
  p_appliance_id uuid, p_customer_id uuid, p_meter_id text, p_sale_type text,
  p_total_minor bigint, p_deposit_minor bigint, p_deposit_method text, p_actor uuid,
  p_term_months integer, p_deposit_on date,
  p_overdue_action text, p_grace_days integer, p_contact_phone text, p_terms_version text,
  p_deposit_reference text, p_deposit_receipt_path text
) returns public.pue_appliance_sales
language plpgsql security definer set search_path = public as $$
declare
  v_appliance public.pue_appliances;
  v_sale public.pue_appliance_sales;
  v_status text;
  v_remaining bigint;
  v_base bigint;
  v_payment_id uuid;
  v_instalment_id uuid;
  v_today date := (now() at time zone 'Africa/Lagos')::date;
  i integer;
begin
  if p_terms_version is distinct from 'pue-sale-v2' then raise exception 'terms_required' using errcode = 'P0002'; end if;
  if not exists (select 1 from public.pue_management_account_meters() link where link.customer_id = p_customer_id and link.meter_id = p_meter_id) then raise exception 'meter_not_on_customer' using errcode = 'P0002'; end if;
  select * into v_appliance from public.pue_appliances where id = p_appliance_id for update;
  if not found then raise exception 'appliance_not_found' using errcode = 'P0002'; end if;
  if v_appliance.status <> 'in_stock' then raise exception 'appliance_not_available' using errcode = 'P0002'; end if;
  select status into v_status from public.customers where id = p_customer_id;
  if not found then raise exception 'customer_not_found' using errcode = 'P0002'; end if;
  if v_status is distinct from 'active' then raise exception 'customer_not_active' using errcode = 'P0002'; end if;
  if p_meter_id is not null and not exists (
    select 1 from public.pue_customer_account_meters(array[p_customer_id], null) linked
    where linked.meter_id = p_meter_id
  ) then
    raise exception 'meter_not_on_customer' using errcode = 'P0002';
  end if;
  if p_sale_type = 'instalment' then
    if p_term_months is null or p_term_months not between 2 and 37 or p_deposit_on is null then
      raise exception 'invalid_payment_plan' using errcode = 'P0002';
    end if;
    if p_deposit_on > v_today then raise exception 'invalid_deposit_date' using errcode = 'P0002'; end if;
    -- Every later month must still owe at least one kobo.
    if p_deposit_minor is null or p_deposit_minor <= 0 or p_total_minor - p_deposit_minor < p_term_months - 1 then
      raise exception 'invalid_deposit' using errcode = 'P0002';
    end if;
  end if;
  insert into public.pue_appliance_sales
    (appliance_id, customer_id, meter_id, sale_type, total_minor, deposit_minor, term_months, first_due_on, overdue_action, grace_days, created_by)
  values (p_appliance_id, p_customer_id, p_meter_id, p_sale_type, p_total_minor, p_deposit_minor,
    case when p_sale_type='instalment' then p_term_months end, case when p_sale_type='instalment' then (p_deposit_on + interval '1 month')::date end,
    p_overdue_action, p_grace_days, p_actor) returning * into v_sale;
  if p_deposit_minor > 0 then
    insert into public.pue_appliance_payments (sale_id, amount_minor, method, reference, idempotency_key, recorded_by, paid_on, note, receipt_path)
    values (v_sale.id, p_deposit_minor, coalesce(p_deposit_method,'cash'), 'deposit', 'deposit:'||v_sale.id, p_actor,
      case when p_sale_type = 'instalment' then p_deposit_on end, p_deposit_reference, p_deposit_receipt_path)
    returning id into v_payment_id;
  end if;
  if p_sale_type='instalment' then
    insert into public.pue_appliance_instalments(sale_id,instalment_number,due_on,amount_minor,paid_minor,status,paid_at)
    values(v_sale.id,1,p_deposit_on,p_deposit_minor,p_deposit_minor,'paid',now()) returning id into v_instalment_id;
    insert into public.pue_appliance_payment_allocations(payment_id,instalment_id,amount_minor)
    values(v_payment_id,v_instalment_id,p_deposit_minor);
    v_remaining := p_total_minor - p_deposit_minor;
    v_base := v_remaining / (p_term_months - 1);
    for i in 2..p_term_months loop
      insert into public.pue_appliance_instalments(sale_id,instalment_number,due_on,amount_minor)
      values(v_sale.id, i, (p_deposit_on + make_interval(months => i-1))::date,
        case when i = p_term_months then v_remaining - v_base * (p_term_months - 2) else v_base end);
    end loop;
  end if;
  update public.pue_appliances set status='sold' where id=p_appliance_id;
  if p_deposit_minor=p_total_minor then update public.pue_appliance_sales set status='completed',ended_at=now() where id=v_sale.id returning * into v_sale; end if;
  update public.pue_appliance_sales set contact_phone = p_contact_phone, terms_version = p_terms_version, terms_accepted_at = now() where id = v_sale.id returning * into v_sale;
  return v_sale;
end $$;


revoke execute on function public.pue_register_flexible_appliance_sale(uuid,uuid,text,text,bigint,bigint,text,uuid,integer,date,text,integer,text,text,text,text) from public, anon, authenticated;
grant execute on function public.pue_register_flexible_appliance_sale(uuid,uuid,text,text,bigint,bigint,text,uuid,integer,date,text,integer,text,text,text,text) to service_role;
