import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type App, createApp } from 'vue';
import { createPinia, type Pinia, setActivePinia } from 'pinia';
import { AxiosError, AxiosHeaders, type AxiosResponse } from 'axios';
import {
    click,
    field,
    fieldError,
    flush,
    pick,
    selectField,
    type,
    openDates,
    headerText,
} from '@/testing/form-dom';
import { DATE_RANGE_REVERSED } from '@/utils/rules';
import { useUIStore } from '@/stores/ui';
import { Role } from '@grocery-pos/contracts';
import { useAuthStore } from '@/stores/auth';
import Index from './Index.vue';
import type { ApiGet } from '@/testing/api-mock';

const api = vi.hoisted(() => ({ get: vi.fn<ApiGet>() }));
vi.mock('@/axios', () => ({ default: api }));
vi.mock('vue-router', () => ({
    useRouter: () => ({ push: vi.fn() }),
    useRoute: () => ({
        name: 'X',
        meta: { title: 'Restock history' },
        query: {},
    }),
}));

function httpError(status: number, message: string): AxiosError {
    const config = { headers: new AxiosHeaders() };
    return new AxiosError('Request failed', 'ERR_BAD_REQUEST', config, {}, {
        status,
        statusText: '',
        headers: {},
        config,
        data: { statusCode: status, message },
    } as AxiosResponse);
}

const RESTOCK = {
    _id: 'r1',
    description: 'weekly delivery',
    restockedBy: { name: 'rex' },
    totalCost: 10_000,
    createdAt: '2026-09-25T01:00:00.000Z',
};

let app: App | null = null;
let pinia: Pinia;

beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    api.get.mockReset();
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
    app.use(pinia);
    app.mount(host);
    await flush();
    return host;
}

const tableError = () =>
    document.querySelector<HTMLElement>('[data-testid="table-error"]');

describe('restock history errors (issue #18)', () => {
    it('shows a failed fetch in the table and retries it', async () => {
        let fail = true;
        api.get.mockImplementation((url: string) => {
            if (url === '/restocks/users') return Promise.resolve({ data: [] });
            if (fail) {
                return Promise.reject(httpError(503, 'Service unavailable'));
            }
            return Promise.resolve({
                data: { data: [RESTOCK], totalItems: 1 },
            });
        });
        const host = await mount();

        expect(tableError()?.textContent).toContain('Service unavailable');
        expect(document.querySelector('.animate-pulse')).toBeNull();

        fail = false;
        await click('Retry');

        expect(tableError()).toBeNull();
        expect(host.textContent).toContain('weekly delivery');
    });

    it('catches a malformed row instead of spinning forever', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        api.get.mockImplementation((url: string) =>
            Promise.resolve({
                data:
                    url === '/restocks/users'
                        ? []
                        : {
                              data: [null],
                              totalItems: 1,
                          },
            }),
        );
        await mount();

        expect(tableError()?.textContent).toContain(
            'Could not load the receipts.',
        );
        expect(log).toHaveBeenCalledWith(expect.any(TypeError));
        expect(document.querySelector('.animate-pulse')).toBeNull();
    });

    it('lists a restock whose restocker account is gone as N/A (#27)', async () => {
        // `restockedBy` is populated by name, and null once the user is
        // gone (contracts RestockRow): a valid row, not a failed load.
        api.get.mockImplementation((url: string) =>
            Promise.resolve({
                data:
                    url === '/restocks/users'
                        ? []
                        : {
                              data: [{ ...RESTOCK, restockedBy: null }],
                              totalItems: 1,
                          },
            }),
        );
        const host = await mount();

        expect(tableError()).toBeNull();
        expect(host.textContent).toContain('weekly delivery');
        expect(host.textContent).toContain('N/A');
    });

    it('hides the pager beside the error: its page count is stale', async () => {
        let fail = false;
        api.get.mockImplementation((url: string) => {
            if (url === '/restocks/users') return Promise.resolve({ data: [] });
            if (fail) return Promise.reject(httpError(500, 'Boom'));
            return Promise.resolve({
                data: { data: [RESTOCK], totalItems: 30 },
            });
        });
        await mount();
        expect(document.body.textContent).toContain('Page 1 / 3');

        fail = true;
        await click('Next');

        expect(tableError()).not.toBeNull();
        expect(document.body.textContent).not.toContain('Page ');
        expect(
            [...document.querySelectorAll('button')].some(
                (b) => b.textContent?.trim() === 'Next',
            ),
        ).toBe(false);
    });

    it('reports a failed user filter as a toast and still lists', async () => {
        api.get.mockImplementation((url: string) =>
            url === '/restocks/users'
                ? Promise.reject(httpError(500, 'Internal server error'))
                : Promise.resolve({
                      data: { data: [RESTOCK], totalItems: 1 },
                  }),
        );
        const host = await mount();

        expect(useUIStore().toasts.map((t) => t.lines)).toEqual([
            ['Internal server error'],
        ]);
        expect(host.textContent).toContain('weekly delivery');
    });
});

