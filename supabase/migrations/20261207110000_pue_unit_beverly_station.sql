-- Appliance units are stocked at a Beverly station ID. A unit sells only to a customer at that
-- station; move the stock first to sell it elsewhere. pue_sites links are left in place.
alter table public.pue_appliances
  add column if not exists station_id text check (station_id is null or char_length(station_id) between 1 and 64);
alter table public.pue_appliance_stock_events
  add column if not exists from_station_id text,
  add column if not exists to_station_id text;

create or replace function public.pue_record_appliance_stock_event()
returns trigger language plpgsql security invoker set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into public.pue_appliance_stock_events(appliance_id,to_status,to_site_id,to_station_id)
      values(new.id,new.status,new.site_id,new.station_id);
  elsif (old.status, old.site_id, old.station_id) is distinct from (new.status, new.site_id, new.station_id) then
    insert into public.pue_appliance_stock_events(appliance_id,from_status,to_status,from_site_id,to_site_id,from_station_id,to_station_id)
      values(new.id,old.status,new.status,old.site_id,new.site_id,old.station_id,new.station_id);
  end if;
  return new;
end $$;
drop trigger if exists pue_appliance_stock_event on public.pue_appliances;
create trigger pue_appliance_stock_event after insert or update of status, site_id, station_id on public.pue_appliances
  for each row execute function public.pue_record_appliance_stock_event();

-- Applies to new sales and to resuming a cancelled one.
create or replace function public.pue_guard_appliance_sale_station()
returns trigger language plpgsql security invoker set search_path = public as $$
begin
  if not exists (
    select 1 from public.pue_appliances a, public.customers c
    where a.id = new.appliance_id and c.id = new.customer_id
      and upper(btrim(a.station_id)) = upper(btrim(c.site_code))
  ) then raise exception 'stock_station_mismatch' using errcode = 'P0002'; end if;
  return new;
end $$;
revoke execute on function public.pue_guard_appliance_sale_station() from public, anon, authenticated;
grant execute on function public.pue_guard_appliance_sale_station() to service_role;
drop trigger if exists pue_guard_appliance_sale_station on public.pue_appliance_sales;
create trigger pue_guard_appliance_sale_station before insert on public.pue_appliance_sales
  for each row execute function public.pue_guard_appliance_sale_station();
drop trigger if exists pue_guard_appliance_resume_station on public.pue_appliance_sales;
create trigger pue_guard_appliance_resume_station before update of status on public.pue_appliance_sales
  for each row when (old.status = 'cancelled' and new.status = 'active')
  execute function public.pue_guard_appliance_sale_station();
