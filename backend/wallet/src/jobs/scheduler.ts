/**
 * Background job scheduler — Phase 6
 *
 * Executes durable worker job handlers.
 *
 * Schedule (from master design §18):
 *   Hold expiry sweeper      every 5 min
 *   Payment status sweeper   every 5 min
 *   Stuck purchase scan      every 10 min
 *   Fraud baseline recompute 05:00 daily
 *   Daily reconciliation     02:00 daily
 *   Settlement batch         03:00 daily
 *   Refund expiry            hourly
 */
import { adminClient } from '../db/supabase.js';
import { refreshCustomerBaseline } from '../services/fraud-engine.js';
import { reconcileRemoteSendOrders } from '../services/vending.js';
import { verifyTransaction } from '../adapters/paystack.js';
import {
    PAYMENT_AUTORETRY_REVIEW_REASONS,
    PAYMENT_RECONCILABLE_STATUSES,
    PAYMENT_STATUS,
} from '../services/payment-status.js';
import { fulfillSuccessfulPaystackTransaction, markUnsuccessfulPaystackTransaction } from '../services/payment-transactions.js';
import { processApplianceOverdues } from '../services/pue-appliance-overdue.js';

export async function sweepApprovedFundingCredits(): Promise<{
    checked: number;
    repaired: number;
    missingLedger: number;
    staleWallet: number;
    blockedInactive: number;
    duplicateCredits: number;
    gatewayMissing: number;
}> {
    const { data, error } = await adminClient.rpc('fn_reconcile_approved_funding_credits', {
        p_limit: 250,
    });
    if (error) throw new Error(error.message);
    const result = data as {
        checked: number;
        repaired: number;
        missingLedger: number;
        staleWallet: number;
        blockedInactive: number;
        duplicateCredits: number;
        gatewayMissing: number;
    };
    console.info(`[JOB:funding-credits] checked=${result.checked} repaired=${result.repaired} blocked=${result.blockedInactive} stale=${result.staleWallet} duplicate=${result.duplicateCredits} gatewayMissing=${result.gatewayMissing}`);
    return result;
}

// ── Hold expiry sweeper ────────────────────────────────────────────────────────
export async function sweepExpiredHolds(): Promise<void> {
    await reconcileGeneratedHoldOrders();
    await flagCapturedOrdersWithoutTokens();
    // Holds older than 30 min with no capture → release
    const cutoff = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    const { data: stale, error: staleError } = await adminClient
        .from('wallet_holds')
        .select('id, wallet_id, amount_minor')
        .eq('status', 'active')
        .lt('created_at', cutoff);
    if (staleError) throw staleError;

    if (!stale?.length) return;
    const holdIds = (stale as any[]).map((hold) => hold.id);
    const { data: protectedOrders, error: protectedError } = await adminClient
        .from('purchase_orders')
        .select('hold_id')
        .in('hold_id', holdIds)
        .in('status', ['dispatching', 'delivery_pending_review', 'hold_active']);
    if (protectedError) throw protectedError;
    // A token may exist upstream before its local order update succeeds.
    const protectedHoldIds = new Set((protectedOrders ?? []).map((row: any) => row.hold_id));

    // Never release holds attached to active, dispatched, or ambiguous OEM commands
    const { data: protectedCommands, error: oemCmdError } = await adminClient
        .from('oem_commands')
        .select('canonical_request')
        .in('canonical_request->>holdId', holdIds)
        .in('status', ['leased', 'submitted', 'unknown', 'manual_review']);
    if (oemCmdError) throw oemCmdError;
    for (const cmd of protectedCommands ?? []) {
        if (typeof cmd.canonical_request?.holdId === 'string') {
            protectedHoldIds.add(cmd.canonical_request.holdId);
        }
    }

    let released = 0;
    for (const hold of stale as any[]) {
        if (protectedHoldIds.has(hold.id)) continue;
        const { error } = await adminClient.rpc('fn_release_hold', { p_hold_id: hold.id });
        if (error) {
            console.error(`[JOB:holds] release failed for ${hold.id}:`, error);
            continue;
        }
        await adminClient
            .from('purchase_orders')
            .update({
                status: 'failed',
                failure_reason: 'hold_expired_swept',
            })
            .eq('hold_id', hold.id)
            .in('status', ['created', 'hold_active']);
        released++;
    }
    console.info(`[JOB:holds] released ${released} expired holds`);
}

