import { afterEach, describe, expect, it, vi } from 'vitest';
import { type App, createApp, h } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { click, field, flush, selectField, type } from '@/testing/form-dom';
import { Role, type ProductView } from '@grocery-pos/contracts';
import { useAuthStore } from '@/stores/auth';
import ProductPanel from './ProductPanel.vue';
import type { ProductPanelTab } from './product-panel';

const api = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn() }));
vi.mock('@/axios', () => ({ default: api }));
const push = vi.hoisted(() => vi.fn());
vi.mock('vue-router', async (original) => ({
    ...(await original<typeof import('vue-router')>()),
    useRouter: () => ({ push }),
}));

let app: App | null = null;
const closed = vi.fn();
const saved = vi.fn();

afterEach(() => {
    app?.unmount();
    app = null;
    document.body.innerHTML = '';
    vi.clearAllMocks();
});

async function mount(
    options: {
        roles?: Role[];
        product?: Partial<ProductView>;
        initialTab?: ProductPanelTab;
    } = {},
) {
    api.get.mockImplementation((url: string) =>
        Promise.resolve({
            data: url.endsWith('/movements/integrity')
                ? { stock: 4, movementTotal: 4, matches: true }
                : url === '/categories'
                  ? {
                        data: [{ _id: 'c1', name: 'GRAINS', isActive: true }],
                        totalItems: 1,
                    }
                  : url === '/suppliers/costs'
                    ? []
                    : url === '/inventories/batches'
                      ? {
                            data: [
                                {
                                    _id: 'b00000001',
                                    product: {
                                        _id: 'p1',
                                        name: 'RICE',
                                        EAN: '4006381333931',
                                    },
                                    receivedQty: 10,
                                    remainingQty: 4,
                                    batchNo: 'LOT-7',
                                    expiryDate: '2026-12-20',
                                    daysLeft: 18,
                                },
                            ],
                            totalItems: 1,
                        }
                      : { data: [], totalItems: 0 },
        }),
    );
    const pinia = createPinia();
    setActivePinia(pinia);
    const roles = options.roles ?? [Role.Restocker];
    useAuthStore().user = { userId: 'u1', username: 'someone', roles };
    const product = {
        _id: 'p1',
        EAN: '4006381333931',
        name: 'RICE',
        price: 5000,
        unit: 'PIECE',
        ...options.product,
    } as unknown as ProductView;
    const host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({
        render: () =>
            h(ProductPanel, {
                product,
                editable: !roles.every((role) => role === Role.Adjuster),
                initialTab: options.initialTab,
                onClose: closed,
                onSaved: saved,
            }),
    });
    app.use(pinia);
    app.mount(host);
    await flush();
}

const tabs = () =>
    [...document.querySelectorAll('[role=tab]')].map((t) =>
        t.textContent?.trim(),
    );
const selected = () =>
    document
        .querySelector('[role=tab][aria-selected=true]')
        ?.getAttribute('data-testid');
const tab = (name: string) =>
    document.querySelector<HTMLElement>(`[data-testid=tab-${name}]`)!;
const visible = (name: string) => {
    const panel = document.querySelector<HTMLElement>(
        `[data-testid=panel-${name}]`,
    );
    return !!panel && panel.style.display !== 'none';
};

