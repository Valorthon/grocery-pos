import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type App, createApp, nextTick } from 'vue';
import { createPinia, type Pinia, setActivePinia } from 'pinia';
import { AxiosError, AxiosHeaders } from 'axios';
import {
    ErrorCode,
    UnitOfMeasure,
    PaymentType,
    type SaleRequest,
    SaleStatus,
    ShiftStatus,
    DrawerMovementType,
    type ProductView,
    type OfflinePendingSale,
    type Receipt,
    DiscountType,
} from '@grocery-pos/contracts';
import { useOfflineStore } from '@/stores/offline';
import { useShiftStore } from '@/stores/shift';
import { type StoredAttempt, useCartStore } from '@/stores/cart';
import { stubMatchMedia } from '@/testing/match-media';
import { stubVisualViewport } from '@/testing/visual-viewport';
import { anyModalOpen } from '@/components/ui/modal-stack';
import { REGISTER_TOAST_IDLE, useUIStore } from '@/stores/ui';
import {
    MATCHES_DELAY_MS,
    MATCHES_PREFETCH_MS,
    SCAN_KEY_INTERVAL_MS,
} from '@/composables/scan-timing';
import Sell from './Sell.vue';

const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() =>
    vi.fn<(url: string, body: SaleRequest) => Promise<{ data: unknown }>>(),
);
vi.mock('@/axios', () => ({ default: { get, post } }));

const STOCK_LOOKUP = { params: { withStock: true } };
const MILK = { product: 'p1', EAN: '2000000000015', name: 'milk' };
const MINTS = { product: 'p2', EAN: '2000000000022', name: 'mints' };
const PRODUCTS: Record<
    string,
    { _id: string; EAN: string; name: string; price: number }
> = {
    [MILK.EAN]: { _id: 'p1', EAN: MILK.EAN, name: 'milk', price: 9500 },
    [MINTS.EAN]: { _id: 'p2', EAN: MINTS.EAN, name: 'mints', price: 2500 },
};

let app: App | null = null;
let pinia: Pinia;

beforeEach(() => {
    vi.useFakeTimers();
    pinia = createPinia();
    setActivePinia(pinia);
    get.mockReset();
    post.mockReset();
    localStorage.clear();
    // The authenticated layout binds a cashier before checkout can save its key.
    useCartStore().setOwner('u-ana');
});

afterEach(() => {
    app?.unmount();
    app = null;
    document.body.innerHTML = '';
    vi.useRealTimers();
});

function forbidden() {
    const config = { headers: new AxiosHeaders() };
    return new AxiosError('Request failed', 'ERR_BAD_REQUEST', config, null, {
        status: 403,
        statusText: '',
        data: { statusCode: 403, message: 'Forbidden resource' },
        headers: {},
        config,
    });
}

/** Answers `GET /products/:EAN` from PRODUCTS and matches with `matches`. */
/**
 * Answers `GET /products/matches` with `matches`, and `GET /products/:EAN`
 * with `lookup` (default: straight from PRODUCTS).
 */
function serve(
    matches: (name: string) => Promise<unknown>,
    lookup: (EAN: string) => Promise<unknown> = (EAN) =>
        PRODUCTS[EAN]
            ? Promise.resolve(PRODUCTS[EAN])
            : Promise.reject(new Error('not found')),
) {
    get.mockImplementation(
        (url: string, config?: { params?: { name: string } }) => {
            if (url === '/products/matches') {
                return matches(config!.params!.name).then((data) => ({ data }));
            }
            return lookup(decodeURIComponent(url.split('/').pop()!)).then(
                (data) => ({ data }),
            );
        },
    );
}

/** Mounts the register in a `<main>`, as SellerLayout does. */
function mount() {
    const host = document.createElement('main');
    document.body.appendChild(host);
    app = createApp(Sell);
    app.use(pinia);
    app.mount(host);
}

async function flush() {
    for (let i = 0; i < 5; i++) {
        await Promise.resolve();
        await nextTick();
    }
}

function input() {
    return document.querySelector<HTMLInputElement>(
        '[data-testid="scan-input"]',
    )!;
}

/** Types into the scan box and lets the debounced search run. */
async function type(text: string) {
    input().value = text;
    input().dispatchEvent(new Event('input'));
    await vi.advanceTimersByTimeAsync(MATCHES_DELAY_MS);
    await flush();
}

async function key(name: string) {
    input().dispatchEvent(new KeyboardEvent('keydown', { key: name }));
    await flush();
}

/** A key on whatever has the focus (a match, after ↓ from the box). */
async function keyOnFocus(name: string) {
    (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent('keydown', {
            key: name,
            bubbles: true,
            cancelable: true,
        }),
    );
    await flush();
}

async function pressEnter() {
    input().form!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
}

function text(testId: string) {
    return (
        document.querySelector(`[data-testid="${testId}"]`)?.textContent ?? null
    );
}

function cartNames() {
    return useCartStore().items.map((i) => `${i.quantity}x ${i.name}`);
}

/** The matches dialog's own search field (#572), or null when closed. */
function matchesField() {
    return document.querySelector<HTMLInputElement>(
        '[data-testid="matches-input"]',
    );
}

/** Whether the matches dialog is open (on the modal stack, #572). */
function matchesOpen() {
    return anyModalOpen.value;
}

/** Types into the scan box and presses Enter at once (no pause). */
async function typeAndEnter(text: string) {
    input().focus();
    input().value = text;
    input().dispatchEvent(new Event('input'));
    await pressEnter();
}

describe('Sell register search', () => {
    it('adds the highlighted match on Enter, not a barcode lookup of the text', async () => {
        serve(() => Promise.resolve([MILK, MINTS]));
        mount();

        await type('mi');
        expect(
            document.querySelectorAll('[data-testid="search-match"]'),
        ).toHaveLength(2);

        // ↓ from the dialog's field, then down one row (one column here).
        await keyOnFocus('ArrowDown');
        await keyOnFocus('ArrowDown');
        await keyOnFocus('Enter');

        expect(cartNames()).toEqual(['1x mints']);
        expect(get).not.toHaveBeenCalledWith('/products/mi', STOCK_LOOKUP);
        expect(matchesOpen()).toBe(false);
        expect(input().value).toBe('');
    });

    it('shows a failed search as an error, not as "no item matching"', async () => {
        serve(() => Promise.reject(forbidden()));
        mount();

        // A failed search opens no dialog (#572); Enter explains.
        await type('milk');
        expect(matchesOpen()).toBe(false);
        await pressEnter();

        expect(text('scan-alert')).toContain(
            "Couldn't search products: Forbidden resource",
        );
        expect(text('scan-alert')).not.toContain('No item matching');
    });

    it('shows "No item matching" only once the search has answered empty', async () => {
        serve(() => Promise.resolve([]));
        mount();

        await type('bread');
        // No match: no dialog (#572); the scan box says so on Enter.
        expect(matchesOpen()).toBe(false);
        expect(text('scan-alert')).not.toContain('No item matching');
        await pressEnter();

        expect(text('scan-alert')).toContain('No item matching "bread"');
    });

    it('never lets a slow response for an older query replace newer results', async () => {
        const pending: Record<string, (m: unknown[]) => void> = {};
        serve((name) => new Promise((resolve) => (pending[name] = resolve)));
        mount();

        await type('mi');
        await type('milk');
        pending.milk([MILK]);
        await flush();
        pending.mi([MILK, MINTS]);
        await flush();

        const shown = [
            ...document.querySelectorAll('[data-testid="search-match"]'),
        ].map((el) => el.querySelector('h4')?.textContent?.trim());
        expect(shown).toEqual(['milk']);
    });

    it('adds the only match of a name on Enter', async () => {
        serve((name) => Promise.resolve(name === 'milk' ? [MILK] : []));
        mount();

        await typeAndEnter('milk');

        expect(cartNames()).toEqual(['1x milk']);
        expect(matchesOpen()).toBe(false);
    });

    it('never auto-adds the only match of a digits-only fragment', async () => {
        // e.g. the tail of a scan that lost its first digits.
        serve((name) => Promise.resolve(name === '00022' ? [MINTS] : []));
        mount();

        await typeAndEnter('00022');

        // A typed Enter opens the dialog to pick from (#572).
        expect(cartNames()).toEqual([]);
        expect(matchesOpen()).toBe(true);
        expect(document.activeElement).toBe(matchesField());

        // Enter in its field adds the only match.
        await keyOnFocus('Enter');

        expect(cartNames()).toEqual(['1x mints']);
        expect(matchesOpen()).toBe(false);
    });

    it('keeps the next scan typed while a barcode lookup was in flight', async () => {
        let answer!: (p: unknown) => void;
        serve(
            () => Promise.resolve([]),
            () => new Promise((resolve) => (answer = resolve)),
        );
        mount();

        input().value = MILK.EAN;
        input().dispatchEvent(new Event('input'));
        await pressEnter();

        // The scanner starts the next barcode before milk comes back.
        input().value = '20000';
        input().dispatchEvent(new Event('input'));
        answer(PRODUCTS[MILK.EAN]);
        await flush();

        expect(cartNames()).toEqual(['1x milk']);
        expect(input().value).toBe('20000');
    });

    it('will not add from the previous list after a quick retype', async () => {
        serve((name) =>
            name === 'milk' ? Promise.resolve([MILK]) : new Promise(() => {}),
        );
        mount();
        await type('milk');
        expect(
            document.querySelectorAll('[data-testid="search-match"]'),
        ).toHaveLength(1);

        // Retype and press ↓+Enter before "eggs" has been answered.
        input().value = 'eggs';
        input().dispatchEvent(new Event('input'));
        await key('ArrowDown');
        await pressEnter();

        expect(cartNames()).toEqual([]);
        expect(get).not.toHaveBeenCalledWith(
            `/products/${MILK.EAN}`,
            STOCK_LOOKUP,
        );
    });

    it('reports a double Enter once, not as a failed search', async () => {
        const pending: ((m: unknown[]) => void)[] = [];
        serve(() => new Promise((resolve) => pending.push(resolve)));
        mount();

        input().value = 'bread';
        input().dispatchEvent(new Event('input'));
        await pressEnter();
        await pressEnter();
        pending[1]([]);
        await flush();
        pending[0]([]);
        await flush();

        expect(document.body.textContent).not.toContain(
            "Couldn't search products",
        );
        expect(document.body.textContent).toContain('No item matching "bread"');
    });

    it('opens the matches to pick from when several items match a typed Enter (#572)', async () => {
        serve(() => Promise.resolve([MILK, MINTS]));
        mount();

        await typeAndEnter('mi');

        expect(cartNames()).toEqual([]);
        expect(matchesOpen()).toBe(true);
        expect(matchesField()?.value).toBe('mi');
        expect(text('scan-alert')).not.toContain('items match');
    });

    it('looks a full 13-digit barcode up exactly', async () => {
        serve(() => Promise.resolve([]));
        mount();

        input().value = MILK.EAN;
        input().dispatchEvent(new Event('input'));
        await pressEnter();

        expect(get).toHaveBeenCalledWith(`/products/${MILK.EAN}`, STOCK_LOOKUP);
        expect(cartNames()).toEqual(['1x milk']);
    });

    it('adds nothing while the ticket is locked for checkout', async () => {
        serve(() => Promise.resolve([MILK]));
        mount();
        await type('milk');
        await key('ArrowDown');

        useCartStore().lock();
        await pressEnter();

        expect(cartNames()).toEqual([]);
        expect(get).not.toHaveBeenCalledWith(
            `/products/${MILK.EAN}`,
            STOCK_LOOKUP,
        );
    });
});

/** Presses `name` where the focus is, as the keyboard would. */
async function press(name: string, init: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', {
        key: name,
        bubbles: true,
        cancelable: true,
        ...init,
    });
    (document.activeElement ?? document.body).dispatchEvent(event);
    await flush();
    return event;
}

/**
 * A key as a person types it: keydown, then, unless prevented, the
 * character goes into the focused field with an `input` event, as a
 * browser does (jsdom doesn't).
 */
async function typeKey(name: string) {
    const target = document.activeElement;
    const event = new KeyboardEvent('keydown', {
        key: name,
        bubbles: true,
        cancelable: true,
    });
    (target ?? document.body).dispatchEvent(event);
    if (
        !event.defaultPrevented &&
        name.length === 1 &&
        target instanceof HTMLInputElement
    ) {
        target.dispatchEvent(new Event('beforeinput', { bubbles: true }));
        target.setRangeText(
            name,
            target.selectionStart ?? target.value.length,
            target.selectionEnd ?? target.value.length,
            'end',
        );
        target.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await flush();
    return event;
}

function buttonNamed(name: string) {
    const found = [...document.querySelectorAll('button')].find(
        (b) =>
            b.getAttribute('aria-label') === name ||
            b.textContent?.trim().startsWith(name),
    );
    if (!found) throw new Error(`No button "${name}"`);
    return found;
}

/** A click as the mouse makes it: the button takes the focus first. */
async function clickButton(button: HTMLElement) {
    // Vue drops an event older than a listener attached after it; with the
    // clock frozen, a click would look as old as the page's own listener.
    await vi.advanceTimersByTimeAsync(10);
    button.focus();
    button.click();
    await flush();
}

/** Lets a closing modal's leave transition finish. */
async function settleTransitions() {
    await flush();
    await vi.advanceTimersByTimeAsync(500);
    await flush();
}

const RECEIPT = {
    _id: 's1',
    createdAt: '2026-09-25T00:00:00.000Z',
    status: SaleStatus.COMPLETED,
    paymentType: PaymentType.CASH,
    referenceNumber: null,
    tenders: [{ type: 'CASH', amount: 10000 }],
    amountTendered: 10000,
    changeGiven: 500,
    cashierName: 'ana',
    items: [{ productName: 'milk', quantity: 1, amount: 9500 }],
    subtotal: 9500,
    discount: null,
    totalAmount: 9500,
};

/** Rings up milk and pays ₱100 cash: the receipt is left on screen. */
async function completeSale() {
    withMilkOnTicket();
    serve(() => Promise.resolve([]));
    post.mockResolvedValue({ data: RECEIPT });
    mount();
    await clickButton(buttonNamed('Tender & Charge'));
    const amount = document.activeElement as HTMLInputElement;
    amount.value = '100';
    amount.dispatchEvent(new Event('input'));
    amount.form!.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
    );
    await settleTransitions();
    expect(dialog('Transaction Complete')).not.toBeNull();
    expect(dialog('Complete Payment')).toBeNull();
    expect(useCartStore().items).toEqual([]);
}

/** Escape, then lets the closing modal's leave transition finish. */
async function escape() {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await flush();
    await vi.advanceTimersByTimeAsync(500);
    await flush();
}

function dialog(title: string) {
    return (
        [...document.querySelectorAll('[role="dialog"]')].find((d) =>
            d.textContent?.includes(title),
        ) ?? null
    );
}

function withMilkOnTicket() {
    useCartStore().add(
        { product: 'p1', EAN: MILK.EAN, name: 'milk', unitPrice: 9500 },
        1,
    );
}

describe('Sell register subtotal count (#143)', () => {
    it('says "1 Item" for one unit and "2 Items" for two', async () => {
        withMilkOnTicket();
        mount();
        await flush();
        expect(document.body.textContent).toContain('Subtotal (1 Item)');
        useCartStore().add(
            { product: 'p1', EAN: MILK.EAN, name: 'milk', unitPrice: 9500 },
            1,
        );
        await flush();
        expect(document.body.textContent).toContain('Subtotal (2 Items)');
    });
});

describe('Sell register keyboard (issue #22)', () => {
    it('F2 puts the focus in the scan box, from anywhere', async () => {
        withMilkOnTicket();
        mount();
        buttonNamed('Void Ticket').focus();

        const event = await press('F2');
        expect(event.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(input());
    });

    it('F8 opens the discount with the focus on the current choice', async () => {
        withMilkOnTicket();
        mount();
        expect(document.querySelector('#discount-options')).toBeNull();

        await press('F8');
        const options = document.querySelector('#discount-options')!;
        expect(options).not.toBeNull();
        expect(document.activeElement?.textContent?.trim()).toBe('None');
        expect(document.activeElement?.getAttribute('aria-pressed')).toBe(
            'true',
        );
    });

    it('F9 opens Tender & Charge with the focus in the amount', async () => {
        withMilkOnTicket();
        mount();

        const event = await press('F9');
        expect(event.defaultPrevented).toBe(true);
        expect(dialog('Complete Payment')).not.toBeNull();
        expect(document.activeElement?.getAttribute('aria-label')).toBe(
            'Amount tendered',
        );
    });

    it('F9 does nothing on an empty ticket', async () => {
        mount();
        await press('F9');
        expect(dialog('Complete Payment')).toBeNull();
    });

    it('leaves F5 (refresh) and modified keys to the browser', async () => {
        withMilkOnTicket();
        mount();
        expect((await press('F5')).defaultPrevented).toBe(false);
        expect((await press('F9', { ctrlKey: true })).defaultPrevented).toBe(
            false,
        );
        expect(dialog('Complete Payment')).toBeNull();
    });

    it('ignores the register keys while a modal is open', async () => {
        withMilkOnTicket();
        mount();
        await press('F9');
        const amount = document.activeElement;

        expect((await press('F8')).defaultPrevented).toBe(false);
        expect(document.querySelector('#discount-options')).toBeNull();
        await press('F2');
        expect(document.activeElement).toBe(amount);
    });

    it('shows the keys on the buttons', async () => {
        withMilkOnTicket();
        mount();
        const charge = buttonNamed('Tender & Charge');
        expect(charge.getAttribute('aria-keyshortcuts')).toBe('F9');
        expect(charge.querySelector('kbd')?.textContent).toBe('F9');
        const discount = buttonNamed('+ Apply Discount');
        expect(discount.getAttribute('aria-keyshortcuts')).toBe('F8');
        expect(discount.querySelector('kbd')?.textContent).toBe('F8');
        expect(input().getAttribute('aria-keyshortcuts')).toBe('F2');
    });
});

describe('Sell sticky scan box (issue #22)', () => {
    it('comes back to the scan box after a ticket button is clicked', async () => {
        withMilkOnTicket();
        mount();

        await clickButton(buttonNamed('One more milk'));
        expect(useCartStore().items[0].quantity).toBe(2);
        expect(document.activeElement).toBe(input());
    });

    it('comes back after a click on an empty spot of the ticket', async () => {
        withMilkOnTicket();
        mount();
        (document.activeElement as HTMLElement).blur();
        document.querySelector('table')!.click();
        await flush();
        expect(document.activeElement).toBe(input());
    });

    it('sends a scan typed while a button has the focus to the scan box', async () => {
        withMilkOnTicket();
        mount();
        buttonNamed('One more milk').focus();

        await press('4');
        expect(document.activeElement).toBe(input());

        // Space still presses a focused button.
        buttonNamed('One more milk').focus();
        await press(' ');
        expect(document.activeElement).toBe(buttonNamed('One more milk'));
    });

    it('never takes the focus from the discount reason being typed', async () => {
        withMilkOnTicket();
        mount();
        await press('F8');
        await clickButton(buttonNamed('10%'));

        const reason =
            document.querySelector<HTMLInputElement>('#discount-reason')!;
        // Picking a discount goes straight to its required reason.
        expect(document.activeElement).toBe(reason);

        reason.click();
        await flush();
        await press('a');
        expect(document.activeElement).toBe(reason);
    });

    it('comes back after a modal closes, even when its opener was a button', async () => {
        withMilkOnTicket();
        mount();
        await clickButton(buttonNamed('Tender & Charge'));
        expect(dialog('Complete Payment')).not.toBeNull();

        await escape();
        expect(dialog('Complete Payment')).toBeNull();
        expect(document.activeElement).toBe(input());
    });

    it('comes back after the receipt is closed with Escape', async () => {
        await completeSale();
        await escape();
        expect(dialog('Transaction Complete')).toBeNull();
        expect(document.activeElement).toBe(input());
    });
});

describe('Sell scan box after the other controls (issue #22 review)', () => {
    it('takes a scan typed while a link has the focus', async () => {
        mount();
        const link = document.createElement('a');
        link.href = '#';
        document.body.appendChild(link);
        link.focus();

        await press('4');
        expect(document.activeElement).toBe(input());
    });
});

describe('Sell receipt on screen (issue #22 review, decision 2026-09-25)', () => {
    it('takes the focus on the receipt itself; Enter right after opening does nothing', async () => {
        withMilkOnTicket();
        serve(() => Promise.resolve([]));
        post.mockResolvedValue({ data: RECEIPT });
        mount();
        await clickButton(buttonNamed('Tender & Charge'));
        const amount = document.activeElement as HTMLInputElement;
        amount.value = '100';
        amount.dispatchEvent(new Event('input'));
        amount.form!.dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true }),
        );
        await flush();
        const receipt = dialog('Transaction Complete');
        expect(receipt).not.toBeNull();
        expect(document.activeElement).toBe(receipt);

        // A double Enter or a scanner's trailing Enter (#640 guard).
        await press('Enter');
        expect(dialog('Transaction Complete')).not.toBeNull();
        expect(get).not.toHaveBeenCalledWith(
            `/products/${MILK.EAN}`,
            STOCK_LOOKUP,
        );
    });

    it('Enter is Next Sale once the guard has passed (#640)', async () => {
        await completeSale();
        const enter = await press('Enter');
        await settleTransitions();
        expect(enter.defaultPrevented).toBe(true);
        expect(dialog('Transaction Complete')).toBeNull();
        expect(document.activeElement).toBe(input());
        expect(cartNames()).toEqual([]);
    });

    it('arrow keys scroll the sale summary (#640)', async () => {
        await completeSale();
        const paper = document.querySelector('[data-testid="receipt-paper"]')!;
        const box = paper.parentElement!;
        let top = 0;
        Object.defineProperty(box, 'scrollHeight', { value: 1000 });
        Object.defineProperty(box, 'clientHeight', { value: 200 });
        Object.defineProperty(box, 'scrollTop', {
            get: () => top,
            set: (v: number) => (top = v),
        });
        const down = await press('ArrowDown');
        expect(down.defaultPrevented).toBe(true);
        expect(top).toBe(40);
        await press('PageDown');
        expect(top).toBe(220);
        await press('End');
        expect(top).toBe(800);
        await press('ArrowUp');
        expect(top).toBe(760);
        await press('Home');
        expect(top).toBe(0);
        expect(dialog('Transaction Complete')).not.toBeNull();
    });

    it('starts the next sale with a scan typed on the receipt', async () => {
        await completeSale();

        for (const digit of MILK.EAN) await press(digit);
        const enter = await press('Enter');
        await settleTransitions();

        expect(enter.defaultPrevented).toBe(true);
        expect(dialog('Transaction Complete')).toBeNull();
        expect(get).toHaveBeenCalledWith(`/products/${MILK.EAN}`, STOCK_LOOKUP);
        expect(cartNames()).toEqual(['1x milk']);
        expect(input().value).toBe('');
        // The added line's quantity takes the focus (#549).
        expect(document.activeElement).toBe(qtyInputs()[0]);
    });

    it('selects an unknown code scanned on the receipt (#545)', async () => {
        await completeSale();
        for (const digit of '4006381333931') await press(digit);
        await press('Enter');
        await settleTransitions();
        expect(dialog('Transaction Complete')).toBeNull();
        expect(input().value).toBe('4006381333931');
        expect(document.activeElement).toBe(input());
        expect(input().selectionStart).toBe(0);
        expect(input().selectionEnd).toBe(13);
    });

    it('keeps Next Sale and Escape closing it', async () => {
        await completeSale();
        await clickButton(buttonNamed('Next Sale'));
        await settleTransitions();
        expect(dialog('Transaction Complete')).toBeNull();
        expect(document.activeElement).toBe(input());
        expect(cartNames()).toEqual([]);
    });
});

