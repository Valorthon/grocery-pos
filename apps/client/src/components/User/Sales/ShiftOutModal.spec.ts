import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inFooter } from '@/testing/form-dom';
import { type App, createApp, nextTick } from 'vue';
import { createPinia, type Pinia, setActivePinia } from 'pinia';
import { AxiosError, type AxiosResponse } from 'axios';
import {
    DEFAULT_TERMINAL,
    ErrorCode,
    ShiftStatus,
    type ZReadReport,
} from '@grocery-pos/contracts';
import { useCartStore } from '@/stores/cart';
import { useShiftStore } from '@/stores/shift';
import { Color, useUIStore } from '@/stores/ui';
import ShiftOutModal from './ShiftOutModal.vue';
import ZReadReportView from './ZReadReportView.vue';
import {
    blockingTerminalList,
    blockingTerminals,
    closeErrorText,
    COUNTS_INVALID,
    offlinePendingText,
} from './shift';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/axios', () => ({ default: api }));

const REPORT: ZReadReport = {
    shiftId: 'shift1',
    cashierName: 'ana',
    terminal: DEFAULT_TERMINAL,
    openedAt: '2026-09-25T00:00:00.000Z',
    closedAt: '2026-09-25T08:00:00.000Z',
    closedByName: 'boss',
    closedByAdmin: true,
    sales: {
        count: 4,
        gross: 175_000,
        discounts: { count: 1, amount: 10_000 },
        voids: { count: 1, amount: 20_000 },
        refunds: { count: 0, amount: 0 },
        net: 155_000,
    },
    tenders: { cash: 95_000, gcash: 80_000 },
    drawer: {
        openingFloat: 100_000,
        cashIn: 20_000,
        cashDrops: 50_000,
        reversalPayouts: { count: 1, amount: 20_000 },
        expectedCash: 145_000,
        countedCash: 144_000,
        overShort: -1_000,
    },
    movements: [],
};

let app: App | null = null;
let pinia: Pinia;

beforeEach(() => {
    localStorage.clear();
    pinia = createPinia();
    setActivePinia(pinia);
    api.get.mockReset();
    api.post.mockReset();
});

afterEach(() => {
    app?.unmount();
    app = null;
    document.body.innerHTML = '';
});

async function flush() {
    for (let i = 0; i < 5; i++) await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (let i = 0; i < 5; i++) await nextTick();
}

function mount(component: object, props: Record<string, unknown> = {}) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(component, props);
    app.use(pinia);
    app.mount(host);
}

/** Types `pieces` into the count field of the first denomination (₱1,000). */
async function countThousands(pieces: number) {
    await typeCount('1000', String(pieces));
}

async function typeCount(id: string, text: string) {
    const input = document.querySelector<HTMLInputElement>(
        `[data-testid="count-${id}"]`,
    )!;
    input.value = text;
    input.dispatchEvent(new Event('input'));
    await flush();
}

