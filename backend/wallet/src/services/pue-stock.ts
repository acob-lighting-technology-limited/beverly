/**
 * Beverly PUE appliance stock: station transfers, low-stock minimums, stock counts, return
 * inspection and technician lookup.
 *
 * Used by: routes/pue-appliances.ts, services/pue-management.ts.
 * Tables: supabase/migrations/20261208120000_pue_stock_aftersales_management.sql.
 */
import { z } from 'zod';
import { adminClient } from '../db/supabase.js';
import { listBeverlyStations, mapDbError, PueApplianceError } from './pue-appliances.js';

const uuid = z.string().uuid();
const station = z.string().trim().toUpperCase().min(1).max(64);
const note = z.string().trim().max(300).transform((v) => v || null).nullable().optional();
const serial = z.string().trim().min(1).max(64);

export const dispatchSchema = z.object({ applianceId: uuid, toStationId: station, note }).strict();
export const closeTransferSchema = z.object({ outcome: z.enum(['received', 'cancelled']) }).strict();
export const minimumSchema = z.object({ stationId: station, typeId: uuid, minQty: z.number().int().min(0).max(10_000) }).strict();
export const stockCountSchema = z.object({ stationId: station, serials: z.array(serial).max(2000), note }).strict();
export const inspectionSchema = z.object({ outcome: z.enum(['pass', 'repair', 'scrap']), notes: z.string().trim().min(3).max(500) }).strict();

async function requireStation(stationId: string) {
    if (!(await listBeverlyStations()).some((s) => s.id === stationId)) {
        throw new PueApplianceError('unknown_station', 'Choose a station from the Beverly station list.', 400);
    }
}

// ── Transfers ───────────────────────────────────────────────────────────────────────────────────
export async function listTransfers(status?: string) {
    let query = adminClient.from('pue_appliance_transfers')
        .select('*, pue_appliances(serial_number, pue_appliance_types(name))')
        .order('dispatched_at', { ascending: false }).limit(200);
    if (status) query = query.eq('status', z.enum(['dispatched', 'received', 'cancelled']).parse(status));
    const { data, error } = await query;
    if (error) throw mapDbError(error);
    return data ?? [];
}

export async function dispatchAppliance(body: unknown, actorId: string) {
    const input = dispatchSchema.parse(body);
    await requireStation(input.toStationId);
    const { data, error } = await adminClient.rpc('pue_dispatch_appliance', {
        p_appliance_id: input.applianceId, p_to_station: input.toStationId, p_note: input.note ?? null, p_actor: actorId,
    });
    if (error) throw mapDbError(error);
    return data as { id: string };
}

export async function closeTransfer(id: string, body: unknown, actorId: string) {
    uuid.parse(id);
    const { outcome } = closeTransferSchema.parse(body);
    const { data, error } = await adminClient.rpc('pue_close_appliance_transfer', { p_id: id, p_outcome: outcome, p_actor: actorId });
    if (error) throw mapDbError(error);
    return data as { id: string; status: string };
}

// ── Low stock ───────────────────────────────────────────────────────────────────────────────────
export type Minimum = { station_id: string; type_id: string; min_qty: number; typeName?: string | null };
export type StockedUnit = { station_id: string | null; type_id: string };

