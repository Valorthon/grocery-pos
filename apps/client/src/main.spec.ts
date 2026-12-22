import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cartStorageKey, USER_STORAGE_KEY } from '@/stores/cart';
import { stubBroadcastChannel } from '@/testing/broadcast-channel';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/axios', () => ({
    default: api,
    setSessionExpiredHandler: vi.fn(),
}));

/** A cashier's leftovers: the app would drop them, having no session cookie. */
const USER = JSON.stringify({
    username: 'ana',
    roles: ['SELLER'],
    userId: 'u',
});

beforeEach(() => {
    vi.resetModules();
    stubBroadcastChannel();
    api.get.mockResolvedValue({ data: {} });
    document.body.innerHTML = '<div id="app"></div>';
    localStorage.setItem(USER_STORAGE_KEY, USER);
    localStorage.setItem(cartStorageKey('u'), 'BASKET');
});
afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
    document.body.innerHTML = '';
    history.replaceState(null, '', '/');
});

describe('what main.ts starts', () => {
    it('starts the customer display alone at its address (#603)', async () => {
        history.replaceState(null, '', '/customer-display');
        await import('./main');
        await vi.waitFor(() =>
            expect(document.body.textContent).toContain('Welcome!'),
        );
        // No login, and the session next door is neither read nor touched.
        expect(location.pathname).toBe('/customer-display');
        expect(document.querySelector('input, button')).toBeNull();
        expect(api.get).not.toHaveBeenCalled();
        expect(api.post).not.toHaveBeenCalled();
        expect(localStorage.getItem(USER_STORAGE_KEY)).toBe(USER);
        expect(localStorage.getItem(cartStorageKey('u'))).toBe('BASKET');
    });

    it('starts the app everywhere else', async () => {
        history.replaceState(null, '', '/login');
        await import('./main');
        await vi.waitFor(() =>
            expect(document.querySelector('input')).not.toBeNull(),
        );
        expect(document.body.textContent).not.toContain('Welcome!');
    });
});