describe('ShiftOutModal (blind close, issue #2)', () => {
    async function openModal() {
        const shift = useShiftStore();
        shift.activeShift = {
            _id: 'shift1',
            status: ShiftStatus.OPEN,
            cashierName: 'ana',
            terminal: DEFAULT_TERMINAL,
            openedAt: '2026-09-25T00:00:00.000Z',
            openingFloat: 100_000,
            movements: [],
            onThisTerminal: true,
        };
        shift.loaded = true;
        mount(ShiftOutModal);
        shift.shiftOutOpen = true;
        await flush();
        return shift;
    }

    it('tabs through the counts only, not − and + (#558)', async () => {
        await openModal();
        const tabbable = [
            ...document.querySelectorAll<HTMLElement>(
                '[data-testid^="count-minus-"], [data-testid^="count-plus-"], input[data-testid^="count-"]',
            ),
        ].filter((el) => el.tabIndex >= 0);
        expect(tabbable.length).toBeGreaterThan(0);
        expect(tabbable.every((el) => el.tagName === 'INPUT')).toBe(true);
    });

    it('warns about parked tickets and requires a carry or discard choice', async () => {
        const cart = useCartStore();
        cart.setOwner('ana');
        cart.add({
            product: 'p1',
            EAN: '2000000000015',
            name: 'milk',
            unitPrice: 100,
        });
        cart.park('', 'shift1');
        const shift = await openModal();
        await countThousands(1);
        expect(document.body.textContent).toContain(
            '1 parked ticket is still open',
        );
        document
            .querySelector<HTMLButtonElement>(
                '[data-testid="shift-out-confirm"]',
            )!
            .click();
        await flush();
        expect(api.post).not.toHaveBeenCalled();
        expect(
            document.querySelector('[data-testid="shift-out-error"]')
                ?.textContent,
        ).toContain('Choose');
        expect(inFooter('shift-out-error')).toBe(true);
        const carry = document.querySelector<HTMLInputElement>(
            'input[value="carry"]',
        )!;
        carry.checked = true;
        carry.dispatchEvent(new Event('change'));
        await flush();
        api.post.mockResolvedValue({ data: REPORT });
        document
            .querySelector<HTMLButtonElement>(
                '[data-testid="shift-out-confirm"]',
            )!
            .click();
        await flush();
        expect(shift.activeShift).toBeNull();
        expect(cart.parked[0].shiftId).toBeNull();
    });
    it('names several parked tickets in the plural', async () => {
        const cart = useCartStore();
        cart.setOwner('ana');
        for (const product of ['p1', 'p2']) {
            cart.add({
                product,
                EAN: '2000000000015',
                name: 'milk',
                unitPrice: 100,
            });
            cart.park('', 'shift1');
        }
        await openModal();
        expect(cart.parked).toHaveLength(2);
        expect(document.body.textContent).toContain(
            '2 parked tickets are still open',
        );
    });
    it('cancelling shift close preserves parked tickets and clears the choice on reopen', async () => {
        const cart = useCartStore();
        cart.setOwner('ana');
        cart.add({
            product: 'p1',
            EAN: '2000000000015',
            name: 'milk',
            unitPrice: 100,
        });
        cart.park('', 'shift1');
        const shift = await openModal();
        const discard = document.querySelector<HTMLInputElement>(
            'input[value="discard"]',
        )!;
        discard.checked = true;
        discard.dispatchEvent(new Event('change'));
        await flush();
        [...document.querySelectorAll('button')]
            .find((b) => b.textContent?.trim() === 'Cancel')!
            .click();
        await flush();
        expect(cart.parked).toHaveLength(1);
        expect(api.post).not.toHaveBeenCalled();
        shift.shiftOutOpen = true;
        await flush();
        expect(
            document.querySelector<HTMLInputElement>('input[value="discard"]')!
                .checked,
        ).toBe(false);
    });

    it('shows only what was counted: no expected cash, no variance', async () => {
        await openModal();
        await countThousands(2);

        const text = document.body.textContent ?? '';
        expect(
            document.querySelector('[data-testid="counted-cash"]')?.textContent,
        ).toContain('2,000.00');
        expect(text).not.toMatch(/variance|expected|over|short/i);
        // The opening float is not echoed back either.
        expect(text).not.toContain('1,000.00');
    });

    it('submits the counts, not a total, and shows the server’s Z-read', async () => {
        const shift = await openModal();
        api.post.mockResolvedValue({ data: REPORT });
        await countThousands(2);

        document
            .querySelector<HTMLButtonElement>(
                '[data-testid="shift-out-confirm"]',
            )!
            .click();
        await flush();

        expect(api.post).toHaveBeenCalledWith('/shifts/current/close', {
            counts: { '1000': 2 },
        });
        expect(shift.zRead).toEqual(REPORT);
        expect(shift.activeShift).toBeNull();
        expect(shift.shiftOutOpen).toBe(false);
    });

    it('starts from an empty count every time it opens', async () => {
        const shift = await openModal();
        await countThousands(2);
        await typeCount('500', '1.5');

        shift.shiftOutOpen = false;
        await flush();
        shift.shiftOutOpen = true;
        await flush();

        expect(
            document.querySelector('[data-testid="counted-cash"]')?.textContent,
        ).toContain('0.00');
        expect(
            document.querySelector<HTMLInputElement>(
                '[data-testid="count-1000"]',
            )!.value,
        ).toBe('');
        expect(document.querySelector('[data-testid^="count-error-"]')).toBe(
            null,
        );
    });

    it('does not submit a count with a refused field', async () => {
        await openModal();
        await countThousands(2);
        await typeCount('500', '1.5');

        document
            .querySelector<HTMLButtonElement>(
                '[data-testid="shift-out-confirm"]',
            )!
            .click();
        await flush();

        expect(api.post).not.toHaveBeenCalled();
        expect(
            document.querySelector('[data-testid="shift-out-error"]')
                ?.textContent,
        ).toContain(COUNTS_INVALID);
    });

    it('keeps the modal open with the server’s message when the close fails', async () => {
        const shift = await openModal();
        api.post.mockRejectedValue(new Error('offline'));

        document
            .querySelector<HTMLButtonElement>(
                '[data-testid="shift-out-confirm"]',
            )!
            .click();
        await flush();

        expect(shift.shiftOutOpen).toBe(true);
        expect(shift.activeShift).not.toBeNull();
        expect(
            document.querySelector('[data-testid="shift-out-error"]')
                ?.textContent,
        ).toContain('Could not close the shift');
    });
});

