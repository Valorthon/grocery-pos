import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, getActivePinia, setActivePinia } from 'pinia';
import { DiscountType } from '@grocery-pos/contracts';
import {
    CART_STORAGE_VERSION,
    TICKET_AMOUNT_MAX,
    cartStorageKey,
    lineKey,
    parseStoredCart,
    useCartStore,
    weightMissing,
} from './cart';

const MILK = {
    product: 'p1',
    EAN: '2000000000015',
    name: 'milk',
    unitPrice: 9500,
};
const MINTS = {
    product: 'p2',
    EAN: '2000000000022',
    name: 'mints',
    unitPrice: 2500,
};
const BREAD = {
    product: 'p3',
    EAN: '2000000000039',
    name: 'bread',
    unitPrice: 6000,
};

function stored(userId: string): unknown {
    const json = localStorage.getItem(cartStorageKey(userId));
    return json === null ? null : JSON.parse(json);
}

beforeEach(() => {
    localStorage.clear();
    setActivePinia(createPinia());
});

// Each store listens for other tabs' storage events: stop them between tests.
afterEach(() => {
    useCartStore(getActivePinia()).$dispose();
});

describe('cart subtotal', () => {
    it('is an exact integer number of centavos', () => {
        const cart = useCartStore();

        cart.add(
            { product: 'p1', EAN: '1', name: 'bread', unitPrice: 1999 },
            3,
        );
        cart.add({ product: 'p2', EAN: '2', name: 'milk', unitPrice: 10 }, 7);

        // As pesos in doubles, the ₱0.10 x 7 line alone is 0.7000000000000001.
        expect(cart.subtotal).toBe(6067);
    });
});

describe('cart setQuantity (#23)', () => {
    it('sets a whole number of at least 1', () => {
        const cart = useCartStore();
        cart.add(MILK);
        expect(cart.setQuantity('p1', 12)).toBe(true);
        expect(cart.items[0].quantity).toBe(12);
    });

    it.each([
        ['zero', 0],
        ['a negative number', -2],
        ['a fraction', 1.5],
        ['NaN', Number.NaN],
        ['an unsafe integer', 2 ** 60],
    ])('refuses %s and keeps the line as it was', (_, quantity) => {
        const cart = useCartStore();
        cart.add(MILK, 3);
        expect(cart.setQuantity('p1', quantity)).toBe(false);
        expect(cart.items).toEqual([{ ...MILK, quantity: 3 }]);
    });

    it('does nothing for a product not on the ticket, or while locked', () => {
        const cart = useCartStore();
        cart.add(MILK);
        expect(cart.setQuantity('nope', 2)).toBe(false);
        cart.lock();
        expect(cart.setQuantity('p1', 2)).toBe(false);
        expect(cart.items[0].quantity).toBe(1);
    });

    it('never adds an invalid quantity', () => {
        const cart = useCartStore();
        cart.add(MILK, 0);
        cart.add(MILK, 1.5);
        expect(cart.items).toEqual([]);
    });
});

describe('cart remove and restore (#23)', () => {
    it('puts a removed line back at its position with its quantity', () => {
        const cart = useCartStore();
        cart.add(MILK);
        cart.add(MINTS, 4);
        cart.add(BREAD);

        const removed = cart.remove('p2')!;
        expect(removed).toEqual({ item: { ...MINTS, quantity: 4 }, index: 1 });
        expect(cart.items.map((i) => i.name)).toEqual(['milk', 'bread']);

        expect(cart.restore(removed.item, removed.index)).toBe(true);
        expect(cart.items.map((i) => `${i.quantity}x ${i.name}`)).toEqual([
            '1x milk',
            '4x mints',
            '1x bread',
        ]);
    });

    it('does not restore a product that is on the ticket again', () => {
        const cart = useCartStore();
        cart.add(MILK);
        const removed = cart.remove('p1')!;
        cart.add(MILK, 2);
        expect(cart.restore(removed.item, removed.index)).toBe(false);
        expect(cart.items).toEqual([{ ...MILK, quantity: 2 }]);
    });
});

