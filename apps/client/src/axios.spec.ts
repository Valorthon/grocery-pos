import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi,
    type MockInstance,
} from 'vitest';
import axios, {
    AxiosError,
    AxiosHeaders,
    type AxiosAdapter,
    type AxiosResponse,
    type InternalAxiosRequestConfig,
} from 'axios';

import { ErrorCode, TERMINAL_ID_HEADER } from '@grocery-pos/contracts';
import { apiErrorCode } from './utils/api-error';
vi.mock('@/config/env', () => ({
    env: {
        VITE_API_URL: 'http://api.test/v1',
        VITE_API_TIMEOUT: 1000,
        VITE_DOMAIN: '',
    },
}));

const logout = vi.fn<(reason?: string) => Promise<void>>();

vi.mock('./stores/ui', () => ({
    Color: { ERROR: 'error' },
    useUIStore: () => ({ queueMessage: vi.fn() }),
}));

const {
    default: api,
    isAuthEndpoint,
    refreshSession,
    setSessionExpiredHandler,
} = await import('./axios');
setSessionExpiredHandler(() => logout('Please log in to continue'));

function respond(
    config: InternalAxiosRequestConfig,
    status: number,
    data: unknown = {},
): AxiosResponse {
    return {
        status,
        statusText: String(status),
        data,
        headers: new AxiosHeaders(),
        config,
    };
}

/** Rejects like axios does for a non-2xx response. */
function fail(config: InternalAxiosRequestConfig, status: number, data = {}) {
    const response = respond(config, status, data);
    return Promise.reject(
        new AxiosError(
            `Request failed with status code ${status}`,
            AxiosError.ERR_BAD_REQUEST,
            config,
            undefined,
            response,
        ),
    );
}

