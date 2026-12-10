/**
 * Resend email adapter.
 * sendEmail() for single sends, sendBatch() for fan-out (announcements), chunked at 100/call
 * per Resend's batch API limit.
 */
import { Resend } from 'resend';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '../config/env.js';
import { isChristmasPeriod } from '@beverly/tokens/season-window';

let client: Resend | null = null;
let brandLogo: { file: string; content: Buffer } | null = null;
const here = path.dirname(fileURLToPath(import.meta.url));
const asset = (file: string) => path.resolve(here, '..', 'emails', 'assets', file);

function getClient(): Resend {
    if (!env.RESEND_API_KEY) {
        throw new Error('RESEND_API_KEY not configured');
    }
    if (!client) client = new Resend(env.RESEND_API_KEY);
    return client;
}

export interface SendEmailOpts {
    to: string;
    subject: string;
    html: string;
    text?: string;
    tag?: string;
    replyTo?: string;
    attachments?: Array<{ filename: string; content: Buffer; contentType: string }>;
}

function inlineBrandAttachments(html: string) {
    if (!html.includes('cid:beverly-logo')) return undefined;
    const christmas = isChristmasPeriod(new Date(), process.env.SEASONAL_THEME);
    const file = christmas ? 'beverly-logo-christmas.png' : 'beverly-logo.png';
    if (brandLogo?.file !== file) brandLogo = { file, content: fs.readFileSync(asset(file)) };
    return [{
        filename: 'beverly-logo.png',
        content: brandLogo.content,
        contentType: 'image/png',
        inlineContentId: 'beverly-logo',
    }];
}

export function batchCompatibleHtml(html: string): string {
    if (!html.includes('cid:beverly-logo')) return html;
    const assetBaseUrl = env.EMAIL_ASSET_BASE_URL?.trim().replace(/\/+$/, '');
    if (!assetBaseUrl) {
        throw new Error('EMAIL_ASSET_BASE_URL not configured for batch email branding');
    }
    return html.replaceAll('cid:beverly-logo', `${assetBaseUrl}/assets/beverly-logo.png`);
}

export interface EmailResult {
    messageId: string;
}

export class EmailBatchError extends Error {
    constructor(
        message: string,
        public readonly sentCount: number,
        public readonly failedCount: number,
        public readonly acceptedMessages: Array<{ email: string; messageId: string }> = [],
    ) {
        super(message);
        this.name = 'EmailBatchError';
    }
}

export function isResendConfigured(): boolean {
    return Boolean(env.RESEND_API_KEY?.trim() && env.RESEND_FROM?.trim());
}

function sanitizeTag(tag: string): string {
    return tag.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 50);
}

export async function sendEmail(opts: SendEmailOpts): Promise<EmailResult> {
    const c = getClient();
    const { data, error } = await c.emails.send({
        from: env.RESEND_FROM,
        to: opts.to,
        subject: opts.subject,
        html: opts.html,
        text: opts.text,
        replyTo: opts.replyTo,
        attachments: [...(inlineBrandAttachments(opts.html) ?? []), ...(opts.attachments ?? [])],
        tags: opts.tag ? [{ name: 'category', value: sanitizeTag(opts.tag) }] : undefined,
    });
    if (error) throw new Error(error.message);
    return { messageId: data?.id ?? '' };
}

export async function sendBatch(messages: SendEmailOpts[], idempotencyKey?: string): Promise<EmailResult[]> {
    if (!messages.length) return [];
    const c = getClient();
    const results: EmailResult[] = [];
    const chunkSize = messages.some((message) => message.attachments?.length) ? 5 : 100;
    for (let i = 0; i < messages.length; i += chunkSize) {
        const chunk = messages.slice(i, i + chunkSize);
        const { data, error } = await c.batch.send(chunk.map((m) => ({
            from: env.RESEND_FROM,
            to: m.to,
            subject: m.subject,
            html: batchCompatibleHtml(m.html),
            text: m.text,
            replyTo: m.replyTo,
            attachments: m.attachments,
            tags: m.tag ? [{ name: 'category', value: sanitizeTag(m.tag) }] : undefined,
        })), idempotencyKey ? { idempotencyKey: `${idempotencyKey}:${i / chunkSize}` } : undefined);
        if (error) {
            throw new EmailBatchError(
                error.message,
                results.length,
                messages.length - results.length,
                results.map((result, index) => ({ email: messages[index].to, messageId: result.messageId })),
            );
        }
        const sentRows = (data as any)?.data;
        results.push(...(Array.isArray(sentRows)
            ? sentRows.map((d: any) => ({ messageId: d.id ?? '' }))
            : chunk.map(() => ({ messageId: '' }))));
    }
    return results;
}
