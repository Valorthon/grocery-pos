import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type App, createApp, nextTick } from 'vue';
import { createPinia, type Pinia, setActivePinia } from 'pinia';
import { DEFAULT_TERMINAL, ShiftStatus } from '@grocery-pos/contracts';
import { storePresentation } from '@/settings/presentation';
import { useShiftStore } from '@/stores/shift';
import {
    type ModalEntry,
    pushModal,
    removeModal,
} from '@/components/ui/modal-stack';
import SellerDashboard from './SellerDashboard.vue';
import { formatShiftDuration } from './shift-duration';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/axios', () => ({ default: api }));
const push = vi.hoisted(() => vi.fn());
vi.mock('vue-router', () => ({
    useRouter: () => ({ push }),
    useRoute: () => ({ meta: { title: 'Dashboard' }, matched: [] }),
}));

let app: App | null = null;
let pinia: Pinia;

async function flush() {
    for (let i = 0; i < 5; i++) await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (let i = 0; i < 5; i++) await nextTick();
}

function mount() {
    const host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(SellerDashboard);
    app.use(pinia);
    app.mount(host);
}

beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    api.get.mockReset();
    push.mockReset();
});

afterEach(() => {
    app?.unmount();
    app = null;
    document.body.innerHTML = '';
});

describe('SellerDashboard (issue #2)', () => {
    it('shows no drawer cash during a shift: the cashier counts blind', async () => {
        const shift = useShiftStore();
        shift.activeShift = {
            _id: 's1',
            status: ShiftStatus.OPEN,
            cashierName: 'ana',
            terminal: DEFAULT_TERMINAL,
            openedAt: '2026-09-25T00:00:00.000Z',
            openingFloat: 100_000,
            movements: [],
            onThisTerminal: true,
        };
        shift.loaded = true;

        mount();
        await flush();

        const text = document.body.textContent ?? '';
        expect(text).toContain('Shift open');
        expect(text).not.toMatch(/drawer cash/i);
        expect(text).not.toContain('₱');
        expect(text).not.toMatch(/expected|variance|over\/short|total|sales/i);
    });

    it('reopens the last shift report from the server', async () => {
        const report = { shiftId: 's0' };
        api.get.mockResolvedValue({ data: { report } });
        const shift = useShiftStore();
        shift.loaded = true;

        mount();
        await flush();
        document
            .querySelector<HTMLButtonElement>(
                '[data-testid="last-shift-report"]',
            )!
            .click();
        await flush();

        expect(api.get).toHaveBeenCalledWith('/shifts/last-closed');
        expect(shift.zRead).toEqual(report);
    });
});

const openShift = {
    _id: 's1',
    status: ShiftStatus.OPEN,
    cashierName: 'ana',
    terminal: DEFAULT_TERMINAL,
    openedAt: '2026-09-25T00:00:00.000Z',
    openingFloat: 100_000,
    movements: [],
    onThisTerminal: true,
};