describe('the saved basket (#23, decision 2026-09-25)', () => {
    it('is saved under the cashier and comes back for that cashier', () => {
        const cart = useCartStore();
        cart.setOwner('ana');
        cart.add(MILK, 2);
        cart.add(MINTS);
        cart.setDiscount({
            type: DiscountType.FIXED,
            value: 1500,
            reason: 'loyalty',
        });

        expect(stored('ana')).toEqual({
            version: CART_STORAGE_VERSION,
            items: [
                { ...MILK, quantity: 2 },
                { ...MINTS, quantity: 1 },
            ],
            discount: {
                type: DiscountType.FIXED,
                value: 1500,
                reason: 'loyalty',
            },
            attempt: null,
        });

        // A refresh: a new app, the same cashier.
        setActivePinia(createPinia());
        const again = useCartStore();
        again.setOwner('ana');
        expect(again.items).toEqual([
            { ...MILK, quantity: 2 },
            { ...MINTS, quantity: 1 },
        ]);
        expect(again.discount).toEqual({
            type: DiscountType.FIXED,
            value: 1500,
            reason: 'loyalty',
        });
    });

    it('is never shown to another cashier', () => {
        const cart = useCartStore();
        cart.setOwner('ana');
        cart.add(MILK);

        setActivePinia(createPinia());
        const other = useCartStore();
        other.setOwner('ben');
        expect(other.items).toEqual([]);
        expect(other.discount).toBeNull();
        // ...and ana's is left alone.
        expect(stored('ana')).not.toBeNull();
        expect(stored('ben')).toBeNull();
    });

    it('switching cashiers in the same app swaps the basket', () => {
        const cart = useCartStore();
        cart.setOwner('ana');
        cart.add(MILK);
        cart.setOwner('ben');
        expect(cart.items).toEqual([]);
        cart.add(MINTS);
        cart.setOwner('ana');
        expect(cart.items.map((i) => i.name)).toEqual(['milk']);
    });

    it('is not saved without a cashier', () => {
        const cart = useCartStore();
        cart.add(MILK);
        expect(localStorage.length).toBe(0);
    });

    it('is removed on a completed sale or a void (clear)', () => {
        const cart = useCartStore();
        cart.setOwner('ana');
        cart.add(MILK);
        cart.setDiscount({
            type: DiscountType.PERCENT,
            value: 10,
            reason: 'x',
        });
        cart.clear();
        expect(cart.items).toEqual([]);
        expect(cart.discount).toBeNull();
        expect(stored('ana')).toBeNull();
    });

    it('is removed on logout (reset), even mid-checkout', () => {
        const cart = useCartStore();
        cart.setOwner('ana');
        cart.add(MILK);
        cart.lock();
        cart.reset();
        expect(cart.items).toEqual([]);
        expect(cart.owner).toBeNull();
        expect(stored('ana')).toBeNull();
        // Nothing is saved after the reset either.
        cart.add(MINTS);
        expect(localStorage.length).toBe(0);
    });

    it('keeps the discount when the lines empty', () => {
        const cart = useCartStore();
        cart.setOwner('ana');
        cart.add(MILK);
        cart.setDiscount({ type: DiscountType.PERCENT, value: 5, reason: 'x' });
        cart.remove('p1');
        expect(stored('ana')).toMatchObject({
            items: [],
            discount: { value: 5 },
        });
    });

    describe('malformed storage', () => {
        function load(json: string) {
            localStorage.setItem(cartStorageKey('ana'), json);
            const cart = useCartStore();
            cart.setOwner('ana');
            return cart;
        }

        it.each([
            ['not JSON', '{oops'],
            [
                'another version',
                JSON.stringify({
                    version: 2,
                    items: [{ ...MILK, quantity: 1 }],
                    discount: null,
                }),
            ],
            [
                'no version',
                JSON.stringify({ items: [{ ...MILK, quantity: 1 }] }),
            ],
            ['items not a list', JSON.stringify({ version: 1, items: 'milk' })],
            ['a list', JSON.stringify([MILK])],
        ])('ignores %s and starts empty', (_, json) => {
            const cart = load(json);
            expect(cart.items).toEqual([]);
            expect(cart.discount).toBeNull();
            // The unreadable entry is dropped.
            expect(stored('ana')).toBeNull();
        });

        it('drops malformed lines and keeps the good ones', () => {
            const cart = load(
                JSON.stringify({
                    version: 1,
                    items: [
                        { ...MILK, quantity: 2 },
                        { ...MINTS, quantity: 0 },
                        { ...BREAD, unitPrice: '60' },
                        { ...BREAD, quantity: 1.5 },
                        {
                            product: 'p4',
                            name: 'no EAN',
                            unitPrice: 1,
                            quantity: 1,
                        },
                        null,
                        { ...MILK, quantity: 9 },
                        { ...MINTS, quantity: 1, extra: '<script>' },
                    ],
                    discount: null,
                }),
            );
            expect(cart.items).toEqual([
                { ...MILK, quantity: 2 },
                { ...MINTS, quantity: 1 },
            ]);
        });

        it.each([
            ['an unknown type', { type: 'BOGO', value: 5, reason: '' }],
            [
                'a percent over 100',
                { type: DiscountType.PERCENT, value: 150, reason: '' },
            ],
            [
                'a fraction',
                { type: DiscountType.FIXED, value: 1.5, reason: '' },
            ],
            [
                'a negative amount',
                { type: DiscountType.FIXED, value: -1, reason: '' },
            ],
            ['no reason', { type: DiscountType.PERCENT, value: 5 }],
            [
                'a reason too long',
                {
                    type: DiscountType.PERCENT,
                    value: 5,
                    reason: 'x'.repeat(101),
                },
            ],
        ])('drops a discount with %s', (_, discount) => {
            const cart = load(
                JSON.stringify({
                    version: 1,
                    items: [{ ...MILK, quantity: 1 }],
                    discount,
                }),
            );
            expect(cart.items).toHaveLength(1);
            expect(cart.discount).toBeNull();
        });

        it('parses nothing from null', () => {
            expect(parseStoredCart(null)).toBeNull();
        });
    });
});

