import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, reactive, type App } from 'vue';
import type { RouteMeta, Router } from 'vue-router';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { Role, UnitOfMeasure, type InventoryRow } from '@grocery-pos/contracts';
import {
    click,
    field,
    flush,
    type,
    headerText,
    tileValue,
} from '@/testing/form-dom';
import { useAuthStore } from '@/stores/auth';
import { usePurchaseOrderPrefillStore } from '@/stores/purchaseOrderPrefill';
import { useRestockPrefillStore } from '@/stores/restockPrefill';
import type { ApiGet } from '@/testing/api-mock';
import Inventories from './Index.vue';
import { AxiosError, AxiosHeaders } from 'axios';
import RestockAdd from '../Restock/Add.vue';
const api = vi.hoisted(() => ({ get: vi.fn<ApiGet>(), post: vi.fn() }));
const nav = vi.hoisted(() => ({
    push: vi.fn(),
    replace: vi.fn(),
    resolve: null as null | Router['resolve'],
}));
vi.mock('@/axios', () => ({ default: api }));
let route: {
    query: Record<string, string>;
    name: string;
    meta?: RouteMeta;
};
vi.mock('vue-router', async (importOriginal) => ({
    ...(await importOriginal<typeof import('vue-router')>()),
    useRoute: () => route,
    useRouter: () => nav,
    onBeforeRouteLeave: vi.fn(),
}));
// The app's own route table answers `resolve`, so the Adjust button follows
// the real Adjustments/Add meta (#206).
const { default: appRouter } = await import('@/router');
nav.resolve = appRouter.resolve.bind(appRouter);
let app: App | undefined;
let pinia = createPinia();
const rows = (): InventoryRow[] =>
    [
        {
            product: {
                _id: 'rice',
                EAN: '4006381333931',
                name: 'rice',
                price: 18000,
                unit: UnitOfMeasure.KG,
                reorderLevel: 9000,
                reorderQuantity: 2500,
            },
            stock: 450,
        },
        {
            product: {
                _id: 'bread',
                EAN: '12345670',
                name: 'bread',
                price: 100,
                reorderQuantity: 20,
            },
            stock: 0,
        },
    ] as InventoryRow[];
beforeEach(() => {
    localStorage.clear();
    pinia = createPinia();
    setActivePinia(pinia);
    route = reactive({ name: 'Products', query: { lowStock: 'true' } });
    useAuthStore().user = {
        userId: 'r',
        username: 'r',
        roles: [Role.Restocker],
    };
    // The always-shown batches panel (#233) lists nothing by default.
    api.get.mockImplementation((url: string) =>
        Promise.resolve({
            data:
                url === '/inventories'
                    ? { data: rows(), totalItems: 2 }
                    : url === '/inventories/expiry-tracking'
                      ? { trackedProducts: 1 }
                      : { data: [], totalItems: 0 },
        }),
    );
    nav.push.mockResolvedValue(undefined);
    nav.replace.mockResolvedValue(undefined);
});
afterEach(() => {
    app?.unmount();
    disposePinia(pinia);
    document.body.innerHTML = '';
});
function asAdjuster() {
    useAuthStore().user = {
        userId: 'a',
        username: 'a',
        roles: [Role.Adjuster],
    };
}
function filterOption(testid: string, label: string): HTMLOptionElement {
    return [
        ...document.querySelectorAll<HTMLOptionElement>(
            `[data-testid="${testid}"] option`,
        ),
    ].find((option) => option.textContent?.trim() === label)!;
}
function chooseFilter(testid: string, label: string) {
    const option = filterOption(testid, label);
    const select = option.parentElement as HTMLSelectElement;
    select.value = option.value;
    select.dispatchEvent(new Event('change'));
}
const stockSelected = (label: string) =>
    filterOption('stock-filter', label).selected;