function withTicket() {
    const cart = useCartStore();
    cart.add(
        { product: 'p1', EAN: MILK.EAN, name: 'milk', unitPrice: 9500 },
        2,
    );
    cart.add(
        { product: 'p2', EAN: MINTS.EAN, name: 'mints', unitPrice: 2500 },
        1,
    );
}

function qtyInputs() {
    return [
        ...document.querySelectorAll<HTMLInputElement>(
            '[data-testid="line-quantity"]',
        ),
    ];
}

function line(index: number) {
    return document.querySelector<HTMLElement>(
        `[data-testid="ticket-line-${index}"]`,
    )!;
}

async function typeQty(el: HTMLInputElement, value: string) {
    el.focus();
    el.value = value;
    el.dispatchEvent(new Event('input'));
    el.dispatchEvent(new Event('change'));
    await flush();
}

async function clickLine(index: number) {
    await vi.advanceTimersByTimeAsync(10);
    line(index).querySelector('td')!.click();
    await flush();
}

describe('Sell ticket quantity (#23)', () => {
    it('edits a line quantity directly', async () => {
        withTicket();
        mount();

        await typeQty(qtyInputs()[1], '12');
        expect(cartNames()).toEqual(['2x milk', '12x mints']);
    });

    it.each([
        ['0', 'Must be at least 1'],
        ['-3', 'Must be at least 1'],
        ['1.5', 'Enter a whole number'],
        ['abc', 'Enter a whole number'],
        ['', 'This field is required'],
    ])('refuses %j inline and holds the charge', async (value, message) => {
        withTicket();
        mount();

        const qty = qtyInputs()[0];
        await typeQty(qty, value);

        expect(cartNames()).toEqual(['2x milk', '1x mints']);
        const error = document.querySelector(
            '[data-testid="line-quantity-error"]',
        )!;
        expect(error.textContent).toContain(message);
        expect(qty.getAttribute('aria-invalid')).toBe('true');
        expect(qty.getAttribute('aria-describedby')).toBe(error.id);
        expect(buttonNamed('Tender & Charge').disabled).toBe(true);

        // Escape puts the line's quantity back.
        await press('Escape');
        expect(qty.value).toBe('2');
        expect(
            document.querySelector('[data-testid="line-quantity-error"]'),
        ).toBeNull();
    });

    it('commits with Enter and goes back to the scan box', async () => {
        withTicket();
        mount();
        const qty = qtyInputs()[0];
        qty.focus();
        qty.value = '4';
        qty.dispatchEvent(new Event('input'));
        await press('Enter');
        expect(cartNames()).toEqual(['4x milk', '1x mints']);
        expect(document.activeElement).toBe(input());
    });

    it('F9 while a quantity is being typed charges the typed quantity', async () => {
        withTicket();
        mount();
        const qty = qtyInputs()[1];
        qty.focus();
        qty.value = '3';
        qty.dispatchEvent(new Event('input'));

        await press('F9');
        expect(cartNames()).toEqual(['2x milk', '3x mints']);
        expect(dialog('Complete Payment')?.textContent).toContain('₱265.00');
    });

    it('F4 focuses the quantity of the top line, from the scan box', async () => {
        withTicket();
        mount();
        expect(document.activeElement).toBe(input());

        const event = await press('F4');
        expect(event.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(qtyInputs()[0]);
        expect(line(0).getAttribute('aria-current')).toBe('true');
    });

    it('F4 goes to the top line even when another line is selected', async () => {
        withTicket();
        mount();
        await clickLine(1);
        await press('F4');
        expect(document.activeElement).toBe(qtyInputs()[0]);
    });

    it('↑/↓ in a quantity move to the next line, selecting it; no wrap', async () => {
        withTicket();
        mount();
        await press('F4');
        const up = await press('ArrowUp');
        expect(up.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(qtyInputs()[0]);

        await press('ArrowDown');
        expect(document.activeElement).toBe(qtyInputs()[1]);
        expect(line(1).getAttribute('aria-current')).toBe('true');
        await press('ArrowDown');
        expect(document.activeElement).toBe(qtyInputs()[1]);
    });

    it('↓ commits the typed quantity first, as Enter does', async () => {
        withTicket();
        mount();
        await press('F4');
        qtyInputs()[0].value = '5';
        qtyInputs()[0].dispatchEvent(new Event('input'));
        await press('ArrowDown');
        expect(cartNames()).toEqual(['5x milk', '1x mints']);
        expect(document.activeElement).toBe(qtyInputs()[1]);
    });

    it('+ and − step a piece quantity; − stops at 1', async () => {
        withTicket();
        mount();
        await press('F4');
        expect((await press('+')).defaultPrevented).toBe(true);
        expect(cartNames()).toEqual(['3x milk', '1x mints']);
        expect(document.activeElement).toBe(qtyInputs()[0]);
        expect(qtyInputs()[0].value).toBe('3');
        await press('-');
        await press('-');
        await press('-');
        expect(cartNames()).toEqual(['1x milk', '1x mints']);
        expect(input().value).toBe('');
    });

    it('+ commits a typed quantity first', async () => {
        withTicket();
        mount();
        await press('F4');
        qtyInputs()[0].value = '5';
        qtyInputs()[0].dispatchEvent(new Event('input'));
        await press('+');
        expect(cartNames()).toEqual(['6x milk', '1x mints']);
    });

    it('↓ keeps the focus on a refused quantity', async () => {
        withTicket();
        mount();
        await press('F4');
        qtyInputs()[0].value = '0';
        qtyInputs()[0].dispatchEvent(new Event('input'));
        await press('ArrowDown');
        expect(document.activeElement).toBe(qtyInputs()[0]);
        expect(cartNames()).toEqual(['2x milk', '1x mints']);
    });

    it('selects the line just scanned', async () => {
        withTicket();
        serve(() => Promise.resolve([]));
        mount();
        input().value = MILK.EAN;
        input().dispatchEvent(new Event('input'));
        await pressEnter();

        expect(line(0).getAttribute('aria-current')).toBe('true');
        await press('F4');
        expect(document.activeElement).toBe(qtyInputs()[0]);
    });
});

describe('Sell line removal with Undo (decision 2026-09-25)', () => {
    function undoBar() {
        return document.querySelector('[data-testid="undo-bar"]');
    }

    it('Delete removes the selected line at once, and Undo puts it back', async () => {
        withTicket();
        useCartStore().add(
            {
                product: 'p3',
                EAN: '2000000000039',
                name: 'bread',
                unitPrice: 6000,
            },
            3,
        );
        mount();

        await clickLine(1);
        // The clicked line keeps the focus, so Delete reaches it.
        expect(document.activeElement).toBe(line(1));
        const event = await press('Delete');

        expect(event.defaultPrevented).toBe(true);
        expect(cartNames()).toEqual(['2x milk', '3x bread']);
        expect(undoBar()?.textContent).toContain('Removed 1× mints');
        expect(undoBar()?.closest('[aria-live="polite"]')).not.toBeNull();

        await clickButton(buttonNamed('Undo'));
        expect(cartNames()).toEqual(['2x milk', '1x mints', '3x bread']);
        expect(undoBar()).toBeNull();
    });

    it('the trash button removes with Undo too', async () => {
        withTicket();
        mount();
        await clickButton(buttonNamed('Remove milk'));
        expect(cartNames()).toEqual(['1x mints']);
        // #460: the scan box takes the focus back, not the next line.
        expect(document.activeElement).toBe(input());

        await clickButton(buttonNamed('Undo'));
        expect(cartNames()).toEqual(['2x milk', '1x mints']);
    });

    it('One less on a single unit removes the line with Undo', async () => {
        withTicket();
        mount();
        await clickButton(buttonNamed('One less mints'));
        expect(cartNames()).toEqual(['2x milk']);
        expect(undoBar()).not.toBeNull();
        // #471: like the trash button, the scan box takes the focus back.
        expect(document.activeElement).toBe(input());

        await clickButton(buttonNamed('Undo'));
        expect(cartNames()).toEqual(['2x milk', '1x mints']);
    });

    it('offers Undo for a few seconds only', async () => {
        withTicket();
        mount();
        await clickButton(buttonNamed('Remove milk'));
        expect(undoBar()).not.toBeNull();

        await vi.advanceTimersByTimeAsync(4900);
        await flush();
        expect(undoBar()).not.toBeNull();

        await vi.advanceTimersByTimeAsync(200);
        await flush();
        expect(undoBar()).toBeNull();
        expect(cartNames()).toEqual(['1x mints']);
    });

    it('Delete never fires while there is text in the scan box', async () => {
        withTicket();
        mount();
        await clickLine(0);
        input().focus();
        await type('mil');

        const event = await press('Delete');
        expect(event.defaultPrevented).toBe(false);
        expect(cartNames()).toEqual(['2x milk', '1x mints']);
        expect(undoBar()).toBeNull();
    });
});

describe('Sell Delete from the empty scan box (#85)', () => {
    function undoBar() {
        return document.querySelector('[data-testid="undo-bar"]');
    }

    it('removes the most recently added line, and Undo puts it back', async () => {
        withTicket();
        mount();
        input().focus();
        expect(input().value).toBe('');

        const event = await press('Delete');
        expect(event.defaultPrevented).toBe(true);
        expect(cartNames()).toEqual(['2x milk']);
        expect(undoBar()?.textContent).toContain('Removed 1× mints');
        // The scan box keeps the focus, so the next scan (or Delete) works.
        expect(document.activeElement).toBe(input());

        await clickButton(buttonNamed('Undo'));
        expect(cartNames()).toEqual(['2x milk', '1x mints']);
    });

    it('goes on removing from the bottom, one line per press', async () => {
        withTicket();
        mount();
        input().focus();

        await press('Delete');
        await press('Delete');
        expect(cartNames()).toEqual([]);
        expect(undoBar()?.textContent).toContain('Removed 2× milk');
        expect((await press('Delete')).defaultPrevented).toBe(false);
    });

    async function scan(EAN: string) {
        input().focus();
        input().value = EAN;
        input().dispatchEvent(new Event('input'));
        await pressEnter();
    }

    it('removes the highlighted line: scan A, scan B, scan A removes A', async () => {
        serve(() => Promise.resolve([]));
        mount();
        await scan(MILK.EAN);
        await scan(MINTS.EAN);
        await scan(MILK.EAN);
        expect(cartNames()).toEqual(['2x milk', '1x mints']);
        // The repeat scan merged into milk in place and highlighted it.
        expect(line(0).getAttribute('aria-current')).toBe('true');
        expect(input().value).toBe('');
        // The line's quantity has the focus (#549); Delete there removes it.
        expect(document.activeElement).toBe(qtyInputs()[0]);

        expect((await press('Delete')).defaultPrevented).toBe(true);
        expect(cartNames()).toEqual(['1x mints']);
        expect(undoBar()?.textContent).toContain('Removed 2× milk');

        await clickButton(buttonNamed('Undo'));
        expect(cartNames()).toEqual(['2x milk', '1x mints']);
    });

    it('falls back to the last line when nothing is highlighted', async () => {
        withTicket();
        mount();
        input().focus();

        await press('Delete');
        expect(cartNames()).toEqual(['2x milk']);
    });

    it('ignores an auto-repeated Delete (a held or stuck key)', async () => {
        withTicket();
        mount();
        input().focus();

        const held = await press('Delete', { repeat: true });
        expect(held.defaultPrevented).toBe(false);
        expect(cartNames()).toEqual(['2x milk', '1x mints']);

        // One press, then the repeats while it is held: one line goes.
        await press('Delete');
        await press('Delete', { repeat: true });
        await press('Delete', { repeat: true });
        expect(cartNames()).toEqual(['2x milk']);
    });

    it('ignores Delete during IME composition (the box reads empty)', async () => {
        withTicket();
        mount();
        input().focus();

        const event = await press('Delete', { isComposing: true });
        expect(event.defaultPrevented).toBe(false);
        expect(cartNames()).toEqual(['2x milk', '1x mints']);
    });

    it('edits the text instead while the box has any', async () => {
        withTicket();
        mount();
        input().focus();
        input().value = '4800';
        input().dispatchEvent(new Event('input'));
        await flush();

        const event = await press('Delete');
        expect(event.defaultPrevented).toBe(false);
        expect(cartNames()).toEqual(['2x milk', '1x mints']);
    });

    it('does nothing while a modal is open', async () => {
        withTicket();
        mount();
        await clickButton(buttonNamed('Void Ticket'));
        expect(dialog('Void this ticket')).not.toBeNull();
        // Even with the scan box focused under the dialog.
        input().focus();

        const event = await press('Delete');
        expect(event.defaultPrevented).toBe(false);
        expect(cartNames()).toEqual(['2x milk', '1x mints']);
    });

    it('does nothing while the ticket is locked for checkout', async () => {
        withTicket();
        mount();
        useCartStore().lock();
        await flush();
        input().focus();

        expect((await press('Delete')).defaultPrevented).toBe(false);
        expect(cartNames()).toEqual(['2x milk', '1x mints']);
    });
});

describe('Sell toasts keep clear of the Undo bar (#85)', () => {
    it('raises the toasts while the Undo bar shows, and resets on leaving', async () => {
        withTicket();
        mount();
        const ui = useUIStore();
        expect(ui.registerToast.undoShown).toBe(false);

        await clickButton(buttonNamed('Remove milk'));
        expect(
            document.querySelector('[data-testid="undo-bar"]'),
        ).not.toBeNull();
        expect(ui.registerToast.undoShown).toBe(true);

        await clickButton(buttonNamed('Undo'));
        expect(ui.registerToast.undoShown).toBe(false);

        await clickButton(buttonNamed('Remove milk'));
        expect(ui.registerToast.undoShown).toBe(true);
        app!.unmount();
        app = null;
        expect(ui.registerToast).toEqual(REGISTER_TOAST_IDLE);
    });
});

describe('Sell keeps the focused line in view (#559)', () => {
    const scroll = vi.fn();
    beforeEach(() => {
        scroll.mockClear();
        Element.prototype.scrollIntoView = scroll;
    });
    afterEach(() => {
        delete (Element.prototype as Partial<Element>).scrollIntoView;
    });
    function lastScrolled(): unknown {
        const contexts = scroll.mock.contexts as unknown[];
        return contexts[contexts.length - 1];
    }
    function ticketScroll() {
        return document.querySelector('[data-testid="ticket-scroll"]')!;
    }

    it('the rows scroller has a spacer and scroll padding of the same size', async () => {
        withTicket();
        mount();
        const scroller = ticketScroll() as HTMLElement;
        const spacer = scroller.querySelector<HTMLElement>(
            '[data-testid="ticket-spacer"]',
        )!;
        expect(scroller.classList).toContain('overflow-x-auto');
        expect(scroller.contains(line(1))).toBe(true);
        // Last in the scrolled content, so the last row can scroll clear.
        expect(scroller.lastElementChild).toBe(spacer);
        expect(spacer.style.height).toBe('16px');
        expect(scroller.style.scrollPaddingBottom).toBe('16px');
    });

    it('F4 then ↓ scrolls the next line into view (nearest)', async () => {
        withTicket();
        mount();
        input().focus();
        scroll.mockClear();
        await press('F4');
        expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
        // The row, then the quantity itself: a stacked phone row can be
        // taller than the scroller (#697).
        const lastTwo = () => scroll.mock.contexts.slice(-2) as unknown[];
        expect(lastTwo()).toEqual([line(0), document.activeElement]);
        await press('ArrowDown');
        expect(lastTwo()).toEqual([line(1), document.activeElement]);
        expect(document.activeElement).toBe(line(1).querySelector('input'));
    });

    it('arrow keys in the ticket scroll the next line into view', async () => {
        withTicket();
        mount();
        await clickLine(0);
        scroll.mockClear();
        await press('ArrowDown');
        expect(lastScrolled()).toBe(line(1));
        expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
    });
});

describe('Sell Void Ticket (decision 2026-09-25)', () => {
    it('asks first, and Keep Ticket keeps it', async () => {
        withTicket();
        mount();

        await clickButton(buttonNamed('Void Ticket'));
        const asked = dialog('Void this ticket (2 lines, 3 items)?');
        expect(asked).not.toBeNull();

        await clickButton(buttonNamed('Keep Ticket'));
        await settleTransitions();
        expect(dialog('Void this ticket')).toBeNull();
        expect(cartNames()).toEqual(['2x milk', '1x mints']);
    });

    it('voids the ticket, its discount and the saved basket once confirmed', async () => {
        const cart = useCartStore();
        cart.setOwner('u-ana');
        withTicket();
        mount();
        await press('F8');
        await clickButton(buttonNamed('10%'));
        expect(
            localStorage.getItem('grocery_pos_cart_v1:u-ana'),
        ).not.toBeNull();

        await clickButton(buttonNamed('Void Ticket'));
        const confirmButton = [
            ...dialog('Void this ticket')!.querySelectorAll('button'),
        ].find((b) => b.textContent?.trim() === 'Void Ticket')!;
        await clickButton(confirmButton);
        await settleTransitions();

        expect(cartNames()).toEqual([]);
        expect(cart.discount).toBeNull();
        expect(localStorage.getItem('grocery_pos_cart_v1:u-ana')).toBeNull();
        expect(document.body.textContent).toContain('+ Apply Discount');
    });
});

describe('Sell Void Ticket counts (#85)', () => {
    it('says "1 line, 1 item" for a single unit', async () => {
        withMilkOnTicket();
        mount();
        await clickButton(buttonNamed('Void Ticket'));
        expect(dialog('Void this ticket (1 line, 1 item)?')).not.toBeNull();
    });

    it('says "1 line, N items" for one line of several units', async () => {
        useCartStore().add(
            { product: 'p1', EAN: MILK.EAN, name: 'milk', unitPrice: 9500 },
            4,
        );
        mount();
        await clickButton(buttonNamed('Void Ticket'));
        expect(dialog('Void this ticket (1 line, 4 items)?')).not.toBeNull();
    });
});

describe('Sell has no N* multiplier (#550)', () => {
    function badge() {
        return document.querySelector('[data-testid="multiplier-badge"]');
    }

    it('searches a typed 3* as text: not found, nothing added, no badge', async () => {
        const seen: string[] = [];
        serve((name) => {
            seen.push(name);
            return Promise.resolve([]);
        });
        mount();
        expect(document.querySelector('select')).toBeNull();
        await type('3*');
        expect(badge()).toBeNull();
        await pressEnter();
        expect(cartNames()).toEqual([]);
        expect(text('scan-alert')).toContain('No item matching "3*"');
        expect(seen).toContain('3*');
    });

    it('adds a scan after a typed 3* once, as typed text', async () => {
        serve(() => Promise.resolve([]));
        mount();
        await type('3*milk');
        expect(badge()).toBeNull();
        input().value = MILK.EAN;
        input().dispatchEvent(new Event('input'));
        await pressEnter();
        expect(cartNames()).toEqual(['1x milk']);
        expect(badge()).toBeNull();
    });

    it('treats 24*<barcode> as text, never a multiplied scan', async () => {
        serve(() => Promise.resolve([]));
        mount();
        input().value = `24*${MILK.EAN}`;
        input().dispatchEvent(new Event('input'));
        await pressEnter();
        expect(cartNames()).toEqual([]);
        expect(text('scan-alert')).toContain(
            `No item matching "24*${MILK.EAN}"`,
        );
    });
});

describe('Sell scan feedback (#23)', () => {
    it('announces a success politely, and it fades', async () => {
        serve(() => Promise.resolve([]));
        mount();
        input().value = MILK.EAN;
        input().dispatchEvent(new Event('input'));
        await pressEnter();

        const status = document.querySelector('[data-testid="scan-status"]')!;
        expect(status.getAttribute('aria-live')).toBe('polite');
        expect(status.textContent).toContain('Scanned: milk');

        await vi.advanceTimersByTimeAsync(3000);
        await flush();
        expect(status.textContent?.trim()).toBe('');
    });

    it('announces an error assertively and keeps it until the next scan', async () => {
        serve(() => Promise.resolve([]));
        mount();
        await type('bread');
        await pressEnter();

        const alert = document.querySelector('[data-testid="scan-alert"]')!;
        expect(alert.getAttribute('aria-live')).toBe('assertive');
        expect(alert.getAttribute('role')).toBe('alert');
        expect(alert.textContent).toContain('No item matching "bread"');

        await vi.advanceTimersByTimeAsync(10_000);
        await flush();
        expect(alert.textContent).toContain('No item matching "bread"');

        input().value = MILK.EAN;
        input().dispatchEvent(new Event('input'));
        await pressEnter();
        expect(alert.textContent?.trim()).toBe('');
        expect(cartNames()).toEqual(['1x milk']);
    });
});

describe('Sell stock warning (#422)', () => {
    function warning() {
        return document
            .querySelector('[data-testid="stock-warning"]')
            ?.textContent?.trim();
    }
    async function scanMilk() {
        input().value = MILK.EAN;
        input().dispatchEvent(new Event('input'));
        await pressEnter();
    }

    it('adds an out-of-stock line and warns with the available stock', async () => {
        serve(
            () => Promise.resolve([]),
            () => Promise.resolve({ ...PRODUCTS[MILK.EAN], stock: 0 }),
        );
        mount();
        await scanMilk();
        expect(cartNames()).toEqual(['1x milk']);
        expect(warning()).toBe(
            'Only 0 pc of milk in stock. Checkout may refuse this line.',
        );
    });

    it('warns once a second scan passes the known stock', async () => {
        serve(
            () => Promise.resolve([]),
            () => Promise.resolve({ ...PRODUCTS[MILK.EAN], stock: 1 }),
        );
        mount();
        await scanMilk();
        expect(warning()).toBeUndefined();
        await scanMilk();
        expect(cartNames()).toEqual(['2x milk']);
        expect(warning()).toContain('Only 1 pc of milk in stock');
    });

    function button(label: string) {
        return document.querySelector<HTMLButtonElement>(
            `button[aria-label="${label}"]`,
        )!;
    }
    function withStock(stock: number) {
        serve(
            () => Promise.resolve([]),
            () => Promise.resolve({ ...PRODUCTS[MILK.EAN], stock }),
        );
    }

    it('warns when a typed quantity passes the stock, and clears when it drops back', async () => {
        withStock(2);
        mount();
        await scanMilk();
        const qty = qtyInputs()[0];
        qty.focus();
        qty.value = '3';
        qty.dispatchEvent(new Event('input'));
        await press('Enter');
        expect(cartNames()).toEqual(['3x milk']);
        expect(warning()).toContain('Only 2 pc of milk in stock');
        qty.focus();
        qty.value = '2';
        qty.dispatchEvent(new Event('input'));
        await press('Enter');
        expect(warning()).toBeUndefined();
    });

    it('+ crosses the stock and warns; − brings it back and clears', async () => {
        withStock(1);
        mount();
        await scanMilk();
        expect(warning()).toBeUndefined();
        button('One more milk').click();
        await flush();
        expect(warning()).toContain('Only 1 pc of milk in stock');
        button('One less milk').click();
        await flush();
        expect(warning()).toBeUndefined();
    });

    it('clears the warning when its line is removed', async () => {
        withStock(0);
        mount();
        await scanMilk();
        expect(warning()).toBeDefined();
        button('Remove milk').click();
        await flush();
        expect(cartNames()).toEqual([]);
        expect(warning()).toBeUndefined();
    });

    it('shows nothing for an offline add, even after an online one', async () => {
        withStock(0);
        mount();
        await scanMilk();
        expect(warning()).toBeDefined();
        const offline = useOfflineStore();
        offline.setConnection(false);
        vi.spyOn(offline, 'product').mockResolvedValue({
            ...PRODUCTS[MILK.EAN],
            stock: 0,
        } as unknown as ProductView);
        await scanMilk();
        expect(cartNames()).toEqual(['2x milk']);
        expect(warning()).toBeUndefined();
    });

    it('shows nothing when the lookup names no stock', async () => {
        serve(() => Promise.resolve([]));
        mount();
        await scanMilk();
        expect(warning()).toBeUndefined();
    });

    function lineHint() {
        return (
            document
                .querySelector('[data-testid="line-stock-hint"]')
                ?.textContent?.trim() ?? null
        );
    }

    it('hints low or out of stock on the ticket line (#482)', async () => {
        withStock(0);
        mount();
        await scanMilk();
        expect(lineHint()).toBe('Out of stock');
        button('Remove milk').click();
        await flush();
        expect(lineHint()).toBeNull();
    });

    it('keeps the hint when Undo puts the line back (#482 review)', async () => {
        withStock(0);
        mount();
        await scanMilk();
        button('Remove milk').click();
        await flush();
        expect(lineHint()).toBeNull();
        const undoButton = [
            ...document.querySelectorAll<HTMLButtonElement>('button'),
        ].find((b) => b.textContent?.trim().startsWith('Undo'))!;
        undoButton.click();
        await flush();
        expect(cartNames()).toEqual(['1x milk']);
        expect(lineHint()).toBe('Out of stock');
    });

    it('hints at the low stock level and not above it (#482)', async () => {
        serve(
            () => Promise.resolve([]),
            () =>
                Promise.resolve({
                    ...PRODUCTS[MILK.EAN],
                    stock: 4,
                    reorderLevel: 4,
                }),
        );
        mount();
        await scanMilk();
        expect(lineHint()).toBe('Low stock (4 pc left)');
    });

    function shortStockRefusal(available: number, unit?: string) {
        const config = { headers: new AxiosHeaders() };
        return new AxiosError('Bad', 'ERR_BAD_REQUEST', config, null, {
            status: 400,
            statusText: '',
            data: {
                statusCode: 400,
                error: ErrorCode.VALIDATION_INVALID_INPUT,
                message: 'Insufficient stock for one or more products',
                details: [
                    {
                        product: PRODUCTS[MILK.EAN]._id,
                        name: 'milk',
                        unit,
                        requested: 2,
                        available,
                    },
                ],
            },
            headers: {},
            config,
        });
    }
    async function chargeCash() {
        await clickButton(buttonNamed('Tender & Charge'));
        const amount = document.activeElement as HTMLInputElement;
        amount.value = '500';
        amount.dispatchEvent(new Event('input'));
        amount.form!.dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true }),
        );
        await settleTransitions();
    }

    it.each([
        [0, 'Out of stock'],
        [1, 'Low stock (1 pc left)'],
    ])(
        'updates the line hint after an insufficient-stock refusal (#504, available %i)',
        async (available, hint) => {
            serve(
                () => Promise.resolve([]),
                () =>
                    Promise.resolve({
                        ...PRODUCTS[MILK.EAN],
                        stock: 2,
                        reorderLevel: 4,
                    }),
            );
            post.mockRejectedValue(shortStockRefusal(available));
            mount();
            await scanMilk();
            await scanMilk();
            expect(lineHint()).toBe('Low stock (2 pc left)');
            await chargeCash();
            expect(post).toHaveBeenCalled();
            expect(lineHint()).toBe(hint);
        },
    );

    it('keeps the ticket and marks the shift as elsewhere on SHIFT_OTHER_TERMINAL (#509)', async () => {
        withStock(5);
        const message =
            'Your shift is open on Lane 2. Close it there, or ask an admin to force-close.';
        const config = { headers: new AxiosHeaders() };
        post.mockRejectedValue(
            new AxiosError('409', 'ERR_BAD_REQUEST', config, null, {
                status: 409,
                statusText: '',
                data: {
                    statusCode: 409,
                    error: ErrorCode.SHIFT_OTHER_TERMINAL,
                    message,
                    details: { terminal: 'Lane 2' },
                },
                headers: {},
                config,
            }),
        );
        const served = get.getMockImplementation() as (
            url: string,
            ...rest: unknown[]
        ) => Promise<unknown>;
        get.mockImplementation((url: string, ...rest: unknown[]) =>
            url === '/shifts/current'
                ? Promise.resolve({
                      data: {
                          shift: {
                              ...useShiftStore().activeShift!,
                              terminal: 'Lane 2',
                              onThisTerminal: false,
                          },
                      },
                  })
                : served(url, ...rest),
        );
        mount();
        await scanMilk();
        await chargeCash();

        expect(cartNames()).toEqual(['1x milk']);
        expect(useShiftStore().activeShift?.onThisTerminal).toBe(false);
        expect(useShiftStore().otherTerminalNotice).toBe(message);
        expect(document.body.textContent).toContain(
            'Your shift is open on Lane 2',
        );
        // Nothing was recorded: the attempt is released so it can be parked.
        expect(useCartStore().attempt).toBeNull();
    });

    it('warns with the refused available stock after a refusal (#504)', async () => {
        withStock(5);
        post.mockRejectedValue(shortStockRefusal(1));
        mount();
        await scanMilk();
        await scanMilk();
        expect(warning()).toBeUndefined();
        await chargeCash();
        expect(warning()).toContain('Only 1 pc of milk in stock');
    });

    it('hints a measured line in its display unit after a refusal (#504)', async () => {
        serve(
            () => Promise.resolve([]),
            () =>
                Promise.resolve({
                    ...PRODUCTS[MILK.EAN],
                    unit: 'KG',
                    stock: 5000,
                    reorderLevel: 1000,
                }),
        );
        post.mockRejectedValue(shortStockRefusal(450, 'KG'));
        mount();
        await scanMilk();
        expect(lineHint()).toBeNull();
        // A weighed line takes its weight before the charge (#547).
        await typeQty(qtyInputs()[0], '1');
        await chargeCash();
        expect(lineHint()).toBe('Low stock (0.450 kg left)');
    });

    it.each([
        [0, 'Out of stock'],
        [1, null],
    ])(
        'a line restored from storage hints only out of stock after a refusal (#504, available %i)',
        async (available, hint) => {
            withMilkOnTicket();
            serve(() => Promise.resolve([]));
            post.mockRejectedValue(shortStockRefusal(available));
            mount();
            expect(lineHint()).toBeNull();
            await chargeCash();
            expect(post).toHaveBeenCalled();
            expect(lineHint()).toBe(hint);
        },
    );

    it('shows no line hint offline or without a stock (#482)', async () => {
        serve(() => Promise.resolve([]));
        mount();
        await scanMilk();
        expect(lineHint()).toBeNull();
        const offline = useOfflineStore();
        offline.setConnection(false);
        vi.spyOn(offline, 'product').mockResolvedValue({
            ...PRODUCTS[MILK.EAN],
            stock: 0,
        } as unknown as ProductView);
        await scanMilk();
        expect(lineHint()).toBeNull();
    });

    it('asks the online search for the stock hint (#482)', async () => {
        serve(() => Promise.resolve([]));
        mount();
        input().value = 'milk';
        input().dispatchEvent(new Event('input'));
        await pressEnter();
        const call = get.mock.calls.find(
            ([url]) => url === '/products/matches',
        ) as [string, { params: Record<string, unknown> }] | undefined;
        expect(call?.[1].params).toEqual({ name: 'milk', withStock: true });
    });
});

