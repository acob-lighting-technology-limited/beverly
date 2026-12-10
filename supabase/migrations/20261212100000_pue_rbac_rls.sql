-- Beverly PUE role-based access control and row level security.
--
-- Before: any staff member with the `pue` portal could read all PUE data, and only a hard-coded list of
-- roles could change it. Now every PUE route is gated by a `pue.*` permission (backend
-- services/pue-access.ts) granted per role on the Roles page, and the PUE tables answer staff reads
-- only when the signed-in role holds the matching permission.
--
-- Writes stay server-side: no INSERT/UPDATE/DELETE policy is created, so only the service role writes.
-- Keep the key list in sync with PUE_CATALOG in backend/wallet/src/services/rbac.ts.
--
-- Nobody loses access: every role that already has a staff member on the `pue` portal receives the
-- read permissions, and the operations roles keep their write access. PUE settings were Super Admin
-- only and stay that way.

-- 1. Department roles for the PUE deployment oversight teams.
insert into public.roles (role_key, role_name, label, description)
values
  ('custom-pue-bgi', 'PUE Oversight (BGI)', 'PUE Oversight (BGI)',
   'Read-only view of PUE stock, sales, deployments, faults, collections, swaps and the registry.'),
  ('custom-pue-project', 'PUE Project Team', 'PUE Project Team',
   'Follows the PUE rollout: read access to everything, and moves units through delivery, installation and fault handling.'),
  ('custom-pue-accounts', 'PUE Accounts', 'PUE Accounts',
   'Read access to PUE sales, collections and stock, plus finance exception review. Cannot sell, record payments or change stock.')
on conflict (role_key) do update
set role_name = excluded.role_name, label = excluded.label, description = excluded.description, updated_at = now();

-- 2. Grants.
create temporary table _pue_view_keys (permission text primary key) on commit drop;
insert into _pue_view_keys values
  ('pue.dashboard.view'), ('pue.stock.view'), ('pue.sales.view'), ('pue.deployments.view'),
  ('pue.faults.view'), ('pue.recovery.view'), ('pue.swaps.view'), ('pue.registry.view');

create temporary table _pue_operations_keys (permission text primary key) on commit drop;
insert into _pue_operations_keys values
  ('pue.stock.manage'), ('pue.sales.create'), ('pue.payments.record'), ('pue.finance.review'),
  ('pue.deployments.manage'), ('pue.faults.manage'), ('pue.recovery.manage'), ('pue.swaps.manage'),
  ('pue.battery.operate'), ('pue.registry.manage');

-- Department roles.
insert into public.permissions (role_key, route_hash)
select 'custom-pue-bgi', permission from _pue_view_keys
union all select 'custom-pue-project', permission from _pue_view_keys
union all select 'custom-pue-project', p from (values ('pue.deployments.manage'), ('pue.faults.manage')) as t(p)
union all select 'custom-pue-accounts', permission from _pue_view_keys
union all select 'custom-pue-accounts', 'pue.finance.review'
on conflict (role_key, route_hash) do nothing;

-- Roles that already have PUE staff keep reading.
insert into public.permissions (role_key, route_hash)
select distinct u.role_key, k.permission
from public.users u
cross join _pue_view_keys k
where 'pue' = any (u.portal_access)
  and u.role_key is not null
  and u.role_key not in ('super-admin', 'custom-pue-bgi', 'custom-pue-project', 'custom-pue-accounts')
  and exists (select 1 from public.roles r where r.role_key = u.role_key)
on conflict (role_key, route_hash) do nothing;

-- Operations roles could already change PUE data.
insert into public.permissions (role_key, route_hash)
select r.role_key, k.permission
from public.roles r
cross join (select permission from _pue_view_keys union select permission from _pue_operations_keys) k
where r.role_key in ('operations-manager', 'operations-officer')
on conflict (role_key, route_hash) do nothing;

-- 3. Row level security: staff read only what their role may see.
do $$
declare
  rule record;
begin
  for rule in
    select * from (values
      ('pue_appliance_types', 'pue.stock.view'), ('pue_appliance_categories', 'pue.stock.view'),
      ('pue_appliances', 'pue.stock.view'), ('pue_appliance_transfers', 'pue.stock.view'),
      ('pue_appliance_stock_counts', 'pue.stock.view'), ('pue_appliance_stock_events', 'pue.stock.view'),
      ('pue_appliance_stock_minimums', 'pue.stock.view'), ('pue_appliance_inspections', 'pue.stock.view'),
      ('pue_appliance_sales', 'pue.sales.view'), ('pue_appliance_sale_events', 'pue.sales.view'),
      ('pue_appliance_instalments', 'pue.sales.view'), ('pue_appliance_payments', 'pue.sales.view'),
      ('pue_appliance_payment_allocations', 'pue.sales.view'),
      ('pue_appliance_deployment_events', 'pue.deployments.view'),
      ('pue_appliance_faults', 'pue.faults.view'),
      ('pue_appliance_recovery_cases', 'pue.recovery.view'), ('pue_appliance_meter_actions', 'pue.recovery.view'),
      ('pue_appliance_impact', 'pue.dashboard.view'),
      ('pue_swaps', 'pue.swaps.view'), ('pue_swap_payments', 'pue.swaps.view'), ('pue_swap_stations', 'pue.swaps.view'),
      ('pue_batteries', 'pue.swaps.view'), ('pue_battery_custody', 'pue.swaps.view'),
      ('pue_riders', 'pue.registry.view'), ('pue_bikes', 'pue.registry.view'),
      ('pue_bike_assignments', 'pue.registry.view'), ('pue_sites', 'pue.registry.view')
    ) as t(table_name, permission)
  loop
    if to_regclass(format('public.%I', rule.table_name)) is null then
      continue;
    end if;
    execute format('alter table public.%I enable row level security', rule.table_name);
    execute format('drop policy if exists %I on public.%I', rule.table_name || '_staff_read', rule.table_name);
    execute format(
      'create policy %I on public.%I for select to authenticated using ((select private.has_permission(%L)))',
      rule.table_name || '_staff_read', rule.table_name, rule.permission);
    execute format('grant select on public.%I to authenticated', rule.table_name);
  end loop;
end $$;

notify pgrst, 'reload schema';