/** "<title>:<selected tab>" of the open product panel (#582), or null. */
function openPanel(): string | null {
    const dialog = document.querySelector('[role=dialog]');
    if (!dialog) return null;
    const tab = dialog
        .querySelector('[role=tab][aria-selected=true]')
        ?.getAttribute('data-testid');
    return `${dialog.querySelector('h2')?.textContent?.trim()}:${tab}`;
}
async function closeDialog() {
    document.querySelector<HTMLElement>('button[aria-label="Close"]')!.click();
    await flush();
}
async function mount(component = Inventories) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(component);
    app.use(pinia);
    app.mount(host);
    await flush();
}
describe('reorder list and restock draft', () => {
    it('preserves server severity order and prefills measured quantities with no stock write', async () => {
        await mount();
        expect(api.get.mock.calls[0]?.[0]).toBe('/inventories');
        expect(api.get.mock.calls[0]?.[1]?.params).toMatchObject({
            lowStock: true,
            page: 1,
        });
        const names = [...document.querySelectorAll('tbody tr')].map(
            (row) => row.textContent,
        );
        expect(names[0]).toContain('rice');
        expect(names[1]).toContain('bread');
        await click('Restock listed items');
        expect(nav.push).toHaveBeenCalledWith({ name: 'Restocks/Add' });
        app?.unmount();
        app = undefined;
        document.body.innerHTML = '';
        await mount(RestockAdd);
        expect(document.body.textContent).toContain('rice');
        expect(document.body.textContent).toContain('2.500 kg');
        expect(document.body.textContent).toContain('20 pc');
        expect(api.post).not.toHaveBeenCalled();
        expect(useRestockPrefillStore().take()).toEqual([]);
    });
    it('hands the listed items to a purchase-order draft once (#123)', async () => {
        await mount();
        await click('Create purchase order');
        expect(nav.push).toHaveBeenCalledWith({ name: 'PurchaseOrders' });
        const lines = usePurchaseOrderPrefillStore().take();
        expect(lines.map((line) => line.name)).toEqual(['rice', 'bread']);
        expect(api.post).not.toHaveBeenCalled();
        expect(usePurchaseOrderPrefillStore().take()).toEqual([]);
    });
    it('adjusters can inspect the list but are not offered a restock action', async () => {
        useAuthStore().user = {
            userId: 'a',
            username: 'a',
            roles: [Role.Adjuster],
        };
        await mount();
        expect(document.body.textContent).not.toContain('Restock listed items');
        expect(document.body.textContent).not.toContain(
            'Create purchase order',
        );
    });
    it('has no Adjust button: Stock corrections offers Adjust stock (#580)', async () => {
        useAuthStore().user = {
            userId: 'x',
            username: 'x',
            roles: [Role.Admin],
        };
        await mount();
        const labels = [...document.querySelectorAll('button')].map((b) =>
            b.textContent!.trim(),
        );
        expect(labels).not.toContain('Adjust');
    });
    it('describes the empty New restock as adding items, supplier first (#206, #584)', async () => {
        await mount(RestockAdd);
        expect(document.body.textContent).toContain('No items yet');
        expect(document.body.textContent).toContain(
            'Choose the supplier, then click "Add item" to add a line for each product received.',
        );
        expect(document.body.textContent).not.toContain('No new products');
    });
    it('shows the Catalogue columns, cost for ADMIN only (#581)', async () => {
        await mount();
        const titles = () => [
            ...document
                .querySelectorAll('table')[0]
                .querySelectorAll('thead th'),
        ];
        expect(titles().map((t) => headerText(t))).toEqual([
            'Product',
            'Category',
            'Stock',
            'Low stock at',
            'Price',
            'Actions',
        ]);
        app?.unmount();
        document.body.innerHTML = '';
        useAuthStore().user = {
            userId: 'x',
            username: 'x',
            roles: [Role.Admin],
        };
        await mount();
        expect(titles().map((t) => headerText(t))).toEqual([
            'Product',
            'Category',
            'Stock',
            'Low stock at',
            'Price',
            'Latest cost / margin estimate',
            'Actions',
        ]);
    });
    it('fits Product, Stock and Actions at phone width, with no open-only column (#210, #232, #311)', async () => {
        asAdjuster();
        await mount();
        const ths = [
            ...document
                .querySelectorAll('table')[0]
                .querySelectorAll('thead th'),
        ];
        const th = (text: string) =>
            ths.find((cell) => headerText(cell) === text)!;
        const classes = (el: Element) => el.className.split(/\s+/);
        expect(classes(th('Low stock at'))).toEqual(
            expect.arrayContaining(['hidden', 'md:table-cell']),
        );
        expect(classes(th('Price'))).toEqual(
            expect.arrayContaining(['hidden', 'sm:table-cell']),
        );
        for (const shown of ['Product', 'Stock', 'Actions'])
            expect(classes(th(shown))).not.toContain('hidden');
        expect(classes(th('Stock'))).toContain('text-right');
        expect(classes(th('Low stock at'))).toContain('text-right');
        expect(
            document.querySelector('[data-testid="stock-history-button"]'),
        ).toBeNull();
        document.querySelector<HTMLElement>('tbody tr td')!.click();
        await flush();
        const product = document.querySelector(
            '[data-testid="stock-history-tiles"]',
        );
        expect(product?.textContent).toContain('EAN4006381333931');
        expect(tileValue('Low stock at')).toBe('9.000 kg');
    });
    it('shows the EAN under the name, as typed, at every width (#232)', async () => {
        await mount();
        const cell = document.querySelector('tbody tr > th')!;
        expect(cell.textContent).toContain('rice');
        const ean = cell.querySelector('[data-testid="row-ean"]')!;
        expect(ean.textContent).toBe('4006381333931');
        expect(ean.className.split(/\s+/)).toEqual(
            expect.arrayContaining(['text-xs', 'text-muted', 'num']),
        );
        expect(ean.className).not.toMatch(/hidden/);
    });
    it('badges each stock state with the reorder predicate (#232)', async () => {
        route = reactive({ name: 'Products', query: {} });
        const row = (id: string, stock: number, reorderLevel: number) => ({
            product: {
                _id: id,
                EAN: '12345670',
                name: id,
                price: 1,
                reorderLevel,
            },
            stock,
        });
        api.get.mockImplementation((url: string) =>
            Promise.resolve({
                data:
                    url === '/inventories'
                        ? {
                              data: [
                                  row('zero', 0, 5),
                                  row('negative', -3, 5),
                                  row('atLevel', 5, 5),
                                  row('above', 6, 5),
                                  row('zeroLevel', 0, 0),
                              ],
                              totalItems: 5,
                          }
                        : { data: [], totalItems: 0 },
            }),
        );
        await mount();
        const badges = [
            ...document.querySelectorAll('[data-testid="stock-status"]'),
        ].map((b) => b.textContent?.trim());
        expect(badges).toEqual([
            'Out of stock',
            'Out of stock',
            'Low stock',
            'In stock',
            'Out of stock',
        ]);
        const first = document.querySelector('[data-testid="stock-status"]')!;
        expect(first.className).toContain('text-danger-fg');
        // #633: the pill never wraps ("Out of / stock") on a phone.
        for (const badge of document.querySelectorAll(
            '[data-testid="stock-status"]',
        ))
            expect(badge.className).toContain('whitespace-nowrap');
        const rows = document.querySelectorAll('tbody tr');
        expect(rows[2].querySelector('.text-warning-fg')).not.toBeNull();
        expect(rows[3].querySelector('.text-success-fg')).not.toBeNull();
    });
    it('opens the panel on Stock history on a row click and on Enter or Space for an Adjuster (#232, #311, #582)', async () => {
        asAdjuster();
        await mount();
        const rows = document.querySelectorAll<HTMLTableRowElement>('tbody tr');
        expect(rows[1].tabIndex).toBe(0);
        expect(rows[1].getAttribute('aria-describedby')).toBeTruthy();
        rows[1].querySelector('td')!.click();
        await flush();
        expect(openPanel()).toBe('bread:tab-history');
        await closeDialog();
        expect(openPanel()).toBeNull();
        for (const key of ['Enter', ' ']) {
            rows[0].dispatchEvent(
                new KeyboardEvent('keydown', { key, bubbles: true }),
            );
            await flush();
            expect(openPanel()).toBe('rice:tab-history');
            await closeDialog();
        }
    });
    it('pages 25 rows by default (#232)', async () => {
        await mount();
        expect(api.get.mock.calls[0]?.[1]?.params).toMatchObject({
            limit: 25,
        });
    });
    it('shows stock choices in a labelled dropdown matching Category', async () => {
        await mount();
        const stock = document.querySelector<HTMLSelectElement>(
            '[data-testid="stock-filter"] select',
        )!;
        const category = [...document.querySelectorAll('label')].find(
            (label) => label.textContent?.trim() === 'Category',
        )!;
        expect(
            [...stock.options].map((option) => option.textContent?.trim()),
        ).toEqual(['All', 'Low stock', 'Out of stock']);
        expect(
            document
                .querySelector(`label[for="${stock.id}"]`)
                ?.textContent?.trim(),
        ).toBe('Stock status');
        expect(stock.className).toBe(
            document.getElementById(category.htmlFor)!.className,
        );
        expect(stockSelected('Low stock')).toBe(true);
        expect(stockSelected('All')).toBe(false);
        expect(document.querySelector('input[type=checkbox]')).toBeNull();
    });
    it('applies a low-stock toggle once on page one and retains server order', async () => {
        route.query = {};
        await mount();
        api.get.mockClear();
        chooseFilter('stock-filter', 'Low stock');
        await flush();
        expect(api.get).toHaveBeenCalledTimes(1);
        expect(api.get.mock.calls[0]?.[0]).toBe('/inventories');
        expect(api.get.mock.calls[0]?.[1]?.params).toMatchObject({
            page: 1,
            lowStock: true,
        });
    });
    it('shows fetch errors, disables draft creation, and retry restores it', async () => {
        api.get.mockRejectedValueOnce(new Error('network'));
        await mount();
        expect(document.querySelector('[role=alert]')).not.toBeNull();
        const button = [...document.querySelectorAll('button')].find((button) =>
            button.textContent?.includes('Restock listed items'),
        )!;
        expect(button.disabled).toBe(true);
        await click('Retry');
        expect(button.disabled).toBe(false);
    });
});

