import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    headerClasses,
    inFooter,
    openDates,
    openMoreFilters,
} from '@/testing/form-dom';
import { type App, createApp, nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import {
    DEFAULT_TERMINAL,
    type ShiftListItem,
    ShiftStatus,
} from '@grocery-pos/contracts';
import { COUNTS_INVALID } from '@/components/User/Sales/shift';
import ShiftsIndex from './Index.vue';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/axios', () => ({ default: api }));
const router = vi.hoisted(() => ({
    query: {} as Record<string, string>,
    push: vi.fn(),
    replace: vi.fn(),
}));
vi.mock('vue-router', () => ({
    useRouter: () => ({ push: router.push, replace: router.replace }),
    useRoute: () => ({ query: router.query }),
}));

const OPEN_SHIFT: ShiftListItem = {
    _id: 'shift1',
    status: ShiftStatus.OPEN,
    cashierName: 'ana',
    terminal: DEFAULT_TERMINAL,
    openedAt: '2026-09-25T00:00:00.000Z',
    closedAt: null,
    openingFloat: 100_000,
    report: null,
};

let app: App | null = null;

beforeEach(() => {
    setActivePinia(createPinia());
    api.get.mockReset();
    api.post.mockReset();
    api.get.mockResolvedValue({ data: { data: [OPEN_SHIFT], totalItems: 1 } });
});

afterEach(() => {
    router.query = {};
    router.push.mockReset();
    router.replace.mockReset();
    app?.unmount();
    app = null;
    document.body.innerHTML = '';
});

async function flush() {
    for (let i = 0; i < 5; i++) await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (let i = 0; i < 5; i++) await nextTick();
}

async function typeCount(id: string, text: string) {
    const input = document.querySelector<HTMLInputElement>(
        `[data-testid="count-${id}"]`,
    )!;
    input.value = text;
    input.dispatchEvent(new Event('input'));
    await flush();
}

function forceCloseButton(): HTMLButtonElement {
    return [...document.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('Force-close shift'),
    )!;
}

async function answerConfirm(label: string) {
    [...document.querySelectorAll('button')]
        .find((b) => b.textContent?.trim() === label)!
        .click();
    await flush();
}

/** The shift dialog's own close (×), not a leaving confirmation's. */
function shiftModalClose(): Element | undefined {
    return [...document.querySelectorAll('[data-modal-close]')].find(
        (b) => !b.closest('[role="dialog"]')?.textContent?.includes('?'),
    );
}

function errorText(): string | undefined {
    return document.querySelector('[data-testid="force-close-error"]')
        ?.textContent;
}

describe('Shifts admin force-close (issue #25)', () => {
    it('refuses a count with a flagged field, and clears that once edited', async () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        app = createApp(ShiftsIndex);
        app.use(createPinia());
        app.mount(host);
        await flush();

        [...document.querySelectorAll('tr')]
            .find((tr) => tr.textContent?.includes('ana'))!
            .click();
        await flush();

        await typeCount('1000', '2');
        await typeCount('500', '1.5');
        forceCloseButton().click();
        await flush();

        expect(api.post).not.toHaveBeenCalled();
        expect(errorText()).toContain(COUNTS_INVALID);
        expect(inFooter('force-close-error')).toBe(true);
        expect(
            document
                .querySelector('[data-testid="force-close-error"]')
                ?.getAttribute('role'),
        ).toBe('alert');

        await typeCount('500', '1');
        expect(errorText()).toBeUndefined();
    });
});

