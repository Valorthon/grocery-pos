import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios, {
    AxiosError,
    AxiosHeaders,
    type AxiosResponse,
    type InternalAxiosRequestConfig,
} from 'axios';
import { SESSION_RENEWAL_STORAGE_KEY } from './utils/session-renewal';

/*
 * Several tabs of one browser refreshing at once (#696). Each tab is its
 * own copy of `axios.ts`; localStorage, the Web Lock and the server's one
 * session are shared, as in a browser.
 */

vi.mock('@/config/env', () => ({
    env: {
        VITE_API_URL: 'http://api.test/v1',
        VITE_API_TIMEOUT: 50,
        VITE_DOMAIN: '',
    },
}));

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

/** The one exclusive lock these tests need, granted in order. */
class FakeLocks {
    private tail: Promise<unknown> = Promise.resolve();

    request<T>(
        _name: string,
        { signal }: { signal: AbortSignal },
        run: () => Promise<T>,
    ): Promise<T> {
        let abandoned = false;
        const before = this.tail;
        const result = new Promise<T>((resolve, reject) => {
            signal.addEventListener('abort', () => {
                abandoned = true;
                reject(new DOMException('waited too long', 'AbortError'));
            });
            void before.then(() => {
                if (!abandoned) run().then(resolve, reject);
            });
        });
        this.tail = result.catch(() => undefined);
        return result;
    }

    /** A tab that takes the lock and never lets go. */
    hold(): void {
        this.tail = new Promise(() => {});
    }
}

/** The server and the browser's shared cookies: a refresh token works once. */
const server = {
    live: 1,
    cookie: { jwt: 0, refresh: 1 } as { jwt: number; refresh: number } | null,
    username: 'old name',
    tokenName: '',
    refreshes: 0,
    refreshMs: 5,
    apiMs: 1,
    revoked: false,
};

function answer(
    config: InternalAxiosRequestConfig,
    status: number,
): AxiosResponse {
    return {
        status,
        statusText: String(status),
        data: { name: server.tokenName },
        headers: new AxiosHeaders(),
        config,
    };
}

const refuse = (config: InternalAxiosRequestConfig, status = 401) =>
    new AxiosError(
        `Request failed with status code ${status}`,
        AxiosError.ERR_BAD_REQUEST,
        config,
        undefined,
        answer(config, status),
    );

async function serveRefresh() {
    server.refreshes += 1;
    const sent = server.cookie?.refresh;
    await tick(1);
    const config = {
        headers: new AxiosHeaders(),
    } as InternalAxiosRequestConfig;
    const ok = !server.revoked && sent === server.live;
    if (ok) {
        server.live += 1;
        const cookie = { jwt: server.live, refresh: server.live };
        const name = server.username;
        await tick(server.refreshMs);
        server.cookie = cookie;
        server.tokenName = name;
        return answer(config, 201);
    }
    await tick(server.refreshMs);
    server.cookie = null; // The API clears them with its 401.
    throw refuse(config);
}

async function openTab() {
    vi.resetModules();
    const tab = await import('./axios');
    const expired = vi.fn(() => Promise.resolve());
    tab.setSessionExpiredHandler(expired);
    const sent: string[] = [];
    tab.default.defaults.adapter = async (config) => {
        sent.push(config.url ?? '');
        const jwt = server.cookie?.jwt;
        await tick(server.apiMs);
        if (config.url === '/auth/login') {
            server.live += 1;
            server.revoked = false;
            server.cookie = { jwt: server.live, refresh: server.live };
            return answer(config, 200);
        }
        // An access token outlives the refresh token it came with.
        if (server.revoked || !jwt) throw refuse(config);
        return answer(config, 200);
    };
    return { ...tab, api: tab.default, expired, sent };
}

/** The access token lapses; the refresh token is still good. */
const expireToken = () => {
    if (server.cookie) server.cookie.jwt = 0;
};

let locks: FakeLocks;

beforeEach(() => {
    localStorage.clear();
    Object.assign(server, {
        live: 1,
        cookie: { jwt: 0, refresh: 1 },
        username: 'old name',
        tokenName: 'old name',
        refreshes: 0,
        refreshMs: 5,
        apiMs: 1,
        revoked: false,
    });
    locks = new FakeLocks();
    Object.defineProperty(navigator, 'locks', {
        configurable: true,
        value: locks,
    });
    vi.spyOn(axios, 'post').mockImplementation(serveRefresh as never);
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    Reflect.deleteProperty(navigator, 'locks');
});

