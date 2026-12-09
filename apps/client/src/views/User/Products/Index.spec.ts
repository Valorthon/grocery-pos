import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type App, createApp } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import {
    click,
    field,
    flush,
    type,
    headerText,
    tileValue,
    selectField,
} from '@/testing/form-dom';
import Index from './Index.vue';
import type { ApiGet } from '@/testing/api-mock';
import type { Router } from 'vue-router';
import {
    Role,
    UnitOfMeasure,
    formatQuantity,
    reorderLevelOf,
} from '@grocery-pos/contracts';
import { useAuthStore } from '@/stores/auth';
import { useUIStore } from '@/stores/ui';
import { AxiosError, AxiosHeaders } from 'axios';

const api = vi.hoisted(() => ({ get: vi.fn<ApiGet>(), patch: vi.fn() }));
// The Catalogue reads `GET /inventories` (#581): the product mocks below
// answer as inventory rows, stock 5 unless a row brings its own.
vi.mock('@/axios', () => ({
    default: {
        patch: api.patch,
        get: (url: string, config?: { params?: Record<string, unknown> }) =>
            api.get(url, config).then((response) => {
                if (url !== '/inventories') return response;
                const body = response.data as {
                    data: Record<string, unknown>[];
                    totalItems: number;
                };
                return {
                    ...response,
                    data: {
                        ...body,
                        data: body.data.map((row) =>
                            'product' in row ? row : { product: row, stock: 5 },
                        ),
                    },
                };
            }),
    },
}));
// The app's own route table answers `resolve`, so the Add button follows
// the real Products/Add meta.
const routes = vi.hoisted(() => ({
    resolve: null as null | Router['resolve'],
}));
vi.mock('vue-router', async (importOriginal) => ({
    ...(await importOriginal<typeof import('vue-router')>()),
    useRouter: () => ({
        push: vi.fn(),
        resolve: (...args: Parameters<Router['resolve']>) =>
            routes.resolve!(...args),
    }),
}));

const { default: appRouter } = await import('@/router');
routes.resolve = appRouter.resolve.bind(appRouter);

let app: App | null = null;

beforeEach(() => {
    setActivePinia(createPinia());
    api.patch.mockReset().mockResolvedValue({ data: null });
    api.get.mockReset().mockResolvedValue({
        data: {
            data: [
                { _id: 'p1', EAN: '4006381333931', name: 'milk', price: 5000 },
            ],
            totalItems: 30,
        },
    });
});

afterEach(() => {
    app?.unmount();
    app = null;
    document.body.innerHTML = '';
});

async function mount() {
    const host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(Index);
    app.mount(host);
    await flush();
}

/** Opens the row's action menu (#172) and picks one of its items. */
async function rowAction(label: string, row = 'milk') {
    const trigger = document.querySelector<HTMLButtonElement>(
        `button[aria-label="Actions for ${row}"]`,
    );
    if (!trigger) throw new Error(`no menu for ${row}`);
    trigger.click();
    await flush();
    const item = [
        ...document.querySelectorAll<HTMLButtonElement>('[role=menuitem]'),
    ].find((b) => b.textContent?.trim() === label);
    if (!item) throw new Error(label);
    item.click();
    await flush();
}

/** Opens the product panel (#582) by clicking the product's row. */
async function openProduct(row = 'milk') {
    const tr = [
        ...document.querySelectorAll<HTMLElement>('tr[data-row-click]'),
    ].find((r) => r.textContent?.includes(row));
    if (!tr) throw new Error(`no row for ${row}`);
    tr.click();
    await flush();
}

/** The product panel's selected tab ("tab-details", …), or null. */
const selectedTab = () =>
    document
        .querySelector('[role=dialog] [role=tab][aria-selected=true]')
        ?.getAttribute('data-testid') ?? null;

const params = () => api.get.mock.calls.map(([, config]) => config?.params);

describe('product list FilterBar (#171, #215)', () => {
    const clear = () =>
        [...document.querySelectorAll('button')].find((b) =>
            b.textContent?.includes('Clear Filters'),
        )!;

    it('shows no chips; Clear Filters is enabled only off the defaults and resets with one load', async () => {
        await mount();
        expect(clear().disabled).toBe(true);
        await type('Search name or barcode', '4006');
        expect(clear().disabled).toBe(false);
        await type('Search name or barcode', 'milk');
        await click('Search');
        expect(document.querySelector('[data-chip]')).toBeNull();
        api.get.mockClear();

        await click('Clear Filters');

        expect(params()).toEqual([
            expect.objectContaining({ page: 1, name: '', EAN: '' }),
        ]);
        expect(field('Search name or barcode').value).toBe('');
        expect(clear().disabled).toBe(true);
    });
});