describe('Shifts force-close while closing (issue #22)', () => {
    it('cannot be dismissed while the close is in flight', async () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        app = createApp(ShiftsIndex);
        app.use(createPinia());
        app.mount(host);
        await flush();
        [...document.querySelectorAll('tr')]
            .find((tr) => tr.textContent?.includes('ana'))!
            .click();
        await flush();

        let fail!: (e: Error) => void;
        api.post.mockReturnValue(new Promise((_, reject) => (fail = reject)));
        await typeCount('1000', '1');
        forceCloseButton().click();
        await flush();
        await answerConfirm('Force-close');
        expect(api.post).toHaveBeenCalled();

        expect(shiftModalClose()).toBeUndefined();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        document
            .querySelector('.fixed.inset-0')!
            .dispatchEvent(new MouseEvent('mousedown'));
        await flush();
        expect(document.querySelector('[role="dialog"]')).not.toBeNull();

        // A refused close leaves the dialog open, dismissable again.
        fail(new Error('offline'));
        await flush();
        expect(shiftModalClose()).toBeDefined();
    });
});

describe('Shifts force-close confirmation (issue #143)', () => {
    it('asks first, naming the cashier, and Go back posts nothing', async () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        app = createApp(ShiftsIndex);
        app.use(createPinia());
        app.mount(host);
        await flush();
        [...document.querySelectorAll('tr')]
            .find((tr) => tr.textContent?.includes('ana'))!
            .click();
        await flush();
        await typeCount('1000', '1');

        forceCloseButton().click();
        await flush();
        expect(document.body.textContent).toContain('Force-close shift?');
        expect(document.body.textContent).toContain("Close ana's shift");
        expect(document.body.textContent).toContain("can't be undone");
        await answerConfirm('Go back');
        expect(api.post).not.toHaveBeenCalled();

        api.post.mockReturnValue(new Promise(() => undefined));
        forceCloseButton().click();
        await flush();
        await answerConfirm('Force-close');
        expect(api.post).toHaveBeenCalledWith('/shifts/shift1/close', {
            counts: { '1000': 1 },
        });
    });
});

describe('Shifts table design (#243)', () => {
    async function mount() {
        const host = document.createElement('div');
        document.body.appendChild(host);
        app = createApp(ShiftsIndex);
        app.use(createPinia());
        app.mount(host);
        await flush();
    }

    it('filters All / Open / Closed with the same query values', async () => {
        await mount();
        const group = document.querySelector(
            '[role="group"][aria-label="Status"]',
        )!;
        const buttons = [
            ...group.querySelectorAll<HTMLButtonElement>('button'),
        ];
        expect(buttons.map((b) => b.textContent?.trim())).toEqual([
            'All shifts',
            'Open',
            'Closed',
        ]);
        expect(buttons[0].getAttribute('aria-pressed')).toBe('true');
        const statusParam = () =>
            (
                api.get.mock.calls[api.get.mock.calls.length - 1] as [
                    string,
                    { params: object },
                ]
            )[1].params;
        expect(statusParam()).not.toHaveProperty('status');
        for (const [i, value] of [
            [1, ShiftStatus.OPEN],
            [2, ShiftStatus.CLOSED],
        ] as const) {
            buttons[i].click();
            await flush();
            expect(statusParam()).toMatchObject({ status: value, page: 1 });
        }
        buttons[0].click();
        await flush();
        expect(statusParam()).not.toHaveProperty('status');
    });

    it('badges open green and closed neutral', async () => {
        api.get.mockResolvedValue({
            data: {
                data: [
                    OPEN_SHIFT,
                    {
                        ...OPEN_SHIFT,
                        _id: 'shift2',
                        status: ShiftStatus.CLOSED,
                    },
                ],
                totalItems: 2,
            },
        });
        await mount();
        const badges = [
            ...document.querySelectorAll('[data-testid="shift-status"]'),
        ];
        expect(badges.map((b) => [b.textContent?.trim(), b.className])).toEqual(
            [
                ['Open', expect.stringContaining('bg-success-bg')],
                ['Closed', expect.stringContaining('bg-paper')],
            ],
        );
        expect(document.body.textContent).toContain(
            'Press Enter to open the shift report',
        );
    });
    it('keeps the main columns on screen on phones (#625)', async () => {
        await mount();
        expect(headerClasses('Closed')).toEqual(
            expect.arrayContaining(['hidden', 'sm:table-cell']),
        );
        expect(headerClasses('Terminal')).toEqual(
            expect.arrayContaining(['hidden', 'md:table-cell']),
        );
        expect(headerClasses('Opened')).toEqual(
            expect.arrayContaining(['hidden', 'sm:table-cell']),
        );
        for (const shown of ['Cashier', 'Status'])
            expect(headerClasses(shown)).not.toContain('hidden');
        // #627: when it opened, under the cashier on phones.
        const meta = document.querySelector('[data-testid="row-meta"]')!;
        expect(meta.className).toContain('sm:hidden');
        expect(meta.textContent!.trim()).not.toBe('');
    });
});