describe('two tabs refreshing at the same moment (#696)', () => {
    it('refreshes once; both keep the session and replay every request', async () => {
        const [a, b] = [await openTab(), await openTab()];

        const results = await Promise.all([
            a.api.get('/shifts/current'),
            a.api.get('/products'),
            b.api.get('/sales'),
            b.api.post('/sales', { idempotencyKey: 'k-1' }),
        ]);

        expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
        expect(server.refreshes).toBe(1);
        expect(a.expired).not.toHaveBeenCalled();
        expect(b.expired).not.toHaveBeenCalled();
        expect(results[3].config.data).toBe('{"idempotencyKey":"k-1"}');
    });

    it('still refreshes at each later expiry, whichever tab is first', async () => {
        const [a, b] = [await openTab(), await openTab()];
        for (const [first, second] of [
            [a, b],
            [b, a],
            [a, b],
        ]) {
            expireToken();
            await first.api.get('/products');
            await second.api.get('/sales');
        }
        expect(server.refreshes).toBe(3);
    });

    it('takes turns when storage throws, without losing the session', async () => {
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new Error('denied');
        });
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
            throw new Error('denied');
        });
        const [a, b] = [await openTab(), await openTab()];

        await Promise.all([a.api.get('/products'), b.api.get('/sales')]);

        expect(server.refreshes).toBe(2);
        expect(a.expired).not.toHaveBeenCalled();
        expect(b.expired).not.toHaveBeenCalled();
    });

    it('lets the next tab refresh when the first one fails', async () => {
        const [a, b] = [await openTab(), await openTab()];
        vi.mocked(axios.post).mockRejectedValueOnce(
            new AxiosError('Network Error', AxiosError.ERR_NETWORK),
        );

        const [first, second] = await Promise.allSettled([
            a.api.get('/products'),
            b.api.get('/sales'),
        ]);

        expect([first.status, second.status]).toEqual([
            'rejected',
            'fulfilled',
        ]);
        expect(a.expired).not.toHaveBeenCalled();
        expect(b.expired).not.toHaveBeenCalled();
    });

    it('sends every tab to Login when the session was revoked, once and without looping', async () => {
        const [a, b] = [await openTab(), await openTab()];
        server.revoked = true;

        const results = await Promise.allSettled([
            a.api.get('/products'),
            a.api.get('/shifts/current'),
            b.api.get('/sales'),
        ]);
        await tick(5);

        expect(results.map((r) => r.status)).toEqual([
            'rejected',
            'rejected',
            'rejected',
        ]);
        expect(a.expired).toHaveBeenCalledTimes(1);
        expect(b.expired).toHaveBeenCalledTimes(1);
        expect(server.refreshes).toBe(2);
        expect(b.sent).toEqual(['/sales']);
    });

    it('sends a tab to Login when the session ends right after the other tab renewed it', async () => {
        const [a, b] = [await openTab(), await openTab()];
        // b's request goes out before a's renewal; then a logs out.
        server.apiMs = 10;
        const waiting = b.api.get('/sales').catch((e: unknown) => e);
        await tick(2);
        localStorage.setItem(SESSION_RENEWAL_STORAGE_KEY, 'renewed by a');
        server.revoked = true;
        server.cookie = null;

        expect(await waiting).toMatchObject({ response: { status: 401 } });
        await tick(5);

        // Sent again on a's renewal, refused, refreshed once: over.
        expect(b.sent).toEqual(['/sales', '/sales']);
        expect(server.refreshes).toBe(1);
        expect(b.expired).toHaveBeenCalledTimes(1);
        expect(a.expired).not.toHaveBeenCalled();
    });

    it('announces the end of a session this tab logged in to but never refreshed', async () => {
        const b = await openTab();
        server.revoked = true;
        await b.api.get('/sales').catch(() => undefined);
        await tick(5);
        expect(b.expired).toHaveBeenCalledTimes(1);

        await b.api.post('/auth/login', {});
        await b.api.get('/sales');
        server.revoked = true;
        await b.api.get('/sales').catch(() => undefined);
        await tick(5);

        expect(b.expired).toHaveBeenCalledTimes(2);
    });

    it('a self-rename always gets a new token, even joining a request that needs none (#106)', async () => {
        const b = await openTab();
        // b's request goes out, then another tab renews the session.
        server.apiMs = 10;
        const request = b.api.get('/sales');
        await tick(2);
        server.live += 1;
        server.cookie = { jwt: server.live, refresh: server.live };
        localStorage.setItem(SESSION_RENEWAL_STORAGE_KEY, 'renewed by a');
        locks.hold(); // Keeps b's request waiting while the rename joins it.
        await tick(10);
        server.username = 'new name';

        await Promise.all([b.refreshSession(), request]);

        expect(server.refreshes).toBe(1);
        expect((await b.api.get('/users/profile')).data).toEqual({
            name: 'new name',
        });
        expect(b.expired).not.toHaveBeenCalled();
    });
});

describe('when the lock cannot be had (#696)', () => {
    it('refreshes anyway once a stuck tab has held it too long', async () => {
        locks.hold();
        const b = await openTab();
        const start = Date.now();

        expect((await b.api.get('/sales')).status).toBe(200);

        expect(Date.now() - start).toBeGreaterThanOrEqual(1000);
        expect(server.refreshes).toBe(1);
        expect(b.expired).not.toHaveBeenCalled();
    });

    it.each([
        ['is missing', undefined],
        [
            'refuses',
            {
                request: () =>
                    Promise.reject(new DOMException('no', 'SecurityError')),
            },
        ],
    ])('refreshes without it where the Locks API %s', async (_label, value) => {
        Object.defineProperty(navigator, 'locks', {
            configurable: true,
            value,
        });
        const b = await openTab();

        expect((await b.api.get('/sales')).status).toBe(200);
        expect(server.refreshes).toBe(1);

        server.revoked = true;
        await b.api.get('/sales').catch(() => undefined);
        await tick(5);
        expect(server.refreshes).toBe(2);
        expect(b.expired).toHaveBeenCalledTimes(1);
    });
});