describe('the saved checkout attempt (#23 review)', () => {
    const ATTEMPT = { idempotencyKey: 'key-1', ticketSignature: '{"x":1}' };

    it('is saved with the basket and comes back with it', () => {
        const cart = useCartStore();
        cart.setOwner('ana');
        cart.add(MILK);
        cart.setAttempt(ATTEMPT);
        expect(stored('ana')).toMatchObject({ attempt: ATTEMPT });

        setActivePinia(createPinia());
        const again = useCartStore();
        again.setOwner('ana');
        expect(again.attempt).toEqual(ATTEMPT);
    });

    it.each(['getItem', 'setItem'] as const)(
        'keeps the previous attempt and basket when storage %s fails',
        (operation) => {
            const cart = useCartStore();
            cart.setOwner('ana');
            cart.add(MILK);
            cart.setAttempt(ATTEMPT);
            const previous = localStorage.getItem(cartStorageKey('ana'));
            const storage = vi
                .spyOn(Storage.prototype, operation)
                .mockImplementation(() => {
                    throw new DOMException('unavailable', 'SecurityError');
                });

            expect(() =>
                cart.setAttempt({ ...ATTEMPT, idempotencyKey: 'key-2' }),
            ).toThrow('Nothing was charged');
            expect(cart.items).toEqual([{ ...MILK, quantity: 1 }]);
            expect(cart.attempt).toEqual(ATTEMPT);
            storage.mockRestore();
            expect(localStorage.getItem(cartStorageKey('ana'))).toBe(previous);
        },
    );

    it('says a reused key may already be recorded when its new claim cannot be saved (#420)', () => {
        const cart = useCartStore();
        cart.setOwner('ana');
        cart.add(MILK);
        cart.setAttempt(ATTEMPT);
        const storage = vi
            .spyOn(Storage.prototype, 'setItem')
            .mockImplementation(() => {
                throw new DOMException('unavailable', 'SecurityError');
            });
        let message = '';
        try {
            cart.setAttempt({ ...ATTEMPT, claim: 'next' });
        } catch (e) {
            message = (e as Error).message;
        }
        storage.mockRestore();
        expect(message).toContain('may already be recorded');
        expect(message).not.toContain('Nothing was charged');
        expect(cart.attempt).toEqual(ATTEMPT);
    });

    it('reads the attempt another tab saved while this one is locked (#420)', () => {
        const cart = useCartStore();
        cart.setOwner('ana');
        cart.add(MILK);
        cart.setAttempt({ ...ATTEMPT, claim: 'tab-a' });
        cart.lock();
        // Another tab resends the key; this locked tab ignores the event.
        const raw = JSON.parse(
            localStorage.getItem(cartStorageKey('ana'))!,
        ) as Record<string, unknown>;
        localStorage.setItem(
            cartStorageKey('ana'),
            JSON.stringify({ ...raw, attempt: { ...ATTEMPT, claim: 'tab-b' } }),
        );
        expect(cart.attempt?.claim).toBe('tab-a');
        expect(cart.storedAttempt()).toEqual({ ...ATTEMPT, claim: 'tab-b' });
        cart.unlock();
    });

    it('refuses an attempt without a cashier to save it for', () => {
        const cart = useCartStore();
        cart.add(MILK);
        expect(() => cart.setAttempt(ATTEMPT)).toThrow('could not be saved');
        expect(cart.attempt).toBeNull();
        expect(cart.items).toEqual([{ ...MILK, quantity: 1 }]);
    });

    it('is cleared on a sale or a void (clear) and on logout (reset)', () => {
        const cart = useCartStore();
        cart.setOwner('ana');
        cart.add(MILK);
        cart.setAttempt(ATTEMPT);
        cart.clear();
        expect(cart.attempt).toBeNull();
        expect(stored('ana')).toBeNull();

        cart.add(MILK);
        cart.setAttempt(ATTEMPT);
        cart.reset();
        expect(cart.attempt).toBeNull();
        expect(stored('ana')).toBeNull();
    });

    it('drops a malformed attempt', () => {
        localStorage.setItem(
            cartStorageKey('ana'),
            JSON.stringify({
                version: 1,
                items: [{ ...MILK, quantity: 1 }],
                discount: null,
                attempt: { idempotencyKey: 42, ticketSignature: '' },
            }),
        );
        const cart = useCartStore();
        cart.setOwner('ana');
        expect(cart.items).toHaveLength(1);
        expect(cart.attempt).toBeNull();
    });
});

