import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type App, createApp, nextTick } from 'vue';
import { AxiosError, type AxiosResponse } from 'axios';
import { createPinia, type Pinia, setActivePinia } from 'pinia';
import {
    CUSTOMER_DISPLAY_CHANNEL,
    CUSTOMER_DISPLAY_VERSION as v,
    type CurrentShiftView,
    DiscountType,
    ErrorCode,
    parseCustomerDisplayMessage,
    PaymentType,
    SaleStatus,
    ShiftStatus,
    type StoreGcashQr,
    UnitOfMeasure,
} from '@grocery-pos/contracts';
import { startCustomerDisplay } from '@/customer-display/boot';
import { FULL_SCREEN_MS } from '@/customer-display/open-window';
import { FIND_DISPLAY_MS } from '@/customer-display/useDisplayPublisher';
import { initialSettings, storePresentation } from '@/settings/presentation';
import { lineKey, useCartStore } from '@/stores/cart';
import { useOfflineStore } from '@/stores/offline';
import { useShiftStore } from '@/stores/shift';
import { useUIStore } from '@/stores/ui';
import { stubBroadcastChannel } from '@/testing/broadcast-channel';
import { stubMatchMedia } from '@/testing/match-media';
import Sell from './Sell.vue';

/*
 * The register and the customer display together (#603): two apps on one
 * channel, as two windows of a browser are.
 */

const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
vi.mock('@/axios', () => ({ default: { get, post } }));

const MILK = {
    product: 'p-milk',
    EAN: '2000000000015',
    name: 'MILK',
    unitPrice: 9500,
};
const RICE = {
    product: 'p-rice',
    EAN: '2000000000039',
    name: 'RICE',
    unitPrice: 18000,
    unit: UnitOfMeasure.KG,
};
const SHIFT: CurrentShiftView = {
    _id: 'shift1',
    cashierName: 'ana',
    status: ShiftStatus.OPEN,
    terminal: 'Lane 1',
    openedAt: '2026-12-22T00:00:00.000Z',
    openingFloat: 10000,
    movements: [],
    onThisTerminal: true,
};
const receipt = (over: object = {}) => ({
    _id: 's1-SECRET',
    createdAt: '2026-12-22T00:00:00.000Z',
    status: SaleStatus.COMPLETED,
    paymentType: PaymentType.CASH,
    referenceNumber: null,
    tenders: [{ type: 'CASH', amount: 20000 }],
    amountTendered: 20000,
    changeGiven: 1100,
    cashierName: 'ana-SECRET',
    items: [],
    subtotal: 18900,
    discount: null,
    totalAmount: 18900,
    ...over,
});
const image = (data: string): StoreGcashQr => ({
    image: { mimeType: 'image/png', data },
    version: 1,
});

let bus: ReturnType<typeof stubBroadcastChannel>;
let pinia: Pinia;
let registers: App[] = [];
let display: App | null = null;
let qrAnswer: () => Promise<StoreGcashQr>;

beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    bus = stubBroadcastChannel();
    storePresentation.value = { ...initialSettings, storeName: 'ANA STORE' };
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    pinia = login('u-ana');
    qrAnswer = () => Promise.resolve(image('QQ=='));
    get.mockImplementation((url: string) =>
        url === '/settings/gcash-qr'
            ? qrAnswer().then((data) => ({ data }))
            : Promise.resolve({ data: [] }),
    );
});
afterEach(() => {
    // The display refuses anything else, and would freeze on what it has.
    for (const message of bus.sent)
        expect(parseCustomerDisplayMessage(message)).toEqual(message);
    registers.forEach((app) => app.unmount());
    registers = [];
    closeDisplay();
    document.body.innerHTML = '';
    storePresentation.value = { ...initialSettings };
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

function login(cashier: string) {
    const made = createPinia();
    setActivePinia(made);
    useCartStore().setOwner(cashier);
    useShiftStore().activeShift = { ...SHIFT };
    return made;
}
function openRegister(store = pinia) {
    const host = document.createElement('main');
    document.body.appendChild(host);
    const app = createApp(Sell);
    app.use(store);
    app.mount(host);
    registers.push(app);
    return app;
}
function openDisplay() {
    const host = document.createElement('div');
    host.id = 'display';
    document.body.appendChild(host);
    display = startCustomerDisplay(host);
}
function closeDisplay() {
    display?.unmount();
    display = null;
    document.getElementById('display')?.remove();
}
async function flush() {
    for (let i = 0; i < 8; i++) {
        await Promise.resolve();
        await nextTick();
    }
}
const shown = () =>
    document.querySelector('#display main')!.textContent!.replace(/\s+/g, ' ');
const screen = () =>
    document.querySelector<HTMLElement>('#display main')!.dataset.screen;
const highlighted = () =>
    document.querySelector('#display [data-active]')?.textContent ?? '';
const byId = <T extends HTMLElement>(id: string) =>
    document.querySelector<T>(`[data-testid="${id}"]`);
const qrReads = () =>
    get.mock.calls.filter(([url]) => url === '/settings/gcash-qr').length;

async function click(el: HTMLElement) {
    await vi.advanceTimersByTimeAsync(10);
    el.click();
    await flush();
}
async function press(key: string) {
    (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    );
    await flush();
}
async function type(label: string, value: string) {
    const input = document.querySelector<HTMLInputElement>(
        `[aria-label="${label}"]`,
    )!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await flush();
    return input;
}
const method = (type: PaymentType) =>
    click(document.querySelector<HTMLElement>(`[data-method="${type}"]`)!);
async function button(name: string) {
    const found = [...document.querySelectorAll('button')].filter((b) =>
        b.textContent?.trim().startsWith(name),
    );
    await click(found[found.length - 1]);
}
/** Milk x2 (P190.00), and the payment dialog open on it. */
async function atPayment() {
    openRegister();
    openDisplay();
    useCartStore().add(MILK, 2);
    await flush();
    await press('F9');
    expect(byId('payment-methods')).not.toBeNull();
}
const lost = () => new AxiosError('Network Error');
function refusal(status: number, error: ErrorCode) {
    const data = { statusCode: status, error, message: 'Refused' };
    return new AxiosError('refused', undefined, undefined, undefined, {
        status,
        data,
    } as AxiosResponse);
}
async function sell(answer: object) {
    post.mockResolvedValue({ data: answer });
    await submit();
}
async function submit() {
    byId<HTMLButtonElement>('checkout-confirm')!.form!.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
    );
    await flush();
}

describe('the register feeds the customer display (#603)', () => {
    it('welcomes, then follows the ticket with its last change highlighted', async () => {
        openRegister();
        openDisplay();
        await flush();
        expect(screen()).toBe('idle');
        expect(shown()).toContain('ANA STORE');

        const cart = useCartStore();
        cart.add(MILK);
        await flush();
        expect(highlighted()).toContain('MILK');
        const rice = cart.addWeighed(RICE)!;
        await flush();
        expect(highlighted()).toMatch(/RICE\s*Weighing…/);
        cart.setQuantity(rice, 450);
        await flush();
        expect(highlighted()).toMatch(/RICE\s*0.450 kg\s*₱81.00/);
        cart.add(MILK);
        await flush();
        expect(highlighted()).toMatch(/MILK\s*2 pc\s*₱190.00/);
        expect(shown()).toContain('₱271.00');

        cart.setDiscount({
            type: DiscountType.FIXED,
            value: 1000,
            reason: 'SECRET reason',
        });
        await flush();
        expect(shown()).toMatch(/Discount\s*-₱10.00/);
        expect(shown()).toContain('₱261.00');
        expect(shown()).not.toContain('SECRET');

        const removed = cart.remove(rice)!;
        await flush();
        expect(shown()).not.toContain('RICE');
        cart.restore(removed.item, removed.index);
        await flush();
        expect(highlighted()).toContain('RICE');
    });

    it('shows the undiscounted total while the discount is refused', async () => {
        openRegister();
        openDisplay();
        const cart = useCartStore();
        const fixed = (value: number) =>
            cart.setDiscount({ type: DiscountType.FIXED, value, reason: 'x' });
        const discounted = () => !!byId('discount');
        cart.add({ ...MILK, unitPrice: 10000 });
        cart.add({ ...MILK, product: 'p-egg', name: 'EGG', unitPrice: 8000 });
        // Typed as "500" on a P180.00 ticket, digit by digit.
        for (const [value, total, applied] of [
            [500, '₱175.00', true],
            [5000, '₱130.00', true],
            [50000, '₱180.00', false],
            [18000, '₱180.00', false],
            [9000, '₱90.00', true],
        ] as const) {
            fixed(value);
            await flush();
            expect(shown()).toContain(`Total${total}`);
            expect(discounted()).toBe(applied);
        }
        // A line removed under a discount that no longer fits.
        cart.remove(lineKey(cart.items[0]));
        await flush();
        expect(shown()).not.toContain('MILK');
        expect(shown()).toContain('Total₱80.00');
        expect(discounted()).toBe(false);
        // Only a line still waiting for its weight.
        cart.clear();
        const rice = cart.addWeighed(RICE)!;
        fixed(1000);
        await flush();
        expect(shown()).toMatch(/RICE\s*Weighing….*Total₱0.00/);
        cart.setQuantity(rice, 1000);
        await flush();
        expect(shown()).toContain('Total₱170.00');
        expect(discounted()).toBe(true);
    });

    it('welcomes rather than freeze when a ticket cannot be sent', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        openRegister();
        openDisplay();
        const cart = useCartStore();
        cart.add(MILK);
        await flush();
        cart.add({ ...MILK, product: 'p-x', name: 'X'.repeat(51) });
        await flush();
        cart.add(MILK);
        await flush();
        expect(screen()).toBe('idle');
        expect(cart.items).toHaveLength(2);
        expect(error).toHaveBeenCalledTimes(1);
        cart.remove(lineKey(cart.items[1]));
        await flush();
        expect(shown()).toContain('MILK');
    });

    it('sends nothing private in a whole sale', async () => {
        await atPayment();
        useCartStore().setDiscount({
            type: DiscountType.PERCENT,
            value: 10,
            reason: 'SECRET reason',
        });
        await method(PaymentType.GCASH);
        await type('GCash reference number', '1234567890123');
        await sell(
            receipt({
                paymentType: PaymentType.GCASH,
                referenceNumber: '1234567890123',
                tenders: [{ type: 'GCASH', amount: 17100 }],
                changeGiven: 0,
                totalAmount: 17100,
            }),
        );
        expect(screen()).toBe('paid');
        const body = post.mock.calls[0][1] as { idempotencyKey: string };
        const said = JSON.stringify(bus.sent);
        for (const secret of [
            'SECRET',
            body.idempotencyKey,
            '1234567890123',
            'p-milk',
            MILK.EAN,
            'shift1',
            'u-ana',
        ])
            expect(said).not.toContain(secret);
        expect(new Set(bus.sent.flatMap((m) => Object.keys(m)))).toEqual(
            new Set([
                'v',
                'type',
                'source',
                'activeAt',
                'id',
                'image',
                'storeName',
                'state',
            ]),
        );
    });

    it("shows the server's figures after a sale until the next one starts", async () => {
        await atPayment();
        await type('Amount tendered', '200');
        // Charged less than the ticket showed: a price changed.
        await sell(receipt());
        expect(shown()).toMatch(/Total\s*₱189.00/);
        expect(shown()).toMatch(/Cash received\s*₱200.00/);
        expect(shown()).toMatch(/Change\s*₱11.00/);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(screen()).toBe('paid');
        await button('Next Sale');
        expect(screen()).toBe('idle');
        useCartStore().add(MILK);
        await flush();
        expect(highlighted()).toContain('MILK');
    });

    it('goes back to the welcome when the ticket is voided or parked', async () => {
        openRegister();
        openDisplay();
        const cart = useCartStore();
        cart.add(MILK);
        await flush();
        await click(byId('void-ticket')!);
        expect(screen()).toBe('basket');
        await button('Void Ticket');
        expect(screen()).toBe('idle');

        cart.add(MILK);
        await flush();
        const id = cart.park('SECRET note', 'shift1');
        await flush();
        expect(screen()).toBe('idle');
        const ticket = cart.parked[0];
        cart.resumeParked(id, ticket.items, JSON.stringify(ticket));
        await flush();
        expect(shown()).toContain('MILK');
        expect(JSON.stringify(bus.sent)).not.toContain('SECRET');
    });

    it('goes back to the welcome on logout, shift close and another cashier', async () => {
        openRegister();
        openDisplay();
        const cart = useCartStore();
        cart.add(MILK);
        await flush();
        expect(screen()).toBe('basket');
        useShiftStore().activeShift = null;
        await flush();
        expect(screen()).toBe('idle');
        useShiftStore().activeShift = { ...SHIFT };
        await flush();
        expect(screen()).toBe('basket');
        useShiftStore().activeShift = { ...SHIFT, onThisTerminal: false };
        await flush();
        expect(screen()).toBe('idle');
        useShiftStore().activeShift = { ...SHIFT };
        cart.setOwner('u-ben');
        await flush();
        expect(screen()).toBe('idle');
        cart.add(RICE as never);
        await flush();
        expect(shown()).toContain('RICE');
        // Leaving the page, as every logout does.
        registers.pop()!.unmount();
        await flush();
        expect(screen()).toBe('idle');
    });

    it("drops a sale's figures when another tab logs someone else in", async () => {
        await atPayment();
        await type('Amount tendered', '200');
        await sell(receipt());
        expect(screen()).toBe('paid');
        useCartStore().setOwner('u-ben');
        await flush();
        expect(screen()).toBe('idle');
    });
});

