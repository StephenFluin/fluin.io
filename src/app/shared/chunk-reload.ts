/**
 * After a deploy, a tab that was already open still points at the old build's lazy chunks, which are gone. Following
 * a link to a page whose chunk it hasn't loaded yet then fails. Loading the page fresh picks up the new build.
 */

/** How each browser words a dynamic import that couldn't be fetched (Chrome, Firefox, Safari) */
const CHUNK_LOAD_ERROR =
    /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed/i;

export function isChunkLoadError(error: unknown): boolean {
    const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
    return CHUNK_LOAD_ERROR.test(message);
}

const LAST_RELOAD_KEY = 'chunk-reload-at';
/** If a reload didn't fix it, another one right away won't either */
const RELOAD_COOLDOWN_MS = 30_000;

export function canReload(lastReloadAt: number, now: number): boolean {
    return !Number.isFinite(lastReloadAt) || now - lastReloadAt > RELOAD_COOLDOWN_MS;
}

/**
 * If the error is a lazy chunk that failed to load, loads `url` from the server instead. At most once every
 * 30 seconds per tab, so a chunk that is really missing can't cause a reload loop.
 * @returns true if the page is being reloaded
 */
export function reloadOnChunkLoadError(error: unknown, url: string): boolean {
    if (typeof window === 'undefined' || !isChunkLoadError(error)) {
        return false;
    }
    try {
        const now = Date.now();
        if (!canReload(Number(sessionStorage.getItem(LAST_RELOAD_KEY) ?? NaN), now)) {
            return false;
        }
        sessionStorage.setItem(LAST_RELOAD_KEY, String(now));
    } catch {
        // No sessionStorage means no way to stop a loop, so leave the error as it is
        return false;
    }
    window.location.assign(url);
    return true;
}