describe('ticket amount cap (#23 review)', () => {
    it('refuses an add or a quantity that would take the ticket past AMOUNT_MAX', () => {
        const cart = useCartStore();
        expect(cart.add(MILK, 1)).toBe(true);
        const max = cart.maxQuantity('p1', MILK.unitPrice);
        expect(max).toBe(Math.floor(TICKET_AMOUNT_MAX / MILK.unitPrice));

        expect(cart.add(MILK, max)).toBe(false);
        expect(cart.add(MILK, max - 1)).toBe(true);
        expect(cart.items[0].quantity).toBe(max);
        expect(cart.subtotal).toBeLessThanOrEqual(TICKET_AMOUNT_MAX);

        expect(cart.add(MINTS, 1)).toBe(false);
        expect(cart.setQuantity('p1', max + 1)).toBe(false);
        expect(cart.setQuantity('p1', 2)).toBe(true);
    });

    it('refuses an unsafe quantity outright', () => {
        const cart = useCartStore();
        expect(cart.add(MILK, 1e20)).toBe(false);
        expect(cart.items).toEqual([]);
    });
});

describe('another tab (#23 review)', () => {
    function storageEvent(key: string | null, newValue: string | null) {
        return new StorageEvent('storage', { key, newValue });
    }

    it('follows another tab signing a different cashier in', () => {
        const cart = useCartStore();
        cart.setOwner('ana');
        cart.add(MILK);

        localStorage.setItem(
            'user',
            JSON.stringify({ userId: 'ben', username: 'ben', roles: [] }),
        );
        window.dispatchEvent(
            storageEvent('user', localStorage.getItem('user')),
        );

        expect(cart.owner).toBe('ben');
        expect(cart.items).toEqual([]);
        // Ana's basket is not touched, and nothing of hers goes under Ben.
        expect(stored('ana')).not.toBeNull();
        cart.add(MINTS);
        expect(stored('ben')).toMatchObject({ items: [{ product: 'p2' }] });
        expect(stored('ana')).toMatchObject({ items: [{ product: 'p1' }] });
    });

    it('stops saving when another tab signs out', () => {
        const cart = useCartStore();
        cart.setOwner('ana');
        cart.add(MILK);
        // The other tab's logout removed the user and the basket.
        localStorage.clear();
        window.dispatchEvent(storageEvent('user', null));

        expect(cart.owner).toBeNull();
        expect(cart.items).toEqual([]);
        cart.add(MINTS);
        expect(localStorage.length).toBe(0);
    });

    it('takes a sale or void in another tab without writing the old basket back', () => {
        const cart = useCartStore();
        cart.setOwner('ana');
        cart.add(MILK);
        localStorage.removeItem(cartStorageKey('ana'));

        window.dispatchEvent(storageEvent(cartStorageKey('ana'), null));

        expect(cart.items).toEqual([]);
        expect(stored('ana')).toBeNull();
    });

    it('shows the basket another tab of the same cashier saved', () => {
        const cart = useCartStore();
        cart.setOwner('ana');
        const json = JSON.stringify({
            version: 1,
            items: [{ ...MINTS, quantity: 3 }],
            discount: null,
            attempt: null,
        });
        localStorage.setItem(cartStorageKey('ana'), json);
        window.dispatchEvent(storageEvent(cartStorageKey('ana'), json));
        expect(cart.items).toEqual([{ ...MINTS, quantity: 3 }]);
    });

    it('ignores other keys, and leaves a ticket being charged alone', () => {
        const cart = useCartStore();
        cart.setOwner('ana');
        cart.add(MILK);
        window.dispatchEvent(storageEvent(cartStorageKey('ben'), null));
        expect(cart.items).toHaveLength(1);

        cart.lock();
        window.dispatchEvent(storageEvent(cartStorageKey('ana'), null));
        expect(cart.items).toHaveLength(1);
    });
});

