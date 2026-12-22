-- Beverly holiday kWh gift campaigns: data model only (Phase 1).
--
-- A campaign gifts a staff-chosen kWh amount to a frozen list of meters. Each meter gets one token,
-- pushed through the existing remote-send path. Nothing here talks to a meter or posts to a ledger:
-- all writes are server-side (service role), staff may only read, and every state change leaves an
-- append-only event row that feeds the live dispatch board and the post-campaign report.
--
-- Rules enforced by the database, not just the service:
--   * one gift per meter per campaign            unique (campaign_id, meter_id)
--   * maker is never the checker                  approved_by <> created_by
--   * approval needs a cap, a dry-run and a hash  campaigns_approval_guard
--   * the approved list cannot change             recipients_frozen_after_approval
--   * events are immutable                        gift_campaign_events_immutable
-- Keep the permission keys in sync with the gift catalog added to backend/wallet/src/services/rbac.ts.

create schema if not exists private;

-- 1. Campaigns -------------------------------------------------------------------------------------
create table if not exists public.gift_campaigns (
  id                       uuid primary key default gen_random_uuid(),
  name                     text not null check (btrim(name) <> ''),
  occasion                 text not null check (btrim(occasion) <> ''),          -- e.g. 'Christmas 2026', 'Eid 2027'
  message_template         text,                                                 -- English base; locale variants are added in the service

  -- Audience. Station scope and source are both frozen into recipients at dry-run time.
  audience_source          text not null
    check (audience_source in ('purchased_recently', 'reporting_recently', 'all_known_meters', 'manual_list')),
  purchased_within_days    integer check (purchased_within_days is null or purchased_within_days between 1 and 730),
  reporting_within_days    integer check (reporting_within_days is null or reporting_within_days between 1 and 730),
  station_scope            text not null default 'all' check (station_scope in ('all', 'selected')),
  station_ids              text[] not null default '{}',

  -- Amount. Chosen per campaign; there is no default.
  kwh_per_meter            numeric(12, 3) not null check (kwh_per_meter > 0),
  max_total_kwh            numeric(14, 3) check (max_total_kwh is null or max_total_kwh > 0),
  estimated_total_kwh      numeric(14, 3) check (estimated_total_kwh is null or estimated_total_kwh >= 0),
  estimated_total_minor    bigint check (estimated_total_minor is null or estimated_total_minor >= 0),

  -- Books.
  funding_source           text not null check (funding_source in ('beverly_marketing', 'vendor_share', 'split')),
  funding_note             text,

  -- Customer messaging chosen at dispatch time. Gift notices are transactional account events.
  notify_mode              text not null default 'none' check (notify_mode in ('none', 'sms', 'email', 'sms_email')),

  -- Schedule and pacing.
  scheduled_at             timestamptz,
  timezone                 text not null default 'Africa/Lagos',
  batch_size               integer not null default 25 check (batch_size between 1 and 500),
  batch_interval_seconds   integer not null default 30 check (batch_interval_seconds between 1 and 3600),
  pilot_size               integer not null default 3 check (pilot_size between 1 and 10),

  status                   text not null default 'draft' check (status in (
    'draft', 'dry_run_ready', 'pending_approval', 'approved', 'pilot_running', 'pilot_review',
    'scheduled', 'running', 'paused', 'completed', 'cancelled', 'killed', 'rejected')),

  -- Dry-run snapshot. Approval binds to this exact list through the hash.
  dry_run_at               timestamptz,
  dry_run_hash             text,
  dry_run_summary          jsonb not null default '{}'::jsonb,

  -- Maker-checker.
  created_by               uuid not null,
  approved_by              uuid,
  approved_at              timestamptz,
  approved_dry_run_hash    text,
  rejected_by              uuid,
  rejected_at              timestamptz,
  rejection_reason         text,
  pilot_released_by        uuid,
  pilot_released_at        timestamptz,

  -- Run control.
  started_at               timestamptz,
  paused_at                timestamptz,
  finished_at              timestamptz,
  killed_by                uuid,
  kill_reason              text,

  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),

  constraint gift_campaigns_maker_checker check (approved_by is null or approved_by <> created_by),
  constraint gift_campaigns_selected_needs_stations
    check (station_scope = 'all' or cardinality(station_ids) > 0),
  constraint gift_campaigns_recent_rules check (
    (audience_source <> 'purchased_recently' or purchased_within_days is not null)
    and (audience_source <> 'reporting_recently' or reporting_within_days is not null)),
  constraint gift_campaigns_cap_holds
    check (max_total_kwh is null or estimated_total_kwh is null or estimated_total_kwh <= max_total_kwh)
);