describe('product list unsearched text (#635)', () => {
    const pending = () =>
        document.querySelector('[data-testid="search-pending-note"]');
    it('dims the rows while the typed text is not searched yet', async () => {
        await mount();
        expect(pending()).toBeNull();
        await type('Search name or barcode', 'milk');
        expect(pending()?.textContent).toContain('Tap Search');
        expect(
            document.querySelector('[data-search-pending]')?.className,
        ).toContain('opacity-50');
        await click('Search');
        expect(pending()).toBeNull();
        expect(document.querySelector('[data-search-pending]')).toBeNull();
    });

    it('offers Clear filters in the empty state of a filtered list', async () => {
        api.get.mockResolvedValue({
            data: { data: [], totalItems: 0 },
        });
        await mount();
        expect(
            document.querySelector('[data-testid="empty-clear-filters"]'),
        ).toBeNull();
        await type('Search name or barcode', 'zzz');
        await click('Search');
        const clear = document.querySelector<HTMLButtonElement>(
            '[data-testid="empty-clear-filters"]',
        )!;
        expect(document.body.textContent).toContain('No products found');
        clear.click();
        await new Promise((r) => setTimeout(r));
        expect(field('Search name or barcode').value).toBe('');
    });
});

describe('product list search (issue #20)', () => {
    it('searches from the Search button', async () => {
        await mount();
        await type('Search name or barcode', 'milk');
        api.get.mockClear();

        await click('Search');

        expect(params()).toEqual([
            expect.objectContaining({ page: 1, name: 'MILK' }),
        ]);
    });

    it('loads page 1 once when Enter searches from page 2', async () => {
        await mount();
        await click('Next');
        expect(params().slice(-1)[0]).toMatchObject({ page: 2 });
        await type('Search name or barcode', 'milk');
        api.get.mockClear();

        // Enter submits the FilterBar search form once.
        field('Search name or barcode').form!.requestSubmit();
        await flush();

        expect(params()).toEqual([
            expect.objectContaining({ page: 1, name: 'MILK' }),
        ]);
    });

    it('pages and resizes with the last search, not unsearched text', async () => {
        await mount();
        await type('Search name or barcode', 'milk');
        await click('Search');
        await type('Search name or barcode', 'bread');
        api.get.mockClear();

        await click('Next');
        const size = document
            .querySelectorAll('select')
            .item(document.querySelectorAll('select').length - 1)!;
        size.value = '50';
        size.dispatchEvent(new Event('change'));
        await flush();

        expect(params()).toEqual([
            expect.objectContaining({ page: 2, name: 'MILK' }),
            expect.objectContaining({ page: 1, limit: 50, name: 'MILK' }),
        ]);
    });

    it('searches for everything again when the box is cleared with ×', async () => {
        await mount();
        await type('Search name or barcode', 'milk');
        await click('Search');
        api.get.mockClear();

        const clear = field(
            'Search name or barcode',
        ).parentElement!.querySelector('button')!;
        clear.click();
        await flush();

        expect(params()).toEqual([
            expect.objectContaining({ page: 1, name: '' }),
        ]);
    });

    it('loads page 1 once when the page size changes on page 3', async () => {
        await mount();
        await click('Next');
        await click('Next');
        api.get.mockClear();

        const size = document
            .querySelectorAll('select')
            .item(document.querySelectorAll('select').length - 1)!;
        size.value = '50';
        size.dispatchEvent(new Event('change'));
        await flush();

        expect(params()).toEqual([
            expect.objectContaining({ page: 1, limit: 50 }),
        ]);
    });
});

