-- Deployment: a sale (even with a deposit paid) is not an appliance in use. Records scheduling,
-- dispatch, failed attempts and the day the customer received it.

alter table public.pue_appliance_sales
  add column if not exists deployment_status text not null default 'unrecorded'
    check (deployment_status in ('unrecorded', 'pending', 'scheduled', 'dispatched', 'deployed')),
  add column if not exists scheduled_for date,
  add column if not exists deployed_on date,
  add column if not exists deployment_assigned_to text,
  add column if not exists deployment_assigned_name text,
  add column if not exists received_by text;
-- Sales made before this keep 'unrecorded': nobody knows when those appliances arrived.
alter table public.pue_appliance_sales alter column deployment_status set default 'pending';
alter table public.pue_appliance_sales drop constraint if exists pue_appliance_sales_deployed_check;
alter table public.pue_appliance_sales add constraint pue_appliance_sales_deployed_check
  check ((deployment_status = 'deployed') = (deployed_on is not null));
create index if not exists pue_appliance_sales_deployment_idx
  on public.pue_appliance_sales (deployment_status, created_at);

create table if not exists public.pue_appliance_deployment_events (
  id bigint generated always as identity primary key,
  sale_id uuid not null references public.pue_appliance_sales(id) on delete restrict,
  action text not null check (action in ('schedule', 'dispatch', 'fail', 'deploy')),
  event_date date,
  assigned_name text,
  received_by text,
  note text check (note is null or char_length(note) <= 300),
  actor uuid not null,
  created_at timestamptz not null default now()
);
create index if not exists pue_appliance_deployment_events_sale_idx
  on public.pue_appliance_deployment_events (sale_id, created_at desc);
alter table public.pue_appliance_deployment_events enable row level security;
drop policy if exists pue_appliance_deployment_events_deny_clients on public.pue_appliance_deployment_events;
create policy pue_appliance_deployment_events_deny_clients on public.pue_appliance_deployment_events
  for all to anon, authenticated using (false) with check (false);
revoke all on public.pue_appliance_deployment_events from anon, authenticated;
grant select, insert on public.pue_appliance_deployment_events to service_role;

create or replace function public.pue_move_appliance_deployment(
  p_sale_id uuid, p_action text, p_date date, p_assigned_to text, p_assigned_name text,
  p_received_by text, p_serial text, p_note text, p_actor uuid
) returns public.pue_appliance_sales
language plpgsql security definer set search_path = public as $$
declare
  v_sale public.pue_appliance_sales;
  v_today date := (now() at time zone 'Africa/Lagos')::date;
begin
  select * into v_sale from public.pue_appliance_sales where id = p_sale_id for update;
  if not found then raise exception 'sale_not_found' using errcode = 'P0002'; end if;
  if v_sale.status not in ('active', 'completed') then raise exception 'sale_not_active' using errcode = 'P0002'; end if;
  if v_sale.deployment_status = 'deployed' then raise exception 'already_deployed' using errcode = 'P0002'; end if;

  if p_action = 'schedule' then
    if p_date is null or p_date < v_today then raise exception 'invalid_deployment_date' using errcode = 'P0002'; end if;
    v_sale.deployment_status := 'scheduled';
    v_sale.scheduled_for := p_date;
  elsif p_action = 'dispatch' then
    if v_sale.deployment_status not in ('pending', 'scheduled') then raise exception 'invalid_deployment_step' using errcode = 'P0002'; end if;
    v_sale.deployment_status := 'dispatched';
  elsif p_action = 'fail' then
    if v_sale.deployment_status not in ('scheduled', 'dispatched') then raise exception 'invalid_deployment_step' using errcode = 'P0002'; end if;
    if coalesce(char_length(trim(p_note)), 0) < 3 then raise exception 'reason_required' using errcode = '22023'; end if;
    v_sale.deployment_status := 'pending';
    v_sale.scheduled_for := null;
  elsif p_action = 'deploy' then
    if p_date is null or p_date > v_today or p_date < (v_sale.created_at at time zone 'Africa/Lagos')::date then
      raise exception 'invalid_deployment_date' using errcode = 'P0002';
    end if;
    if coalesce(char_length(trim(p_received_by)), 0) < 2 then raise exception 'receiver_required' using errcode = 'P0002'; end if;
    if not exists (select 1 from public.pue_appliances where id = v_sale.appliance_id and upper(btrim(serial_number)) = upper(btrim(p_serial))) then
      raise exception 'serial_mismatch' using errcode = 'P0002';
    end if;
    v_sale.deployment_status := 'deployed';
    v_sale.deployed_on := p_date;
    v_sale.received_by := trim(p_received_by);
  else
    raise exception 'invalid_outcome' using errcode = '22023';
  end if;

  update public.pue_appliance_sales set
    deployment_status = v_sale.deployment_status,
    scheduled_for = v_sale.scheduled_for,
    deployed_on = v_sale.deployed_on,
    received_by = v_sale.received_by,
    deployment_assigned_to = coalesce(p_assigned_to, deployment_assigned_to),
    deployment_assigned_name = coalesce(p_assigned_name, deployment_assigned_name)
    where id = p_sale_id returning * into v_sale;
  insert into public.pue_appliance_deployment_events(sale_id, action, event_date, assigned_name, received_by, note, actor)
    values (p_sale_id, p_action, p_date, p_assigned_name, p_received_by, p_note, p_actor);
  return v_sale;
end $$;
revoke execute on function public.pue_move_appliance_deployment(uuid, text, date, text, text, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.pue_move_appliance_deployment(uuid, text, date, text, text, text, text, text, uuid) to service_role;

-- Warranty starts when the customer receives the appliance, not when they pay the deposit.
create or replace function public.pue_prepare_appliance_fault()
returns trigger language plpgsql security invoker set search_path = public as $$
declare
  v_months int;
  v_started_on date;
begin
  new.due_at := coalesce(new.created_at, now())
    + case new.severity when 'high' then interval '24 hours' when 'medium' then interval '72 hours' else interval '168 hours' end;
  select t.warranty_months into v_months
    from public.pue_appliances a join public.pue_appliance_types t on t.id = a.type_id
    where a.id = new.appliance_id;
  select case s.deployment_status
      when 'deployed' then s.deployed_on
      when 'unrecorded' then (s.created_at at time zone 'Africa/Lagos')::date
    end into v_started_on
    from public.pue_appliance_sales s
    where s.appliance_id = new.appliance_id and s.status in ('active', 'completed')
    order by s.created_at desc limit 1;
  if v_months is not null and v_started_on is not null then
    new.warranty_expires_on := (v_started_on + make_interval(months => v_months))::date;
    new.in_warranty := (now() at time zone 'Africa/Lagos')::date < new.warranty_expires_on;
  end if;
  return new;
end $$;
revoke execute on function public.pue_prepare_appliance_fault() from public, anon, authenticated;
grant execute on function public.pue_prepare_appliance_fault() to service_role;