describe('a close refused from another terminal (#509)', () => {
    it('closes the modal, marks the shift as elsewhere and toasts the server’s reason', async () => {
        const message =
            'Your shift is open on Lane 2. Close it there, or ask an admin to force-close.';
        const shift = useShiftStore();
        shift.activeShift = {
            _id: 'shift1',
            status: ShiftStatus.OPEN,
            cashierName: 'ana',
            terminal: 'Lane 2',
            openedAt: '2026-09-25T00:00:00.000Z',
            openingFloat: 100_000,
            movements: [],
            onThisTerminal: true,
        };
        shift.loaded = true;
        const ui = useUIStore();
        const toast = vi.spyOn(ui, 'queueMessage');
        mount(ShiftOutModal);
        shift.shiftOutOpen = true;
        await flush();
        await typeCount('1000', '1');
        api.get.mockReturnValue(new Promise(() => undefined));
        api.post.mockRejectedValue(
            new AxiosError('failed', 'ERR_BAD_REQUEST', undefined, null, {
                status: 409,
                data: {
                    statusCode: 409,
                    error: ErrorCode.SHIFT_OTHER_TERMINAL,
                    message,
                    details: { terminal: 'Lane 2' },
                },
            } as AxiosResponse),
        );
        document
            .querySelector<HTMLButtonElement>(
                '[data-testid="shift-out-confirm"]',
            )!
            .click();
        await flush();

        expect(shift.shiftOutOpen).toBe(false);
        expect(shift.otherTerminalNotice).toBe(message);
        expect(toast).toHaveBeenCalledWith(Color.ERROR, message);
    });
});

