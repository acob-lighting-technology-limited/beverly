-- Phase 1 of the paid-but-no-token loop: operations_exceptions becomes the case table.
alter table public.operations_exceptions
  add column if not exists rule_id text,
  add column if not exists station_id text,
  add column if not exists money_at_risk_minor bigint,
  add column if not exists recommended_action text,
  add column if not exists last_seen_at timestamptz,
  add column if not exists resolved_at timestamptz,
  add column if not exists resolution text,
  add column if not exists proof_ref text,
  add column if not exists false_alarm boolean not null default false;

create index if not exists operations_exceptions_open_idx
  on public.operations_exceptions (category, status, created_at);

create table if not exists public.operations_exception_events (
  id            bigint generated always as identity primary key,
  exception_id  uuid not null references public.operations_exceptions(id) on delete restrict,
  from_status   text,
  to_status     text not null,
  note          text,
  created_at    timestamptz not null default now()
);
create index if not exists operations_exception_events_case_idx
  on public.operations_exception_events (exception_id, id);

alter table public.operations_exception_events enable row level security;
alter table public.operations_exception_events force row level security;
revoke all on public.operations_exception_events from anon, authenticated;
grant select, insert on public.operations_exception_events to service_role;

-- Production has no always-on worker, so detection runs from Supabase Cron like the other wallet jobs.
create or replace function public.invoke_case_detection()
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
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'beverly_wallet_maintenance_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'beverly_cron_secret';
  if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then
    raise exception 'Wallet maintenance Vault secrets are not configured';
  end if;

  select net.http_get(
    url := v_url || '?task=case-detection',
    headers := jsonb_build_object('Accept', 'application/json', 'Authorization', 'Bearer ' || v_secret),
    timeout_milliseconds := 15000
  ) into v_request_id;
  return v_request_id;
end;
$$;

revoke all on function public.invoke_case_detection() from public, anon, authenticated;

-- The endpoint does nothing unless CASE_DETECTION_ENABLED is "true".
select cron.schedule('wallet-case-detection', '*/5 * * * *', $$select public.invoke_case_detection()$$);

notify pgrst, 'reload schema';