// ── OEM Command Reconciliation (periodic read-only lookup for ambiguous vends) ──
export async function reconcileAmbiguousOemCommands(limit = 25): Promise<{
    checked: number;
    succeeded: number;
    failed: number;
    pendingReview: number;
}> {
    const { data: commands, error } = await adminClient
        .from('oem_commands')
        .select('id, oem_installation_id, operation_key, idempotency_key, canonical_request, status, attempt_count, created_at, oem_installations(id, base_url, approved_hostnames, status, tenant_id, oem_manufacturers(slug))')
        .eq('operation_key', 'vending.payment')
        .in('status', ['submitted', 'unknown'])
        .limit(limit);
    if (error) throw error;

    let succeeded = 0;
    let failed = 0;
    let pendingReview = 0;

    for (const cmd of (commands ?? []) as any[]) {
        if (cmd.oem_installations?.oem_manufacturers?.slug !== 'sparkmeter') continue;
        if (cmd.operation_key !== 'vending.payment') continue;
        const attempts = Number(cmd.attempt_count ?? 1);
        const poId = cmd.purchase_order_id || cmd.canonical_request?.commandId;
        const holdId = cmd.wallet_hold_id || cmd.canonical_request?.holdId;
        const customerId = cmd.request_payload?.customerId || cmd.canonical_request?.customerId || cmd.canonical_request?.externalCustomerId || '';
        const amountMinor = cmd.request_payload?.amountMinor || cmd.canonical_request?.amountMinor || 0;

        if (attempts >= 5) {
            await adminClient
                .from('oem_commands')
                .update({
                    status: 'manual_review',
                    updated_at: new Date().toISOString(),
                })
                .eq('id', cmd.id);
            if (poId) {
                await adminClient
                    .from('purchase_orders')
                    .update({
                        status: 'delivery_pending_review',
                        delivery_state: 'oem_delivery_pending_review',
                        failure_reason: 'OEM payment confirmation timed out; requires manual review',
                    })
                    .eq('id', poId)
                    .in('status', ['dispatching', 'delivery_pending_review', 'hold_active']);
            }
            await adminClient.from('operations_exceptions').upsert([{
                exception_key: `oem-command-review:${cmd.id}`,
                category: 'oem_command_review',
                target_type: 'oem_command',
                target_id: cmd.id,
                severity: 'critical',
                status: 'open',
                details: {
                    purchase_order_id: poId,
                    wallet_hold_id: holdId,
                    attempts,
                    reason: 'ambiguous_oem_command_retries_exhausted',
                },
                updated_at: new Date().toISOString(),
            }], { onConflict: 'exception_key' });
            pendingReview++;
            continue;
        }

        try {
            const inst = cmd.oem_installations;
            if (!inst || inst.status !== 'active') {
                continue;
            }
            const { loadInstallationCredentials } = await import('../services/oem-installation-credentials.js');
            const credentials = await loadInstallationCredentials({
                id: inst.id,
                tenantId: cmd.tenant_id ?? inst.tenant_id ?? '',
                status: inst.status,
            });
            if (credentials.authStrategy !== 'api_key_pair') {
                throw new Error('OEM credentials invalid');
            }

            const { lookupSparkMeterPayment } = await import('../services/sparkmeter-payment-client.js');
            const outcome = await lookupSparkMeterPayment({
                commandId: cmd.id,
                baseUrl: inst.base_url,
                approvedHostnames: inst.approved_hostnames,
                apiKey: credentials.apiKey,
                apiSecret: credentials.apiSecret,
                externalCustomerId: customerId,
                amountMinor,
                currency: 'NGN',
                settlementCurrency: 'NGN',
            });

            if (outcome.status === 'confirmed_success') {
                if (holdId) {
                    const { data: hold } = await adminClient
                        .from('wallet_holds')
                        .select('status, wallet_id, amount_minor')
                        .eq('id', holdId)
                        .maybeSingle();

                    if (hold?.status === 'active') {
                        const { captureHold } = await import('../services/ledger.js');
                        const { ledgerKey } = await import('../services/idempotency.js');
                        await captureHold({
                            holdId,
                            entryType: 'purchase_debit',
                            referenceType: 'purchase_order',
                            referenceId: poId,
                            idempotencyKey: ledgerKey('purchase', 'capture', poId, 'final'),
                            memo: `SparkMeter Reconcile · ${cmd.id}`,
                            createdBy: 'system',
                        });
                    } else if (hold?.status === 'released' || hold?.status === 'expired') {
                        const exception = await adminClient.from('operations_exceptions').upsert([{
                            exception_key: `oem-command-review:${cmd.id}`, category: 'oem_command_review',
                            target_type: 'oem_command', target_id: cmd.id, severity: 'critical', status: 'open',
                            details: { purchase_order_id: poId, wallet_hold_id: holdId,
                                provider_reference: outcome.providerReference, reason: 'confirmed_payment_hold_unavailable' },
                            updated_at: new Date().toISOString(),
                        }], { onConflict: 'exception_key' });
                        if (exception.error) throw exception.error;
                        const update = await adminClient.from('oem_commands').update({
                            status: 'manual_review', provider_reference: outcome.providerReference,
                            updated_at: new Date().toISOString(),
                        }).eq('id', cmd.id);
                        if (update.error) throw update.error;
                        pendingReview++;
                        continue;
                    } else if (hold?.status !== 'captured') {
                        throw new Error('Payment hold unavailable for reconciliation');
                    }
                } else throw new Error('Payment hold missing for reconciliation');

                if (poId) {
                    const orderUpdate = await adminClient
                        .from('purchase_orders')
                        .update({
                            status: 'delivered',
                            delivery_state: 'payment_processed_delivery_unconfirmed',
                            token: null,
                        })
                        .eq('id', poId)
                        .in('status', ['dispatching', 'delivery_pending_review', 'hold_active', 'delivered'])
                        .select('id');
                    if (orderUpdate.error || !orderUpdate.data?.length) throw new Error('Purchase order unavailable for reconciliation');

                    // The customer was credited by the provider; make sure they also get a receipt.
                    try {
                        const { data: po } = await adminClient.from('purchase_orders').select('*').eq('id', poId).maybeSingle();
                        if (po && !po.receipt_id) {
                            const { createReceipt } = await import('../services/vending.js');
                            const receipt = await createReceipt({
                                purchaseOrderId: poId,
                                payload: {
                                    receiptNumber: `BV-${String(poId).replace(/-/g, '').slice(0, 12).toUpperCase()}`,
                                    customerId: po.customer_id,
                                    customerName: po.customer_name,
                                    meterId: po.meter_id,
                                    stationId: po.station_id,
                                    tariffId: po.tariff_id,
                                    amountMinor: po.amount_minor,
                                    grossAmountMinor: po.amount_minor,
                                    token: null,
                                    providerReference: outcome.providerReference,
                                    deliveryState: 'payment_processed_delivery_unconfirmed',
                                    purchaseMode: po.purchase_mode,
                                },
                            });
                            await adminClient.from('purchase_orders').update({ receipt_id: receipt.id }).eq('id', poId);
                        }
                    } catch (receiptError) {
                        console.error(`[JOB:oem-command-reconcile] receipt failed for ${poId}:`, receiptError);
                    }
                } else throw new Error('Purchase order missing for reconciliation');
                const commandUpdate = await adminClient.from('oem_commands').update({
                    status: 'succeeded', provider_reference: outcome.providerReference,
                    updated_at: new Date().toISOString(),
                }).eq('id', cmd.id);
                if (commandUpdate.error) throw commandUpdate.error;
                succeeded++;
            } else if (outcome.status === 'confirmed_failure') {
                const failReason = outcome.reason || (outcome as any).message || 'OEM payment rejected';
                await adminClient
                    .from('oem_commands')
                    .update({
                        status: 'failed',
                        normalized_error_message: failReason,
                        updated_at: new Date().toISOString(),
                    })
                    .eq('id', cmd.id);

                if (holdId) {
                    await adminClient.rpc('fn_release_hold', { p_hold_id: holdId });
                }

                if (poId) {
                    await adminClient
                        .from('purchase_orders')
                        .update({
                            status: 'failed',
                            failure_reason: failReason,
                        })
                        .eq('id', poId)
                        .in('status', ['dispatching', 'delivery_pending_review', 'hold_active']);
                }
                failed++;
            } else {
                // status === 'unknown'
                await adminClient
                    .from('oem_commands')
                    .update({
                        status: 'unknown',
                        attempt_count: attempts + 1,
                        updated_at: new Date().toISOString(),
                    })
                    .eq('id', cmd.id);
            }
        } catch (error) {
            console.error(`[JOB:oem-command-reconcile] failed for ${cmd.id}:`, error);
        }
    }

    return {
        checked: (commands ?? []).length,
        succeeded,
        failed,
        pendingReview,
    };
}