describe('paying by GCash on the customer display (#603)', () => {
    it('shows the amount and the QR while GCash is picked', async () => {
        await atPayment();
        expect(screen()).toBe('basket');
        expect(qrReads()).toBe(0);
        await method(PaymentType.GCASH);
        expect(shown()).toMatch(/Pay\s*₱190.00\s*via GCash/);
        const qr = document.querySelector('#display img');
        expect(qr!.getAttribute('src')).toBe('data:image/png;base64,QQ==');
        await method(PaymentType.CASH);
        expect(screen()).toBe('basket');
        await method(PaymentType.GCASH);
        await button('Back');
        expect(screen()).toBe('basket');
    });

    it('shows only the GCash part of a split, read once', async () => {
        await atPayment();
        await method(PaymentType.SPLIT);
        expect(screen()).toBe('basket');
        await type('Customer cash given', '40');
        expect(shown()).toMatch(/Pay\s*₱150.00/);
        await type('Customer cash given', '100');
        expect(shown()).toMatch(/Pay\s*₱90.00/);
        expect(qrReads()).toBe(1);
        // Up to 550 KB: sent once per pick, not on every keystroke.
        expect(bus.sent.filter((m) => m.type === 'qr')).toHaveLength(1);
        expect(document.querySelector('#display img')).not.toBeNull();
        // A display opened now gets it too.
        closeDisplay();
        openDisplay();
        await flush();
        expect(document.querySelector('#display img')).not.toBeNull();
        await type('Customer cash given', '200');
        expect(screen()).toBe('basket');
    });

    it('reads the QR again on every pick, never showing the last one', async () => {
        await atPayment();
        await method(PaymentType.GCASH);
        expect(document.querySelector('#display img')).not.toBeNull();

        // Replaced meanwhile: nothing until the new one is here.
        await method(PaymentType.CASH);
        let answer: (qr: StoreGcashQr) => void = () => {};
        qrAnswer = () => new Promise((resolve) => (answer = resolve));
        await method(PaymentType.GCASH);
        expect(shown()).toContain('via GCash');
        expect(document.querySelector('#display img')).toBeNull();
        answer(image('Tg=='));
        await flush();
        expect(
            document.querySelector('#display img')!.getAttribute('src'),
        ).toContain('Tg==');

        // Removed, then unreadable: the amount alone.
        for (const next of [
            () => Promise.resolve({ image: null, version: 2 }),
            () => Promise.reject(new Error('offline')),
        ]) {
            await method(PaymentType.CASH);
            qrAnswer = next;
            await method(PaymentType.GCASH);
            expect(shown()).toMatch(/Pay\s*₱190.00/);
            expect(document.querySelector('#display img')).toBeNull();
        }
    });

    it('takes the request down when the connection drops', async () => {
        await atPayment();
        await method(PaymentType.GCASH);
        expect(screen()).toBe('gcash');
        useOfflineStore().connected = false;
        await flush();
        expect(screen()).toBe('basket');
        await method(PaymentType.CASH);
        useOfflineStore().connected = true;
        await method(PaymentType.SPLIT);
        await type('Customer cash given', '40');
        expect(screen()).toBe('gcash');
        useOfflineStore().connected = false;
        await flush();
        expect(screen()).toBe('basket');
    });

    it('drops a QR that arrives after the cashier moved on', async () => {
        await atPayment();
        let answer: (qr: StoreGcashQr) => void = () => {};
        qrAnswer = () => new Promise((resolve) => (answer = resolve));
        await method(PaymentType.GCASH);
        await method(PaymentType.CASH);
        qrAnswer = () => Promise.resolve({ image: null, version: 2 });
        await method(PaymentType.GCASH);
        answer(image('QQ=='));
        await flush();
        expect(document.querySelector('#display img')).toBeNull();
    });
});