describe('receipt-cost restock defaults', () => {
    it('uses procurement cost rather than selling price, with exact measured total', async () => {
        useRestockPrefillStore().prepare(rows());
        api.get.mockResolvedValue({
            data: [
                { product: 'rice', lastCost: 12000 },
                { product: 'bread', lastCost: 0 },
            ],
        });
        await mount(RestockAdd);
        const lines = [...document.querySelectorAll('tbody tr')];
        expect(lines[0].textContent).toContain('2.500 kg');
        expect(lines[0].textContent).toContain('120.00');
        expect(lines[0].textContent).toContain('300.00');
        expect(lines[0].textContent).not.toContain('180.00');
        expect(api.post).not.toHaveBeenCalled();
    });
    it('does not save before receipt-cost defaults settle and preserves drafts on lookup failure', async () => {
        let reject!: (value: unknown) => void;
        api.get.mockReturnValueOnce(
            new Promise((_resolve, no) => {
                reject = no;
            }),
        );
        useRestockPrefillStore().prepare(rows());
        await mount(RestockAdd);
        const save = [
            ...document.querySelectorAll<HTMLButtonElement>('button'),
        ].find((button) => button.textContent?.trim() === 'Save')!;
        expect(save.disabled).toBe(true);
        reject(new Error('offline'));
        await flush();
        expect(save.disabled).toBe(false);
        expect(document.body.textContent).toContain('rice');
        expect(document.body.textContent).toContain('0.00');
        expect(api.post).not.toHaveBeenCalled();
    });
    it('ignores receipt defaults after the draft page unmounts', async () => {
        let resolve!: (value: { data: unknown }) => void;
        api.get.mockReturnValueOnce(
            new Promise((yes) => {
                resolve = yes;
            }),
        );
        useRestockPrefillStore().prepare(rows());
        await mount(RestockAdd);
        app?.unmount();
        app = undefined;
        resolve({ data: [{ product: 'rice', lastCost: 12000 }] });
        await flush();
        expect(document.body.textContent).not.toContain('120.00');
    });
});

