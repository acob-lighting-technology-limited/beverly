export interface SparkMeterPaymentInput {
    commandId: string;
    amountMinor: number;
    currency: string;
    settlementCurrency: string;
    externalCustomerId: string;
}

export interface SparkMeterPaymentRequest {
    method: 'POST';
    path: `/api/v1/customers/${string}/payments`;
    body: {
        amount: string;
        memo: string;
        external_id: string;
    };
}

export interface SparkMeterProductionCanaryInput {
    installationId: string;
    externalCustomerId: string;
    amountMinor: number;
}

export interface SparkMeterProductionCanaryPolicy {
    enabled: boolean;
    approvedInstallationId: string;
    approvedExternalCustomerId: string;
    maximumAmountMinor: number;
    remainingUses: number;
    writeContractAcknowledged: boolean;
}

export interface SparkMeterProductionCanaryPlan {
    attemptLimit: 1;
    automaticRetry: false;
    captureMode: 'confirmed_success_only';
    ambiguousOutcome: 'manual_review';
    releaseHoldOnAmbiguous: false;
}

export interface SparkMeterCreditSafetyInput {
    creditMinor: number;
    planBalanceMinor: number;
    operatingMode: string;
    lastMeterState: string;
    lastReadingAt: string;
    now: string;
}

export interface SparkMeterCreditSafetyDecision {
    allowFinancialWrite: false;
    /** Provider credit, including debt; null means the supplied amount is malformed. */
    displayedBalanceMinor: number | null;
    /** Advisory zero-credit expectation, never confirmation of physical relay state. */
    expectedMeterState: 'unknown' | 'off';
    requiresManualReview: boolean;
    reason: 'advisory_only' | 'invalid_telemetry' | 'telemetry_stale' | 'zero_credit_meter_on' | 'provider_balance_negative' | 'unsafe_meter_mode';
}

// Portal display heuristic only; this is not a documented offline cutoff guarantee.
const SPARKMETER_TELEMETRY_FRESHNESS_MS = 30 * 60 * 1_000;

/** Advisory observations only; telemetry never authorizes payments or proves physical cutoff. */
export function evaluateSparkMeterCreditSafety(
    input: SparkMeterCreditSafetyInput,
): SparkMeterCreditSafetyDecision {
    const displayedBalanceMinor = Number.isSafeInteger(input?.creditMinor) ? input.creditMinor : null;
    const meterState = typeof input?.lastMeterState === 'string' ? input.lastMeterState.trim().toLowerCase() : '';
    const explicitZone = /T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
    const readingTime = typeof input?.lastReadingAt === 'string' && explicitZone.test(input.lastReadingAt)
        ? Date.parse(input.lastReadingAt) : Number.NaN;
    const currentTime = typeof input?.now === 'string' && explicitZone.test(input.now)
        ? Date.parse(input.now) : Number.NaN;
    const telemetryAge = currentTime - readingTime;
    if (displayedBalanceMinor === null || !Number.isSafeInteger(input?.planBalanceMinor)
        || typeof input?.operatingMode !== 'string' || !['on', 'off'].includes(meterState)
        || !Number.isFinite(telemetryAge) || telemetryAge < 0) {
        return {
            displayedBalanceMinor,
            expectedMeterState: 'unknown',
            allowFinancialWrite: false,
            requiresManualReview: true,
            reason: 'invalid_telemetry',
        };
    }
    const hasCredit = input.creditMinor > 0 || input.planBalanceMinor > 0;
    const expectedMeterState = hasCredit ? 'unknown' : 'off';
    const base = { displayedBalanceMinor, expectedMeterState } as const;

    if (input.creditMinor < 0 || input.planBalanceMinor < 0) {
        return {
            ...base,
            allowFinancialWrite: false,
            requiresManualReview: true,
            reason: 'provider_balance_negative',
        };
    }
    if (input.operatingMode.trim().toLowerCase() !== 'auto') {
        return {
            ...base,
            allowFinancialWrite: false,
            requiresManualReview: true,
            reason: 'unsafe_meter_mode',
        };
    }
    if (!hasCredit && input.lastMeterState.trim().toLowerCase() === 'on') {
        return {
            ...base,
            allowFinancialWrite: false,
            requiresManualReview: true,
            reason: 'zero_credit_meter_on',
        };
    }

    if (telemetryAge > SPARKMETER_TELEMETRY_FRESHNESS_MS) {
        return {
            ...base,
            allowFinancialWrite: false,
            requiresManualReview: false,
            reason: 'telemetry_stale',
        };
    }
    return {
        ...base,
        allowFinancialWrite: false,
        requiresManualReview: false,
        reason: 'advisory_only',
    };
}

/** Build a fail-closed plan for one explicitly allowlisted production canary. */
export function buildSparkMeterProductionCanaryPlan(
    input: SparkMeterProductionCanaryInput,
    policy: SparkMeterProductionCanaryPolicy,
): SparkMeterProductionCanaryPlan {
    if (!policy.enabled) throw new Error('SparkMeter production canary is disabled');
    if (!policy.writeContractAcknowledged) {
        throw new Error('SparkMeter write contract acknowledgement is required');
    }
    if (policy.remainingUses !== 1) {
        throw new Error('SparkMeter production canary requires exactly one remaining use');
    }
    if (input.installationId !== policy.approvedInstallationId) {
        throw new Error('SparkMeter production canary installation is not approved');
    }
    if (input.externalCustomerId !== policy.approvedExternalCustomerId) {
        throw new Error('SparkMeter production canary customer is not approved');
    }
    if (!Number.isSafeInteger(policy.maximumAmountMinor) || policy.maximumAmountMinor <= 0) {
        throw new Error('SparkMeter production canary maximum is invalid');
    }
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0 || input.amountMinor > policy.maximumAmountMinor) {
        throw new Error('SparkMeter production canary amount exceeds approval');
    }
    return {
        attemptLimit: 1,
        automaticRetry: false,
        captureMode: 'confirmed_success_only',
        ambiguousOutcome: 'manual_review',
        releaseHoldOnAmbiguous: false,
    };
}

