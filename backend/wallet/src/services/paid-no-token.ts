/**
 * Detects "paid but no token" and records one case per order in operations_exceptions.
 *
 * Shadow mode: it only reads orders, payments and holds and writes case rows. It calls no provider,
 * moves no money and alerts nobody. Evidence never holds a token or a phone number.
 */
import { adminClient } from '../db/supabase.js';

const CATEGORY = 'paid_no_token';
const PAGE = 500;
const UNCONFIRMED = 'payment_processed_delivery_unconfirmed';

export interface OrderRow {
    id: string; status: string; purchase_mode: string; delivery_state: string | null; token: string | null;
    hold_id: string | null; receipt_id: string | null; amount_minor: number; station_id: string | null;
    meter_id: string; created_at: string;
}

export interface Finding {
    ruleId: 'R2' | 'R3' | 'R4' | 'R5' | 'R6' | 'R7';
    severity: 'critical' | 'high' | 'medium';
    action: string;
}

/** Which rule, if any, an order breaks. `paid` means a payment or wallet hold shows money was taken. */
export function classifyOrder(
    order: OrderRow,
    money: { holdStatus: string | null; paymentBlocked: boolean; paid: boolean },
    now = Date.now(),
): Finding | null {
    const age = (now - Date.parse(order.created_at)) / 60_000;
    const taken = money.paid || money.holdStatus === 'active' || money.holdStatus === 'captured';
    if (!taken) return null;

    if (order.status === 'delivered') {
        return order.delivery_state === UNCONFIRMED && age >= 30
            ? { ruleId: 'R6', severity: 'medium', action: 'confirm_delivery' } : null;
    }
    if (order.status === 'reversed') return null;
    if (order.status === 'failed') return age >= 15 ? { ruleId: 'R7', severity: 'critical', action: 'start_refund' } : null;
    if (money.paymentBlocked) return { ruleId: 'R2', severity: 'high', action: 'review_payment' };
    if (order.purchase_mode === 'remote_send' && order.status === 'dispatching') {
        return age >= 15 ? { ruleId: 'R5', severity: 'high', action: 'poll_remote_send' } : null;
    }
    if (age < 10) return null;
    return order.token
        ? { ruleId: 'R4', severity: 'high', action: 'repair_delivery' }
        : { ruleId: 'R3', severity: 'critical', action: 'check_meter_system' };
}

async function readPages<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>) {
    const rows: T[] = [];
    for (let from = 0; ; from += PAGE) {
        const { data, error } = await page(from, from + PAGE - 1);
        if (error) throw new Error(error.message);
        const batch = (data ?? []) as T[];
        rows.push(...batch);
        if (batch.length < PAGE) return rows;
    }
}

async function byIds<T>(table: string, columns: string, column: string, ids: string[]) {
    const rows: T[] = [];
    for (let i = 0; i < ids.length; i += 100) {
        const { data, error } = await adminClient.from(table).select(columns).in(column, ids.slice(i, i + 100));
        if (error) throw new Error(error.message);
        rows.push(...((data ?? []) as T[]));
    }
    return rows;
}

const ORDER_COLUMNS = 'id, status, purchase_mode, delivery_state, token, hold_id, receipt_id, amount_minor, station_id, meter_id, created_at';

async function setStatus(row: { id: string; status: string }, to: string, patch: Record<string, unknown>, note: string) {
    const { error } = await adminClient.from('operations_exceptions')
        .update({ ...patch, status: to, updated_at: new Date().toISOString() }).eq('id', row.id).eq('status', row.status);
    if (error) throw new Error(error.message);
    const { error: eventError } = await adminClient.from('operations_exception_events')
        .insert({ exception_id: row.id, from_status: row.status, to_status: to, note });
    if (eventError) throw new Error(eventError.message);
}

