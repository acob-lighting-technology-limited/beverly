import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router';
import LiveMapPage from '../views/LiveMapPage.vue';
import DiagnosticsPage from '../views/DiagnosticsPage.vue';
import RegistryPage from '../views/RegistryPage.vue';
import SalesPage from '../views/SalesPage.vue';
import SwapsPage from '../views/SwapsPage.vue';
import AppliancesOverviewPage from '../views/AppliancesOverviewPage.vue';
import ApplianceSalesPage from '../views/ApplianceSalesPage.vue';
import ApplianceFaultsPage from '../views/ApplianceFaultsPage.vue';
import ApplianceStockOpsPage from '../views/ApplianceStockOpsPage.vue';
import ApplianceManagementPage from '../views/ApplianceManagementPage.vue';
import ApplianceCollectionsPage from '../views/ApplianceCollectionsPage.vue';
import ApplianceRevenuePage from '../views/ApplianceRevenuePage.vue';
import ApplianceImpactPage from '../views/ApplianceImpactPage.vue';
import ApplianceDeploymentsPage from '../views/ApplianceDeploymentsPage.vue';
import ApplianceAnalyticsPage from '../views/ApplianceAnalyticsPage.vue';
import BatteryDashboardPage from '../views/BatteryDashboardPage.vue';
import BatteryAnalyticsPage from '../views/BatteryAnalyticsPage.vue';
import LoginView from '../views/LoginView.vue';
import ForgotPasswordView from '../views/ForgotPasswordView.vue';
import ResetPasswordView from '../views/ResetPasswordView.vue';
import PueHubView from '../views/PueHubView.vue';
import { useBatterySwapAuthStore } from '../stores/auth';
import { SCREEN_NEEDS } from '../lib/pue-permissions.js';