describe('api 401 handling', () => {
    let refresh: MockInstance<typeof axios.post>;

    beforeEach(() => {
        logout.mockReset();
        refresh = vi.spyOn(axios, 'post');
    });

    afterEach(() => {
        api.defaults.adapter = undefined;
    });

    it('refreshes the session on a 401 and replays the request', async () => {
        let calls = 0;
        api.defaults.adapter = ((config) => {
            calls += 1;
            return calls === 1
                ? fail(config, 401, { error: 'AUTH_002' })
                : Promise.resolve(respond(config, 200, { ok: true }));
        }) as AxiosAdapter;
        refresh.mockResolvedValue({ status: 201 });

        const res = await api.get('/users/profile');

        expect(res.data).toEqual({ ok: true });
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(refresh.mock.calls[0]?.[0]).toBe(
            'http://api.test/v1/auth/refresh',
        );
        expect(calls).toBe(2);
    });

    it('accepts any 2xx from the refresh, not only 201 (#21)', async () => {
        let calls = 0;
        api.defaults.adapter = ((config) => {
            calls += 1;
            return calls === 1
                ? fail(config, 401, { error: 'AUTH_002' })
                : Promise.resolve(respond(config, 200, { ok: true }));
        }) as AxiosAdapter;
        refresh.mockResolvedValue({ status: 200 });

        const res = await api.get('/users/profile');

        expect(res.data).toEqual({ ok: true });
        expect(logout).not.toHaveBeenCalled();
    });

    it('bounds the refresh with the API timeout (#21)', async () => {
        let calls = 0;
        api.defaults.adapter = ((config) => {
            calls += 1;
            return calls === 1
                ? fail(config, 401)
                : Promise.resolve(respond(config, 200));
        }) as AxiosAdapter;
        refresh.mockResolvedValue({ status: 201 });

        await api.get('/users/profile');

        expect(refresh.mock.calls[0]?.[2]).toMatchObject({
            timeout: 1000,
            withCredentials: true,
        });
    });

    it('refreshes once for requests queued behind a refresh; a second 401 is final (#21)', async () => {
        const seen: string[] = [];
        // Every request 401s, before and after the refresh.
        api.defaults.adapter = ((config) => {
            seen.push(config.url ?? '');
            return fail(config, 401, { error: 'AUTH_002' });
        }) as AxiosAdapter;
        refresh.mockImplementation(
            () =>
                new Promise((resolve) =>
                    setTimeout(() => resolve({ status: 201 }), 5),
                ),
        );

        const results = await Promise.allSettled([
            api.get('/users/profile'),
            api.get('/products'),
            api.get('/shifts/current'),
        ]);

        expect(refresh).toHaveBeenCalledTimes(1);
        expect(results.map((r) => r.status)).toEqual([
            'rejected',
            'rejected',
            'rejected',
        ]);
        for (const r of results) {
            expect(
                ((r as PromiseRejectedResult).reason as AxiosError).response
                    ?.status,
            ).toBe(401);
        }
        // Each request went out twice: the original and one replay.
        expect(seen.sort()).toEqual([
            '/products',
            '/products',
            '/shifts/current',
            '/shifts/current',
            '/users/profile',
            '/users/profile',
        ]);
    });

    it('passes a 401 from login straight to the caller without refreshing', async () => {
        api.defaults.adapter = ((config) =>
            fail(config, 401, { error: 'AUTH_001' })) as AxiosAdapter;

        const err = await api
            .post('/auth/login', { username: 'x', password: 'y' })
            .catch((e: unknown) => e);

        expect(refresh).not.toHaveBeenCalled();
        expect(logout).not.toHaveBeenCalled();
        expect((err as AxiosError).response?.status).toBe(401);
        expect(
            (err as AxiosError<{ error: string }>).response?.data.error,
        ).toBe('AUTH_001');
    });

    it('a 403 USER_REAUTH_REQUIRED is not a session expiry: no refresh, no replay, no logout (#310)', async () => {
        let calls = 0;
        api.defaults.adapter = ((config) => {
            calls += 1;
            return fail(config, 403, { error: ErrorCode.USER_REAUTH_REQUIRED });
        }) as AxiosAdapter;

        const err = await api.post('/users', {}).catch((e: unknown) => e);

        expect(calls).toBe(1);
        expect(refresh).not.toHaveBeenCalled();
        expect(logout).not.toHaveBeenCalled();
        expect(apiErrorCode(err)).toBe(ErrorCode.USER_REAUTH_REQUIRED);
    });

    it('does not start a refresh on a 401 from /auth/logout', async () => {
        api.defaults.adapter = ((config) => fail(config, 401)) as AxiosAdapter;

        await expect(api.post('/auth/logout')).rejects.toBeInstanceOf(
            AxiosError,
        );
        expect(refresh).not.toHaveBeenCalled();
    });
});