describe('inventory FilterBar (#171, #215)', () => {
    const clearButton = () =>
        [...document.querySelectorAll('button')].find((b) =>
            b.textContent?.includes('Clear Filters'),
        )!;
    const listCalls = () =>
        api.get.mock.calls.filter(([url]) => url === '/inventories');

    it('Clear Filters drops the low-stock deep link with one load and one route change', async () => {
        route = reactive({
            name: 'Products',
            query: { lowStock: 'true', keep: 'x' },
        });
        // The batches panel the expiring link opens lists nothing here.
        api.get.mockImplementation((url: string) =>
            Promise.resolve({
                data:
                    url === '/inventories'
                        ? { data: rows(), totalItems: 2 }
                        : { data: [], totalItems: 0 },
            }),
        );
        await mount();
        expect(document.querySelector('[data-chip]')).toBeNull();
        expect(clearButton().disabled).toBe(false);
        expect(
            document
                .querySelector('[data-testid="deep-link-note"]')
                ?.textContent?.replace(/\s+/g, ' '),
        ).toContain('Showing products at or below their low stock level');
        api.get.mockClear();
        nav.replace.mockClear();

        clearButton().click();
        await flush();
        // The router then drops the query; its watcher must not reload.
        route.query = { keep: 'x' };
        await flush();
        expect(
            document.querySelector('[data-testid="deep-link-note"]'),
        ).toBeNull();

        expect(listCalls()).toHaveLength(1);
        expect(listCalls()[0]?.[1]?.params).toMatchObject({
            page: 1,
            lowStock: undefined,
        });
        expect(nav.replace).toHaveBeenCalledTimes(1);
        expect(nav.replace).toHaveBeenCalledWith({
            query: {
                keep: 'x',
                lowStock: undefined,
                outOfStock: undefined,
            },
        });
        expect(stockSelected('Low stock')).toBe(false);
        expect(clearButton().disabled).toBe(true);
    });

    it('a typed name alone enables Clear Filters', async () => {
        route = reactive({ name: 'Products', query: {} });
        await mount();
        expect(clearButton().disabled).toBe(true);
        await type('Search name or barcode', 'rice');
        expect(clearButton().disabled).toBe(false);
    });
});

