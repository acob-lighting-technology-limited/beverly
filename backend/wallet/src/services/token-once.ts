/**
 * At most one credit token per reference (purchase order or gift recipient).
 *
 * The request is recorded before it is sent. If the meter system may have issued a token and the reply was
 * lost, the record stays locked: nothing asks again until staff confirm that no token exists.
 */
import { adminClient } from '../db/supabase.js';
import { abandonWalletIdempotency, claimWalletIdempotency, completeWalletIdempotency } from './idempotency.js';
import { generateCreditToken, TokenEngineError, type GenerateTokenInput, type GenerateTokenResult } from './token-engine.js';

const SCOPE = 'energy.token';
const MAY_HAVE_ISSUED = new Set(['energy_transport_unavailable', 'energy_5xx', 'token_missing']);
/** Failure reasons written before requests were recorded, where a token may already exist. */
const LEGACY_UNKNOWN = /temporarily unavailable|energy backend 5\d\d|did not return a token/i;

export const TOKEN_RESULT_UNKNOWN = 'token_result_unknown';

function unknownResult(reference: string) {
    return new TokenEngineError(
        `A token may already exist for ${reference}. Check the meter system's token records before asking again.`,
        TOKEN_RESULT_UNKNOWN,
    );
}

/**
 * Staff confirmed that the meter system holds no token for this order. Unlocks one new request.
 * A stored token is never discarded.
 */
export async function releaseTokenRequest(reference: string): Promise<void> {
    await abandonWalletIdempotency(SCOPE, reference, reference);
    // Clears an older failure reason that would otherwise lock the order again.
    const { error } = await adminClient.from('purchase_orders')
        .update({ failure_reason: 'staff_confirmed_no_token' }).eq('id', reference).is('token', null);
    if (error) throw new Error(error.message);
}

export async function generateTokenOnce(
    input: GenerateTokenInput,
    opts: { priorFailure?: string | null; confirmedNotIssued?: boolean } = {},
): Promise<GenerateTokenResult> {
    const ref = input.reference;
    // Frees only an unanswered request. A stored token is never discarded.
    if (opts.confirmedNotIssued) await abandonWalletIdempotency(SCOPE, ref, ref);

    const claim = await claimWalletIdempotency(SCOPE, ref, ref);
    if (claim.state === 'replay') return claim.responsePayload as GenerateTokenResult;
    if (claim.state === 'pending') throw unknownResult(ref);
    if (!opts.confirmedNotIssued && LEGACY_UNKNOWN.test(opts.priorFailure ?? '')) throw unknownResult(ref);

    let result: GenerateTokenResult;
    try {
        result = await generateCreditToken(input);
    } catch (error) {
        // Only an explicit refusal proves that no token was issued.
        if (error instanceof TokenEngineError && !MAY_HAVE_ISSUED.has(error.code)) {
            await abandonWalletIdempotency(SCOPE, ref, ref);
            throw error;
        }
        console.error(`[token-once] ${ref} result unknown:`, error instanceof Error ? error.message : error);
        throw unknownResult(ref);
    }

    // If this write fails the request stays locked, and the caller still gets its token.
    await completeWalletIdempotency(SCOPE, ref, result).catch((e) =>
        console.error(`[token-once] ${ref} could not store result:`, e instanceof Error ? e.message : e));
    return result;
}