describe('after Confirm, the customer is not asked again (#709)', () => {
    const REFERENCE = '1234567890123';
    const gcashReceipt = () =>
        receipt({
            paymentType: PaymentType.GCASH,
            tenders: [{ type: 'GCASH', amount: 19000 }],
            changeGiven: 0,
            totalAmount: 19000,
        });
    const notAsking = () => {
        expect(screen()).toBe('basket');
        expect(shown()).toContain('Total₱190.00');
        expect(document.querySelector('#display img')).toBeNull();
    };
    async function atGcash() {
        await atPayment();
        await method(PaymentType.GCASH);
        await type('GCash reference number', REFERENCE);
        expect(screen()).toBe('gcash');
    }

    it('shows the ticket while the server has not answered', async () => {
        await atGcash();
        let answer: (value: object) => void = () => {};
        post.mockReturnValue(new Promise((resolve) => (answer = resolve)));
        await submit();
        notAsking();
        answer({ data: gcashReceipt() });
        await flush();
        expect(screen()).toBe('paid');
        expect(shown()).toMatch(/Paid by GCash\s*₱190.00/);
    });

    it.each([
        ['no answer', lost],
        ['a 500', () => refusal(500, ErrorCode.INTERNAL_ERROR)],
        [
            'a sale still in progress',
            () => refusal(409, ErrorCode.SALE_IN_PROGRESS),
        ],
    ])('stays quiet after %s, until the retry is paid', async (_, failure) => {
        await atGcash();
        bus.sent.length = 0;
        post.mockRejectedValue(failure());
        await submit();
        notAsking();
        // Picked again, as a split too, and after closing the dialog.
        await method(PaymentType.CASH);
        await method(PaymentType.GCASH);
        notAsking();
        await method(PaymentType.SPLIT);
        await type('Customer cash given', '40');
        notAsking();
        await button('Back');
        await press('F9');
        await method(PaymentType.GCASH);
        notAsking();
        // The register is reloaded: the attempt comes back with the ticket.
        registers.pop()!.unmount();
        openRegister(login('u-ana'));
        await flush();
        await press('F9');
        await method(PaymentType.GCASH);
        notAsking();
        expect(JSON.stringify(bus.sent)).not.toContain('"screen":"gcash"');

        await type('GCash reference number', REFERENCE);
        await sell(gcashReceipt());
        expect(screen()).toBe('paid');
        // The next customer is asked as usual.
        await button('Next Sale');
        useCartStore().add(MILK);
        await flush();
        await press('F9');
        await method(PaymentType.GCASH);
        expect(shown()).toMatch(/Pay\s*₱95.00/);
    });

    it.each([
        ['stock', 400, ErrorCode.VALIDATION_INVALID_INPUT],
        ['duplicate reference', 409, ErrorCode.SALE_DUPLICATE_REFERENCE],
        ['approval', 403, ErrorCode.OVERRIDE_INVALID],
    ])(
        'asks again after a %s refusal only when the cashier does',
        async (_, status, code) => {
            await atGcash();
            post.mockRejectedValue(refusal(status, code));
            await submit();
            notAsking();
            // The customer has paid; only the reference was mistyped.
            await type('GCash reference number', '1234567890124');
            notAsking();
            await method(PaymentType.GCASH);
            expect(shown()).toMatch(/Pay\s*₱190.00/);
            await submit();
            notAsking();
            await button('Back');
            await press('F9');
            expect(screen()).toBe('basket');
            await method(PaymentType.GCASH);
            expect(screen()).toBe('gcash');
            // Refused every time so far; now an answer is lost. A refusal after
            // that says nothing about the lost one.
            await type('GCash reference number', REFERENCE);
            post.mockRejectedValue(lost());
            await submit();
            post.mockRejectedValue(refusal(status, code));
            await submit();
            await method(PaymentType.GCASH);
            notAsking();
        },
    );

    it.each([
        ['stock', 400, ErrorCode.VALIDATION_INVALID_INPUT],
        ['duplicate reference', 409, ErrorCode.SALE_DUPLICATE_REFERENCE],
    ])(
        'stays quiet when an unanswered ticket is edited, then refused (%s)',
        async (_, status, code) => {
            await atGcash();
            post.mockRejectedValue(lost());
            await submit();
            await button('Back');
            useCartStore().add(MILK);
            await flush();
            await press('F9');
            await method(PaymentType.GCASH);
            await type('GCash reference number', REFERENCE);
            bus.sent.length = 0;
            post.mockRejectedValue(refusal(status, code));
            await submit();
            await method(PaymentType.CASH);
            await method(PaymentType.GCASH);
            expect(screen()).toBe('basket');
            expect(shown()).toContain('Total₱285.00');
            expect(JSON.stringify(bus.sent)).not.toContain('"screen":"gcash"');
            // Not the next cashier's business.
            await button('Back');
            useCartStore().setOwner('u-ben');
            useCartStore().add(MILK);
            await flush();
            await press('F9');
            await method(PaymentType.GCASH);
            expect(shown()).toMatch(/Pay\s*₱95.00/);
        },
    );

    it.each([
        ['duplicate reference', 409, ErrorCode.SALE_DUPLICATE_REFERENCE],
        ['expired approval', 403, ErrorCode.OVERRIDE_INVALID],
    ])(
        'can ask again after a %s refusal, then a cancelled approval',
        async (_, status, code) => {
            await atGcash();
            post.mockRejectedValue(refusal(status, code));
            await submit();
            post.mockRejectedValue(refusal(403, ErrorCode.OVERRIDE_REQUIRED));
            await submit();
            notAsking();
            await button('Cancel');
            expect(byId('checkout-error')!.textContent).toContain(
                'Nothing was charged',
            );
            notAsking();
            await method(PaymentType.GCASH);
            expect(shown()).toMatch(/Pay\s*₱190.00/);
        },
    );

    it('stays quiet when another tab sent the key during the refused send', async () => {
        await atGcash();
        post.mockImplementation(() => {
            // This tab ignores the other's write while its own send runs.
            const key = 'grocery_pos_cart_v1:u-ana';
            const saved = JSON.parse(localStorage.getItem(key)!) as {
                attempt: { claim: string };
            };
            saved.attempt.claim = 'other-tab';
            localStorage.setItem(key, JSON.stringify(saved));
            return Promise.reject(
                refusal(409, ErrorCode.SALE_DUPLICATE_REFERENCE),
            );
        });
        await submit();
        await method(PaymentType.GCASH);
        notAsking();
    });

    it('stays quiet when another tab sent the refused ticket again', async () => {
        await atGcash();
        post.mockRejectedValue(
            refusal(409, ErrorCode.SALE_DUPLICATE_REFERENCE),
        );
        await submit();
        await method(PaymentType.GCASH);
        expect(screen()).toBe('gcash');
        const cart = useCartStore();
        cart.setAttempt({ ...cart.attempt!, claim: 'other-tab' });
        await flush();
        notAsking();
    });

    it('does not ask for a total the refusal changed', async () => {
        await atGcash();
        post.mockRejectedValue(
            refusal(400, ErrorCode.VALIDATION_INVALID_INPUT),
        );
        const answers = get.getMockImplementation()!;
        get.mockImplementation((url: string) =>
            url.startsWith('/products/')
                ? Promise.resolve({ data: { _id: 'p-milk', price: 10000 } })
                : (answers(url) as Promise<object>),
        );
        await submit();
        expect(screen()).toBe('basket');
        expect(shown()).toContain('Total₱200.00');
        await method(PaymentType.GCASH);
        expect(shown()).toMatch(/Pay\s*₱200.00/);
    });

    it('never asks for a total whose discount no longer fits (#710)', async () => {
        await atPayment();
        useCartStore().setDiscount({
            type: DiscountType.FIXED,
            value: 5000,
            reason: 'dented',
        });
        await method(PaymentType.GCASH);
        await type('GCash reference number', REFERENCE);
        expect(shown()).toMatch(/Pay\s*₱140.00/);
        post.mockRejectedValue(
            refusal(400, ErrorCode.VALIDATION_INVALID_INPUT),
        );
        const answers = get.getMockImplementation()!;
        get.mockImplementation((url: string) =>
            url.startsWith('/products/')
                ? Promise.resolve({ data: { _id: 'p-milk', price: 150 } })
                : (answers(url) as Promise<object>),
        );
        await submit();
        bus.sent.length = 0;
        await method(PaymentType.CASH);
        await method(PaymentType.GCASH);
        await method(PaymentType.SPLIT);
        await type('Customer cash given', '1');
        expect(screen()).toBe('basket');
        expect(shown()).toContain('Total₱3.00');
        expect(JSON.stringify(bus.sent)).not.toContain('"screen":"gcash"');
        // Corrected: asked as usual.
        await button('Back');
        useCartStore().setDiscount(null);
        await flush();
        await press('F9');
        await method(PaymentType.GCASH);
        expect(shown()).toMatch(/Pay\s*₱3.00/);
    });

    it('does the same for the GCash part of a split', async () => {
        await atPayment();
        await method(PaymentType.SPLIT);
        await type('Customer cash given', '40');
        await type('GCash reference number', REFERENCE);
        expect(shown()).toMatch(/Pay\s*₱150.00/);
        post.mockRejectedValue(
            refusal(409, ErrorCode.SALE_DUPLICATE_REFERENCE),
        );
        await submit();
        notAsking();
        await type('Customer cash given', '50');
        expect(shown()).toMatch(/Pay\s*₱140.00/);
        post.mockRejectedValue(lost());
        await submit();
        notAsking();
        await type('Customer cash given', '40');
        notAsking();
        await sell(
            receipt({
                paymentType: PaymentType.SPLIT,
                tenders: [
                    { type: 'CASH', amount: 5000 },
                    { type: 'GCASH', amount: 14000 },
                ],
                changeGiven: 0,
                totalAmount: 19000,
            }),
        );
        expect(shown()).toMatch(/Paid by GCash\s*₱140.00/);
    });

    it('asks for the next ticket once this one is voided', async () => {
        await atGcash();
        post.mockRejectedValue(lost());
        await submit();
        await button('Back');
        await click(byId('void-ticket')!);
        await button('Void Ticket');
        useCartStore().add(MILK);
        await flush();
        await press('F9');
        await method(PaymentType.GCASH);
        expect(shown()).toMatch(/Pay\s*₱95.00/);
    });
});

