import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type App, createApp, nextTick } from 'vue';
import { createPinia, type Pinia, setActivePinia } from 'pinia';
import { AxiosError, AxiosHeaders } from 'axios';
import {
    DiscountType,
    ErrorCode,
    type OfflinePendingSale,
    PaymentType,
    type ProductView,
    type Receipt,
    type SaleRequest,
    SaleStatus,
    ShiftStatus,
    UnitOfMeasure,
} from '@grocery-pos/contracts';
import { type StoredAttempt, useCartStore } from '@/stores/cart';
import { useOfflineStore } from '@/stores/offline';
import { useShiftStore } from '@/stores/shift';
import {
    MATCHES_DELAY_MS,
    MATCHES_PREFETCH_MS,
} from '@/composables/scan-timing';
import Sell from './Sell.vue';

/*
 * What the register's workflows leave behind and how they recover (#596):
 * the reset after a park, void or sale, answers that arrive late, and the
 * checkout's fallbacks. Key-by-key behaviour is in Sell.spec.ts.
 */

const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() =>
    vi.fn<(url: string, body: SaleRequest) => Promise<{ data: unknown }>>(),
);
vi.mock('@/axios', () => ({ default: { get, post } }));

const MILK = { _id: 'p1', EAN: '2000000000015', name: 'milk', price: 9500 };
const MINTS = { _id: 'p2', EAN: '2000000000022', name: 'mints', price: 2500 };
const RICE = {
    _id: 'p3',
    EAN: '2000000000039',
    name: 'rice',
    price: 18000,
    unit: UnitOfMeasure.KG,
};
const RECEIPT = {
    _id: 's1',
    createdAt: '2026-09-25T00:00:00.000Z',
    status: SaleStatus.COMPLETED,
    paymentType: PaymentType.CASH,
    referenceNumber: null,
    tenders: [{ type: 'CASH', amount: 30000 }],
    amountTendered: 30000,
    changeGiven: 8500,
    cashierName: 'ana',
    items: [{ productName: 'milk', quantity: 2, amount: 19000 }],
    subtotal: 21500,
    discount: null,
    totalAmount: 21500,
};

let app: App | null = null;
let pinia: Pinia;

beforeEach(() => {
    vi.useFakeTimers();
    pinia = createPinia();
    setActivePinia(pinia);
    localStorage.clear();
    useCartStore().setOwner('u-ana');
    useShiftStore().activeShift = {
        _id: 'shift1',
        cashierName: 'ana',
        status: ShiftStatus.OPEN,
        terminal: 'Lane 1',
        openedAt: new Date().toISOString(),
        openingFloat: 10000,
        movements: [],
        onThisTerminal: true,
    };
    serve();
});

afterEach(() => {
    unmount();
    vi.useRealTimers();
});

function unmount() {
    app?.unmount();
    app = null;
    document.body.innerHTML = '';
}

/** Answers product lookups; the live search finds nothing by default. */
function serve(
    lookup: (EAN: string) => Promise<unknown> = (EAN) => {
        const found = [MILK, MINTS, RICE].find((p) => p.EAN === EAN);
        return found ? Promise.resolve(found) : Promise.reject(networkError());
    },
    matches: () => Promise<unknown> = () => Promise.resolve([]),
) {
    get.mockImplementation((url: string) =>
        (url === '/products/matches'
            ? matches()
            : lookup(decodeURIComponent(url.split('/').pop()!))
        ).then((data) => ({ data })),
    );
}

function networkError() {
    return new AxiosError('Network Error', 'ERR_NETWORK');
}

function refusal(status: number, error: ErrorCode, details: unknown = null) {
    const config = { headers: new AxiosHeaders() };
    return new AxiosError('Refused', 'ERR_BAD_REQUEST', config, null, {
        status,
        statusText: '',
        data: { statusCode: status, error, message: 'Refused', details },
        headers: {},
        config,
    });
}

function mount() {
    const host = document.createElement('main');
    document.body.appendChild(host);
    app = createApp(Sell);
    app.use(pinia);
    app.mount(host);
}

async function flush() {
    for (let i = 0; i < 8; i++) {
        await Promise.resolve();
        await nextTick();
    }
}

async function settle() {
    await flush();
    await vi.advanceTimersByTimeAsync(500);
    await flush();
}

/** Milk ×2 and mints ×1: ₱215.00. */
function withTicket() {
    for (const [p, quantity] of [
        [MILK, 2],
        [MINTS, 1],
    ] as const)
        useCartStore().add(
            { product: p._id, EAN: p.EAN, name: p.name, unitPrice: p.price },
            quantity,
        );
}