describe('SellerDashboard shift hero (#167)', () => {
    it('shows a loading state until the shift is known', async () => {
        mount();
        await flush();
        expect(
            document.querySelector('[data-testid="shift-loading"]'),
        ).not.toBeNull();
        expect(
            document.querySelector('[data-testid="start-shift"]'),
        ).toBeNull();
        expect(
            document.querySelector('[data-testid="go-to-register"]'),
        ).toBeNull();
    });

    it('has one h1 and an open shift with opened-at, duration and the register as the main action', async () => {
        vi.useFakeTimers({
            toFake: ['Date', 'setInterval', 'clearInterval'],
        });
        vi.setSystemTime(new Date('2026-09-25T02:05:30.000Z'));
        // A store zone unlike any dev machine's: proves store, not browser, time.
        const saved = storePresentation.value;
        storePresentation.value = { ...saved, timezone: 'Pacific/Kiritimati' };
        try {
            const shift = useShiftStore();
            shift.activeShift = openShift;
            shift.loaded = true;
            mount();
            await flush();

            expect(document.querySelectorAll('h1')).toHaveLength(1);
            expect(
                document.querySelector('[data-testid="shift-opened-at"]')!
                    .textContent,
            ).toContain('2:00');
            expect(
                document
                    .querySelector('[data-testid="shift-duration"]')!
                    .textContent!.trim(),
            ).toBe('2h 05m');
            const go = document.querySelector<HTMLButtonElement>(
                '[data-testid="go-to-register"]',
            )!;
            expect(go.className).toContain('bg-citrus-500');
            expect(go.className).toContain('min-h-11');
            const end = document.querySelector<HTMLButtonElement>(
                '[data-testid="end-shift"]',
            )!;
            expect(end.className).not.toContain('citrus');
            expect(document.querySelectorAll('.bg-citrus-500')).toHaveLength(1);
            go.click();
            expect(push).toHaveBeenCalledWith({ name: 'Sell' });
            end.click();
            expect(shift.shiftOutOpen).toBe(true);

            vi.advanceTimersByTime(60_000);
            await flush();
            expect(
                document
                    .querySelector('[data-testid="shift-duration"]')!
                    .textContent!.trim(),
            ).toBe('2h 06m');
            app!.unmount();
            app = null;
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            storePresentation.value = saved;
            vi.useRealTimers();
        }
    });

    it('shows an inline error with Retry when the shift check fails, keeping Last Z-read', async () => {
        const shift = useShiftStore();
        api.get.mockRejectedValueOnce(new Error('503'));
        await expect(shift.fetchCurrent()).rejects.toThrow();
        expect(shift.loadError).toBe(true);
        mount();
        await flush();
        expect(
            document.querySelector('[data-testid="shift-load-error"]'),
        ).not.toBeNull();
        expect(
            document.querySelector('[data-testid="shift-loading"]'),
        ).toBeNull();
        expect(
            document.querySelector('[data-testid="last-shift-report"]'),
        ).not.toBeNull();

        api.get.mockResolvedValueOnce({ data: { shift: openShift } });
        document
            .querySelector<HTMLButtonElement>('[data-testid="shift-retry"]')!
            .click();
        await flush();
        expect(api.get).toHaveBeenLastCalledWith('/shifts/current');
        expect(shift.loadError).toBe(false);
        expect(
            document.querySelector('[data-testid="shift-load-error"]'),
        ).toBeNull();
        expect(document.body.textContent).toContain('Shift open');
    });

    it('names the terminal a shift is bound to and offers no register, drawer or close here (#509)', async () => {
        const shift = useShiftStore();
        shift.activeShift = {
            ...openShift,
            terminal: 'Lane 2',
            onThisTerminal: false,
        };
        shift.loaded = true;
        mount();
        await flush();

        const notice = document.querySelector(
            '[data-testid="shift-other-terminal"]',
        )!;
        expect(notice.getAttribute('role')).toBe('alert');
        expect(notice.textContent!.trim()).toBe(
            'Your shift is open on Lane 2. Close it there, or ask an admin to force-close.',
        );
        expect(
            document.querySelector('[data-testid="go-to-register"]'),
        ).toBeNull();
        expect(document.querySelector('[data-testid="end-shift"]')).toBeNull();
        expect(
            document.querySelector('[data-testid="start-shift"]'),
        ).toBeNull();
        expect(
            document.querySelector('[data-testid="last-shift-report"]'),
        ).not.toBeNull();
    });

    it('offers Start shift when no shift is open', async () => {
        const shift = useShiftStore();
        shift.loaded = true;
        mount();
        await flush();
        expect(document.body.textContent).toContain('No open shift');
        expect(document.querySelector('[data-testid="end-shift"]')).toBeNull();
        document
            .querySelector<HTMLButtonElement>('[data-testid="start-shift"]')!
            .click();
        expect(shift.shiftInOpen).toBe(true);
    });
});