describe('low-stock frame (#159)', () => {
    const meta: RouteMeta = {
        title: 'Catalogue',
        queryTitle: { key: 'lowStock', value: 'true', title: 'Low stock' },
    };

    it('titles the low-stock list, ticks its filter and enables Clear (#215)', async () => {
        route = reactive({
            name: 'Products',
            query: { lowStock: 'true' },
            meta,
        });
        await mount();
        const h1s = document.querySelectorAll('h1');
        expect(h1s).toHaveLength(1);
        expect(h1s[0].textContent?.trim()).toBe('Low stock');
        expect(
            document.querySelector('[data-testid="low-stock-chip"]'),
        ).toBeNull();
        expect(stockSelected('Low stock')).toBe(true);
        expect(
            [...document.querySelectorAll('button')].find((b) =>
                b.textContent?.includes('Clear Filters'),
            )?.disabled,
        ).toBe(false);
    });

    it('shows the plain Catalogue with Clear disabled', async () => {
        route = reactive({ name: 'Products', query: {}, meta });
        await mount();
        expect(document.querySelector('h1')?.textContent?.trim()).toBe(
            'Catalogue',
        );
        expect(stockSelected('Low stock')).toBe(false);
        expect(
            [...document.querySelectorAll('button')].find((b) =>
                b.textContent?.includes('Clear Filters'),
            )?.disabled,
        ).toBe(true);
    });
});

describe('out-of-stock view (#212)', () => {
    const meta = (): RouteMeta =>
        appRouter.getRoutes().find((r) => r.name === 'Products')!.meta;

    it('titles the list from the route and sends outOfStock', async () => {
        route = reactive({
            name: 'Products',
            query: { outOfStock: 'true' },
            meta: meta(),
        });
        await mount();
        expect(document.querySelector('h1')?.textContent?.trim()).toBe(
            'Out of stock',
        );
        expect(api.get.mock.calls[0]?.[1]?.params).toMatchObject({
            outOfStock: true,
            lowStock: undefined,
        });
        expect(stockSelected('Out of stock')).toBe(true);
        expect(stockSelected('Low stock')).toBe(false);
    });

    it('offers Restock listed items and Create purchase order with reorder quantities', async () => {
        route = reactive({
            name: 'Products',
            query: { outOfStock: 'true' },
        });
        await mount();
        await click('Create purchase order');
        expect(nav.push).toHaveBeenCalledWith({ name: 'PurchaseOrders' });
        expect(
            usePurchaseOrderPrefillStore()
                .take()
                .map((line) => line.name),
        ).toEqual(['rice', 'bread']);
        await click('Restock listed items');
        expect(nav.push).toHaveBeenCalledWith({ name: 'Restocks/Add' });
    });

    it('offers no draft actions on the plain list', async () => {
        route = reactive({ name: 'Products', query: {} });
        await mount();
        expect(document.body.textContent).not.toContain('Restock listed items');
        expect(document.body.textContent).not.toContain(
            'Create purchase order',
        );
    });

    it('turns Low stock off when Out of stock is picked, and back', async () => {
        await mount(); // starts on ?lowStock=true
        api.get.mockClear();
        nav.replace.mockClear();
        chooseFilter('stock-filter', 'Out of stock');
        await flush();
        expect(stockSelected('Low stock')).toBe(false);
        expect(api.get).toHaveBeenCalledTimes(1);
        expect(api.get.mock.calls[0]?.[1]?.params).toMatchObject({
            page: 1,
            outOfStock: true,
            lowStock: undefined,
        });
        expect(nav.replace).toHaveBeenLastCalledWith({
            query: { lowStock: undefined, outOfStock: 'true' },
        });

        route.query = { outOfStock: 'true' };
        await flush();
        api.get.mockClear();
        chooseFilter('stock-filter', 'Low stock');
        await flush();
        expect(nav.replace).toHaveBeenLastCalledWith({
            query: { lowStock: 'true', outOfStock: undefined },
        });
        expect(stockSelected('Out of stock')).toBe(false);
        expect(api.get.mock.calls[0]?.[1]?.params).toMatchObject({
            lowStock: true,
            outOfStock: undefined,
        });
    });

    it('All drops both stock filters (#232)', async () => {
        await mount();
        api.get.mockClear();
        nav.replace.mockClear();
        chooseFilter('stock-filter', 'All');
        await flush();
        expect(api.get.mock.calls[0]?.[1]?.params).toMatchObject({
            lowStock: undefined,
            outOfStock: undefined,
        });
        expect(nav.replace).toHaveBeenLastCalledWith({
            query: { lowStock: undefined, outOfStock: undefined },
        });
        expect(stockSelected('All')).toBe(true);
    });

    it('Clear Filters drops the out-of-stock filter', async () => {
        route = reactive({
            name: 'Products',
            query: { outOfStock: 'true' },
        });
        await mount();
        api.get.mockClear();
        await click('Clear Filters');
        expect(api.get.mock.calls[0]?.[1]?.params).toMatchObject({
            outOfStock: undefined,
        });
        expect(stockSelected('Out of stock')).toBe(false);
    });
});