create index if not exists gift_campaigns_status_idx on public.gift_campaigns (status, created_at desc);
create index if not exists gift_campaigns_due_idx
  on public.gift_campaigns (scheduled_at) where status = 'scheduled';

-- Approval needs a cap, a fresh dry-run, and the approver must have seen exactly that list.
create or replace function private.gift_campaigns_approval_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status in ('approved', 'pilot_running', 'pilot_review', 'scheduled', 'running', 'paused', 'completed') then
    if new.max_total_kwh is null then
      raise exception 'gift campaign needs a kWh cap before approval' using errcode = '23514';
    end if;
    if new.dry_run_hash is null or new.dry_run_at is null then
      raise exception 'gift campaign needs a dry-run before approval' using errcode = '23514';
    end if;
    if new.approved_by is null or new.approved_at is null then
      raise exception 'gift campaign needs an approver' using errcode = '23514';
    end if;
    if new.approved_dry_run_hash is distinct from new.dry_run_hash then
      raise exception 'approval does not match the current dry-run list' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists gift_campaigns_approval_guard on public.gift_campaigns;
create trigger gift_campaigns_approval_guard
  before insert or update on public.gift_campaigns
  for each row execute function private.gift_campaigns_approval_guard();

drop trigger if exists gift_campaigns_updated_at on public.gift_campaigns;
create trigger gift_campaigns_updated_at
  before update on public.gift_campaigns
  for each row execute function public.set_updated_at();

-- 2. Recipients: one row per meter -----------------------------------------------------------------
create table if not exists public.gift_campaign_recipients (
  id                    uuid primary key default gen_random_uuid(),
  campaign_id           uuid not null references public.gift_campaigns(id) on delete restrict,
  meter_id              text not null check (btrim(meter_id) <> ''),
  customer_id           text,                      -- upstream customer id (matches customers.upstream_id)
  customer_name         text,                      -- null shows as "name unknown" in the UI
  station_id            text,
  oem_installation_id   uuid,
  tariff_id             text,
  meter_type            text check (meter_type is null or meter_type in ('single_phase', 'three_phase')),

  is_pilot              boolean not null default false,

  -- Delivery.
  status                text not null default 'queued' check (status in (
    'queued', 'claimed', 'sending', 'delivered', 'failed', 'review', 'excluded')),
  exclusion_reason      text,                      -- set only when status = 'excluded'
  attempts              integer not null default 0 check (attempts >= 0),
  next_attempt_at       timestamptz,
  claimed_at            timestamptz,
  claim_token           uuid,
  dispatched_at         timestamptz,
  delivered_at          timestamptz,
  last_error            text,
  remote_task_id        text,
  provider_receipt_ref  text,
  token_last4           text check (token_last4 is null or char_length(token_last4) <= 4),
  priced_amount_minor   bigint check (priced_amount_minor is null or priced_amount_minor > 0),
  units_kwh             numeric(12, 3) check (units_kwh is null or units_kwh >= 0),  -- from the OEM receipt only
  idempotency_key       text not null unique,

  -- Messaging snapshot (contact details copied at dry-run; null when none on file).
  notify_phone          text,
  notify_email          text,
  locale                text not null default 'en' check (locale in ('en', 'yo', 'ha', 'ig')),
  sms_status            text not null default 'not_sent'
    check (sms_status in ('not_sent', 'skipped_no_contact', 'channel_disabled', 'queued', 'sent', 'failed')),
  email_status          text not null default 'not_sent'
    check (email_status in ('not_sent', 'skipped_no_contact', 'channel_disabled', 'queued', 'sent', 'failed')),

  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),

  constraint gift_recipients_one_per_campaign unique (campaign_id, meter_id),
  constraint gift_recipients_exclusion_reason
    check ((status = 'excluded') = (exclusion_reason is not null)),
  constraint gift_recipients_delivered_has_receipt
    check (status <> 'delivered' or (provider_receipt_ref is not null and delivered_at is not null))
);

