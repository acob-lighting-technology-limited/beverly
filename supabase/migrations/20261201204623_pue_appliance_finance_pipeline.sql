-- End-to-end appliance finance: fixed instalment schedules, payment evidence,
-- arrears/recovery workflow and guarded meter-control requests.

create table if not exists public.pue_appliance_categories (
  key text primary key check (key ~ '^[a-z][a-z0-9-]{1,39}$'),
  name text not null unique check (char_length(name) between 2 and 80),
  active boolean not null default true,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
insert into public.pue_appliance_categories(key,name) values
  ('fridge','Fridge'),('freezer','Freezer'),('grinder','Grinder'),('other','Other')
on conflict (key) do nothing;
alter table public.pue_appliance_types drop constraint if exists pue_appliance_types_category_check;
alter table public.pue_appliance_types drop constraint if exists pue_appliance_types_category_fkey;
alter table public.pue_appliance_types add constraint pue_appliance_types_category_fkey foreign key(category) references public.pue_appliance_categories(key) on update cascade on delete restrict;
alter table public.pue_appliance_categories enable row level security;
create policy pue_appliance_categories_deny_clients on public.pue_appliance_categories for all to anon,authenticated using(false) with check(false);
revoke all on public.pue_appliance_categories from anon,authenticated,public;
grant select,insert,update on public.pue_appliance_categories to service_role;
drop trigger if exists set_pue_appliance_categories_updated_at on public.pue_appliance_categories;
create trigger set_pue_appliance_categories_updated_at before update on public.pue_appliance_categories for each row execute function public.set_updated_at();

alter table public.pue_appliance_sales
  add column if not exists term_months integer,
  add column if not exists first_due_on date,
  add column if not exists overdue_action text not null default 'manual'
    check (overdue_action in ('manual', 'notify', 'disconnect')),
  add column if not exists grace_days integer not null default 5 check (grace_days between 0 and 60);

alter table public.pue_appliance_sales drop constraint if exists pue_appliance_sales_term_check;
alter table public.pue_appliance_sales add constraint pue_appliance_sales_term_check check (
  (sale_type = 'full' and term_months is null and first_due_on is null)
  or (sale_type = 'instalment' and (
    (term_months in (13, 18, 24) and first_due_on is not null)
    or (term_months is null and first_due_on is null) -- grandfathered pre-pipeline contracts
  ))
);

alter table public.pue_appliance_payments
  add column if not exists receipt_path text,
  add column if not exists note text check (note is null or char_length(note) <= 300);
alter table public.pue_appliance_payments drop constraint if exists pue_appliance_payments_method_check;
alter table public.pue_appliance_payments add constraint pue_appliance_payments_method_check check (method in ('cash','transfer','pos','paystack'));

create table if not exists public.pue_appliance_instalments (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.pue_appliance_sales(id) on delete restrict,
  instalment_number integer not null check (instalment_number > 0),
  due_on date not null,
  amount_minor bigint not null check (amount_minor > 0),
  paid_minor bigint not null default 0 check (paid_minor >= 0 and paid_minor <= amount_minor),
  status text not null default 'scheduled' check (status in ('scheduled', 'paid', 'waived')),
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  unique (sale_id, instalment_number),
  check ((status = 'paid') = (paid_at is not null))
);
create index if not exists pue_appliance_instalments_due_idx
  on public.pue_appliance_instalments (due_on, status);

create table if not exists public.pue_appliance_payment_allocations (
  payment_id uuid not null references public.pue_appliance_payments(id) on delete restrict,
  instalment_id uuid not null references public.pue_appliance_instalments(id) on delete restrict,
  amount_minor bigint not null check (amount_minor > 0),
  primary key (payment_id, instalment_id)
);

create table if not exists public.pue_appliance_recovery_cases (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.pue_appliance_sales(id) on delete restrict,
  case_type text not null check (case_type in ('overdue', 'cancellation', 'repossession')),
  status text not null default 'open' check (status in ('open', 'contacted', 'promised', 'scheduled', 'resolved', 'cancelled')),
  reason text not null check (char_length(reason) between 3 and 500),
  promised_on date,
  visit_on date,
  resolution text check (resolution is null or char_length(resolution) <= 500),
  created_by uuid,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists pue_appliance_recovery_sale_idx on public.pue_appliance_recovery_cases (sale_id, created_at desc);

create table if not exists public.pue_appliance_meter_actions (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.pue_appliance_sales(id) on delete restrict,
  meter_id text not null,
  action text not null check (action in ('disconnect', 'reconnect')),
  source text not null check (source in ('manual', 'automation')),
  status text not null default 'pending_provider' check (status in ('pending_provider', 'confirmed', 'failed', 'cancelled')),
  reason text not null check (char_length(reason) between 3 and 500),
  provider_receipt jsonb,
  requested_by uuid,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  check ((status = 'confirmed') = (confirmed_at is not null))
);
create index if not exists pue_appliance_meter_actions_sale_idx on public.pue_appliance_meter_actions (sale_id, created_at desc);

create table if not exists public.pue_appliance_paystack_attempts (
  reference text primary key,
  sale_id uuid not null references public.pue_appliance_sales(id) on delete restrict,
  instalment_ids uuid[] not null check (cardinality(instalment_ids) between 1 and 24),
  amount_minor bigint not null check (amount_minor > 0),
  status text not null default 'initialized' check (status in ('initialized','succeeded','failed','needs_review')),
  authorization_url text,
  review_reason text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists pue_appliance_paystack_sale_idx on public.pue_appliance_paystack_attempts(sale_id,created_at desc);

do $$
declare t text;
begin
  foreach t in array array['pue_appliance_instalments', 'pue_appliance_payment_allocations', 'pue_appliance_recovery_cases', 'pue_appliance_meter_actions', 'pue_appliance_paystack_attempts']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_deny_clients', t);
    execute format('create policy %I on public.%I for all to anon, authenticated using (false) with check (false)', t || '_deny_clients', t);
    execute format('revoke all on public.%I from anon, authenticated, public', t);
  end loop;
end $$;
grant select, insert, update on public.pue_appliance_instalments, public.pue_appliance_recovery_cases, public.pue_appliance_meter_actions to service_role;
grant select, insert on public.pue_appliance_payment_allocations to service_role;
grant select, insert, update on public.pue_appliance_paystack_attempts to service_role;

drop trigger if exists set_pue_appliance_recovery_cases_updated_at on public.pue_appliance_recovery_cases;
create trigger set_pue_appliance_recovery_cases_updated_at before update on public.pue_appliance_recovery_cases
for each row execute function public.set_updated_at();
drop trigger if exists set_pue_appliance_paystack_attempts_updated_at on public.pue_appliance_paystack_attempts;
create trigger set_pue_appliance_paystack_attempts_updated_at before update on public.pue_appliance_paystack_attempts
for each row execute function public.set_updated_at();

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('pue-payment-receipts', 'pue-payment-receipts', false, 5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Replaces the original sale RPC. Instalment sales always take exactly 10% now
-- and materialize the full fixed schedule at contract creation.
drop function if exists public.pue_sell_appliance(uuid, uuid, text, text, bigint, bigint, text, uuid);
create function public.pue_sell_appliance(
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
  i integer;
begin
  select * into v_appliance from public.pue_appliances where id = p_appliance_id for update;
  if not found then raise exception 'appliance_not_found' using errcode = 'P0002'; end if;
  if v_appliance.status <> 'in_stock' then raise exception 'appliance_not_available' using errcode = 'P0002'; end if;
  select status into v_status from public.customers where id = p_customer_id;
  if not found then raise exception 'customer_not_found' using errcode = 'P0002'; end if;
  if v_status is distinct from 'active' then raise exception 'customer_not_active' using errcode = 'P0002'; end if;
  if p_meter_id is not null and not exists (select 1 from public.customer_meters where customer_id = p_customer_id and meter_id = p_meter_id) then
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

create or replace function public.pue_record_scheduled_appliance_payment(
  p_sale_id uuid, p_instalment_ids uuid[], p_method text, p_reference text,
  p_receipt_path text, p_note text, p_key text, p_actor uuid
) returns public.pue_appliance_sales
language plpgsql security definer set search_path = public as $$
declare v_sale public.pue_appliance_sales; v_payment public.pue_appliance_payments; v_amount bigint; v_existing public.pue_appliance_payments;
begin
  select * into v_existing from public.pue_appliance_payments where idempotency_key=p_key;
  if found then select * into v_sale from public.pue_appliance_sales where id=p_sale_id; return v_sale; end if;
  select * into v_sale from public.pue_appliance_sales where id=p_sale_id for update;
  if not found then raise exception 'sale_not_found' using errcode='P0002'; end if;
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

revoke execute on function public.pue_sell_appliance(uuid,uuid,text,text,bigint,bigint,text,uuid,integer,date,text,integer) from public,anon,authenticated;
revoke execute on function public.pue_record_scheduled_appliance_payment(uuid,uuid[],text,text,text,text,text,uuid) from public,anon,authenticated;
grant execute on function public.pue_sell_appliance(uuid,uuid,text,text,bigint,bigint,text,uuid,integer,date,text,integer) to service_role;
grant execute on function public.pue_record_scheduled_appliance_payment(uuid,uuid[],text,text,text,text,text,uuid) to service_role;

drop function if exists public.pue_end_appliance_sale(uuid,text);
create function public.pue_end_appliance_sale(p_id uuid,p_outcome text,p_reason text,p_actor uuid)
returns public.pue_appliance_sales language plpgsql security definer set search_path=public as $$
declare v_sale public.pue_appliance_sales;
begin
  if p_outcome not in ('repossessed','cancelled') then raise exception 'invalid_outcome' using errcode='22023'; end if;
  if char_length(trim(p_reason))<3 then raise exception 'reason_required' using errcode='22023'; end if;
  update public.pue_appliance_sales set status=p_outcome,ended_at=now() where id=p_id and status='active' returning * into v_sale;
  if not found then raise exception 'sale_not_active' using errcode='P0002'; end if;
  update public.pue_appliances set status='in_stock' where id=v_sale.appliance_id;
  insert into public.pue_appliance_recovery_cases(sale_id,case_type,status,reason,resolution,created_by,resolved_at)
  values(p_id,case when p_outcome='repossessed' then 'repossession' else 'cancellation' end,'resolved',trim(p_reason),
    case when p_outcome='repossessed' then 'Unit repossessed and returned to stock.' else 'Sale cancelled and unit returned to stock.' end,p_actor,now());
  return v_sale;
end $$;
revoke execute on function public.pue_end_appliance_sale(uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function public.pue_end_appliance_sale(uuid,text,text,uuid) to service_role;