function byId<T extends HTMLElement>(testId: string) {
    return document.querySelector<T>(`[data-testid="${testId}"]`);
}

function box() {
    return byId<HTMLInputElement>('scan-input')!;
}

function quantities() {
    return [
        ...document.querySelectorAll<HTMLInputElement>(
            '[data-testid="line-quantity"]',
        ),
    ];
}

function selectedLines() {
    return document.querySelectorAll('[data-ticket-line][aria-current]').length;
}

function names() {
    return useCartStore().items.map((i) => `${i.quantity}x ${i.name}`);
}

function dialog(title: string) {
    return (
        [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(
            (d) => d.textContent?.includes(title),
        ) ?? null
    );
}

function button(name: string, within: ParentNode = document) {
    const found = [...within.querySelectorAll('button')].find(
        (b) =>
            b.getAttribute('aria-label') === name ||
            b.textContent?.trim().startsWith(name),
    );
    if (!found) throw new Error(`No button "${name}"`);
    return found;
}

async function click(el: HTMLElement) {
    // Vue drops an event older than its listener; the clock is frozen.
    await vi.advanceTimersByTimeAsync(10);
    el.focus();
    el.click();
    await flush();
}

async function fill(el: HTMLInputElement, value: string) {
    el.value = value;
    el.dispatchEvent(new Event('input'));
    await flush();
}

async function press(key: string, init: KeyboardEventInit = {}) {
    (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent('keydown', {
            key,
            bubbles: true,
            cancelable: true,
            ...init,
        }),
    );
    await flush();
}

/** Types into the scan box and presses Enter at once. */
async function enter(text: string) {
    box().focus();
    await fill(box(), text);
    box().form!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
}

/** Tenders ₱300 cash in the open payment dialog. */
async function payCash() {
    const amount = document.activeElement as HTMLInputElement;
    await fill(amount, '300');
    amount.form!.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
    );
    await settle();
}

async function park() {
    await click(button('Park Ticket'));
    await click(button('Park Ticket', dialog('Park ticket')!));
    await settle();
}

/** A miss on screen, text in the box and an Undo pending. */
async function leaveTraces() {
    await enter('bread');
    expect(byId('scan-alert')?.textContent).toContain('No item matching');
    await click(button('Remove mints'));
    expect(byId('undo-bar')).not.toBeNull();
    await click(document.querySelector<HTMLElement>('[data-ticket-line] td')!);
    expect(selectedLines()).toBe(1);
}

