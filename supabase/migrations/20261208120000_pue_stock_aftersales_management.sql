-- Appliance stock and after-sales: station transfers (dispatch/receive), low-stock minimums,
-- stock counts, return inspection, fault assignment/deadlines/warranty, and the weekly
-- manager summary job. All writes go through the wallet backend (service_role only).

-- ── Unit statuses and warranty ──────────────────────────────────────────────────────────────────
alter table public.pue_appliances drop constraint if exists pue_appliances_status_check;
alter table public.pue_appliances add constraint pue_appliances_status_check
  check (status in ('in_stock', 'in_transit', 'inspection', 'sold', 'faulty', 'retired'));

-- Null means the warranty period was never recorded, which is not the same as no warranty.
alter table public.pue_appliance_types
  add column if not exists warranty_months int check (warranty_months is null or warranty_months between 0 and 120);

alter table public.pue_appliance_faults
  add column if not exists assigned_to text,
  add column if not exists assigned_name text,
  add column if not exists due_at timestamptz,
  add column if not exists warranty_expires_on date,
  add column if not exists in_warranty boolean;

-- ── Transfers, minimums, counts, inspections ────────────────────────────────────────────────────
create table if not exists public.pue_appliance_transfers (
  id uuid primary key default gen_random_uuid(),
  appliance_id uuid not null references public.pue_appliances(id) on delete restrict,
  from_station_id text not null,
  to_station_id text not null check (char_length(to_station_id) between 1 and 64),
  from_status text not null check (from_status in ('in_stock', 'faulty')),
  status text not null default 'dispatched' check (status in ('dispatched', 'received', 'cancelled')),
  note text check (note is null or char_length(note) <= 300),
  dispatched_by uuid not null,
  dispatched_at timestamptz not null default now(),
  closed_by uuid,
  closed_at timestamptz,
  check (from_station_id <> to_station_id),
  check ((status = 'dispatched') = (closed_at is null))
);
create unique index if not exists pue_appliance_transfers_open_idx
  on public.pue_appliance_transfers (appliance_id) where status = 'dispatched';
create index if not exists pue_appliance_transfers_recent_idx
  on public.pue_appliance_transfers (status, dispatched_at desc);

create table if not exists public.pue_appliance_stock_minimums (
  station_id text not null check (char_length(station_id) between 1 and 64),
  type_id uuid not null references public.pue_appliance_types(id) on delete cascade,
  min_qty int not null check (min_qty between 1 and 10000),
  updated_by uuid,
  updated_at timestamptz not null default now(),
  primary key (station_id, type_id)
);

create table if not exists public.pue_appliance_stock_counts (
  id uuid primary key default gen_random_uuid(),
  station_id text not null check (char_length(station_id) between 1 and 64),
  expected_count int not null check (expected_count >= 0),
  scanned_serials text[] not null,
  missing_serials text[] not null,
  unexpected_serials text[] not null,
  note text check (note is null or char_length(note) <= 300),
  counted_by uuid not null,
  created_at timestamptz not null default now()
);
create index if not exists pue_appliance_stock_counts_station_idx
  on public.pue_appliance_stock_counts (station_id, created_at desc);

