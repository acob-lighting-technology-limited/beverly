import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    batchSend: vi.fn(),
    emailSend: vi.fn(),
    env: {
        RESEND_API_KEY: 're_test_key_with_enough_length',
        RESEND_FROM: 'Beverly <noreply@acoblighting.com>',
        EMAIL_ASSET_BASE_URL: 'https://beverly.acoblighting.com/',
    },
}));

vi.mock('resend', () => ({
    Resend: vi.fn(() => ({
        batch: { send: mocks.batchSend },
        emails: { send: mocks.emailSend },
    })),
}));

vi.mock('../../config/env.js', () => ({ env: mocks.env }));

import { EmailBatchError, sendBatch, sendEmail, sendQueuedEmail } from '../resend.js';

const message = {
    to: 'customer@example.com',
    subject: 'Beverly update',
    html: '<img src="cid:beverly-lockup" alt="Beverly"><p>News</p>',
    text: 'News',
    tag: 'admin-announcement',
};

describe('Resend delivery adapter', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.env.EMAIL_ASSET_BASE_URL = 'https://beverly.acoblighting.com/';
        mocks.batchSend.mockResolvedValue({ data: { data: [{ id: 'batch-message-1' }] }, error: null });
        mocks.emailSend.mockResolvedValue({ data: { id: 'single-message-1' }, error: null });
    });

    it('uses hosted branding without unsupported batch attachments', async () => {
        await expect(sendBatch([message], 'announcement-request-1')).resolves.toEqual([
            { messageId: 'batch-message-1' },
        ]);

        expect(mocks.batchSend).toHaveBeenCalledWith([
            expect.objectContaining({
                html: '<img src="https://beverly.acoblighting.com/assets/beverly-lockup.png" alt="Beverly"><p>News</p>',
            }),
        ], { idempotencyKey: 'announcement-request-1:0' });
    });

    it('keeps inline branding for single onboarding sends', async () => {
        await expect(sendEmail(message)).resolves.toEqual({ messageId: 'single-message-1' });

        expect(mocks.emailSend).toHaveBeenCalledWith(expect.objectContaining({
            html: message.html,
            attachments: [expect.objectContaining({ inlineContentId: 'beverly-lockup' })],
        }));
    });

    it('routes sends with attachments through emails.send instead of unsupported batch.send', async () => {
        const banner = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
        const withAttachment = [
            {
                ...message,
                to: 'one@example.com',
                attachments: [{
                    filename: 'christmas-banner.png',
                    content: banner,
                    contentType: 'image/png',
                    inlineContentId: 'announcement-attachment',
                }],
            },
            {
                ...message,
                to: 'two@example.com',
                attachments: [{
                    filename: 'christmas-banner.png',
                    content: banner,
                    contentType: 'image/png',
                    inlineContentId: 'announcement-attachment',
                }],
            },
        ];
        mocks.emailSend
            .mockResolvedValueOnce({ data: { id: 'msg-1' }, error: null })
            .mockResolvedValueOnce({ data: { id: 'msg-2' }, error: null });

        await expect(sendBatch(withAttachment, 'announcement-att-1')).resolves.toEqual([
            { messageId: 'msg-1' },
            { messageId: 'msg-2' },
        ]);

        expect(mocks.batchSend).not.toHaveBeenCalled();
        expect(mocks.emailSend).toHaveBeenCalledTimes(2);
        expect(mocks.emailSend).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({
                to: 'one@example.com',
                attachments: [
                    expect.objectContaining({ inlineContentId: 'beverly-lockup' }),
                    expect.objectContaining({ filename: 'christmas-banner.png', inlineContentId: 'announcement-attachment' }),
                ],
            }),
            { idempotencyKey: 'announcement-att-1:0' },
        );
        expect(mocks.emailSend).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({ to: 'two@example.com' }),
            { idempotencyKey: 'announcement-att-1:1' },
        );
    });

    it('reports accepted attachment messages when a later recipient fails', async () => {
        const pdf = Buffer.from('%PDF-1.4');
        const withAttachment = [
            { ...message, to: 'ok@example.com', attachments: [{ filename: 'notice.pdf', content: pdf, contentType: 'application/pdf' }] },
            { ...message, to: 'fail@example.com', attachments: [{ filename: 'notice.pdf', content: pdf, contentType: 'application/pdf' }] },
        ];
        mocks.emailSend
            .mockResolvedValueOnce({ data: { id: 'msg-ok' }, error: null })
            .mockResolvedValueOnce({ data: null, error: { message: 'recipient rejected' } });

        const error = await sendBatch(withAttachment, 'announcement-att-2').catch((caught) => caught);

        expect(error).toBeInstanceOf(EmailBatchError);
        expect(error).toMatchObject({ sentCount: 1, failedCount: 1 });
        expect(error.acceptedMessages).toEqual([{ email: 'ok@example.com', messageId: 'msg-ok' }]);
    });

    it('reports every accepted message before a later chunk fails', async () => {
        mocks.batchSend
            .mockResolvedValueOnce({
                data: { data: Array.from({ length: 100 }, (_, index) => ({ id: `message-${index}` })) },
                error: null,
            })
            .mockResolvedValueOnce({ data: null, error: { message: 'provider unavailable' } });
        const messages = Array.from({ length: 101 }, (_, index) => ({
            ...message,
            to: `customer-${index}@example.com`,
        }));

        const error = await sendBatch(messages, 'announcement-request-2').catch((caught) => caught);

        expect(error).toBeInstanceOf(EmailBatchError);
        expect(error).toMatchObject({ sentCount: 100, failedCount: 1 });
        expect(error.acceptedMessages).toHaveLength(100);
        expect(error.acceptedMessages[0]).toEqual({ email: 'customer-0@example.com', messageId: 'message-0' });
    });

    it('fails before sending when hosted branding is unavailable', async () => {
        mocks.env.EMAIL_ASSET_BASE_URL = '';

        await expect(sendBatch([message], 'announcement-request-3')).rejects.toThrow('EMAIL_ASSET_BASE_URL');
        expect(mocks.batchSend).not.toHaveBeenCalled();
    });
});