describe('Sell what an ended ticket leaves behind (#596)', () => {
    it('a void drops the Undo, a refused quantity, the selection and the message, and keeps the scan box text', async () => {
        withTicket();
        mount();
        await leaveTraces();
        quantities()[0].focus();
        await fill(quantities()[0], '0');
        expect(byId('line-quantity-error')).not.toBeNull();

        await click(byId('void-ticket')!);
        await click(button('Void Ticket', dialog('Void this ticket')!));
        await settle();

        expect(names()).toEqual([]);
        expect(byId('undo-bar')).toBeNull();
        expect(byId('scan-alert')?.textContent?.trim()).toBe('');
        expect(box().value).toBe('bread');
        expect(document.activeElement).toBe(box());

        // The same product again starts clean.
        withTicket();
        await flush();
        expect(quantities()[0].value).toBe('2');
        expect(byId('line-quantity-error')).toBeNull();
        expect(selectedLines()).toBe(0);
    });

    it('a sale drops the Undo and the selection, and keeps the message and the scan box text', async () => {
        withTicket();
        post.mockResolvedValue({ data: RECEIPT });
        mount();
        await leaveTraces();

        await press('F9');
        await payCash();

        expect(dialog('Transaction Complete')).not.toBeNull();
        expect(names()).toEqual([]);
        expect(byId('undo-bar')).toBeNull();
        expect(byId('scan-alert')?.textContent).toContain('No item matching');
        expect(box().value).toBe('bread');
        withTicket();
        await flush();
        expect(selectedLines()).toBe(0);
    });

    it('parking drops all of it, the scan box text and a pending search too', async () => {
        withTicket();
        mount();
        await leaveTraces();
        box().focus();
        await click(button('Park Ticket'));
        // Typed just before confirming: the search has not started yet.
        await fill(box(), 'mi');
        get.mockClear();
        await click(button('Park Ticket', dialog('Park ticket')!));
        await settle();

        expect(useCartStore().parked).toHaveLength(1);
        expect(byId('undo-bar')).toBeNull();
        expect(byId('scan-alert')?.textContent?.trim()).toBe('');
        expect(box().value).toBe('');
        expect(get).not.toHaveBeenCalled();
        withTicket();
        await flush();
        expect(selectedLines()).toBe(0);
    });

    it('a refused quantity keeps the park dialog shut', async () => {
        withTicket();
        mount();
        quantities()[0].focus();
        await fill(quantities()[0], '0');
        await click(button('Park Ticket'));
        expect(dialog('Park ticket')).toBeNull();
        expect(byId('line-quantity-error')).not.toBeNull();
    });

    it.each(['void', 'sale'])(
        'a %s closes the discount; the next ticket starts without it',
        async (end) => {
            withTicket();
            post.mockResolvedValue({ data: RECEIPT });
            mount();
            useCartStore().setDiscount({
                type: DiscountType.FIXED,
                value: 1550,
                reason: 'dented',
            });
            await flush();
            expect(
                document.querySelector<HTMLInputElement>('#discount-amount')
                    ?.value,
            ).toBe('15.50');

            if (end === 'void') {
                await click(byId('void-ticket')!);
                await click(button('Void Ticket', dialog('Void this ticket')!));
            } else {
                await press('F9');
                await payCash();
                await click(button('Next Sale'));
            }
            await settle();
            expect(names()).toEqual([]);
            expect(document.querySelector('#discount-options')).toBeNull();

            withTicket();
            await press('F8');
            await click(button('₱ Amount'));
            expect(
                document.querySelector<HTMLInputElement>('#discount-amount')
                    ?.value,
            ).toBe('');
            expect(useCartStore().discount).toEqual({
                type: DiscountType.FIXED,
                value: 0,
                reason: '',
            });
        },
    );

    it('a resumed ticket shows its own fixed discount, open', async () => {
        withTicket();
        useCartStore().setDiscount({
            type: DiscountType.FIXED,
            value: 1550,
            reason: 'dented',
        });
        mount();
        await park();
        expect(document.querySelector('#discount-options')).toBeNull();

        await click(byId('parked-tickets')!);
        await click(byId('parked-ticket')!);
        await settle();

        expect(names()).toEqual(['2x milk', '1x mints']);
        expect(useCartStore().discount).toEqual({
            type: DiscountType.FIXED,
            value: 1550,
            reason: 'dented',
        });
        expect(
            document.querySelector<HTMLInputElement>('#discount-amount')?.value,
        ).toBe('15.50');
        expect(document.activeElement).toBe(box());
    });
});

describe('Sell ticket edits (#596)', () => {
    it('+ and − buttons drop a refused typed quantity', async () => {
        withTicket();
        mount();
        quantities()[0].focus();
        await fill(quantities()[0], '0');
        await click(button('One more milk'));
        expect(names()[0]).toBe('3x milk');
        expect(quantities()[0].value).toBe('3');
        quantities()[0].focus();
        await fill(quantities()[0], '0');
        await click(button('One less milk'));
        expect(names()[0]).toBe('2x milk');
        expect(byId('line-quantity-error')).toBeNull();
    });

    it('a letter in a quantity goes after the text already in the box, caret at the end', async () => {
        withTicket();
        mount();
        await fill(box(), 'mi');
        quantities()[0].focus();
        await press('l');
        expect(box().value).toBe('mil');
        expect(document.activeElement).toBe(box());
        expect(box().selectionStart).toBe(3);
        expect(box().selectionEnd).toBe(3);
    });

    it('scanning a removed product again drops its Undo, another product keeps it', async () => {
        withTicket();
        mount();
        await click(button('Remove mints'));
        await enter(MILK.EAN);
        expect(byId('undo-bar')).not.toBeNull();
        await enter(MINTS.EAN);
        expect(byId('undo-bar')).toBeNull();
        expect(names()).toEqual(['3x milk', '1x mints']);
    });

    it('an add past the sale limit says so and keeps the text for a retry', async () => {
        serve(() => Promise.resolve({ ...MILK, price: 1_000_000_001 }));
        mount();
        await enter(MILK.EAN);
        expect(byId('scan-alert')?.textContent).toContain("Can't add 1x milk");
        expect(box().value).toBe(MILK.EAN);
        expect(names()).toEqual([]);
    });
});

