/**
 * Route registration.
 * All v1 routes registered here. Phase 1 ships health + scaffolds.
 */
import type { FastifyPluginAsync } from 'fastify';
import healthRoutes from './health.js';
import assetRoutes from './assets.js';
import publicRoutes from './public.js';
import vendorRoutes from './vendor.js';
import adminRoutes from './admin.js';
import staffMfaRoutes from './staff-mfa.js';
import adminPasswordRecoveryRoutes from './admin-password-recovery.js';
import webhookRoutes from './webhooks.js';
import customerRoutes from './customer.js';
import acobotRoutes from './acobot.js';
import localePreferenceRoutes from './locale-preferences.js';
import oemRoutes from './oem.js';
import telemetryProbe from './oem-telemetry-probe.js';
import pueYunheRoutes from './pue-yunhe.js';
import pueRegistryRoutes from './pue-registry.js';
import pueSwapRoutes from './pue-swaps.js';
import pueApplianceRoutes from './pue-appliances.js';
import pueAnalyticsRoutes from './pue-analytics.js';
import pueCollectionsRoutes from './pue-collections.js';
import giftCampaignRoutes from './gift-campaigns.js';

const routes: FastifyPluginAsync = async (fastify) => {
    await fastify.register(healthRoutes);
    await fastify.register(assetRoutes);

    await fastify.register(publicRoutes,   { prefix: '/api/v1/public'   });
    await fastify.register(vendorRoutes,   { prefix: '/api/v1/vendor'   });
    // Staff MFA is registered as a sibling (not under adminRoutes) so it skips
    // the admin plugin's global requireStaff() MFA enforcement.
    await fastify.register(staffMfaRoutes, { prefix: '/api/v1/admin/mfa' });
    await fastify.register(adminPasswordRecoveryRoutes, { prefix: '/api/v1/admin/auth' });
    await fastify.register(adminRoutes,    { prefix: '/api/v1/admin'    });
    await fastify.register(webhookRoutes,  { prefix: '/api/v1/webhook'  });
    await fastify.register(customerRoutes, { prefix: '/api/v1/customer' });
    await fastify.register(acobotRoutes,   { prefix: '/api/v1/acobot'   });
    await fastify.register(localePreferenceRoutes, { prefix: '/api/v1/preferences' });
    await fastify.register(oemRoutes, { prefix: '/api/v1/oem' });
    await fastify.register(telemetryProbe, { prefix: '/api/v1/oem' });
    await fastify.register(pueYunheRoutes, { prefix: '/api/v1/pue' });
    await fastify.register(pueRegistryRoutes, { prefix: '/api/v1/pue' });
    await fastify.register(pueSwapRoutes, { prefix: '/api/v1/pue' });
    await fastify.register(pueApplianceRoutes, { prefix: '/api/v1/pue' });
    await fastify.register(pueAnalyticsRoutes, { prefix: '/api/v1/pue' });
    await fastify.register(pueCollectionsRoutes, { prefix: '/api/v1/pue' });
    await fastify.register(giftCampaignRoutes, { prefix: '/api/v1/gifts' });
};

export default routes;