describe('Sell barcode lookup errors (#27)', () => {
    function apiError(status: number, error: ErrorCode) {
        const config = { headers: new AxiosHeaders() };
        return new AxiosError(
            'Request failed',
            'ERR_BAD_REQUEST',
            config,
            null,
            {
                status,
                statusText: '',
                data: { statusCode: status, error, message: 'x' },
                headers: {},
                config,
            },
        );
    }

    async function scanUnknown(error: unknown) {
        serve(
            () => Promise.resolve([]),
            () => Promise.reject(error),
        );
        mount();
        input().value = '4006381333931';
        input().dispatchEvent(new Event('input'));
        await pressEnter();
    }

    it('says a barcode is not found when the API answers PRODUCT_NOT_FOUND', async () => {
        await scanUnknown(apiError(404, ErrorCode.PRODUCT_NOT_FOUND));
        expect(text('scan-alert')).toContain(
            'Barcode "4006381333931" not found',
        );
    });

    it('says the lookup failed for any other error', async () => {
        await scanUnknown(apiError(503, ErrorCode.INTERNAL_ERROR));
        expect(text('scan-alert')).toContain('Could not look up that code');
    });
});

describe('Sell barcode-length scans (#87)', () => {
    const UPC_A = '036000291452';
    const EAN_8 = '96385074';
    /** Saved before #14 with a wrong check digit (should end in 1). */
    const LEGACY = '4006381333932';
    /** Longer codes whose 12- and 8-digit prefixes have valid check digits. */
    const LONG_12 = '4801234567088';
    const LONG_8 = '4801243067005';
    type Product = { _id: string; EAN: string; name: string; price: number };
    const STORED: Record<string, Product> = {
        [UPC_A]: { _id: 'p3', EAN: UPC_A, name: 'tissue', price: 4500 },
        [EAN_8]: { _id: 'p4', EAN: EAN_8, name: 'gum', price: 1000 },
        [LEGACY]: { _id: 'p5', EAN: LEGACY, name: 'bread', price: 1999 },
        [LONG_12]: { _id: 'p6', EAN: LONG_12, name: 'soap', price: 3000 },
        [LONG_8]: { _id: 'p7', EAN: LONG_8, name: 'rice', price: 5000 },
    };
    const asMatch = (p: Product) => ({
        product: p._id,
        EAN: p.EAN,
        name: p.name,
    });

    function notFound() {
        const config = { headers: new AxiosHeaders() };
        return new AxiosError(
            'Request failed',
            'ERR_BAD_REQUEST',
            config,
            null,
            {
                status: 404,
                statusText: '',
                data: {
                    statusCode: 404,
                    error: ErrorCode.PRODUCT_NOT_FOUND,
                    message: 'No Product found',
                },
                headers: {},
                config,
            },
        );
    }

    /**
     * Exact lookups answer from STORED; matches are every stored code that
     * starts with the digits, as the API's barcode prefix search would.
     */
    function serveStored() {
        serve(
            (name) =>
                Promise.resolve(
                    Object.values(STORED)
                        .filter((p) => p.EAN.startsWith(name))
                        .map(asMatch),
                ),
            (EAN) =>
                STORED[EAN]
                    ? Promise.resolve(STORED[EAN])
                    : Promise.reject(notFound()),
        );
    }

    async function scan(code: string) {
        input().value = code;
        input().dispatchEvent(new Event('input'));
        await pressEnter();
    }

    function urls() {
        return get.mock.calls.map(([url]) => url as string);
    }

    it.each([
        ['a 12-digit UPC-A', UPC_A, 'tissue'],
        ['an 8-digit EAN-8', EAN_8, 'gum'],
        ['a 13-digit legacy code with a wrong check digit', LEGACY, 'bread'],
    ])(
        'looks %s up exactly and adds it, in one request',
        async (_label, code, name) => {
            serveStored();
            mount();

            await scan(code);

            expect(urls()).toEqual([`/products/${code}`]);
            expect(cartNames()).toEqual([`1x ${name}`]);
            expect(text('scan-status')).toContain(`Scanned: ${name}`);
        },
    );

    it.each([
        ['12', LONG_12.slice(0, 12), 'soap'],
        ['8', LONG_8.slice(0, 8), 'rice'],
    ])(
        'falls back to the matches for a typed %s-digit prefix that is not a stored code',
        async (_label, prefix) => {
            serveStored();
            mount();

            await scan(prefix);

            // The miss costs exactly one search, nothing more.
            expect(urls()).toEqual([
                `/products/${prefix}`,
                '/products/matches',
            ]);
            expect(cartNames()).toEqual([]);
            expect(text('scan-alert')).not.toContain('not found');
            // Digits are never auto-added, even with one match: a typed
            // Enter opens the matches to pick from (#572).
            expect(matchesOpen()).toBe(true);
            expect(document.getElementById('product-match-0')).not.toBeNull();
        },
    );

    it('lists every match of a prefix that hits several codes', async () => {
        serveStored();
        mount();

        await scan('48012');

        // Not barcode-length: searched only, as before.
        expect(urls()).toEqual(['/products/matches']);
        expect(matchesOpen()).toBe(true);
        expect(
            document.querySelectorAll('[data-testid="search-match"]'),
        ).toHaveLength(2);
    });

    it.each([
        ['12-digit', '012345678905'],
        ['8-digit', '40170725'],
        ['13-digit wrong-check-digit', '4006381333930'],
    ])(
        'says an unknown %s code is not found when nothing matches either',
        async (_label, code) => {
            serveStored();
            mount();

            await scan(code);

            expect(urls()).toEqual([`/products/${code}`, '/products/matches']);
            expect(cartNames()).toEqual([]);
            expect(text('scan-alert')).toContain(`Barcode "${code}" not found`);
        },
    );

    it('keeps the live search of text retyped while a lookup was missing', async () => {
        let answer!: (value: unknown) => void;
        serve(
            () => Promise.resolve([]),
            () =>
                new Promise((_resolve, reject) => {
                    answer = () => reject(notFound());
                }),
        );
        mount();

        await scan(UPC_A);
        input().value = 'milk';
        input().dispatchEvent(new Event('input'));
        answer(undefined);
        await flush();

        expect(urls()).toEqual([`/products/${UPC_A}`]);
        expect(text('scan-alert')).not.toContain('not found');
    });
});

describe('Sell match list (#22 follow-up)', () => {
    it('scrolls the highlighted match into view', async () => {
        const scroll = vi.fn();
        Element.prototype.scrollIntoView = scroll;
        try {
            serve(() => Promise.resolve([MILK, MINTS]));
            mount();
            await type('mi');
            await keyOnFocus('ArrowDown');
            await keyOnFocus('ArrowDown');
            expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
            expect(scroll.mock.contexts[scroll.mock.contexts.length - 1]).toBe(
                document.getElementById('product-match-1'),
            );
        } finally {
            delete (Element.prototype as Partial<Element>).scrollIntoView;
        }
    });
});

describe('Sell match grid keys (#322)', () => {
    const GRID = [
        MILK,
        MINTS,
        { product: 'p3', EAN: '2000000000039', name: 'mixed nuts' },
        { product: 'p4', EAN: '2000000000046', name: 'mild salsa' },
        { product: 'p5', EAN: '2000000000053', name: 'mirin' },
    ];

    const options = () => [
        ...document.querySelectorAll<HTMLButtonElement>(
            '[data-testid="search-match"]',
        ),
    ];
    const focused = () => options().indexOf(document.activeElement as never);

    /** Lists five matches, laid out in `columns` columns. */
    async function listed(columns: 1 | 2) {
        serve(() => Promise.resolve(GRID));
        mount();
        await type('mi');
        // jsdom has no stylesheet: give the grid its rendered tracks.
        document.querySelector<HTMLElement>(
            '[data-testid="search-matches"]',
        )!.style.gridTemplateColumns = columns === 2 ? '1fr 1fr' : '1fr';
        await keyOnFocus('ArrowDown');
    }

    it('↓ from the dialog field puts the real focus on the first match', async () => {
        await listed(2);
        expect(focused()).toBe(0);
        expect(options()[0].getAttribute('aria-selected')).toBe('true');
        expect(options().map((o) => o.tabIndex)).toEqual([0, -1, -1, -1, -1]);
    });

    it('moves by visual direction in two columns, and ↑ from the top row returns to the field', async () => {
        await listed(2);
        await keyOnFocus('ArrowRight');
        expect(focused()).toBe(1);
        expect(options()[1].getAttribute('aria-selected')).toBe('true');
        expect(options()[0].getAttribute('aria-selected')).toBe('false');
        await keyOnFocus('ArrowLeft');
        expect(focused()).toBe(0);
        await keyOnFocus('ArrowDown');
        expect(focused()).toBe(2);
        await keyOnFocus('ArrowUp');
        expect(focused()).toBe(0);
        await keyOnFocus('ArrowUp');
        expect(document.activeElement).toBe(matchesField());
        expect(matchesField()!.value).toBe('mi');
        expect(matchesField()!.selectionStart).toBe(2);
        expect(options().every((o) => o.ariaSelected !== 'true')).toBe(true);
    });

    it('does not wrap at the edges', async () => {
        await listed(2);
        await keyOnFocus('ArrowLeft');
        expect(focused()).toBe(0);
        await keyOnFocus('ArrowRight');
        await keyOnFocus('ArrowRight');
        expect(focused()).toBe(1);
        await keyOnFocus('ArrowDown');
        await keyOnFocus('ArrowDown');
        expect(focused()).toBe(3);
        await keyOnFocus('ArrowLeft');
        await keyOnFocus('ArrowDown');
        expect(focused()).toBe(4);
        await keyOnFocus('ArrowRight');
        await keyOnFocus('ArrowDown');
        expect(focused()).toBe(4);
    });

    it('steps by one in one column, where ← and → do nothing', async () => {
        await listed(1);
        await keyOnFocus('ArrowDown');
        expect(focused()).toBe(1);
        await keyOnFocus('ArrowRight');
        await keyOnFocus('ArrowLeft');
        expect(focused()).toBe(1);
        await keyOnFocus('ArrowUp');
        await keyOnFocus('ArrowUp');
        expect(document.activeElement).toBe(matchesField());
    });

    it('Enter adds the focused match and its quantity takes the focus (#549)', async () => {
        await listed(2);
        await keyOnFocus('ArrowRight');
        await keyOnFocus('Enter');
        expect(cartNames()).toEqual(['1x mints']);
        expect(matchesOpen()).toBe(false);
        expect(document.activeElement).toBe(qtyInputs()[0]);
        expect(line(0).getAttribute('aria-current')).toBe('true');
        expect(input().value).toBe('');
    });

    it('Space adds the focused match and its quantity takes the focus (#549)', async () => {
        await listed(2);
        await keyOnFocus('ArrowRight');
        await keyOnFocus(' ');
        expect(cartNames()).toEqual(['1x mints']);
        expect(document.activeElement).toBe(qtyInputs()[0]);
        expect(line(0).getAttribute('aria-current')).toBe('true');
    });

    it('↓ does nothing while the search for the current text is pending', async () => {
        await listed(2);
        await keyOnFocus('ArrowUp');
        let resolve!: (m: unknown) => void;
        serve(() => new Promise((r) => (resolve = r)));
        const field = matchesField()!;
        field.value = 'mil';
        field.dispatchEvent(new Event('input'));
        await vi.advanceTimersByTimeAsync(MATCHES_DELAY_MS);
        await flush();
        await keyOnFocus('ArrowDown');
        expect(document.activeElement).toBe(field);
        expect(focused()).toBe(-1);
        resolve([MILK]);
        await flush();
        await keyOnFocus('ArrowDown');
        expect(focused()).toBe(0);
    });

    it('Escape closes the dialog and leaves the scan box empty and focused', async () => {
        await listed(2);
        await keyOnFocus('ArrowDown');
        await keyOnFocus('Escape');
        expect(matchesOpen()).toBe(false);
        expect(document.activeElement).toBe(input());
        expect(input().value).toBe('');
        // Nothing stays highlighted for the box's Enter.
        await pressEnter();
        expect(cartNames()).toEqual([]);
    });

    it('Delete on a match removes no line; F2 closes and empties the box', async () => {
        await listed(2);
        await keyOnFocus('Enter');
        expect(cartNames()).toEqual(['1x milk']);
        input().focus();
        await type('mi');
        await keyOnFocus('ArrowDown');
        expect(focused()).toBe(0);
        await keyOnFocus('Delete');
        expect(cartNames()).toEqual(['1x milk']);
        expect(focused()).toBe(0);
        await keyOnFocus('F2');
        expect(matchesOpen()).toBe(false);
        expect(document.activeElement).toBe(input());
        expect(input().value).toBe('');
    });
});

