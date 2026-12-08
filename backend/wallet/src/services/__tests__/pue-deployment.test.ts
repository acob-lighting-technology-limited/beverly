import { describe, expect, it } from 'vitest';
import { deploymentSchema } from '../pue-deployment.js';
import { startedOn } from '../pue-impact.js';

describe('appliance deployment', () => {
    it('needs a receiver and serial before an appliance counts as received', () => {
        expect(() => deploymentSchema.parse({ action: 'deploy', date: '2026-12-08' })).toThrow();
        expect(deploymentSchema.parse({ action: 'deploy', date: '2026-12-08', receivedBy: 'Ada', serialNumber: 'FR-1' }).action).toBe('deploy');
        expect(() => deploymentSchema.parse({ action: 'fail', note: '' })).toThrow();
    });
    it('starts use at delivery, not at the deposit', () => {
        const sale = { created_at: '2026-11-01T10:00:00Z', deployed_on: null };
        expect(startedOn({ ...sale, deployment_status: 'pending' })).toBeNull();
        expect(startedOn({ ...sale, deployment_status: 'deployed', deployed_on: '2026-11-20' })).toBe('2026-11-20');
        expect(startedOn({ ...sale, deployment_status: 'unrecorded' })).toBe('2026-11-01');
    });
});