describe('restock history filters and paging (issue #20)', () => {
    const USERS = [
        { _id: 'u1', name: 'rex' },
        { _id: 'u2', name: 'sam' },
    ];

    function serve(totalItems = 60) {
        api.get.mockImplementation((url: string) =>
            Promise.resolve({
                data:
                    url === '/restocks/users'
                        ? USERS
                        : url === '/settings/today'
                          ? { today: '2026-11-10', timezone: 'Asia/Manila' }
                          : { data: [RESTOCK], totalItems },
            }),
        );
    }

    /** The params of every GET /restocks since the last clear. */
    const listCalls = () =>
        api.get.mock.calls
            .filter(([url]) => url === '/restocks')
            .map(([, config]) => config?.params);

    const selects = () => [...document.querySelectorAll('select')];
    const userFilter = () => selects()[0]!;
    const pageSize = () => selects().slice(-1)[0]!;

    async function choose(select: HTMLSelectElement, value: string) {
        select.value = value;
        select.dispatchEvent(new Event('change'));
        await flush();
    }

    it('lists by the picked user, and by everyone again from "All users"', async () => {
        serve();
        await mount();
        const filter = userFilter();
        expect(filter.options[filter.selectedIndex]?.textContent).toContain(
            'All users',
        );
        api.get.mockClear();

        await choose(filter, 'u2');
        expect(listCalls()).toEqual([
            expect.objectContaining({ page: 1, restockedBy: 'u2' }),
        ]);

        api.get.mockClear();
        await choose(filter, '');
        expect(listCalls()).toHaveLength(1);
        expect(listCalls()[0]?.restockedBy).toBeUndefined();
    });

    it('goes back to page 1, in one request, when a filter changes on page 2', async () => {
        serve();
        await mount();
        await click('Next');
        expect(listCalls().slice(-1)[0]).toMatchObject({ page: 2 });
        api.get.mockClear();

        await choose(userFilter(), 'u1');

        expect(listCalls()).toEqual([
            expect.objectContaining({ page: 1, restockedBy: 'u1' }),
        ]);
    });

    it('goes back to page 1 when the page size changes', async () => {
        serve();
        await mount();
        await click('Next');
        await click('Next');
        await click('Next');
        expect(listCalls().slice(-1)[0]).toMatchObject({ page: 4, limit: 10 });
        api.get.mockClear();

        await choose(pageSize(), '50');

        expect(listCalls()).toEqual([
            expect.objectContaining({ page: 1, limit: 50 }),
        ]);
    });

    it('refuses a reversed date range on the To field and does not send it', async () => {
        serve();
        await mount();
        await openDates();
        await type('From', '2026-03-02');
        await flush();
        expect(field('To').getAttribute('min')).toBe('2026-03-02');
        api.get.mockClear();

        await type('To', '2026-03-01');
        await flush();

        expect(fieldError('To')).toBe(DATE_RANGE_REVERSED);
        expect(listCalls()).toEqual([]);

        // Paging keeps the range the list was last loaded with.
        await click('Next');
        expect(listCalls()).toEqual([
            expect.objectContaining({
                page: 2,
                dateFrom: '2026-03-02',
                dateTo: undefined,
            }),
        ]);
        api.get.mockClear();

        await type('To', '2026-03-05');
        await flush();

        expect(fieldError('To')).toBe('');
        expect(listCalls()).toEqual([
            expect.objectContaining({
                page: 1,
                dateFrom: '2026-03-02',
                dateTo: '2026-03-05',
            }),
        ]);
    });

    it('applies a user pick while the range is reversed, with the last valid range', async () => {
        serve();
        await mount();
        await openDates();
        await type('From', '2026-03-02');
        await flush();
        await type('To', '2026-03-01');
        await flush();
        api.get.mockClear();

        await choose(userFilter(), 'u2');

        expect(fieldError('To')).toBe(DATE_RANGE_REVERSED);
        expect(listCalls()).toEqual([
            expect.objectContaining({
                page: 1,
                restockedBy: 'u2',
                dateFrom: '2026-03-02',
                dateTo: undefined,
            }),
        ]);
    });

    it('clears every filter with one request', async () => {
        serve();
        await mount();
        await openDates();
        await choose(userFilter(), 'u1');
        await type('From', '2026-03-02');
        await flush();
        api.get.mockClear();

        await click('Clear Filters');

        expect(listCalls()).toHaveLength(1);
        expect(listCalls()[0]).toMatchObject({
            page: 1,
            restockedBy: undefined,
            dateFrom: undefined,
            dateTo: undefined,
        });
        expect(
            userFilter().options[userFilter().selectedIndex]?.textContent,
        ).toContain('All users');
    });

    describe('restock history date presets (#215)', () => {
        const clearButton = () =>
            [...document.querySelectorAll('button')].find((b) =>
                b.textContent?.includes('Clear Filters'),
            )!;

        it('a preset sets both dates from the server today and loads page 1 once', async () => {
            serve();
            await mount();
            await openDates();
            await click('Next');
            api.get.mockClear();

            await pick('Dates', 'Last week');

            expect(api.get).toHaveBeenCalledWith('/settings/today');
            expect(listCalls()).toEqual([
                expect.objectContaining({
                    page: 1,
                    dateFrom: '2026-11-02',
                    dateTo: '2026-11-08',
                }),
            ]);
            expect(field('From').value).toBe('2026-11-02');
            expect(field('To').value).toBe('2026-11-08');
        });

        it('a manual date edit switches the preset to Custom', async () => {
            serve();
            await mount();
            await openDates();
            await pick('Dates', 'Today');
            await type('From', '2026-11-01');
            await flush();
            expect(selectField('Dates').value).toBe('Custom');
            expect(listCalls().slice(-1)[0]).toMatchObject({
                dateFrom: '2026-11-01',
                dateTo: '2026-11-10',
            });
        });

        it('Clear Filters is disabled at defaults, enabled by a preset or deep link, and resets the preset', async () => {
            serve();
            await mount();
            await openDates();
            expect(clearButton().disabled).toBe(true);
            await pick('Dates', 'This month');
            expect(clearButton().disabled).toBe(false);
            api.get.mockClear();

            await click('Clear Filters');

            expect(listCalls()).toEqual([
                expect.objectContaining({
                    page: 1,
                    dateFrom: undefined,
                    dateTo: undefined,
                }),
            ]);
            expect(field('From').value).toBe('');
            expect(selectField('Dates').value).not.toBe('This month');
            expect(clearButton().disabled).toBe(true);
            expect(document.querySelector('[data-chip]')).toBeNull();
        });
    });
});