describe('Sell discount (#23)', () => {
    async function openFixed() {
        await press('F8');
        await clickButton(buttonNamed('₱ Amount'));
        return document.querySelector<HTMLInputElement>('#discount-amount')!;
    }

    async function typeText(el: HTMLInputElement, value: string) {
        el.value = value;
        el.dispatchEvent(new Event('input'));
        await flush();
    }

    it('takes a fixed peso amount with a reason and sends it as FIXED centavos', async () => {
        withTicket(); // ₱215.00
        post.mockResolvedValue({
            data: { ...RECEIPT, subtotal: 21500, totalAmount: 20000 },
        });
        mount();

        const amount = await openFixed();
        expect(document.activeElement).toBe(amount);
        await typeText(amount, '15');
        await typeText(
            document.querySelector<HTMLInputElement>('#discount-reason')!,
            ' damaged box ',
        );

        expect(document.body.textContent).toContain(
            'Discount Applied (₱15.00)',
        );
        expect(buttonNamed('Tender & Charge').textContent).toContain('₱200.00');

        await press('F2');
        await press('F9');
        const cash = document.activeElement as HTMLInputElement;
        cash.value = '200';
        cash.dispatchEvent(new Event('input'));
        cash.form!.dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true }),
        );
        await settleTransitions();

        const body = post.mock.calls[0][1];
        expect(body.discount).toEqual({
            type: 'FIXED',
            value: 1500,
            reason: 'damaged box',
        });
        expect(body.sellDetails).toEqual([
            { product: 'p1', quantity: 2 },
            { product: 'p2', quantity: 1 },
        ]);
        // No price changed: no notice.
        expect(
            document.querySelector('[data-testid="receipt-notice"]'),
        ).toBeNull();
    });

    function approvalRequired() {
        const config = { headers: new AxiosHeaders() };
        return new AxiosError(
            'Approval required',
            'ERR_BAD_REQUEST',
            config,
            null,
            {
                status: 403,
                statusText: '',
                data: {
                    statusCode: 403,
                    error: ErrorCode.OVERRIDE_REQUIRED,
                    message: 'Manager approval is required',
                },
                headers: {},
                config,
            },
        );
    }
    async function beginApprovedDiscount() {
        withTicket();
        mount();
        await typeText(await openFixed(), '15');
        await typeText(
            document.querySelector<HTMLInputElement>('#discount-reason')!,
            'Promotion',
        );
        await press('F9');
        const cash = document.activeElement as HTMLInputElement;
        cash.value = '200';
        cash.dispatchEvent(new Event('input'));
        cash.form!.dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true }),
        );
        await settleTransitions();
    }
    it('asks an admin at checkout and retries the identical sale with the one-use approval header', async () => {
        let sales = 0;
        post.mockImplementation((url) => {
            if (url === '/auth/override')
                return Promise.resolve({ data: { token: 'approval-token' } });
            if (++sales === 1) return Promise.reject(approvalRequired());
            return Promise.resolve({
                data: { ...RECEIPT, subtotal: 21500, totalAmount: 20000 },
            });
        });
        await beginApprovedDiscount();
        expect(document.body.textContent).toContain(
            'An admin must approve this discount',
        );
        const username = document.querySelector<HTMLInputElement>(
            '#override-manager-name',
        )!;
        await typeText(username, 'boss');
        await typeText(
            document.querySelector<HTMLInputElement>('#override-manager-pin')!,
            '012345',
        );
        await clickButton(buttonNamed('Approve action'));
        await settleTransitions();
        const saleCalls = post.mock.calls.filter(([url]) => url === '/sales');
        expect(saleCalls).toHaveLength(2);
        expect(saleCalls[1][1]).toEqual(saleCalls[0][1]);
        expect(post).toHaveBeenCalledWith('/sales', saleCalls[0][1], {
            headers: { 'X-Manager-Approval': 'approval-token' },
        });
        expect(post).toHaveBeenCalledWith(
            '/auth/override',
            expect.objectContaining({
                username: 'boss',
                pin: '012345',
                context: { sale: saleCalls[0][1], expectedSubtotal: 21500 },
            }),
        );
        expect(useCartStore().items).toHaveLength(0);
        expect(
            localStorage.getItem('grocery_pos_cart_v1:cashier') ?? '',
        ).not.toContain('approval-token');
    });
    it('keeps the ticket without charging when the manager cancels', async () => {
        post.mockRejectedValue(approvalRequired());
        await beginApprovedDiscount();
        await clickButton(
            [...document.querySelectorAll<HTMLButtonElement>('button')]
                .reverse()
                .find((b) => b.textContent?.trim() === 'Cancel')!,
        );
        await settleTransitions();
        expect(post).toHaveBeenCalledOnce();
        expect(useCartStore().items).toHaveLength(2);
        expect(document.body.textContent).toContain(
            'Manager approval cancelled',
        );
    });
    function openShift() {
        useShiftStore().activeShift = {
            _id: 'shift1',
            cashierName: 'cashier',
            status: ShiftStatus.OPEN,
            terminal: 'Lane 1',
            openedAt: new Date().toISOString(),
            openingFloat: 10000,
            movements: [],
            onThisTerminal: true,
        };
    }
    async function approve() {
        await typeText(
            document.querySelector<HTMLInputElement>('#override-manager-name')!,
            'boss',
        );
        await typeText(
            document.querySelector<HTMLInputElement>('#override-manager-pin')!,
            '012345',
        );
        await clickButton(buttonNamed('Approve action'));
        await settleTransitions();
    }
    /** Closes the payment dialog, then parks through the Park dialog. */
    async function parkByDialog(label: string) {
        while (document.querySelector('[role="dialog"]')) {
            await press('Escape');
            await settleTransitions();
        }
        await clickButton(buttonNamed('Park Ticket'));
        const note = document.querySelector<HTMLInputElement>('#park-note')!;
        await typeText(note, label);
        await clickButton(
            [...dialog('Park ticket')!.querySelectorAll('button')].find(
                (b) => b.textContent?.trim() === 'Park Ticket',
            )!,
        );
        await settleTransitions();
    }
    it('parks a discounted ticket whose approval was cancelled (#420)', async () => {
        openShift();
        post.mockRejectedValue(approvalRequired());
        await beginApprovedDiscount();
        await clickButton(
            [...document.querySelectorAll<HTMLButtonElement>('button')]
                .reverse()
                .find((b) => b.textContent?.trim() === 'Cancel')!,
        );
        await settleTransitions();
        // The server refused the unapproved try: nothing can be recorded.
        expect(useCartStore().attempt).toBeNull();
        await parkByDialog('E2E discount sale');
        expect(dialog('Park ticket')).toBeNull();
        expect(useCartStore().parked).toHaveLength(1);
        expect(useCartStore().parked[0]).toMatchObject({
            label: 'E2E discount sale',
            discount: { reason: 'Promotion' },
        });
        expect(useCartStore().items).toEqual([]);
        expect(buttonNamed('Parked (1)')).toBeTruthy();
    });
    it('parks a discounted ticket whose approved sale was refused with a 400 (#420)', async () => {
        openShift();
        let sales = 0;
        post.mockImplementation((url) => {
            if (url === '/auth/override')
                return Promise.resolve({ data: { token: 'approval-token' } });
            if (++sales === 1) return Promise.reject(approvalRequired());
            return Promise.reject(
                new AxiosError('Bad', 'ERR_BAD_REQUEST', undefined, null, {
                    status: 400,
                    statusText: '',
                    data: { statusCode: 400, message: 'Insufficient stock' },
                    headers: {},
                    config: { headers: new AxiosHeaders() },
                }),
            );
        });
        await beginApprovedDiscount();
        await approve();
        expect(useCartStore().attempt).toBeNull();
        await parkByDialog('E2E discount sale');
        expect(useCartStore().parked).toHaveLength(1);
        expect(useCartStore().items).toEqual([]);
    });
    it('shows why it will not park when the approved sale got no answer', async () => {
        openShift();
        let sales = 0;
        post.mockImplementation((url) => {
            if (url === '/auth/override')
                return Promise.resolve({ data: { token: 'approval-token' } });
            if (++sales === 1) return Promise.reject(approvalRequired());
            return Promise.reject(new AxiosError('Network Error'));
        });
        await beginApprovedDiscount();
        await approve();
        expect(useCartStore().attempt).not.toBeNull();
        await parkByDialog('x');
        expect(
            dialog('Park ticket')?.querySelector('[role="alert"]')?.textContent,
        ).toContain('may already be recorded');
        expect(useCartStore().parked).toEqual([]);
        expect(useCartStore().items).toHaveLength(2);
    });

    it('says an empty fixed amount is why Tender & Charge is disabled', async () => {
        withTicket();
        mount();
        const amount = await openFixed();
        expect(
            document.querySelector('[data-testid="discount-amount-error"]')
                ?.textContent,
        ).toContain('Enter the discount amount, or pick None');
        expect(amount.getAttribute('aria-invalid')).toBe('true');
        expect(buttonNamed('Tender & Charge').disabled).toBe(true);

        await typeText(amount, '10');
        expect(
            document.querySelector('[data-testid="discount-amount-error"]'),
        ).toBeNull();
    });

    it('Escape in the discount clears it and goes back to the scan box', async () => {
        withTicket();
        mount();
        const amount = await openFixed();
        await typeText(amount, '10');
        const reason =
            document.querySelector<HTMLInputElement>('#discount-reason')!;
        await typeText(reason, 'loyalty');
        reason.focus();
        expect((await press('Escape')).defaultPrevented).toBe(true);
        expect(useCartStore().discount).toBeNull();
        expect(document.querySelector('#discount-amount')).toBeNull();
        expect(document.querySelector('#discount-options')).toBeNull();
        expect(document.activeElement).toBe(input());
    });

    it('refuses a fixed amount above the subtotal, as the server does', async () => {
        withTicket();
        mount();
        const amount = await openFixed();
        await typeText(amount, '300');
        await typeText(
            document.querySelector<HTMLInputElement>('#discount-reason')!,
            'x',
        );

        expect(
            document.querySelector('[data-testid="discount-amount-error"]')
                ?.textContent,
        ).toContain("Can't be more than the subtotal (₱215.00)");
        expect(amount.getAttribute('aria-invalid')).toBe('true');
        expect(buttonNamed('Tender & Charge').disabled).toBe(true);
        // Never a negative total: the discount isn't applied (#710).
        expect(text('amount-due')?.trim()).toBe('₱215.00');
        expect(buttonNamed('Tender & Charge').textContent).toContain(
            '(₱215.00)',
        );
        expect(document.body.textContent).not.toContain('-₱');

        await typeText(amount, '15');
        expect(text('amount-due')?.trim()).toBe('₱200.00');
        expect(buttonNamed('Tender & Charge').disabled).toBe(false);
    });

    it('keeps the discount across leaving the register and coming back', async () => {
        withTicket();
        mount();
        await press('F8');
        await clickButton(buttonNamed('10%'));
        const reason =
            document.querySelector<HTMLInputElement>('#discount-reason')!;
        await typeText(reason, 'senior');

        app!.unmount();
        app = null;
        document.body.innerHTML = '';
        mount();

        expect(document.body.textContent).toContain('Discount Applied (10%)');
        expect(
            document.querySelector<HTMLInputElement>('#discount-reason')!.value,
        ).toBe('senior');
        expect(buttonNamed('Tender & Charge').textContent).toContain('₱193.50');
    });

    it('keeps a fixed amount across leaving the register', async () => {
        withTicket();
        mount();
        await typeText(await openFixed(), '15.50');

        app!.unmount();
        app = null;
        document.body.innerHTML = '';
        mount();

        expect(
            document.querySelector<HTMLInputElement>('#discount-amount')!.value,
        ).toBe('15.50');
    });
});

describe('Sell price change notice (#23)', () => {
    it('says so on the receipt when the server charged a different total', async () => {
        withMilkOnTicket();
        serve(() => Promise.resolve([]));
        post.mockResolvedValue({
            data: {
                ...RECEIPT,
                items: [{ productName: 'milk', quantity: 1, amount: 9900 }],
                subtotal: 9900,
                totalAmount: 9900,
            },
        });
        mount();
        await clickButton(buttonNamed('Tender & Charge'));
        const amount = document.activeElement as HTMLInputElement;
        amount.value = '100';
        amount.dispatchEvent(new Event('input'));
        amount.form!.dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true }),
        );
        await settleTransitions();

        expect(
            document.querySelector('[data-testid="receipt-notice"]')
                ?.textContent,
        ).toContain(
            'Prices changed since scanning; the sale summary shows the charged amounts.',
        );
    });

    it('shows no notice when the totals agree', async () => {
        await completeSale();
        expect(
            document.querySelector('[data-testid="receipt-notice"]'),
        ).toBeNull();
    });
});

describe('Sell offline sale notice (#641)', () => {
    function notice() {
        return (
            document.querySelector('[data-testid="receipt-notice"]')
                ?.textContent ?? null
        );
    }

    it('drops the pending-sync notice once the sale synced', async () => {
        withMilkOnTicket();
        serve(() => Promise.resolve([]));
        mount();
        const offline = useOfflineStore();
        offline.setConnection(false);
        vi.spyOn(offline, 'hasQueued').mockResolvedValue(true);
        vi.spyOn(offline, 'queue').mockImplementation(() => {
            offline.pending = [
                {
                    owner: 'u1',
                    receipt: RECEIPT,
                } as unknown as OfflinePendingSale,
            ];
            return Promise.resolve(RECEIPT as unknown as Receipt);
        });
        await clickButton(buttonNamed('Tender & Charge'));
        const amount = document.activeElement as HTMLInputElement;
        amount.value = '100';
        amount.dispatchEvent(new Event('input'));
        amount.form!.dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true }),
        );
        await settleTransitions();
        expect(notice()).toContain('pending server sync');

        offline.pending = [];
        await flush();
        expect(notice()).toBeNull();
    });

    it('keeps it while this sale stays queued (#641 review)', async () => {
        withMilkOnTicket();
        serve(() => Promise.resolve([]));
        mount();
        const offline = useOfflineStore();
        offline.setConnection(false);
        vi.spyOn(offline, 'hasQueued').mockResolvedValue(true);
        const other = { ...RECEIPT, _id: 's2' };
        vi.spyOn(offline, 'queue').mockImplementation(() => {
            offline.pending = [
                { owner: 'u1', receipt: other },
                { owner: 'u1', receipt: RECEIPT },
            ] as unknown as OfflinePendingSale[];
            return Promise.resolve(RECEIPT as unknown as Receipt);
        });
        await clickButton(buttonNamed('Tender & Charge'));
        const amount = document.activeElement as HTMLInputElement;
        amount.value = '100';
        amount.dispatchEvent(new Event('input'));
        amount.form!.dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true }),
        );
        await settleTransitions();
        expect(notice()).toContain('pending server sync');
        // Another receipt syncs: this one is still queued.
        offline.pending = [
            { owner: 'u1', receipt: RECEIPT },
        ] as unknown as OfflinePendingSale[];
        await flush();
        expect(notice()).toContain('pending server sync');
        // Blocked: still queued, the notice stays.
        offline.pending = [
            { owner: 'u1', receipt: RECEIPT, blocked: 'outdated' },
        ] as unknown as OfflinePendingSale[];
        await flush();
        expect(notice()).toContain('pending server sync');
    });
});

describe('Sell checkout across a reload (#23 review)', () => {
    function networkError() {
        return new AxiosError('Network Error', 'ERR_NETWORK');
    }

    async function payExactCash() {
        await press('F9');
        const amount = document.activeElement as HTMLInputElement;
        amount.value = '300';
        amount.dispatchEvent(new Event('input'));
        amount.form!.dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true }),
        );
        await settleTransitions();
    }

    /** A refresh: the page and the stores start again from localStorage. */
    function reload() {
        app!.unmount();
        app = null;
        document.body.innerHTML = '';
        pinia = createPinia();
        setActivePinia(pinia);
        useCartStore().setOwner('u-ana');
        mount();
    }

    function saved() {
        return JSON.parse(
            localStorage.getItem('grocery_pos_cart_v1:u-ana')!,
        ) as { attempt: StoredAttempt | null };
    }

    it.each(['quota', 'security'])(
        'refuses checkout when the retry key cannot be saved (%s), then recovers safely',
        async (failure) => {
            useCartStore().setOwner('u-ana');
            withTicket();
            mount();
            const basket = localStorage.getItem('grocery_pos_cart_v1:u-ana');
            const storage = vi
                .spyOn(Storage.prototype, 'setItem')
                .mockImplementation(() => {
                    throw new DOMException(
                        failure,
                        failure === 'quota'
                            ? 'QuotaExceededError'
                            : 'SecurityError',
                    );
                });

            await payExactCash();
            expect(post).not.toHaveBeenCalled();
            expect(text('checkout-error')).toContain('could not be saved');
            expect(text('checkout-error')).toContain('Nothing was charged');
            expect(dialog('Complete Payment')).not.toBeNull();
            expect(cartNames()).toEqual(['2x milk', '1x mints']);
            expect(useCartStore().locked).toBe(false);
            expect(useCartStore().attempt).toBeNull();
            expect(localStorage.getItem('grocery_pos_cart_v1:u-ana')).toBe(
                basket,
            );

            // A second click while storage is still unavailable must not bypass
            // the failed durable write through an in-memory attempt.
            await clickButton(buttonNamed('Retry'));
            expect(post).not.toHaveBeenCalled();

            storage.mockRestore();
            post.mockRejectedValueOnce(networkError());
            await clickButton(buttonNamed('Retry'));
            const firstKey = post.mock.calls[0][1].idempotencyKey;
            expect(saved().attempt?.idempotencyKey).toBe(firstKey);

            // Storage recovered; this request committed but its answer was lost.
            // Reloading must replay it with the durably saved key.
            reload();
            post.mockResolvedValueOnce({ data: RECEIPT });
            await payExactCash();
            expect(post).toHaveBeenCalledTimes(2);
            expect(post.mock.calls[1][1].idempotencyKey).toBe(firstKey);
            expect(cartNames()).toEqual([]);
            expect(dialog('Transaction Complete')).not.toBeNull();
        },
    );

    it('saves the key with the basket before the sale is sent', async () => {
        useCartStore().setOwner('u-ana');
        withTicket();
        let savedAtSend: unknown = null;
        post.mockImplementation(() => {
            savedAtSend = saved().attempt;
            return new Promise(() => {});
        });
        mount();

        await payExactCash();

        const key = post.mock.calls[0][1].idempotencyKey;
        expect(savedAtSend).toMatchObject({ idempotencyKey: key });
    });

    it('retries with the same key after a reload, and settles on the replayed receipt', async () => {
        useCartStore().setOwner('u-ana');
        withTicket();
        post.mockRejectedValueOnce(networkError());
        mount();
        await payExactCash();
        const firstKey = post.mock.calls[0][1].idempotencyKey;
        expect(dialog('Complete Payment')).not.toBeNull();

        reload();
        expect(cartNames()).toEqual(['2x milk', '1x mints']);

        // The server recorded the first try: it replays that receipt.
        post.mockResolvedValueOnce({
            data: { ...RECEIPT, subtotal: 21500, totalAmount: 21500 },
        });
        await payExactCash();

        expect(post).toHaveBeenCalledTimes(2);
        expect(post.mock.calls[1][1].idempotencyKey).toBe(firstKey);
        expect(dialog('Transaction Complete')).not.toBeNull();
        expect(cartNames()).toEqual([]);
        expect(localStorage.getItem('grocery_pos_cart_v1:u-ana')).toBeNull();
    });

    it('uses a new key when the ticket changed after the reload', async () => {
        useCartStore().setOwner('u-ana');
        withTicket();
        post.mockRejectedValueOnce(networkError());
        mount();
        await payExactCash();
        const firstKey = post.mock.calls[0][1].idempotencyKey;

        reload();
        await clickButton(buttonNamed('Remove mints'));
        post.mockResolvedValueOnce({ data: RECEIPT });
        await press('F9');
        const amount = document.activeElement as HTMLInputElement;
        amount.value = '190';
        amount.dispatchEvent(new Event('input'));
        amount.form!.dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true }),
        );
        await settleTransitions();

        expect(post.mock.calls[1][1].idempotencyKey).not.toBe(firstKey);
    });

    it('drops the saved key with the ticket on a void', async () => {
        useCartStore().setOwner('u-ana');
        withTicket();
        post.mockRejectedValueOnce(networkError());
        mount();
        await payExactCash();
        await escape();
        expect(saved().attempt).not.toBeNull();

        await clickButton(buttonNamed('Void Ticket'));
        const confirmVoid = [
            ...dialog('Void this ticket')!.querySelectorAll('button'),
        ].find((b) => b.textContent?.trim() === 'Void Ticket')!;
        await clickButton(confirmVoid);
        await settleTransitions();

        expect(useCartStore().attempt).toBeNull();
        expect(localStorage.getItem('grocery_pos_cart_v1:u-ana')).toBeNull();
    });
});

describe('Sell Delete only on a ticket line (#23 review)', () => {
    it('does nothing from a discount button', async () => {
        withTicket();
        mount();
        await clickLine(0);
        await press('F8');
        expect(document.activeElement?.textContent?.trim()).toBe('None');

        await press('Delete');
        expect(cartNames()).toEqual(['2x milk', '1x mints']);
        expect(document.querySelector('[data-testid="undo-bar"]')).toBeNull();
    });

    it('works on a line button', async () => {
        withTicket();
        mount();
        await clickLine(1);
        buttonNamed('One more mints').focus();
        await press('Delete');
        expect(cartNames()).toEqual(['2x milk']);
    });
});

describe('Sell clicked match adds one (#550)', () => {
    it('adds 1 when a match is clicked after a typed 12*', async () => {
        serve(() => Promise.resolve([MILK]));
        mount();
        await type('12*milk');

        await clickButton(
            document.querySelector<HTMLElement>(
                '[data-testid="search-match"]',
            )!,
        );
        expect(cartNames()).toEqual(['1x milk']);
        expect(
            document.querySelector('[data-testid="multiplier-badge"]'),
        ).toBeNull();
    });
});

describe('Sell quantity cap (#23 review)', () => {
    it('refuses a typed quantity that takes the sale past the limit', async () => {
        withTicket();
        mount();
        await typeQty(qtyInputs()[0], '200000');

        expect(cartNames()).toEqual(['2x milk', '1x mints']);
        expect(
            document.querySelector('[data-testid="line-quantity-error"]')
                ?.textContent,
        ).toContain("a sale can't exceed ₱10,000,000.00");
    });
});

describe('Sell re-review fixes (#23)', () => {
    function basket(items: unknown[], discount: unknown = null) {
        return JSON.stringify({ version: 1, items, discount, attempt: null });
    }

    /** Another tab of the same cashier saved `json` as the basket. */
    async function otherTabSaves(json: string) {
        localStorage.setItem('grocery_pos_cart_v1:u-ana', json);
        window.dispatchEvent(
            new StorageEvent('storage', {
                key: 'grocery_pos_cart_v1:u-ana',
                newValue: json,
            }),
        );
        await flush();
    }

    const MILK_LINE = {
        product: 'p1',
        EAN: MILK.EAN,
        name: 'milk',
        unitPrice: 9500,
        quantity: 2,
    };

    it('Delete removes the line the focus is on, even after tabbing from another', async () => {
        withTicket();
        mount();
        await clickLine(0);
        expect(line(0).getAttribute('aria-current')).toBe('true');

        // Tab onto mints' "One more": that line is now the selected one.
        buttonNamed('One more mints').focus();
        await flush();
        expect(line(1).getAttribute('aria-current')).toBe('true');

        await press('Delete');
        expect(cartNames()).toEqual(['2x milk']);
    });

    it('drops a typed quantity for a line another tab removed, so the charge is not held', async () => {
        useCartStore().setOwner('u-ana');
        withTicket();
        mount();
        await typeQty(qtyInputs()[1], '0');
        expect(buttonNamed('Tender & Charge').disabled).toBe(true);

        await otherTabSaves(basket([MILK_LINE]));

        expect(cartNames()).toEqual(['2x milk']);
        expect(
            document.querySelector('[data-testid="line-quantity-error"]'),
        ).toBeNull();
        expect(buttonNamed('Tender & Charge').disabled).toBe(false);
    });

    it('drops a pending Undo when another tab replaces the basket', async () => {
        useCartStore().setOwner('u-ana');
        withTicket();
        mount();
        await clickButton(buttonNamed('Remove mints'));
        expect(
            document.querySelector('[data-testid="undo-bar"]'),
        ).not.toBeNull();

        await otherTabSaves(basket([MILK_LINE]));
        expect(document.querySelector('[data-testid="undo-bar"]')).toBeNull();
    });

    it('shows a fixed discount another tab set', async () => {
        useCartStore().setOwner('u-ana');
        withTicket();
        mount();

        await otherTabSaves(
            basket([MILK_LINE], {
                type: 'FIXED',
                value: 1500,
                reason: 'loyalty',
            }),
        );

        expect(
            document.querySelector<HTMLInputElement>('#discount-amount')!.value,
        ).toBe('15.00');
        expect(document.body.textContent).toContain(
            'Discount Applied (₱15.00)',
        );
        expect(
            document.querySelector('[data-testid="discount-amount-error"]'),
        ).toBeNull();
    });

    it('says why Undo cannot put a line back past the sale limit', async () => {
        withTicket();
        mount();
        await clickButton(buttonNamed('Remove mints'));
        // Milk now fills the ticket up to the limit.
        const cart = useCartStore();
        cart.setQuantity('p1', cart.maxQuantity('p1', 9500));

        await clickButton(buttonNamed('Undo'));

        expect(cartNames()).toEqual([`${cart.maxQuantity('p1', 9500)}x milk`]);
        const { useUIStore } = await import('@/stores/ui');
        expect(useUIStore().toasts.map((t) => t.lines.join(' '))).toEqual([
            "Couldn't put back 1x mints: a sale can't exceed ₱10,000,000.00.",
        ]);
    });
});

