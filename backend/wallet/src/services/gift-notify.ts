/**
 * Gift notices (SMS and email). Gift notices are transactional account events, so they do not follow the
 * promotions opt-out; they are controlled only by the campaign's notify mode and the existing
 * `notifications.sms` / `notifications.email` feature flags (the same switches every other notice uses).
 *
 * - A notice is queued only AFTER the OEM confirms delivery, so no customer is told about a gift that did not land.
 * - At most once per channel per meter: the status flips to `sent` before the provider call, and a failure is
 *   recorded as `failed`, never silently retried into a duplicate.
 * - Language: only English text exists. Yoruba, Hausa and Igbo have no reviewed translation, so every notice is
 *   sent in English. The saved locale is kept on the recipient so reviewed translations can be added in TRANSLATIONS
 *   without touching anything else.
 */
import { adminClient } from '../db/supabase.js';
import { sendSms } from '../adapters/twilio.js';
import { sendEmail } from '../adapters/resend.js';
import { genericEmail } from '../emails/templates.js';
import { env } from '../config/env.js';
import { isFlagEnabled } from './feature-flags.js';
import { assertSmsCountryAllowed, SmsGuardrailError } from './sms-guardrails.js';
import { giftEvent } from './gift-campaigns.js';

export type GiftLocale = 'en' | 'yo' | 'ha' | 'ig';

/** Reviewed translations only. Leave empty until a native speaker has approved the wording. */
export const TRANSLATIONS: Partial<Record<Exclude<GiftLocale, 'en'>, string>> = {};

export const DEFAULT_GIFT_TEMPLATE = 'Hi {name}, Beverly has gifted {kwh} kWh to meter {meter} for {occasion}. Thank you for being with us.';

export interface GiftMessageVars { name: string | null; kwh: number; meter: string; occasion: string }

const firstName = (full: string | null) => (full ?? '').trim().split(/\s+/)[0] || 'there';
const kwhLabel = (kwh: number) => Number(kwh.toFixed(2)).toString();

export function renderGiftMessage(template: string | null | undefined, vars: GiftMessageVars, locale: GiftLocale = 'en'): string {
    const base = (locale !== 'en' && TRANSLATIONS[locale as Exclude<GiftLocale, 'en'>]) || (template?.trim() || DEFAULT_GIFT_TEMPLATE);
    const values: Record<string, string> = {
        name: firstName(vars.name), kwh: kwhLabel(vars.kwh), meter: vars.meter, occasion: vars.occasion,
    };
    return base.replace(/\{(\w+)\}/g, (_m, key: string) => values[key] ?? '').replace(/\s{2,}/g, ' ').trim();
}

export const SMS_MAX_CHARS = 320;
const smsBody = (text: string) => `Beverly: ${text}`.slice(0, SMS_MAX_CHARS);

async function loadForNotice(recipientId: string) {
    const { data } = await adminClient.from('gift_campaign_recipients')
        .select('id, campaign_id, meter_id, customer_name, status, units_kwh, locale, notify_phone, notify_email, sms_status, email_status')
        .eq('id', recipientId).maybeSingle();
    return data as any;
}

/** Called once a delivery is confirmed: mark the channels the campaign asked for as queued. */
export async function queueGiftNotices(campaign: any, recipientId: string): Promise<void> {
    const r = await loadForNotice(recipientId);
    if (!r || r.status !== 'delivered') return;
    const wantsSms = ['sms', 'sms_email'].includes(campaign.notify_mode);
    const wantsEmail = ['email', 'sms_email'].includes(campaign.notify_mode);
    if (wantsSms && r.notify_phone && r.sms_status === 'not_sent') {
        await adminClient.from('gift_campaign_recipients').update({ sms_status: 'queued' }).eq('id', recipientId).eq('sms_status', 'not_sent');
        await giftEvent(campaign.id, 'sms_queued', null, {}, recipientId);
    }
    if (wantsEmail && r.notify_email && r.email_status === 'not_sent') {
        await adminClient.from('gift_campaign_recipients').update({ email_status: 'queued' }).eq('id', recipientId).eq('email_status', 'not_sent');
        await giftEvent(campaign.id, 'email_queued', null, {}, recipientId);
    }
}