describe('a close refused by offline terminals (#143)', () => {
    const SERVER_MESSAGE =
        'Offline mode is still on for this shift on at least one terminal.';

    function refusal(details: unknown, error = ErrorCode.OFFLINE_PENDING) {
        return new AxiosError('failed', 'ERR_BAD_REQUEST', undefined, null, {
            status: 409,
            data: {
                statusCode: 409,
                error,
                message: SERVER_MESSAGE,
                timestamp: '2026-11-07T00:00:00.000Z',
                path: '/v1/shifts/current/close',
                details,
                requestId: 'r1',
            },
        } as AxiosResponse);
    }

    async function refusedWith(err: unknown): Promise<string> {
        const shift = useShiftStore();
        shift.activeShift = {
            _id: 'shift1',
            status: ShiftStatus.OPEN,
            cashierName: 'ana',
            terminal: DEFAULT_TERMINAL,
            openedAt: '2026-09-25T00:00:00.000Z',
            openingFloat: 100_000,
            movements: [],
            onThisTerminal: true,
        };
        shift.loaded = true;
        mount(ShiftOutModal);
        shift.shiftOutOpen = true;
        await flush();
        await typeCount('1000', '1');
        api.post.mockRejectedValue(err);
        document
            .querySelector<HTMLButtonElement>(
                '[data-testid="shift-out-confirm"]',
            )!
            .click();
        await flush();
        expect(shift.shiftOutOpen).toBe(true);
        return (
            document.querySelector('[data-testid="shift-out-error"]')
                ?.textContent ?? ''
        );
    }

    it('names one blocking terminal in the singular', async () => {
        const text = await refusedWith(refusal({ terminals: 1 }));
        expect(text).toContain(
            '1 terminal still has offline mode on for this shift.',
        );
        expect(text).toContain('ask an admin to force-close');
    });

    it('names several blocking terminals in the plural', async () => {
        const text = await refusedWith(refusal({ terminals: 2 }));
        expect(text).toContain(
            '2 terminals still have offline mode on for this shift.',
        );
    });

    it('falls back to the server message without a count', async () => {
        const text = await refusedWith(refusal(null));
        expect(text).toContain(SERVER_MESSAGE);
        expect(text).not.toMatch(/terminals? still ha/);
    });

    it('reads the count only from a well-formed OFFLINE_PENDING body', () => {
        expect(blockingTerminals(refusal({ terminals: 3 }))).toBe(3);
        for (const details of [
            null,
            {},
            { terminals: 0 },
            { terminals: -1 },
            { terminals: 1.5 },
            { terminals: '2' },
        ]) {
            expect(blockingTerminals(refusal(details))).toBeNull();
        }
        expect(
            blockingTerminals(refusal({ terminals: 2 }, ErrorCode.CONFLICT)),
        ).toBeNull();
        expect(blockingTerminals(new Error('offline'))).toBeNull();
        expect(closeErrorText(refusal({ terminals: 2 }), 'x')).toBe(
            offlinePendingText(2),
        );
    });

    it('names each blocking terminal with its label or short id and lease time (#454)', async () => {
        const text = await refusedWith(
            refusal({
                terminals: 2,
                blocking: [
                    {
                        terminal: 'AAAA0001',
                        label: 'Counter 2',
                        leasedAt: '2026-11-23T03:00:00.000Z',
                    },
                    {
                        terminal: 'BBBB0002',
                        leasedAt: '2026-11-23T02:00:00.000Z',
                    },
                ],
            }),
        );
        expect(text).toContain(
            'Still on: Counter 2 (terminal AAAA0001), offline mode on since Nov 23, 2026, 11:00 AM; Terminal BBBB0002, offline mode on since Nov 23, 2026, 10:00 AM.',
        );
        expect(text).toContain('2 terminals still have');
    });

    it('names at most five terminals, then counts the rest', () => {
        const blocking = Array.from({ length: 7 }, (_, i) => ({
            terminal: `T000000${i}`,
            leasedAt: 'x',
        }));
        const text = offlinePendingText(7, blocking);
        expect(text).toContain(
            'Still on: Terminal T0000000; Terminal T0000001; Terminal T0000002; Terminal T0000003; Terminal T0000004; and 2 more.',
        );
        expect(text).not.toContain('T0000005');
    });

    it('drops malformed blocking entries', () => {
        expect(
            blockingTerminalList(
                refusal({
                    terminals: 1,
                    blocking: [
                        null,
                        { terminal: 1, leasedAt: 'x' },
                        { terminal: 'A', leasedAt: 'x', label: 3 },
                        { terminal: 'OK', leasedAt: 'x' },
                    ],
                }),
            ),
        ).toEqual([{ terminal: 'OK', leasedAt: 'x' }]);
        expect(blockingTerminalList(refusal({ terminals: 1 }))).toEqual([]);
        expect(blockingTerminalList(new Error('x'))).toEqual([]);
    });
});

describe('ZReadReportView', () => {
    it('shows the server’s figures as sent, including who force-closed it', async () => {
        mount(ZReadReportView, { report: REPORT });
        await flush();

        const text = document.body.textContent ?? '';
        expect(text).toContain('Shift Close Report (Z-Read)');
        expect(text).not.toMatch(/official/i);
        expect(
            document.querySelector('[data-testid="zread-expected"]')
                ?.textContent,
        ).toContain('1,450.00');
        const overShort = document.querySelector(
            '[data-testid="zread-over-short"]',
        )?.textContent;
        expect(overShort).toContain('SHORT');
        expect(overShort).toContain('10.00');
        expect(
            document.querySelector('[data-testid="zread-closed-by-admin"]')
                ?.textContent,
        ).toContain('boss');
        expect(text).toContain('1,750.00'); // gross
        expect(text).toContain('800.00'); // GCash
    });

    it('does not flag a cashier’s own close as an admin close', async () => {
        mount(ZReadReportView, {
            report: { ...REPORT, closedByAdmin: false, closedByName: 'ana' },
        });
        await flush();

        expect(
            document.querySelector('[data-testid="zread-closed-by-admin"]'),
        ).toBeNull();
    });
});