// A captured debit without a locally persisted token must never look like an
// active hold or a delivered purchase. Keep it visible for evidence review.
export async function flagCapturedOrdersWithoutTokens(): Promise<void> {
    const { data: orders, error } = await adminClient.from('purchase_orders')
        .select('id, hold_id, meter_id, amount_minor')
        .eq('purchase_mode', 'wallet').eq('status', 'hold_active')
        .is('token', null).limit(50);
    if (error) throw error;
    for (const order of orders ?? []) {
        if (!order.hold_id) continue;
        const { data: hold, error: holdError } = await adminClient.from('wallet_holds')
            .select('wallet_id, amount_minor, status').eq('id', order.hold_id).maybeSingle();
        if (holdError || !hold || hold.status !== 'captured'
            || Number(hold.amount_minor) !== Number(order.amount_minor)) continue;
        const { data: debits, error: debitError } = await adminClient.from('wallet_ledger_entries')
            .select('wallet_id, amount_minor').eq('reference_type', 'purchase_order')
            .eq('reference_id', order.id).eq('entry_type', 'purchase_debit').eq('direction', 'debit');
        if (debitError || debits?.length !== 1 || debits[0].wallet_id !== hold.wallet_id
            || Number(debits[0].amount_minor) !== Number(hold.amount_minor)) continue;
        const { data: updated, error: updateError } = await adminClient.from('purchase_orders')
            .update({ status: 'delivery_pending_review', delivery_state: 'token_not_persisted_needs_review',
                failure_reason: 'Captured purchase debit; token issuance requires OEM evidence review.' })
            .eq('id', order.id).eq('status', 'hold_active').is('token', null).select('id');
        if (updateError) throw updateError;
        if (!updated?.length) continue;
        const { error: exceptionError } = await adminClient.from('operations_exceptions').upsert([{
            exception_key: `purchase-token-review:${order.id}`,
            category: 'purchase_token_review', target_type: 'purchase_order', target_id: order.id,
            severity: 'critical', status: 'open',
            details: { meter_id: order.meter_id, hold_id: order.hold_id, reason: 'captured_debit_missing_local_token' },
            updated_at: new Date().toISOString(),
        }], { onConflict: 'exception_key' });
        if (exceptionError) throw exceptionError;
    }
}