create table if not exists public.pue_appliance_inspections (
  id uuid primary key default gen_random_uuid(),
  appliance_id uuid not null references public.pue_appliances(id) on delete restrict,
  outcome text not null check (outcome in ('pass', 'repair', 'scrap')),
  notes text not null check (char_length(notes) between 3 and 500),
  inspected_by uuid not null,
  created_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['pue_appliance_transfers', 'pue_appliance_stock_minimums', 'pue_appliance_stock_counts', 'pue_appliance_inspections']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_deny_clients', t);
    execute format('create policy %I on public.%I for all to anon, authenticated using (false) with check (false)', t || '_deny_clients', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;
grant select, insert, update on public.pue_appliance_transfers to service_role;
grant select, insert, update, delete on public.pue_appliance_stock_minimums to service_role;
-- Counts and inspections are a record of what happened: added, never changed.
grant select, insert on public.pue_appliance_stock_counts, public.pue_appliance_inspections to service_role;

-- A unit with an unresolved fault must not go back on sale.
create or replace function public.pue_appliance_rest_status(p_appliance_id uuid, p_default text)
returns text language sql stable security invoker set search_path = public as $$
  select case when exists (
    select 1 from public.pue_appliance_faults where appliance_id = p_appliance_id and status <> 'resolved'
  ) then 'faulty' else p_default end
$$;

create or replace function public.pue_dispatch_appliance(p_appliance_id uuid, p_to_station text, p_note text, p_actor uuid)
returns public.pue_appliance_transfers language plpgsql security definer set search_path = public as $$
declare
  v_unit public.pue_appliances;
  v_transfer public.pue_appliance_transfers;
begin
  select * into v_unit from public.pue_appliances where id = p_appliance_id for update;
  if not found then raise exception 'appliance_not_found' using errcode = 'P0002'; end if;
  if v_unit.status not in ('in_stock', 'faulty') then raise exception 'unit_not_transferable' using errcode = 'P0002'; end if;
  if v_unit.station_id is null then raise exception 'unit_has_no_station' using errcode = 'P0002'; end if;
  if v_unit.station_id = p_to_station then raise exception 'same_station' using errcode = 'P0002'; end if;
  insert into public.pue_appliance_transfers(appliance_id, from_station_id, to_station_id, from_status, note, dispatched_by)
    values (p_appliance_id, v_unit.station_id, p_to_station, v_unit.status, p_note, p_actor)
    returning * into v_transfer;
  update public.pue_appliances set status = 'in_transit' where id = p_appliance_id;
  return v_transfer;
end $$;

create or replace function public.pue_close_appliance_transfer(p_id uuid, p_outcome text, p_actor uuid)
returns public.pue_appliance_transfers language plpgsql security definer set search_path = public as $$
declare v_transfer public.pue_appliance_transfers;
begin
  if p_outcome not in ('received', 'cancelled') then raise exception 'invalid_outcome' using errcode = '22023'; end if;
  update public.pue_appliance_transfers set status = p_outcome, closed_by = p_actor, closed_at = now()
    where id = p_id and status = 'dispatched' returning * into v_transfer;
  if not found then raise exception 'transfer_not_open' using errcode = 'P0002'; end if;
  update public.pue_appliances set
      station_id = case when p_outcome = 'received' then v_transfer.to_station_id else v_transfer.from_station_id end,
      status = public.pue_appliance_rest_status(id, v_transfer.from_status)
    where id = v_transfer.appliance_id;
  return v_transfer;
end $$;

create or replace function public.pue_inspect_appliance(p_appliance_id uuid, p_outcome text, p_notes text, p_actor uuid)
returns public.pue_appliance_inspections language plpgsql security definer set search_path = public as $$
declare
  v_status text;
  v_inspection public.pue_appliance_inspections;
begin
  if p_outcome not in ('pass', 'repair', 'scrap') then raise exception 'invalid_outcome' using errcode = '22023'; end if;
  select status into v_status from public.pue_appliances where id = p_appliance_id for update;
  if not found then raise exception 'appliance_not_found' using errcode = 'P0002'; end if;
  if v_status <> 'inspection' then raise exception 'unit_not_in_inspection' using errcode = 'P0002'; end if;
  if p_outcome = 'pass' and public.pue_appliance_rest_status(p_appliance_id, 'in_stock') = 'faulty' then
    raise exception 'open_faults' using errcode = 'P0002';
  end if;
  insert into public.pue_appliance_inspections(appliance_id, outcome, notes, inspected_by)
    values (p_appliance_id, p_outcome, p_notes, p_actor) returning * into v_inspection;
  update public.pue_appliances
    set status = case p_outcome when 'pass' then 'in_stock' when 'repair' then 'faulty' else 'retired' end
    where id = p_appliance_id;
  if p_outcome = 'repair' then
    insert into public.pue_appliance_faults(appliance_id, summary, severity, reported_by)
      values (p_appliance_id, left('Return inspection: ' || p_notes, 300), 'medium', p_actor);
  end if;
  return v_inspection;
end $$;

-- Repossessed units wait for inspection. Cancelled sales stay resumable, so those units go back to stock.
create or replace function public.pue_end_appliance_sale(p_id uuid,p_outcome text,p_reason text,p_actor uuid)
returns public.pue_appliance_sales language plpgsql security definer set search_path=public as $$
declare v_sale public.pue_appliance_sales;
begin
  if p_outcome not in ('repossessed','cancelled') then raise exception 'invalid_outcome' using errcode='22023'; end if;
  if char_length(trim(p_reason))<3 then raise exception 'reason_required' using errcode='22023'; end if;
  update public.pue_appliance_sales set status=p_outcome,ended_at=now() where id=p_id and status='active' returning * into v_sale;
  if not found then raise exception 'sale_not_active' using errcode='P0002'; end if;
  update public.pue_appliances
    set status = case when p_outcome='repossessed' then 'inspection' else public.pue_appliance_rest_status(id,'in_stock') end
    where id=v_sale.appliance_id;
  insert into public.pue_appliance_recovery_cases(sale_id,case_type,status,reason,resolution,created_by,resolved_at)
  values(p_id,case when p_outcome='repossessed' then 'repossession' else 'cancellation' end,'resolved',trim(p_reason),
    case when p_outcome='repossessed' then 'Unit repossessed. Awaiting return inspection.' else 'Sale cancelled and unit returned to stock.' end,p_actor,now());
  return v_sale;
end $$;

-- ── Faults: deadline and warranty on report; unit status follows the fault ──────────────────────
create or replace function public.pue_prepare_appliance_fault()
returns trigger language plpgsql security invoker set search_path = public as $$
declare
  v_months int;
  v_sold_on date;
begin
  new.due_at := coalesce(new.created_at, now())
    + case new.severity when 'high' then interval '24 hours' when 'medium' then interval '72 hours' else interval '168 hours' end;
  select t.warranty_months into v_months
    from public.pue_appliances a join public.pue_appliance_types t on t.id = a.type_id
    where a.id = new.appliance_id;
  select (s.created_at at time zone 'Africa/Lagos')::date into v_sold_on
    from public.pue_appliance_sales s
    where s.appliance_id = new.appliance_id and s.status in ('active', 'completed')
    order by s.created_at desc limit 1;
  if v_months is not null and v_sold_on is not null then
    new.warranty_expires_on := (v_sold_on + make_interval(months => v_months))::date;
    new.in_warranty := (now() at time zone 'Africa/Lagos')::date < new.warranty_expires_on;
  end if;
  return new;
end $$;
drop trigger if exists pue_prepare_appliance_fault on public.pue_appliance_faults;
create trigger pue_prepare_appliance_fault before insert on public.pue_appliance_faults
  for each row execute function public.pue_prepare_appliance_fault();

-- Sold, in-transit and inspection units keep their status; they pick the fault up when they come to rest.
create or replace function public.pue_sync_appliance_fault_status()
returns trigger language plpgsql security invoker set search_path = public as $$
begin
  if new.status <> 'resolved' then
    update public.pue_appliances set status = 'faulty' where id = new.appliance_id and status = 'in_stock';
  else
    update public.pue_appliances set status = public.pue_appliance_rest_status(id, 'in_stock')
      where id = new.appliance_id and status = 'faulty';
  end if;
  return new;
end $$;
drop trigger if exists pue_sync_appliance_fault_status on public.pue_appliance_faults;
create trigger pue_sync_appliance_fault_status after insert or update of status on public.pue_appliance_faults
  for each row execute function public.pue_sync_appliance_fault_status();

-- Deadlines for faults already open, counted from when they were reported.
update public.pue_appliance_faults
  set due_at = created_at + case severity when 'high' then interval '24 hours' when 'medium' then interval '72 hours' else interval '168 hours' end
  where due_at is null and status <> 'resolved';

do $$
declare f text;
begin
  foreach f in array array[
    'public.pue_appliance_rest_status(uuid, text)',
    'public.pue_dispatch_appliance(uuid, text, text, uuid)',
    'public.pue_close_appliance_transfer(uuid, text, uuid)',
    'public.pue_inspect_appliance(uuid, text, text, uuid)',
    'public.pue_end_appliance_sale(uuid, text, text, uuid)',
    'public.pue_prepare_appliance_fault()',
    'public.pue_sync_appliance_fault_status()'
  ]
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- ── Weekly manager summary (off until a super admin turns it on) ─────────────────────────────────
create or replace function public.invoke_wallet_maintenance(p_task text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_url text;
    v_secret text;
    v_request_id bigint;
begin
    if p_task not in (
        'holds', 'payments', 'funding-credits', 'stuck-purchases', 'remote-send',
        'reconciliation', 'settlement', 'fraud-baseline',
        'refund-expiry', 'webhook-retention',
        'appliance-notices', 'appliance-overdue', 'appliance-weekly-summary'
    ) then
        raise exception 'Unknown wallet maintenance task';
    end if;

    select decrypted_secret into v_url
    from vault.decrypted_secrets
    where name = 'beverly_wallet_maintenance_url';
    select decrypted_secret into v_secret
    from vault.decrypted_secrets
    where name = 'beverly_cron_secret';
    if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then
        raise exception 'Wallet maintenance Vault secrets are not configured';
    end if;

    select net.http_get(
        url := v_url || '?task=' || p_task,
        headers := jsonb_build_object(
            'Accept', 'application/json',
            'Authorization', 'Bearer ' || v_secret
        ),
        timeout_milliseconds := 15000
    ) into v_request_id;
    return v_request_id;
end;
$$;

revoke all on function public.invoke_wallet_maintenance(text)
from public, anon, authenticated;

-- Mondays 07:30 Lagos.
select cron.schedule('wallet-appliance-weekly-summary', '30 6 * * 1', $$select public.invoke_wallet_maintenance('appliance-weekly-summary')$$);