describe('queued send outcomes', () => {
    beforeEach(() => vi.clearAllMocks());

    it.each([
        ['rate_limit_exceeded', 429, 'halt'],
        ['daily_quota_exceeded', 429, 'halt'],
        ['validation_error', 403, 'halt'],
        ['validation_error', 422, 'rejected'],
        ['invalid_idempotent_request', 409, 'conflict'],
        ['concurrent_idempotent_requests', 409, 'unknown'],
        ['application_error', null, 'unknown'],
    ])('reads %s (%s) as %s', async (name, statusCode, kind) => {
        vi.useFakeTimers();
        mocks.emailSend.mockResolvedValue({ data: null, error: { name, statusCode, message: name } });
        const outcome = sendQueuedEmail(message, 'key-1');
        await vi.runAllTimersAsync();
        await expect(outcome).resolves.toMatchObject({ kind });
        vi.useRealTimers();
    });

    it('sends with the key it was given and keeps a thrown request unknown', async () => {
        mocks.emailSend.mockResolvedValueOnce({ data: { id: 'queued-1' }, error: null }).mockRejectedValueOnce(new Error('socket hang up'));
        await expect(sendQueuedEmail(message, 'key-2')).resolves.toEqual({ kind: 'sent', messageId: 'queued-1' });
        expect(mocks.emailSend).toHaveBeenCalledWith(expect.objectContaining({ to: message.to }), { idempotencyKey: 'key-2' });
        await expect(sendQueuedEmail(message, 'key-3')).resolves.toEqual({ kind: 'unknown', message: 'socket hang up' });
    });
});
