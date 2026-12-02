import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, reactive, type App } from 'vue';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { Role } from '@grocery-pos/contracts';
import { flush } from '@/testing/form-dom';
import { useAuthStore } from '@/stores/auth';
import type { ApiGet } from '@/testing/api-mock';
import Expiring from './Expiring.vue';

const api = vi.hoisted(() => ({ get: vi.fn<ApiGet>() }));
vi.mock('@/axios', () => ({ default: api }));
let route: { query: Record<string, string> };
vi.mock('vue-router', async (importOriginal) => ({
    ...(await importOriginal<typeof import('vue-router')>()),
    useRoute: () => route,
    useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
let app: App | undefined;
let pinia = createPinia();
beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    useAuthStore().user = {
        userId: 'r',
        username: 'r',
        roles: [Role.Restocker],
    };
    api.get.mockImplementation((url: string) =>
        Promise.resolve({
            data:
                url === '/inventories/expiry-tracking'
                    ? { trackedProducts: 1 }
                    : { data: [], totalItems: 0 },
        }),
    );
});
afterEach(() => {
    app?.unmount();
    disposePinia(pinia);
    document.body.innerHTML = '';
});
async function mount() {
    const host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(Expiring);
    app.use(pinia);
    app.mount(host);
    await flush();
}

// The batches panel moved here from Inventory unchanged (#233, #581).
describe('Expiring tab (#581)', () => {
    it('shows the batches panel without a toggle', async () => {
        route = reactive({ query: {} });
        await mount();
        expect(document.getElementById('batch-heading')).not.toBeNull();
        const labels = [...document.querySelectorAll('button')].map(
            (b) => b.textContent ?? '',
        );
        expect(
            labels.some((t) => /Expiry and batches|Hide batches/.test(t)),
        ).toBe(false);
    });
    it('?expiring=true scrolls to and focuses the panel heading', async () => {
        const scroll = vi.fn();
        Element.prototype.scrollIntoView = scroll;
        route = reactive({ query: { expiring: 'true' } });
        await mount();
        await flush();
        const heading = document.getElementById('batch-heading');
        expect(heading?.getAttribute('tabindex')).toBe('-1');
        expect(scroll).toHaveBeenCalled();
        expect(scroll.mock.contexts[0]).toBe(heading);
        expect(document.activeElement).toBe(heading);
    });
    it('does not move the focus without the deep link', async () => {
        const scroll = vi.fn();
        Element.prototype.scrollIntoView = scroll;
        route = reactive({ query: {} });
        await mount();
        await flush();
        expect(scroll).not.toHaveBeenCalled();
    });
});