describe('product panel (#582)', () => {
    it('shows the header and opens on Details for an editor', async () => {
        await mount();
        expect(
            document.querySelector('[role=dialog] h2')?.textContent,
        ).toContain('RICE');
        expect(
            document.querySelector('[data-testid=product-ean]')?.textContent,
        ).toBe('4006381333931');
        expect(
            document.querySelector('[data-testid=unit-badge]')?.textContent,
        ).toContain('pc');
        expect(selected()).toBe('tab-details');
        expect(visible('details')).toBe(true);
        expect(tabs()).toEqual(['Details', 'Stock history']);
    });

    it('opens on Stock history for an Adjuster, with Details read-only', async () => {
        await mount({ roles: [Role.Adjuster] });
        expect(selected()).toBe('tab-history');
        expect(
            document.querySelector('[data-testid=stock-history-tiles]'),
        ).not.toBeNull();
        tab('details').click();
        await flush();
        expect(field('Product name').disabled).toBe(true);
        expect(
            document.querySelector('[data-testid=details-footer]'),
        ).toBeNull();
    });

    it('opens on the requested tab', async () => {
        await mount({ initialTab: 'history' });
        expect(selected()).toBe('tab-history');
        expect(visible('details')).toBe(false);
    });

    it('shows Batches only for an expiry-tracked product, loaded for it alone', async () => {
        await mount({ initialTab: 'batches' });
        expect(tabs()).not.toContain('Batches');
        expect(selected()).toBe('tab-details');
        app!.unmount();
        document.body.innerHTML = '';
        await mount({ product: { tracksExpiry: true } });
        expect(tabs()).toEqual(['Details', 'Stock history', 'Batches']);
        expect(
            api.get.mock.calls.some(([url]) => url === '/inventories/batches'),
        ).toBe(false);
        tab('batches').click();
        await flush();
        expect(api.get).toHaveBeenCalledWith('/inventories/batches', {
            params: { product: 'p1', page: 1, limit: 25 },
        });
        const text =
            document.querySelector('[data-testid=product-batches]')
                ?.textContent ?? '';
        expect(text).toContain('LOT-7');
        expect(text).toContain('2026-12-20');
    });

    it('moves between tabs with the arrow keys', async () => {
        await mount();
        tab('details').dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
        );
        await flush();
        expect(selected()).toBe('tab-history');
        expect(document.activeElement).toBe(tab('history'));
        tab('history').dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
        );
        await flush();
        expect(selected()).toBe('tab-history');
    });

    it('keeps unsaved Details edits across tab switches', async () => {
        await mount();
        await type('Product name', 'brown rice');
        tab('history').click();
        await flush();
        tab('details').click();
        await flush();
        expect(field('Product name').value).toBe('brown rice');
    });

    it('closes at once without edits', async () => {
        await mount();
        document
            .querySelector<HTMLElement>('button[aria-label="Close"]')!
            .click();
        await flush();
        expect(closed).toHaveBeenCalledTimes(1);
    });

    it('asks before closing with unsaved edits; Keep editing returns to Details', async () => {
        await mount();
        await type('Product name', 'brown rice');
        tab('history').click();
        await flush();
        document
            .querySelector<HTMLElement>('button[aria-label="Close"]')!
            .click();
        await flush();
        expect(document.body.textContent).toContain('Discard changes?');
        await click('Keep editing');
        expect(closed).not.toHaveBeenCalled();
        expect(selected()).toBe('tab-details');
        expect(field('Product name').value).toBe('brown rice');
        await click('Cancel');
        await click('Discard');
        expect(closed).toHaveBeenCalledTimes(1);
    });

    it('closes after a successful save without asking', async () => {
        api.patch.mockResolvedValue({ data: null });
        await mount();
        await type('Product name', 'brown rice');
        await click('Save');
        expect(api.patch).toHaveBeenCalledTimes(1);
        expect(saved).toHaveBeenCalledTimes(1);
        expect(closed).toHaveBeenCalledTimes(1);
        expect(document.body.textContent).not.toContain('Discard changes?');
    });

    it('asks before a batch Write off leaves unsaved Details edits', async () => {
        await mount({ roles: [Role.Admin], product: { tracksExpiry: true } });
        await type('Product name', 'brown rice');
        tab('batches').click();
        await flush();
        const writeOff = async () => {
            document
                .querySelector<HTMLElement>(
                    'button[aria-label^="Actions for"]',
                )!
                .click();
            await flush();
            [...document.querySelectorAll<HTMLElement>('[role=menuitem]')]
                .find((b) => b.textContent?.trim() === 'Write off')!
                .click();
            await flush();
        };
        await writeOff();
        expect(document.body.textContent).toContain('Discard changes?');
        await click('Keep editing');
        expect(push).not.toHaveBeenCalled();
        expect(selected()).toBe('tab-details');
        expect(field('Product name').value).toBe('brown rice');
        tab('batches').click();
        await flush();
        await writeOff();
        await click('Discard');
        expect(push).toHaveBeenCalledWith({ name: 'Adjustments/Add' });
    });

    it('treats a category picked and set back to Uncategorized as unchanged', async () => {
        api.patch.mockResolvedValue({ data: null });
        await mount();
        const select = selectField('Category');
        const pick = async (value: string) => {
            select.value = value;
            select.dispatchEvent(new Event('change'));
            await flush();
        };
        await pick('c1');
        await pick('');
        document
            .querySelector<HTMLElement>('button[aria-label="Close"]')!
            .click();
        await flush();
        expect(document.body.textContent).not.toContain('Discard changes?');
        expect(closed).toHaveBeenCalledTimes(1);
    });

    it('sends no category when it is back to Uncategorized', async () => {
        api.patch.mockResolvedValue({ data: null });
        await mount();
        const select = selectField('Category');
        select.value = 'c1';
        select.dispatchEvent(new Event('change'));
        await flush();
        select.value = '';
        select.dispatchEvent(new Event('change'));
        await flush();
        await type('Product name', 'brown rice');
        await click('Save');
        expect(api.patch).toHaveBeenCalledWith('/products', {
            updates: [{ product: 'p1', update: { name: 'BROWN RICE' } }],
        });
    });
});
