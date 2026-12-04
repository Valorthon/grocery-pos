import { describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import {
    DrawerMovementType,
    ShiftStatus,
    UnitOfMeasure,
} from '@grocery-pos/contracts';
import { useCartStore } from '@/stores/cart';
import { useShiftStore } from '@/stores/shift';
import { createCheckoutAttempt } from '@/components/User/Sales/sale-submission';
import { newReceiveKey } from '@/components/User/PurchaseOrder/purchase-order';
import { resetTerminalIdForTests, terminalId } from './terminal-id';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/axios', () => ({ default: api }));

describe('UUID callers without native randomUUID', () => {
    it('preserves line prefixes, saved terminal identity, and retry keys', async () => {
        setActivePinia(createPinia());
        localStorage.clear();
        const original = Object.getOwnPropertyDescriptor(crypto, 'randomUUID');
        Object.defineProperty(crypto, 'randomUUID', {
            configurable: true,
            value: undefined,
        });
        try {
            const cart = useCartStore();
            cart.setOwner('u-ana');
            const line = cart.addWeighed({
                product: 'p1',
                EAN: '1',
                name: 'rice',
                unitPrice: 100,
                unit: UnitOfMeasure.KG,
            });
            expect(line).toMatch(/^w[0-9a-z]+-\d+-[0-9a-f]{8}$/);
            cart.setQuantity(line!, 1000);
            expect(cart.park('rice', 's1')).toMatch(/^[0-9a-f-]{36}$/);
            const ticket = { sellDetails: [{ product: 'p1', quantity: 1000 }] };
            const attempt = createCheckoutAttempt();
            expect(attempt.claim(ticket).key).toBe(attempt.claim(ticket).key);
            expect(newReceiveKey()).toMatch(/^po-[0-9a-f-]{36}$/);
            resetTerminalIdForTests();
            const id = terminalId();
            resetTerminalIdForTests();
            expect(terminalId()).toBe(id);

            const shift = useShiftStore();
            const active = {
                _id: 's1',
                status: ShiftStatus.OPEN,
                cashierName: 'ana',
                terminal: 'Lane 1',
                openedAt: '2026-12-04T00:00:00Z',
                openingFloat: 0,
                movements: [],
                onThisTerminal: true,
            };
            shift.activeShift = active;
            api.post
                .mockRejectedValueOnce(new Error('lost answer'))
                .mockResolvedValueOnce({ data: active });
            await expect(
                shift.recordDrawer(DrawerMovementType.CASH_IN, 100, 'float'),
            ).rejects.toThrow('lost answer');
            await shift.recordDrawer(DrawerMovementType.CASH_IN, 100, 'float');
            expect(api.post.mock.calls[0]?.[1]).toEqual(
                api.post.mock.calls[1]?.[1],
            );
            expect(api.post.mock.calls[0]?.[1]).toHaveProperty(
                'idempotencyKey',
                expect.stringMatching(/^[0-9a-f-]{36}$/),
            );
        } finally {
            if (original) Object.defineProperty(crypto, 'randomUUID', original);
            else Reflect.deleteProperty(crypto, 'randomUUID');
            resetTerminalIdForTests();
            localStorage.clear();
        }
    });
});