export async function detectPaidNoToken(now = Date.now()) {
    const open = await readPages<OrderRow>((from, to) => adminClient.from('purchase_orders').select(ORDER_COLUMNS)
        .in('status', ['created', 'hold_active', 'dispatching', 'delivery_pending_review', 'failed'])
        .order('created_at', { ascending: true }).order('id').range(from, to));
    const unconfirmed = await readPages<OrderRow>((from, to) => adminClient.from('purchase_orders').select(ORDER_COLUMNS)
        .eq('status', 'delivered').eq('delivery_state', UNCONFIRMED)
        .order('created_at', { ascending: true }).order('id').range(from, to));
    const payments = await readPages<{ status: string; metadata: { purchase_order_id?: string } | null }>((from, to) => adminClient.from('payment_transactions')
        .select('status, metadata').eq('purpose', 'token_purchase').in('status', ['requires_review', 'succeeded', 'success'])
        .order('created_at', { ascending: true }).order('id').range(from, to));

    const orders = [...open, ...unconfirmed];
    const holds = await byIds<{ id: string; status: string }>('wallet_holds', 'id, status', 'id',
        orders.flatMap((o) => (o.hold_id ? [o.hold_id] : [])));
    const holdStatus = new Map(holds.map((h) => [h.id, h.status]));
    const paymentStatus = new Map(payments.map((p) => [String(p.metadata?.purchase_order_id ?? ''), p.status]));

    const found = new Map<string, { order: OrderRow; finding: Finding }>();
    for (const order of orders) {
        const payment = paymentStatus.get(order.id);
        const finding = classifyOrder(order, {
            holdStatus: order.hold_id ? holdStatus.get(order.hold_id) ?? null : null,
            paid: Boolean(payment),
            paymentBlocked: payment === 'requires_review',
        }, now);
        if (finding) found.set(`paid-no-token:${order.id}`, { order, finding });
    }

    const cases = await readPages<{ id: string; exception_key: string; target_id: string; status: string }>((from, to) =>
        adminClient.from('operations_exceptions').select('id, exception_key, target_id, status')
            .eq('category', CATEGORY).order('created_at', { ascending: true }).order('id').range(from, to));
    const known = new Map(cases.map((c) => [c.exception_key, c]));
    const seenAt = new Date(now).toISOString();
    let opened = 0;
    let resolved = 0;

    for (const [key, { order, finding }] of found) {
        const facts = {
            rule_id: finding.ruleId,
            severity: finding.severity,
            recommended_action: finding.action,
            station_id: order.station_id,
            money_at_risk_minor: order.amount_minor,
            last_seen_at: seenAt,
            details: {
                order_status: order.status, delivery_state: order.delivery_state, purchase_mode: order.purchase_mode,
                meter_id: order.meter_id, has_token: Boolean(order.token), payment_status: paymentStatus.get(order.id) ?? null,
                hold_status: order.hold_id ? holdStatus.get(order.hold_id) ?? null : null,
            },
        };
        const existing = known.get(key);
        if (!existing) {
            const { error } = await adminClient.from('operations_exceptions').upsert(
                [{ ...facts, exception_key: key, category: CATEGORY, target_type: 'purchase_order', target_id: order.id, status: 'open' }],
                { onConflict: 'exception_key', ignoreDuplicates: true });
            if (error) throw new Error(error.message);
            opened++;
        } else if (existing.status === 'resolved') {
            await setStatus(existing, 'open', { ...facts, resolved_at: null, resolution: null, proof_ref: null }, 'Condition returned');
            opened++;
        } else {
            // Never writes status: staff decisions survive repeat runs.
            const { error } = await adminClient.from('operations_exceptions').update(facts).eq('id', existing.id);
            if (error) throw new Error(error.message);
        }
    }

    // Close a case only on proof read back from the order.
    const cleared = cases.filter((c) => c.status !== 'resolved' && !found.has(c.exception_key));
    const current = await byIds<OrderRow>('purchase_orders', ORDER_COLUMNS, 'id', cleared.map((c) => c.target_id));
    const currentById = new Map(current.map((o) => [o.id, o]));
    for (const row of cleared) {
        const order = currentById.get(row.target_id);
        const delivered = order?.status === 'delivered' && order.delivery_state !== UNCONFIRMED && order.receipt_id;
        if (!delivered && order?.status !== 'reversed') continue;
        await setStatus(row, 'resolved', {
            resolved_at: seenAt,
            resolution: delivered ? 'delivered' : 'money_returned',
            proof_ref: delivered ? `receipt:${order!.receipt_id}` : `order:${order!.id}`,
        }, 'Proof read from the order');
        resolved++;
    }

    return { checked: orders.length, open: found.size, opened, resolved };
}

/** Cron entry point. Off until CASE_DETECTION_ENABLED is "true". */
export async function runCaseDetection() {
    if (process.env.CASE_DETECTION_ENABLED !== 'true') return { skipped: 'disabled' };
    return detectPaidNoToken();
}
