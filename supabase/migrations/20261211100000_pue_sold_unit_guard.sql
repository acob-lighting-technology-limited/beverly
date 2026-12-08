-- A unit with an active or completed sale stays Sold. Repairs units already out of step, then
-- enforces it in the database so no screen or script can undo a sale by editing the unit.
-- Ending a sale changes the sale first and the unit second, so cancel and repossess still work.

update public.pue_appliances a
  set status = 'sold'
  where a.status <> 'sold'
    and exists (
      select 1 from public.pue_appliance_sales s
      where s.appliance_id = a.id and s.status in ('active', 'completed')
    );

create or replace function public.pue_guard_sold_appliance_status()
returns trigger language plpgsql security invoker set search_path = public as $$
begin
  if exists (
    select 1 from public.pue_appliance_sales s
    where s.appliance_id = new.id and s.status in ('active', 'completed')
  ) then
    raise exception 'unit_has_open_sale' using errcode = 'P0002';
  end if;
  return new;
end $$;
revoke execute on function public.pue_guard_sold_appliance_status() from public, anon, authenticated;
grant execute on function public.pue_guard_sold_appliance_status() to service_role;

drop trigger if exists pue_guard_sold_appliance_status on public.pue_appliances;
create trigger pue_guard_sold_appliance_status before update of status on public.pue_appliances
  for each row when (old.status is distinct from new.status and new.status <> 'sold')
  execute function public.pue_guard_sold_appliance_status();
