-- Roll the wallet code back first: it sends p_error, which the restored function does not accept.
drop function if exists public.release_gift_dispatch_lease(uuid, text);

create or replace function public.release_gift_dispatch_lease(p_holder uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.gift_dispatch_lease set leased_until = 'epoch', holder = null
   where singleton and holder = p_holder;
$$;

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
     set leased_until = now() + make_interval(secs => p_seconds), holder = gen_random_uuid()
   where singleton and leased_until <= now()
  returning holder into v_holder;
  return v_holder;
end;
$$;

revoke all on function public.try_acquire_gift_dispatch_lease(integer) from public, anon, authenticated;
revoke all on function public.release_gift_dispatch_lease(uuid) from public, anon, authenticated;
grant execute on function public.try_acquire_gift_dispatch_lease(integer) to service_role;
grant execute on function public.release_gift_dispatch_lease(uuid) to service_role;

alter table public.gift_dispatch_lease drop column if exists last_run_at, drop column if exists last_error;

notify pgrst, 'reload schema';