describe('restock history dates (issue #24)', () => {
    it("shows the restock's time in the store timezone", async () => {
        api.get.mockImplementation((url: string) =>
            Promise.resolve({
                data:
                    url === '/restocks/users'
                        ? []
                        : {
                              // 16:30 UTC on the 24th is 00:30 on the 25th
                              // in Manila.
                              data: [
                                  {
                                      ...RESTOCK,
                                      createdAt: '2026-09-24T16:30:00.000Z',
                                  },
                              ],
                              totalItems: 1,
                          },
            }),
        );
        const host = await mount();
        expect(host.textContent?.replace(/\s+/g, ' ')).toContain(
            'Sep 25, 2026, 12:30 AM',
        );
    });
});

describe('supplier receipt history', () => {
    it('shows receipt supplier and invoice while retaining unknown legacy history', async () => {
        api.get.mockImplementation((url: string) =>
            Promise.resolve({
                data:
                    url === '/restocks/users'
                        ? []
                        : {
                              data: [
                                  {
                                      ...RESTOCK,
                                      supplier: {
                                          _id: 'supplier',
                                          name: 'Dairy Farm',
                                      },
                                      invoiceNumber: 'DR-7',
                                  },
                                  {
                                      ...RESTOCK,
                                      _id: 'legacy',
                                      description: 'Old receipt',
                                  },
                              ],
                              totalItems: 2,
                          },
            }),
        );
        const host = await mount();
        expect(host.textContent).toContain('Dairy Farm');
        expect(host.textContent).toContain('DR-7');
        expect(host.textContent).toContain('Unknown supplier');
        expect(host.textContent).toContain('Old receipt');
    });
});

