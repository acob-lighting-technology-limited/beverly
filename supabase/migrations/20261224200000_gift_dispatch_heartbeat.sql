-- Records when gift dispatch last ran and what it died of, so the live board can show a dead scheduler.
-- Apply this before deploying the code that sends p_error: older code keeps working because p_error has a default.
alter table public.gift_dispatch_lease
  add column if not exists last_run_at timestamptz,
  add column if not exists last_error  text;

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

-- Dropped, not overloaded: with both signatures present, a call with only p_holder is ambiguous.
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

notify pgrst, 'reload schema';