describe('api when the refresh itself fails', () => {
    const REFRESH_CONFIG = {
        headers: new AxiosHeaders(),
    } as InternalAxiosRequestConfig;

    let refresh: MockInstance<typeof axios.post>;
    let cookieWrites: string[];

    beforeEach(() => {
        logout.mockReset();
        refresh = vi.spyOn(axios, 'post');
        cookieWrites = [];
        vi.spyOn(console, 'error').mockImplementation(() => {});
        Object.defineProperty(document, 'cookie', {
            configurable: true,
            get: () => 'dummy=true',
            set: (value: string) => cookieWrites.push(value),
        });
        // Every protected request 401s, so each one waits on the refresh.
        api.defaults.adapter = ((config) =>
            fail(config, 401, { error: 'AUTH_002' })) as AxiosAdapter;
    });

    afterEach(() => {
        api.defaults.adapter = undefined;
    });

    /** Fires two protected requests while one refresh is in flight. */
    async function twoRequestsDuringRefresh(refreshError: unknown) {
        refresh.mockImplementation(
            () =>
                new Promise((_resolve, reject) =>
                    setTimeout(() => reject(refreshError), 5),
                ),
        );

        const results = await Promise.allSettled([
            api.get('/users/profile'),
            api.get('/products'),
        ]);

        expect(refresh).toHaveBeenCalledTimes(1);
        return results;
    }

    it.each([
        [
            'a 5xx',
            new AxiosError(
                'Request failed with status code 503',
                AxiosError.ERR_BAD_RESPONSE,
                REFRESH_CONFIG,
                undefined,
                respond(REFRESH_CONFIG, 503),
            ),
        ],
        [
            'a network error',
            new AxiosError('Network Error', AxiosError.ERR_NETWORK),
        ],
    ])(
        'keeps the session on %s but rejects every waiting request',
        async (_label, refreshError) => {
            const results = await twoRequestsDuringRefresh(refreshError);

            expect(results.map((r) => r.status)).toEqual([
                'rejected',
                'rejected',
            ]);
            expect(
                results.map(
                    (r) => (r as PromiseRejectedResult).reason as unknown,
                ),
            ).toEqual([refreshError, refreshError]);
            expect(logout).not.toHaveBeenCalled();
            expect(cookieWrites).toEqual([]);
        },
    );

    it('logs out when the refresh answers 401', async () => {
        const refreshError = new AxiosError(
            'Request failed with status code 401',
            AxiosError.ERR_BAD_REQUEST,
            REFRESH_CONFIG,
            undefined,
            respond(REFRESH_CONFIG, 401, { error: 'AUTH_004' }),
        );

        const results = await twoRequestsDuringRefresh(refreshError);

        expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
        expect(logout).toHaveBeenCalledTimes(1);
        // Logout shows it after clearing the old toasts (#18).
        expect(logout).toHaveBeenCalledWith('Please log in to continue');
        expect(cookieWrites).toEqual([
            expect.stringMatching(/^dummy=; expires=Thu, 01 Jan 1970/),
        ]);
    });

    it.each(['throw', 'reject'])(
        'preserves refresh errors when cleanup handlers %s',
        async (mode) => {
            const cleanupError = new Error('navigation failed');
            setSessionExpiredHandler(() => {
                if (mode === 'throw') throw cleanupError;
                return Promise.reject(cleanupError);
            });
            try {
                refresh.mockResolvedValueOnce({ status: 200 });
                await refreshSession();
                refresh.mockClear();
                const refreshError = new AxiosError(
                    'expired',
                    undefined,
                    REFRESH_CONFIG,
                    undefined,
                    respond(REFRESH_CONFIG, 401),
                );
                const results = await twoRequestsDuringRefresh(refreshError);
                expect(results).toEqual([
                    { status: 'rejected', reason: refreshError },
                    { status: 'rejected', reason: refreshError },
                ]);
                await vi.waitFor(() =>
                    expect(console.error).toHaveBeenCalledWith(
                        'Session cleanup failed:',
                        cleanupError,
                    ),
                );
            } finally {
                setSessionExpiredHandler(() =>
                    logout('Please log in to continue'),
                );
            }
        },
    );
});

describe('isAuthEndpoint', () => {
    it('matches only the auth routes, ignoring the query string', () => {
        expect(isAuthEndpoint('/auth/login')).toBe(true);
        expect(isAuthEndpoint('/auth/login?next=/sales')).toBe(true);
        expect(isAuthEndpoint('/auth/logout')).toBe(true);
        expect(isAuthEndpoint('/users/profile')).toBe(false);
        expect(isAuthEndpoint('/users/profile?from=/auth/login')).toBe(false);
        expect(isAuthEndpoint(undefined)).toBe(false);
    });
});