describe('inventory list scans (#214)', () => {
    it('opens Stock history for one exact match, else searches', async () => {
        asAdjuster();
        route = reactive({ name: 'Products', query: {} });
        api.get.mockImplementation((url) =>
            url === '/products/12345670'
                ? Promise.resolve({
                      data: {
                          _id: 'bread',
                          EAN: '12345670',
                          name: 'bread',
                          isActive: false,
                      },
                  })
                : url.startsWith('/products/')
                  ? Promise.reject(
                        new AxiosError('x', '404', undefined, undefined, {
                            status: 404,
                            statusText: '',
                            headers: {},
                            config: { headers: new AxiosHeaders() },
                            data: {},
                        }),
                    )
                  : Promise.resolve({ data: { data: [], totalItems: 0 } }),
        );
        await mount();
        await type('Search name or barcode', '12345670');
        field('Search name or barcode').form!.requestSubmit();
        await flush();
        expect(openPanel()).toBe('bread:tab-history');
        // The list is searched for the code too, once (#444).
        const lists = api.get.mock.calls.filter(
            ([url]) => url === '/inventories',
        );
        expect(lists).toHaveLength(2);
        // The scanned product is archived: its row shows under All (#445).
        expect(lists[lists.length - 1]?.[1]?.params).toMatchObject({
            EAN: '12345670',
            status: 'all',
        });
        expect(lists[lists.length - 1]?.[1]?.params?.name).toBeFalsy();
        // Clear Filters drops the scanned code with one load.
        await closeDialog();
        api.get.mockClear();
        await click('Clear Filters');
        const cleared = api.get.mock.calls.filter(
            ([url]) => url === '/inventories',
        );
        expect(cleared).toHaveLength(1);
        expect(cleared[0]?.[1]?.params?.EAN).toBeFalsy();
        expect(cleared[0]?.[1]?.params?.status).toBe('active');
        await type('Search name or barcode', '4006381333931');
        field('Search name or barcode').form!.requestSubmit();
        await flush();
        const calls = api.get.mock.calls;
        const last = calls[calls.length - 1];
        expect(last?.[0]).toBe('/inventories');
        expect(last?.[1]?.params).toMatchObject({ EAN: '4006381333931' });
        expect(last?.[1]?.params?.name).toBeFalsy();
    });
    it('searches a non-barcode term by name in the one box (#232)', async () => {
        route = reactive({ name: 'Products', query: {} });
        await mount();
        expect(document.querySelectorAll('[role=search] input').length).toBe(1);
        api.get.mockClear();
        await type('Search name or barcode', 'rice');
        field('Search name or barcode').form!.requestSubmit();
        await flush();
        const params = api.get.mock.calls.find(
            ([url]) => url === '/inventories',
        )?.[1]?.params;
        expect(params).toMatchObject({ name: 'RICE' });
        expect(params?.EAN).toBeFalsy();
    });
});