create index if not exists gift_recipients_campaign_status_idx
  on public.gift_campaign_recipients (campaign_id, status);
create index if not exists gift_recipients_station_idx
  on public.gift_campaign_recipients (campaign_id, station_id);
create index if not exists gift_recipients_due_idx
  on public.gift_campaign_recipients (campaign_id, next_attempt_at)
  where status in ('queued', 'failed');
create index if not exists gift_recipients_meter_idx
  on public.gift_campaign_recipients (meter_id);

-- The approved list is frozen: recipients can be added or removed only while the campaign is still a draft
-- or dry-run. After that only delivery and messaging columns may change.
create or replace function private.gift_recipients_frozen_after_approval()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  campaign_status text;
  target_campaign uuid := coalesce(new.campaign_id, old.campaign_id);
begin
  select status into campaign_status from public.gift_campaigns where id = target_campaign;
  if campaign_status in ('draft', 'dry_run_ready') then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    raise exception 'gift campaign list is frozen after approval' using errcode = '23514';
  end if;
  if tg_op = 'INSERT' then
    raise exception 'gift campaign list is frozen after approval' using errcode = '23514';
  end if;
  if new.campaign_id is distinct from old.campaign_id
     or new.meter_id is distinct from old.meter_id
     or new.customer_id is distinct from old.customer_id
     or new.station_id is distinct from old.station_id
     or new.is_pilot is distinct from old.is_pilot
     or new.idempotency_key is distinct from old.idempotency_key then
    raise exception 'gift campaign list is frozen after approval' using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists gift_recipients_frozen_after_approval on public.gift_campaign_recipients;
create trigger gift_recipients_frozen_after_approval
  before insert or update or delete on public.gift_campaign_recipients
  for each row execute function private.gift_recipients_frozen_after_approval();

drop trigger if exists gift_recipients_updated_at on public.gift_campaign_recipients;
create trigger gift_recipients_updated_at
  before update on public.gift_campaign_recipients
  for each row execute function public.set_updated_at();

-- Claim the next due recipients atomically so two workers never push the same meter.
create or replace function public.claim_gift_recipients(p_campaign_id uuid, p_limit integer, p_pilot_only boolean default false)
returns setof public.gift_campaign_recipients
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  with due as (
    select r.id
    from public.gift_campaign_recipients r
    join public.gift_campaigns c on c.id = r.campaign_id
    where r.campaign_id = p_campaign_id
      and c.status in ('pilot_running', 'running')
      and r.status in ('queued', 'failed')
      and coalesce(r.next_attempt_at, now()) <= now()
      and (not p_pilot_only or r.is_pilot)
      and (c.status = 'running' or r.is_pilot)
    order by r.is_pilot desc, r.created_at, r.id
    limit greatest(p_limit, 0)
    for update of r skip locked
  )
  update public.gift_campaign_recipients r
  set status = 'claimed', claimed_at = now(), claim_token = gen_random_uuid(), attempts = r.attempts + 1
  from due
  where r.id = due.id
  returning r.*;
end;
$$;

revoke all on function public.claim_gift_recipients(uuid, integer, boolean) from public, anon, authenticated;
grant execute on function public.claim_gift_recipients(uuid, integer, boolean) to service_role;

