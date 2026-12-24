/**
 * RBAC core — permission catalog, role defaults, and DB-backed resolution.
 *
 * This is the single source of truth for wallet staff permissions. Both the
 * admin route plugin (URL → permission mapping) and the auth plugin's
 * `requirePermission()` decorator resolve grants through here, so every
 * staff-facing surface enforces the same policy.
 */
import { adminClient } from '../db/supabase.js';

/** Beverly products a permission belongs to. The Roles page splits the matrix by these. */
export type PermissionProduct = 'crm' | 'wallet' | 'pue' | 'call' | 'developer';

export const PERMISSION_PRODUCTS: { key: PermissionProduct; label: string }[] = [
    { key: 'crm', label: 'Beverly CRM' },
    { key: 'wallet', label: 'Beverly Wallet Admin' },
    { key: 'pue', label: 'Beverly PUE' },
    { key: 'call', label: 'Beverly Call Centre' },
    { key: 'developer', label: 'Developer' },
];

export interface PermissionCatalogEntry {
    key: string;
    label: string;
    group: string;
    risk: 'low' | 'medium' | 'high' | 'critical';
    products: PermissionProduct[];
}

type BaseEntry = Omit<PermissionCatalogEntry, 'products'>;

/**
 * Wallet permissions are shared by the CRM, Wallet Admin and Beverly Call, which all call the same
 * admin API. This map says which products each one is meaningful for; anything unlisted is Wallet Admin only.
 */
const WALLET_PERMISSION_PRODUCTS: Record<string, PermissionProduct[]> = {
    'wallet.dashboard.view': ['crm', 'wallet'],
    'wallet.customers.view': ['crm', 'wallet', 'call'],
    'wallet.meters.approve': ['crm'],
    'wallet.vending.monitor': ['crm', 'wallet', 'call'],
    'wallet.disputes.manage': ['crm', 'call'],
    'wallet.support.manage': ['call', 'wallet'],
    'wallet.consumption.view': ['crm'],
    'wallet.reports.view': ['crm', 'wallet'],
    'dev.console': ['developer'],
};

const WALLET_CATALOG: BaseEntry[] = [
    { key: 'wallet.dashboard.view', label: 'View operations dashboard', group: 'Overview', risk: 'low' },
    { key: 'wallet.vendors.review', label: 'Review vendor applications', group: 'Vendors', risk: 'medium' },
    { key: 'wallet.vendors.manage', label: 'Create and manage vendors', group: 'Vendors', risk: 'high' },
    { key: 'wallet.customers.view', label: 'View customer accounts', group: 'Customers', risk: 'high' },
    { key: 'wallet.meters.approve', label: 'Approve customer meter links', group: 'Customers', risk: 'high' },
    { key: 'wallet.kyc.view', label: 'View customer and vendor KYC', group: 'Compliance', risk: 'high' },
    { key: 'wallet.kyc.review', label: 'Approve or reject KYC tiers', group: 'Compliance', risk: 'critical' },
    { key: 'wallet.kyc.settings.manage', label: 'Manage KYC tier limits', group: 'Compliance', risk: 'critical' },
    { key: 'wallet.funding.view', label: 'View funding queue', group: 'Money', risk: 'medium' },
    { key: 'wallet.funding.approve', label: 'Approve customer and vendor funding', group: 'Money', risk: 'critical' },
    { key: 'wallet.vendor_transfers.manage', label: 'Transfer balances between vendor wallets', group: 'Money', risk: 'critical' },
    { key: 'wallet.vending.monitor', label: 'Monitor vending activity', group: 'Money', risk: 'medium' },
    { key: 'wallet.refunds.manage', label: 'Approve refunds', group: 'Operations', risk: 'critical' },
    { key: 'wallet.disputes.manage', label: 'Resolve disputes', group: 'Operations', risk: 'medium' },
    { key: 'wallet.support.manage', label: 'Manage support (FAQ, tickets, chat)', group: 'Operations', risk: 'medium' },
    { key: 'wallet.announcements.manage', label: 'Send wallet announcements', group: 'Operations', risk: 'high' },
    { key: 'wallet.settlement.view', label: 'View settlement batches', group: 'Operations', risk: 'medium' },
    { key: 'wallet.reconciliation.run', label: 'Run reconciliation', group: 'Operations', risk: 'high' },
    { key: 'wallet.fraud.review', label: 'Resolve fraud reviews', group: 'Compliance', risk: 'high' },
    { key: 'wallet.privacy.review', label: 'Review privacy requests', group: 'Compliance', risk: 'high' },
    { key: 'wallet.audit.view', label: 'View audit and security events', group: 'Compliance', risk: 'high' },
    { key: 'wallet.flags.manage', label: 'Manage feature flags', group: 'Launch', risk: 'critical' },
    { key: 'wallet.vat.manage', label: 'Govern VAT policies', group: 'Money', risk: 'critical' },
    { key: 'wallet.access.manage', label: 'Manage roles and permissions', group: 'Access', risk: 'critical' },
    { key: 'wallet.reports.view', label: 'View and export wallet reports', group: 'Analytics', risk: 'medium' },
    { key: 'dev.console', label: 'Access developer console', group: 'Developer', risk: 'critical' },
    { key: 'wallet.consumption.view', label: 'View consumption analytics', group: 'Analytics', risk: 'low' },
];