describe('Catalogue category filter (#581)', () => {
    it('applies a category once on page 1, and Clear Filters drops it', async () => {
        api.get.mockImplementation((url: string) =>
            Promise.resolve({
                data:
                    url === '/categories'
                        ? {
                              data: [
                                  { _id: 'c1', name: 'DAIRY', isActive: true },
                              ],
                              totalItems: 1,
                          }
                        : {
                              data: [
                                  {
                                      _id: 'p1',
                                      EAN: '4006381333931',
                                      name: 'milk',
                                      price: 5000,
                                  },
                              ],
                              totalItems: 30,
                          },
            }),
        );
        await mount();
        await click('Next');
        api.get.mockClear();
        const select = selectField('Category');
        const option = [...select.options].find((o) => o.text === 'DAIRY')!;
        select.value = option.value;
        select.dispatchEvent(new Event('change'));
        await flush();
        const lists = () =>
            api.get.mock.calls.filter(([url]) => url === '/inventories');
        expect(lists().map(([, c]) => c?.params)).toEqual([
            expect.objectContaining({ page: 1, category: 'c1' }),
        ]);
        api.get.mockClear();
        await click('Clear Filters');
        expect(lists()).toHaveLength(1);
        expect(lists()[0][1]?.params).not.toHaveProperty('category');
    });
});

// The Products section header offers "Add products" since #580
// (SectionPage.spec.ts); the tab has no button of its own.
describe('Add Products button (issue #83, moved in #580)', () => {
    function addButton(): HTMLButtonElement | undefined {
        return [...document.querySelectorAll('button')].find((b) =>
            b.textContent?.includes('Add Products'),
        );
    }

    async function mountAs(roles: Role[]) {
        useAuthStore().user = { userId: 'u1', username: 'someone', roles };
        await mount();
    }

    it('is hidden from an Adjuster, who cannot open Products/Add', async () => {
        await mountAs([Role.Adjuster]);
        expect(addButton()).toBeUndefined();
    });

    it.each([
        [[Role.Restocker]],
        [[Role.Admin]],
        [[Role.Adjuster, Role.Restocker]],
    ])('is not on the tab for %j (the section has it)', async (roles) => {
        await mountAs(roles);
        expect(addButton()).toBeUndefined();
    });

    it('is hidden with no signed-in user', async () => {
        await mount();
        expect(addButton()).toBeUndefined();
    });
});

describe('product editing and archival', () => {
    beforeEach(() => {
        useAuthStore().user = {
            userId: 'admin',
            username: 'admin',
            roles: [Role.Admin],
        };
    });
    it('sends changed prices in integer centavos and closes only after save', async () => {
        await mount();
        await openProduct();
        await type('Product name', 'new milk');
        await type('Selling price (₱)', '65.25');
        await click('Save');
        expect(api.patch).toHaveBeenCalledWith('/products', {
            updates: [
                { product: 'p1', update: { name: 'NEW MILK', price: 6525 } },
            ],
        });
        expect(document.querySelector('[role=dialog]')).toBeNull();
    });
    it.each(['success', 'failure'] as const)(
        'holds the editor open during a pending save and handles %s',
        async (outcome) => {
            let resolve!: (value: { data: null }) => void;
            let reject!: (reason: Error) => void;
            api.patch.mockImplementationOnce(
                () =>
                    new Promise((yes, no) => {
                        resolve = yes;
                        reject = no;
                    }),
            );
            await mount();
            await openProduct();
            await type('Selling price (₱)', '65.25');
            await click('Save');
            expect(api.patch).toHaveBeenCalledTimes(1);
            expect(document.querySelector('[data-modal-close]')).toBeNull();
            document.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
            );
            await flush();
            const dialog =
                document.querySelector<HTMLElement>('[role=dialog]')!;
            dialog.parentElement!.dispatchEvent(
                new MouseEvent('mousedown', { bubbles: true }),
            );
            await flush();
            await click('Cancel');
            expect(document.querySelector('[role=dialog]')).not.toBeNull();
            expect(api.patch).toHaveBeenCalledTimes(1);
            if (outcome === 'success') {
                resolve({ data: null });
                await flush();
                expect(document.querySelector('[role=dialog]')).toBeNull();
            } else {
                reject(new Error('network'));
                await flush();
                expect(document.querySelector('[role=dialog]')).not.toBeNull();
                // A server failure is a toast (#282).
                expect(useUIStore().toasts).toHaveLength(1);
                expect(
                    document.querySelector('[data-modal-close]'),
                ).not.toBeNull();
                await click('Save');
                expect(api.patch).toHaveBeenCalledTimes(2);
                expect(document.querySelector('[role=dialog]')).toBeNull();
            }
        },
    );
    it('restockers can edit names but are not offered price editing', async () => {
        useAuthStore().user = {
            userId: 'restock',
            username: 'restock',
            roles: [Role.Restocker],
        };
        await mount();
        await openProduct();
        expect(document.body.textContent).not.toContain('Selling price (₱)');
        await type('Product name', 'renamed milk');
        await click('Save');
        expect(api.patch).toHaveBeenCalledWith('/products', {
            updates: [{ product: 'p1', update: { name: 'RENAMED MILK' } }],
        });
    });
    it('keeps failed edits open with an error', async () => {
        api.patch.mockRejectedValue(new Error('network'));
        await mount();
        await openProduct();
        await click('Save');
        expect(document.querySelector('[role=dialog]')).not.toBeNull();
        expect(useUIStore().toasts).toHaveLength(1);
    });
    it('confirms archiving and cancellation does not write', async () => {
        await mount();
        await rowAction('Archive');
        await click('Cancel');
        expect(api.patch).not.toHaveBeenCalled();
        await rowAction('Archive');
        const buttons = [...document.querySelectorAll('[role=dialog] button')];
        (
            buttons.find(
                (b) => b.textContent?.trim() === 'Archive',
            ) as HTMLButtonElement
        ).click();
        await flush();
        expect(api.patch).toHaveBeenCalledWith('/products', {
            updates: [{ product: 'p1', update: { isActive: false } }],
        });
    });
});

