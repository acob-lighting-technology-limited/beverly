-- Production has no always-on worker, so gift dispatch runs from Supabase Cron like the other wallet jobs.
-- A separate function is used instead of editing invoke_wallet_maintenance so its task allow-list is untouched.

-- One-row lease: stops two overlapping cron runs from working the same meters. It expires by itself
-- if a run dies, so a crash can never block dispatch for longer than the lease.
create table if not exists public.gift_dispatch_lease (
  singleton     boolean primary key default true check (singleton),
  leased_until  timestamptz not null default 'epoch',
  holder        uuid,
  last_run_at   timestamptz,          -- heartbeat the live board shows, so a dead scheduler is visible
  last_error    text                  -- what the last run died of, if it did
);
-- Safe to run after an earlier version of this migration that lacked the heartbeat columns.
alter table public.gift_dispatch_lease add column if not exists last_run_at timestamptz;
alter table public.gift_dispatch_lease add column if not exists last_error text;
insert into public.gift_dispatch_lease (singleton) values (true) on conflict (singleton) do nothing;

alter table public.gift_dispatch_lease enable row level security;
alter table public.gift_dispatch_lease force row level security;
revoke all on public.gift_dispatch_lease from anon, authenticated;
grant all on public.gift_dispatch_lease to service_role;

create or replace function public.try_acquire_gift_dispatch_lease(p_seconds integer)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_holder uuid;
begin
  if p_seconds is null or p_seconds < 1 or p_seconds > 900 then
    raise exception 'lease must be between 1 and 900 seconds' using errcode = '22023';
  end if;
  update public.gift_dispatch_lease
     set leased_until = now() + make_interval(secs => p_seconds), holder = gen_random_uuid(), last_run_at = now()
   where singleton and leased_until <= now()
  returning holder into v_holder;
  return v_holder;            -- null when another run still holds the lease
end;
$$;

drop function if exists public.release_gift_dispatch_lease(uuid);
create or replace function public.release_gift_dispatch_lease(p_holder uuid, p_error text default null)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.gift_dispatch_lease set leased_until = 'epoch', holder = null, last_error = left(p_error, 500)
   where singleton and holder = p_holder;
$$;

revoke all on function public.try_acquire_gift_dispatch_lease(integer) from public, anon, authenticated;
revoke all on function public.release_gift_dispatch_lease(uuid, text) from public, anon, authenticated;
grant execute on function public.try_acquire_gift_dispatch_lease(integer) to service_role;
grant execute on function public.release_gift_dispatch_lease(uuid, text) to service_role;

create or replace function public.invoke_gift_dispatch()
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
    url := v_url || '?task=gift-dispatch',
    headers := jsonb_build_object('Accept', 'application/json', 'Authorization', 'Bearer ' || v_secret),
    timeout_milliseconds := 15000
  ) into v_request_id;
  return v_request_id;
end;
$$;

revoke all on function public.invoke_gift_dispatch() from public, anon, authenticated;

-- cron.schedule replaces a job that already has the same name. Every minute; the dispatcher does
-- nothing unless MONEY_WRITES_ENABLED is on and a campaign has been moved to pilot or running.
select cron.schedule('wallet-gift-dispatch', '* * * * *', $$select public.invoke_gift_dispatch()$$);

notify pgrst, 'reload schema';