describe('the cap on restore and on load (#23 re-review)', () => {
    it('will not put a line back past AMOUNT_MAX', () => {
        const cart = useCartStore();
        cart.add(MILK);
        cart.add(MINTS);
        const removed = cart.remove('p2')!;
        cart.setQuantity('p1', cart.maxQuantity('p1', MILK.unitPrice));
        expect(cart.restore(removed.item, removed.index)).toBe(false);
        expect(cart.items).toHaveLength(1);
    });

    it('tells the cashier once when saved lines were dropped', async () => {
        const { useUIStore } = await import('./ui');
        localStorage.setItem(
            cartStorageKey('ana'),
            JSON.stringify({
                version: 1,
                items: [
                    { ...MILK, quantity: 2 },
                    { ...MINTS, quantity: TICKET_AMOUNT_MAX },
                ],
                discount: null,
            }),
        );
        const cart = useCartStore();
        cart.setOwner('ana');
        expect(cart.items.map((i) => i.name)).toEqual(['milk']);
        expect(useUIStore().toasts.map((t) => t.lines)).toEqual([
            [
                "Some saved lines were removed: a sale can't exceed ₱10,000,000.00.",
            ],
        ]);
    });

    it('says an unreadable line was dropped, and nothing for a clean basket', async () => {
        const { useUIStore } = await import('./ui');
        localStorage.setItem(
            cartStorageKey('ana'),
            JSON.stringify({
                version: 1,
                items: [
                    { ...MILK, quantity: 0 },
                    { ...MINTS, quantity: 1 },
                ],
                discount: null,
            }),
        );
        useCartStore().setOwner('ana');
        expect(useUIStore().toasts.map((t) => t.lines)).toEqual([
            ["Some saved lines couldn't be read and were removed."],
        ]);

        useUIStore().clear();
        useCartStore().setOwner('ben');
        useCartStore().add(MILK);
        useCartStore().setOwner('ana');
        useCartStore().setOwner('ben');
        expect(useUIStore().toasts).toEqual([]);
    });
});