describe('Sell late answers (#596)', () => {
    /** A lookup answered by hand. */
    function slowLookup() {
        let answer!: (product: unknown) => void;
        serve(() => new Promise((resolve) => (answer = resolve)));
        return (product: unknown) => answer(product);
    }

    it('a lookup answered after logout adds nothing', async () => {
        const answer = slowLookup();
        mount();
        await enter(MILK.EAN);
        useCartStore().reset();
        unmount();
        answer(MILK);
        await flush();
        expect(names()).toEqual([]);
    });

    it('a lookup answered after leaving the register still adds the line, with no error', async () => {
        const answer = slowLookup();
        mount();
        await enter(MILK.EAN);
        unmount();
        answer(MILK);
        await flush();
        expect(names()).toEqual(['1x milk']);
    });

    it.each(['void', 'park'])(
        'a picked match answered after a %s never lands on the next ticket',
        async (end) => {
            let answer!: (product: unknown) => void;
            serve(
                () => new Promise((resolve) => (answer = resolve)),
                () =>
                    Promise.resolve([
                        { product: 'p1', EAN: MILK.EAN, name: 'milk' },
                    ]),
            );
            withTicket();
            mount();
            await enter('milk');
            expect(get).toHaveBeenCalledWith(
                `/products/${MILK.EAN}`,
                expect.anything(),
            );
            if (end === 'void') {
                await click(byId('void-ticket')!);
                await click(button('Void Ticket', dialog('Void this ticket')!));
                await settle();
            } else await park();
            useCartStore().add(
                {
                    product: MINTS._id,
                    EAN: MINTS.EAN,
                    name: MINTS.name,
                    unitPrice: MINTS.price,
                },
                1,
            );
            answer(MILK);
            await flush();
            expect(names()).toEqual(['1x mints']);
        },
    );

    it('a lookup answered while the sale is being recorded is refused', async () => {
        const answer = slowLookup();
        withTicket();
        mount();
        await enter(MILK.EAN);
        useCartStore().lock();
        answer(MILK);
        await flush();
        expect(names()).toEqual(['2x milk', '1x mints']);
        expect(byId('scan-alert')?.textContent).toContain(
            'Wait for the sale to finish recording',
        );
    });

    it('leaving the register cancels a search that has not started', async () => {
        mount();
        box().focus();
        await fill(box(), 'mi');
        unmount();
        await vi.advanceTimersByTimeAsync(MATCHES_DELAY_MS);
        expect(get).not.toHaveBeenCalled();
    });

    it('a weighed line added during a lookup holds the late item', async () => {
        const answer = slowLookup();
        mount();
        await enter(MILK.EAN);
        useCartStore().addWeighed({
            product: RICE._id,
            EAN: RICE.EAN,
            name: RICE.name,
            unitPrice: RICE.price,
            unit: RICE.unit,
        });
        answer(MILK);
        await flush();
        expect(names()).toEqual(['0x rice']);
        expect(byId('scan-alert')?.textContent).toContain(
            'Enter the weight for rice first',
        );
        expect(document.activeElement).toBe(quantities()[0]);
    });
});

describe('Sell lost connection while scanning (#596)', () => {
    it('a lookup without an answer goes offline and adds the cached product', async () => {
        serve(() => Promise.reject(networkError()));
        mount();
        const offline = useOfflineStore();
        const cached = vi
            .spyOn(offline, 'product')
            .mockResolvedValue(MILK as unknown as ProductView);
        await enter(MILK.EAN);
        expect(offline.offline).toBe(true);
        expect(cached).toHaveBeenCalledWith(MILK.EAN);
        expect(names()).toEqual(['1x milk']);
        expect(document.activeElement).toBe(quantities()[0]);
    });

    it('without a cached product it says the lookup failed', async () => {
        serve(() => Promise.reject(networkError()));
        mount();
        await enter(MILK.EAN);
        expect(useOfflineStore().offline).toBe(true);
        expect(byId('scan-alert')?.textContent).toContain(
            'Could not look up that code',
        );
    });

    it('a live search without an answer goes offline and lists cached matches', async () => {
        serve(undefined, () => Promise.reject(networkError()));
        mount();
        const offline = useOfflineStore();
        vi.spyOn(offline, 'matches').mockResolvedValue([
            { product: 'p1', EAN: MILK.EAN, name: 'milk' },
        ]);
        box().focus();
        await fill(box(), 'mi');
        await vi.advanceTimersByTimeAsync(MATCHES_PREFETCH_MS);
        await vi.advanceTimersByTimeAsync(MATCHES_DELAY_MS);
        await flush();
        expect(offline.offline).toBe(true);
        expect(
            document.querySelectorAll('[data-testid="search-match"]'),
        ).toHaveLength(1);
    });

    it('a picked match that cannot be read says so and leaves the ticket', async () => {
        serve(
            () => Promise.reject(networkError()),
            () =>
                Promise.resolve([
                    { product: 'p1', EAN: MILK.EAN, name: 'milk' },
                ]),
        );
        mount();
        await enter('milk');
        expect(byId('scan-alert')?.textContent).toContain(
            '"milk" could not be added',
        );
        expect(names()).toEqual([]);
    });
});