it('validates product names and prices before saving', async () => {
    useAuthStore().user = {
        userId: 'admin',
        username: 'admin',
        roles: [Role.Admin],
    };
    await mount();
    await openProduct();
    await type('Product name', ' ');
    await click('Save');
    expect(api.patch).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Enter a valid product name.');
    await type('Product name', 'milk');
    await type('Selling price (₱)', '0');
    await click('Save');
    expect(api.patch).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Enter a valid selling price.');
});
it('restores archived products after confirmation', async () => {
    useAuthStore().user = {
        userId: 'admin',
        username: 'admin',
        roles: [Role.Admin],
    };
    api.get.mockResolvedValue({
        data: {
            data: [
                {
                    _id: 'p1',
                    EAN: '4006381333931',
                    name: 'milk',
                    price: 5000,
                    isActive: false,
                },
            ],
            totalItems: 1,
        },
    });
    await mount();
    await rowAction('Restore');
    const confirm = [...document.querySelectorAll('[role=dialog] button')].find(
        (b) => b.textContent?.trim() === 'Restore',
    ) as HTMLButtonElement;
    confirm.click();
    await flush();
    expect(api.patch).toHaveBeenCalledWith('/products', {
        updates: [{ product: 'p1', update: { isActive: true } }],
    });
});

it('restocker sets measured reorder settings without gaining price permission', async () => {
    useAuthStore().user = {
        userId: 'restocker',
        username: 'restocker',
        roles: [Role.Restocker],
    };
    api.get.mockResolvedValue({
        data: {
            data: [
                {
                    _id: 'rice',
                    EAN: '4006381333931',
                    name: 'rice',
                    price: 18000,
                    unit: UnitOfMeasure.KG,
                },
            ],
            totalItems: 1,
        },
    });
    await mount();
    await openProduct('rice');
    expect(document.body.textContent).not.toContain('Selling price (₱)');
    await type('Low stock at (kg)', '0.450');
    await type('Restock amount (kg)', '2.500');
    await click('Save');
    expect(api.patch).toHaveBeenCalledWith('/products', {
        updates: [
            {
                product: 'rice',
                update: {
                    name: 'RICE',
                    reorderLevel: 450,
                    reorderQuantity: 2500,
                },
            },
        ],
    });
});
it('rejects fractional pieces, negative levels and blank reorder quantities before saving', async () => {
    useAuthStore().user = {
        userId: 'r',
        username: 'r',
        roles: [Role.Restocker],
    };
    await mount();
    await openProduct();
    for (const [label, value, message] of [
        ['Low stock at (pc)', '0.5', 'Enter a valid low stock level.'],
        ['Low stock at (pc)', '-1', 'Enter a valid low stock level.'],
        ['Restock amount (pc)', '', 'Enter a positive restock amount.'],
    ]) {
        await type('Low stock at (pc)', '10');
        await type('Restock amount (pc)', '10');
        await type(label!, value!);
        await click('Save');
        expect(api.patch).not.toHaveBeenCalled();
        expect(document.body.textContent).toContain(message);
    }
});

