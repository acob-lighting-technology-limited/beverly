/**
 * Which PUE permission opens each screen. The server enforces every route (backend
 * services/pue-access.ts); this only hides what the signed-in role could not use, so a viewer
 * never meets a button that answers 403. Keep the keys in step with PUE_CATALOG in
 * backend/wallet/src/services/rbac.ts.
 * Used by: router/index.ts (route guard), App.vue (navigation), stores/auth.ts (can).
 */
/** Any one of the listed permissions opens the screen. The hub is open to every PUE user. */
/** @type {Record<string, readonly string[]>} */
export const SCREEN_NEEDS = {
  '/dashboard': ['pue.dashboard.view', 'pue.swaps.view'],
  '/analytics': ['pue.dashboard.view', 'pue.swaps.view'],
  '/swaps': ['pue.swaps.view'],
  '/sites': ['pue.registry.view'],
  '/swap-stations': ['pue.registry.view'],
  '/bikes': ['pue.registry.view'],
  '/batteries': ['pue.registry.view'],
  '/riders': ['pue.registry.view'],
  '/sales': ['pue.registry.view'],
  '/map': ['pue.swaps.view'],
  '/diagnostics': ['pue.swaps.view'],
  '/appliances': ['pue.dashboard.view'],
  '/appliance-analytics': ['pue.dashboard.view'],
  '/appliance-management': ['pue.dashboard.view'],
  '/appliance-revenue': ['pue.dashboard.view'],
  '/appliance-impact': ['pue.dashboard.view'],
  '/appliance-types': ['pue.stock.view'],
  '/appliance-categories': ['pue.stock.view'],
  '/appliance-units': ['pue.stock.view'],
  '/appliance-stock-ops': ['pue.stock.view'],
  '/appliance-sales': ['pue.sales.view'],
  '/appliance-repayments': ['pue.sales.view'],
  '/appliance-deployments': ['pue.deployments.view'],
  '/appliance-collections': ['pue.recovery.view'],
  '/appliance-faults': ['pue.faults.view'],
};

/** The write permission behind each registry list, for hiding its Add, Edit and Import controls. */
/** @type {Record<string, string>} */
export const REGISTRY_MANAGE = {
  sites: 'pue.registry.manage', 'swap-stations': 'pue.registry.manage', bikes: 'pue.registry.manage',
  batteries: 'pue.registry.manage', riders: 'pue.registry.manage',
  'appliance-types': 'pue.stock.manage', 'appliance-categories': 'pue.stock.manage', 'appliance-units': 'pue.stock.manage',
};

/**
 * @param {readonly string[] | null | undefined} granted
 * @param {readonly string[] | string | undefined} needs
 * @returns {boolean}
 */
export function allows(granted, needs) {
  if (!needs) return true;
  const list = typeof needs === 'string' ? [needs] : needs;
  if (!list.length) return true;
  return list.some((key) => granted?.includes(key));
}
