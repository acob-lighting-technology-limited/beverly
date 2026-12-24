/**
 * Recovers a portal tab that outlived the deployment it was loaded from.
 *
 * Route screens are lazy, content-hashed chunks. A new deployment removes the
 * old hashes, so an open tab fails on its next navigation. Loading the target
 * URL as a full page fetches the current build and finishes that navigation.
 */
export const CHUNK_LOAD_FAILED_EVENT = 'beverly:chunk-load-failed';
export const CHUNK_REFRESH_MESSAGE = 'This page needs a refresh to finish loading.';

// Not "beverly."-prefixed: logout clears those keys, which would reset the loop guard.
const STORAGE_PREFIX = 'bw-chunk-recovery:';
const ATTEMPT_WINDOW_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 2;

const CHUNK_ERROR_PATTERNS = [
    /failed to fetch dynamically imported module/i, // Chromium
    /error loading dynamically imported module/i, // Firefox
    /importing a module script failed/i, // Safari
    /is not a valid javascript mime type/i, // Safari, HTML served for a script
    /unable to preload css/i, // Vite, stylesheet of a lazy route
];

export function isChunkLoadError(error) {
    const message = error instanceof Error ? error.message : String(error ?? '');
    return CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

function readAttempts(key) {
    const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (!saved || Date.now() - saved.at > ATTEMPT_WINDOW_MS) return 0;
    return Number(saved.count) || 0;
}

/** Next attempt number, or 0 when no further automatic reload is safe. */
function claimAttempt(key) {
    try {
        const count = readAttempts(key) + 1;
        if (count > MAX_ATTEMPTS) return 0;
        sessionStorage.setItem(key, JSON.stringify({ count, at: Date.now() }));
        return count;
    } catch {
        return 0; // Without storage a reload loop could not be detected.
    }
}

function clearAttempts(key) {
    try { sessionStorage.removeItem(key); } catch { /* storage unavailable */ }
}

/**
 * Drops this portal's precache only. The service worker stays registered, so
 * push subscriptions survive and it falls back to the network for each file.
 */
async function clearPrecache(base) {
    if (typeof caches === 'undefined') return;
    const scope = new URL(base, window.location.origin).href;
    try {
        const names = await caches.keys();
        await Promise.all(names
            .filter((name) => name.includes('-precache-') && name.endsWith(scope))
            .map((name) => caches.delete(name)));
    } catch { /* A plain reload is still worth trying. */ }
}

function loadPage(href) {
    const target = new URL(href, window.location.origin);
    const current = window.location;
    // Assigning the current URL with a hash only scrolls, so reload explicitly.
    if (target.pathname === current.pathname && target.search === current.search) current.reload();
    else current.assign(target.href);
}

export function installChunkRecovery(router, { base = '/' } = {}) {
    const key = `${STORAGE_PREFIX}${base}`;

    router.onError(async (error, to) => {
        if (!isChunkLoadError(error)) return;
        const attempt = navigator.onLine === false ? 0 : claimAttempt(key);
        if (!attempt) {
            window.dispatchEvent(new CustomEvent(CHUNK_LOAD_FAILED_EVENT, { detail: { href: to.href } }));
            return;
        }
        // A second failure means the cached copy itself is stale or damaged.
        if (attempt > 1) await clearPrecache(base);
        loadPage(to.href);
    });

    router.afterEach((_to, _from, failure) => {
        if (!failure) clearAttempts(key);
    });
}

/** Manual retry from the notice: starts over with a clean cache. */
export async function retryChunkLoad(href, base = '/') {
    clearAttempts(`${STORAGE_PREFIX}${base}`);
    if (navigator.onLine !== false) await clearPrecache(base);
    loadPage(href);
}