describe('api refresh state machine across requests (issue #30)', () => {
    let refresh: MockInstance<typeof axios.post>;
    let cookieWrites: string[];

    beforeEach(() => {
        logout.mockReset();
        refresh = vi.spyOn(axios, 'post');
        cookieWrites = [];
        vi.spyOn(console, 'error').mockImplementation(() => {});
        Object.defineProperty(document, 'cookie', {
            configurable: true,
            get: () => 'dummy=true',
            set: (value: string) => cookieWrites.push(value),
        });
    });

    afterEach(() => {
        api.defaults.adapter = undefined;
    });

    const expired = (config: InternalAxiosRequestConfig) =>
        fail(config, 401, { error: 'AUTH_002' });

    function refreshAnswers(status: number) {
        refresh.mockImplementation(
            () =>
                new Promise((resolve, reject) =>
                    setTimeout(() => {
                        if (status < 300) {
                            resolve({ status });
                            return;
                        }
                        const config = {
                            headers: new AxiosHeaders(),
                        } as InternalAxiosRequestConfig;
                        reject(
                            new AxiosError(
                                `Request failed with status code ${status}`,
                                AxiosError.ERR_BAD_REQUEST,
                                config,
                                undefined,
                                respond(config, status),
                            ),
                        );
                    }, 5),
                ),
        );
    }

    it('replays every queued request once the single refresh succeeds, POST /sales with its same key', async () => {
        // The replay of a checkout must be the same request: its
        // idempotency key makes a resend return the sale already recorded,
        // never ring up a second one. /products starts the refresh; the
        // checkout's 401 lands 1ms later, while the refresh (5ms) is in
        // flight, so it is replayed from the queue, not by the request
        // that refreshed.
        const bodies: Record<string, string[]> = {};
        api.defaults.adapter = ((config) => {
            const url = config.url ?? '';
            (bodies[url] ??= []).push(String(config.data ?? ''));
            if (bodies[url].length > 1) {
                return Promise.resolve(respond(config, 200, { url }));
            }
            if (url !== '/sales') return expired(config);
            return new Promise((resolve) => setTimeout(resolve, 1)).then(() =>
                expired(config),
            );
        }) as AxiosAdapter;
        refreshAnswers(201);

        const sale = { idempotencyKey: 'k-1', sellDetails: [] };
        const results = await Promise.all([
            api.get('/products'),
            api.post('/sales', sale),
            api.get('/shifts/current'),
        ]);

        expect(refresh).toHaveBeenCalledTimes(1);
        expect(results.map((r) => (r.data as { url: string }).url)).toEqual([
            '/products',
            '/sales',
            '/shifts/current',
        ]);
        expect(bodies['/sales']).toEqual([
            JSON.stringify(sale),
            JSON.stringify(sale),
        ]);
        expect(logout).not.toHaveBeenCalled();
    });

    it('starts a new refresh for a later expiry after a failed one (the lock is released)', async () => {
        api.defaults.adapter = expired as AxiosAdapter;
        refreshAnswers(503);
        await expect(api.get('/products')).rejects.toBeInstanceOf(AxiosError);

        // A stuck `isRefreshing` would queue this forever instead.
        let calls = 0;
        api.defaults.adapter = ((config) =>
            ++calls === 1
                ? expired(config)
                : Promise.resolve(respond(config, 200))) as AxiosAdapter;
        refreshAnswers(200);
        await expect(api.get('/products')).resolves.toMatchObject({
            status: 200,
        });
        expect(refresh).toHaveBeenCalledTimes(2);
    });

    it('logs out once per lost session, and again for a later one', async () => {
        api.defaults.adapter = expired as AxiosAdapter;
        refreshAnswers(401);
        await Promise.allSettled([api.get('/a')]);
        await Promise.allSettled([api.get('/b')]);
        // Both rounds end the same session: one "please log in" only.
        expect(logout).toHaveBeenCalledTimes(1);

        // A successful refresh starts a new session...
        let calls = 0;
        api.defaults.adapter = ((config) =>
            ++calls === 1
                ? expired(config)
                : Promise.resolve(respond(config, 200))) as AxiosAdapter;
        refreshAnswers(200);
        await api.get('/c');

        // ...whose end is announced again.
        api.defaults.adapter = expired as AxiosAdapter;
        refreshAnswers(401);
        await Promise.allSettled([api.get('/d')]);
        expect(logout).toHaveBeenCalledTimes(2);
    });
});

