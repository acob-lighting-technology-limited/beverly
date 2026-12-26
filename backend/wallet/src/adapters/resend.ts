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
const brandAssets = new Map<string, Buffer>();
const here = path.dirname(fileURLToPath(import.meta.url));
const asset = (file: string) => path.resolve(here, '..', 'emails', 'assets', file);

function readBrandAsset(file: string): Buffer {
    const existing = brandAssets.get(file);
    if (existing) return existing;
    const loaded = fs.readFileSync(asset(file));
    brandAssets.set(file, loaded);
    return loaded;
}

function getClient(): Resend {
    if (!env.RESEND_API_KEY) {
        throw new Error('RESEND_API_KEY not configured');
    }
    if (!client) client = new Resend(env.RESEND_API_KEY);
    return client;
}

export interface EmailAttachment {
    filename: string;
    content: Buffer;
    contentType: string;
    inlineContentId?: string;
}

export interface SendEmailOpts {
    to: string;
    subject: string;
    html: string;
    text?: string;
    tag?: string;
    replyTo?: string;
    attachments?: EmailAttachment[];
}

function inlineBrandAttachments(html: string): EmailAttachment[] | undefined {
    const items: EmailAttachment[] = [];
    if (html.includes('cid:beverly-lockup')) {
        items.push({
            filename: 'beverly-lockup.png',
            content: readBrandAsset('beverly-lockup.png'),
            contentType: 'image/png',
            inlineContentId: 'beverly-lockup',
        });
    }
    if (html.includes('cid:beverly-logo')) {
        const christmas = isChristmasPeriod(new Date(), process.env.SEASONAL_THEME);
        const file = christmas ? 'beverly-logo-christmas.png' : 'beverly-logo.png';
        items.push({
            filename: 'beverly-logo.png',
            content: readBrandAsset(file),
            contentType: 'image/png',
            inlineContentId: 'beverly-logo',
        });
    }
    return items.length ? items : undefined;
}

export function batchCompatibleHtml(html: string): string {
    const hasLockup = html.includes('cid:beverly-lockup');
    const hasLogo = html.includes('cid:beverly-logo');
    if (!hasLockup && !hasLogo) return html;
    const assetBaseUrl = env.EMAIL_ASSET_BASE_URL?.trim().replace(/\/+$/, '');
    if (!assetBaseUrl) {
        throw new Error('EMAIL_ASSET_BASE_URL not configured for batch email branding');
    }
    let out = html;
    if (hasLockup) out = out.replaceAll('cid:beverly-lockup', `${assetBaseUrl}/assets/beverly-lockup.png`);
    if (hasLogo) out = out.replaceAll('cid:beverly-logo', `${assetBaseUrl}/assets/beverly-logo.png`);
    return out;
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

function isRateLimitError(error: { name?: string; message?: string } | null | undefined): boolean {
    if (!error) return false;
    return error.name === 'rate_limit_exceeded' || /rate.?limit|too many requests|429/i.test(error.message ?? '');
}

function singlePayload(m: SendEmailOpts) {
    const brandAttachments = inlineBrandAttachments(m.html) ?? [];
    const combinedAttachments = [...brandAttachments, ...(m.attachments ?? [])];
    return {
        from: env.RESEND_FROM,
        to: m.to,
        subject: m.subject,
        html: m.html,
        text: m.text,
        replyTo: m.replyTo,
        attachments: combinedAttachments.length ? combinedAttachments : undefined,
        tags: m.tag ? [{ name: 'category', value: sanitizeTag(m.tag) }] : undefined,
    };
}

async function sendSingleWithRetry(
    c: Resend,
    m: SendEmailOpts,
    idempotencyKey?: string,
): Promise<EmailResult> {
    const payload = singlePayload(m);
    const options = idempotencyKey ? { idempotencyKey } : undefined;
    const delays = [600, 1200];
    for (let attempt = 0; ; attempt++) {
        const { data, error } = await c.emails.send(payload, options);
        if (!error) return { messageId: data?.id ?? '' };
        if (attempt < delays.length && isRateLimitError(error)) {
            await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
            continue;
        }
        throw new Error(error.message);
    }
}

export type QueuedSendOutcome =
    | { kind: 'sent'; messageId: string }
    /** Nothing was accepted and no other message would be either (quota, rate limit, configuration). */
    | { kind: 'halt'; message: string }
    /** This message is invalid and was not sent. */
    | { kind: 'rejected'; message: string }
    /** The key was already used with different content, so an earlier attempt may have been sent. */
    | { kind: 'conflict'; message: string }
    /** Unknown whether it was accepted. Safe to repeat only with the same idempotency key. */
    | { kind: 'unknown'; message: string };

const HALT_ERRORS = /rate_limit|quota|api_key|from_address|invalid_access|security_error/;
const REJECTED_ERRORS = /validation_error|invalid_parameter|missing_required_field|invalid_attachment/;

/** One queued send, reporting what is known about the outcome instead of throwing. */
export async function sendQueuedEmail(m: SendEmailOpts, idempotencyKey: string): Promise<QueuedSendOutcome> {
    const c = getClient();
    const payload = singlePayload(m);
    const delays = [600, 1200];
    for (let attempt = 0; ; attempt++) {
        let error: { name?: string; message?: string; statusCode?: number | null };
        try {
            const response = await c.emails.send(payload, { idempotencyKey });
            if (!response.error) return { kind: 'sent', messageId: response.data?.id ?? '' };
            error = response.error;
        } catch (thrown: any) {
            return { kind: 'unknown', message: thrown?.message ?? 'Email request failed' };
        }
        if (attempt < delays.length && isRateLimitError(error)) {
            await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
            continue;
        }
        const name = error.name ?? '';
        const message = error.message ?? 'Email delivery failed';
        if (isRateLimitError(error) || HALT_ERRORS.test(name) || error.statusCode === 401 || error.statusCode === 403) return { kind: 'halt', message };
        if (name === 'invalid_idempotent_request') return { kind: 'conflict', message };
        if (REJECTED_ERRORS.test(name)) return { kind: 'rejected', message };
        return { kind: 'unknown', message };
    }
}

export async function sendBatch(messages: SendEmailOpts[], idempotencyKey?: string): Promise<EmailResult[]> {
    if (!messages.length) return [];
    const c = getClient();
    const results: EmailResult[] = [];

    // Resend's /emails/batch endpoint does not support attachments (silently drops them).
    // Route any send containing attachments through /emails one-by-one with per-recipient
    // idempotency keys and partial-failure reporting.
    if (messages.some((message) => message.attachments?.length)) {
        for (let i = 0; i < messages.length; i++) {
            try {
                const result = await sendSingleWithRetry(
                    c,
                    messages[i],
                    idempotencyKey ? `${idempotencyKey}:${i}` : undefined,
                );
                results.push(result);
            } catch (err: any) {
                throw new EmailBatchError(
                    err?.message ?? 'Email delivery failed',
                    results.length,
                    messages.length - results.length,
                    results.map((result, index) => ({ email: messages[index].to, messageId: result.messageId })),
                );
            }
        }
        return results;
    }

    const chunkSize = 100;
    for (let i = 0; i < messages.length; i += chunkSize) {
        const chunk = messages.slice(i, i + chunkSize);
        const { data, error } = await c.batch.send(chunk.map((m) => ({
            from: env.RESEND_FROM,
            to: m.to,
            subject: m.subject,
            html: batchCompatibleHtml(m.html),
            text: m.text,
            replyTo: m.replyTo,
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