describe('SellerDashboard keyboard (#642)', () => {
    const openShift = (shift: ReturnType<typeof useShiftStore>) => {
        shift.activeShift = {
            _id: 's1',
            status: ShiftStatus.OPEN,
            cashierName: 'ana',
            terminal: DEFAULT_TERMINAL,
            openedAt: '2026-09-25T00:00:00.000Z',
            openingFloat: 100_000,
            movements: [],
            onThisTerminal: true,
        };
        shift.loaded = true;
    };
    const press = (code: string, repeat = false) => {
        const event = new KeyboardEvent('keydown', {
            code,
            key: code.slice(3).toLowerCase(),
            altKey: true,
            repeat,
            bubbles: true,
            cancelable: true,
        });
        window.dispatchEvent(event);
        return event;
    };
    const byTestId = (id: string) =>
        document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

    it('focuses Start shift once the shift is known; Alt+G starts one', async () => {
        const shift = useShiftStore();
        mount();
        await flush();
        expect(document.activeElement).toBe(document.body);
        shift.loaded = true;
        await flush();
        const start = byTestId('start-shift');
        expect(document.activeElement).toBe(start);
        expect(start?.getAttribute('aria-keyshortcuts')).toBe('Alt+G');
        expect(start?.textContent).toContain('Alt+G');

        expect(press('KeyG').defaultPrevented).toBe(true);
        expect(shift.shiftInOpen).toBe(true);
    });

    it('focuses Go to register with a shift open; Alt+G goes there, first press only', async () => {
        openShift(useShiftStore());
        mount();
        await flush();
        expect(document.activeElement).toBe(byTestId('go-to-register'));
        press('KeyG', true);
        expect(push).not.toHaveBeenCalled();
        press('KeyG');
        expect(push).toHaveBeenCalledWith({ name: 'Sell' });
    });

    it('leaves Alt+G alone while the shift is unknown or on another terminal', async () => {
        const shift = useShiftStore();
        mount();
        await flush();
        expect(press('KeyG').defaultPrevented).toBe(false);
        openShift(shift);
        shift.activeShift!.onThisTerminal = false;
        shift.activeShift!.terminal = 'Lane 2';
        await flush();
        expect(shift.otherTerminalNotice).toBeTruthy();
        expect(press('KeyG').defaultPrevented).toBe(false);
        expect(push).not.toHaveBeenCalled();
        expect(shift.shiftInOpen).toBe(false);
    });

    it('opens the last Z-read with Alt+Z', async () => {
        const report = { shiftId: 's0' };
        api.get.mockResolvedValue({ data: { report } });
        useShiftStore().loaded = true;
        mount();
        await flush();
        const button = byTestId('last-shift-report');
        expect(button?.getAttribute('aria-keyshortcuts')).toBe('Alt+Z');
        const shift = useShiftStore();
        expect(press('KeyZ').defaultPrevented).toBe(true);
        await flush();
        expect(api.get).toHaveBeenCalledTimes(1);
        expect(shift.zRead).toEqual(report);
    });

    it('ignores Alt+Z while the report loads and a held Alt+Z', async () => {
        let resolve: (v: unknown) => void = () => {};
        api.get.mockReturnValue(new Promise((r) => (resolve = r)));
        useShiftStore().loaded = true;
        mount();
        await flush();
        expect(press('KeyZ', true).defaultPrevented).toBe(false);
        expect(press('KeyZ').defaultPrevented).toBe(true);
        await flush();
        expect(press('KeyZ').defaultPrevented).toBe(false);
        expect(api.get).toHaveBeenCalledTimes(1);
        resolve({ data: { report: null } });
        await flush();
    });

    it('leaves Alt+G and Alt+Z alone while a modal is open', async () => {
        const shift = useShiftStore();
        shift.loaded = true;
        mount();
        await flush();
        const el = document.createElement('div');
        document.body.appendChild(el);
        const entry: ModalEntry = {
            root: () => el,
            panel: () => el,
            closable: () => true,
            close: () => {},
            opener: null,
        };
        pushModal(entry);
        try {
            expect(press('KeyG').defaultPrevented).toBe(false);
            expect(press('KeyZ').defaultPrevented).toBe(false);
            expect(shift.shiftInOpen).toBe(false);
            expect(api.get).not.toHaveBeenCalled();
        } finally {
            removeModal(entry);
        }
    });

    it('takes no initial focus when something already has it, and only on the first load', async () => {
        const other = document.createElement('button');
        document.body.appendChild(other);
        other.focus();
        const shift = useShiftStore();
        mount();
        shift.loaded = true;
        await flush();
        expect(document.activeElement).toBe(other);
        other.blur();
        shift.loaded = false;
        await flush();
        shift.loaded = true;
        await flush();
        expect(document.activeElement).toBe(document.body);
    });
});

describe('formatShiftDuration', () => {
    const t0 = Date.parse('2026-09-25T00:00:00.000Z');
    it('formats minutes and hours', () => {
        expect(formatShiftDuration('2026-09-25T00:00:00.000Z', t0)).toBe('0m');
        expect(
            formatShiftDuration('2026-09-25T00:00:00.000Z', t0 + 59_999),
        ).toBe('0m');
        expect(
            formatShiftDuration('2026-09-25T00:00:00.000Z', t0 + 12 * 60_000),
        ).toBe('12m');
        expect(
            formatShiftDuration(
                '2026-09-25T00:00:00.000Z',
                t0 + 26 * 3_600_000 + 7 * 60_000,
            ),
        ).toBe('26h 07m');
    });
    it('never goes negative and ignores a bad date', () => {
        expect(
            formatShiftDuration('2026-09-25T00:00:00.000Z', t0 - 60_000),
        ).toBe('0m');
        expect(formatShiftDuration('nope', t0)).toBe('');
    });
});