/** `offline.queue` lists the sale as pending, then answers its receipt. */
function queueOffline(beforeAnswer: () => void = () => undefined) {
    const offline = useOfflineStore();
    return vi.spyOn(offline, 'queue').mockImplementation(() => {
        offline.pending = [
            { owner: 'u-ana', receipt: RECEIPT },
        ] as unknown as OfflinePendingSale[];
        beforeAnswer();
        return Promise.resolve(RECEIPT as unknown as Receipt);
    });
}

describe('Sell checkout outcomes (#596)', () => {
    it('settles on the original payment when the ticket was already recorded', async () => {
        withTicket();
        post.mockRejectedValue(
            refusal(409, ErrorCode.SALE_IDEMPOTENCY_MISMATCH, {
                receipt: { ...RECEIPT, paymentType: PaymentType.GCASH },
            }),
        );
        mount();
        await press('F9');
        await payCash();
        expect(dialog('Transaction Complete')).not.toBeNull();
        expect(byId('receipt-notice')?.textContent).toContain(
            'This sale was already recorded with its original payment (GCash (QR))',
        );
        expect(names()).toEqual([]);

        await click(button('Next Sale'));
        await settle();
        expect(byId('receipt-notice')).toBeNull();
        expect(document.activeElement).toBe(box());
    });

    it('a refused sale re-reads the prices and says when the total changed', async () => {
        withTicket();
        serve((EAN) =>
            Promise.resolve(
                EAN === MILK.EAN ? { ...MILK, price: 9900 } : MINTS,
            ),
        );
        post.mockRejectedValue(
            refusal(400, ErrorCode.VALIDATION_INVALID_INPUT),
        );
        mount();
        await press('F9');
        await payCash();
        expect(byId('checkout-error')?.textContent).toContain(
            'Prices have changed and the total is updated.',
        );
        expect(useCartStore().items.map((i) => i.unitPrice)).toEqual([
            9900, 2500,
        ]);
        expect(useCartStore().locked).toBe(false);
    });

    describe('a ticket that stops being chargeable under the dialog (#710)', () => {
        const confirm = () => byId<HTMLButtonElement>('checkout-confirm')!;
        const error = () => byId('checkout-error')?.textContent ?? '';
        const fixed = (value: number, reason = 'dented') =>
            useCartStore().setDiscount({
                type: DiscountType.FIXED,
                value,
                reason,
            });
        /** Milk and mints now cost ₱1.00 each: ₱3.00 in all. */
        const cheaper = () =>
            serve((EAN) =>
                Promise.resolve({
                    ...(EAN === MILK.EAN ? MILK : MINTS),
                    price: 100,
                }),
            );

        it('blocks the retry of a discount above the re-read subtotal, until it is corrected', async () => {
            withTicket();
            fixed(5000);
            cheaper();
            post.mockRejectedValue(
                refusal(400, ErrorCode.VALIDATION_INVALID_INPUT),
            );
            mount();
            await press('F9');
            await payCash();
            expect(error()).toBe(
                "Discount amount: Can't be more than the subtotal (₱3.00). Close this and change the discount.",
            );
            expect(confirm().disabled).toBe(true);
            expect(confirm().textContent).not.toContain('₱');
            // Enter sends nothing either.
            await payCash();
            expect(post).toHaveBeenCalledTimes(1);

            await click(button('Back'));
            await settle();
            expect(dialog('Complete Payment')).toBeNull();
            fixed(100);
            await flush();
            await press('F9');
            expect(byId('checkout-error')).toBeNull();
            post.mockResolvedValue({ data: RECEIPT });
            await payCash();
            expect(post).toHaveBeenCalledTimes(2);
            expect(dialog('Transaction Complete')).not.toBeNull();
        });

        it('keeps the retry of an unanswered sale, with its key', async () => {
            withTicket();
            fixed(5000);
            cheaper();
            mount();
            await press('F9');
            post.mockRejectedValue(networkError());
            await payCash();
            post.mockRejectedValue(
                refusal(400, ErrorCode.VALIDATION_INVALID_INPUT),
            );
            await payCash();
            expect(error()).toContain('Refused');
            expect(error()).toContain("Can't be more than the subtotal");
            expect(confirm().textContent).not.toContain('₱');
            expect(confirm().disabled).toBe(false);

            post.mockResolvedValue({ data: RECEIPT });
            await payCash();
            const keys = post.mock.calls.map(([, body]) => body.idempotencyKey);
            expect(keys).toHaveLength(3);
            expect(new Set(keys).size).toBe(1);
            expect(dialog('Transaction Complete')).not.toBeNull();
        });

        it.each<[string, () => void, string]>([
            [
                'sold in another tab',
                () => useCartStore().clear(),
                'This ticket is empty now.',
            ],
            [
                'given an item without a weight',
                () =>
                    useCartStore().addWeighed({
                        product: RICE._id,
                        EAN: RICE.EAN,
                        name: RICE.name,
                        unitPrice: RICE.price,
                        unit: RICE.unit,
                    }),
                'Enter the weight for rice first. Close this to weigh it.',
            ],
            [
                'given a discount without a reason',
                () => fixed(5000, ''),
                'The discount needs a reason.',
            ],
            [
                'given a discount that rounds to nothing',
                () => {
                    useCartStore().setUnitPrices(
                        new Map([
                            [MILK._id, 1],
                            [MINTS._id, 1],
                        ]),
                    );
                    useCartStore().setDiscount({
                        type: DiscountType.PERCENT,
                        value: 5,
                        reason: 'dented',
                    });
                },
                'The discount no longer fits this ticket.',
            ],
            [
                'priced over the sale cap',
                () =>
                    useCartStore().setUnitPrices(
                        new Map([[MILK._id, 1_000_000_000]]),
                    ),
                "A sale can't exceed ₱10,000,000.00.",
            ],
        ])('blocks a ticket %s', async (_, change, reason) => {
            withTicket();
            mount();
            await press('F9');
            expect(confirm().textContent).toContain('₱215.00');
            change();
            await flush();
            expect(error()).toContain(reason);
            expect(confirm().disabled).toBe(true);
            await payCash();
            expect(post).not.toHaveBeenCalled();
        });
    });

    it('a refused sale whose prices cannot be read keeps them and says only why', async () => {
        withTicket();
        serve(() => Promise.reject(networkError()));
        post.mockRejectedValue(
            refusal(400, ErrorCode.VALIDATION_INVALID_INPUT),
        );
        mount();
        await press('F9');
        await payCash();
        expect(byId('checkout-error')?.textContent).toContain('Refused');
        expect(byId('checkout-error')?.textContent).not.toContain(
            'Prices have changed',
        );
        expect(names()).toEqual(['2x milk', '1x mints']);
    });

    it('recording a sale drops a pending Undo at once, and a refusal does not bring it back', async () => {
        withTicket();
        let refuse!: (error: unknown) => void;
        post.mockImplementation(
            () => new Promise((_resolve, reject) => (refuse = reject)),
        );
        mount();
        await click(button('Remove mints'));
        await press('F9');
        expect(byId('undo-bar')).not.toBeNull();
        await payCash();
        expect(useCartStore().locked).toBe(true);
        expect(byId('undo-bar')).toBeNull();

        refuse(refusal(400, ErrorCode.VALIDATION_INVALID_INPUT));
        await settle();
        expect(useCartStore().locked).toBe(false);
        expect(byId('undo-bar')).toBeNull();
        expect(names()).toEqual(['2x milk']);
    });

    it('a refused sale keeps its key when another tab has sent it since', async () => {
        withTicket();
        let refuse!: (error: unknown) => void;
        post.mockImplementation(
            () => new Promise((_resolve, reject) => (refuse = reject)),
        );
        mount();
        await press('F9');
        await payCash();
        const key = post.mock.calls[0][1].idempotencyKey;

        // The other tab's send writes its own claim on the same key; this
        // tab, mid-checkout, only sees it in storage.
        const storageKey = 'grocery_pos_cart_v1:u-ana';
        const saved = JSON.parse(localStorage.getItem(storageKey)!) as {
            attempt: StoredAttempt;
        };
        expect(saved.attempt.idempotencyKey).toBe(key);
        saved.attempt.claim = 'other-tab';
        localStorage.setItem(storageKey, JSON.stringify(saved));

        refuse(refusal(400, ErrorCode.VALIDATION_INVALID_INPUT));
        await settle();
        expect(byId('checkout-error')?.textContent).toContain('Refused');
        expect(useCartStore().attempt?.idempotencyKey).toBe(key);
    });

    it('never turns an unresolved online attempt into an offline receipt', async () => {
        withTicket();
        post.mockRejectedValue(networkError());
        mount();
        await press('F9');
        await payCash();
        const key = useCartStore().attempt?.idempotencyKey;
        expect(key).toBeTruthy();

        const offline = useOfflineStore();
        offline.setConnection(false);
        vi.spyOn(offline, 'hasQueued').mockResolvedValue(false);
        const queue = vi.spyOn(offline, 'queue');
        await click(button('Retry'));
        await settle();
        expect(byId('checkout-error')?.textContent).toContain(
            'This ticket may already be recorded online.',
        );
        expect(queue).not.toHaveBeenCalled();
        expect(post).toHaveBeenCalledTimes(1);
        expect(useCartStore().attempt?.idempotencyKey).toBe(key);
    });

    it('offline: queues the ticket under its key, without a request', async () => {
        withTicket();
        mount();
        const offline = useOfflineStore();
        offline.setConnection(false);
        const queue = queueOffline();
        await press('F9');
        await payCash();
        expect(post).not.toHaveBeenCalled();
        expect(queue).toHaveBeenCalledOnce();
        expect(queue.mock.calls[0][0]).toMatchObject({
            sellDetails: [
                { product: 'p1', quantity: 2 },
                { product: 'p2', quantity: 1 },
            ],
        });
        expect(queue.mock.calls[0][0].idempotencyKey).toBeTruthy();
        expect(byId('receipt-notice')?.textContent).toContain(
            'pending server sync',
        );
        expect(useCartStore().attempt).toBeNull();
    });

    it('offline: a discount keeps the payment dialog shut and says why', async () => {
        withTicket();
        useCartStore().setDiscount({
            type: DiscountType.PERCENT,
            value: 10,
            reason: 'dented',
        });
        mount();
        useOfflineStore().setConnection(false);
        await flush();
        await press('F9');
        expect(dialog('Complete Payment')).toBeNull();
        expect(byId('scan-alert')?.textContent).toContain(
            'Offline sales allow cash only and no discounts.',
        );
    });

    it('leaving the register while a manager is asked charges nothing', async () => {
        withTicket();
        useCartStore().setDiscount({
            type: DiscountType.PERCENT,
            value: 10,
            reason: 'dented',
        });
        post.mockRejectedValue(refusal(403, ErrorCode.OVERRIDE_REQUIRED));
        mount();
        await press('F9');
        await payCash();
        expect(document.body.textContent).toContain(
            'Approve discount of ₱21.50 on subtotal ₱215.00. Reason: dented',
        );
        expect(useCartStore().locked).toBe(true);

        unmount();
        await flush();
        expect(post).toHaveBeenCalledTimes(1);
        expect(useCartStore().locked).toBe(false);
        expect(useCartStore().attempt).toBeNull();
        expect(names()).toEqual(['2x milk', '1x mints']);
    });
});