/** Beverly PUE permissions. Enforced per route by services/pue-access.ts and per table by RLS. */
const PUE_CATALOG: PermissionCatalogEntry[] = ([
    { key: 'pue.dashboard.view', label: 'View PUE dashboards, revenue and impact', group: 'Overview', risk: 'low' },
    { key: 'pue.stock.view', label: 'View appliance stock, transfers and inspections', group: 'Stock', risk: 'low' },
    { key: 'pue.stock.manage', label: 'Add, import, transfer, count and inspect stock', group: 'Stock', risk: 'high' },
    { key: 'pue.sales.view', label: 'View appliance sales and customers', group: 'Sales', risk: 'medium' },
    { key: 'pue.sales.create', label: 'Sell appliances and edit sale contacts', group: 'Sales', risk: 'high' },
    { key: 'pue.payments.record', label: 'Record and collect appliance payments', group: 'Finance', risk: 'critical' },
    { key: 'pue.finance.review', label: 'Review finance exceptions and reconcile legacy sales', group: 'Finance', risk: 'critical' },
    { key: 'pue.deployments.view', label: 'View delivery and installation pipeline', group: 'Deployment', risk: 'low' },
    { key: 'pue.deployments.manage', label: 'Move units through delivery and installation', group: 'Deployment', risk: 'medium' },
    { key: 'pue.faults.view', label: 'View appliance faults', group: 'After-sales', risk: 'low' },
    { key: 'pue.faults.manage', label: 'Log, assign and resolve faults', group: 'After-sales', risk: 'medium' },
    { key: 'pue.recovery.view', label: 'View recovery cases and escalations', group: 'Collections', risk: 'medium' },
    { key: 'pue.recovery.manage', label: 'Manage recovery cases, escalations, resume and end sales', group: 'Collections', risk: 'critical' },
    { key: 'pue.swaps.view', label: 'View battery swaps, custody and battery data', group: 'Battery swap', risk: 'low' },
    { key: 'pue.swaps.manage', label: 'Create, collect payment for and complete swaps', group: 'Battery swap', risk: 'high' },
    { key: 'pue.battery.operate', label: 'Send commands to physical batteries', group: 'Battery swap', risk: 'critical' },
    { key: 'pue.registry.view', label: 'View riders, bikes and assignments', group: 'Registry', risk: 'medium' },
    { key: 'pue.registry.manage', label: 'Create and edit riders, bikes and assignments', group: 'Registry', risk: 'high' },
    { key: 'pue.settings.manage', label: 'Change PUE payment, swap and escalation settings', group: 'Settings', risk: 'critical' },
] as BaseEntry[]).map((entry) => ({ ...entry, products: ['pue'] as PermissionProduct[] }));

/**
 * Holiday gift campaigns. Granted to nobody by default except Super Admin: assign them on the Roles page.
 * Keep the creator and approver on different roles or people (the approver can never be the creator).
 */
const GIFT_CATALOG: PermissionCatalogEntry[] = ([
    { key: 'gift.campaigns.view', label: 'View gift campaigns and the live dispatch board', group: 'Gift campaigns', risk: 'medium' },
    { key: 'gift.campaigns.create', label: 'Create gift campaigns, build dry-runs and submit them', group: 'Gift campaigns', risk: 'high' },
    { key: 'gift.campaigns.approve', label: 'Approve or reject gift campaigns', group: 'Gift campaigns', risk: 'critical' },
    { key: 'gift.campaigns.dispatch', label: 'Run the pilot, release, pause, resume and kill gift dispatch', group: 'Gift campaigns', risk: 'critical' },
    { key: 'gift.reports.export', label: 'Download gift reports and vendor lists', group: 'Gift campaigns', risk: 'medium' },
] as BaseEntry[]).map((entry) => ({ ...entry, products: ['wallet', 'crm'] as PermissionProduct[] }));

export const PERMISSION_CATALOG: PermissionCatalogEntry[] = [
    ...WALLET_CATALOG.map((entry) => ({ ...entry, products: WALLET_PERMISSION_PRODUCTS[entry.key] ?? ['wallet'] as PermissionProduct[] })),
    ...PUE_CATALOG,
    ...GIFT_CATALOG,
];

export const PUE_VIEW_PERMISSIONS = PUE_CATALOG.map((p) => p.key).filter((key) => key.endsWith('.view'));

