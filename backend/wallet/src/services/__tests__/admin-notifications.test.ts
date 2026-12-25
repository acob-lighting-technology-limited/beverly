import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    isFlagEnabled: vi.fn(),
    isResendConfigured: vi.fn(),
    sendEmail: vi.fn(),
    sendBatch: vi.fn(),
}));

vi.mock('../../config/env.js', () => ({ env: { STAFF_PORTAL_URL: 'https://example.com/wallet-admin/' } }));
vi.mock('../../db/supabase.js', () => ({ adminClient: { from: vi.fn() } }));
vi.mock('../feature-flags.js', () => ({ isFlagEnabled: mocks.isFlagEnabled }));
vi.mock('../../adapters/resend.js', () => ({
    isResendConfigured: mocks.isResendConfigured,
    sendEmail: mocks.sendEmail,
    sendBatch: mocks.sendBatch,
}));

import { notifyAdminAnnouncement, notifyStaffInvitation, staffInvitationReadiness } from '../admin-notifications.js';

describe('staff invitation delivery', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.isFlagEnabled.mockResolvedValue(true);
        mocks.isResendConfigured.mockReturnValue(true);
        mocks.sendEmail.mockResolvedValue({ messageId: 'email-123' });
        mocks.sendBatch.mockResolvedValue([{ messageId: 'invite-123' }]);
    });

    it('blocks account creation preflight when delivery is disabled', async () => {
        mocks.isFlagEnabled.mockResolvedValue(false);
        await expect(staffInvitationReadiness()).resolves.toEqual({ ready: false, reason: 'disabled' });
    });

    it('reports a provider-confirmed invitation with the admin portal link', async () => {
        await expect(notifyStaffInvitation({
            email: 'ada@acoblighting.com',
            fullName: 'Ada Okonkwo',
            roleLabel: 'Operations Manager',
            setupUrl: 'https://example.com/setup-account',
            permissionLabels: ['Monitor vending activity'],
            stationScope: 'All current and future stations',
            idempotencyKey: 'staff-invite-user-1',
        })).resolves.toEqual({ status: 'sent', messageId: 'invite-123', messageIds: ['invite-123'] });

        expect(mocks.sendBatch).toHaveBeenCalledWith([
            expect.objectContaining({ to: 'ada@acoblighting.com', tag: 'staff-invitation', html: expect.stringContaining('https://example.com/setup-account') }),
        ], 'staff-invite-user-1');
    });

    it('never claims delivery after a provider error', async () => {
        mocks.sendBatch.mockRejectedValue(new Error('provider unavailable'));
        await expect(notifyStaffInvitation({
            email: 'ada@acoblighting.com',
            fullName: 'Ada Okonkwo',
            roleLabel: 'Operations Manager',
            setupUrl: 'https://example.com/setup-account',
            permissionLabels: [],
            stationScope: 'TUNGA',
            idempotencyKey: 'staff-invite-user-2',
        })).resolves.toEqual({ status: 'not_sent', reason: 'provider_error' });
    });
});

describe('admin announcement delivery with styles and attachments', () => {
    const pngBase64 = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');
    const pdfBase64 = Buffer.from('%PDF-1.4\n%test', 'utf8').toString('base64');

    beforeEach(() => {
        vi.clearAllMocks();
        mocks.isFlagEnabled.mockResolvedValue(true);
        mocks.isResendConfigured.mockReturnValue(true);
        mocks.sendBatch.mockResolvedValue([{ messageId: 'ann-1' }]);
    });

    it('embeds inline PNG attachment at top with chosen style', async () => {
        await notifyAdminAnnouncement(
            [{ email: 'ada@example.com', name: 'Ada' }],
            {
                title: 'Merry Christmas!',
                body: 'Warm wishes to you.',
                style: 'celebration',
                attachment: { name: 'banner.png', mimeType: 'image/png', base64: pngBase64, placement: 'top' },
            },
            'ann-key-1',
        );

        expect(mocks.sendBatch).toHaveBeenCalledWith([
            expect.objectContaining({
                to: 'ada@example.com',
                html: expect.stringContaining('cid:announcement-attachment'),
                attachments: [
                    expect.objectContaining({
                        filename: 'banner.png',
                        contentType: 'image/png',
                        inlineContentId: 'announcement-attachment',
                    }),
                ],
            }),
        ], 'ann-key-1');
    });

    it('sends PDF attachments as downloadable files without inline CID', async () => {
        await notifyAdminAnnouncement(
            [{ email: 'ada@example.com', name: 'Ada' }],
            {
                title: 'Tariff Notice',
                body: 'See attached PDF.',
                style: 'bulletin',
                attachment: { name: 'notice.pdf', mimeType: 'application/pdf', base64: pdfBase64, placement: 'top' },
            },
            'ann-key-2',
        );

        const [messages] = mocks.sendBatch.mock.calls[0];
        expect(messages[0].html).not.toContain('cid:announcement-attachment');
        expect(messages[0].attachments[0]).not.toHaveProperty('inlineContentId');
        expect(messages[0].attachments[0]).toMatchObject({ filename: 'notice.pdf', contentType: 'application/pdf' });
    });
});
