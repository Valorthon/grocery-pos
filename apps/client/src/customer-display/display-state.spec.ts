import { describe, expect, it } from 'vitest';
import {
    CUSTOMER_DISPLAY_LINES_MAX,
    PaymentType,
    type Receipt,
    SaleStatus,
    TenderType,
    UnitOfMeasure,
} from '@grocery-pos/contracts';
import type { CartItem } from '@/stores/cart';
import { basketState, gcashState, paidState } from './display-state';

/** Fields a later change might add to the cart or the receipt. */
const PRIVATE = {
    unitCost: 1,
    lastCost: 1,
    stock: 3,
    approvalToken: 'PRIVATE',
    idempotencyKey: 'PRIVATE',
    requestHash: 'PRIVATE',
    pin: 'PRIVATE',
    approvedBy: 'PRIVATE',
};
const milk: CartItem = {
    ...PRIVATE,
    product: 'PRIVATE',
    EAN: 'PRIVATE',
    name: 'MILK',
    unitPrice: 9500,
    quantity: 2,
};
const rice: CartItem = {
    ...milk,
    line: 'PRIVATE',
    name: 'RICE',
    unitPrice: 18000,
    unit: UnitOfMeasure.KG,
    quantity: 450,
};
const receipt: Receipt = {
    ...PRIVATE,
    _id: 'PRIVATE',
    createdAt: 'PRIVATE',
    status: SaleStatus.COMPLETED,
    paymentType: PaymentType.SPLIT,
    referenceNumber: 'PRIVATE',
    tenders: [
        { type: TenderType.CASH, amount: 10000 },
        { type: TenderType.GCASH, amount: 9000 },
    ],
    amountTendered: 19000,
    changeGiven: 0,
    cashierName: 'PRIVATE',
    items: [],
    subtotal: 20000,
    discount: {
        type: 'FIXED' as never,
        value: 1000,
        reason: 'PRIVATE',
        amount: 1000,
    },
    totalAmount: 19000,
};
const amounts = {
    ...PRIVATE,
    subtotal: 27100,
    discountAmount: 0,
    total: 27100,
};

/** Every key anywhere in `value`. */
function keysOf(value: unknown, keys = new Set<string>()): string[] {
    if (value && typeof value === 'object')
        for (const [key, child] of Object.entries(value)) {
            if (!Array.isArray(value)) keys.add(key);
            keysOf(child, keys);
        }
    return [...keys].sort();
}

describe('what the customer display is told (#603)', () => {
    it('sends exactly these fields of a ticket', () => {
        const state = basketState([milk, rice], 1, amounts);
        expect(state).toEqual({
            screen: 'basket',
            lines: [
                { name: 'MILK', quantity: 2, unit: 'PIECE', amount: 19000 },
                { name: 'RICE', quantity: 450, unit: 'KG', amount: 8100 },
            ],
            active: 1,
            discount: 0,
            total: 27100,
        });
        expect(keysOf(state)).toEqual(
            'active amount discount lines name quantity screen total unit'.split(
                ' ',
            ),
        );
    });

    it('sends exactly these fields of a GCash request', () => {
        const qr = { ...PRIVATE, mimeType: 'image/png', data: 'QQ==' } as const;
        const state = gcashState(500, qr);
        expect(state).toEqual({
            screen: 'gcash',
            amount: 500,
            qr: { mimeType: 'image/png', data: 'QQ==' },
        });
        expect(keysOf(state)).toEqual(
            'amount data mimeType qr screen'.split(' '),
        );
        expect(gcashState(500, null)).toMatchObject({ qr: null });
    });

    it('sends exactly these fields of a sale', () => {
        const state = paidState(receipt);
        expect(state).toEqual({
            screen: 'paid',
            total: 19000,
            cash: 10000,
            gcash: 9000,
            change: 0,
        });
        expect(keysOf(state)).toEqual(
            'cash change gcash screen total'.split(' '),
        );
        expect(JSON.stringify(state)).not.toContain('PRIVATE');
    });

    it('leaves out the tender a sale did not use', () => {
        expect(
            paidState({
                ...receipt,
                tenders: [{ type: TenderType.CASH, amount: 20000 }],
                changeGiven: 1000,
            }),
        ).toMatchObject({ cash: 20000, gcash: null, change: 1000 });
        expect(
            paidState({
                ...receipt,
                tenders: [{ type: TenderType.GCASH, amount: 19000 }],
            }),
        ).toMatchObject({ cash: null, gcash: 19000 });
    });

    it('keeps the newest lines of an impossibly long ticket', () => {
        const items = Array.from(
            { length: CUSTOMER_DISPLAY_LINES_MAX + 2 },
            (_, i) => ({ ...milk, name: `ITEM ${i}` }),
        );
        const last = basketState(items, items.length - 1, amounts);
        expect(last).toMatchObject({ active: CUSTOMER_DISPLAY_LINES_MAX - 1 });
        expect(last.screen === 'basket' && last.lines[0].name).toBe('ITEM 2');
        expect(basketState(items, 1, amounts)).toMatchObject({ active: null });
    });
});
