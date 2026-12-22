import { afterEach, describe, expect, it, vi } from 'vitest';
import { type App, createApp, h, nextTick, ref } from 'vue';
import {
    TERMINAL_NOT_SET,
    UnitOfMeasure,
    DiscountType,
    PaymentType,
    SaleStatus,
    TenderType,
} from '@grocery-pos/contracts';
import ReceiptModal from './ReceiptModal.vue';
import BaseModal from '@/components/ui/BaseModal.vue';
import type { Receipt } from '@grocery-pos/contracts';

const RECEIPT: Receipt = {
    _id: '66f3a1b2c3d4e5f601234567',
    createdAt: '2026-09-25T00:05:00.000Z', // 8:05 AM in Manila
    status: SaleStatus.COMPLETED,
    paymentType: PaymentType.CASH,
    referenceNumber: null,
    tenders: [{ type: TenderType.CASH, amount: 10_000 }],
    amountTendered: 10_000,
    changeGiven: 500,
    cashierName: 'ana',
    items: [{ productName: 'milk', quantity: 1, amount: 9_500 }],
    subtotal: 9_500,
    discount: null,
    totalAmount: 9_500,
};

let app: App | null = null;

afterEach(() => {
    app?.unmount();
    app = null;
    document.body.innerHTML = '';
    vi.useRealTimers();
});

async function flush() {
    for (let i = 0; i < 5; i++) await nextTick();
}

/** Mounts an open receipt; returns the ref that swaps in the next sale. */
async function mount(receipt: Receipt, extra: Record<string, unknown> = {}) {
    const current = ref<Receipt>(receipt);
    const host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({
        render: () =>
            h(ReceiptModal, {
                modelValue: true,
                receipt: current.value,
                ...extra,
            }),
    });
    app.mount(host);
    await flush();
    return current;
}

function byTestId(id: string) {
    return document.querySelector(`[data-testid="${id}"]`);
}

/** ICU may put U+202F or U+00A0 before AM/PM; compare with plain spaces. */
function plain(text: string | null | undefined) {
    return (text ?? '').replace(/\s+/g, ' ');
}

function dialogText() {
    return document.querySelector('[role="dialog"]')?.textContent ?? '';
}

describe('ReceiptModal (issue #24)', () => {
    it("shows each sale's own server time in the store timezone", async () => {
        // The device clock is nowhere near either sale.
        vi.useFakeTimers({ now: new Date('2030-01-01T12:00:00Z') });
        const current = await mount(RECEIPT);
        expect(plain(byTestId('receipt-date')?.textContent)).toBe(
            'Sep 25, 2026, 8:05 AM',
        );
        expect(byTestId('receipt-date')?.getAttribute('datetime')).toBe(
            RECEIPT.createdAt,
        );

        current.value = {
            ...RECEIPT,
            _id: '66f3a1b2c3d4e5f601234568',
            createdAt: '2026-09-25T13:47:00.000Z', // 9:47 PM in Manila
        };
        await flush();
        expect(plain(byTestId('receipt-date')?.textContent)).toBe(
            'Sep 25, 2026, 9:47 PM',
        );
    });

    it('says on the paper that it is not an official receipt (#328)', async () => {
        await mount(RECEIPT);
        const line = document.querySelector(
            '[data-testid="receipt-paper"] [data-testid="not-official-receipt"]',
        );
        expect(line?.textContent?.trim()).toBe(
            'This is not an official receipt.',
        );
        expect(
            document
                .querySelector(
                    '[data-testid="receipt-paper"] [data-testid="non-vat-notice"]',
                )
                ?.textContent?.trim(),
        ).toBe(
            'Totals are non-VAT; this app computes no tax. VAT, SC/PWD discounts and BIR receipts are handled outside this app.',
        );
    });

    it('shows the sale number and the full id', async () => {
        await mount(RECEIPT);
        expect(byTestId('receipt-sale-number')?.textContent).toBe(
            'Sale #01234567',
        );
        expect(byTestId('receipt-sale-id')?.textContent).toContain(RECEIPT._id);
    });

    it('shows ₱0.00 change on exact cash', async () => {
        await mount({ ...RECEIPT, amountTendered: 9_500, changeGiven: 0 });
        expect(byTestId('receipt-change')?.textContent).toContain('₱0.00');
    });

    it('has no Change line on a GCash-only sale', async () => {
        await mount({
            ...RECEIPT,
            paymentType: PaymentType.GCASH,
            referenceNumber: '1234567890123',
            tenders: [{ type: TenderType.GCASH, amount: 9_500 }],
            amountTendered: 9_500,
            changeGiven: 0,
        });
        expect(byTestId('receipt-change')).toBeNull();
    });

    it('labels the discount "Discount" with the server amount and total', async () => {
        await mount({
            ...RECEIPT,
            subtotal: 10_000,
            discount: {
                type: DiscountType.PERCENT,
                value: 10,
                reason: 'loyal customer',
                amount: 1_000,
            },
            totalAmount: 9_000,
        });
        const text = dialogText();
        expect(text).toContain('Discount (10%):');
        expect(text).toContain('-₱10.00');
        expect(text).toContain('₱90.00');
        expect(text).not.toMatch(/Savings|Order Discount/);
    });

    it('has no sales tax line and no Print button', async () => {
        await mount(RECEIPT);
        // The non-VAT notice (#418) says "computes no tax"; nothing else may.
        document.querySelector('[data-testid="non-vat-notice"]')?.remove();
        expect(dialogText()).not.toMatch(/tax/i);
        const buttons = [...document.querySelectorAll('button')].map((b) =>
            b.textContent?.trim(),
        );
        expect(buttons).not.toContain('Print');
        expect(buttons).toContain('Next Sale');
    });

    it('shows no made-up store details, but the terminal and cashier', async () => {
        await mount(RECEIPT);
        const text = dialogText();
        expect(text).not.toContain('Store #');
        expect(text).not.toContain('(415)');
        expect(text).not.toMatch(/return policy/i);
        // No saved label: "Not set", never a made-up "Lane #1".
        expect(byTestId('receipt-terminal')?.textContent).toBe(
            TERMINAL_NOT_SET,
        );
        expect(text).toContain('Cashier: ana');
    });
});

