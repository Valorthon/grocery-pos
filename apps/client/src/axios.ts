import axios, {
    AxiosError,
    isAxiosError,
    type InternalAxiosRequestConfig,
} from 'axios';
import {
    TERMINAL_ID_HEADER,
    WIRE_VERSION,
    WIRE_VERSION_HEADER,
} from '@grocery-pos/contracts';
import { terminalId } from './utils/terminal-id';
import constant from '@/constant';
import { env } from './config/env';
import { clearSessionMarker } from './utils/session-cookie';
import { noteClientOutdated } from './utils/client-outdated';
import {
    noteSessionRenewed,
    sessionRenewal,
    withRefreshLock,
} from './utils/session-renewal';

interface QueuePromise {
    resolve: (refreshed: boolean) => void;
    reject: (reason?: unknown) => void;
}

type SentRequest = InternalAxiosRequestConfig & {
    /** The session renewal this request was last sent under (#696). */
    _renewal?: string | null;
    /** Sent again because another tab had renewed the session. */
    _resent?: boolean;
    /** Sent again after a refresh: a second 401 is final. */
    _retry?: boolean;
};

/** Lets a holder whose refresh times out free the lock before we give up. */
const LOCK_MARGIN_MS = 1000;

/**
 * single-pc (#364): every request names this build's wire version; the API
 * refuses another (or none) with 409 CLIENT_OUTDATED before reading the
 * body. Cloud sends nothing new (its CORS allow-list is unchanged).
 */
const wireHeaders: Record<string, string> =
    env.VITE_APP_ENV === 'single-pc'
        ? { [WIRE_VERSION_HEADER]: String(WIRE_VERSION) }
        : {};

const api = axios.create({
    baseURL: env.VITE_API_URL,
    timeout: env.VITE_API_TIMEOUT,
    headers: {
        Accept: 'application/json',
        ...wireHeaders,
    },
    withCredentials: true,
});

let sessionExpiredHandler: (() => Promise<void>) | undefined;

export function setSessionExpiredHandler(handler: () => Promise<void>): void {
    sessionExpiredHandler = handler;
}

let isSessionDialogShown = false;
let isRefreshing = false;
/** Someone waiting on the refresh in flight needs a new token regardless. */
let refreshRequired = false;
let failedQueue: QueuePromise[] = [];

const processQueue = (error: AxiosError | null, refreshed = true) => {
    failedQueue.forEach((prom) => {
        if (error) {
            prom.reject(error);
        } else {
            prom.resolve(refreshed);
        }
    });

    failedQueue = [];
};

/**
 * A 401 from the auth routes is an answer, not an expired session: a wrong
 * password on login must reach the login form, and logout must not start a
 * refresh. (The refresh call itself goes through bare `axios`, not `api`, so
 * it never reaches this interceptor.)
 */
const AUTH_ENDPOINTS = [constant.login, constant.logout];
export const isAuthEndpoint = (url?: string): boolean => {
    const path = url?.split('?')[0];
    return !!path && AUTH_ENDPOINTS.some((endpoint) => path.endsWith(endpoint));
};

/**
 * Routes that act on (or report) the cashier's shift and so name this
 * browser's terminal (#509). Only these, so other cross-origin reads gain
 * no custom header.
 */
const TERMINAL_ROUTES = /^\/?(shifts|sales|offline)(\/|\?|$)/;

api.interceptors.request.use((config: InternalAxiosRequestConfig) => {
    if (config.url && TERMINAL_ROUTES.test(config.url))
        config.headers[TERMINAL_ID_HEADER] = terminalId();
    (config as SentRequest)._renewal = sessionRenewal();
    if (config.data instanceof FormData) {
        delete config.headers['Content-Type'];
    } else {
        config.headers['Content-Type'] = 'application/json';
    }

    return config;
});

/**
 * Refreshes the session (rotates the refresh token, issues a new access
 * token). Single-flight: while one refresh is in flight, later callers
 * wait for it and share its outcome. Only a 401 from the refresh ends the
 * session (logout, once per lost session); a timeout, network error or
 * 5xx rejects and keeps the user logged in. Used by the 401 interceptor
 * below and after a self-rename, so the access token carries the new
 * username (#106).
 */
export async function refreshSession(): Promise<void> {
    await renewSession();
}