// ── Auto-reconcile hold_active orders with generated tokens ───────────────────
export async function reconcileGeneratedHoldOrders(): Promise<void> {
    const { data: rows, error: ordersError } = await adminClient
        .from('purchase_orders')
        .select('*')
        .in('status', ['hold_active', 'delivery_pending_review'])
        .eq('purchase_mode', 'wallet')
        .not('token', 'is', null)
        .limit(50);
    if (ordersError) throw ordersError;

    if (!rows?.length) return;
    let count = 0;
    for (const po of rows as any[]) {
        try {
            if (!po.hold_id) throw new Error('purchase hold is missing');
            const { data: receipt, error: receiptError } = await adminClient
                .from('receipts').select('id, payload').eq('purchase_order_id', po.id).maybeSingle();
            if (receiptError || !receipt) throw new Error('generated token receipt is missing');
            const receiptToken = String(receipt.payload?.token ?? receipt.payload?.credit_token ?? '').replace(/\s/g, '');
            if (!receiptToken || receiptToken !== String(po.token).replace(/\s/g, '')) {
                throw new Error('generated token differs from receipt');
            }
            {
                const { data: hold, error: holdError } = await adminClient
                    .from('wallet_holds').select('wallet_id, amount_minor, status')
                    .eq('id', po.hold_id).single();
                if (holdError || !hold) throw new Error('purchase hold could not be verified');
                if (hold.status === 'captured') {
                    const { data: debits, error: debitError } = await adminClient
                        .from('wallet_ledger_entries')
                        .select('id, wallet_id, amount_minor')
                        .eq('reference_type', 'purchase_order')
                        .eq('reference_id', po.id)
                        .eq('entry_type', 'purchase_debit')
                        .eq('direction', 'debit');
                    if (debitError || debits?.length !== 1 || debits[0].wallet_id !== hold.wallet_id
                        || Number(debits[0].amount_minor) !== Number(hold.amount_minor)) {
                        throw new Error('captured purchase hold has no matching debit');
                    }
                } else if (hold.status === 'active') {
                    const { captureHold } = await import('../services/ledger.js');
                    const { ledgerKey } = await import('../services/idempotency.js');
                    await captureHold({
                        holdId: po.hold_id,
                        entryType: 'purchase_debit',
                        referenceType: 'purchase_order',
                        referenceId: po.id,
                        idempotencyKey: ledgerKey('purchase', 'capture', po.id, 'reconcile-auto'),
                        memo: `Auto Reconcile · ${po.meter_id}`,
                        createdBy: po.created_by ?? 'system',
                    });
                } else {
                    throw new Error(`purchase hold is ${hold.status}`);
                }
            }
            const { error: updateError } = await adminClient.from('purchase_orders').update({
                status: 'delivered',
                receipt_id: receipt.id,
                delivery_state: po.delivery_state || 'token_generated',
            }).eq('id', po.id).in('status', ['hold_active', 'delivery_pending_review']);
            if (updateError) throw updateError;
            count++;
        } catch (error) {
            const detail = error instanceof Error ? error.message : 'purchase_recovery_failed';
            await adminClient.from('operations_exceptions').upsert([{
                exception_key: `purchase-recovery:${po.id}`,
                category: 'purchase_recovery_failed',
                target_type: 'purchase_order',
                target_id: po.id,
                severity: 'critical',
                status: 'open',
                details: { meter_id: po.meter_id, hold_id: po.hold_id, error: detail.slice(0, 500) },
                updated_at: new Date().toISOString(),
            }], { onConflict: 'exception_key' });
            console.error(`[JOB:hold-reconcile] ${po.id} failed:`, error);
        }
    }
    if (count > 0) {
        console.info(`[JOB:hold-reconcile] auto-fulfilled ${count} hold_active orders with generated tokens`);
    }
}