it('renders the snapshotted weight and price per kg without treating grams as item count', async () => {
    await mount({
        ...RECEIPT,
        items: [
            {
                productName: 'rice',
                quantity: 450,
                unit: UnitOfMeasure.KG,
                unitPrice: 18000,
                amount: 8100,
            },
        ],
        subtotal: 8100,
        totalAmount: 8100,
    });
    const text = plain(dialogText());
    expect(text).toContain('0.450 kg');
    expect(text).toContain('₱180.00/kg');
    expect(text).toContain('₱81.00');
    expect(text).toContain('Subtotal (1 Item)');
});

describe('ReceiptModal review mode (#417)', () => {
    it('is titled Sale summary, closes with Close and takes no scan', async () => {
        const onScan = vi.fn();
        await mount(RECEIPT, {
            review: true,
            offlineNumber: 'BEC8A876',
            onScan,
        });
        expect(dialogText()).toContain('Sale summary');
        expect(dialogText()).not.toContain('Transaction Complete');
        expect(dialogText()).not.toContain('Next Sale');
        expect(byTestId('receipt-offline-number')?.textContent).toContain(
            'Offline #BEC8A876',
        );
        for (const key of ['1', '2', 'Enter'])
            document.dispatchEvent(new KeyboardEvent('keydown', { key }));
        expect(onScan).not.toHaveBeenCalled();
        expect(byTestId('receipt-close')).not.toBeNull();
    });
});

describe('ReceiptModal keys (#640 review)', () => {
    async function mountWith(onTop = ref(false)) {
        const events: string[] = [];
        const host = document.createElement('div');
        document.body.appendChild(host);
        app = createApp(() => [
            h(ReceiptModal, {
                modelValue: true,
                receipt: RECEIPT,
                'onNew-sale': () => events.push('new-sale'),
                onScan: (code: string) => events.push(`scan:${code}`),
            }),
            h(BaseModal, { modelValue: onTop.value, title: 'On top' }, () =>
                h('button', { type: 'button' }, 'Inner'),
            ),
        ]);
        app.mount(host);
        await flush();
        return events;
    }

    function key(name: string, init: KeyboardEventInit = {}) {
        const event = new KeyboardEvent('keydown', {
            key: name,
            bubbles: true,
            cancelable: true,
            ...init,
        });
        (document.activeElement ?? document.body).dispatchEvent(event);
        return event;
    }

    it('ignores Enter and arrows while another modal is on top', async () => {
        vi.useFakeTimers();
        const onTop = ref(false);
        const events = await mountWith(onTop);
        onTop.value = true;
        await flush();
        vi.advanceTimersByTime(500);
        const enter = key('Enter');
        const down = key('ArrowDown');
        expect(enter.defaultPrevented).toBe(false);
        expect(down.defaultPrevented).toBe(false);
        expect(events).toEqual([]);
    });

    it('leaves Enter on a focused button to that button', async () => {
        vi.useFakeTimers();
        const events = await mountWith();
        vi.advanceTimersByTime(500);
        const next = [...document.querySelectorAll('button')].find((b) =>
            b.textContent?.includes('Next Sale'),
        )!;
        next.focus();
        const enter = key('Enter');
        expect(enter.defaultPrevented).toBe(false);
        expect(events).toEqual([]);
    });

    it('ignores a repeated Enter', async () => {
        vi.useFakeTimers();
        const events = await mountWith();
        vi.advanceTimersByTime(500);
        key('Enter', { repeat: true });
        expect(events).toEqual([]);
        key('Enter');
        expect(events).toEqual(['new-sale']);
    });

    it('still scans a burst whose Enter comes after the guard', async () => {
        vi.useFakeTimers();
        const events = await mountWith();
        for (const d of '4800016644290') key(d);
        vi.advanceTimersByTime(400);
        key('Enter');
        expect(events).toEqual(['scan:4800016644290']);
    });
});