describe('Sell summary notice follows the send, not the connection (#688)', () => {
    const notice = () => byId('receipt-notice')?.textContent?.trim() ?? null;

    /** Pays online; the connection is marked down before the answer. */
    async function answeredWhileDown(answer: () => Promise<{ data: unknown }>) {
        withTicket();
        post.mockImplementation(() => {
            useOfflineStore().setConnection(false);
            return answer();
        });
        mount();
        await press('F9');
        await payCash();
        expect(useOfflineStore().offline).toBe(true);
        expect(dialog('Transaction Complete')).not.toBeNull();
    }

    async function payOffline() {
        withTicket();
        mount();
        useOfflineStore().setConnection(false);
        await press('F9');
        await payCash();
        expect(post).not.toHaveBeenCalled();
        expect(dialog('Transaction Complete')).not.toBeNull();
    }

    it('a sale recorded online shows none', async () => {
        await answeredWhileDown(() => Promise.resolve({ data: RECEIPT }));
        expect(notice()).toBeNull();
    });

    it('a sale already recorded says to settle change from the summary', async () => {
        await answeredWhileDown(() =>
            Promise.reject(
                refusal(409, ErrorCode.SALE_IDEMPOTENCY_MISMATCH, {
                    receipt: { ...RECEIPT, paymentType: PaymentType.GCASH },
                }),
            ),
        );
        expect(notice()).toBe(
            'This sale was already recorded with its original payment (GCash (QR)). Settle change from this sale summary, not the amount just entered.',
        );
    });

    it('a sale charged at changed prices says so', async () => {
        await answeredWhileDown(() =>
            Promise.resolve({
                data: { ...RECEIPT, subtotal: 22300, totalAmount: 22300 },
            }),
        );
        expect(notice()).toBe(
            'Prices changed since scanning; the sale summary shows the charged amounts.',
        );
    });

    it('a queued sale says it is pending when the connection came back meanwhile, until it syncs', async () => {
        const offline = useOfflineStore();
        queueOffline(() => offline.setConnection(true));
        await payOffline();
        expect(offline.offline).toBe(false);
        expect(notice()).toContain('pending server sync');

        offline.pending = [];
        await flush();
        expect(notice()).toBeNull();
        expect(dialog('Transaction Complete')).not.toBeNull();
    });

    it('a refused offline send leaves nothing behind for the online retry', async () => {
        withTicket();
        post.mockResolvedValue({
            data: { ...RECEIPT, subtotal: 22300, totalAmount: 22300 },
        });
        mount();
        const offline = useOfflineStore();
        offline.setConnection(false);
        const queue = vi
            .spyOn(offline, 'queue')
            .mockRejectedValue(new Error('Offline cash is not prepared.'));
        await press('F9');
        await payCash();
        expect(queue).toHaveBeenCalledOnce();
        expect(byId('checkout-error')?.textContent).toContain('not prepared');

        offline.setConnection(true);
        await click(button('Retry'));
        await settle();
        expect(post).toHaveBeenCalledOnce();
        expect(notice()).toBe(
            'Prices changed since scanning; the sale summary shows the charged amounts.',
        );
    });

    it.each([true, false])(
        'a queued sale that synced before the summary opened shows none (connected: %s)',
        async (connected) => {
            const offline = useOfflineStore();
            queueOffline(() => {
                offline.pending = [];
                offline.setConnection(connected);
            });
            await payOffline();
            expect(notice()).toBeNull();
        },
    );
});