// ── Payment status sweeper ────────────────────────────────────────────────────
export async function sweepPendingPayments(): Promise<void> {
    const since = new Date(Date.now() - 60 * 60 * 1000).toISOString(); // stuck >1hr
    const { data: stuck } = await adminClient
        .from('payment_transactions')
        .select('*')
        .eq('gateway', 'paystack')
        .in('status', Array.from(PAYMENT_RECONCILABLE_STATUSES))
        .lt('created_at', since)
        .or(`fulfillment_next_retry_at.is.null,fulfillment_next_retry_at.lte.${new Date().toISOString()}`)
        .limit(50);

    if (!stuck?.length) return;
    const paystackKey = process.env.PAYSTACK_SECRET_KEY;
    if (!paystackKey) return;

    for (const txn of stuck as any[]) {
        let gatewayPaid = false;
        try {
            if (txn.status === PAYMENT_STATUS.REQUIRES_REVIEW) {
                const reason = String(txn.metadata?.fulfillment_blocked_reason ?? '');
                if (!PAYMENT_AUTORETRY_REVIEW_REASONS.has(reason) || Number(txn.fulfillment_attempts ?? 0) >= 5) continue;
            }
            const reference = String(txn.gateway_reference ?? '');
            if (!reference) continue;
            const verified = await verifyTransaction(reference);
            if (verified.status === 'success') {
                gatewayPaid = true;
                await fulfillSuccessfulPaystackTransaction({ tx: txn, verified, source: 'scheduler' });
            } else if (['failed', 'abandoned'].includes(verified.status)) {
                await markUnsuccessfulPaystackTransaction({ tx: txn, verified, source: 'scheduler' });
            }
        } catch (error) {
            const attempts = Number(txn.fulfillment_attempts ?? 0) + 1;
            const terminal = attempts >= 5;
            const delayMinutes = Math.min(60, 2 ** Math.min(attempts, 5));
            const terminalStatus = gatewayPaid ? PAYMENT_STATUS.REQUIRES_REVIEW : PAYMENT_STATUS.FAILED;
            await adminClient
                .from('payment_transactions')
                .update({
                    fulfillment_attempts: attempts,
                    fulfillment_last_error: (error instanceof Error ? error.message : 'payment_reconciliation_failed').slice(0, 500),
                    fulfillment_next_retry_at: terminal ? null : new Date(Date.now() + delayMinutes * 60_000).toISOString(),
                    status: terminal ? terminalStatus : txn.status,
                    ...(gatewayPaid && terminal ? {
                        metadata: {
                            ...(txn.metadata ?? {}),
                            requires_ops_review: true,
                            fulfillment_blocked: true,
                            fulfillment_blocked_reason: 'local_fulfillment_exhausted',
                            fulfillment_blocked_at: new Date().toISOString(),
                        },
                    } : {}),
                    updated_at: new Date().toISOString(),
                })
                .eq('id', txn.id)
                .in('status', Array.from(PAYMENT_RECONCILABLE_STATUSES));
            if (terminal && !gatewayPaid && txn.actor_type === 'customer' && txn.actor_id) {
                const { notifyPaymentFailed } = await import('../services/notifications.js');
                notifyPaymentFailed(txn.actor_id, { amountMinor: Number(txn.amount_minor ?? 0) }).catch(() => undefined);
            }
        }
    }
    console.info(`[JOB:payments] swept ${stuck.length} stale payment transactions`);
}

