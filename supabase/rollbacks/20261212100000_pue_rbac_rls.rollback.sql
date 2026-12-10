-- Rolls back 20261212100000_pue_rbac_rls.sql.
-- Removes the staff read policies and select grants, every pue.* permission grant and the three PUE
-- department roles (a role is kept if a staff member is still assigned to it).
-- After this, the backend must also be rolled back, or PUE routes refuse every non-Super-Admin request.

do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'pue_appliance_types', 'pue_appliance_categories', 'pue_appliances', 'pue_appliance_transfers',
    'pue_appliance_stock_counts', 'pue_appliance_stock_events', 'pue_appliance_stock_minimums',
    'pue_appliance_inspections', 'pue_appliance_sales', 'pue_appliance_sale_events', 'pue_appliance_instalments',
    'pue_appliance_payments', 'pue_appliance_payment_allocations', 'pue_appliance_deployment_events',
    'pue_appliance_faults', 'pue_appliance_recovery_cases', 'pue_appliance_meter_actions', 'pue_appliance_impact',
    'pue_swaps', 'pue_swap_payments', 'pue_swap_stations', 'pue_batteries', 'pue_battery_custody',
    'pue_riders', 'pue_bikes', 'pue_bike_assignments', 'pue_sites'
  ]
  loop
    if to_regclass(format('public.%I', table_name)) is null then
      continue;
    end if;
    execute format('drop policy if exists %I on public.%I', table_name || '_staff_read', table_name);
    execute format('revoke select on public.%I from authenticated', table_name);
  end loop;
end $$;

delete from public.permissions where route_hash like 'pue.%';

delete from public.roles r
where r.role_key in ('custom-pue-bgi', 'custom-pue-project', 'custom-pue-accounts')
  and not exists (select 1 from public.users u where u.role_key = r.role_key);

notify pgrst, 'reload schema';