describe('the ticket being charged is locked (#23, #7)', () => {
    // While POST /sales is in flight the request carries this ticket. An
    // edit landing then would make the receipt, the saved basket and the
    // drawer disagree with what was charged, or let the success path
    // clear a line that was never sold.
    it('refuses every edit until unlocked', () => {
        const cart = useCartStore();
        cart.add(MILK, 2);
        cart.setDiscount({
            type: DiscountType.PERCENT,
            value: 10,
            reason: 'loyalty',
        });
        cart.lock();

        expect(cart.add(MINTS)).toBe(false);
        expect(cart.remove('p1')).toBeNull();
        expect(cart.restore({ ...BREAD, quantity: 1 }, 0)).toBe(false);
        cart.setDiscount(null);
        cart.setUnitPrices(new Map([['p1', 1]]));
        cart.clear();

        expect(cart.items).toEqual([{ ...MILK, quantity: 2 }]);
        expect(cart.subtotal).toBe(19_000);
        expect(cart.discount).toMatchObject({ value: 10 });

        cart.unlock();
        cart.clear();
        expect(cart.items).toEqual([]);
        expect(cart.discount).toBeNull();
    });

    it('reset (logout) empties even a locked ticket, so the next cashier never inherits it', () => {
        const cart = useCartStore();
        cart.add(MILK);
        cart.lock();
        cart.reset();
        expect(cart.items).toEqual([]);
        expect(cart.locked).toBe(false);
    });
});

describe('cart setUnitPrices', () => {
    it('updates only the listed lines, in centavos, and the subtotal follows', () => {
        // The server is the price authority: after it answers with current
        // prices the ticket shows those, not the ones scanned earlier.
        const cart = useCartStore();
        cart.add(MILK, 2);
        cart.add(MINTS, 1);
        cart.setUnitPrices(new Map([['p1', 9_999]]));
        expect(cart.items.map((i) => i.unitPrice)).toEqual([9_999, 2_500]);
        expect(cart.subtotal).toBe(2 * 9_999 + 2_500);
    });
});

describe('cart remove and restore edges', () => {
    it('removing a product not on the ticket changes nothing', () => {
        const cart = useCartStore();
        cart.add(MILK);
        expect(cart.remove('nope')).toBeNull();
        expect(cart.items).toHaveLength(1);
    });

    it('restores at the end when the old position is past it, and at 0 for a negative one', () => {
        const cart = useCartStore();
        cart.add(MILK);
        expect(cart.restore({ ...BREAD, quantity: 1 }, 9)).toBe(true);
        expect(cart.restore({ ...MINTS, quantity: 1 }, -3)).toBe(true);
        expect(cart.items.map((i) => i.product)).toEqual(['p2', 'p1', 'p3']);
    });
});