/**
 * `refreshSession`, one tab at a time (#696). `refusedUnder` is the renewal
 * the 401ed request was sent under: when another tab has renewed the
 * session since, nothing is sent and the answer is `false` (the request
 * only has to be sent again). Without it a refresh always goes out.
 */
function renewSession(refusedUnder?: string | null): Promise<boolean> {
    if (isRefreshing) {
        if (refusedUnder === undefined) refreshRequired = true;
        return new Promise<boolean>((resolve, reject) => {
            failedQueue.push({ resolve, reject });
        });
    }
    isRefreshing = true;
    refreshRequired = refusedUnder === undefined;
    return (async () => {
        try {
            const refreshed = await withRefreshLock(
                env.VITE_API_TIMEOUT + LOCK_MARGIN_MS,
                async () => {
                    if (!refreshRequired && sessionRenewal() !== refusedUnder)
                        return false;
                    // Bare axios, so a 401 here cannot recurse into the
                    // interceptor. Bounded like every other call (bare
                    // axios defaults to no timeout, which would park every
                    // queued request forever). Any 2xx is success: axios
                    // rejects anything else.
                    await axios.post(
                        `${env.VITE_API_URL}${constant.refresh}`,
                        {},
                        {
                            withCredentials: true, // Send the refresh cookie
                            timeout: env.VITE_API_TIMEOUT,
                            headers: wireHeaders,
                        },
                    );
                    noteSessionRenewed();
                    return true;
                },
            );
            processQueue(null, refreshed);
            isRefreshing = false;
            if (refreshed) isSessionDialogShown = false;
            return refreshed;
        } catch (refreshError) {
            console.error('Token refresh failed:', refreshError);

            processQueue(refreshError as AxiosError);
            isRefreshing = false;

            // Only a 401 means the session is over. A 5xx or a network
            // error is transient: the server kept the cookies, so keep
            // the user logged in and let the caller fail on its own.
            const sessionOver =
                isAxiosError(refreshError) &&
                refreshError.response?.status === 401;
            if (sessionOver) {
                clearSessionMarker(env.VITE_DOMAIN);

                if (!isSessionDialogShown) {
                    isSessionDialogShown = true;
                    // Shown by logout after it clears the old toasts.
                    // Do not await logout: it may itself need the HTTP client.
                    void Promise.resolve()
                        .then(() => sessionExpiredHandler?.())
                        .catch((error: unknown) =>
                            console.error('Session cleanup failed:', error),
                        );
                }
            }
            throw refreshError;
        }
    })();
}

// RESPONSE interceptor with intelligent refresh token logic.
//
// Replays after a refresh resend `originalRequest` as it was, body
// included. That is safe for `POST /sales`: its body carries the sale's
// idempotency key, so a replay can only return the sale already recorded
// under it, never record a second one. (A 401 also comes from the auth
// guard before the handler runs, so the first attempt was not recorded.)
// Any new non-idempotent POST must carry a key the same way before it can
// go through this path. Queued replays are marked `_retry` too, so each
// request is refreshed for at most once: a second 401 is final. A replay on
// another tab's renewal (#696) comes before that and happens at most once.
api.interceptors.response.use(
    (response) => {
        // A new session, whose end is to be announced again even if other
        // tabs do all its refreshes (#696).
        if (response.config.url === constant.login)
            isSessionDialogShown = false;
        return response;
    },
    async (error: AxiosError) => {
        const originalRequest = error.config as SentRequest;
        // A 401 is the session's answer: every AUTH_* ErrorCode is a 401 on
        // the API (and nothing else is), so the status is the check here.
        // Where a specific reason matters, callers read `apiErrorCode`.
        if (
            error.response?.status === 401 &&
            !originalRequest._retry &&
            !isAuthEndpoint(originalRequest.url)
        ) {
            // One refresh per request: if the replay 401s too, it is
            // rejected instead of refreshing again. A refresh failure
            // rejects with the refresh's own error.
            const refreshed = await renewSession(
                originalRequest._resent ? undefined : originalRequest._renewal,
            );
            if (refreshed || originalRequest._resent)
                originalRequest._retry = true;
            else originalRequest._resent = true;
            return api(originalRequest);
        }

        // A tab older than the upgraded API: ask for a reload (#364).
        noteClientOutdated(error);
        return Promise.reject(error);
    },
);

export default api;
