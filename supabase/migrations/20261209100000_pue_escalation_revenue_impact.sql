-- Appliance collections escalation (reminder, call, field visit, disconnect approval), broken
-- payment promises, and before/after electricity use for meters that received an appliance.

alter table public.pue_appliance_recovery_cases
  add column if not exists stage text check (stage is null or stage in ('reminder', 'call', 'visit', 'disconnect_approval')),
  add column if not exists stage_entered_on date,
  add column if not exists stage_due_on date,
  add column if not exists assigned_to text,
  add column if not exists assigned_name text,
  add column if not exists broken_promises int not null default 0 check (broken_promises >= 0),
  add column if not exists last_broken_on date,
  add column if not exists disconnect_decision text check (disconnect_decision is null or disconnect_decision in ('approved', 'rejected'));

-- One live escalation per sale.
create unique index if not exists pue_appliance_recovery_escalation_idx
  on public.pue_appliance_recovery_cases (sale_id)
  where stage is not null and status not in ('resolved', 'cancelled');

-- The latest measurement per sale, kept because daily readings do not live for ever.
create table if not exists public.pue_appliance_impact (
  sale_id uuid primary key references public.pue_appliance_sales(id) on delete cascade,
  station_id text not null,
  meter_id text not null,
  installed_on date not null,
  baseline_days int not null default 0,
  baseline_kwh_per_day numeric(14,3),
  baseline_value_per_day numeric(14,2),
  after_days int not null default 0,
  after_kwh_per_day numeric(14,3),
  after_value_per_day numeric(14,2),
  station_baseline_kwh_per_day numeric(14,3),
  station_after_kwh_per_day numeric(14,3),
  other_appliance boolean not null default false,
  computed_at timestamptz not null default now()
);
alter table public.pue_appliance_impact enable row level security;
drop policy if exists pue_appliance_impact_deny_clients on public.pue_appliance_impact;
create policy pue_appliance_impact_deny_clients on public.pue_appliance_impact
  for all to anon, authenticated using (false) with check (false);
revoke all on public.pue_appliance_impact from anon, authenticated;
grant select, insert, update on public.pue_appliance_impact to service_role;

-- Days whose use is really known: a reading that day and the day before, with a register that did
-- not go backwards. daily_meter_deltas stores 0 for the other days, which is not zero use.
create or replace function public.pue_meter_daily_use(p_station text, p_meter text, p_from date, p_to date)
returns table (reading_date date, kwh numeric, value_ngn numeric)
language sql stable security definer set search_path = public as $$
  select d.reading_date, d.delta_kwh,
    case when d.effective_price_ngn is not null then d.tariff_value_ngn end
  from public.daily_meter_deltas d
  join public.daily_meter_deltas p
    on p.station_id = d.station_id and p.meter_id = d.meter_id and p.reading_date = d.reading_date - 1
  where upper(d.station_id) = upper(p_station) and d.meter_id = p_meter
    and d.reading_date between p_from and p_to
    and d.total1_snapshot is not null and p.total1_snapshot is not null
    and d.total1_snapshot >= p.total1_snapshot
  order by d.reading_date
$$;

-- Comparison group: meters at the same station that never received a Beverly appliance.
create or replace function public.pue_station_daily_use(p_station text, p_from date, p_to date)
returns numeric language sql stable security definer set search_path = public as $$
  select round(avg(d.delta_kwh), 3)
  from public.daily_meter_deltas d
  join public.daily_meter_deltas p
    on p.station_id = d.station_id and p.meter_id = d.meter_id and p.reading_date = d.reading_date - 1
  where upper(d.station_id) = upper(p_station) and d.reading_date between p_from and p_to
    and d.total1_snapshot is not null and p.total1_snapshot is not null
    and d.total1_snapshot >= p.total1_snapshot
    and not exists (select 1 from public.pue_appliance_sales s where s.meter_id = d.meter_id)
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.pue_meter_daily_use(text, text, date, date)',
    'public.pue_station_daily_use(text, date, date)'
  ]
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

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
        'appliance-notices', 'appliance-overdue', 'appliance-weekly-summary', 'appliance-impact'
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

-- Daily at 08:00 Lagos.
select cron.schedule('wallet-appliance-impact', '0 7 * * *', $$select public.invoke_wallet_maintenance('appliance-impact')$$);
