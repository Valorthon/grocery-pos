import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import axios, {
    AxiosError,
    AxiosHeaders,
    type InternalAxiosRequestConfig,
} from 'axios';
import { Role } from '@grocery-pos/contracts';

vi.mock('@/config/env', () => ({
    env: {
        VITE_API_URL: 'http://api.test/v1',
        VITE_API_TIMEOUT: 1000,
        VITE_DOMAIN: '',
    },
}));
const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('@/router', () => ({ default: router }));

describe('real HTTP/auth session-expiry integration', () => {
    beforeEach(() => {
        vi.resetModules();
        localStorage.clear();
        setActivePinia(createPinia());
        Object.defineProperty(document, 'cookie', {
            configurable: true,
            writable: true,
            value: 'dummy=true',
        });
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    it.each([200, 401, 503, 'network'] as const)(
        'handles concurrent requests when refresh returns %s',
        async (outcome) => {
            localStorage.setItem(
                'user',
                JSON.stringify({
                    username: 'ana',
                    userId: 'u-ana',
                    roles: [Role.Seller],
                }),
            );
            const { default: api, setSessionExpiredHandler } =
                await import('./axios');
            const { useAuthStore } = await import('./stores/auth');
            const { useCartStore } = await import('./stores/cart');
            const { useShiftStore } = await import('./stores/shift');
            const { useOfflineStore } = await import('./stores/offline');
            const { useSettingsStore } = await import('./stores/settings');
            const { useUIStore } = await import('./stores/ui');
            const auth = useAuthStore();
            const cart = useCartStore();
            cart.add({ product: 'p1', EAN: '1', name: 'milk', unitPrice: 100 });
            useShiftStore().shiftOutOpen = true;
            useOfflineStore().pendingOpen = true;
            useSettingsStore().setOwner('u-ana');
            const expired = vi.fn(() =>
                auth.logout('Please log in to continue'),
            );
            setSessionExpiredHandler(expired);
            const response = (
                config: InternalAxiosRequestConfig,
                status: number,
            ) => ({
                config,
                status,
                statusText: String(status),
                data: {},
                headers: {},
            });
            const failure = (
                config: InternalAxiosRequestConfig,
                status: number,
            ) =>
                new AxiosError(
                    'refused',
                    undefined,
                    config,
                    undefined,
                    response(config, status),
                );
            let finishRefresh!: () => void;
            const refresh = vi.spyOn(axios, 'post').mockImplementation(
                (_url, _data, config) =>
                    new Promise((resolve, reject) => {
                        finishRefresh = () => {
                            const request = {
                                ...config,
                                headers: new AxiosHeaders(),
                            } as InternalAxiosRequestConfig;
                            if (outcome === 200)
                                resolve(response(request, 200));
                            else
                                reject(
                                    outcome === 'network'
                                        ? new AxiosError(
                                              'network',
                                              AxiosError.ERR_NETWORK,
                                          )
                                        : failure(request, outcome),
                                );
                        };
                    }),
            );
            const calls: Record<string, number> = {};
            api.defaults.adapter = async (config) => {
                const url = config.url!;
                calls[url] = (calls[url] ?? 0) + 1;
                if (url === '/auth/logout' || calls[url] > 1)
                    return response(config, 200);
                throw failure(config, 401);
            };
            if (outcome === 401)
                vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(
                    () => {
                        throw new Error('denied');
                    },
                );
            const resultsPending = Promise.allSettled([
                api.get('/products'),
                api.get('/categories'),
            ]);
            await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
            // Let both response interceptors join the in-flight refresh.
            await new Promise((resolve) => setTimeout(resolve, 0));
            finishRefresh();
            const results = await resultsPending;
            expect(refresh).toHaveBeenCalledTimes(1);
            expect(results.map((r) => r.status)).toEqual(
                outcome === 200
                    ? ['fulfilled', 'fulfilled']
                    : ['rejected', 'rejected'],
            );
            if (outcome === 401) {
                await vi.waitFor(() =>
                    expect(router.push).toHaveBeenCalledWith({ name: 'Login' }),
                );
                expect(expired).toHaveBeenCalledTimes(1);
                expect(calls['/auth/logout']).toBe(1);
                expect(auth.user).toBeNull();
                expect(cart.items).toEqual([]);
                expect(cart.owner).toBeNull();
                expect(useShiftStore().shiftOutOpen).toBe(false);
                expect(useOfflineStore().pendingOpen).toBe(false);
                expect(useSettingsStore().owner).toBeUndefined();
                expect(useUIStore().toasts.map((t) => t.lines)).toEqual([
                    ['Please log in to continue'],
                ]);
            } else {
                expect(expired).not.toHaveBeenCalled();
                expect(router.push).not.toHaveBeenCalled();
                expect(auth.user?.username).toBe('ana');
                expect(cart.items).toHaveLength(1);
            }
            expect(calls['/products']).toBe(outcome === 200 ? 2 : 1);
            expect(calls['/categories']).toBe(outcome === 200 ? 2 : 1);
        },
    );
});
