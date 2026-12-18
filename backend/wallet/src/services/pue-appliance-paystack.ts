import { adminClient } from '../db/supabase.js';
import { env } from '../config/env.js';
import { createAssistedPaystackCharge, initializeTransaction, verifiedPrincipalAmount, verifyTransaction, type AssistedPaystackChannel, type VerifyResult } from '../adapters/paystack.js';
import { logAction } from './audit.js';
import { mapDbError, PueApplianceError } from './pue-appliances.js';

export const PUE_APPLIANCE_REFERENCE_PREFIX = 'pue-appliance-';
/**
 * Paystack requires an email address. With none on record, the customer's phone number stands in, on a
 * Beverly-owned subdomain so no third party can receive the receipt.
 */
export function paystackEmail(emails: (string | null | undefined)[], phones: (string | null | undefined)[]) {
    const email = emails.find(Boolean);
    if (email) return email;
    const digits = phones.map((phone) => (phone ?? '').replace(/\D/g, '')).find((value) => value.length >= 8 && value.length <= 15);
    return digits ? `${digits}@phone.beverly.acoblighting.com` : env.PUE_PAYSTACK_FALLBACK_EMAIL;
}

type ApplyResult = { status: 'ignored' | 'fulfilled' | 'already_fulfilled' | 'blocked' | 'failed'; reason?: string };

const referenceFor = (saleId: string, attempt: number) => `${PUE_APPLIANCE_REFERENCE_PREFIX}${saleId.replace(/-/g, '')}-${attempt}`;

