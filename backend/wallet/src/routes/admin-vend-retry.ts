/**
 * Staff retry for a vend stuck in hold_active or dispatching. Registered inside the admin routes,
 * so it inherits their staff and permission checks.
 */
import type { FastifyPluginAsync } from 'fastify';
import { adminClient } from '../db/supabase.js';
import { logAction } from '../services/audit.js';
import { abandonWalletIdempotency, claimWalletIdempotency, ledgerKey } from '../services/idempotency.js';
import { captureHold } from '../services/ledger.js';
import { lookupMeter } from '../services/token-engine.js';
import { generateTokenOnce } from '../services/token-once.js';

const adminVendRetryRoutes: FastifyPluginAsync = async (fastify) => {
    // Retry vending for an order stuck in hold_active or dispatching.
    fastify.post('/purchases/:id/retry-vend', async (req, reply) => {
        const id = (req.params as { id: string }).id;
        const confirmedNotIssued = (req.body as { confirmedNoTokenIssued?: unknown } | null)?.confirmedNoTokenIssued === true;
        const { data: po, error } = await adminClient
            .from('purchase_orders')
            .select('*')
            .eq('id', id)
            .maybeSingle();

        if (error || !po) {
            return reply.code(404).send({ error: 'not_found', message: 'Purchase order not found.' });
        }
        if (!['hold_active', 'dispatching'].includes(po.status)) {
            return reply.code(409).send({ error: 'invalid_state', message: `Order status '${po.status}' cannot be retried.` });
        }

        // One retry per order at a time.
        const lock = await claimWalletIdempotency('admin.retry_vend', id, id);
        if (lock.state !== 'claimed') {
            return reply.code(409).send({ error: 'retry_in_progress', message: 'A retry for this order is already running.' });
        }

        try {
            let holdStatus: string | null = null;
            if (po.hold_id) {
                const { data: hold, error: holdError } = await adminClient
                    .from('wallet_holds').select('status').eq('id', po.hold_id).maybeSingle();
                if (holdError) throw holdError;
                holdStatus = hold?.status ?? null;
                if (holdStatus !== 'active' && holdStatus !== 'captured') {
                    return reply.code(409).send({ error: 'hold_unavailable', message: 'The money hold is no longer available. No token was requested.' });
                }
            }

            let token = po.token;
            if (!token) {
                // An order that reached the meter system may already have a token there.
                const { data: command, error: commandError } = await adminClient.from('oem_commands')
                    .select('status').eq('idempotency_key', ledgerKey('purchase', 'debit', id, 'oem_cmd')).maybeSingle();
                if (commandError) throw commandError;
                const mayBeSent = po.status === 'dispatching' || (command && !['failed', 'cancelled'].includes(command.status));
                if (mayBeSent && !confirmedNotIssued) {
                    return reply.code(409).send({ error: 'token_result_unknown', message: "A token may already exist. Check the meter system's token records first." });
                }
                const meter = await lookupMeter(po.meter_id);
                const tokenRes = await generateTokenOnce({
                    meterId: meter.meterId,
                    customerId: meter.customerId,
                    customerName: meter.customerName,
                    stationId: meter.stationId,
                    amountMinor: po.energy_amount_minor ?? po.amount_minor,
                    units: po.units_kwh ?? 0,
                    tariffId: meter.tariffId,
                    isThreePhase: meter.isThreePhase,
                    sgc: meter.sgc,
                    oemId: meter.oemId,
                    reference: po.id,
                }, { priorFailure: po.failure_reason, confirmedNotIssued });
                token = tokenRes.token;
                // Keep the token before touching money, so a later retry reuses it.
                const { error: tokenError } = await adminClient.from('purchase_orders').update({ token }).eq('id', id);
                if (tokenError) throw tokenError;
            }

            if (po.hold_id && holdStatus === 'active') {
                // A failed capture stops here: the order must not show as delivered without payment.
                await captureHold({
                    holdId: po.hold_id,
                    entryType: 'purchase_debit',
                    referenceType: 'purchase_order',
                    referenceId: po.id,
                    idempotencyKey: ledgerKey('purchase', 'capture', po.id, 'final'),
                    memo: `Vending Retry · ${po.meter_id}`,
                    createdBy: req.actor!.userId,
                });
            }

            await adminClient.from('purchase_orders').update({
                token,
                status: 'delivered',
                delivery_state: po.delivery_state || 'token_generated',
                failure_reason: null,
            }).eq('id', id);

            await logAction({
                actorUserId: req.actor!.userId,
                actorType: 'staff',
                action: 'vending.retry.success',
                targetType: 'purchase_order',
                targetId: id,
                metadata: { token },
            });

            return { ok: true, token, message: 'Token delivery completed and purchase order updated.' };
        } catch (e: any) {
            return reply.code(400).send({ error: e.code ?? 'retry_failed', message: e.message });
        } finally {
            await abandonWalletIdempotency('admin.retry_vend', id, id)
                .catch((e) => req.log.warn(e, 'retry-vend lock release failed'));
        }
    });
};

export default adminVendRetryRoutes;