describe('Sell labels (issue #24)', () => {
    it('calls the discount "Discount" everywhere and shows no sales tax line', async () => {
        withTicket(); // ₱215.00
        mount();
        expect(buttonNamed('+ Apply Discount')).toBeTruthy();

        await press('F8');
        expect(
            document
                .querySelector('#discount-options')
                ?.getAttribute('aria-label'),
        ).toBe('Discount');
        await clickButton(buttonNamed('10%'));

        const body = document.body.textContent ?? '';
        expect(body).toContain('Discount Applied (10%)');
        expect(body).toContain('Discount (10%)');
        expect(body).not.toMatch(/Order Discount|Savings/i);
        expect(body).not.toMatch(/tax/i);
    });
});

describe('Sell below lg: sticky footer and tender sheet (#26)', () => {
    let media: ReturnType<typeof stubMatchMedia>;

    beforeEach(() => {
        media = stubMatchMedia(false);
    });

    afterEach(() => media.restore());

    function footer() {
        return document.querySelector<HTMLElement>(
            '[data-testid="tender-footer"]',
        );
    }
    function openButton() {
        return document.querySelector<HTMLButtonElement>(
            '[data-testid="open-tender"]',
        )!;
    }
    function tenderRoot() {
        return document.querySelector<HTMLElement>(
            '[data-testid="tender-root"]',
        )!;
    }
    function panel() {
        return document.querySelector<HTMLElement>(
            '[data-testid="tender-panel"]',
        )!;
    }
    function sheetOpen() {
        return !tenderRoot().classList.contains('hidden');
    }
    /** The 44px touch size (#26): h-11/w-11 or min-h-11/min-w-11. */
    function isTouchSize(el: Element) {
        const c = el.className;
        return /\b(min-)?h-11\b/.test(c) && /\b(min-)?w-11\b/.test(c);
    }

    it('keeps the sheet above an on-screen keyboard (#721)', async () => {
        const viewport = stubVisualViewport(673);
        try {
            withTicket();
            mount();
            // The register itself follows no keyboard, only the open sheet.
            expect(viewport.listeners()).toBe(0);
            openButton().click();
            await flush();
            expect(viewport.listeners()).toBe(2);
            expect(tenderRoot().className).toContain('justify-end');

            viewport.set({ height: 335, offsetTop: 20 });
            await flush();
            expect(tenderRoot().style.gridTemplateRows).toBe('20px 335px');
            expect(panel().className).toMatch(/\brow-start-2 self-end\b/);

            viewport.set({ height: 673, offsetTop: 0 });
            await flush();
            expect(tenderRoot().style.gridTemplateRows).toBe('');
            expect(tenderRoot().className).toContain('justify-end');

            viewport.set({ height: 335 });
            document
                .querySelector<HTMLElement>('[data-testid="close-tender"]')!
                .click();
            await flush();
            expect(sheetOpen()).toBe(false);
            expect(tenderRoot().style.gridTemplateRows).toBe('');
            expect(viewport.listeners()).toBe(0);
        } finally {
            viewport.restore();
        }
    });

    it('Alt+V over the sheet closes it, then asks to void (#556)', async () => {
        withTicket();
        mount();
        openButton().click();
        await flush();
        expect(sheetOpen()).toBe(true);

        const event = new KeyboardEvent('keydown', {
            key: 'v',
            code: 'KeyV',
            altKey: true,
            bubbles: true,
            cancelable: true,
        });
        (document.activeElement ?? document.body).dispatchEvent(event);
        await flush();
        expect(event.defaultPrevented).toBe(true);
        expect(sheetOpen()).toBe(false);
        expect(dialog('Void this ticket')).not.toBeNull();
    });

    it('Alt+U over the sheet closes it and undoes; without Undo the sheet stays (#556)', async () => {
        withTicket();
        mount();
        const altU = async () => {
            const event = new KeyboardEvent('keydown', {
                key: 'u',
                code: 'KeyU',
                altKey: true,
                bubbles: true,
                cancelable: true,
            });
            (document.activeElement ?? document.body).dispatchEvent(event);
            await flush();
            return event;
        };
        openButton().click();
        await flush();
        expect((await altU()).defaultPrevented).toBe(false);
        expect(sheetOpen()).toBe(true);

        closeSheetWithEscape();
        await clickButton(buttonNamed('Remove milk'));
        openButton().click();
        await flush();
        expect(sheetOpen()).toBe(true);
        await altU();
        expect(sheetOpen()).toBe(false);
        expect(cartNames()).toEqual(['2x milk', '1x mints']);

        function closeSheetWithEscape() {
            document.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'Escape' }),
            );
        }
    });

    it('shows no negative total in the footer or the sheet (#710)', () => {
        withMilkOnTicket();
        useCartStore().setDiscount({
            type: DiscountType.FIXED,
            value: 30000,
            reason: 'x',
        });
        mount();
        expect(text('footer-total')?.trim()).toBe('₱95.00');
        expect(text('amount-due')?.trim()).toBe('₱95.00');
    });

    it('shows the total in a footer, with the tender panel out of the page', async () => {
        withMilkOnTicket();
        mount();
        await flush();

        expect(footer()).not.toBeNull();
        expect(text('footer-total')).toContain('95.00');
        expect(isTouchSize(openButton())).toBe(true);
        // #164: the footer's Tender is the citrus CTA while the panel is
        // away, and its total is the display figure.
        expect(openButton().className).toContain('bg-citrus-500');
        expect(openButton().className).toContain('text-ink');
        expect(
            document.querySelector('[data-testid="footer-total"]')!.className,
        ).toContain('font-display');
        // The panel waits under <body>, hidden, not beside the ticket.
        expect(document.querySelector('main')!.contains(panel())).toBe(false);
        expect(tenderRoot().parentElement).toBe(document.body);
        expect(sheetOpen()).toBe(false);
        // #164: the only citrus CTA on the page is the footer's Tender;
        // Tender & Charge waits in the hidden sheet.
        const onPage = [...document.querySelectorAll('main .bg-citrus-500')];
        expect(onPage).toEqual([openButton()]);
    });

    it('Tender opens the panel as a dialog; Escape closes it', async () => {
        withMilkOnTicket();
        mount();
        await flush();

        await clickButton(openButton());
        expect(sheetOpen()).toBe(true);
        expect(panel().getAttribute('role')).toBe('dialog');
        expect(panel().getAttribute('aria-modal')).toBe('true');
        expect(openButton().getAttribute('aria-expanded')).toBe('true');
        expect(panel().contains(document.activeElement)).toBe(true);
        // The page behind is inert while the sheet is up.
        expect(document.querySelector('main')!.hasAttribute('inert')).toBe(
            true,
        );

        await escape();
        expect(sheetOpen()).toBe(false);
        expect(document.querySelector('main')!.hasAttribute('inert')).toBe(
            false,
        );
        // Back to the scan box, ready for the next scan.
        expect(document.activeElement).toBe(input());
    });

    it('charges from the sheet, and a recorded sale closes it', async () => {
        withMilkOnTicket();
        serve(() => Promise.resolve([]));
        post.mockResolvedValue({ data: RECEIPT });
        mount();
        await flush();

        await clickButton(openButton());
        await clickButton(buttonNamed('Tender & Charge'));
        expect(dialog('Complete Payment')).not.toBeNull();
        const amount = document.activeElement as HTMLInputElement;
        amount.value = '100';
        amount.dispatchEvent(new Event('input'));
        amount.form!.dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true }),
        );
        await settleTransitions();

        expect(dialog('Transaction Complete')).not.toBeNull();
        expect(sheetOpen()).toBe(false);
    });

    it('F9 opens the sheet first, then the checkout over it', async () => {
        withMilkOnTicket();
        mount();
        await flush();

        const event = await press('F9');
        expect(event.defaultPrevented).toBe(true);
        expect(sheetOpen()).toBe(true);
        expect(dialog('Complete Payment')).not.toBeNull();
        expect(document.activeElement?.getAttribute('aria-label')).toBe(
            'Amount tendered',
        );

        // Closing the checkout goes back to the sheet, not the ticket.
        await escape();
        expect(dialog('Complete Payment')).toBeNull();
        expect(sheetOpen()).toBe(true);
    });

    it('F9 in the open sheet charges', async () => {
        withMilkOnTicket();
        mount();
        await flush();
        await clickButton(openButton());

        await press('F9');
        expect(dialog('Complete Payment')).not.toBeNull();
    });

    it('F8 opens the sheet with the focus on the discount', async () => {
        withMilkOnTicket();
        mount();
        await flush();

        await press('F8');
        expect(sheetOpen()).toBe(true);
        expect(document.activeElement?.textContent?.trim()).toBe('None');
        const chips = [
            ...document.querySelectorAll('#discount-options button'),
        ];
        expect(chips.length).toBeGreaterThan(0);
        expect(chips.every(isTouchSize)).toBe(true);
    });

    it('F2 from the sheet goes back to the scan box', async () => {
        withMilkOnTicket();
        mount();
        await flush();
        await clickButton(openButton());

        await press('F2');
        expect(sheetOpen()).toBe(false);
        expect(document.activeElement).toBe(input());
    });

    it('Delete does nothing while the sheet is on top (#85)', async () => {
        withTicket();
        mount();
        await flush();
        await clickButton(openButton());
        expect(sheetOpen()).toBe(true);

        expect((await press('Delete')).defaultPrevented).toBe(false);
        // Nor after trying to focus the empty scan box behind it (the
        // sheet's trap keeps the focus; deleteTarget refuses anyway).
        input().focus();
        expect((await press('Delete')).defaultPrevented).toBe(false);
        expect(cartNames()).toEqual(['2x milk', '1x mints']);
        expect(sheetOpen()).toBe(true);

        // Closed again, the empty scan box removes the last line.
        await press('F2');
        expect(sheetOpen()).toBe(false);
        expect((await press('Delete')).defaultPrevented).toBe(true);
        expect(cartNames()).toEqual(['2x milk']);
    });

    it('tells the toasts to go to the top while the sheet is open (#85)', async () => {
        withMilkOnTicket();
        mount();
        await flush();
        const ui = useUIStore();
        expect(ui.registerToast.sheetOpen).toBe(false);

        await clickButton(openButton());
        expect(ui.registerToast.sheetOpen).toBe(true);

        await press('F2');
        expect(ui.registerToast.sheetOpen).toBe(false);
    });

    it('F4 from the sheet goes back to the line quantity', async () => {
        withMilkOnTicket();
        mount();
        await flush();
        await clickButton(openButton());

        await press('F4');
        expect(sheetOpen()).toBe(false);
        expect(document.activeElement?.getAttribute('data-testid')).toBe(
            'line-quantity',
        );
    });

    it('growing to lg puts the panel beside the ticket again', async () => {
        withMilkOnTicket();
        mount();
        await flush();
        await clickButton(openButton());

        media.set(true);
        await settleTransitions();

        expect(footer()).toBeNull();
        expect(document.querySelector('main')!.contains(panel())).toBe(true);
        expect(panel().hasAttribute('role')).toBe(false);
        expect(document.querySelector('main')!.hasAttribute('inert')).toBe(
            false,
        );
    });

    it('ticket line controls are 44px touch targets', async () => {
        withMilkOnTicket();
        mount();
        await flush();

        for (const name of ['One less milk', 'One more milk', 'Remove milk']) {
            expect(isTouchSize(buttonNamed(name))).toBe(true);
        }
    });

    function active() {
        return document.activeElement as HTMLElement | null;
    }

    it('shrinking below lg with the focus in the panel opens the sheet on that field', async () => {
        media.set(true);
        withMilkOnTicket();
        mount();
        await flush();
        await press('F8');
        await clickButton(buttonNamed('5%'));
        expect(active()?.id).toBe('discount-reason');

        media.set(false);
        await settleTransitions();

        expect(sheetOpen()).toBe(true);
        expect(panel().getAttribute('role')).toBe('dialog');
        expect(active()?.id).toBe('discount-reason');
        // A key typed now stays in the field, not the scan box.
        await press('a');
        expect(active()?.id).toBe('discount-reason');
    });

    it('shrinking with the focus elsewhere leaves the sheet closed', async () => {
        media.set(true);
        withMilkOnTicket();
        mount();
        await flush();
        expect(active()).toBe(input());

        media.set(false);
        await settleTransitions();

        expect(sheetOpen()).toBe(false);
    });

    it('growing to lg keeps the focus on the field being typed in', async () => {
        withMilkOnTicket();
        mount();
        await flush();
        await press('F8');
        await clickButton(buttonNamed('5%'));
        const reason = active() as HTMLInputElement;
        expect(reason.id).toBe('discount-reason');
        reason.value = 'loyalty';
        reason.dispatchEvent(new Event('input'));
        await flush();

        media.set(true);
        await settleTransitions();

        expect(document.querySelector('main')!.contains(panel())).toBe(true);
        expect(active()).toBe(reason);
        expect(reason.value).toBe('loyalty');
        expect(anyModalOpen.value).toBe(false);
    });

    it('growing to lg keeps the focus on a panel button until the next key', async () => {
        withMilkOnTicket();
        mount();
        await flush();
        await press('F8');
        expect(active()?.textContent?.trim()).toBe('None');

        media.set(true);
        await settleTransitions();

        // Not sent back to the opener (the scan box) nor taken by it.
        expect(active()?.textContent?.trim()).toBe('None');
        // A scan afterwards still lands in the scan box.
        await press('7');
        expect(active()).toBe(input());
    });

    it('unmounting with the sheet open leaves no modal behind', async () => {
        withMilkOnTicket();
        mount();
        await flush();
        await clickButton(openButton());
        expect(anyModalOpen.value).toBe(true);

        app!.unmount();
        app = null;

        expect(anyModalOpen.value).toBe(false);
        expect(document.querySelector('[inert]')).toBeNull();
        expect(document.body.style.overflow).toBe('');
    });

    it('F9 does nothing while the receipt is showing', async () => {
        withMilkOnTicket();
        serve(() => Promise.resolve([]));
        post.mockResolvedValue({ data: RECEIPT });
        mount();
        await flush();
        await press('F9');
        const amount = active() as HTMLInputElement;
        amount.value = '100';
        amount.dispatchEvent(new Event('input'));
        amount.form!.dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true }),
        );
        await settleTransitions();
        expect(dialog('Transaction Complete')).not.toBeNull();

        // Something on the ticket again (e.g. another tab), then F9.
        withMilkOnTicket();
        await flush();
        await press('F9');

        expect(dialog('Complete Payment')).toBeNull();
        expect(sheetOpen()).toBe(false);
        expect(dialog('Transaction Complete')).not.toBeNull();
    });
});

describe('Sell at lg (#26)', () => {
    it('has no footer: the panel sits beside the ticket', () => {
        withMilkOnTicket();
        mount();

        expect(
            document.querySelector('[data-testid="tender-footer"]'),
        ).toBeNull();
        const panel = document.querySelector('[data-testid="tender-panel"]')!;
        expect(document.querySelector('main')!.contains(panel)).toBe(true);
        expect(panel.hasAttribute('role')).toBe(false);
    });

    it('shows one citrus CTA, Tender & Charge (#164)', () => {
        withMilkOnTicket();
        mount();

        const citrus = document.querySelectorAll('.bg-citrus-500');
        expect(citrus).toHaveLength(1);
        expect(citrus[0].textContent).toContain('Tender & Charge');
    });
});

describe('Sell scan box on phones (#89)', () => {
    function classes(el: Element) {
        return el.className.split(/\s+/);
    }

    it('hides the F2 hint below sm and keeps it from sm up', async () => {
        mount();
        await flush();

        const hint = document.querySelector('[data-testid="scan-key-hint"]')!;
        expect(classes(hint)).toEqual(
            expect.arrayContaining(['hidden', 'sm:inline-flex']),
        );
        expect(hint.querySelector('[data-key-hint]')?.textContent).toBe('F2');
    });

    it('gives the text the room the buttons leave, with and without Clear', async () => {
        serve(() => Promise.resolve([]));
        mount();
        await flush();

        // Empty: Enter / Scan (and the F2 hint from sm) on the right.
        expect(classes(input())).toEqual(
            expect.arrayContaining(['pr-32', 'sm:pr-48']),
        );
        expect(classes(input())).not.toContain('pr-48');
        expect(classes(input())).not.toContain('sm:pr-52');

        // With text, Clear shows too, and the padding makes room for it
        // at every width: the cluster is ~203px from sm up (> pr-48).
        await type('milk');
        expect(classes(input())).toEqual(
            expect.arrayContaining(['pr-43', 'sm:pr-52']),
        );
        expect(classes(input())).not.toContain('pr-32');
        expect(classes(input())).not.toContain('sm:pr-48');
        const clear = document.querySelector(
            'button[aria-label="Clear search"]',
        )!;
        const scan = [...document.querySelectorAll('button')].find((b) =>
            b.textContent?.includes('Enter / Scan'),
        )!;
        for (const control of [clear, scan]) {
            expect(classes(control)).toEqual(
                expect.arrayContaining(['min-h-11', 'min-w-11']),
            );
        }
    });
});

describe('park and resume register tickets (#35)', () => {
    function ready() {
        useCartStore().setOwner('ana');
        withMilkOnTicket();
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
        serve(() => Promise.resolve([]));
    }
    async function parkCurrent() {
        await clickButton(buttonNamed('Park Ticket'));
        const note = document.querySelector<HTMLInputElement>('#park-note')!;
        note.value = 'Customer A';
        note.dispatchEvent(new Event('input'));
        await flush();
        const save = [
            ...dialog('Park ticket')!.querySelectorAll('button'),
        ].find((b) => b.textContent?.trim() === 'Park Ticket')!;
        await clickButton(save);
        await settleTransitions();
    }
    it('parks milk, completes another sale, then resumes the original ticket with server prices', async () => {
        ready();
        mount();
        await parkCurrent();
        expect(useCartStore().parked).toHaveLength(1);
        expect(useCartStore().items).toEqual([]);
        withMilkOnTicket();
        post.mockResolvedValue({ data: RECEIPT });
        await clickButton(buttonNamed('Tender & Charge'));
        const amount = document.activeElement as HTMLInputElement;
        amount.value = '100';
        amount.dispatchEvent(new Event('input'));
        amount.form!.dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true }),
        );
        await settleTransitions();
        expect(useCartStore().items).toEqual([]);
        expect(useCartStore().parked).toHaveLength(1);
        await clickButton(buttonNamed('Next Sale'));
        await settleTransitions();
        get.mockResolvedValue({
            data: { ...PRODUCTS[MILK.EAN], price: 10_000 },
        });
        await clickButton(buttonNamed('Parked (1)'));
        await clickButton(
            document.querySelector<HTMLElement>(
                '[data-testid="parked-ticket"]',
            )!,
        );
        await settleTransitions();
        expect(useCartStore().items[0]).toMatchObject({
            product: 'p1',
            quantity: 1,
            unitPrice: 10_000,
        });
        expect(useCartStore().parked).toEqual([]);
        expect(useCartStore().attempt).toBeNull();
    });
    it('shows a failed save without clearing the current ticket', async () => {
        ready();
        mount();
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new Error('quota');
        });
        await parkCurrent();
        expect(dialog('Park ticket')?.textContent).toContain(
            'Nothing was changed',
        );
        expect(useCartStore().items).toHaveLength(1);
        expect(useCartStore().parked).toEqual([]);
    });
    it('will not park an unresolved checkout attempt', async () => {
        ready();
        useCartStore().setAttempt({
            idempotencyKey: 'pending',
            ticketSignature: 'same',
        });
        mount();
        await parkCurrent();
        expect(dialog('Park ticket')?.textContent).toContain(
            'may already be recorded',
        );
        expect(useCartStore().items).toHaveLength(1);
    });
    it('prevents a slow barcode result from adding to a different ticket after parking', async () => {
        ready();
        let finish!: (value: unknown) => void;
        serve(
            () => Promise.resolve([]),
            () =>
                new Promise((resolve) => {
                    finish = resolve;
                }),
        );
        mount();
        await type(MINTS.EAN);
        const lookup = pressEnter();
        await flush();
        await parkCurrent();
        finish(PRODUCTS[MINTS.EAN]);
        await lookup;
        await flush();
        expect(useCartStore().items).toEqual([]);
        expect(
            useCartStore().parked[0].items.map((item) => item.product),
        ).toEqual(['p1']);
    });
});

describe('weighed register quantities (#36)', () => {
    it('scans kilograms, accepts decimal quantity, shows exact amount and persists minor units', async () => {
        const rice = {
            _id: 'rice',
            EAN: MILK.EAN,
            name: 'rice',
            price: 18000,
            unit: UnitOfMeasure.KG,
        };
        serve(
            () => Promise.resolve([]),
            () => Promise.resolve(rice),
        );
        mount();
        await type(MILK.EAN);
        await pressEnter();
        const cart = useCartStore();
        // Weight first (#547): the line starts without one.
        expect(cart.items[0]).toMatchObject({
            product: 'rice',
            quantity: 0,
            unit: 'KG',
        });
        expect(qtyInputs()[0].value).toBe('');
        expect(qtyInputs()[0].getAttribute('inputmode')).toBe('decimal');
        await typeQty(qtyInputs()[0], '0.450');
        expect(cart.items[0].quantity).toBe(450);
        expect(cart.subtotal).toBe(8100);
        expect(line(0).textContent).toContain('₱81.00');
        expect(line(0).textContent).toContain('/kg');
        await typeQty(qtyInputs()[0], '0.4501');
        expect(cart.items[0].quantity).toBe(450);
        expect(
            document.querySelector('[data-testid="line-quantity-error"]'),
        ).not.toBeNull();
    });
});