describe('refreshSession (self-rename, #106)', () => {
    let refresh: MockInstance<typeof axios.post>;
    let cookieWrites: string[];

    beforeEach(() => {
        logout.mockReset();
        refresh = vi.spyOn(axios, 'post');
        cookieWrites = [];
        vi.spyOn(console, 'error').mockImplementation(() => {});
        Object.defineProperty(document, 'cookie', {
            configurable: true,
            get: () => 'dummy=true',
            set: (value: string) => cookieWrites.push(value),
        });
    });

    afterEach(() => {
        api.defaults.adapter = undefined;
    });

    function refreshAfter(status: number) {
        refresh.mockImplementation(
            () =>
                new Promise((resolve, reject) =>
                    setTimeout(() => {
                        if (status < 300) {
                            resolve({ status });
                            return;
                        }
                        const config = {
                            headers: new AxiosHeaders(),
                        } as InternalAxiosRequestConfig;
                        reject(
                            new AxiosError(
                                `Request failed with status code ${status}`,
                                AxiosError.ERR_BAD_REQUEST,
                                config,
                                undefined,
                                respond(config, status),
                            ),
                        );
                    }, 5),
                ),
        );
    }

    it('shares one refresh with requests that 401 meanwhile', async () => {
        let calls = 0;
        api.defaults.adapter = ((config) =>
            ++calls === 1
                ? fail(config, 401, { error: 'AUTH_002' })
                : Promise.resolve(respond(config, 200))) as AxiosAdapter;
        refreshAfter(201);

        const [own, request, again] = await Promise.allSettled([
            refreshSession(),
            api.get('/products'),
            refreshSession(),
        ]);

        expect([own.status, request.status, again.status]).toEqual([
            'fulfilled',
            'fulfilled',
            'fulfilled',
        ]);
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(refresh.mock.calls[0]?.[0]).toBe(
            'http://api.test/v1/auth/refresh',
        );
    });

    it('rejects on a 5xx and keeps the session', async () => {
        refreshAfter(503);

        await expect(refreshSession()).rejects.toBeInstanceOf(AxiosError);

        expect(logout).not.toHaveBeenCalled();
        expect(cookieWrites).toEqual([]);
    });

    it('logs out only on a 401', async () => {
        // A successful refresh first: a new session, whose end is shown.
        refreshAfter(200);
        await refreshSession();
        refreshAfter(401);

        await expect(refreshSession()).rejects.toBeInstanceOf(AxiosError);

        expect(logout).toHaveBeenCalledTimes(1);
        expect(logout).toHaveBeenCalledWith('Please log in to continue');
    });
});

describe('terminal id header (#509)', () => {
    async function headersFor(url: string) {
        const adapter = api.defaults.adapter;
        let seen: Record<string, unknown> = {};
        api.defaults.adapter = (config) => {
            seen = { ...config.headers };
            return Promise.resolve({
                data: {},
                status: 200,
                statusText: 'OK',
                headers: {},
                config,
            });
        };
        try {
            await api.get(url);
        } finally {
            api.defaults.adapter = adapter;
        }
        return seen;
    }

    it('names this browser on shift, sales and offline routes only, with one stable id', async () => {
        const { terminalId } = await import('./utils/terminal-id');
        const id = terminalId();
        for (const url of [
            '/shifts/current',
            '/sales?page=1',
            '/offline/lease',
        ])
            expect((await headersFor(url))[TERMINAL_ID_HEADER]).toBe(id);
        expect(
            (await headersFor('/products?page=1'))[TERMINAL_ID_HEADER],
        ).toBeUndefined();
        expect(terminalId()).toBe(id);
    });
});