describe('restock history at 375px (issue #208)', () => {
    it('shows only Description, Total Cost and Date below md', async () => {
        api.get.mockResolvedValue({ data: { data: [], totalItems: 0 } });
        await mount();
        const ths = Array.from(document.querySelectorAll('thead th'));
        const shown = ths
            .filter((th) => !th.className.split(/\s+/).includes('hidden'))
            .map((th) => headerText(th));
        expect(shown).toEqual(['Description', 'Total Cost', 'Date']);
        const breakpoint = (title: string) =>
            ths
                .find((th) => headerText(th) === title)!
                .className.split(/\s+/)
                .find((c) => c.endsWith(':table-cell'));
        expect(breakpoint('Supplier')).toBe('md:table-cell');
        for (const title of ['Invoice / DR', 'Purchase order', 'Restocked By'])
            expect(breakpoint(title)).toBe('lg:table-cell');
    });

    it('shows the purchase order in the details dialog, linked for restockers', async () => {
        useAuthStore().user = {
            userId: 'r',
            username: 'r',
            roles: [Role.Restocker],
        };
        api.get.mockImplementation((url: string) =>
            Promise.resolve({
                data:
                    url === '/restocks/users'
                        ? []
                        : url.startsWith('/restocks/details')
                          ? { data: [], totalItems: 0 }
                          : {
                                data: [
                                    {
                                        ...RESTOCK,
                                        purchaseOrder:
                                            '64b000000000000000abcdef',
                                    },
                                ],
                                totalItems: 1,
                            },
            }),
        );
        await mount();
        document.querySelector<HTMLElement>('tbody tr')!.click();
        await flush();
        const cell = document.querySelector(
            '[data-testid="restock-purchase-order"]',
        );
        expect(cell?.textContent).toContain('PO-00ABCDEF');
        expect(
            cell?.querySelector('[data-testid="purchase-order-link"]'),
        ).not.toBeNull();
    });

    it('shows the reference without a link for viewers who cannot open orders', async () => {
        useAuthStore().user = { userId: 'a', username: 'a', roles: [] };
        api.get.mockImplementation((url: string) =>
            Promise.resolve({
                data:
                    url === '/restocks/users'
                        ? []
                        : url.startsWith('/restocks/details')
                          ? { data: [], totalItems: 0 }
                          : {
                                data: [
                                    {
                                        ...RESTOCK,
                                        purchaseOrder:
                                            '64b000000000000000abcdef',
                                    },
                                ],
                                totalItems: 1,
                            },
            }),
        );
        await mount();
        document.querySelector<HTMLElement>('tbody tr')!.click();
        await flush();
        const cell = document.querySelector(
            '[data-testid="restock-purchase-order"]',
        );
        expect(cell?.textContent).toContain('PO-00ABCDEF');
        expect(
            cell?.querySelector('[data-testid="purchase-order-link"]'),
        ).toBeNull();
    });
});