describe('Sell add focuses the quantity (#549); F4 edits the quantity (#323)', () => {
    beforeEach(() => {
        // The burst timing reads performance.now; follow the fake clock.
        vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
    });

    function selectedAll(el: HTMLInputElement) {
        return el.selectionStart === 0 && el.selectionEnd === el.value.length;
    }

    async function scanBox(code: string) {
        input().value = code;
        input().dispatchEvent(new Event('input'));
        await pressEnter();
    }

    /** A scan, then F4 to edit the added line's quantity. */
    async function scanAndEdit(code: string) {
        // An add focuses the new line's quantity (#549).
        await scanBox(code);
    }

    /** Keys on the focused element, `gap` ms apart, as a wedge types. */
    async function keys(
        text: string,
        gap: number,
        seen: string[] = [],
    ): Promise<void> {
        for (const k of text) {
            await typeKey(k);
            seen.push((document.activeElement as HTMLInputElement).value);
            await vi.advanceTimersByTimeAsync(gap);
        }
    }

    /** A wedge burst: digits 20 ms apart, then Enter. */
    async function burst(
        code: string,
        seen: string[] = [],
        quiet: boolean[] = [],
    ) {
        for (const k of code) {
            await typeKey(k);
            seen.push((document.activeElement as HTMLInputElement).value);
            quiet.push(
                !document.querySelector(
                    '[data-testid="line-quantity-error"]',
                ) && !buttonNamed('Tender & Charge').hasAttribute('disabled'),
            );
            await vi.advanceTimersByTimeAsync(20);
        }
        await press('Enter');
        await flush();
    }

    it('a scan focuses the line quantity, value selected; F4 keeps it there', async () => {
        serve(() => Promise.resolve([]));
        mount();
        await scanBox(MILK.EAN);
        expect(document.activeElement).toBe(qtyInputs()[0]);
        expect(selectedAll(qtyInputs()[0])).toBe(true);
        expect(line(0).getAttribute('aria-current')).toBe('true');

        await press('F4');
        const qty = qtyInputs()[0];
        expect(document.activeElement).toBe(qty);
        expect(qty.value).toBe('1');
        expect(selectedAll(qty)).toBe(true);
    });

    it('letters typed right after a scan go to the scan box', async () => {
        serve(() => Promise.resolve([]));
        mount();
        await scanBox(MILK.EAN);
        expect(document.activeElement).toBe(qtyInputs()[0]);
        await press('b');
        expect(document.activeElement).toBe(input());
        expect(input().value).toBe('b');
        expect(qtyInputs()[0].value).toBe('1');
        expect(
            document.querySelector('[data-testid="line-quantity-error"]'),
        ).toBeNull();
    });

    it('a clicked match focuses its quantity, line selected (#549)', async () => {
        serve(() => Promise.resolve([MILK]));
        mount();
        await type('milk');
        await clickButton(
            document.querySelector<HTMLElement>(
                '[data-testid="search-match"]',
            )!,
        );
        expect(cartNames()).toEqual(['1x milk']);
        expect(document.activeElement).toBe(qtyInputs()[0]);
        expect(selectedAll(qtyInputs()[0])).toBe(true);
        expect(line(0).getAttribute('aria-current')).toBe('true');
    });

    it('3 then Enter sets 3 and goes back; Enter alone keeps 1', async () => {
        serve(() => Promise.resolve([]));
        mount();
        await scanAndEdit(MILK.EAN);
        await keys('3', 250);
        expect(qtyInputs()[0].value).toBe('3');
        await press('Enter');
        expect(cartNames()).toEqual(['3x milk']);
        expect(document.activeElement).toBe(input());

        await scanAndEdit(MINTS.EAN);
        expect(document.activeElement).toBe(qtyInputs()[1]);
        await press('Enter');
        expect(cartNames()).toEqual(['3x milk', '1x mints']);
        expect(document.activeElement).toBe(input());
    });

    it('a typed digit shows at once, no timer needed (#548)', async () => {
        serve(() => Promise.resolve([]));
        mount();
        await scanAndEdit(MILK.EAN);
        await typeKey('3');
        expect(qtyInputs()[0].value).toBe('3');
        await typeKey('4');
        expect(qtyInputs()[0].value).toBe('34');
    });

    it('a burst of another code adds it; the field goes back to 1', async () => {
        serve(() => Promise.resolve([]));
        mount();
        await scanAndEdit(MILK.EAN);
        const seen: string[] = [];
        const quiet: boolean[] = [];
        await burst(MINTS.EAN, seen, quiet);

        // The digits show while they come (#548), then are undone.
        expect(seen[seen.length - 1]).toBe(MINTS.EAN);
        // No over-cap error or disabled Tender while it might be a scan.
        expect(quiet.every(Boolean)).toBe(true);
        expect(cartNames()).toEqual(['1x milk', '1x mints']);
        expect(qtyInputs()[0].value).toBe('1');
        // The next item's quantity has the focus (#549).
        expect(document.activeElement).toBe(qtyInputs()[1]);
        expect(input().value).toBe('');
    });

    it('a fast over-cap quantity shows its error once the run ends', async () => {
        serve(() => Promise.resolve([]));
        mount();
        await scanAndEdit(MILK.EAN);
        await keys('99999999', 20);
        await vi.advanceTimersByTimeAsync(300);
        await flush();
        expect(
            document.querySelector('[data-testid="line-quantity-error"]')
                ?.textContent,
        ).toContain('At most');
    });

    it('the same code three times gives 3, its quantity focused', async () => {
        serve(() => Promise.resolve([]));
        mount();
        await scanAndEdit(MILK.EAN);
        await burst(MILK.EAN);
        await burst(MILK.EAN);
        expect(cartNames()).toEqual(['3x milk']);
        expect(document.activeElement).toBe(qtyInputs()[0]);
        expect(qtyInputs()[0].value).toBe('3');
    });

    it('a typed 3 then a burst commits 3 before adding the scan', async () => {
        serve(() => Promise.resolve([]));
        mount();
        await scanAndEdit(MILK.EAN);
        await keys('3', 250);
        const seen: string[] = [];
        await burst(MINTS.EAN, seen);
        expect(seen[0]).toBe(`3${MINTS.EAN[0]}`);
        expect(cartNames()).toEqual(['3x milk', '1x mints']);
        expect(qtyInputs()[0].value).toBe('3');
        expect(document.activeElement).toBe(qtyInputs()[1]);
    });

    it('an invalid typed quantity keeps its error; the scan still adds', async () => {
        serve(() => Promise.resolve([]));
        mount();
        await scanAndEdit(MILK.EAN);
        const qty = qtyInputs()[0];
        qty.value = '0';
        qty.dispatchEvent(new Event('input'));
        await burst(MINTS.EAN);
        expect(cartNames()).toEqual(['1x milk', '1x mints']);
        expect(
            document.querySelector('[data-testid="line-quantity-error"]')
                ?.textContent,
        ).toContain('Must be at least 1');
    });

    it('slow typing of a code is a quantity, not a scan', async () => {
        serve(() => Promise.resolve([]));
        mount();
        await scanAndEdit(MILK.EAN);
        get.mockClear();
        await keys(MINTS.EAN, 300);
        // The first key replaced the selected 1.
        expect(qtyInputs()[0].value).toBe(MINTS.EAN);
        await press('Enter');
        expect(get).not.toHaveBeenCalled();
        expect(cartNames()).toEqual(['1x milk']);
        expect(
            document.querySelector('[data-testid="line-quantity-error"]'),
        ).not.toBeNull();
    });

    it('a fast run that is no valid barcode is typed as usual', async () => {
        serve(() => Promise.resolve([]));
        mount();
        await scanAndEdit(MILK.EAN);
        await keys('12', 20);
        await press('Enter');
        expect(cartNames()).toEqual(['12x milk']);
    });

    it('a digit typed just before a burst is the typed quantity', async () => {
        serve(() => Promise.resolve([]));
        mount();
        await scanAndEdit(MILK.EAN);
        const seen: string[] = [];
        await burst(`3${MINTS.EAN}`, seen);
        // The selected 1 was replaced by 3; only the code is undone.
        expect(seen[0]).toBe('3');
        expect(cartNames()).toEqual(['3x milk', '1x mints']);
        expect(qtyInputs()[0].value).toBe('3');
        expect(document.activeElement).toBe(qtyInputs()[1]);
    });

    it('Escape drops a typed quantity and goes to the scan box', async () => {
        serve(() => Promise.resolve([]));
        mount();
        await scanBox(MILK.EAN);
        await keys('7', 250);
        expect(qtyInputs()[0].value).toBe('7');
        await press('Escape');
        expect(cartNames()).toEqual(['1x milk']);
        expect(qtyInputs()[0].value).toBe('1');
        expect(document.activeElement).toBe(input());
    });

    it('a digit then Enter right after a scan sets it; Enter alone keeps 1', async () => {
        serve(() => Promise.resolve([]));
        mount();
        await scanBox(MILK.EAN);
        await keys('4', 250);
        await press('Enter');
        expect(cartNames()).toEqual(['4x milk']);
        expect(document.activeElement).toBe(input());
        await scanBox(MINTS.EAN);
        await press('Enter');
        expect(cartNames()).toEqual(['4x milk', '1x mints']);
        expect(document.activeElement).toBe(input());
    });

    it.each(['*', ' ', '.'])(
        '%s in a PIECE quantity goes to the scan box, quantity unchanged',
        async (k) => {
            serve(() => Promise.resolve([]));
            mount();
            await scanBox(MILK.EAN);
            await keys('5', 250);
            const event = await press(k);
            expect(event.defaultPrevented).toBe(true);
            expect(document.activeElement).toBe(input());
            expect(input().value).toBe(k);
            expect(cartNames()).toEqual(['1x milk']);
            expect(qtyInputs()[0].value).toBe('1');
        },
    );

    it('Delete in the quantity removes the line, Undo puts it back; Backspace edits', async () => {
        serve(() => Promise.resolve([]));
        mount();
        await scanBox(MILK.EAN);
        const backspace = await press('Backspace');
        expect(backspace.defaultPrevented).toBe(false);
        expect(cartNames()).toEqual(['1x milk']);
        expect(document.activeElement).toBe(qtyInputs()[0]);

        expect((await press('Delete')).defaultPrevented).toBe(true);
        expect(cartNames()).toEqual([]);
        expect(
            document.querySelector('[data-testid="undo-bar"]')?.textContent,
        ).toContain('Removed 1× milk');
        await clickButton(buttonNamed('Undo'));
        expect(cartNames()).toEqual(['1x milk']);
    });

    it('an offline add focuses the quantity the same way', async () => {
        serve(() => Promise.resolve([]));
        mount();
        const offline = useOfflineStore();
        offline.setConnection(false);
        vi.spyOn(offline, 'product').mockResolvedValue(
            PRODUCTS[MILK.EAN] as unknown as ProductView,
        );
        await scanBox(MILK.EAN);
        expect(cartNames()).toEqual(['1x milk']);
        expect(document.activeElement).toBe(qtyInputs()[0]);
        expect(selectedAll(qtyInputs()[0])).toBe(true);
    });

    it.each([
        { ctrlKey: true },
        { altKey: true },
        { metaKey: true },
        { isComposing: true },
    ])('a with %o stays in the quantity', async (init) => {
        serve(() => Promise.resolve([]));
        mount();
        await scanBox(MILK.EAN);
        const event = await press('a', init);
        expect(event.defaultPrevented).toBe(false);
        expect(document.activeElement).toBe(qtyInputs()[0]);
        expect(input().value).toBe('');
    });

    it('. on a G line goes to the scan box', async () => {
        serve(
            () => Promise.resolve([]),
            () =>
                Promise.resolve({
                    _id: 'salt',
                    EAN: MILK.EAN,
                    name: 'salt',
                    price: 100,
                    unit: UnitOfMeasure.G,
                }),
        );
        mount();
        await scanBox(MILK.EAN);
        expect(document.activeElement).toBe(qtyInputs()[0]);
        expect((await press('.')).defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(input());
        expect(input().value).toBe('.');
    });

    it('. stays in a KG weight', async () => {
        serve(
            () => Promise.resolve([]),
            () =>
                Promise.resolve({
                    _id: 'rice',
                    EAN: MILK.EAN,
                    name: 'rice',
                    price: 18000,
                    unit: UnitOfMeasure.KG,
                }),
        );
        mount();
        await scanBox(MILK.EAN);
        expect(document.activeElement).toBe(qtyInputs()[0]);
        const dot = await press('.');
        expect(dot.defaultPrevented).toBe(false);
        expect(document.activeElement).toBe(qtyInputs()[0]);
        expect(input().value).toBe('');
    });

    it.each(['Tab', 'F2', 'F4'])(
        'a 3 followed at once by %s commits 3',
        async (next) => {
            serve(() => Promise.resolve([]));
            mount();
            await scanAndEdit(MILK.EAN);
            await typeKey('3');
            await press(next);
            if (next === 'Tab') qtyInputs()[0].blur();
            await flush();
            expect(cartNames()).toEqual(['3x milk']);
        },
    );

    it('keeps the next scan typed in the box during a slow lookup', async () => {
        let resolve!: (p: unknown) => void;
        serve(
            () => Promise.resolve([]),
            (EAN) =>
                EAN === MILK.EAN
                    ? new Promise((r) => (resolve = r))
                    : Promise.resolve(PRODUCTS[EAN]),
        );
        mount();
        input().value = MILK.EAN;
        input().dispatchEvent(new Event('input'));
        await pressEnter();
        input().value = '200';
        input().dispatchEvent(new Event('input'));
        resolve(PRODUCTS[MILK.EAN]);
        await flush();
        expect(cartNames()).toEqual(['1x milk']);
        expect(document.activeElement).toBe(input());
        expect(input().value).toBe('200');
    });

    it('a slow scan does not take the focus from a field moved to meanwhile', async () => {
        let resolve!: (p: unknown) => void;
        serve(
            () => Promise.resolve([]),
            (EAN) =>
                EAN === MINTS.EAN
                    ? new Promise((r) => (resolve = r))
                    : Promise.resolve(PRODUCTS[EAN]),
        );
        mount();
        await scanBox(MILK.EAN);
        await scanBox(MINTS.EAN);
        const qty = qtyInputs()[0];
        qty.focus();
        resolve(PRODUCTS[MINTS.EAN]);
        await flush();
        expect(cartNames()).toEqual(['1x milk', '1x mints']);
        expect(document.activeElement).toBe(qty);
    });

    it('a failed add leaves the focus where it was', async () => {
        serve(() => Promise.resolve([]));
        mount();
        await scanBox('4006381333931');
        expect(cartNames()).toEqual([]);
        expect(document.activeElement).toBe(input());

        // A scanned miss from a quantity field selects the code in the
        // scan box instead, so the next scan replaces it (#545).
        await scanAndEdit(MILK.EAN);
        await burst('4006381333931');
        expect(cartNames()).toEqual(['1x milk']);
        expect(text('scan-alert')).toContain('Could not look up');
        expect(document.activeElement).toBe(input());
        expect(selectedAll(input())).toBe(true);
    });
});

describe('Sell a scanned miss selects the code (#545)', () => {
    const UNKNOWN = '4006381333931';

    beforeEach(() => {
        vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
    });

    /** Keys into the scan box `gap` ms apart, then Enter as fast. */
    async function wedge(text: string, gap: number) {
        input().focus();
        for (const k of text) {
            input().dispatchEvent(
                new KeyboardEvent('keydown', { key: k, bubbles: true }),
            );
            input().value += k;
            input().dispatchEvent(new Event('input'));
            await vi.advanceTimersByTimeAsync(gap);
        }
        input().dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
        await pressEnter();
        await vi.advanceTimersByTimeAsync(300);
        await flush();
    }

    function selectedAll() {
        const el = input();
        return (
            el.value !== '' &&
            el.selectionStart === 0 &&
            el.selectionEnd === el.value.length
        );
    }

    function notFound() {
        const config = { headers: new AxiosHeaders() };
        return Promise.reject(
            new AxiosError('Request failed', 'ERR_BAD_REQUEST', config, null, {
                status: 404,
                statusText: '',
                data: {
                    statusCode: 404,
                    error: ErrorCode.PRODUCT_NOT_FOUND,
                    message: 'x',
                },
                headers: {},
                config,
            }),
        );
    }

    function serveMissing() {
        serve(
            () => Promise.resolve([]),
            (EAN) =>
                PRODUCTS[EAN] ? Promise.resolve(PRODUCTS[EAN]) : notFound(),
        );
    }

    function lookups() {
        return get.mock.calls
            .map(([url]) => url as string)
            .filter((url) => url !== '/products/matches');
    }

    it('selects a scanned unknown code, so the next scan replaces it', async () => {
        serveMissing();
        mount();
        await wedge(UNKNOWN, 20);
        expect(text('scan-alert')).toContain(`Barcode "${UNKNOWN}" not found`);
        expect(input().value).toBe(UNKNOWN);
        expect(selectedAll()).toBe(true);

        // The next scan replaces the selection, as a browser would.
        input().value = '';
        await wedge(MILK.EAN, 20);
        expect(lookups()[lookups().length - 1]).toBe(`/products/${MILK.EAN}`);
        expect(cartNames()).toEqual(['1x milk']);
    });

    it('keeps a typed unknown code as typed, unselected', async () => {
        serveMissing();
        mount();
        await wedge(UNKNOWN, 300);
        expect(text('scan-alert')).toContain(`Barcode "${UNKNOWN}" not found`);
        expect(input().value).toBe(UNKNOWN);
        expect(selectedAll()).toBe(false);
    });

    it('a valid scan after typed text drops the text (#576)', async () => {
        serveMissing();
        mount();
        input().value = '12*';
        input().dispatchEvent(new Event('input'));
        await vi.advanceTimersByTimeAsync(1000);
        await wedge(UNKNOWN, 20);
        expect(text('scan-alert')).toContain(`Barcode "${UNKNOWN}" not found`);
        expect(input().value).toBe(UNKNOWN);
        expect(selectedAll()).toBe(true);

        input().value = '';
        await wedge(MILK.EAN, 20);
        expect(cartNames()).toEqual(['1x milk']);
    });

    it('typed text then a burst of a known code adds it, box empty (#576)', async () => {
        serveMissing();
        mount();
        input().value = 'xyz';
        input().dispatchEvent(new Event('input'));
        await vi.advanceTimersByTimeAsync(1000);
        await flush();
        await wedge(MILK.EAN, 20);
        expect(lookups()[lookups().length - 1]).toBe(`/products/${MILK.EAN}`);
        expect(cartNames()).toEqual(['1x milk']);
        expect(input().value).toBe('');
        expect(document.querySelector('[data-testid="no-match"]')).toBeNull();
    });

    it('typed text then an invalid-check-digit burst is a scanned miss (#576)', async () => {
        serveMissing();
        mount();
        const bad = `${UNKNOWN.slice(0, 12)}${(Number(UNKNOWN[12]) + 1) % 10}`;
        input().value = 'mi';
        input().dispatchEvent(new Event('input'));
        await vi.advanceTimersByTimeAsync(1000);
        await wedge(bad, 20);
        expect(text('scan-alert')).toContain('No item matching');
        expect(input().value).toBe(`mi${bad}`);
        expect(selectedAll()).toBe(true);
        expect(cartNames()).toEqual([]);
    });

    it('a slow wedge pause mid-scan looks up the whole code, not its tail (#576)', async () => {
        // 10009 + 12345007: the 8-digit tail is a valid EAN-8 itself.
        const FULL = '1000912345007';
        serveMissing();
        mount();
        input().focus();
        for (const k of FULL.slice(0, 5)) {
            input().dispatchEvent(
                new KeyboardEvent('keydown', { key: k, bubbles: true }),
            );
            input().value += k;
            input().dispatchEvent(new Event('input'));
            await vi.advanceTimersByTimeAsync(20);
        }
        await vi.advanceTimersByTimeAsync(300);
        await wedge(FULL.slice(5), 20);
        expect(lookups()).toContain(`/products/${FULL}`);
        expect(lookups()).not.toContain(`/products/${FULL.slice(5)}`);
        expect(text('scan-alert')).toContain(`Barcode "${FULL}" not found`);
    });

    it('forgets a burst whose Enter brought no submit', async () => {
        serveMissing();
        mount();
        input().focus();
        for (const k of UNKNOWN) {
            input().dispatchEvent(
                new KeyboardEvent('keydown', { key: k, bubbles: true }),
            );
            input().value += k;
            input().dispatchEvent(new Event('input'));
            await vi.advanceTimersByTimeAsync(20);
        }
        // The Enter is swallowed: no submit follows it.
        input().dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
        await vi.advanceTimersByTimeAsync(1000);
        await pressEnter(); // a later click on Enter / Scan
        await vi.advanceTimersByTimeAsync(300);
        await flush();
        expect(text('scan-alert')).toContain(`Barcode "${UNKNOWN}" not found`);
        expect(selectedAll()).toBe(false);
    });

    it('selects a scanned code whose lookup failed', async () => {
        serve(
            () => Promise.resolve([]),
            () => Promise.reject(new Error('boom')),
        );
        mount();
        await wedge(UNKNOWN, 20);
        expect(text('scan-alert')).toContain('Could not look up that code');
        expect(selectedAll()).toBe(true);
    });
});

describe('weighed items: one line per piece, weight first (#547)', () => {
    beforeEach(() => {
        vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
    });

    const weighed = (unit: UnitOfMeasure) => ({
        _id: 'rice',
        EAN: MILK.EAN,
        name: 'RICE',
        price: 18000,
        unit,
    });

    function serveWeighed(unit = UnitOfMeasure.KG) {
        serve(
            () => Promise.resolve([{ ...MILK, product: 'rice', name: 'RICE' }]),
            (EAN) =>
                EAN === MILK.EAN
                    ? Promise.resolve(weighed(unit))
                    : Promise.resolve({
                          _id: MINTS.product,
                          EAN: MINTS.EAN,
                          name: 'mints',
                          price: 100,
                      }),
        );
    }

    async function scanBox(code: string) {
        input().value = code;
        input().dispatchEvent(new Event('input'));
        await pressEnter();
    }

    function weightNotes() {
        return document.querySelectorAll('[data-testid="line-weight-missing"]')
            .length;
    }

    it.each([
        [UnitOfMeasure.KG, '0.5', 500],
        [UnitOfMeasure.G, '450', 450],
        [UnitOfMeasure.L, '1.25', 1250],
    ])(
        'a %s scan adds a new empty, focused line each time',
        async (unit, typed, minor) => {
            serveWeighed(unit);
            mount();
            await scanBox(MILK.EAN);
            const cart = useCartStore();
            expect(cart.items).toHaveLength(1);
            expect(cart.items[0].quantity).toBe(0);
            expect(qtyInputs()[0].value).toBe('');
            expect(document.activeElement).toBe(qtyInputs()[0]);
            expect(weightNotes()).toBe(1);
            await typeQty(qtyInputs()[0], typed);
            await press('Enter');
            expect(cart.items[0].quantity).toBe(minor);
            expect(document.activeElement).toBe(input());
            await scanBox(MILK.EAN);
            expect(cart.items).toHaveLength(2);
            expect(cart.items[1].quantity).toBe(0);
            expect(qtyInputs()[1].value).toBe('');
            expect(document.activeElement).toBe(qtyInputs()[1]);
            expect(cart.items[0].quantity).toBe(minor);
        },
    );

    it('a typed 0.5 kg totals by quantityAmount and keeps both pieces', async () => {
        serveWeighed();
        mount();
        await scanBox(MILK.EAN);
        await typeQty(qtyInputs()[0], '0.5');
        await press('Enter');
        await scanBox(MILK.EAN);
        await typeQty(qtyInputs()[1], '0.45');
        await press('Enter');
        const cart = useCartStore();
        expect(cart.items.map((i) => i.quantity)).toEqual([500, 450]);
        expect(cart.subtotal).toBe(9000 + 8100);
        expect(line(1).textContent).toContain('₱81.00');
    });

    it.each([false, true])(
        '.2, 0.2 and 0.200 all store 200 g (#638), offline %s',
        async (offline) => {
            serveWeighed();
            mount();
            if (offline) {
                const store = useOfflineStore();
                store.setConnection(false);
                vi.spyOn(store, 'product').mockResolvedValue(
                    weighed(UnitOfMeasure.KG) as unknown as ProductView,
                );
            }
            for (const [i, typed] of ['.2', '0.2', '0.200'].entries()) {
                await scanBox(MILK.EAN);
                await typeQty(qtyInputs()[i], typed);
                await press('Enter');
                expect(
                    document.querySelector(
                        '[data-testid="line-quantity-error"]',
                    ),
                ).toBeNull();
            }
            const cart = useCartStore();
            expect(cart.items.map((i) => i.quantity)).toEqual([200, 200, 200]);
            expect(line(0).textContent).toContain('₱36.00');
        },
    );

    it.each([false, true])(
        'a weight re-typed after a refusal stores what is shown (#638), offline %s',
        async (offline) => {
            serveWeighed();
            mount();
            if (offline) {
                const store = useOfflineStore();
                store.setConnection(false);
                vi.spyOn(store, 'product').mockResolvedValue(
                    weighed(UnitOfMeasure.KG) as unknown as ProductView,
                );
            }
            await scanBox(MILK.EAN);
            const qty = qtyInputs()[0];
            await typeQty(qty, '0.0001');
            await press('Enter');
            expect(useCartStore().items[0].quantity).toBe(0);
            expect(document.activeElement).toBe(qty);
            await typeQty(qty, '.25');
            await press('Enter');
            expect(useCartStore().items[0].quantity).toBe(250);
            expect(qtyInputs()[0].value).toBe('0.250');
        },
    );

    it('refuses Enter while the weight is empty', async () => {
        serveWeighed();
        mount();
        await scanBox(MILK.EAN);
        await press('Enter');
        expect(document.activeElement).toBe(qtyInputs()[0]);
        expect(useCartStore().items[0].quantity).toBe(0);
        expect(weightNotes()).toBe(1);
        // It says why (#639).
        expect(text('scan-alert')).toContain('Enter the weight for RICE first');
    });

    it('refuses a scanner burst into the empty weight field', async () => {
        serveWeighed();
        mount();
        await scanBox(MILK.EAN);
        const qty = qtyInputs()[0];
        for (const k of MINTS.EAN) {
            await typeKey(k);
            await vi.advanceTimersByTimeAsync(20);
        }
        expect(qty.value).toBe(MINTS.EAN);
        await press('Enter');
        await flush();
        expect(useCartStore().items).toHaveLength(1);
        expect(text('scan-alert')).toContain('Enter the weight for RICE first');
        expect(document.activeElement).toBe(qty);
        expect(qty.value).toBe('');
    });

    it('refuses a scan box scan or a match pick while a weight is missing', async () => {
        serveWeighed();
        mount();
        await scanBox(MILK.EAN);
        await press('Escape');
        expect(document.activeElement).toBe(input());
        expect(weightNotes()).toBe(1);
        await scanBox(MINTS.EAN);
        expect(useCartStore().items).toHaveLength(1);
        expect(text('scan-alert')).toContain('Enter the weight for RICE first');
        expect(document.activeElement).toBe(qtyInputs()[0]);

        await press('r');
        expect(document.activeElement).toBe(input());
        expect(weightNotes()).toBe(1);
        await type('ri');
        const match = document.querySelector<HTMLElement>(
            '[data-testid="search-match"]',
        );
        expect(match).not.toBeNull();
        await clickButton(match!);
        expect(useCartStore().items).toHaveLength(1);
        expect(text('scan-alert')).toContain('Enter the weight for RICE first');
        expect(document.activeElement).toBe(qtyInputs()[0]);
    });

    it('a letter or * in the empty weight leaves "Enter weight" on the line', async () => {
        serveWeighed();
        mount();
        await scanBox(MILK.EAN);
        await press('*');
        expect(document.activeElement).toBe(input());
        expect(input().value).toBe('*');
        expect(qtyInputs()[0].value).toBe('');
        expect(weightNotes()).toBe(1);
    });

    describe('a scan refused for a missing weight (#694)', () => {
        beforeEach(() => {
            vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
        });

        /** Keys on the focused element, `gap` ms apart. */
        async function keys(code: string, gap: number) {
            for (const k of code) {
                await typeKey(k);
                await vi.advanceTimersByTimeAsync(gap);
            }
        }

        /** A wedge: `gap` ms per key, then Enter with its submit. */
        async function wedge(code: string, gap = 10) {
            await keys(code, gap);
            const typedIn = document.activeElement;
            await press('Enter');
            if (typedIn === input()) await pressEnter();
            await vi.advanceTimersByTimeAsync(300);
            await flush();
        }

        /** The rice waits for its weight; MINTS is scanned in the box. */
        async function refusedScan() {
            serveWeighed();
            mount();
            input().focus();
            await wedge(MILK.EAN);
            await press('Escape');
            expect(document.activeElement).toBe(input());
            await wedge(MINTS.EAN);
            expect(text('scan-alert')).toContain(
                'Enter the weight for RICE first',
            );
        }

        async function weigh() {
            await typeQty(qtyInputs()[0], '0.5');
            await press('Enter');
            expect(document.activeElement).toBe(input());
        }

        const names = () => useCartStore().items.map((i) => i.name);

        it('keeps the code, selected, and the focus on the weight', async () => {
            await refusedScan();
            expect(document.activeElement).toBe(qtyInputs()[0]);
            expect(input().value).toBe(MINTS.EAN);
            expect(input().selectionStart).toBe(0);
            expect(input().selectionEnd).toBe(MINTS.EAN.length);
        });

        it.each([10, 50])(
            'the next scan replaces it after the weight, %i ms per key',
            async (gap) => {
                await refusedScan();
                await weigh();
                await wedge(MINTS.EAN, gap);
                expect(names()).toEqual(['RICE', 'mints']);
                expect(input().value).toBe('');
            },
        );

        // A click drops the selection and puts the caret anywhere.
        it.each([
            ['the same code, caret at the end', MINTS.EAN, 13],
            ['the same code, caret inside', MINTS.EAN, 5],
            ['another code, caret at the end', MILK.EAN, 13],
            ['another code, caret inside', MILK.EAN, 5],
            ['another code, caret at the start', MILK.EAN, 0],
        ])('is looked up by itself after a click: %s', async (_, code, at) => {
            await refusedScan();
            await weigh();
            input().setSelectionRange(at, at);
            get.mockClear();
            await wedge(code);
            expect(get.mock.calls.map(([url]) => url as string)).toContain(
                `/products/${code}`,
            );
            expect(names()).toEqual([
                'RICE',
                code === MILK.EAN ? 'RICE' : 'mints',
            ]);
        });

        it('a slow wedge pausing mid-code after a click is taken whole', async () => {
            await refusedScan();
            await weigh();
            input().setSelectionRange(13, 13);
            // Nothing matches the two codes together, so no dialog opens.
            serve(() => Promise.resolve([]));
            await keys(MINTS.EAN.slice(0, 7), 10);
            await vi.advanceTimersByTimeAsync(300);
            await flush();
            await wedge(MINTS.EAN.slice(7));
            expect(names()).toEqual(['RICE', 'mints']);
        });

        it('the next scan replaces it after Void Ticket', async () => {
            await refusedScan();
            await clickButton(buttonNamed('Void Ticket'));
            await clickButton(
                [
                    ...dialog('Void this ticket')!.querySelectorAll('button'),
                ].find((b) => b.textContent?.trim() === 'Void Ticket')!,
            );
            await settleTransitions();
            expect(input().value).toBe(MINTS.EAN);
            input().focus();
            input().setSelectionRange(13, 13);
            await wedge(MINTS.EAN);
            expect(names()).toEqual(['mints']);
        });

        /** The rice waits for its weight; the scan box is focused, empty. */
        async function riceWaits() {
            serveWeighed();
            mount();
            input().focus();
            await wedge(MILK.EAN);
            await press('Escape');
        }

        it('a refused code whose burst a pause hid does not glue either', async () => {
            await riceWaits();
            serve(() => Promise.resolve([]));
            await keys(MINTS.EAN.slice(0, 7), 10);
            await vi.advanceTimersByTimeAsync(230);
            await wedge(MINTS.EAN.slice(7));
            expect(text('scan-alert')).toContain('Enter the weight');
            expect(input().value).toBe(MINTS.EAN);
            await weigh();
            await wedge(MINTS.EAN);
            expect(names()).toEqual(['RICE', 'mints']);
        });

        /** The whole barcode typed by hand, refused, then the weight. */
        async function typedRefused() {
            await riceWaits();
            serve(() => Promise.resolve([]));
            await keys(MINTS.EAN, 230);
            await pressEnter();
            expect(input().value).toBe(MINTS.EAN);
            await weigh();
        }

        it('a scan after a refused barcode typed by hand is looked up alone', async () => {
            await typedRefused();
            await wedge(MINTS.EAN);
            expect(names()).toEqual(['RICE', 'mints']);
        });

        it('digits typed by hand into a refused typed barcode are no scan', async () => {
            await typedRefused();
            await keys('12', 230);
            await pressEnter();
            await flush();
            expect(input().value).toBe(`${MINTS.EAN}12`);
            expect(names()).toEqual(['RICE']);
        });

        it.each([
            ['a refused scan', 10, false],
            ['refused typed text', 210, true],
        ])(
            '%s: its live search opens the matches: %s ms',
            async (_, gap, opens) => {
                await riceWaits();
                await keys(MINTS.EAN, gap);
                await press('Enter');
                await pressEnter();
                // Back in the box before the matches' pause is over.
                input().focus();
                await vi.advanceTimersByTimeAsync(400);
                await flush();
                expect(matchesField() !== null).toBe(opens);
            },
        );

        it('a scan after a click into a scanned miss is looked up alone', async () => {
            serve(
                () => Promise.resolve([]),
                (EAN) =>
                    EAN === MINTS.EAN
                        ? Promise.resolve(PRODUCTS[EAN])
                        : Promise.reject(new Error('boom')),
            );
            mount();
            input().focus();
            await wedge(MILK.EAN);
            expect(input().value).toBe(MILK.EAN);
            input().setSelectionRange(13, 13);
            await wedge(MINTS.EAN);
            expect(names()).toEqual(['mints']);
        });

        it('a scan typed during the previous lookup is looked up alone', async () => {
            let answer = () => {};
            serve(
                () => Promise.resolve([]),
                (EAN) =>
                    EAN === MILK.EAN
                        ? new Promise((resolve) => {
                              answer = () => resolve(PRODUCTS[EAN]);
                          })
                        : Promise.resolve(PRODUCTS[EAN]),
            );
            mount();
            input().focus();
            await wedge(MILK.EAN);
            await keys(MINTS.EAN, 10);
            answer();
            await flush();
            await press('Enter');
            await pressEnter();
            await flush();
            expect(names()).toEqual(['milk', 'mints']);
        });

        it('a letter in the weight field replaces it', async () => {
            await refusedScan();
            await press('r');
            expect(document.activeElement).toBe(input());
            expect(input().value).toBe('r');
        });

        it('digits typed by hand into it stay as typed', async () => {
            await refusedScan();
            await weigh();
            input().setSelectionRange(13, 13);
            get.mockClear();
            await keys('123', 300);
            await pressEnter();
            await flush();
            expect(input().value).toBe(`${MINTS.EAN}123`);
        });

        it('typed text that is refused stays as typed, unselected', async () => {
            serveWeighed();
            mount();
            input().focus();
            await wedge(MILK.EAN);
            await press('Escape');
            await keys(MINTS.EAN, 210);
            await vi.advanceTimersByTimeAsync(10);
            await pressEnter();
            await flush();
            expect(text('scan-alert')).toContain('Enter the weight');
            expect(input().value).toBe(MINTS.EAN);
            expect(input().selectionStart).toBe(MINTS.EAN.length);
        });

        it('Escape clears it, and the same code scans again', async () => {
            await refusedScan();
            await weigh();
            await press('Escape');
            expect(input().value).toBe('');
            await wedge(MINTS.EAN);
            expect(names()).toEqual(['RICE', 'mints']);
        });
    });

    it('drops the weight refusal once the weight is entered (#641)', async () => {
        serveWeighed();
        mount();
        await scanBox(MILK.EAN);
        await press('Escape');
        await press('F9');
        await settleTransitions();
        expect(text('scan-alert')).toContain('Enter the weight for RICE first');
        await typeQty(qtyInputs()[0], '0.2');
        await press('Enter');
        expect(useCartStore().items[0].quantity).toBe(200);
        expect(text('scan-alert')).not.toContain('Enter the weight');
    });

    it('drops the weight refusal once its line is removed (#641)', async () => {
        serveWeighed();
        mount();
        await scanBox(MILK.EAN);
        await press('Escape');
        await press('F9');
        await settleTransitions();
        expect(text('scan-alert')).toContain('Enter the weight for RICE first');
        expect(document.activeElement).toBe(qtyInputs()[0]);
        await press('Delete');
        expect(useCartStore().items).toHaveLength(0);
        expect(text('scan-alert')).not.toContain('Enter the weight');
    });

    it('keeps the stock warning of a weight above stock (#641 review)', async () => {
        serve(
            () => Promise.resolve([]),
            () => Promise.resolve({ ...weighed(UnitOfMeasure.KG), stock: 100 }),
        );
        mount();
        await scanBox(MILK.EAN);
        await press('Escape');
        await press('F9');
        await settleTransitions();
        expect(text('scan-alert')).toContain('Enter the weight for RICE first');
        await typeQty(qtyInputs()[0], '0.2');
        await press('Enter');
        expect(useCartStore().items[0].quantity).toBe(200);
        expect(text('scan-alert')).not.toContain('Enter the weight');
        expect(
            document.querySelector('[data-testid="stock-warning"]')
                ?.textContent,
        ).toBeTruthy();
    });

    it("weighing another line keeps the named line's refusal (#641 review)", async () => {
        serveWeighed();
        mount();
        await scanBox(MILK.EAN);
        await typeQty(qtyInputs()[0], '0.5');
        await press('Enter');
        await scanBox(MILK.EAN);
        await press('Escape');
        await press('F9');
        await settleTransitions();
        expect(text('scan-alert')).toContain('Enter the weight for RICE first');
        // Re-weigh line A: line B still waits.
        await typeQty(qtyInputs()[0], '0.6');
        await press('Enter');
        expect(useCartStore().items[0].quantity).toBe(600);
        expect(text('scan-alert')).toContain('Enter the weight for RICE first');
    });

    it('Tender & Charge and F9 are held until every line has a weight', async () => {
        serveWeighed();
        mount();
        await scanBox(MILK.EAN);
        await press('Escape');
        await clickButton(buttonNamed('Tender & Charge'));
        await settleTransitions();
        expect(dialog('Complete Payment')).toBeNull();
        expect(document.activeElement).toBe(qtyInputs()[0]);
        expect(text('scan-alert')).toContain('Enter the weight for RICE first');
        await press('Escape');
        await press('F9');
        await settleTransitions();
        expect(dialog('Complete Payment')).toBeNull();
        expect(document.activeElement).toBe(qtyInputs()[0]);
        expect(post).not.toHaveBeenCalled();
    });

    it.each([
        ['below lg', false],
        ['from lg', true],
    ])(
        'F9 from a typed, uncommitted weight opens the payment the normal way (%s)',
        async (_label, large) => {
            const media = stubMatchMedia(large);
            try {
                serveWeighed();
                mount();
                await scanBox(MILK.EAN);
                const qty = qtyInputs()[0];
                qty.value = '0.5';
                qty.dispatchEvent(new Event('input'));
                await flush();
                await press('F9');
                await settleTransitions();
                expect(useCartStore().items[0].quantity).toBe(500);
                expect(dialog('Complete Payment')).not.toBeNull();
                const root = document.querySelector(
                    '[data-testid="tender-root"]',
                )!;
                // Below lg the checkout opens over the tender sheet.
                if (!large)
                    expect(root.classList.contains('hidden')).toBe(false);
            } finally {
                media.restore();
            }
        },
    );

    it('says "Removed 0.500 kg RICE" on the Undo bar', async () => {
        serveWeighed();
        mount();
        await scanBox(MILK.EAN);
        await typeQty(qtyInputs()[0], '0.5');
        await press('Delete');
        expect(
            document.querySelector('[data-testid="undo-bar"]')?.textContent,
        ).toContain('Removed 0.500 kg RICE');
    });

    it('a line without a weight is not parked', async () => {
        useShiftStore().activeShift = {
            _id: 'shift1',
            cashierName: 'cashier',
            status: ShiftStatus.OPEN,
            terminal: 'Lane 1',
            openedAt: new Date().toISOString(),
            openingFloat: 10000,
            movements: [],
            onThisTerminal: true,
        };
        serveWeighed();
        mount();
        await scanBox(MILK.EAN);
        await press('Escape');
        await clickButton(buttonNamed('Park Ticket'));
        expect(dialog('Park ticket')).toBeNull();
        expect(text('scan-alert')).toContain('Enter the weight for RICE first');
        expect(useCartStore().parked).toHaveLength(0);
    });

    it('+ and − do nothing on a weighed line', async () => {
        serveWeighed();
        mount();
        await scanBox(MILK.EAN);
        await typeQty(qtyInputs()[0], '1.5');
        qtyInputs()[0].focus();
        const event = await press('+');
        expect(event.defaultPrevented).toBe(true);
        await press('-');
        expect(document.activeElement).toBe(qtyInputs()[0]);
        expect(input().value).toBe('');
    });

    it('says the "At most" limit in display units', async () => {
        serveWeighed();
        mount();
        await scanBox(MILK.EAN);
        await typeQty(qtyInputs()[0], '999999');
        expect(text('line-quantity-error')).toMatch(/^At most [\d,.]+ kg:/);
    });
});

describe('Sell Alt + letter shortcuts (#556)', () => {
    /** Alt + `letter`, by its physical key, where the focus is. */
    function alt(letter: string, init: KeyboardEventInit = {}) {
        return press(letter.toLowerCase(), {
            altKey: true,
            code: `Key${letter}`,
            ...init,
        });
    }
    function openShift() {
        useShiftStore().activeShift = {
            _id: 'shift1',
            cashierName: 'cashier',
            status: ShiftStatus.OPEN,
            terminal: 'Lane 1',
            openedAt: new Date().toISOString(),
            openingFloat: 10000,
            movements: [],
            onThisTerminal: true,
        };
    }

    it('Alt+P parks, from the scan box too', async () => {
        openShift();
        withMilkOnTicket();
        mount();
        input().focus();
        const event = await alt('P');
        expect(event.defaultPrevented).toBe(true);
        expect(dialog('Park ticket')).not.toBeNull();
    });

    it('Alt+P does nothing on an empty ticket', async () => {
        openShift();
        mount();
        expect((await alt('P')).defaultPrevented).toBe(false);
        expect(dialog('Park ticket')).toBeNull();
    });

    it('F8 then ↑/↓ move inside the tender panel, no wrap', async () => {
        withMilkOnTicket();
        mount();
        await press('F8');
        const panel = document.querySelector('[data-testid="tender-panel"]')!;
        const start = document.activeElement as HTMLElement;
        expect(panel.contains(start)).toBe(true);
        expect((await press('ArrowDown')).defaultPrevented).toBe(true);
        expect(document.activeElement).not.toBe(start);
        expect(panel.contains(document.activeElement)).toBe(true);
        await press('ArrowUp');
        expect(document.activeElement).toBe(start);
    });

    it('←/→ move through the discount choices, no wrap', async () => {
        withMilkOnTicket();
        mount();
        await press('F8');
        const options = [
            ...document.querySelectorAll<HTMLButtonElement>(
                '#discount-options button',
            ),
        ];
        options[0].focus();
        expect((await press('ArrowLeft')).defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(options[0]);
        await press('ArrowRight');
        expect(document.activeElement).toBe(options[1]);
        options[options.length - 1].focus();
        await press('ArrowRight');
        expect(document.activeElement).toBe(options[options.length - 1]);
    });

    it('↑/↓ in the discount grid move by row, then leave it', async () => {
        withMilkOnTicket();
        mount();
        await press('F8');
        const options = [
            ...document.querySelectorAll<HTMLButtonElement>(
                '#discount-options button',
            ),
        ];
        options[1].focus();
        await press('ArrowDown');
        expect(document.activeElement).toBe(options[4]);
        await press('ArrowUp');
        expect(document.activeElement).toBe(options[1]);
        await press('ArrowUp');
        expect(document.activeElement?.getAttribute('aria-controls')).toBe(
            'discount-options',
        );
        options[4].focus();
        await press('ArrowDown');
        expect(
            options.includes(document.activeElement as HTMLButtonElement),
        ).toBe(false);
    });

    it('Alt+T is not bound', async () => {
        withMilkOnTicket();
        mount();
        expect((await alt('T')).defaultPrevented).toBe(false);
    });

    it('the Ticket header shows the F4 hint', () => {
        withMilkOnTicket();
        mount();
        expect(text('ticket-key-hint')).toBe('F4');
    });

    it('Alt+R opens the parked tickets', async () => {
        mount();
        await alt('R');
        expect(dialog('Parked tickets')).not.toBeNull();
    });

    it('Alt+V asks to void, and does nothing on an empty ticket', async () => {
        mount();
        expect((await alt('V')).defaultPrevented).toBe(false);
        expect(dialog('Void this ticket')).toBeNull();
        app?.unmount();
        document.body.innerHTML = '';
        withTicket();
        mount();
        await alt('V');
        expect(dialog('Void this ticket (2 lines, 3 items)?')).not.toBeNull();
    });

    it('Alt+U undoes a removal only while the Undo bar shows', async () => {
        withTicket();
        mount();
        expect((await alt('U')).defaultPrevented).toBe(false);
        await clickButton(buttonNamed('Remove milk'));
        expect(cartNames()).toEqual(['1x mints']);
        await alt('U');
        expect(cartNames()).toEqual(['2x milk', '1x mints']);
    });

    it('Alt+I, Alt+O and Alt+S open Cash In, Cash Drop and End shift', async () => {
        openShift();
        mount();
        const shift = useShiftStore();
        await alt('I');
        expect(shift.drawerAction).toBe(DrawerMovementType.CASH_IN);
        shift.drawerAction = null;
        await alt('O');
        expect(shift.drawerAction).toBe(DrawerMovementType.CASH_DROP);
        await alt('S');
        expect(shift.shiftOutOpen).toBe(true);
    });

    it('the shift keys do nothing without an open shift', async () => {
        mount();
        const shift = useShiftStore();
        await alt('I');
        await alt('S');
        expect(shift.drawerAction).toBeNull();
        expect(shift.shiftOutOpen).toBe(false);
    });

    it('ignores the keys while a modal is open, repeats and Alt+D/E/F', async () => {
        withMilkOnTicket();
        mount();
        expect((await alt('V', { repeat: true })).defaultPrevented).toBe(false);
        for (const letter of ['D', 'E', 'F'])
            expect((await alt(letter)).defaultPrevented).toBe(false);
        await press('F9');
        expect((await alt('V')).defaultPrevented).toBe(false);
        expect(dialog('Void this ticket')).toBeNull();
    });

    it('shows the keys on the buttons', async () => {
        openShift();
        withTicket();
        mount();
        await clickButton(buttonNamed('Remove milk'));
        for (const [testid, key] of [
            ['park-ticket', 'Alt+P'],
            ['parked-tickets', 'Alt+R'],
            ['cash-in', 'Alt+I'],
            ['cash-drop', 'Alt+O'],
            ['end-shift', 'Alt+S'],
            ['void-ticket', 'Alt+V'],
            ['undo-button', 'Alt+U'],
        ]) {
            const button = document.querySelector(`[data-testid="${testid}"]`)!;
            expect(button.getAttribute('aria-keyshortcuts')).toBe(key);
            expect(button.querySelector('kbd')?.textContent).toBe(key);
            expect(
                button.querySelector('kbd')?.parentElement?.className,
            ).toContain('hidden sm:inline-flex');
        }
    });

    describe("the phone's Actions menu (#702)", () => {
        const ITEMS = [
            ['park-ticket', 'Park Ticket', 'Alt+P'],
            ['parked-tickets', 'Parked (0)', 'Alt+R'],
            ['cash-in', '+ Cash In', 'Alt+I'],
            ['cash-drop', '- Cash Drop', 'Alt+O'],
            ['end-shift', 'End Shift', 'Alt+S'],
        ];
        let media: ReturnType<typeof stubMatchMedia>;
        beforeEach(() => {
            media = stubMatchMedia(false);
        });
        afterEach(() => media.restore());

        const el = (testid: string) =>
            document.querySelector<HTMLButtonElement>(
                `[data-testid="${testid}"]`,
            );
        const menu = () => document.querySelector('[role="menu"]');
        /** The closing panel itself fades out for a moment. */
        const isOpen = () =>
            el('register-actions')?.getAttribute('aria-expanded') === 'true';
        /** A tap: the click a pointer makes (`detail` 1). */
        async function tapOpen() {
            const button = el('register-actions')!;
            await vi.advanceTimersByTimeAsync(10);
            button.focus();
            button.dispatchEvent(
                new MouseEvent('click', { bubbles: true, detail: 1 }),
            );
            await flush();
        }

        it('holds every action, in order, with its name and key', async () => {
            openShift();
            withTicket();
            mount();
            expect(el('register-actions')!.textContent?.trim()).toBe('Actions');
            expect(el('parked-count')!.textContent?.trim()).toBe('Parked (0)');
            expect(el('end-shift')).toBeNull();
            await tapOpen();
            const items = [
                ...menu()!.querySelectorAll<HTMLElement>('[role="menuitem"]'),
            ];
            expect(
                items.map((i) => [
                    i.dataset.testid,
                    i.textContent?.trim(),
                    i.getAttribute('aria-keyshortcuts'),
                ]),
            ).toEqual(ITEMS);
            for (const item of items)
                expect(item.className).toContain('min-h-11');

            // From sm up they are the same buttons again, and no menu.
            media.set(true);
            await flush();
            expect(menu()).toBeNull();
            expect(el('register-actions')).toBeNull();
            for (const [testid, label, key] of ITEMS)
                expect(el(testid)!.textContent?.trim()).toBe(`${label}${key}`);
        });

        it('keeps the disabled rules and hides the shift actions without a shift', async () => {
            mount();
            await tapOpen();
            expect(el('park-ticket')!.disabled).toBe(true);
            expect(el('parked-tickets')!.disabled).toBe(false);
            expect(el('cash-in')).toBeNull();
            expect(el('cash-drop')).toBeNull();
            expect(el('end-shift')).toBeNull();
        });

        it('stays open after the tap that opened it; the next tap gives the focus to the scan box', async () => {
            openShift();
            mount();
            await tapOpen();
            expect(isOpen()).toBe(true);
            expect(document.activeElement).toBe(el('register-actions'));
            await tapOpen();
            expect(isOpen()).toBe(false);
            expect(document.activeElement).toBe(input());
        });

        it('Escape closes only the menu', async () => {
            openShift();
            mount();
            await tapOpen();
            await press('Escape');
            expect(isOpen()).toBe(false);
            expect(document.activeElement).toBe(el('register-actions'));
        });

        /** Taps the disabled Park Ticket: the browser drops the focus. */
        async function tapDisabledPark() {
            expect(el('park-ticket')!.disabled).toBe(true);
            (document.activeElement as HTMLElement).blur();
            await flush();
            expect(document.activeElement).toBe(document.body);
            expect(isOpen()).toBe(true);
        }
        /** Safari: the tapped button gets no focus, the scan box keeps it. */
        async function tapWithoutFocus() {
            await vi.advanceTimersByTimeAsync(10);
            input().focus();
            el('register-actions')!.dispatchEvent(
                new MouseEvent('click', { bubbles: true, detail: 1 }),
            );
            await flush();
            expect(isOpen()).toBe(true);
        }

        it.each(['a disabled item tapped', 'the focus in the scan box'])(
            'a scan and Escape close it with %s',
            async (how) => {
                openShift();
                mount();
                const start = how.startsWith('a disabled')
                    ? async () => {
                          await tapOpen();
                          await tapDisabledPark();
                      }
                    : tapWithoutFocus;
                await start();
                await press('4');
                expect(isOpen()).toBe(false);
                expect(document.activeElement).toBe(input());

                input().value = 'mil';
                input().dispatchEvent(new Event('input'));
                await start();
                expect((await press('Escape')).defaultPrevented).toBe(true);
                expect(isOpen()).toBe(false);
                expect(input().value).toBe('mil');
            },
        );

        it('an item runs its action; the dialog closed, the scan box has the focus', async () => {
            openShift();
            withTicket();
            mount();
            const shift = useShiftStore();
            await tapOpen();
            await clickButton(el('cash-drop')!);
            expect(isOpen()).toBe(false);
            expect(shift.drawerAction).toBe(DrawerMovementType.CASH_DROP);
            await tapOpen();
            await clickButton(el('end-shift')!);
            expect(shift.shiftOutOpen).toBe(true);
            await tapOpen();
            await clickButton(el('park-ticket')!);
            expect(dialog('Label or customer note')).not.toBeNull();
            await press('Escape');
            expect(anyModalOpen.value).toBe(false);
            expect(document.activeElement).toBe(input());
        });

        it('the Alt keys work with the menu open, and close it', async () => {
            openShift();
            withTicket();
            mount();
            await tapOpen();
            await alt('R');
            expect(isOpen()).toBe(false);
            expect(anyModalOpen.value).toBe(true);
        });

        it.each(['button', 'item'])(
            'a scanned digit leaves the open menu for the scan box (focus on the %s)',
            async (where) => {
                openShift();
                withTicket();
                mount();
                await tapOpen();
                if (where === 'item') await press('ArrowUp');
                expect(document.activeElement).toBe(
                    el(where === 'item' ? 'end-shift' : 'register-actions'),
                );
                await press('4');
                expect(document.activeElement).toBe(input());
                expect(isOpen()).toBe(false);
            },
        );
    });
});

describe('Sell matches dialog (#572)', () => {
    beforeEach(() => {
        vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
    });

    /** Keys `text` into the focused field `gap` ms apart, then Enter. */
    async function wedgeInto(el: HTMLInputElement, text: string, gap = 20) {
        for (const k of text) {
            el.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: k,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            el.value += k;
            el.dispatchEvent(new Event('input'));
            await vi.advanceTimersByTimeAsync(gap);
        }
        const enter = new KeyboardEvent('keydown', {
            key: 'Enter',
            bubbles: true,
            cancelable: true,
        });
        el.dispatchEvent(enter);
        if (!enter.defaultPrevented && el === input()) await pressEnter();
        await flush();
    }

    it('waits longer than a scanner key gap', () => {
        expect(MATCHES_DELAY_MS).toBeGreaterThan(SCAN_KEY_INTERVAL_MS);
    });

    it('says so under the box when a pause in typing finds nothing', async () => {
        serve((name) => Promise.resolve(name === 'mi' ? [MILK] : []));
        mount();
        input().focus();
        input().value = '123';
        input().dispatchEvent(new Event('input'));
        await vi.advanceTimersByTimeAsync(MATCHES_DELAY_MS - 1);
        await flush();
        expect(document.querySelector('[data-testid="no-match"]')).toBeNull();
        await vi.advanceTimersByTimeAsync(1);
        await flush();
        expect(matchesOpen()).toBe(false);
        const note = document.querySelector('[data-testid="no-match"]');
        expect(note?.textContent).toContain('No products match "123"');
        expect(note?.closest('[role="status"]')).not.toBeNull();

        input().value = 'mi';
        input().dispatchEvent(new Event('input'));
        await flush();
        expect(document.querySelector('[data-testid="no-match"]')).toBeNull();
    });

    it('Escape clears a scan box whose text matches nothing (#645)', async () => {
        serve(() => Promise.resolve([]));
        mount();
        input().focus();
        input().value = '123';
        input().dispatchEvent(new Event('input'));
        await vi.advanceTimersByTimeAsync(MATCHES_DELAY_MS);
        await flush();
        expect(
            document.querySelector('[data-testid="no-match"]'),
        ).not.toBeNull();

        const esc = new KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
        });
        input().dispatchEvent(esc);
        await flush();
        expect(esc.defaultPrevented).toBe(true);
        expect(input().value).toBe('');
        expect(document.activeElement).toBe(input());
        expect(document.querySelector('[data-testid="no-match"]')).toBeNull();

        // An empty box leaves Escape alone.
        const again = new KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
        });
        input().dispatchEvent(again);
        expect(again.defaultPrevented).toBe(false);
    });

    it('Escape before the matches open: a late answer opens nothing (#645)', async () => {
        let answer: (rows: unknown[]) => void = () => {};
        serve(
            () =>
                new Promise((resolve) => {
                    answer = resolve as (rows: unknown[]) => void;
                }),
        );
        mount();
        input().focus();
        input().value = 'mi';
        input().dispatchEvent(new Event('input'));
        await vi.advanceTimersByTimeAsync(MATCHES_DELAY_MS - 50);
        input().dispatchEvent(
            new KeyboardEvent('keydown', {
                key: 'Escape',
                bubbles: true,
                cancelable: true,
            }),
        );
        await flush();
        expect(input().value).toBe('');
        answer([MILK]);
        await vi.advanceTimersByTimeAsync(MATCHES_DELAY_MS);
        await flush();
        expect(matchesOpen()).toBe(false);
        expect(input().value).toBe('');
    });

    it('Escape mid-IME composition leaves the scan box alone (#645)', async () => {
        serve(() => Promise.resolve([]));
        mount();
        input().focus();
        input().value = 'ka';
        input().dispatchEvent(new Event('input'));
        await flush();
        const esc = new KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
            isComposing: true,
        });
        input().dispatchEvent(esc);
        await flush();
        expect(esc.defaultPrevented).toBe(false);
        expect(input().value).toBe('ka');
    });

    it('hides the no-match note while the ticket is locked', async () => {
        serve(() => Promise.resolve([]));
        mount();
        input().focus();
        input().value = '123';
        input().dispatchEvent(new Event('input'));
        await vi.advanceTimersByTimeAsync(MATCHES_DELAY_MS);
        await flush();
        expect(
            document.querySelector('[data-testid="no-match"]'),
        ).not.toBeNull();
        useCartStore().lock();
        await flush();
        expect(document.querySelector('[data-testid="no-match"]')).toBeNull();
    });

    it('a typed Enter while the early search is in flight acts as Enter only', async () => {
        let answer: (rows: unknown[]) => void = () => {};
        serve(
            () =>
                new Promise<unknown[]>((resolve) => {
                    answer = resolve;
                }),
        );
        mount();
        input().focus();
        input().value = 'zz';
        input().dispatchEvent(new Event('input'));
        await vi.advanceTimersByTimeAsync(MATCHES_PREFETCH_MS + 20);
        await pressEnter();
        answer([]);
        await vi.advanceTimersByTimeAsync(MATCHES_DELAY_MS * 2);
        await flush();
        expect(matchesOpen()).toBe(false);
        expect(document.querySelector('[data-testid="no-match"]')).toBeNull();
        expect(text('scan-alert')).toContain('No item matching');
    });

    it('closes when its field is emptied, focusing the scan box', async () => {
        serve(() => Promise.resolve([MILK, MINTS]));
        mount();
        input().focus();
        await type('mi');
        expect(matchesOpen()).toBe(true);
        const field = matchesField()!;
        field.value = '';
        field.dispatchEvent(new Event('input'));
        await flush();
        expect(matchesOpen()).toBe(false);
        expect(input().value).toBe('');
        expect(document.activeElement).toBe(input());
    });

    it('starts the search before the dialog may open', async () => {
        expect(MATCHES_PREFETCH_MS).toBeLessThan(MATCHES_DELAY_MS);
        const asked: string[] = [];
        serve((name) => {
            asked.push(name);
            return Promise.resolve([MILK, MINTS]);
        });
        mount();
        input().focus();
        input().value = 'mi';
        input().dispatchEvent(new Event('input'));
        await vi.advanceTimersByTimeAsync(MATCHES_PREFETCH_MS);
        await flush();
        expect(asked).toEqual(['mi']);
        expect(matchesOpen()).toBe(false);
        await vi.advanceTimersByTimeAsync(
            MATCHES_DELAY_MS - MATCHES_PREFETCH_MS,
        );
        await flush();
        expect(matchesOpen()).toBe(true);
        expect(asked).toEqual(['mi']);
    });

    it('opens after a pause in typing, with the text in its focused field', async () => {
        serve(() => Promise.resolve([MILK, MINTS]));
        mount();
        input().focus();
        input().value = 'mi';
        input().dispatchEvent(new Event('input'));
        await vi.advanceTimersByTimeAsync(MATCHES_DELAY_MS - 1);
        await flush();
        expect(matchesOpen()).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        await flush();

        expect(matchesOpen()).toBe(true);
        const field = matchesField()!;
        expect(document.activeElement).toBe(field);
        expect(field.value).toBe('mi');
        expect(field.selectionStart).toBe(2);
        expect(field.selectionEnd).toBe(2);
    });

    it('refines as the field is typed in, then a pick closes it and focuses the quantity', async () => {
        serve((name) =>
            Promise.resolve(name === 'mil' ? [MILK] : [MILK, MINTS]),
        );
        mount();
        await type('mi');
        const field = matchesField()!;
        field.value = 'mil';
        field.dispatchEvent(new Event('input'));
        await vi.advanceTimersByTimeAsync(MATCHES_DELAY_MS);
        await flush();
        expect(
            document.querySelectorAll('[data-testid="search-match"]'),
        ).toHaveLength(1);

        await clickButton(
            document.querySelector<HTMLElement>(
                '[data-testid="search-match"]',
            )!,
        );
        await flush();
        expect(cartNames()).toEqual(['1x milk']);
        expect(matchesOpen()).toBe(false);
        expect(document.activeElement).toBe(qtyInputs()[0]);
        expect(input().value).toBe('');
    });

    it('Enter in the field adds a single name match', async () => {
        serve(() => Promise.resolve([MILK]));
        mount();
        await type('milk');
        expect(document.activeElement).toBe(matchesField());
        await keyOnFocus('Enter');
        expect(cartNames()).toEqual(['1x milk']);
        expect(matchesOpen()).toBe(false);
        expect(document.activeElement).toBe(qtyInputs()[0]);
    });

    it('stays shut when the focus left the box before the answer (F4, a line click)', async () => {
        withMilkOnTicket();
        let resolve!: (m: unknown) => void;
        serve(() => new Promise((r) => (resolve = r)));
        mount();
        input().focus();
        input().value = 'mi';
        input().dispatchEvent(new Event('input'));
        await vi.advanceTimersByTimeAsync(MATCHES_DELAY_MS);
        await press('F4');
        expect(document.activeElement).toBe(qtyInputs()[0]);
        resolve([MILK, MINTS]);
        await flush();
        expect(matchesOpen()).toBe(false);

        // A line click while the search waits keeps it shut too.
        input().focus();
        input().value = 'min';
        input().dispatchEvent(new Event('input'));
        await vi.advanceTimersByTimeAsync(MATCHES_DELAY_MS);
        await clickLine(0);
        resolve([MILK, MINTS]);
        await flush();
        expect(matchesOpen()).toBe(false);
    });

    it('does not open under another modal or the tender sheet', async () => {
        withMilkOnTicket();
        let resolve!: (m: unknown) => void;
        serve(() => new Promise((r) => (resolve = r)));
        mount();
        input().focus();
        input().value = 'mi';
        input().dispatchEvent(new Event('input'));
        await vi.advanceTimersByTimeAsync(MATCHES_DELAY_MS);
        // Tender & Charge opens over the register meanwhile.
        await press('F9');
        expect(dialog('Complete Payment')).not.toBeNull();
        resolve([MILK, MINTS]);
        await flush();
        expect(dialog('Matching Items')).toBeNull();
    });

    it('a late answer for older text does not open it', async () => {
        const pending: Record<string, (m: unknown[]) => void> = {};
        serve((name) => new Promise((r) => (pending[name] = r)));
        mount();
        input().focus();
        input().value = 'mi';
        input().dispatchEvent(new Event('input'));
        await vi.advanceTimersByTimeAsync(MATCHES_DELAY_MS);
        input().value = 'milk';
        input().dispatchEvent(new Event('input'));
        pending.mi([MILK, MINTS]);
        await flush();
        expect(matchesOpen()).toBe(false);
    });

    it('F4 closes it first, then focuses the line quantity', async () => {
        withMilkOnTicket();
        serve(() => Promise.resolve([MILK, MINTS]));
        mount();
        await type('mi');
        expect(matchesOpen()).toBe(true);
        await press('F4');
        await flush();
        expect(matchesOpen()).toBe(false);
        expect(document.activeElement).toBe(qtyInputs()[0]);
        expect(input().value).toBe('');
    });

    it('F8 closes it first, then opens the discount', async () => {
        withMilkOnTicket();
        serve(() => Promise.resolve([MILK, MINTS]));
        mount();
        await type('mi');
        await press('F8');
        await flush();
        expect(matchesOpen()).toBe(false);
        expect(document.querySelector('#discount-options')).not.toBeNull();
        expect(document.activeElement?.textContent?.trim()).toBe('None');
    });

    it('offers the layout its overlay: on top while open, and close() closes it', async () => {
        serve(() => Promise.resolve([MILK, MINTS]));
        mount();
        const overlay = useUIStore().registerOverlay!;
        expect(overlay.isTop()).toBe(false);
        await type('mi');
        expect(overlay.isTop()).toBe(true);
        await overlay.close();
        expect(matchesOpen()).toBe(false);
        expect(input().value).toBe('');
    });

    it('Enter in the field with several matches focuses the first', async () => {
        serve(() => Promise.resolve([MILK, MINTS]));
        mount();
        await type('mi');
        await keyOnFocus('Enter');
        expect(cartNames()).toEqual([]);
        expect(document.activeElement?.getAttribute('data-product')).toBe('p1');
    });

    it('never opens for a scanner burst, online', async () => {
        serve(() => Promise.resolve([MILK, MINTS]));
        mount();
        input().focus();
        await wedgeInto(input(), MILK.EAN);
        await vi.advanceTimersByTimeAsync(1000);
        await flush();
        expect(cartNames()).toEqual(['1x milk']);
        expect(matchesOpen()).toBe(false);
    });

    it('never opens for a scanner burst, offline (answers come at once)', async () => {
        mount();
        const offline = useOfflineStore();
        offline.setConnection(false);
        vi.spyOn(offline, 'matches').mockResolvedValue([MILK, MINTS]);
        vi.spyOn(offline, 'product').mockResolvedValue(
            PRODUCTS[MILK.EAN] as ProductView,
        );
        input().focus();
        await wedgeInto(input(), MILK.EAN);
        await vi.advanceTimersByTimeAsync(1000);
        await flush();
        expect(cartNames()).toEqual(['1x milk']);
        expect(matchesOpen()).toBe(false);
    });

    it('a scanned miss with matches keeps the code selected and opens nothing (#545)', async () => {
        serve(
            () => Promise.resolve([MILK, MINTS]),
            () => Promise.reject(new Error('down')),
        );
        mount();
        input().focus();
        await wedgeInto(input(), '4006381333931');
        await vi.advanceTimersByTimeAsync(1000);
        await flush();
        expect(matchesOpen()).toBe(false);
        expect(input().selectionStart).toBe(0);
        expect(input().selectionEnd).toBe(13);
    });

    it('a burst typed in its field closes it and is handled as a scan', async () => {
        serve(() => Promise.resolve([MILK, MINTS]));
        mount();
        await type('mi');
        const field = matchesField()!;
        await wedgeInto(field, MINTS.EAN);
        await flush();
        expect(matchesOpen()).toBe(false);
        expect(cartNames()).toEqual(['1x mints']);
        expect(get).toHaveBeenCalledWith(
            `/products/${MINTS.EAN}`,
            STOCK_LOOKUP,
        );
    });

    it('does not open while the ticket is locked', async () => {
        serve(() => Promise.resolve([MILK]));
        mount();
        useCartStore().lock();
        await type('milk');
        expect(matchesOpen()).toBe(false);
    });

    it('F9 closes it first, then opens Tender & Charge', async () => {
        withMilkOnTicket();
        serve(() => Promise.resolve([MILK, MINTS]));
        mount();
        await type('mi');
        expect(matchesOpen()).toBe(true);
        const event = await press('F9');
        await flush();
        expect(event.defaultPrevented).toBe(true);
        expect(dialog('Complete Payment')).not.toBeNull();
        await settleTransitions();
        expect(dialog('Matching Items')).toBeNull();
        expect(input().value).toBe('');
    });

    it('Alt+V closes it first, then asks to void', async () => {
        withMilkOnTicket();
        serve(() => Promise.resolve([MILK, MINTS]));
        mount();
        await type('mi');
        await press('v', { code: 'KeyV', altKey: true });
        await flush();
        expect(dialog('Void this ticket')).not.toBeNull();
        expect(input().value).toBe('');
    });
});