describe('columns and row menu (#172)', () => {
    const menuItems = () =>
        [...document.querySelectorAll('[role=menuitem]')].map((b) =>
            b.textContent?.trim(),
        );
    it('puts Product first, then Category, Stock, Low stock at and Price (#581)', async () => {
        await mount();
        const titles = [...document.querySelectorAll('thead th')].map((th) =>
            headerText(th),
        );
        expect(titles.slice(0, 5)).toEqual([
            'Product',
            'Category',
            'Stock',
            'Low stock at',
            'Price',
        ]);
        expect(titles).not.toContain('History');
    });
    it('offers an Adjuster only Stock history, which opens the history', async () => {
        useAuthStore().user = {
            userId: 'a',
            username: 'a',
            roles: [Role.Adjuster],
        };
        await mount();
        const trigger = document.querySelector<HTMLButtonElement>(
            'button[aria-label="Actions for milk"]',
        )!;
        expect(trigger.className).toContain('w-11 h-11');
        trigger.click();
        await flush();
        expect(menuItems()).toEqual(['Stock history']);
        await rowAction('Stock history');
        expect(selectedTab()).toBe('tab-history');
    });
    it('opens from the keyboard and gives the focus back to the trigger', async () => {
        useAuthStore().user = {
            userId: 'admin',
            username: 'admin',
            roles: [Role.Admin],
        };
        await mount();
        const trigger = document.querySelector<HTMLButtonElement>(
            'button[aria-label="Actions for milk"]',
        )!;
        trigger.focus();
        trigger.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
        );
        await flush();
        expect(menuItems()).toEqual(['Stock history', 'Archive']);
        expect(document.activeElement?.textContent?.trim()).toBe(
            'Stock history',
        );
        document.activeElement!.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        );
        await flush();
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).toBe(trigger);
        trigger.click();
        await flush();
        const archive = [
            ...document.querySelectorAll<HTMLButtonElement>('[role=menuitem]'),
        ].find((b) => b.textContent?.trim() === 'Archive')!;
        archive.focus();
        archive.click();
        await flush();
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
        // The confirmation still asks before anything is written.
        expect(document.querySelector('[role=dialog]')).not.toBeNull();
        expect(api.patch).not.toHaveBeenCalled();
        await click('Cancel');
        await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
    });
});