describe('Shifts filters and links (#586)', () => {
    const ID = 'ab'.repeat(12);
    const CLOSED_SHIFT: ShiftListItem = {
        ...OPEN_SHIFT,
        _id: ID,
        status: ShiftStatus.CLOSED,
    };

    function serve() {
        api.get.mockImplementation((url: string) => {
            if (url === '/users')
                return Promise.resolve({
                    data: { data: [{ _id: 'u1', name: 'ana' }], totalItems: 1 },
                });
            if (url === '/settings/today')
                return Promise.resolve({
                    data: { today: '2026-11-10', timezone: 'Asia/Manila' },
                });
            if (url === `/shifts/${ID}`)
                return Promise.resolve({ data: CLOSED_SHIFT });
            if (url === '/shifts')
                return Promise.resolve({
                    data: { data: [OPEN_SHIFT], totalItems: 1 },
                });
            return Promise.resolve({ data: { data: [], totalItems: 0 } });
        });
    }

    async function mount() {
        const host = document.createElement('div');
        document.body.appendChild(host);
        app = createApp(ShiftsIndex);
        app.use(createPinia());
        app.mount(host);
        await flush();
        return host;
    }

    const params = () =>
        (
            api.get.mock.calls
                .filter(([url]) => url === '/shifts')
                .slice(-1)[0] as [string, { params: object }]
        )[1].params;
    const button = (text: string) =>
        [...document.querySelectorAll('button')].find(
            (b) => b.textContent?.trim() === text,
        );

    it('filters by date preset and cashier; Clear Filters resets both', async () => {
        serve();
        await mount();
        expect(button('Clear Filters')?.disabled).toBe(true);
        await openDates();
        const preset =
            document.querySelector<HTMLSelectElement>('#shifts-preset')!;
        preset.value = 'Today';
        preset.dispatchEvent(new Event('change'));
        await flush();
        expect(params()).toEqual({
            page: 1,
            limit: 10,
            dateFrom: '2026-11-10',
            dateTo: '2026-11-10',
        });
        await openMoreFilters();
        const cashier =
            document.querySelector<HTMLSelectElement>('#shifts-cashier')!;
        cashier.value = 'u1';
        cashier.dispatchEvent(new Event('change'));
        await flush();
        expect(params()).toMatchObject({ cashier: 'u1', page: 1 });
        button('Clear Filters')!.click();
        await flush();
        expect(params()).toEqual({ page: 1, limit: 10 });
    });

    it('applies ?status= from a link, cleared by Clear Filters', async () => {
        router.query = { status: ShiftStatus.OPEN };
        serve();
        await mount();
        expect(params()).toMatchObject({ status: ShiftStatus.OPEN });
        expect(button('Clear Filters')?.disabled).toBe(false);
        button('Clear Filters')!.click();
        await flush();
        expect(params()).not.toHaveProperty('status');
        expect(router.replace).toHaveBeenCalledWith({ query: {} });
    });

    it('opens ?id= in its dialog, whose View sales opens Sales history', async () => {
        router.query = { id: ID };
        serve();
        await mount();
        expect(api.get).toHaveBeenCalledWith(`/shifts/${ID}`);
        const view = document.querySelector<HTMLButtonElement>(
            '[data-testid="shift-view-sales"]',
        )!;
        expect(view.textContent?.trim()).toBe('View sales');
        view.click();
        await flush();
        expect(router.push).toHaveBeenCalledWith({
            name: 'SalesHistory',
            query: { shift: ID },
        });
    });
});
