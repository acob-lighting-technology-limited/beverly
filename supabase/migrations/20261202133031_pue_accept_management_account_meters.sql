-- Use the CRM account relationship without creating a customer-portal enrolment.
create or replace function public.pue_customer_account_meters(p_customer_ids uuid[], p_meter_query text)
returns table(customer_id uuid, meter_id text)
language sql stable security invoker set search_path = public as $$
  select cm.customer_id, cm.meter_id
  from public.customer_meters cm
  where cm.status = 'approved'
    and (p_customer_ids is null or cm.customer_id = any(p_customer_ids))
    and (p_meter_query is null or cm.meter_id ilike '%' || p_meter_query || '%')
  union
  select c.id, b.meter_id
  from public.account_bindings b
  join public.customers c
    on c.upstream_id = b.customer_id
   and c.oem_id = b.oem_id
   and upper(c.site_code) = upper(b.station_id)
  where b.status = 'active'
    and (p_customer_ids is null or c.id = any(p_customer_ids))
    and (p_meter_query is null or b.meter_id ilike '%' || p_meter_query || '%')
  union
  -- CRM dimension sync also carries the exact customer and account IDs on the meter.
  select c.id, m.meter_sn
  from public.meters m
  join public.accounts a on a.id = m.account_id and a.customer_id = m.customer_id
    and a.oem_id = m.oem_id and a.site_code = m.site_code
  join public.customers c on c.id = a.customer_id and c.oem_id = a.oem_id
  where m.status = 'active' and a.status = 'active'
    and m.meter_sn is not null
    and (p_customer_ids is null or c.id = any(p_customer_ids))
    and (p_meter_query is null or m.meter_sn ilike '%' || p_meter_query || '%')
$$;

revoke execute on function public.pue_customer_account_meters(uuid[],text) from public, anon, authenticated;
grant execute on function public.pue_customer_account_meters(uuid[],text) to service_role;

create or replace function public.pue_sell_appliance(
  p_appliance_id uuid, p_customer_id uuid, p_meter_id text, p_sale_type text,
  p_total_minor bigint, p_deposit_minor bigint, p_deposit_method text, p_actor uuid,
  p_term_months integer default null, p_first_due_on date default null,
  p_overdue_action text default 'manual', p_grace_days integer default 5
) returns public.pue_appliance_sales
language plpgsql security definer set search_path = public as $$
declare
  v_appliance public.pue_appliances;
  v_sale public.pue_appliance_sales;
  v_status text;
  v_remaining bigint;
  v_base bigint;
  v_amount bigint;
begin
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
    if p_term_months not in (13,18,24) or p_first_due_on is null then raise exception 'invalid_payment_plan' using errcode = 'P0002'; end if;
    if p_deposit_minor <> round(p_total_minor * 0.10) then raise exception 'deposit_must_be_ten_percent' using errcode = 'P0002'; end if;
  end if;
  insert into public.pue_appliance_sales
    (appliance_id, customer_id, meter_id, sale_type, total_minor, deposit_minor, term_months, first_due_on, overdue_action, grace_days, created_by)
  values (p_appliance_id, p_customer_id, p_meter_id, p_sale_type, p_total_minor, p_deposit_minor,
    case when p_sale_type='instalment' then p_term_months end, case when p_sale_type='instalment' then p_first_due_on end,
    p_overdue_action, p_grace_days, p_actor) returning * into v_sale;
  if p_deposit_minor > 0 then
    insert into public.pue_appliance_payments (sale_id, amount_minor, method, reference, idempotency_key, recorded_by)
    values (v_sale.id, p_deposit_minor, coalesce(p_deposit_method,'cash'), 'deposit', 'deposit:'||v_sale.id, p_actor);
  end if;
  if p_sale_type='instalment' then
    v_remaining := p_total_minor - p_deposit_minor;
    v_base := v_remaining / p_term_months;
    for i in 1..p_term_months loop
      v_amount := case when i=p_term_months then v_remaining - (v_base * (p_term_months-1)) else v_base end;
      insert into public.pue_appliance_instalments(sale_id,instalment_number,due_on,amount_minor)
      values(v_sale.id,i,(p_first_due_on + make_interval(months => i-1))::date,v_amount);
    end loop;
  end if;
  update public.pue_appliances set status='sold' where id=p_appliance_id;
  if p_deposit_minor=p_total_minor then update public.pue_appliance_sales set status='completed',ended_at=now() where id=v_sale.id returning * into v_sale; end if;
  return v_sale;
end $$;