/**
 * Starting grants. The database is the truth at run time; migration 20261212100000 seeds the same sets.
 * Operations roles could already change PUE data, so they keep that. Settings stay Super Admin only.
 */
const PUE_OPERATIONS_PERMISSIONS = PUE_CATALOG.map((p) => p.key).filter((key) => key !== 'pue.settings.manage');

export const DEFAULT_ROLE_PERMISSIONS: Record<string, string[]> = {
    'super-admin': PERMISSION_CATALOG.map((p) => p.key),
    developer: ['dev.console'],
    'operations-manager': [
        'wallet.dashboard.view', 'wallet.vendors.review', 'wallet.vending.monitor',
        'wallet.customers.view', 'wallet.meters.approve', 'wallet.kyc.view', 'wallet.kyc.review', 'wallet.disputes.manage', 'wallet.support.manage', 'wallet.announcements.manage', 'wallet.settlement.view', 'wallet.reconciliation.run',
        'wallet.fraud.review', 'wallet.audit.view', 'wallet.consumption.view', 'wallet.reports.view',
        ...PUE_OPERATIONS_PERMISSIONS,
    ],
    'operations-officer': [
        'wallet.dashboard.view', 'wallet.vending.monitor', 'wallet.customers.view',
        'wallet.meters.approve', 'wallet.disputes.manage', 'wallet.support.manage',
        'wallet.consumption.view', 'wallet.reports.view',
        ...PUE_OPERATIONS_PERMISSIONS,
    ],
    'finance-checker': [
        'wallet.dashboard.view', 'wallet.funding.view', 'wallet.funding.approve',
        'wallet.customers.view', 'wallet.refunds.manage', 'wallet.settlement.view', 'wallet.reconciliation.run',
        'wallet.audit.view', 'wallet.vat.manage', 'wallet.vendor_transfers.manage', 'wallet.consumption.view', 'wallet.reports.view',
        ...PUE_VIEW_PERMISSIONS,
    ],
    account: [
        'wallet.dashboard.view', 'wallet.funding.view', 'wallet.customers.view', 'wallet.vending.monitor',
        'wallet.settlement.view', 'wallet.reconciliation.run', 'wallet.consumption.view', 'wallet.reports.view',
        ...PUE_VIEW_PERMISSIONS,
    ],
};

export const ROLE_LABELS: Record<string, string> = {
    'super-admin': 'Super Admin',
    developer: 'Developer',
    'operations-manager': 'Operations Manager',
    'operations-officer': 'Operations Officer',
    'finance-checker': 'Finance Checker',
    account: 'Account Officer',
};

export const ROLE_LEGACY_NAMES: Record<string, string> = {
    'super-admin': 'admin',
    developer: 'developer',
    'operations-manager': 'ops',
    'operations-officer': 'operations-officer',
    'finance-checker': 'analyst',
    account: 'finance',
};

export const SYSTEM_ROLE_KEYS = new Set(Object.keys(DEFAULT_ROLE_PERMISSIONS));
export const CUSTOM_ROLE_RESTRICTED_PERMISSIONS = new Set(['dev.console']);

export class PermissionResolutionError extends Error {
    constructor(message = 'Permissions could not be verified.') {
        super(message);
        this.name = 'PermissionResolutionError';
    }
}

// Seed flag — runs once per server lifetime, not on every request.
let _accessDefaultsSeeded = false;
let _accessDefaultsPromise: Promise<void> | null = null;

export async function ensureAccessDefaults(): Promise<void> {
    if (_accessDefaultsSeeded) return;
    // Deduplicate concurrent calls during startup (e.g. multiple requests arriving before the first finishes).
    if (_accessDefaultsPromise) return _accessDefaultsPromise;
    _accessDefaultsPromise = (async () => {
        for (const [roleKey, label] of Object.entries(ROLE_LABELS)) {
            await adminClient.from('roles').upsert({
                name: ROLE_LEGACY_NAMES[roleKey] ?? roleKey,
                role_key: roleKey,
                role_name: label,
                label,
                description: roleKey === 'super-admin'
                    ? 'Full wallet administration and access control.'
                    : 'Wallet administration role managed by Beverly access policy.',
            }, { onConflict: 'role_key' });
        }
        _accessDefaultsSeeded = true;
    })();
    return _accessDefaultsPromise;
}

export async function permissionsForRole(role: string): Promise<Set<string>> {
    if (role === 'super-admin') return new Set(PERMISSION_CATALOG.map((p) => p.key));
    const { data, error } = await adminClient.from('permissions').select('route_hash').eq('role_key', role);
    if (error) throw new PermissionResolutionError(error.message);
    return new Set((data ?? []).map((p: any) => p.route_hash));
}

export async function roleHasPermission(role: string, permission: string): Promise<boolean> {
    const grants = await permissionsForRole(role);
    return grants.has(permission);
}
