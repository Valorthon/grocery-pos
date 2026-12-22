import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type App, createApp, defineComponent, nextTick } from 'vue';
import { createPinia, type Pinia, setActivePinia } from 'pinia';
import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb';
import {
    type OfflineLeaseView,
    PaymentType,
    type PaymentRequest,
    Role,
    ShiftStatus,
    TenderType,
    UnitOfMeasure,
} from '@grocery-pos/contracts';
import api from '@/axios';
import {
    closeOfflineDatabase,
    pendingOffline,
    saveOfflineState,
} from '@/offline/database';
import { useCartStore } from '@/stores/cart';
import { useOfflineStore } from '@/stores/offline';
import { toSaleTicket } from '@/utils/payloads';
import { useRegisterCheckout } from './register-checkout';

/*
 * The summary's notice against the real offline store and outbox (#688).
 * Sell.workflows.spec.ts covers the register page with a mocked queue.
 */

vi.mock('@/axios', () => ({ default: { get: vi.fn(), post: vi.fn() } }));

const USER = '0123456789abcdef01234567';
const PRODUCT = '111111111111111111111111';
const KEY = 'b423583a-5cbf-4d70-ae8b-1c55e1075103';
const CASH: PaymentRequest = {
    paymentType: PaymentType.CASH,
    tenders: [{ type: TenderType.CASH, amount: 10000 }],
};

function lease(): OfflineLeaseView {
    return {
        _id: '333333333333333333333333',
        cashier: USER,
        cashierName: 'ana',
        issuedAt: new Date(Date.now() - 1000).toISOString(),
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        shift: {
            _id: '222222222222222222222222',
            status: ShiftStatus.OPEN,
            cashierName: 'ana',
            openedAt: new Date().toISOString(),
            openingFloat: 10000,
            movements: [],
            onThisTerminal: true,
        },
        serverTime: Date.now(),
    };
}

let app: App | null = null;
let pinia: Pinia;

beforeEach(async () => {
    closeOfflineDatabase();
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
    localStorage.clear();
    pinia = createPinia();
    setActivePinia(pinia);
    await saveOfflineState({
        owner: USER,
        terminalId: 'terminal',
        lease: lease(),
        products: [
            {
                _id: PRODUCT,
                EAN: '4006381333931',
                name: 'MILK',
                price: 9500,
                unit: UnitOfMeasure.PIECE,
                proof: 'server-proof',
                updatedAt: new Date().toISOString(),
            },
        ],
        cursor: null,
        suspended: false,
    });
    // The server confirms an upload with the queued receipt's figures.
    vi.mocked(api.post).mockImplementation(async (_path, data) => {
        const { idempotencyKey } = data as { idempotencyKey: string };
        const entry = (await pendingOffline()).find(
            (e) => e.request.idempotencyKey === idempotencyKey,
        )!;
        return { data: { ...entry.receipt, _id: '444444444444444444444444' } };
    });
});

afterEach(() => {
    app?.unmount();
    app = null;
    closeOfflineDatabase();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

/** The checkout of a register that is offline with one milk on its ticket. */
async function register() {
    const cart = useCartStore();
    cart.setOwner(USER);
    cart.add(
        {
            product: PRODUCT,
            EAN: '4006381333931',
            name: 'MILK',
            unitPrice: 9500,
        },
        1,
    );
    const offline = useOfflineStore();
    await offline.restore(USER, [Role.Seller]);
    offline.setConnection(false);

    let checkout!: ReturnType<typeof useRegisterCheckout>;
    app = createApp(
        defineComponent({
            setup() {
                checkout = useRegisterCheckout({
                    discount: {
                        request: { value: null },
                        preview: { value: { total: 9500 } },
                    } as never,
                    stock: { applyRefusal: vi.fn() },
                    onSold: vi.fn(),
                });
                return () => null;
            },
        }),
    );
    app.use(pinia);
    app.mount(document.createElement('div'));
    return { cart, offline, checkout };
}

/** Makes the next full outbox read fail; catalogue reads still work. */
function failNextOutboxRead() {
    const getAll = IDBObjectStore.prototype.getAll;
    let failed = false;
    vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(function (
        this: IDBObjectStore,
        ...args
    ) {
        if (this.name === 'outbox' && !failed) {
            failed = true;
            throw new Error('outbox unreadable');
        }
        return getAll.apply(this, args);
    });
    return () => failed;
}

/** The connection returns and the sale uploads: the notice goes. */
async function expectClearedBySync({
    offline,
    checkout,
}: Awaited<ReturnType<typeof register>>) {
    offline.setConnection(true);
    await offline.sync();
    await nextTick();
    expect(await pendingOffline(USER)).toEqual([]);
    expect(checkout.receiptNotice.value).toBeNull();
    expect(checkout.receipt.value).not.toBeNull();
}

describe('pending-sync notice with the real outbox (#688)', () => {
    it('shows when the outbox cannot be re-read after the sale was saved, until it syncs', async () => {
        const page = await register();
        const readFailed = failNextOutboxRead();
        await page.checkout.submitSale(CASH);
        expect(readFailed()).toBe(true);
        expect(page.checkout.receiptNotice.value).toContain(
            'pending server sync',
        );
        expect(page.offline.pending).toHaveLength(1);
        expect(page.cart.items).toEqual([]);
        await expectClearedBySync(page);
    });

    it('shows for a ticket another tab already queued, until it syncs', async () => {
        const page = await register();
        const ticket = toSaleTicket(page.cart.items, null);
        page.cart.setAttempt({
            idempotencyKey: KEY,
            ticketSignature: JSON.stringify(ticket),
        });
        const otherTab = useOfflineStore(createPinia());
        await otherTab.restore(USER, [Role.Seller]);
        await otherTab.queue(
            { ...CASH, ...ticket, idempotencyKey: KEY },
            page.cart.items,
        );
        expect(page.offline.pending).toEqual([]);

        await page.checkout.submitSale(CASH);
        expect(page.checkout.receipt.value?._id).toBe(KEY);
        expect(page.checkout.receiptNotice.value).toContain(
            'pending server sync',
        );
        expect(page.offline.pending).toHaveLength(1);
        await expectClearedBySync(page);
    });
});