describe('product list scans (#214)', () => {
    const SCAN = '4006381333931';
    function answer(found: object | null) {
        api.get.mockImplementation((url) =>
            url === `/products/${SCAN}`
                ? found
                    ? Promise.resolve({ data: found })
                    : Promise.reject(notFound())
                : Promise.resolve({ data: { data: [], totalItems: 0 } }),
        );
    }
    function notFound() {
        return new AxiosError('x', '404', undefined, undefined, {
            status: 404,
            statusText: '',
            headers: {},
            config: { headers: new AxiosHeaders() },
            data: {},
        });
    }
    const archived = {
        _id: 'p1',
        EAN: SCAN,
        name: 'milk',
        price: 5000,
        isActive: false,
    };
    const listParams = () =>
        api.get.mock.calls
            .filter(([url]) => url === '/inventories')
            .map(([, config]) => config?.params);
    async function scanInto(label: string) {
        await type(label, SCAN);
        api.get.mockClear();
        field(label).form!.requestSubmit();
        await flush();
    }

    it('opens the panel on Details for a product editor, archived too, and searches the list once', async () => {
        useAuthStore().user = { username: 'r', roles: [Role.Restocker] };
        answer(archived);
        await mount();
        await scanInto('Search name or barcode');
        expect(selectedTab()).toBe('tab-details');
        expect(params()[0]).toEqual({ includeArchived: true });
        // An archived product switches the status to All (#444).
        expect(listParams()).toEqual([
            expect.objectContaining({ page: 1, EAN: SCAN, status: 'all' }),
        ]);
    });

    it('shows an archived scanned row under All; Clear Filters returns to Active', async () => {
        useAuthStore().user = { username: 'r', roles: [Role.Restocker] };
        api.get.mockImplementation((url, config) =>
            url === `/products/${SCAN}`
                ? Promise.resolve({ data: archived })
                : Promise.resolve({
                      data:
                          config?.params?.EAN &&
                          config?.params?.status === 'all'
                              ? { data: [archived], totalItems: 1 }
                              : { data: [], totalItems: 0 },
                  }),
        );
        await mount();
        await scanInto('Search name or barcode');
        expect(listParams()).toHaveLength(1);
        await click('Cancel');
        expect(
            document.querySelector('[data-testid=row-ean]')?.textContent,
        ).toBe(SCAN);
        api.get.mockClear();
        await click('Clear Filters');
        expect(listParams()).toEqual([
            expect.objectContaining({ page: 1, status: 'active' }),
        ]);
        expect(listParams()[0]?.EAN).toBeFalsy();
    });

    it('pages with the scanned code after a scan', async () => {
        useAuthStore().user = { username: 'r', roles: [Role.Restocker] };
        api.get.mockImplementation((url) =>
            url === `/products/${SCAN}`
                ? Promise.resolve({ data: { ...archived, isActive: true } })
                : Promise.resolve({ data: { data: [], totalItems: 40 } }),
        );
        await mount();
        await scanInto('Search name or barcode');
        await click('Cancel');
        api.get.mockClear();
        await click('Next');
        expect(listParams()).toEqual([
            expect.objectContaining({ page: 2, EAN: SCAN }),
        ]);
        expect(listParams()[0]?.name).toBeFalsy();
    });

    it('drops a late lookup after a newer search', async () => {
        useAuthStore().user = { username: 'r', roles: [Role.Restocker] };
        const OTHER = '4006381333948';
        const late: Record<
            string,
            { ok: (v: { data: unknown }) => void; fail: (e: unknown) => void }
        > = {};
        api.get.mockImplementation((url) =>
            url.startsWith('/products/')
                ? new Promise((ok, fail) => {
                      late[url] = { ok, fail };
                  })
                : Promise.resolve({ data: { data: [], totalItems: 0 } }),
        );
        await mount();
        await type('Search name or barcode', SCAN);
        api.get.mockClear();
        field('Search name or barcode').form!.requestSubmit();
        await flush();
        await type('Search name or barcode', OTHER);
        field('Search name or barcode').form!.requestSubmit();
        await flush();
        // The newer lookup answers first: nothing found, so it searches.
        late[`/products/${OTHER}`]!.fail(notFound());
        await flush();
        late[`/products/${SCAN}`]!.ok({ data: archived });
        await flush();
        expect(selectedTab()).toBeNull();
        expect(listParams()).toEqual([
            expect.objectContaining({ page: 1, EAN: OTHER }),
        ]);
    });

    it('shows the opened row in the list; Clear Filters clears it (#444)', async () => {
        useAuthStore().user = { username: 'r', roles: [Role.Restocker] };
        const active = { ...archived, isActive: true };
        api.get.mockImplementation((url, config) =>
            url === `/products/${SCAN}`
                ? Promise.resolve({ data: active })
                : Promise.resolve({
                      data: config?.params?.EAN
                          ? { data: [active], totalItems: 1 }
                          : { data: [], totalItems: 0 },
                  }),
        );
        await mount();
        await scanInto('Search name or barcode');
        expect(selectedTab()).toBe('tab-details');
        const lists = listParams();
        expect(lists).toEqual([
            expect.objectContaining({ page: 1, EAN: SCAN }),
        ]);
        expect(lists[0]?.name).toBeFalsy();
        expect(
            document.querySelector('[data-testid=row-ean]')?.textContent,
        ).toBe(SCAN);
        await click('Cancel');
        expect(
            document.querySelector('[data-testid=row-ean]')?.textContent,
        ).toBe(SCAN);
        api.get.mockClear();
        await click('Clear Filters');
        expect(listParams()).toHaveLength(1);
        expect(listParams()[0]?.EAN).toBeFalsy();
        expect(document.querySelector('[data-testid=row-ean]')).toBeNull();
    });

    it('opens the panel on Stock history for an Adjuster, from the name box too', async () => {
        useAuthStore().user = { username: 'a', roles: [Role.Adjuster] };
        answer(archived);
        await mount();
        await scanInto('Search name or barcode');
        expect(selectedTab()).toBe('tab-history');
        // The same EAN and reorder level tiles as Inventory (#258).
        const tiles = document.querySelector(
            '[data-testid="stock-history-tiles"]',
        )!.textContent!;
        expect(tiles).toContain(`EAN${SCAN}`);
        expect(tileValue('Low stock at')).toBe(
            formatQuantity(
                reorderLevelOf({ unit: UnitOfMeasure.PIECE }),
                UnitOfMeasure.PIECE,
            ),
        );
    });

    it('falls back to the filtered search without one exact match', async () => {
        useAuthStore().user = { username: 'r', roles: [Role.Restocker] };
        answer(null);
        await mount();
        await scanInto('Search name or barcode');
        expect(selectedTab()).toBeNull();
        expect(params()).toEqual([
            { includeArchived: true },
            expect.objectContaining({ page: 1, EAN: SCAN, status: 'active' }),
        ]);
    });
});