/**
 * Meter references are interpolated into PostgREST `.or()` filters. Reject anything that could
 * add filter clauses (commas, parentheses, dots-with-operators, quotes) before it reaches the query.
 */
export function assertSafeMeterReference(value: unknown): string {
    const ref = typeof value === 'string' ? value.trim() : '';
    if (!ref || ref.length > 64 || !/^[A-Za-z0-9_\-:]+$/.test(ref)) {
        throw new Error('SparkMeter meter reference is invalid');
    }
    return ref;
}

/** Build Koios v1's documented dual authentication headers. */
export function buildSparkMeterAuthHeaders(apiKey: string, apiSecret: string): Record<'X-API-KEY' | 'X-API-SECRET', string> {
    const key = apiKey.trim();
    const secret = apiSecret.trim();
    if (!key || !secret) throw new Error('SparkMeter API credentials are incomplete');
    return {
        'X-API-KEY': key,
        'X-API-SECRET': secret,
    };
}

/** Build Koios v1's documented uniqueness-protected customer payment request. */
export function buildSparkMeterPaymentRequest(input: SparkMeterPaymentInput): SparkMeterPaymentRequest {
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
        throw new Error('SparkMeter payment amount is invalid');
    }
    if (input.currency.trim().toUpperCase() !== input.settlementCurrency.trim().toUpperCase()) {
        throw new Error('SparkMeter settlement currency mismatch');
    }
    const commandId = input.commandId.trim();
    if (!commandId) throw new Error('SparkMeter payment command is required');
    const externalCustomerId = input.externalCustomerId.trim();
    if (!externalCustomerId) throw new Error('SparkMeter customer mapping is required');
    return {
        method: 'POST',
        path: `/api/v1/customers/${encodeURIComponent(externalCustomerId)}/payments`,
        body: {
            amount: (input.amountMinor / 100).toFixed(2),
            memo: `Beverly vend ${commandId}`,
            external_id: commandId,
        },
    };
}

export interface SparkMeterPaymentLookupRequest {
    method: 'GET';
    path: `/api/v1/payments?external_id=${string}`;
}

/** Build Koios v1's documented monitoring payment lookup request by external ID. */
export function buildSparkMeterPaymentLookupRequest(commandId: string): SparkMeterPaymentLookupRequest {
    const trimmed = String(commandId ?? '').trim();
    if (!trimmed) throw new Error('SparkMeter lookup command is required');
    return {
        method: 'GET',
        path: `/api/v1/payments?external_id=${encodeURIComponent(trimmed)}`,
    };
}

/** Normalize only provider-confirmed Koios v1 payment evidence. */
export function parseSparkMeterPaymentResponse(
    statusCode: number,
    payload: unknown,
    expected?: SparkMeterPaymentInput,
): VendOutcome {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return { status: 'unknown' };
    }
    const envelope = payload as Record<string, unknown>;
    if (statusCode === 400 && envelope.data === null
        && Array.isArray(envelope.errors) && envelope.errors.length === 1) {
        const error = envelope.errors[0];
        if (error && typeof error === 'object' && !Array.isArray(error)) {
            const record = error as Record<string, unknown>;
            const title = String(record.title ?? '').trim();
            const details = String(record.details ?? '').trim();
            // Only the documented validation rejection proves this request did not pay.
            // Duplicate-reference errors require lookup, never a wallet hold release.
            if (title === 'Unknown parameter') {
                return {
                    status: 'confirmed_failure',
                    reason: details ? `${title}: ${details}` : title,
                };
            }
        }
    }
    if (![200, 201].includes(statusCode) || !expected
        || !Array.isArray(envelope.errors) || envelope.errors.length !== 0) return { status: 'unknown' };
    const data = envelope.data;
    let payment: Record<string, unknown>;
    if (Array.isArray(data)) {
        if (data.length !== 1 || !data[0] || typeof data[0] !== 'object' || Array.isArray(data[0])) {
            return { status: 'unknown' };
        }
        payment = data[0] as Record<string, unknown>;
    } else if (data && typeof data === 'object') {
        payment = data as Record<string, unknown>;
    } else {
        return { status: 'unknown' };
    }
    let request: SparkMeterPaymentRequest;
    try {
        request = buildSparkMeterPaymentRequest(expected);
    } catch {
        return { status: 'unknown' };
    }
    const amount = payment.amount;
    if (!amount || typeof amount !== 'object' || Array.isArray(amount)) return { status: 'unknown' };
    const money = amount as Record<string, unknown>;
    // Compare decimal evidence as integer minor units; never round provider money.
    const decimal = typeof money.value === 'string' && money.value.length <= 32
        ? /^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(money.value) : null;
    const amountMinor = decimal ? BigInt(decimal[1]) * 100n + BigInt((decimal[2] ?? '').padEnd(2, '0')) : null;
    const providerReference = payment.external_id;
    const paymentId = typeof payment.id === 'string'
        && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payment.id);
    if (payment.status !== 'processed' || !paymentId
        || providerReference !== request.body.external_id
        || payment.recipient_id !== expected.externalCustomerId.trim()
        || money.currency !== expected.settlementCurrency.trim().toUpperCase()
        || amountMinor !== BigInt(expected.amountMinor)) return { status: 'unknown' };
    return { status: 'confirmed_success', providerReference };
}
import type { VendOutcome } from '@beverly/oem-contracts';
