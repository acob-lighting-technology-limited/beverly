-- Removes the guard. The repaired statuses are correct and are not reverted.
drop trigger if exists pue_guard_sold_appliance_status on public.pue_appliances;
drop function if exists public.pue_guard_sold_appliance_status();