async function flagOn(key: string): Promise<boolean> {
    try { return await isFlagEnabled(key); } catch { return false; }
}

/** Claim a channel (queued -> sent) before sending so a crash can never cause a second message. */
async function claimChannel(recipientId: string, column: 'sms_status' | 'email_status'): Promise<boolean> {
    const { data } = await adminClient.from('gift_campaign_recipients').update({ [column]: 'sent' }).eq('id', recipientId).eq(column, 'queued').select('id');
    return Boolean(data?.length);
}

export async function deliverQueuedGiftNotices(limit = 50): Promise<{ sms: number; email: number }> {
    const sent = { sms: 0, email: 0 };
    const { data } = await adminClient.from('gift_campaign_recipients')
        .select('id, campaign_id, meter_id, customer_name, units_kwh, locale, notify_phone, notify_email, sms_status, email_status')
        .eq('status', 'delivered').or('sms_status.eq.queued,email_status.eq.queued').limit(limit);
    const rows = (data ?? []) as any[];
    if (rows.length === 0) return sent;

    const campaigns = new Map<string, any>();
    const [smsOn, emailOn] = await Promise.all([flagOn('notifications.sms'), flagOn('notifications.email')]);

    for (const r of rows) {
        if (!campaigns.has(r.campaign_id)) {
            const { data: c } = await adminClient.from('gift_campaigns').select('id, occasion, message_template, kwh_per_meter').eq('id', r.campaign_id).maybeSingle();
            campaigns.set(r.campaign_id, c);
        }
        const campaign = campaigns.get(r.campaign_id);
        if (!campaign) continue;
        const text = renderGiftMessage(campaign.message_template, {
            name: r.customer_name, kwh: Number(r.units_kwh ?? campaign.kwh_per_meter), meter: r.meter_id, occasion: campaign.occasion,
        }, r.locale);

        if (r.sms_status === 'queued') {
            if (!smsOn) {
                await adminClient.from('gift_campaign_recipients').update({ sms_status: 'channel_disabled' }).eq('id', r.id).eq('sms_status', 'queued');
                await giftEvent(r.campaign_id, 'sms_failed', null, { reason: 'channel_disabled' }, r.id);
            } else if (await claimChannel(r.id, 'sms_status')) {
                try {
                    const guard = await assertSmsCountryAllowed({ kind: 'notification', phone: r.notify_phone, actorType: 'system', metadata: { campaign: r.campaign_id } });
                    const msg = await sendSms({ to: guard.phone, body: smsBody(text), from: env.TWILIO_FROM_NUMBER, idempotencyKey: `gift-sms:${r.id}` });
                    await giftEvent(r.campaign_id, 'sms_sent', null, { sid: msg.sid, status: msg.status }, r.id);
                    sent.sms += 1;
                } catch (error) {
                    await adminClient.from('gift_campaign_recipients').update({ sms_status: 'failed' }).eq('id', r.id);
                    await giftEvent(r.campaign_id, 'sms_failed', null, { reason: error instanceof SmsGuardrailError ? error.code : 'send_error', message: (error instanceof Error ? error.message : '').slice(0, 200) }, r.id);
                }
            }
        }

        if (r.email_status === 'queued') {
            if (!emailOn) {
                await adminClient.from('gift_campaign_recipients').update({ email_status: 'channel_disabled' }).eq('id', r.id).eq('email_status', 'queued');
                await giftEvent(r.campaign_id, 'email_failed', null, { reason: 'channel_disabled' }, r.id);
            } else if (await claimChannel(r.id, 'email_status')) {
                try {
                    const content = genericEmail({ fullName: r.customer_name ?? 'there', title: `A ${campaign.occasion} gift from Beverly`, body: text });
                    await sendEmail({ to: r.notify_email, subject: content.subject, html: content.html, text: content.text, tag: 'gift_campaign' });
                    await giftEvent(r.campaign_id, 'email_sent', null, {}, r.id);
                    sent.email += 1;
                } catch (error) {
                    await adminClient.from('gift_campaign_recipients').update({ email_status: 'failed' }).eq('id', r.id);
                    await giftEvent(r.campaign_id, 'email_failed', null, { reason: 'send_error', message: (error instanceof Error ? error.message : '').slice(0, 200) }, r.id);
                }
            }
        }
    }
    return sent;
}