const routes: RouteRecordRaw[] = [
  { path: '/', redirect: '/hub' },
  {
    // First screen after sign-in: pick Battery Swap Stations or Electronic Appliances.
    path: '/hub',
    name: 'hub',
    component: PueHubView,
    meta: { title: 'PUE Hub', standalone: true }
  },
  {
    path: '/login',
    name: 'login',
    component: LoginView,
    meta: { title: 'Sign In', public: true }
  },
  {
    path: '/forgot-password',
    name: 'forgot-password',
    component: ForgotPasswordView,
    meta: { title: 'Forgot Password', public: true }
  },
  {
    path: '/reset-password',
    name: 'reset-password',
    component: ResetPasswordView,
    meta: { title: 'Reset Password', public: true }
  },
  {
    path: '/sites',
    name: 'sites',
    component: RegistryPage,
    meta: { title: 'Sites', resource: 'sites' }
  },
  {
    path: '/swap-stations',
    name: 'swap-stations',
    component: RegistryPage,
    meta: { title: 'Swap stations', resource: 'swap-stations' }
  },
  {
    path: '/bikes',
    name: 'bikes',
    component: RegistryPage,
    meta: { title: 'Bikes', resource: 'bikes' }
  },
  {
    path: '/batteries',
    name: 'batteries',
    component: RegistryPage,
    meta: { title: 'Batteries', resource: 'batteries' }
  },
  {
    path: '/riders',
    name: 'riders',
    component: RegistryPage,
    meta: { title: 'Riders', resource: 'riders' }
  },
  // Battery swap dashboard and analytics.
  { path: '/dashboard', name: 'dashboard', component: BatteryDashboardPage, meta: { title: 'Dashboard' } },
  { path: '/analytics', name: 'analytics', component: BatteryAnalyticsPage, meta: { title: 'Analytics' } },
  { path: '/sales', name: 'sales', component: SalesPage, meta: { title: 'Bike sales' } },
  { path: '/swaps', name: 'swaps', component: SwapsPage, meta: { title: 'Swaps' } },
  // Appliances workspace (fridges, grinders): sold to Beverly CRM customers.
  { path: '/appliances', name: 'appliances', component: AppliancesOverviewPage, meta: { title: 'Appliances', area: 'appliances' } },
  { path: '/appliance-types', name: 'appliance-types', component: RegistryPage, meta: { title: 'Appliance catalogue', resource: 'appliance-types', area: 'appliances' } },
  { path: '/appliance-categories', name: 'appliance-categories', component: RegistryPage, meta: { title: 'Appliance categories', resource: 'appliance-categories', area: 'appliances' } },
  { path: '/appliance-units', name: 'appliance-units', component: RegistryPage, meta: { title: 'Appliance units', resource: 'appliance-units', area: 'appliances' } },
  { path: '/appliance-sales', name: 'appliance-sales', component: ApplianceSalesPage, meta: { title: 'Appliance sales', area: 'appliances' } },
  { path: '/appliance-repayments', name: 'appliance-repayments', component: ApplianceSalesPage, props: { repayments: true }, meta: { title: 'Appliance repayments', area: 'appliances' } },
  { path: '/appliance-analytics', name: 'appliance-analytics', component: ApplianceAnalyticsPage, meta: { title: 'Appliance analytics', area: 'appliances' } },
  { path: '/appliance-faults', name: 'appliance-faults', component: ApplianceFaultsPage, meta: { title: 'Faults and service', area: 'appliances' } },
  { path: '/appliance-stock-ops', name: 'appliance-stock-ops', component: ApplianceStockOpsPage, meta: { title: 'Stock operations', area: 'appliances' } },
  { path: '/appliance-management', name: 'appliance-management', component: ApplianceManagementPage, meta: { title: 'Management', area: 'appliances' } },
  { path: '/appliance-collections', name: 'appliance-collections', component: ApplianceCollectionsPage, meta: { title: 'Collections', area: 'appliances' } },
  { path: '/appliance-revenue', name: 'appliance-revenue', component: ApplianceRevenuePage, meta: { title: 'Revenue', area: 'appliances' } },
  { path: '/appliance-impact', name: 'appliance-impact', component: ApplianceImpactPage, meta: { title: 'Appliance impact', area: 'appliances' } },
  { path: '/appliance-deployments', name: 'appliance-deployments', component: ApplianceDeploymentsPage, meta: { title: 'Deployments', area: 'appliances' } },
  // Old demo pages were replaced by the registry screens above.
  { path: '/stations', redirect: '/sites' },
  { path: '/fleet', redirect: '/bikes' },
  { path: '/crm', redirect: '/riders' },
  {
    path: '/map',
    name: 'map',
    component: LiveMapPage,
    meta: { title: 'Live map' }
  },
  {
    path: '/diagnostics',
    name: 'diagnostics',
    component: DiagnosticsPage,
    meta: { title: 'Diagnostics' }
  },
  { path: '/:pathMatch(.*)*', redirect: '/hub' }
];

export const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL || '/pue/'),
  routes,
  scrollBehavior() {
    return { top: 0 };
  }
});

router.beforeEach((to, _from, next) => {
  if (to.meta?.title) {
    document.title = `${to.meta.title} · Beverly PUE`;
  }

  const auth = useBatterySwapAuthStore();
  auth.hydrate();

  const isPublic = Boolean(to.meta?.public);

  if (!isPublic && !auth.isAuthenticated) {
    return next({
      path: '/login',
      query: { redirect: to.fullPath }
    });
  }

  if (to.path === '/login' && auth.isAuthenticated) {
    return next({ path: '/hub' });
  }

  // A role without the permission for a screen goes back to the hub. Wait for the list first, so a
  // page refresh does not bounce someone who is allowed. The server still refuses what they cannot use.
  const needs = SCREEN_NEEDS[to.path];
  if (needs && auth.permissionsLoaded && !auth.can(needs)) {
    return next({ path: '/hub' });
  }

  next();
});