describe('product status filter (#445)', () => {
    const listCalls = () =>
        api.get.mock.calls.filter(([url]) => url === '/inventories');
    const clearButton = () =>
        [...document.querySelectorAll('button')].find((b) =>
            b.textContent?.includes('Clear Filters'),
        )!;

    it('lists active products by default; Archived and All apply once on page 1, Clear goes back', async () => {
        route = reactive({ name: 'Products', query: {} });
        await mount();
        expect(listCalls()[0]?.[1]?.params).toMatchObject({ status: 'active' });
        expect(filterOption('status-filter', 'Active').selected).toBe(true);
        expect(clearButton().disabled).toBe(true);

        api.get.mockClear();
        chooseFilter('status-filter', 'Archived');
        await flush();
        expect(listCalls()).toHaveLength(1);
        expect(listCalls()[0]?.[1]?.params).toMatchObject({
            page: 1,
            status: 'archived',
        });
        expect(clearButton().disabled).toBe(false);

        api.get.mockClear();
        chooseFilter('status-filter', 'All');
        await flush();
        expect(listCalls()[0]?.[1]?.params).toMatchObject({ status: 'all' });

        api.get.mockClear();
        clearButton().click();
        await flush();
        expect(listCalls()).toHaveLength(1);
        expect(listCalls()[0]?.[1]?.params).toMatchObject({ status: 'active' });
        expect(clearButton().disabled).toBe(true);
    });
});

describe('archived rows and stock filters (#445)', () => {
    const listCalls = () =>
        api.get.mock.calls.filter(([url]) => url === '/inventories');

    it('badges archived rows as Archived', async () => {
        route = reactive({ name: 'Products', query: {} });
        api.get.mockImplementation((url: string) => {
            const data = rows();
            data[1].product.isActive = false;
            return Promise.resolve({
                data:
                    url === '/inventories'
                        ? { data, totalItems: 2 }
                        : { data: [], totalItems: 0 },
            });
        });
        await mount();
        const badges = [
            ...document.querySelectorAll('[data-testid="product-status"]'),
        ];
        expect(badges.map((b) => b.textContent?.trim())).toEqual(['Archived']);
    });

    it.each(['Low stock', 'Out of stock'])(
        'disables Archived after selecting %s until stock returns to All',
        async (label) => {
            route = reactive({ name: 'Products', query: {} });
            await mount();
            chooseFilter('stock-filter', label);
            await flush();
            expect(stockSelected(label)).toBe(true);
            expect(filterOption('status-filter', 'Archived').disabled).toBe(
                true,
            );
            expect(filterOption('status-filter', 'Active').disabled).toBe(
                false,
            );
            expect(filterOption('status-filter', 'All').disabled).toBe(false);

            chooseFilter('stock-filter', 'All');
            await flush();
            expect(filterOption('status-filter', 'Archived').disabled).toBe(
                false,
            );
        },
    );

    it('disables Low/Out after selecting Archived without adding a message', async () => {
        route = reactive({ name: 'Products', query: {} });
        await mount();
        api.get.mockClear();
        chooseFilter('status-filter', 'Archived');
        await flush();
        expect(listCalls()).toHaveLength(1);
        expect(listCalls()[0]?.[1]?.params).toMatchObject({
            page: 1,
            status: 'archived',
            lowStock: undefined,
            outOfStock: undefined,
        });
        expect(stockSelected('All')).toBe(true);
        expect(filterOption('stock-filter', 'All').disabled).toBe(false);
        expect(filterOption('stock-filter', 'Low stock').disabled).toBe(true);
        expect(filterOption('stock-filter', 'Out of stock').disabled).toBe(
            true,
        );
        expect(document.body.textContent).not.toContain(
            'Low and out of stock count active products only.',
        );
        chooseFilter('status-filter', 'All');
        await flush();
        expect(filterOption('stock-filter', 'Low stock').disabled).toBe(false);
        expect(filterOption('stock-filter', 'Out of stock').disabled).toBe(
            false,
        );
    });
});
