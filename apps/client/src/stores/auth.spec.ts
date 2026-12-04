import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { Role, ShiftStatus } from '@grocery-pos/contracts';
import { AxiosError, type AxiosResponse } from 'axios';

vi.mock('@/axios', () => ({
    default: { post: vi.fn(), get: vi.fn() },
    refreshSession: vi.fn(),
}));

/** The API marks sessions with a readable `dummy` cookie alongside httpOnly ones. */
function setDummyCookie(present: boolean) {
    setCookies(present ? 'dummy=true' : '');
}

function setCookies(cookies: string) {
    Object.defineProperty(document, 'cookie', {
        configurable: true,
        get: () => cookies,
    });
}

async function loadStore() {
    vi.resetModules();
    const { useAuthStore } = await import('./auth');
    return useAuthStore();
}

describe('auth store', () => {
    beforeEach(() => {
        localStorage.clear();
        setActivePinia(createPinia());
        setDummyCookie(false);
    });

    it('rehydrates the user from localStorage', async () => {
        localStorage.setItem(
            'user',
            JSON.stringify({ username: 'admin', roles: [Role.Admin] }),
        );

        const store = await loadStore();

        expect(store.user).toEqual({ username: 'admin', roles: [Role.Admin] });
    });

    it("tolerates the literal string 'undefined' in storage", async () => {
        // A previous bug wrote the string "undefined"; JSON.parse would throw
        // and take the whole app down at store creation.
        localStorage.setItem('user', 'undefined');

        const store = await loadStore();

        expect(store.user).toBeNull();
    });

    it.each([
        '{',
        'null',
        '42',
        '[]',
        '{}',
        JSON.stringify({ username: '', roles: [] }),
        JSON.stringify({ username: 'ana', roles: 'ADMIN' }),
        JSON.stringify({ username: 'ana', roles: ['UNKNOWN'] }),
        JSON.stringify({ username: 'ana', roles: [], userId: 42 }),
        JSON.stringify({ username: 'ana', roles: [], userId: '' }),
        JSON.stringify({
            username: 'ana',
            roles: [],
            mustChangePassword: false,
        }),
    ])('ignores invalid cached user %s', async (json) => {
        localStorage.setItem('user', json);
        expect((await loadStore()).user).toBeNull();
    });

    it('restores recognized fields only, including the password-change flag', async () => {
        const user = {
            username: 'ana',
            roles: [Role.Seller],
            userId: 'u-ana',
            mustChangePassword: true,
        };
        localStorage.setItem(
            'user',
            JSON.stringify({ ...user, extra: 'ignored' }),
        );
        expect((await loadStore()).user).toEqual(user);
    });

    it('starts with no cached user when storage reads throw', async () => {
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
            throw new Error('denied');
        });
        expect((await loadStore()).user).toBeNull();
    });

    it('keeps a fetched profile and renamed user when cache writes throw', async () => {
        const store = await loadStore();
        const api = (await import('@/axios')).default;
        const user = { username: 'ana', userId: 'u-ana', roles: [Role.Seller] };
        vi.mocked(api.get).mockResolvedValue({ data: user });
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new Error('full');
        });
        await expect(store.fetchMe()).resolves.toEqual(user);
        expect(store.user).toEqual(user);
        const { useCartStore } = await import('./cart');
        expect(useCartStore().owner).toBe('u-ana');
        expect(() => store.setUsername('ann')).not.toThrow();
        expect(store.user?.username).toBe('ann');
    });

    it('finishes logout cleanup and navigation when removal throws', async () => {
        localStorage.setItem(
            'user',
            JSON.stringify({
                username: 'ana',
                userId: 'u-ana',
                roles: [Role.Seller],
            }),
        );
        const store = await loadStore();
        const { useCartStore } = await import('./cart');
        const { useShiftStore } = await import('./shift');
        const { useOfflineStore } = await import('./offline');
        const { useSettingsStore } = await import('./settings');
        const { useUIStore } = await import('./ui');
        const { default: router } = await import('@/router');
        const cart = useCartStore();
        cart.add({ product: 'p1', EAN: '1', name: 'milk', unitPrice: 100 });
        cart.lock();
        useSettingsStore().setOwner('u-ana');
        useShiftStore().shiftOutOpen = true;
        useOfflineStore().pendingOpen = true;
        vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
            throw new Error('denied');
        });
        await store.logout('Please log in to continue');
        expect(store.user).toBeNull();
        expect(useSettingsStore().owner).toBeUndefined();
        expect(cart.items).toEqual([]);
        expect(cart.owner).toBeNull();
        expect(cart.locked).toBe(false);
        expect(useShiftStore().shiftOutOpen).toBe(false);
        expect(useOfflineStore().pendingOpen).toBe(false);
        expect(useUIStore().toasts.map((t) => t.lines)).toEqual([
            ['Please log in to continue'],
        ]);
        expect(router.currentRoute.value.name).toBe('Login');
    });

    it('is not authenticated with a stored user but no session cookie', async () => {
        localStorage.setItem(
            'user',
            JSON.stringify({ username: 'seller', roles: [Role.Seller] }),
        );

        const store = await loadStore();

        expect(store.isAuthenticated).toBe(false);
    });

    it('is authenticated with both a stored user and the session cookie', async () => {
        localStorage.setItem(
            'user',
            JSON.stringify({ username: 'seller', roles: [Role.Seller] }),
        );
        setDummyCookie(true);

        const store = await loadStore();

        expect(store.isAuthenticated).toBe(true);
    });

    it('is not authenticated with the cookie but no user', async () => {
        setDummyCookie(true);

        const store = await loadStore();

        expect(store.isAuthenticated).toBe(false);
    });

    it.each([
        ['a longer name', 'dummy_analytics=1'],
        ['a cleared marker', 'dummy='],
        ['the name as a value', 'theme=dummy'],
    ])(
        'is not authenticated by %s: the marker must match exactly (#21)',
        async (_label, cookies) => {
            localStorage.setItem(
                'user',
                JSON.stringify({ username: 'seller', roles: [Role.Seller] }),
            );
            setCookies(cookies);

            const store = await loadStore();

            expect(store.isAuthenticated).toBe(false);
        },
    );

    it('finds the marker among other cookies', async () => {
        localStorage.setItem(
            'user',
            JSON.stringify({ username: 'seller', roles: [Role.Seller] }),
        );
        setCookies('dummy_analytics=1; theme=dark; dummy=true');

        const store = await loadStore();

        expect(store.isAuthenticated).toBe(true);
    });

    // NOTE: isAuthenticated is a computed that reads document.cookie, which is
    // not a reactive source. It therefore only re-evaluates when `user` changes,
    // not when the cookie itself expires or is cleared. Each case above uses a
    // freshly created store so it observes the real initial evaluation.
    it('does not observe a cookie change on its own', async () => {
        localStorage.setItem(
            'user',
            JSON.stringify({ username: 'seller', roles: [Role.Seller] }),
        );

        const store = await loadStore();
        expect(store.isAuthenticated).toBe(false);

        setDummyCookie(true);

        expect(store.isAuthenticated).toBe(false);
    });

    describe('setUsername (self-rename, #106)', () => {
        it('renames the user in memory and in storage, keeping the rest', async () => {
            const cached = {
                userId: 'm1',
                username: 'boss',
                roles: [Role.UserManager],
            };
            localStorage.setItem('user', JSON.stringify(cached));
            const store = await loadStore();

            store.setUsername('chief');

            expect(store.user).toEqual({ ...cached, username: 'chief' });
            expect(JSON.parse(localStorage.getItem('user')!)).toEqual({
                ...cached,
                username: 'chief',
            });
        });

        it('does nothing without a user', async () => {
            const store = await loadStore();

            store.setUsername('chief');

            expect(store.user).toBeNull();
            expect(localStorage.getItem('user')).toBeNull();
        });
    });

    describe('renameSelf (#106)', () => {
        const cached = {
            userId: 'm1',
            username: 'boss',
            roles: [Role.UserManager],
        };

        async function setup() {
            localStorage.setItem('user', JSON.stringify(cached));
            const axiosModule = await import('@/axios');
            const refresh = vi.mocked(axiosModule.refreshSession);
            const get = vi.mocked(axiosModule.default.get);
            refresh.mockReset();
            get.mockReset();
            return { refresh, get, store: await loadStore() };
        }

        it('shows the name at once, then refreshes the token and re-reads the profile', async () => {
            const { refresh, get, store } = await setup();
            let finishRefresh!: () => void;
            refresh.mockReturnValue(
                new Promise<void>((resolve) => (finishRefresh = resolve)),
            );
            get.mockResolvedValue({ data: { ...cached, username: 'chief' } });

            const done = store.renameSelf('chief');
            expect(store.user?.username).toBe('chief');
            expect(get).not.toHaveBeenCalled();

            finishRefresh();
            await done;

            expect(refresh).toHaveBeenCalledTimes(1);
            expect(get).toHaveBeenCalledWith('/users/profile');
            expect(store.user).toEqual({ ...cached, username: 'chief' });
            expect(JSON.parse(localStorage.getItem('user')!)).toEqual({
                ...cached,
                username: 'chief',
            });
        });

        it('keeps the new name when the refresh fails, and stays logged in', async () => {
            const { refresh, get, store } = await setup();
            refresh.mockRejectedValue(new Error('timeout'));

            await expect(store.renameSelf('chief')).resolves.toBeUndefined();

            expect(get).not.toHaveBeenCalled();
            expect(store.user).toEqual({ ...cached, username: 'chief' });
        });

        it('keeps the new name when the profile read fails (not a 401)', async () => {
            const { refresh, get, store } = await setup();
            refresh.mockResolvedValue();
            get.mockRejectedValue(new Error('network down'));

            await store.renameSelf('chief');

            expect(store.user).toEqual({ ...cached, username: 'chief' });
        });
    });

    describe('roles', () => {
        it('reports only the roles the user actually holds', async () => {
            localStorage.setItem(
                'user',
                JSON.stringify({ username: 'seller', roles: [Role.Seller] }),
            );

            const store = await loadStore();

            expect(store.hasRole(Role.Seller)).toBe(true);
            expect(store.hasRole(Role.UserManager)).toBe(false);
            expect(store.isAdmin).toBe(false);
        });

        it('does not treat a role as held when there is no user', async () => {
            const store = await loadStore();

            expect(store.hasRole(Role.Admin)).toBe(false);
            expect(store.isAdmin).toBe(false);
        });

        it('recognises an admin', async () => {
            localStorage.setItem(
                'user',
                JSON.stringify({ username: 'admin', roles: [Role.Admin] }),
            );

            const store = await loadStore();

            expect(store.isAdmin).toBe(true);
        });
    });

    it('clears user state on logout even when the request fails', async () => {
        localStorage.setItem(
            'user',
            JSON.stringify({ username: 'admin', roles: [Role.Admin] }),
        );
        const api = (await import('@/axios')).default;
        vi.mocked(api.post).mockRejectedValue(new Error('network down'));

        const store = await loadStore();
        await store.logout();

        expect(store.user).toBeNull();
        expect(localStorage.getItem('user')).toBeNull();
    });

    it('resets the shift and the cart on logout, so the next cashier inherits neither (#2)', async () => {
        localStorage.setItem(
            'user',
            JSON.stringify({ username: 'ana', roles: [Role.Seller] }),
        );
        const api = (await import('@/axios')).default;
        vi.mocked(api.post).mockResolvedValue({});

        const store = await loadStore();
        const { useCartStore } = await import('./cart');
        const { useShiftStore } = await import('./shift');
        const cart = useCartStore();
        const shift = useShiftStore();
        cart.add({ product: 'p1', EAN: '1', name: 'milk', unitPrice: 9500 });
        // Even a cart locked mid-checkout is emptied.
        cart.lock();
        shift.activeShift = {
            _id: 's1',
            status: ShiftStatus.OPEN,
            cashierName: 'ana',
            terminal: 'Lane #1',
            openedAt: '2026-09-25T00:00:00.000Z',
            openingFloat: 100_000,
            movements: [],
            onThisTerminal: true,
        };
        shift.loaded = true;
        shift.shiftOutOpen = true;

        await store.logout();

        expect(cart.items).toEqual([]);
        expect(cart.locked).toBe(false);
        expect(shift.activeShift).toBeNull();
        expect(shift.loaded).toBe(false);
        expect(shift.shiftOutOpen).toBe(false);
        expect(shift.zRead).toBeNull();
    });

    describe('toasts across sessions (#18)', () => {
        it('clears the last session’s toasts on logout, then shows the reason', async () => {
            const api = (await import('@/axios')).default;
            vi.mocked(api.post).mockResolvedValue({});
            const store = await loadStore();
            const { Color, useUIStore } = await import('./ui');
            const ui = useUIStore();
            ui.queueMessage(Color.ERROR, 'Sale failed');

            await store.logout('Please log in to continue');

            expect(ui.toasts.map((t) => t.lines)).toEqual([
                ['Please log in to continue'],
            ]);
            expect(ui.toasts[0].color).toBe(Color.ERROR);
        });

        it('shows a notice in the colour given, e.g. a password change (#88)', async () => {
            const api = (await import('@/axios')).default;
            vi.mocked(api.post).mockResolvedValue({});
            const store = await loadStore();
            const { Color, useUIStore } = await import('./ui');
            const ui = useUIStore();
            ui.queueMessage(Color.ERROR, 'Sale failed');

            await store.logout('Password changed', Color.SUCCESS);

            expect(ui.toasts.map((t) => [t.color, t.lines])).toEqual([
                [Color.SUCCESS, ['Password changed']],
            ]);
        });

        it('leaves nothing after a plain logout', async () => {
            const api = (await import('@/axios')).default;
            vi.mocked(api.post).mockResolvedValue({});
            const store = await loadStore();
            const { Color, useUIStore } = await import('./ui');
            const ui = useUIStore();
            ui.queueMessage(Color.ERROR, 'Sale failed');

            await store.logout();

            expect(ui.toasts).toEqual([]);
        });

        it('clears the login prompt once signed in', async () => {
            const api = (await import('@/axios')).default;
            vi.mocked(api.post).mockResolvedValue({ data: {} });
            vi.mocked(api.get).mockResolvedValue({
                data: { username: 'ana', roles: [Role.Seller] },
            });
            const store = await loadStore();
            const { Color, useUIStore } = await import('./ui');
            const ui = useUIStore();
            ui.queueMessage(Color.ERROR, 'Please log in to continue');

            await store.login('ana', 'long-enough-1');

            expect(ui.toasts).toEqual([]);
        });

        it('keeps the toasts when the login fails', async () => {
            const api = (await import('@/axios')).default;
            vi.mocked(api.post).mockRejectedValue(new Error('401'));
            const store = await loadStore();
            const { Color, useUIStore } = await import('./ui');
            const ui = useUIStore();
            ui.queueMessage(Color.ERROR, 'Please log in to continue');

            await expect(store.login('ana', 'wrong-pass')).rejects.toThrow();

            expect(ui.toasts).toHaveLength(1);
        });
    });

    describe('initSession (roles freshness, #12)', () => {
        const staleAdmin = { username: 'admin', roles: [Role.Admin] };

        function httpError(status: number) {
            return new AxiosError(
                'failed',
                'ERR_BAD_REQUEST',
                undefined,
                null,
                {
                    status,
                } as AxiosResponse,
            );
        }

        async function setup(profile: () => Promise<unknown>) {
            localStorage.setItem('user', JSON.stringify(staleAdmin));
            const api = (await import('@/axios')).default;
            vi.mocked(api.get).mockImplementation(profile as never);
            const store = await loadStore();
            return { api, store };
        }

        it('re-reads the user from the server when a session exists', async () => {
            setDummyCookie(true);
            const { api, store } = await setup(async () => ({
                data: { username: 'admin', roles: [Role.Seller] },
            }));

            await store.initSession();

            expect(api.get).toHaveBeenCalledWith('/users/profile');
            expect(store.isAdmin).toBe(false);
            expect(store.hasRole(Role.Seller)).toBe(true);
            expect(JSON.parse(localStorage.getItem('user')!)).toEqual({
                username: 'admin',
                roles: [Role.Seller],
            });
        });

        it('fetches only once per page load', async () => {
            setDummyCookie(true);
            const { api, store } = await setup(async () => ({
                data: staleAdmin,
            }));

            await Promise.all([store.initSession(), store.initSession()]);
            await store.initSession();

            expect(api.get).toHaveBeenCalledTimes(1);
        });

        it('does nothing without a session cookie', async () => {
            const { api, store } = await setup(async () => ({ data: {} }));

            await store.initSession();

            expect(api.get).not.toHaveBeenCalled();
        });

        it('drops the user on a 401 (session over) and still resolves', async () => {
            setDummyCookie(true);
            const { store } = await setup(() => Promise.reject(httpError(401)));

            await expect(store.initSession()).resolves.toBeUndefined();

            expect(store.user).toBeNull();
            expect(store.isAuthenticated).toBe(false);
            expect(localStorage.getItem('user')).toBeNull();
        });

        it('keeps the cached user when the server is unreachable', async () => {
            setDummyCookie(true);
            const { store } = await setup(() => Promise.reject(httpError(503)));

            await store.initSession();

            expect(store.user).toEqual(staleAdmin);
        });
    });
    describe('the saved basket (#23)', () => {
        const ANA = { userId: 'u-ana', username: 'ana', roles: [Role.Seller] };
        const BASKET = JSON.stringify({
            version: 1,
            items: [
                {
                    product: 'p1',
                    EAN: '2000000000015',
                    name: 'milk',
                    unitPrice: 9500,
                    quantity: 2,
                },
            ],
            discount: null,
        });

        it('comes back for the same cashier after a refresh', async () => {
            localStorage.setItem('user', JSON.stringify(ANA));
            localStorage.setItem('grocery_pos_cart_v1:u-ana', BASKET);

            await loadStore();
            const { useCartStore } = await import('./cart');
            expect(useCartStore().items.map((i) => i.name)).toEqual(['milk']);
        });

        it('is not shown to another cashier who signs in', async () => {
            // Ana was the last cashier here: her user is still cached.
            localStorage.setItem('user', JSON.stringify(ANA));
            localStorage.setItem('grocery_pos_cart_v1:u-ana', BASKET);
            const api = (await import('@/axios')).default;
            vi.mocked(api.post).mockResolvedValue({ data: {} });
            vi.mocked(api.get).mockResolvedValue({
                data: {
                    userId: 'u-ben',
                    username: 'ben',
                    roles: [Role.Seller],
                },
            });

            const store = await loadStore();
            const { useCartStore } = await import('./cart');
            expect(useCartStore().owner).toBe('u-ana');

            await store.login('ben', 'password1');
            expect(useCartStore().owner).toBe('u-ben');
            expect(useCartStore().items).toEqual([]);
            expect(
                localStorage.getItem('grocery_pos_cart_v1:u-ben'),
            ).toBeNull();
        });

        it.each(['forced', 'requested'] as const)(
            'keeps a parked ticket for the same cashier across a %s logout and login, never for another (#540)',
            async (kind) => {
                localStorage.setItem('user', JSON.stringify(ANA));
                setDummyCookie(true);
                const api = (await import('@/axios')).default;
                // The server ends the session cookie on logout.
                vi.mocked(api.post).mockImplementation((url: string) => {
                    if (url === '/auth/logout') setDummyCookie(false);
                    return Promise.resolve({ data: {} });
                });
                vi.mocked(api.get).mockResolvedValue({ data: ANA });
                const store = await loadStore();
                const { useCartStore } = await import('./cart');
                const cart = useCartStore();
                cart.add({
                    product: 'p1',
                    EAN: '2000000000015',
                    name: 'milk',
                    unitPrice: 9500,
                });
                cart.park('Customer A', 's1');
                expect(cart.parked).toHaveLength(1);

                if (kind === 'forced') await store.logout();
                else expect(await store.requestLogout()).toBe(true);
                expect(cart.owner).toBeNull();
                expect(cart.parked).toEqual([]);
                expect(
                    localStorage.getItem('grocery_pos_cart_v1:u-ana'),
                ).not.toBeNull();

                // Another cashier logs in at this browser: nothing of Ana's.
                setDummyCookie(true);
                vi.mocked(api.get).mockResolvedValue({
                    data: {
                        userId: 'u-ben',
                        username: 'ben',
                        roles: [Role.Seller],
                    },
                });
                await store.login('ben', 'password1');
                expect(cart.parked).toEqual([]);
                await store.logout();

                // Ana again, in the same browser: her parked ticket is back.
                vi.mocked(api.get).mockResolvedValue({ data: ANA });
                await store.login('ana', 'password1');
                expect(cart.owner).toBe('u-ana');
                expect(cart.parked.map((t) => t.label)).toEqual(['Customer A']);
            },
        );

        it('is removed on logout', async () => {
            localStorage.setItem('user', JSON.stringify(ANA));
            localStorage.setItem('grocery_pos_cart_v1:u-ana', BASKET);
            const api = (await import('@/axios')).default;
            vi.mocked(api.post).mockResolvedValue({});

            const store = await loadStore();
            await store.logout();

            expect(
                localStorage.getItem('grocery_pos_cart_v1:u-ana'),
            ).toBeNull();
        });

        it('is removed when the profile says the session is over (401 at start-up)', async () => {
            localStorage.setItem('user', JSON.stringify(ANA));
            localStorage.setItem('grocery_pos_cart_v1:u-ana', BASKET);
            setDummyCookie(true);
            const api = (await import('@/axios')).default;
            vi.mocked(api.get).mockRejectedValue(
                new AxiosError(
                    'Unauthorized',
                    'ERR_BAD_REQUEST',
                    undefined,
                    null,
                    {
                        status: 401,
                    } as AxiosResponse,
                ),
            );

            const store = await loadStore();
            await store.initSession();

            expect(store.user).toBeNull();
            expect(
                localStorage.getItem('grocery_pos_cart_v1:u-ana'),
            ).toBeNull();
            const { useCartStore } = await import('./cart');
            expect(useCartStore().items).toEqual([]);
        });

        it('is removed when the session expired while the app was closed (no cookie)', async () => {
            localStorage.setItem('user', JSON.stringify(ANA));
            localStorage.setItem('grocery_pos_cart_v1:u-ana', BASKET);
            setDummyCookie(false);
            const api = (await import('@/axios')).default;

            const store = await loadStore();
            await store.initSession();

            expect(api.get).not.toHaveBeenCalled();
            expect(store.user).toBeNull();
            expect(localStorage.getItem('user')).toBeNull();
            expect(
                localStorage.getItem('grocery_pos_cart_v1:u-ana'),
            ).toBeNull();
        });

        it('is kept when the profile check fails for another reason (offline)', async () => {
            localStorage.setItem('user', JSON.stringify(ANA));
            localStorage.setItem('grocery_pos_cart_v1:u-ana', BASKET);
            setDummyCookie(true);
            const api = (await import('@/axios')).default;
            vi.mocked(api.get).mockRejectedValue(new Error('Network Error'));

            const store = await loadStore();
            await store.initSession();

            expect(store.user).not.toBeNull();
            expect(
                localStorage.getItem('grocery_pos_cart_v1:u-ana'),
            ).not.toBeNull();
        });
    });
});