export async function startAppliancePaystack(saleId: string, instalmentIds: string[], actorId: string | null, customerId?: string, channel?: AssistedPaystackChannel, enteredEmail?: string) {
    if (!env.PAYSTACK_PAYMENTS_ENABLED || !env.PAYSTACK_SECRET_KEY) throw new PueApplianceError('online_payments_disabled', 'Online payments are not enabled for this deployment.', 503);
    const query = adminClient.from('pue_appliance_sales').select('id,status,meter_id,sale_type,term_months,total_minor,contact_email,contact_phone,customers(email,phone),pue_appliance_payments(amount_minor)').eq('id', saleId);
    if (customerId) query.eq('customer_id', customerId);
    const { data: sale, error } = await query.maybeSingle();
    if (error) throw mapDbError(error); if (!sale) throw new PueApplianceError('sale_not_found', 'That sale does not exist.', 404);
    if (sale.status !== 'active') throw new PueApplianceError('sale_not_active', 'That sale is not active.', 409);
    if (customerId) {
        if (!sale.meter_id) throw new PueApplianceError('sale_not_found', 'No active appliance plan is linked to your meter.', 404);
        const { data: link, error: linkError } = await adminClient.from('customer_meters').select('meter_id')
            .eq('customer_id', customerId).eq('meter_id', sale.meter_id).eq('status', 'approved').maybeSingle();
        if (linkError) throw mapDbError(linkError);
        if (!link) throw new PueApplianceError('sale_not_found', 'No active appliance plan is linked to your meter.', 404);
    }
    const full = sale.sale_type === 'full';
    if (!full && sale.term_months === null) {
        throw new PueApplianceError('unscheduled_payment_plan', 'This sale needs an agreed repayment schedule before checkout.', 409);
    }
    if ((full && instalmentIds.length) || (!full && !instalmentIds.length)) {
        throw new PueApplianceError('invalid_payment_selection', full ? 'Select the full balance.' : 'Choose unpaid months from this payment plan.', 409);
    }
    let amountMinor: number;
    if (full) {
        amountMinor = Number(sale.total_minor) - (sale.pue_appliance_payments ?? []).reduce((sum, row) => sum + Number(row.amount_minor), 0);
    } else {
        const { data: rows, error: rowError } = await adminClient.from('pue_appliance_instalments').select('id,amount_minor,paid_minor,status').eq('sale_id', saleId).in('id', instalmentIds);
        if (rowError) throw mapDbError(rowError);
        if (!rows || rows.length !== instalmentIds.length || rows.some((row) => row.status !== 'scheduled')) throw new PueApplianceError('invalid_instalments', 'Choose unpaid months from this payment plan.', 409);
        amountMinor = rows.reduce((sum, row) => sum + Number(row.amount_minor) - Number(row.paid_minor), 0);
    }
    if (amountMinor <= 0) throw new PueApplianceError('balance_changed', 'This sale has no outstanding balance.', 409);
    const { data: attempts, error: attemptsError } = await adminClient.from('pue_appliance_paystack_attempts').select('reference,status,authorization_url,instalment_ids').eq('sale_id', saleId).order('created_at', { ascending: false });
    if (attemptsError) throw mapDbError(attemptsError);
    const same = !channel && (attempts ?? []).find((attempt) => attempt.status === 'initialized' && attempt.authorization_url && JSON.stringify([...attempt.instalment_ids].sort()) === JSON.stringify([...instalmentIds].sort()));
    if (same) return { reference: same.reference, authorizationUrl: same.authorization_url, amountMinor, reused: true };
    if (attempts?.some((attempt) => attempt.status === 'initialized' || attempt.status === 'needs_review')) {
        throw new PueApplianceError('checkout_pending', 'Use Check payment to resume your previous checkout or find its support reference.', 409);
    }
    const customer = sale.customers as unknown as { email?: string | null; phone?: string | null } | null;
    // An address typed at the desk is kept on the sale. The customer's sign-in email is never changed here.
    if (enteredEmail && !customer?.email && enteredEmail !== sale.contact_email) {
        const { error: contactError } = await adminClient.from('pue_appliance_sales').update({ contact_email: enteredEmail }).eq('id', saleId);
        if (contactError) throw mapDbError(contactError);
    }
    const email = paystackEmail([customer?.email, enteredEmail, sale.contact_email], [customer?.phone, sale.contact_phone]);
    if (!email) throw new PueApplianceError('customer_email_needed', 'Add an email or phone number for this customer before using Paystack.', 422);
    const reference = referenceFor(saleId, (attempts?.length ?? 0) + 1);
    const { error: insertError } = await adminClient.from('pue_appliance_paystack_attempts').insert({ reference, sale_id: saleId, instalment_ids: instalmentIds, amount_minor: amountMinor, created_by: actorId });
    if (insertError) throw mapDbError(insertError);
    try {
        const metadata = { purpose: full ? 'pue_appliance_full' : 'pue_appliance_instalment', saleId, instalmentIds };
        if (channel) {
            const instructions = await createAssistedPaystackCharge({ email, amountMinor, reference, metadata }, channel);
            const { error: saveError } = await adminClient.from('pue_appliance_paystack_attempts')
                .update({ assisted_instructions: { ...instructions, channel } }).eq('reference', reference);
            if (saveError) throw saveError;
            return { reference, authorizationUrl: null, amountMinor, reused: false, instructions };
        }
        const callback = new URL(customerId ? 'appliance-payments' : 'appliance-repayments', (customerId ? env.CUSTOMER_APP_URL : env.PUE_PORTAL_URL).replace(/\/+$/, '') + '/');
        callback.searchParams.set('sale', saleId);
        const init = await initializeTransaction({ email, amountMinor, reference, callbackUrl: callback.toString(), metadata });
        const { error: saveError } = await adminClient.from('pue_appliance_paystack_attempts').update({ authorization_url: init.authorization_url }).eq('reference', reference);
        if (saveError) throw saveError;
        return { reference, authorizationUrl: init.authorization_url, amountMinor, reused: false };
    } catch {
        await adminClient.from('pue_appliance_paystack_attempts')
            .update({ status: 'needs_review', review_reason: 'initialization_unconfirmed' })
            .eq('reference', reference).eq('status', 'initialized');
        throw new PueApplianceError('paystack_unavailable', `Paystack checkout could not be confirmed. Use Check payment or give support reference ${reference}.`, 503);
    }
}