describe('measured cart minor units (#36)', () => {
    it('rounds per-kg prices exactly while persisting unit and minor quantity', () => {
        const cart = useCartStore();
        cart.setOwner('weighed-cashier');
        const rice = {
            product: 'rice',
            EAN: '1',
            name: 'rice',
            unitPrice: 18000,
            unit: 'KG' as import('@grocery-pos/contracts').UnitOfMeasure,
        };
        expect(cart.add(rice, 450)).toBe(true);
        expect(cart.subtotal).toBe(8100);
        expect(cart.totalUnits).toBe(1);
        const parsed = parseStoredCart(
            localStorage.getItem(cartStorageKey('weighed-cashier')),
        );
        expect(parsed?.items[0]).toMatchObject({ quantity: 450, unit: 'KG' });
        expect(cart.setQuantity('rice', 1250)).toBe(true);
        expect(cart.subtotal).toBe(22500);
        expect(cart.maxQuantity('rice', 18000)).toBeGreaterThan(1000);
        const parked = cart.park('weighed ticket', 'shift');
        expect(parked).toBeDefined();
        expect(cart.parked[0].items[0]).toMatchObject({
            quantity: 1250,
            unit: 'KG',
        });
    });
    it('restores legacy piece baskets without changing their quantities or idempotency keys', () => {
        localStorage.setItem(
            cartStorageKey('legacy'),
            JSON.stringify({
                version: CART_STORAGE_VERSION,
                items: [{ ...MILK, quantity: 3 }],
                discount: null,
                attempt: null,
            }),
        );
        const cart = useCartStore();
        cart.setOwner('legacy');
        expect(cart.items[0]).toEqual({ ...MILK, quantity: 3 });
        expect(cart.subtotal).toBe(28500);
    });
});

describe('weighed lines, one per piece (#547)', () => {
    const KG = 'KG' as import('@grocery-pos/contracts').UnitOfMeasure;
    const RICE = {
        product: 'rice',
        EAN: '1',
        name: 'RICE',
        unitPrice: 18000,
        unit: KG,
    };

    it('adds a new line per piece, waiting for its weight', () => {
        const cart = useCartStore();
        const a = cart.addWeighed(RICE)!;
        const b = cart.addWeighed(RICE)!;
        expect(a).not.toBe(b);
        expect(cart.items.map((i) => i.quantity)).toEqual([0, 0]);
        expect(weightMissing(cart.items[0])).toBe(true);
        expect(cart.setQuantity(a, 500)).toBe(true);
        expect(cart.setQuantity(b, 450)).toBe(true);
        expect(cart.subtotal).toBe(9000 + 8100);
        expect(cart.totalUnits).toBe(2);
        expect(lineKey(cart.items[1])).toBe(b);
        const removed = cart.remove(a)!;
        expect(cart.items).toHaveLength(1);
        expect(cart.restore(removed.item, removed.index)).toBe(true);
        expect(cart.items.map((i) => i.quantity)).toEqual([500, 450]);
    });

    it('restores a line still without its weight after a reload', () => {
        const cart = useCartStore();
        cart.setOwner('weigher');
        cart.addWeighed(RICE);
        cart.setQuantity(cart.addWeighed(RICE)!, 300);
        const parsed = parseStoredCart(
            localStorage.getItem(cartStorageKey('weigher')),
        )!;
        expect(parsed.dropped.unreadable).toBe(0);
        expect(parsed.items.map((i) => i.quantity)).toEqual([0, 300]);
        expect(parsed.items.map(lineKey)).toEqual(cart.items.map(lineKey));
    });

    it('never reads a zero quantity on a piece line', () => {
        const parsed = parseStoredCart(
            JSON.stringify({
                version: CART_STORAGE_VERSION,
                items: [{ ...MILK, line: 'x', quantity: 0 }],
                discount: null,
                attempt: null,
            }),
        )!;
        expect(parsed.items).toHaveLength(0);
        expect(parsed.dropped.unreadable).toBe(1);
    });

    it('parks only weighed tickets, pieces kept apart', () => {
        const cart = useCartStore();
        cart.setOwner('weigher');
        const a = cart.addWeighed(RICE)!;
        expect(() => cart.park('', 'shift')).toThrow(
            'Enter the weight for RICE first',
        );
        expect(cart.parked).toHaveLength(0);
        cart.setQuantity(a, 480);
        cart.setQuantity(cart.addWeighed(RICE)!, 520);
        cart.park('', 'shift');
        expect(cart.parked[0].items.map((i) => i.quantity)).toEqual([480, 520]);
        const reread = parseStoredCart(
            localStorage.getItem(cartStorageKey('weigher')),
        )!;
        expect(reread.parked[0].items.map((i) => i.quantity)).toEqual([
            480, 520,
        ]);
    });
});
