-- Appliance payment plans: the attendant enters the deposit and it is month 1 of the term.
-- Sales also keep the customer's station and an optional contact email.
-- Existing sales and their schedules are not rewritten.

alter table public.pue_appliance_sales
  add column if not exists station_id text,
  add column if not exists contact_email text
    check (contact_email is null or (char_length(contact_email) <= 254 and contact_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'));

update public.pue_appliance_sales s set station_id = c.site_code
  from public.customers c where c.id = s.customer_id and s.station_id is null;

create or replace function public.pue_set_appliance_sale_station()
returns trigger language plpgsql security invoker set search_path = public as $$
begin
  select site_code into new.station_id from public.customers where id = new.customer_id;
  return new;
end $$;
revoke execute on function public.pue_set_appliance_sale_station() from public, anon, authenticated;
grant execute on function public.pue_set_appliance_sale_station() to service_role;
drop trigger if exists pue_set_appliance_sale_station on public.pue_appliance_sales;
create trigger pue_set_appliance_sale_station before insert on public.pue_appliance_sales
  for each row execute function public.pue_set_appliance_sale_station();

drop function public.pue_search_metered_customers(text);
create function public.pue_search_metered_customers(p_query text)
returns table(id uuid, full_name text, phone text, email text, status text, station_id text, meters text[])
language sql stable security invoker set search_path = public as $$
  select c.id, coalesce(c.full_name, c.name, c.customer_name)::text, c.phone::text,
    c.email::text, c.status::text, c.site_code::text, array_agg(link.meter_id order by link.meter_id)
  from public.pue_management_account_meters() link
  join public.customers c on c.id = link.customer_id
  group by c.id
  having concat_ws(' ', c.full_name, c.name, c.customer_name, c.phone, c.email) ilike '%' || p_query || '%'
    or bool_or(link.meter_id ilike '%' || p_query || '%')
  order by bool_or(link.meter_id = p_query) desc, coalesce(c.full_name, c.name, c.customer_name), c.id
  limit 10
$$;
revoke execute on function public.pue_search_metered_customers(text) from public, anon, authenticated;
grant execute on function public.pue_search_metered_customers(text) to service_role;

-- Same signature as before. p_first_due_on is now the due date of month 2.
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
  v_payment_id uuid;
  v_instalment_id uuid;
  v_today date := (now() at time zone 'Africa/Lagos')::date;
  i integer;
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
    if p_term_months is null or p_term_months not in (13,18,24) or p_first_due_on is null then
      raise exception 'invalid_payment_plan' using errcode = 'P0002';
    end if;
    if p_first_due_on <= v_today then raise exception 'invalid_first_due' using errcode = 'P0002'; end if;
    -- Every later month must still owe at least one kobo.
    if p_deposit_minor is null or p_deposit_minor <= 0 or p_total_minor - p_deposit_minor < p_term_months - 1 then
      raise exception 'invalid_deposit' using errcode = 'P0002';
    end if;
  end if;
  insert into public.pue_appliance_sales
    (appliance_id, customer_id, meter_id, sale_type, total_minor, deposit_minor, term_months, first_due_on, overdue_action, grace_days, created_by)
  values (p_appliance_id, p_customer_id, p_meter_id, p_sale_type, p_total_minor, p_deposit_minor,
    case when p_sale_type='instalment' then p_term_months end, case when p_sale_type='instalment' then p_first_due_on end,
    p_overdue_action, p_grace_days, p_actor) returning * into v_sale;
  if p_deposit_minor > 0 then
    insert into public.pue_appliance_payments (sale_id, amount_minor, method, reference, idempotency_key, recorded_by)
    values (v_sale.id, p_deposit_minor, coalesce(p_deposit_method,'cash'), 'deposit', 'deposit:'||v_sale.id, p_actor)
    returning id into v_payment_id;
  end if;
  if p_sale_type='instalment' then
    insert into public.pue_appliance_instalments(sale_id,instalment_number,due_on,amount_minor,paid_minor,status,paid_at)
    values(v_sale.id,1,v_today,p_deposit_minor,p_deposit_minor,'paid',now()) returning id into v_instalment_id;
    insert into public.pue_appliance_payment_allocations(payment_id,instalment_id,amount_minor)
    values(v_payment_id,v_instalment_id,p_deposit_minor);
    v_remaining := p_total_minor - p_deposit_minor;
    v_base := v_remaining / (p_term_months - 1);
    for i in 2..p_term_months loop
      insert into public.pue_appliance_instalments(sale_id,instalment_number,due_on,amount_minor)
      values(v_sale.id, i, (p_first_due_on + make_interval(months => i-2))::date,
        case when i = p_term_months then v_remaining - v_base * (p_term_months - 2) else v_base end);
    end loop;
  end if;
  update public.pue_appliances set status='sold' where id=p_appliance_id;
  if p_deposit_minor=p_total_minor then update public.pue_appliance_sales set status='completed',ended_at=now() where id=v_sale.id returning * into v_sale; end if;
  return v_sale;
end $$;

-- v2 terms describe the deposit as month 1. v1 stays accepted while the old server is still running.
create or replace function public.pue_register_appliance_sale(
  p_appliance_id uuid, p_customer_id uuid, p_meter_id text, p_sale_type text,
  p_total_minor bigint, p_deposit_minor bigint, p_deposit_method text, p_actor uuid,
  p_term_months integer, p_first_due_on date, p_overdue_action text, p_grace_days integer,
  p_contact_phone text, p_terms_version text
) returns public.pue_appliance_sales
language plpgsql security invoker set search_path = public as $$
declare
  v_sale public.pue_appliance_sales;
begin
  if p_terms_version is null or p_terms_version not in ('pue-sale-v1', 'pue-sale-v2') then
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

-- An idempotency key reused on a different sale must fail, not report success.
create or replace function public.pue_record_scheduled_appliance_payment(
  p_sale_id uuid, p_instalment_ids uuid[], p_method text, p_reference text,
  p_receipt_path text, p_note text, p_key text, p_actor uuid
) returns public.pue_appliance_sales
language plpgsql security definer set search_path = public as $$
declare v_sale public.pue_appliance_sales; v_payment public.pue_appliance_payments; v_amount bigint; v_existing public.pue_appliance_payments;
begin
  select * into v_sale from public.pue_appliance_sales where id=p_sale_id for update;
  if not found then raise exception 'sale_not_found' using errcode='P0002'; end if;
  select * into v_existing from public.pue_appliance_payments where idempotency_key=p_key;
  if found then
    if v_existing.sale_id <> p_sale_id then raise exception 'idempotency_conflict' using errcode='P0002'; end if;
    return v_sale;
  end if;
  if v_sale.status <> 'active' then raise exception 'sale_not_active' using errcode='P0002'; end if;
  if coalesce(array_length(p_instalment_ids,1),0)=0 then raise exception 'instalments_required' using errcode='P0002'; end if;
  perform id from public.pue_appliance_instalments where sale_id=p_sale_id and id=any(p_instalment_ids) and status='scheduled' for update;
  select sum(amount_minor-paid_minor) into v_amount from public.pue_appliance_instalments
    where sale_id=p_sale_id and id=any(p_instalment_ids) and status='scheduled';
  if v_amount is null or (select count(*) from public.pue_appliance_instalments where sale_id=p_sale_id and id=any(p_instalment_ids) and status='scheduled') <> array_length(p_instalment_ids,1)
    then raise exception 'invalid_instalments' using errcode='P0002'; end if;
  insert into public.pue_appliance_payments(sale_id,amount_minor,method,reference,receipt_path,note,idempotency_key,recorded_by)
    values(p_sale_id,v_amount,p_method,p_reference,p_receipt_path,p_note,p_key,p_actor) returning * into v_payment;
  insert into public.pue_appliance_payment_allocations(payment_id,instalment_id,amount_minor)
    select v_payment.id,id,amount_minor-paid_minor from public.pue_appliance_instalments where id=any(p_instalment_ids);
  update public.pue_appliance_instalments set paid_minor=amount_minor,status='paid',paid_at=now() where id=any(p_instalment_ids);
  if not exists(select 1 from public.pue_appliance_instalments where sale_id=p_sale_id and status='scheduled') then
    update public.pue_appliance_sales set status='completed',ended_at=now() where id=p_sale_id returning * into v_sale;
  end if;
  return v_sale;
end $$;