describe('windows that come and go (#603)', () => {
    it('sends a display that opens or reloads the current ticket', async () => {
        openRegister();
        useCartStore().add(MILK);
        await flush();
        openDisplay();
        await flush();
        expect(shown()).toContain('MILK');
        closeDisplay();
        useCartStore().add(MILK);
        await flush();
        openDisplay();
        await flush();
        expect(shown()).toContain('2 pc');
    });

    it('sends nothing and reads no QR while no display is open', async () => {
        openRegister();
        openDisplay();
        await flush();
        closeDisplay();
        bus.sent.length = 0;
        useCartStore().add(MILK);
        await flush();
        await press('F9');
        await method(PaymentType.GCASH);
        window.dispatchEvent(new Event('focus'));
        await flush();
        expect(bus.sent).toEqual([]);
        expect(qrReads()).toBe(0);
        // One that opens now gets the QR too.
        openDisplay();
        await flush();
        expect(document.querySelector('#display img')).not.toBeNull();
    });

    it('a reloaded register takes over again', async () => {
        const first = openRegister();
        openDisplay();
        useCartStore().add(MILK);
        await flush();
        window.dispatchEvent(new Event('pagehide'));
        await flush();
        expect(screen()).toBe('idle');
        first.unmount();
        registers = [];
        openRegister(login('u-ana'));
        await flush();
        expect(shown()).toContain('MILK');
        window.dispatchEvent(new Event('pagehide'));
        await flush();
        expect(screen()).toBe('idle');
        window.dispatchEvent(
            new PageTransitionEvent('pageshow', { persisted: true }),
        );
        await flush();
        expect(shown()).toContain('MILK');
    });

    it('says nothing after its goodbye, not even a change still waiting', async () => {
        openRegister();
        openDisplay();
        useCartStore().add(MILK);
        await flush();
        useCartStore().add(MILK); // Not sent yet when the page closes.
        window.dispatchEvent(new Event('pagehide'));
        window.dispatchEvent(new Event('focus'));
        await flush();
        expect(bus.sent.filter((m) => m.source).pop()?.type).toBe('gone');
        expect(screen()).toBe('idle');
    });

    it('follows the register tab last in use, even if the clock went back', async () => {
        openRegister();
        openDisplay();
        useCartStore().add(MILK);
        await flush();
        // A second tab, opened in the background with its own ticket.
        vi.mocked(document.hasFocus).mockReturnValue(false);
        const second = login('u-ben');
        useCartStore().add({ ...MILK, product: 'p-egg', name: 'EGG' });
        openRegister(second);
        await flush();
        await vi.advanceTimersByTimeAsync(30_000);
        expect(shown()).toContain('MILK');

        // The cashier uses it (jsdom has one window, so only it listens).
        registers.shift()!.unmount();
        const other = new BroadcastChannel(CUSTOMER_DISPLAY_CHANNEL);
        const later = Date.now() + 3_600_000;
        const theirs = {
            v,
            type: 'state',
            source: 'other',
            activeAt: later,
            storeName: 'ANA STORE',
            state: { screen: 'gcash', amount: 100, qr: null },
        };
        other.postMessage(theirs);
        await flush();
        expect(screen()).toBe('gcash');
        window.dispatchEvent(new Event('focus'));
        await flush();
        expect(shown()).toContain('EGG');
        other.postMessage(theirs);
        await flush();
        expect(shown()).toContain('EGG');
    });
});