describe('Sell highlight after a line is removed (#689)', () => {
    const BREAD = {
        _id: 'p4',
        EAN: '2000000000046',
        name: 'bread',
        price: 6000,
    };

    /** One of each product on a mounted register. */
    function withLines(products: (typeof MILK)[]) {
        for (const p of products)
            useCartStore().add(
                {
                    product: p._id,
                    EAN: p.EAN,
                    name: p.name,
                    unitPrice: p.price,
                },
                1,
            );
        mount();
    }

    function highlighted() {
        return [
            ...document.querySelectorAll(
                '[data-ticket-line][aria-current="true"] [data-testid="line-item"] .font-bold',
            ),
        ].map((el) => el.textContent?.trim());
    }

    const removals: [string, (name: string) => Promise<void>][] = [
        ['the trash button', (name) => click(button(`Remove ${name}`))],
        ['− at quantity 1', (name) => click(button(`One less ${name}`))],
        [
            'the Delete key',
            async (name) => {
                const at = useCartStore().items.findIndex(
                    (i) => i.name === name,
                );
                quantities()[at].closest('tr')!.focus();
                await press('Delete');
            },
        ],
    ];

    describe.each(removals)('%s', (_label, remove) => {
        it.each([
            ['first', 'milk', 'mints'],
            ['middle', 'mints', 'bread'],
            ['last', 'bread', 'mints'],
        ])('the %s line: %s gone, %s highlighted', async (_at, gone, next) => {
            withLines([MILK, MINTS, BREAD]);
            await remove(gone);
            expect(names()).not.toContain(`1x ${gone}`);
            expect(highlighted()).toEqual([next]);
        });

        it('the only line: nothing left to highlight', async () => {
            withLines([MILK]);
            await remove('milk');
            expect(names()).toEqual([]);
            expect(highlighted()).toEqual([]);
            expect(document.activeElement).toBe(box());

            // The next ticket starts without a highlight.
            withTicket();
            await flush();
            expect(highlighted()).toEqual([]);
        });
    });

    it('− on a weighed line of at most one unit does the same', async () => {
        useCartStore().addWeighed({
            product: RICE._id,
            EAN: RICE.EAN,
            name: RICE.name,
            unitPrice: RICE.price,
            unit: RICE.unit,
        });
        withLines([MILK, MINTS]);
        await click(button('One less rice'));
        expect(names()).toEqual(['1x milk', '1x mints']);
        expect(highlighted()).toEqual(['milk']);
    });

    it('Delete from the empty scan box then removes the neighbour, and Undo puts the line back', async () => {
        withLines([MILK, MINTS, BREAD]);
        await click(button('Remove milk'));
        expect(document.activeElement).toBe(box());
        await press('Delete');
        expect(names()).toEqual(['1x bread']);

        await click(byId('undo-button')!);
        expect(names()).toEqual(['1x mints', '1x bread']);
        expect(highlighted()).toEqual(['mints']);
        expect(document.activeElement).toBe(box());
    });

    it('− above quantity 1 keeps the clicked line highlighted', async () => {
        withLines([MILK, MINTS]);
        await click(button('One more milk'));
        await click(button('One less milk'));
        expect(names()).toEqual(['1x milk', '1x mints']);
        expect(highlighted()).toEqual(['milk']);
    });
});