describe('shared table pieces (#242)', () => {
    const row = () =>
        document.querySelector<HTMLElement>('tr[data-row-click]')!;
    const dialogText = () =>
        document.querySelector('[role=dialog]')?.textContent ?? '';
    function as(roles: Role[]) {
        useAuthStore().user = { userId: 'u', username: 'u', roles };
    }
    it('merges the EAN under the name and drops the EAN column', async () => {
        await mount();
        const titles = [...document.querySelectorAll('thead th')].map((th) =>
            headerText(th),
        );
        expect(titles).not.toContain('EAN');
        // The product status is the Archived badge in the cell (#581).
        expect(titles).not.toContain('Status');
        const cell = row().querySelector('th, td')!;
        expect(cell.textContent).toContain('milk');
        expect(cell.querySelector('[data-testid=row-ean]')?.textContent).toBe(
            '4006381333931',
        );
    });
    it.each([
        [undefined, null, ''],
        [true, null, ''],
        [false, 'Archived', 'bg-paper'],
    ])('isActive %s shows %s', async (isActive, label, cls) => {
        api.get.mockResolvedValue({
            data: {
                data: [
                    {
                        _id: 'p1',
                        EAN: '4006381333931',
                        name: 'milk',
                        price: 5000,
                        isActive,
                    },
                ],
                totalItems: 1,
            },
        });
        await mount();
        const badge = document.querySelector('[data-testid=product-status]');
        if (label === null) return expect(badge).toBeNull();
        expect(badge!.textContent?.trim()).toBe(label);
        expect(badge!.classList).toContain(cls);
    });
    it('filters status with a dropdown sending the same values', async () => {
        await mount();
        const select = selectField('Product status');
        expect(
            [...select.options].map((option) => option.textContent?.trim()),
        ).toEqual(['Active', 'Archived', 'All']);
        expect(select.value).toBe('active');
        for (const value of ['archived', 'all', 'active']) {
            api.get.mockClear();
            select.value = value;
            select.dispatchEvent(new Event('change'));
            await flush();
            expect(params()).toEqual([
                expect.objectContaining({ page: 1, status: value }),
            ]);
        }
    });
    it.each([
        [[Role.Admin], 'tab-details'],
        [[Role.Restocker], 'tab-details'],
        [[Role.Adjuster], 'tab-history'],
    ])('a row click for %s opens the panel on %s', async (roles, tab) => {
        as(roles);
        await mount();
        const hint = document.getElementById(
            row().getAttribute('aria-describedby')!,
        )!.textContent;
        expect(hint).toBe('Press Enter to open the product');
        row().click();
        await flush();
        expect(selectedTab()).toBe(tab);
        expect(dialogText()).toContain('milk');
    });
    it.each(['Enter', ' '])('the row opens with %j', async (key) => {
        as([Role.Adjuster]);
        await mount();
        row().focus();
        row().dispatchEvent(
            new KeyboardEvent('keydown', { key, bubbles: true }),
        );
        await flush();
        expect(selectedTab()).toBe('tab-history');
    });
    it('the row menu works without opening the row', async () => {
        as([Role.Admin]);
        await mount();
        await rowAction('Archive');
        expect(dialogText()).toContain('Archive product?');
        expect(selectedTab()).toBeNull();
        expect(document.querySelectorAll('[role=dialog]')).toHaveLength(1);
    });
});
