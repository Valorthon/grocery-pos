import { newUuid } from './uuid';
import { readStorage, writeStorage } from './storage';

/**
 * Keeps the tabs of one browser from refreshing the session at the same
 * time (#696). They share one refresh cookie, and the server lets it rotate
 * once: a second tab sending the same one more than a moment later (#708)
 * is told 401 and has the shared cookies cleared, which would end the
 * session the first tab just renewed.
 */

/** Changes with every successful refresh, by any tab. Never a secret. */
export const SESSION_RENEWAL_STORAGE_KEY = 'grocery_pos_session_renewal_v1';
export const SESSION_REFRESH_LOCK = 'grocery_pos_session_refresh';

/** Which renewal this browser is on; null before the first (or no storage). */
export const sessionRenewal = (): string | null =>
    readStorage(SESSION_RENEWAL_STORAGE_KEY);

/**
 * Tells the other tabs the session was renewed. If storage fails they
 * refresh once more themselves, in turn, which is harmless.
 */
export const noteSessionRenewed = (): void => {
    writeStorage(SESSION_RENEWAL_STORAGE_KEY, newUuid());
};

/**
 * Runs `refresh` while no other tab runs one. The browser frees the lock
 * when its tab closes, reloads or crashes. A tab that still holds it after
 * `maxWaitMs` is stuck, so `refresh` then runs without it, as it does where
 * the Web Locks API is missing (an insecure origin, an old browser): that
 * relies on the server repeating its answer (#708), but never hangs.
 */
export async function withRefreshLock<T>(
    maxWaitMs: number,
    refresh: () => Promise<T>,
): Promise<T> {
    const locks = (navigator as { locks?: LockManager }).locks;
    if (!locks) return refresh();

    const wait = new AbortController();
    const timer = setTimeout(() => wait.abort(), maxWaitMs);
    let running: Promise<T> | undefined;
    try {
        await locks.request(
            SESSION_REFRESH_LOCK,
            { signal: wait.signal },
            () => {
                clearTimeout(timer);
                running = refresh();
                return running;
            },
        );
    } catch {
        // Waited too long or the browser refused the lock; a failure of
        // `refresh` itself is in `running`.
    } finally {
        clearTimeout(timer);
    }
    return running ?? refresh();
}