/** Compares each minimum with the units in stock at that station now. */
export function stockLevels(minimums: Minimum[], inStock: StockedUnit[]) {
    const counts = new Map<string, number>();
    for (const unit of inStock) {
        const key = `${unit.station_id}|${unit.type_id}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return minimums.map((m) => {
        const available = counts.get(`${m.station_id}|${m.type_id}`) ?? 0;
        return { stationId: m.station_id, typeId: m.type_id, typeName: m.typeName ?? null, minQty: m.min_qty, available, low: available < m.min_qty };
    }).sort((a, b) => Number(b.low) - Number(a.low) || a.stationId.localeCompare(b.stationId));
}

export async function listStockLevels() {
    const [minimums, units] = await Promise.all([
        adminClient.from('pue_appliance_stock_minimums').select('station_id, type_id, min_qty, pue_appliance_types(name)').limit(1000),
        adminClient.from('pue_appliances').select('station_id, type_id').eq('status', 'in_stock').limit(10_000),
    ]);
    if (minimums.error) throw mapDbError(minimums.error);
    if (units.error) throw mapDbError(units.error);
    const rows = (minimums.data ?? []) as unknown as (Minimum & { pue_appliance_types: { name: string } | null })[];
    return stockLevels(rows.map((row) => ({ ...row, typeName: row.pue_appliance_types?.name ?? null })), (units.data ?? []) as StockedUnit[]);
}

/** A minimum of zero removes the alert. */
export async function setStockMinimum(body: unknown, actorId: string) {
    const input = minimumSchema.parse(body);
    if (input.minQty === 0) {
        const { error } = await adminClient.from('pue_appliance_stock_minimums').delete().eq('station_id', input.stationId).eq('type_id', input.typeId);
        if (error) throw mapDbError(error);
        return input;
    }
    await requireStation(input.stationId);
    const { error } = await adminClient.from('pue_appliance_stock_minimums').upsert({
        station_id: input.stationId, type_id: input.typeId, min_qty: input.minQty, updated_by: actorId, updated_at: new Date().toISOString(),
    }, { onConflict: 'station_id,type_id' });
    if (error) throw mapDbError(error);
    return input;
}

// ── Stock counts ────────────────────────────────────────────────────────────────────────────────
/** Serials are compared without regard to case or surrounding space. */
export function reconcileCount(expected: string[], scanned: string[]) {
    const key = (value: string) => value.trim().toUpperCase();
    const seen = new Map<string, string>();
    for (const value of scanned) if (key(value)) seen.set(key(value), value.trim());
    const expectedKeys = new Set(expected.map(key));
    return {
        expectedCount: expected.length,
        scanned: [...seen.values()],
        missing: expected.filter((value) => !seen.has(key(value))),
        unexpected: [...seen.entries()].filter(([k]) => !expectedKeys.has(k)).map(([, value]) => value),
    };
}

export async function recordStockCount(body: unknown, actorId: string) {
    const input = stockCountSchema.parse(body);
    await requireStation(input.stationId);
    // Everything physically held at the station, including sold units not yet delivered.
    const { data: held, error: heldError } = await adminClient.from('pue_appliances').select('serial_number')
        .eq('station_id', input.stationId).in('status', ['in_stock', 'faulty', 'inspection']).limit(2000);
    if (heldError) throw mapDbError(heldError);
    const { data: waiting, error: waitingError } = await adminClient.from('pue_appliance_sales').select('pue_appliances!inner(serial_number, station_id)')
        .in('status', ['active', 'completed']).in('deployment_status', ['pending', 'scheduled']).eq('pue_appliances.station_id', input.stationId).limit(2000);
    if (waitingError) throw mapDbError(waitingError);
    const shelf = [...(held ?? []).map((u) => u.serial_number as string),
        ...((waiting ?? []) as unknown as { pue_appliances: { serial_number: string } }[]).map((s) => s.pue_appliances.serial_number)];
    const result = reconcileCount(shelf, input.serials);
    const { data, error } = await adminClient.from('pue_appliance_stock_counts').insert({
        station_id: input.stationId, expected_count: result.expectedCount, scanned_serials: result.scanned,
        missing_serials: result.missing, unexpected_serials: result.unexpected, note: input.note ?? null, counted_by: actorId,
    }).select('*').single();
    if (error) throw mapDbError(error);
    return data;
}

export async function listStockCounts() {
    const { data, error } = await adminClient.from('pue_appliance_stock_counts').select('*').order('created_at', { ascending: false }).limit(100);
    if (error) throw mapDbError(error);
    return data ?? [];
}

// ── Return inspection ───────────────────────────────────────────────────────────────────────────
export async function listInspectionQueue() {
    const { data, error } = await adminClient.from('pue_appliances')
        .select('id, serial_number, station_id, pue_appliance_types(name)').eq('status', 'inspection').order('serial_number').limit(500);
    if (error) throw mapDbError(error);
    return data ?? [];
}

export async function inspectAppliance(applianceId: string, body: unknown, actorId: string) {
    uuid.parse(applianceId);
    const input = inspectionSchema.parse(body);
    const { data, error } = await adminClient.rpc('pue_inspect_appliance', {
        p_appliance_id: applianceId, p_outcome: input.outcome, p_notes: input.notes, p_actor: actorId,
    });
    if (error) throw mapDbError(error);
    return data as { id: string; outcome: string };
}

// ── Staff ───────────────────────────────────────────────────────────────────────────────────────
export type StaffMember = { id: string; auth_user_id: string | null; user_id: string | null; user_name: string | null; email: string | null; role_key: string | null };
export const staffName = (member: StaffMember) => member.user_name || member.email || 'Unnamed staff';

export async function listStaff(): Promise<StaffMember[]> {
    const { data, error } = await adminClient.from('users').select('id, auth_user_id, user_id, user_name, email, role_key')
        .not('role_key', 'is', null).limit(1000);
    if (error) throw mapDbError(error);
    return (data ?? []) as StaffMember[];
}

export async function listTechnicians() {
    return (await listStaff()).map((member) => ({ id: String(member.id), name: staffName(member), role: member.role_key }))
        .sort((a, b) => a.name.localeCompare(b.name));
}