-- Generated tokens live apart from recipients so staff read access to the list can never expose a
-- redeemable token. Kept so a crash between "token generated" and "token sent" resends the same token
-- instead of generating a second one. No staff policy: only the service role can touch it.
create table if not exists public.gift_campaign_tokens (
  recipient_id  uuid primary key references public.gift_campaign_recipients(id) on delete restrict,
  token         text not null check (btrim(token) <> ''),
  units_kwh     numeric(12, 3),
  created_at    timestamptz not null default now()
);

-- 3. Events: append-only stream behind the live board and the report ------------------------------
create table if not exists public.gift_campaign_events (
  id            bigint generated always as identity primary key,
  campaign_id   uuid not null references public.gift_campaigns(id) on delete restrict,
  recipient_id  uuid references public.gift_campaign_recipients(id) on delete restrict,
  event_type    text not null check (event_type in (
    'campaign_created', 'dry_run_built', 'submitted', 'approved', 'rejected', 'pilot_started',
    'pilot_completed', 'pilot_released', 'scheduled', 'started', 'paused', 'resumed', 'killed', 'completed', 'cancelled',
    'recipient_queued', 'recipient_excluded', 'dispatch_claimed', 'dispatch_sent', 'dispatch_confirmed',
    'dispatch_failed', 'dispatch_review', 'dispatch_retry_scheduled', 'oem_circuit_paused',
    'sms_queued', 'sms_sent', 'sms_failed', 'email_queued', 'email_sent', 'email_failed',
    'report_generated', 'vendor_list_exported')),
  actor_type    text not null default 'system' check (actor_type in ('staff', 'system', 'worker')),
  actor_id      uuid,
  detail        jsonb not null default '{}'::jsonb,   -- reason codes and receipts only; never full tokens
  created_at    timestamptz not null default now()
);

create index if not exists gift_events_campaign_idx on public.gift_campaign_events (campaign_id, id desc);
create index if not exists gift_events_recipient_idx on public.gift_campaign_events (recipient_id, id desc)
  where recipient_id is not null;

create or replace function private.gift_campaign_events_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'gift campaign events are append-only' using errcode = '42501';
end;
$$;

drop trigger if exists gift_campaign_events_immutable on public.gift_campaign_events;
create trigger gift_campaign_events_immutable
  before update or delete on public.gift_campaign_events
  for each row execute function private.gift_campaign_events_immutable();

-- 4. Row level security: staff read by permission, writes stay server-side ------------------------
do $$
declare
  rule record;
begin
  for rule in
    select * from (values
      ('gift_campaigns',           'gift.campaigns.view'),
      ('gift_campaign_recipients', 'gift.campaigns.view'),
      ('gift_campaign_events',     'gift.campaigns.view')
    ) as t(table_name, permission)
  loop
    execute format('alter table public.%I enable row level security', rule.table_name);
    execute format('alter table public.%I force row level security', rule.table_name);
    execute format('drop policy if exists %I on public.%I', rule.table_name || '_staff_read', rule.table_name);
    execute format(
      'create policy %I on public.%I for select to authenticated using ((select private.has_permission(%L)))',
      rule.table_name || '_staff_read', rule.table_name, rule.permission);
    execute format('revoke all on public.%I from anon, authenticated', rule.table_name);
    execute format('grant select on public.%I to authenticated', rule.table_name);
    execute format('grant all on public.%I to service_role', rule.table_name);
  end loop;
end $$;

-- Tokens: RLS on, no policy, nothing for staff or anon.
alter table public.gift_campaign_tokens enable row level security;
alter table public.gift_campaign_tokens force row level security;
revoke all on public.gift_campaign_tokens from anon, authenticated;
grant all on public.gift_campaign_tokens to service_role;

grant usage, select on sequence public.gift_campaign_events_id_seq to service_role;

notify pgrst, 'reload schema';