describe('the Open customer display button (#603)', () => {
    const openButton = () => byId<HTMLButtonElement>('customer-display');
    const toast = () => useUIStore().toasts.map((t) => t.lines.join(' '));

    it('opens the window, says what to do and leaves the scan box ready', async () => {
        const w = {
            closed: false,
            location: { href: 'about:blank' },
            document: Object.assign(new EventTarget(), {
                fullscreenElement: null,
            }),
            postMessage: vi.fn(),
        };
        const open = vi
            .spyOn(window, 'open')
            .mockReturnValue(w as unknown as Window);
        openRegister();
        await flush();
        const button = openButton()!;
        expect(button.getAttribute('aria-label')).toBe('Open customer display');
        expect(button.hasAttribute('aria-keyshortcuts')).toBe(false);
        button.focus();
        await click(button);
        await vi.advanceTimersByTimeAsync(FIND_DISPLAY_MS);
        await flush();
        expect(w.location.href).toBe('/customer-display');
        expect(toast().join()).toContain('Drag the customer display');
        expect(document.activeElement).toBe(byId('scan-input'));

        // Pressed again, twice at once: one try, and no window is opened.
        await click(openButton()!);
        await click(openButton()!);
        await vi.advanceTimersByTimeAsync(FULL_SCREEN_MS);
        await flush();
        expect(open).toHaveBeenCalledTimes(1);
        expect(w.postMessage).toHaveBeenCalledTimes(1);
        expect(toast().join()).toContain('already open');
        expect(document.activeElement).toBe(byId('scan-input'));
        w.closed = true;
    });

    it('takes no room from the action buttons or the title (#710)', async () => {
        openRegister();
        await flush();
        const button = openButton()!;
        // Beside the shift badge, not among the wrapping buttons; its 44px
        // height is taken back by the margins.
        expect(button.parentElement!.textContent).toContain('Shift Active');
        expect(button.parentElement!.contains(byId('park-ticket'))).toBe(false);
        expect([...button.classList]).toEqual(
            expect.arrayContaining(['h-11', 'w-11', '-my-3']),
        );
        expect(
            [...byId('park-ticket')!.parentElement!.children].map(
                (el) => (el as HTMLElement).dataset.testid,
            ),
        ).toEqual([
            'park-ticket',
            'parked-tickets',
            'cash-in',
            'cash-drop',
            'end-shift',
        ]);
    });

    it('says so when Chrome blocks it or refuses the window', async () => {
        const open = vi.spyOn(window, 'open').mockReturnValue(null);
        openRegister();
        await click(openButton()!);
        await vi.advanceTimersByTimeAsync(FIND_DISPLAY_MS);
        await flush();
        expect(toast().join()).toContain('Allow pop-ups');
        useUIStore().clear();
        open.mockImplementation(() => {
            throw new Error('refused');
        });
        await click(openButton()!);
        await vi.advanceTimersByTimeAsync(FIND_DISPLAY_MS);
        await flush();
        expect(toast().join()).toContain('Allow pop-ups');
    });

    it('is not on a phone, nor in a browser without the channel', async () => {
        const media = stubMatchMedia(false);
        openRegister();
        await click(byId('register-actions')!);
        expect(byId('park-ticket')).not.toBeNull();
        // Not in the menu, and `hidden` below sm.
        expect(document.querySelector('[role="menu"]')).not.toBeNull();
        expect(
            document.querySelector('[role="menu"]')!.contains(openButton()),
        ).toBe(false);
        expect([...openButton()!.classList]).toEqual(
            expect.arrayContaining(['hidden', 'sm:inline-flex']),
        );
        media.restore();
        registers.pop()!.unmount();
        vi.stubGlobal('BroadcastChannel', undefined);
        openRegister();
        expect(openButton()).toBeNull();
    });

    it('sells as usual when the channel is broken', async () => {
        vi.stubGlobal(
            'BroadcastChannel',
            class {
                postMessage() {
                    throw new Error('broken');
                }
                close() {}
            },
        );
        openRegister();
        useCartStore().add(MILK, 2);
        await flush();
        await press('F9');
        await type('Amount tendered', '200');
        await sell(receipt());
        expect(document.body.textContent).toContain('₱11.00');
        expect(useCartStore().items).toEqual([]);
    });
});