// ── Stuck purchase scan ────────────────────────────────────────────────────────
export async function scanStuckPurchases(): Promise<void> {
    const cutoff = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    const { data: stuck } = await adminClient
        .from('purchase_orders')
        .select('id, meter_id, amount_minor')
        .in('status', ['created', 'hold_active', 'pending'])
        .lt('created_at', cutoff)
        .limit(20);
    if (!stuck?.length) return;
    await adminClient.from('operations_exceptions').upsert((stuck as any[]).map((order) => ({
        exception_key: `purchase-stuck:${order.id}`,
        category: 'purchase_stuck',
        target_type: 'purchase_order',
        target_id: order.id,
        severity: 'high',
        status: 'open',
        details: { meter_id: order.meter_id, amount_minor: order.amount_minor },
        updated_at: new Date().toISOString(),
    })), { onConflict: 'exception_key' });
    console.warn(`[JOB:stuck-purchases] ${stuck.length} purchases pending >30min`);
    // Future: add to exception_queue for ops review
}

export async function reconcileRemoteSends(): Promise<void> {
    const result = await reconcileRemoteSendOrders(25);
    if (!result.checked) return;
    console.info(`[JOB:remote-send] checked=${result.checked} delivered=${result.delivered} review=${result.reviewed}`);
}

// ── Fraud baseline recompute ───────────────────────────────────────────────────
export async function recomputeFraudBaselines(): Promise<void> {
    const { data: customers } = await adminClient
        .from('customers')
        .select('id')
        .eq('status', 'active')
        .limit(500);
    if (!customers) return;
    let count = 0;
    for (const c of customers as any[]) {
        try { await refreshCustomerBaseline(c.id); count++; } catch { /* noop */ }
    }
    console.info(`[JOB:fraud-baseline] recomputed ${count} customer baselines`);
}

// ── Refund expiry (auto-close refunds pending >7 days) ───────────────────────
export async function processRefundExpiry(): Promise<void> {
    const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const { data: stale } = await adminClient
        .from('refund_requests')
        .select('id')
        .in('status', ['created', 'hold_active', 'dispatching', 'delivery_pending_review', 'pending'])
        .lt('created_at', cutoff);
    if (!stale?.length) return;
    const ids = (stale as any[]).map((row) => row.id);
    const { error } = await adminClient
        .from('refund_requests')
        .update({
            status: 'expired',
            processed_at: new Date().toISOString(),
        })
        .in('id', ids)
        .eq('status', 'pending');
    if (error) throw error;
    console.warn(`[JOB:refund-expiry] expired ${ids.length} refund requests pending >7 days`);
}

export async function sweepApplianceOverdues(): Promise<void> {
    const result = await processApplianceOverdues();
    if (result.checked) console.info(`[JOB:appliance-overdue] checked=${result.checked} opened=${result.opened} advanced=${result.advanced} broken_promises=${result.broken} closed=${result.closed}`);
}

// ── Scheduler init ─────────────────────────────────────────────────────────────
export function startScheduler(): void {
    // Hold expiry — every 5 min

    // Payment sweeper — every 5 min (offset by 2 min to avoid hold/payment collision)

    // Stuck purchase scan — every 10 min

    // Daily reconciliation — 02:00

    // Settlement batch — 03:00

    // Fraud baseline recompute — 05:00

    // Refund expiry — every hour

    throw new Error('In-process scheduling is retired. Run the BullMQ worker.');
}