export async function applyVerifiedAppliancePaystack(reference: string, verified: VerifyResult): Promise<ApplyResult> {
    const { data: attempt, error } = await adminClient.from('pue_appliance_paystack_attempts').select('*').eq('reference', reference).maybeSingle();
    if (error) throw error; if (!attempt) return { status: 'ignored', reason: 'no_pue_appliance_attempt' };
    if (attempt.status === 'succeeded') return { status: 'already_fulfilled' };
    if (verified.reference !== reference) return { status: 'blocked', reason: 'reference_mismatch' };
    if (verified.status !== 'success') {
        const terminal = verified.status === 'failed' || verified.status === 'abandoned';
        const canClose = attempt.status === 'initialized' || attempt.review_reason === 'initialization_unconfirmed';
        if (terminal && canClose) {
            const { error: closeError } = await adminClient.from('pue_appliance_paystack_attempts')
                .update({ status: 'failed', review_reason: `verify_status=${verified.status}` }).eq('reference', reference)
                .or('status.eq.initialized,and(status.eq.needs_review,review_reason.eq.initialization_unconfirmed)');
            if (closeError) throw closeError;
        }
        return { status: terminal && canClose ? 'failed' : attempt.status === 'needs_review' ? 'blocked' : 'ignored', reason: `verify_status=${verified.status}` };
    }
    const principal = verifiedPrincipalAmount(verified);
    if (principal !== Number(attempt.amount_minor) || !Number.isSafeInteger(verified.amount)
        || verified.amount < principal || verified.currency !== 'NGN') {
        const { error: reviewError } = await adminClient.from('pue_appliance_paystack_attempts')
            .update({ status: 'needs_review', review_reason: 'amount_or_currency_mismatch' })
            .eq('reference', reference).neq('status', 'succeeded');
        if (reviewError) throw reviewError;
        return { status: 'blocked', reason: 'amount_or_currency_mismatch' };
    }
    const { error: rpcError } = !attempt.instalment_ids.length
        ? await adminClient.rpc('pue_record_appliance_balance', { p_sale_id: attempt.sale_id, p_amount_minor: principal, p_method: 'paystack', p_reference: reference, p_receipt_path: null, p_note: 'Paystack online payment', p_key: `paystack:${reference}`, p_actor: null })
        : await adminClient.rpc('pue_record_scheduled_appliance_payment', { p_sale_id: attempt.sale_id, p_instalment_ids: attempt.instalment_ids, p_method: 'paystack', p_reference: reference, p_receipt_path: null, p_note: 'Paystack online payment', p_key: `paystack:${reference}`, p_actor: null });
    if (rpcError) {
        if (rpcError.code !== 'P0002') throw rpcError;
        const { error: reviewError } = await adminClient.from('pue_appliance_paystack_attempts')
            .update({ status: 'needs_review', review_reason: String(rpcError.message) })
            .eq('reference', reference).neq('status', 'succeeded');
        if (reviewError) throw reviewError;
        return { status: 'blocked', reason: 'repayment_requires_review' };
    }
    const { error: settleError } = await adminClient.from('pue_appliance_paystack_attempts')
        .update({ status: 'succeeded', review_reason: null }).eq('reference', reference);
    if (settleError) throw settleError;
    await logAction({ actorUserId: 'system', actorType: 'system', action: 'pue.appliance_paystack.paid', targetType: 'pue_appliance_sale', targetId: attempt.sale_id, metadata: { reference, amountMinor: principal } }).catch(() => undefined);
    return { status: 'fulfilled' };
}

export async function verifyAppliancePaystack(saleId: string, staff = false, reference?: string) {
    const { data, error } = await adminClient.from('pue_appliance_paystack_attempts')
        .select('reference,status,authorization_url,instalment_ids,assisted_instructions,amount_minor').eq('sale_id', saleId)
        .in('status', ['initialized', 'needs_review']).order('created_at', { ascending: false });
    if (error) throw mapDbError(error);
    const results = [];
    for (const row of data ?? []) {
        if (reference && row.reference !== reference) continue;
        const context = { reference: row.reference, instalmentIds: row.instalment_ids as string[] };
        if (row.status === 'needs_review' && !staff) {
            results.push({ ...context, status: 'blocked', reason: 'repayment_requires_review' });
            continue;
        }
        try {
            const outcome = await applyVerifiedAppliancePaystack(row.reference, await verifyTransaction(row.reference));
            results.push({ ...context, ...outcome, authorizationUrl: outcome.status === 'ignored' ? row.authorization_url : null,
                ...(staff && outcome.status === 'ignored' && row.assisted_instructions ? { instructions: row.assisted_instructions, amountMinor: row.amount_minor } : {}) });
        } catch {
            results.push({ ...context, status: row.status === 'needs_review' ? 'blocked' : 'ignored', reason: 'paystack_unreachable', authorizationUrl: row.authorization_url,
                ...(staff && row.assisted_instructions ? { instructions: row.assisted_instructions, amountMinor: row.amount_minor } : {}) });
        }
    }
    return { results };
}
