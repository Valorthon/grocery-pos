import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb';
import { createPinia, setActivePinia } from 'pinia';
import { AxiosError, AxiosHeaders } from 'axios';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import {
    ErrorCode,
    PaymentType,
    Role,
    ShiftStatus,
    TenderType,
    UnitOfMeasure,
    type OfflineLeaseView,
    type OfflineProduct,
    type SaleRequest,
} from '@grocery-pos/contracts';
import api from '@/axios';
import { SINGLE_PC_NETWORK_ERROR_MESSAGE } from '@/utils/api-error';
import {
    refreshSavedTerminalLabel,
    saveTerminalLabel,
} from '@/settings/presentation';
import {
    closeOfflineDatabase,
    pendingOffline,
    readOfflineState,
    saveOfflineState,
} from '@/offline/database';
import {
    CLOCK_REMEASURE_MS,
    PROBE_TIMEOUT_MS,
    offlineRefusalBlocks,
    useOfflineStore,
} from './offline';
import { seedLegacyOfflineDatabase } from '@/offline/testing/legacy-database';
vi.mock('@/axios', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
// jsdom's hostname is fixed at localhost; tests set this one (#623).
const host = vi.hoisted(() => ({
    env: undefined as string | undefined,
    name: 'localhost',
}));
vi.mock('@/settings/presentation', async (importOriginal) => {
    const real =
        await importOriginal<typeof import('@/settings/presentation')>();
    return {
        ...real,
        isLanTerminal: (appEnv = host.env, hostname = host.name) =>
            real.isLanTerminal(appEnv, hostname),
    };
});

const USER = '0123456789abcdef01234567';
const PRODUCT = '111111111111111111111111';
const SHIFT = '222222222222222222222222';
const LEASE = '333333333333333333333333';
const lease = (): OfflineLeaseView => ({
    _id: LEASE,
    cashier: USER,
    cashierName: 'cashier',
    issuedAt: new Date(Date.now() - 1000).toISOString(),
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    shift: {
        _id: SHIFT,
        status: ShiftStatus.OPEN,
        cashierName: 'cashier',
        openedAt: new Date().toISOString(),
        terminal: 'A',
        openingFloat: 10000,
        movements: [],
        onThisTerminal: true,
    },
    serverTime: Date.now(),
});
const product = (): OfflineProduct => ({
    _id: PRODUCT,
    EAN: '4006381333931',
    name: 'rice',
    price: 18000,
    unit: UnitOfMeasure.KG,
    proof: 'server-proof',
    updatedAt: new Date().toISOString(),
});
const body = (): SaleRequest => ({
    idempotencyKey: 'b423583a-5cbf-4d70-ae8b-1c55e1075103',
    paymentType: PaymentType.CASH,
    sellDetails: [{ product: PRODUCT, quantity: 450 }],
    tenders: [{ type: TenderType.CASH, amount: 10000 }],
});
const items = () => [
    {
        product: PRODUCT,
        EAN: '4006381333931',
        name: 'rice',
        unitPrice: 18000,
        unit: UnitOfMeasure.KG,
        quantity: 450,
    },
];
let store: ReturnType<typeof useOfflineStore>;
const acknowledged = async (path: string, data?: unknown) => {
    if (path === '/offline/lease') return { data: lease() };
    if (path === '/offline/sync' || path === '/offline/reconcile') {
        const key = (data as { idempotencyKey: string }).idempotencyKey;
        const saved = (await pendingOffline()).find(
            (e) => e.request.idempotencyKey === key,
        )!;
        return { data: { ...saved.receipt, _id: '444444444444444444444444' } };
    }
    return { data: {} };
};

function failure(status?: number, error?: ErrorCode) {
    return new AxiosError(
        'network unavailable',
        status ? 'ERR_BAD_RESPONSE' : 'ERR_NETWORK',
        undefined,
        undefined,
        status
            ? {
                  status,
                  statusText: 'Failed',
                  config: { headers: new AxiosHeaders() },
                  headers: {},
                  data: { error, message: 'Ask admin' },
              }
            : undefined,
    );
}
beforeEach(async () => {
    closeOfflineDatabase();
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    setActivePinia(createPinia());
    await saveOfflineState({
        owner: USER,
        terminalId: 'terminal',
        lease: lease(),
        products: [product()],
        cursor: null,
        suspended: false,
    });
    store = useOfflineStore();
    await store.restore(USER, [Role.Seller]);
    vi.mocked(api.get).mockResolvedValue({
        data: { products: [product()], next: null },
    });
    vi.mocked(api.post).mockImplementation(acknowledged);
});
afterEach(() => {
    closeOfflineDatabase();
    vi.unstubAllGlobals();
});
it('restores a valid private lease for offline reload and forgets only in-memory state on logout', async () => {
    expect(store.ready).toBe(true);
    store.reset();
    expect(store.owner).toBeNull();
    expect((await readOfflineState(USER))?.lease?._id).toBe(LEASE);
});
it('does not restore another cashier’s private cache', async () => {
    expect(await store.restore('another', [Role.Seller])).toBeNull();
    expect(store.state).toBeNull();
});
it('keeps queued cash private to its cashier while admins can explicitly reconcile on this terminal', async () => {
    await store.queue(body(), items());
    await store.restore('another', [Role.Seller]);
    expect(store.pending).toEqual([]);
    await store.restore('admin', [Role.Admin]);
    expect(store.pending).toHaveLength(1);
    await store.reconcileEntry(store.pending[0]!, 'Cash independently counted');
    expect(api.post).toHaveBeenCalledWith(
        '/offline/reconcile',
        expect.objectContaining({ reason: 'Cash independently counted' }),
    );
    expect(await pendingOffline()).toEqual([]);
});
it('prepares bounded catalogue pages and syncs at most one concurrent preparation', async () => {
    vi.mocked(api.get)
        .mockResolvedValueOnce({
            data: { products: [product()], next: 'cursor' },
        })
        .mockResolvedValueOnce({ data: { products: [], next: null } });
    await Promise.all([
        store.prepare(lease().shift),
        store.prepare(lease().shift),
    ]);
    expect(
        vi
            .mocked(api.post)
            .mock.calls.filter(([path]) => path === '/offline/lease'),
    ).toHaveLength(1);
    expect(store.state?.products).toHaveLength(1);
    expect(store.error).toBe('');
});
it('does not enable a terminal after another tab starts closing its shift', async () => {
    const saved = (await readOfflineState(USER))!;
    await saveOfflineState({ ...saved, suspended: true });
    await store.prepare(lease().shift);
    expect(api.post).not.toHaveBeenCalled();
});
it('preserves a usable cache when catalogue refresh loses the network', async () => {
    vi.mocked(api.get).mockRejectedValue(failure());
    await store.prepare(lease().shift);
    expect(store.offline).toBe(true);
    expect(store.ready).toBe(true);
});
it('on a LAN terminal, a lease request with no answer names the rejoin (#623)', async () => {
    host.env = 'single-pc';
    host.name = '192.168.1.8';
    try {
        vi.mocked(api.post).mockRejectedValue(failure());
        await store.prepare(lease().shift);
        expect(store.error).toBe(SINGLE_PC_NETWORK_ERROR_MESSAGE);
    } finally {
        host.env = undefined;
        host.name = 'localhost';
    }
});
it('reports a server refusal without falsely claiming the network is offline', async () => {
    vi.mocked(api.post).mockRejectedValue(failure(409));
    await store.prepare(lease().shift);
    expect(store.connected).toBe(true);
    expect(store.error).toContain('Ask admin');
});
it('creates and persists terminal identity before starting an interruptible lease request', async () => {
    await store.restore('new-cashier', [Role.Seller]);
    vi.mocked(api.post).mockImplementation(async () => {
        expect(
            (await readOfflineState('new-cashier'))?.terminalId,
        ).toBeTruthy();
        throw failure();
    });
    await store.prepare(lease().shift);
});
it('uses online product lookup while connected and cached lookup after a network failure', async () => {
    vi.mocked(api.get).mockResolvedValueOnce({
        data: { ...product(), price: 20000 },
    });
    expect((await store.product(product().EAN)).price).toBe(20000);
    vi.mocked(api.get).mockRejectedValueOnce(failure());
    expect((await store.product(product().EAN)).price).toBe(18000);
    expect(store.offline).toBe(true);
});
it('does not hide online 404s as offline success', async () => {
    vi.mocked(api.get).mockRejectedValue(failure(404));
    await expect(store.product(product().EAN)).rejects.toBeInstanceOf(
        AxiosError,
    );
    expect(store.connected).toBe(true);
});
it('searches cached names and barcodes without a request when offline', async () => {
    store.setConnection(false);
    expect(await store.matches('RICE')).toEqual([
        expect.objectContaining({ product: PRODUCT }),
    ]);
    expect(await store.matches('4006')).toHaveLength(1);
    expect(await store.matches('missing')).toEqual([]);
    expect(api.get).not.toHaveBeenCalled();
});
it('falls back to catalogue search after network failure but propagates HTTP errors', async () => {
    vi.mocked(api.get).mockRejectedValueOnce(failure());
    expect(await store.matches('rice')).toHaveLength(1);
    store.setConnection(true);
    vi.mocked(api.get).mockRejectedValueOnce(failure(403));
    await expect(store.matches('rice')).rejects.toBeInstanceOf(AxiosError);
});
it('explains unavailable or expired offline catalogue before collecting cash', async () => {
    store.setConnection(false);
    await expect(store.product('unknown')).rejects.toThrow(
        'not in the offline',
    );
    store.state!.lease!.expiresAt = new Date(0).toISOString();
    await expect(store.product(product().EAN)).rejects.toThrow('expired');
    expect(await store.matches('rice')).toEqual([]);
});
it('durably queues a weighed receipt before clearing the basket and replays the same local key', async () => {
    const receipt = await store.queue(body(), items());
    expect(receipt).toMatchObject({
        totalAmount: 8100,
        amountTendered: 10000,
        changeGiven: 1900,
        items: [{ unit: UnitOfMeasure.KG, quantity: 450 }],
    });
    expect(await store.hasQueued(body().idempotencyKey)).toBe(true);
    expect(store.pending).toHaveLength(1);
    expect(await store.queue(body(), items())).toEqual(receipt);
    expect(await pendingOffline(USER)).toHaveLength(1);
});
it.each([
    'discount',
    'gcash',
    'split',
    'two-tenders',
    'wrong-tender',
    'underpaid',
    'changed-price',
    'changed-unit',
    'missing-product',
])('refuses %s offline checkout', async (mode) => {
    const request = body();
    const cart = items();
    if (mode === 'discount')
        request.discount = {
            type: 'FIXED' as never,
            value: 100,
            reason: 'not allowed',
        };
    if (mode === 'gcash') request.paymentType = PaymentType.GCASH;
    if (mode === 'split') request.paymentType = PaymentType.SPLIT;
    if (mode === 'two-tenders') request.tenders.push(request.tenders[0]!);
    if (mode === 'wrong-tender') request.tenders[0]!.type = TenderType.GCASH;
    if (mode === 'underpaid') request.tenders[0]!.amount = 1;
    if (mode === 'changed-price') cart[0]!.unitPrice++;
    if (mode === 'changed-unit') cart[0]!.unit = UnitOfMeasure.L;
    if (mode === 'missing-product') request.sellDetails[0]!.product = 'missing';
    await expect(store.queue(request, cart)).rejects.toBeInstanceOf(Error);
    expect(await pendingOffline(USER)).toEqual([]);
});
it('does not return a receipt to a new cashier if logout interrupts the durable write', async () => {
    const work = store.queue(body(), items());
    store.reset();
    await expect(work).rejects.toThrow('cashier changed');
    expect(await pendingOffline(USER)).toHaveLength(1);
    expect(store.pending).toEqual([]);
});
it('refuses checkout after logout or loss of prepared lease', async () => {
    store.reset();
    await expect(store.queue(body(), items())).rejects.toThrow('Log in');
    await store.restore('unprepared', [Role.Seller]);
    await expect(store.queue(body(), items())).rejects.toThrow('not prepared');
});
it('syncs a lost-response key once and removes only after server confirmation', async () => {
    await store.queue(body(), items());
    await Promise.all([store.sync(), store.sync()]);
    expect(
        vi
            .mocked(api.post)
            .mock.calls.filter(([path]) => path === '/offline/sync'),
    ).toHaveLength(1);
    expect(await pendingOffline(USER)).toEqual([]);
});
it('keeps cash records on network failure and retries the original request on reconnect', async () => {
    await store.queue(body(), items());
    vi.mocked(api.post).mockRejectedValueOnce(failure());
    await store.sync();
    expect(await pendingOffline(USER)).toHaveLength(1);
    expect(store.offline).toBe(true);
    store.setConnection(true);
    vi.mocked(api.post).mockImplementation(acknowledged);
    await store.sync();
    expect(await pendingOffline(USER)).toEqual([]);
});
it.each([
    ErrorCode.OFFLINE_RECONCILIATION_REQUIRED,
    ErrorCode.OFFLINE_INVALID,
    ErrorCode.SALE_IDEMPOTENCY_MISMATCH,
])(
    'keeps blocked %s receipt for explicit admin reconciliation',
    async (error) => {
        await store.queue(body(), items());
        vi.mocked(api.post).mockRejectedValue(failure(409, error));
        await store.sync();
        expect(store.pending[0]?.blocked).toContain('Ask admin');
        await store.sync();
        expect(api.post).toHaveBeenCalledTimes(1);
    },
);
it('keeps a receipt queued and retryable when a stale tab is refused after an upgrade (#364)', async () => {
    await store.queue(body(), items());
    vi.mocked(api.post).mockRejectedValueOnce(
        failure(409, ErrorCode.CLIENT_OUTDATED),
    );
    await store.sync();
    expect(store.pending[0]?.blocked).toBeUndefined();
    expect(await pendingOffline(USER)).toHaveLength(1);
    // The reloaded page uploads the same stored request once.
    vi.mocked(api.post).mockImplementation(acknowledged);
    await store.sync();
    expect(await pendingOffline(USER)).toEqual([]);
});
it('only reconciliation-class refusals block a receipt', () => {
    expect(offlineRefusalBlocks(ErrorCode.CLIENT_OUTDATED, 409)).toBe(false);
    expect(offlineRefusalBlocks(undefined, 500)).toBe(false);
    expect(offlineRefusalBlocks(undefined, 400)).toBe(true);
    expect(offlineRefusalBlocks(ErrorCode.OFFLINE_INVALID, 409)).toBe(true);
});
it('keeps transient HTTP failures retryable rather than discarding cash', async () => {
    await store.queue(body(), items());
    vi.mocked(api.post).mockRejectedValue(failure(500));
    await store.sync();
    expect(store.pending[0]?.blocked).toBeUndefined();
    expect(store.error).toContain('Ask admin');
});
it('refuses reconciliation without admin authority and a nonblank reason', async () => {
    await store.queue(body(), items());
    await expect(
        store.reconcileEntry(store.pending[0]!, 'counted'),
    ).rejects.toThrow('admin');
    store.admin = true;
    await expect(store.reconcileEntry(store.pending[0]!, '  ')).rejects.toThrow(
        'reason',
    );
});
it('waits for an in-flight prepare before releasing the lease (#505)', async () => {
    let answer!: () => void;
    vi.mocked(api.post).mockImplementation((path, data) =>
        path === '/offline/lease'
            ? new Promise((resolve) => {
                  answer = () =>
                      resolve({ data: { ...lease(), serverTime: Date.now() } });
              })
            : acknowledged(path, data),
    );
    const preparing = store.prepare(lease().shift);
    await vi.waitFor(() => expect(answer).toBeDefined());
    const closing = store.beforeClose();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const paths = () => vi.mocked(api.post).mock.calls.map(([p]) => p);
    expect(paths()).not.toContain(`/offline/leases/${LEASE}/release`);
    answer();
    await preparing;
    await closing;
    expect(paths()[paths().length - 1]).toBe(
        `/offline/leases/${LEASE}/release`,
    );
});
it('drains and suspends offline mode before releasing the exact terminal lease', async () => {
    await store.queue(body(), items());
    await store.beforeClose();
    expect(await pendingOffline(USER)).toEqual([]);
    expect(api.post).toHaveBeenLastCalledWith(
        `/offline/leases/${LEASE}/release`,
        { terminalId: 'terminal' },
    );
    expect((await readOfflineState(USER))?.suspended).toBe(true);
});
it('keeps shift open while offline or with a blocked collected sale', async () => {
    vi.mocked(api.get).mockRejectedValueOnce(failure());
    await expect(store.beforeClose()).rejects.toThrow('Reconnect');
    store.setConnection(true);
    await store.queue(body(), items());
    vi.mocked(api.post).mockRejectedValue(
        failure(409, ErrorCode.OFFLINE_RECONCILIATION_REQUIRED),
    );
    await expect(store.beforeClose()).rejects.toThrow('pending cash');
});
it('does not require storage for a normal online shift that never issued a lease', async () => {
    store.reset();
    await expect(store.beforeClose()).resolves.toBeUndefined();
});
it('does not expose an old cashier’s late sync failure after logout', async () => {
    await store.queue(body(), items());
    let reject: ((reason: unknown) => void) | undefined;
    vi.mocked(api.post).mockImplementation(
        () =>
            new Promise((_resolve, fail) => {
                reject = fail;
            }),
    );
    const work = store.sync();
    await vi.waitFor(() => expect(reject).toBeTypeOf('function'));
    store.reset();
    reject!(failure(409, ErrorCode.OFFLINE_RECONCILIATION_REQUIRED));
    await work;
    expect(store.error).toBe('');
    expect(store.pending).toEqual([]);
    expect(await pendingOffline(USER)).toHaveLength(1);
});

it('atomically prepares one durable terminal identity across fresh tabs', async () => {
    closeOfflineDatabase();
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
    const a = useOfflineStore(createPinia());
    const b = useOfflineStore(createPinia());
    await Promise.all([
        a.restore(USER, [Role.Seller]),
        b.restore(USER, [Role.Seller]),
    ]);
    const terminals = new Set<string>();
    vi.mocked(api.post).mockImplementation(async (path, data: unknown) => {
        if (path === '/offline/lease') {
            const terminal = (data as { terminalId: string }).terminalId;
            expect((await readOfflineState(USER))?.terminalId).toBe(terminal);
            terminals.add(terminal);
            return { data: lease() };
        }
        return { data: {} };
    });
    await Promise.all([a.prepare(lease().shift), b.prepare(lease().shift)]);
    expect(terminals.size).toBe(1);
    expect(a.state?.terminalId).toBe(b.state?.terminalId);
    await a.beforeClose();
    expect(api.post).toHaveBeenLastCalledWith(
        `/offline/leases/${LEASE}/release`,
        {
            terminalId: (await readOfflineState(USER))?.terminalId,
        },
    );
});
it('reuses committed terminal identity after a lost first lease response and reload', async () => {
    closeOfflineDatabase();
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
    const a = useOfflineStore(createPinia());
    await a.restore(USER, [Role.Seller]);
    vi.mocked(api.post).mockRejectedValueOnce(failure());
    await a.prepare(lease().shift);
    const first = (await readOfflineState(USER))!;
    expect(first.lease).toBeNull();
    closeOfflineDatabase();
    const b = useOfflineStore(createPinia());
    await b.restore(USER, [Role.Seller]);
    await b.prepare(lease().shift);
    expect(api.post).toHaveBeenNthCalledWith(1, '/offline/lease', {
        terminalId: first.terminalId,
    });
    expect(api.post).toHaveBeenNthCalledWith(2, '/offline/lease', {
        terminalId: first.terminalId,
    });
    expect(b.state?.lease?._id).toBe(LEASE);
});

it('applies archived tombstones without losing pending cash receipts', async () => {
    await store.queue(body(), items());
    vi.mocked(api.get).mockResolvedValue({
        data: {
            products: [{ ...product(), isActive: false, proof: '' }],
            next: null,
        },
    });
    await store.prepare(lease().shift);
    expect(store.state?.products).toEqual([]);
    expect(store.state?.cursor).not.toBeNull();
});

it('looks up present and absent receipt keys directly without listing the outbox', async () => {
    await store.queue(body(), items());
    const get = vi.spyOn(IDBObjectStore.prototype, 'get');
    const getAll = vi.spyOn(IDBObjectStore.prototype, 'getAll');
    expect(await store.hasQueued(body().idempotencyKey)).toBe(true);
    expect(await store.hasQueued('absent')).toBe(false);
    expect(getAll).not.toHaveBeenCalled();
    expect(get.mock.calls).toEqual([
        [[USER, body().idempotencyKey]],
        [[USER, 'absent']],
    ]);
    await store.restore('another', [Role.Seller]);
    getAll.mockClear();
    expect(await store.hasQueued(body().idempotencyKey)).toBe(false);
    expect(getAll).not.toHaveBeenCalled();
});
it('replays a queued receipt through its compound key without a full outbox read', async () => {
    const receipt = await store.queue(body(), items());
    const getAll = vi.spyOn(IDBObjectStore.prototype, 'getAll');
    expect(await store.queue(body(), items())).toEqual(receipt);
    expect(getAll).not.toHaveBeenCalled();
});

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

/** The same cashier's register in another tab: its own stores, one outbox. */
async function otherTab() {
    const other = useOfflineStore(createPinia());
    await other.restore(USER, [Role.Seller]);
    return other;
}

it('a queued sale is listed and answered even when the outbox cannot be re-read (#688)', async () => {
    const readFailed = failNextOutboxRead();
    const receipt = await store.queue(body(), items());
    expect(readFailed()).toBe(true);
    expect(store.pending.map((p) => p.receipt)).toEqual([receipt]);
    expect(await pendingOffline(USER)).toHaveLength(1);

    await store.sync();
    expect(store.pending).toEqual([]);
});

it('lists a sale another tab queued when its key is replayed, once, until it syncs (#688)', async () => {
    const receipt = await (await otherTab()).queue(body(), items());
    expect(store.pending).toEqual([]);
    expect(await store.queue(body(), items())).toEqual(receipt);
    expect(await store.queue(body(), items())).toEqual(receipt);
    expect(store.pending.map((p) => p.receipt)).toEqual([receipt]);

    await store.sync();
    expect(store.pending).toEqual([]);
});

it('never lists a replayed sale after its cashier logged out (#688)', async () => {
    await (await otherTab()).queue(body(), items());
    const replay = store.queue(body(), items());
    store.reset();
    await expect(replay).rejects.toThrow('cashier changed');
    expect(store.pending).toEqual([]);
});

it('a replay during a sync does not keep the synced sale listed (#688)', async () => {
    await store.queue(body(), items());
    let confirm!: () => void;
    const held = new Promise<void>((resolve) => (confirm = resolve));
    vi.mocked(api.post).mockImplementation(async (path, data) => {
        await held;
        return acknowledged(path, data);
    });
    const syncing = store.sync();
    const replay = store.queue(body(), items());
    confirm();
    await Promise.all([syncing, replay]);
    expect(await pendingOffline(USER)).toEqual([]);
    expect(store.pending).toEqual([]);
});

it('does not look up a receipt under a placeholder owner after logout', async () => {
    store.reset();
    const get = vi.spyOn(IDBObjectStore.prototype, 'get');
    expect(await store.hasQueued('any')).toBe(false);
    expect(get).not.toHaveBeenCalled();
});

it('persists each catalogue product once across pages instead of rewriting accumulated products', async () => {
    const saved = (await readOfflineState(USER))!;
    await saveOfflineState({ ...saved, products: [] });
    const products = Array.from({ length: 10000 }, (_, i) => ({
        ...product(),
        _id: `product-${i}`,
        EAN: `barcode-${i}`,
    }));
    vi.mocked(api.get).mockImplementation(async (_path, options) => {
        const after = (options?.params as { after?: string }).after;
        const offset = after ? Number(after) : 0;
        return {
            data: {
                products: products.slice(offset, offset + 100),
                next:
                    offset + 100 < products.length
                        ? String(offset + 100)
                        : null,
            },
        };
    });
    const writes = vi.spyOn(IDBObjectStore.prototype, 'put');
    const reads = vi.spyOn(IDBObjectStore.prototype, 'getAll');
    await store.prepare(lease().shift);
    let persistedProducts = 0;
    for (let i = 0; i < writes.mock.calls.length; i++) {
        const value = writes.mock.calls[i]![0] as {
            products?: OfflineProduct[];
        };
        persistedProducts +=
            (writes.mock.contexts[i] as IDBObjectStore | undefined)?.name ===
            'catalogue'
                ? 1
                : (value.products?.length ?? 0);
    }
    expect(store.state?.products).toHaveLength(10000);
    expect(persistedProducts).toBe(10000);
    expect(
        reads.mock.contexts.filter(
            (context) => (context as IDBObjectStore).name === 'catalogue',
        ),
    ).toHaveLength(1);
});

it.each(['successful', 'aborted-once'])(
    'upgrades %s legacy queued cash without changing signed proofs and syncs the exact original request',
    async (mode) => {
        const receipt = await store.queue(body(), items());
        const collected = (await pendingOffline(USER))[0]!;
        const snapshot = (await readOfflineState(USER))!;
        store.reset();
        closeOfflineDatabase();
        vi.stubGlobal('indexedDB', new IDBFactory());
        const blocked = {
            ...collected,
            owner: 'other-cashier',
            blocked: 'Cash counted; needs admin',
            request: { ...collected.request, idempotencyKey: 'other-key' },
        };
        await seedLegacyOfflineDatabase([snapshot], [collected, blocked]);
        if (mode === 'aborted-once') {
            const original = IDBObjectStore.prototype.put;
            const writes = vi
                .spyOn(IDBObjectStore.prototype, 'put')
                .mockImplementation(function (
                    this: IDBObjectStore,
                    value: unknown,
                    key?: IDBValidKey,
                ) {
                    const request = original.call(this, value, key);
                    if (this.name === 'catalogue')
                        request.onsuccess = () => this.transaction.abort();
                    return request;
                });
            expect(await store.restore(USER, [Role.Seller])).toBeNull();
            expect(store.error).not.toBe('');
            writes.mockRestore();
        }
        expect(await store.restore(USER, [Role.Seller])).toEqual(
            snapshot.lease!.shift,
        );
        expect(await pendingOffline(USER)).toEqual([collected]);
        expect(store.pending[0]?.receipt).toEqual(receipt);
        vi.mocked(api.post).mockClear();
        await store.sync();
        expect(api.post).toHaveBeenCalledWith(
            '/offline/sync',
            collected.request,
        );
        expect(await pendingOffline(USER)).toEqual([]);
        expect(await pendingOffline()).toEqual([blocked]);
    },
);

it('resumes an interrupted catalogue from the committed page after reopening storage', async () => {
    const next = { ...product(), _id: 'next-product', EAN: 'other-barcode' };
    vi.mocked(api.get)
        .mockResolvedValueOnce({
            data: { products: [next], next: 'resume-cursor' },
        })
        .mockRejectedValueOnce(failure());
    await store.prepare(lease().shift);
    expect((await readOfflineState(USER))?.cursor).toBe('resume-cursor');
    closeOfflineDatabase();
    await store.restore(USER, [Role.Seller]);
    vi.mocked(api.get).mockClear();
    vi.mocked(api.get).mockResolvedValueOnce({
        data: { products: [], next: null },
    });
    await store.prepare(lease().shift);
    expect(api.get).toHaveBeenCalledWith('/offline/catalog', {
        params: { lease: LEASE, after: 'resume-cursor' },
    });
    expect(store.state?.products).toHaveLength(2);
    expect(store.state?.products.find((p) => p._id === next._id)).toEqual(next);
    expect(store.ready).toBe(true);
});

it('hides an old catalogue immediately on lease change even if the new page loses the network', async () => {
    await store.queue(body(), items());
    const collected = (await pendingOffline(USER))[0]!;
    vi.mocked(api.post).mockResolvedValueOnce({
        data: { ...lease(), _id: 'new-lease' },
    });
    vi.mocked(api.get).mockRejectedValueOnce(failure());
    await store.prepare(lease().shift);
    expect(store.ready).toBe(false);
    expect(store.state?.products).toEqual([]);
    expect((await readOfflineState(USER))?.products).toEqual([]);
    expect(await pendingOffline(USER)).toEqual([collected]);
});

it('does not apply an old cashier catalogue response after logout', async () => {
    let finish:
        | ((value: {
              data: { products: OfflineProduct[]; next: null };
          }) => void)
        | undefined;
    vi.mocked(api.get).mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                finish = resolve;
            }),
    );
    const work = store.prepare(lease().shift);
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    store.reset();
    finish!({
        data: { products: [{ ...product(), price: 99000 }], next: null },
    });
    await work;
    expect(store.state).toBeNull();
    expect((await readOfflineState(USER))?.products[0]?.price).toBe(18000);
});
it('uses the reachable API while the browser reports no internet (#359)', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    setActivePinia(createPinia());
    store = useOfflineStore();
    await store.restore(USER, [Role.Seller]);
    expect(store.connected).toBe(true);
    vi.mocked(api.get).mockResolvedValueOnce({
        data: { ...product(), price: 20000 },
    });
    expect((await store.product(product().EAN)).price).toBe(20000);
    vi.mocked(api.get).mockResolvedValueOnce({ data: [] });
    expect(await store.matches('rice')).toEqual([]);
    await store.prepare(lease().shift);
    expect(api.post).toHaveBeenCalledWith('/offline/lease', {
        terminalId: 'terminal',
    });
    await store.queue(body(), items());
    await store.sync();
    expect(await pendingOffline(USER)).toEqual([]);
    await store.beforeClose();
    expect(api.post).toHaveBeenLastCalledWith(
        `/offline/leases/${LEASE}/release`,
        { terminalId: 'terminal' },
    );
});
it('probes only the configured API, bounded, and classifies its answers', async () => {
    vi.mocked(api.get).mockResolvedValueOnce({ data: {} });
    expect(await store.probe()).toBe(true);
    expect(api.get).toHaveBeenLastCalledWith('/health/live', {
        timeout: PROBE_TIMEOUT_MS,
    });
    const fromApi = (status: number) => {
        const cause = failure(status);
        cause.response!.headers = { 'x-request-id': 'req-1' };
        return cause;
    };
    for (const [cause, reachable] of [
        [failure(), false],
        // A proxy's 5xx carries no API request id: the API is down.
        [failure(502), false],
        [failure(503), false],
        [failure(504), false],
        [failure(500), false],
        // The API's own unhealthy 503 still means the API answered.
        [fromApi(503), true],
        [fromApi(500), true],
        [failure(401), true],
        [new Error('boom'), false],
    ] as const) {
        vi.mocked(api.get).mockRejectedValueOnce(cause);
        expect(await store.probe()).toBe(reachable);
        expect(store.connected).toBe(reachable);
    }
});
it('shares one probe at a time and recovers after an API restart', async () => {
    store.setConnection(false);
    let answer: (v: { data: object }) => void = () => undefined;
    vi.mocked(api.get).mockReturnValueOnce(
        new Promise((resolve) => (answer = resolve)),
    );
    const first = store.probe();
    const second = store.probe();
    answer({ data: {} });
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(store.connected).toBe(true);
    expect(api.get).toHaveBeenCalledTimes(1);
});
it('does not let an older probe undo a newer connection verdict', async () => {
    let answer: (v: { data: object }) => void = () => undefined;
    vi.mocked(api.get).mockReturnValueOnce(
        new Promise((resolve) => (answer = resolve)),
    );
    const late = store.probe();
    // A real request lost the network while the probe was in flight.
    store.setConnection(false);
    answer({ data: {} });
    expect(await late).toBe(true);
    expect(store.connected).toBe(false);
});
it('does not share a probe started before logout with later callers', async () => {
    vi.mocked(api.get).mockReturnValueOnce(new Promise(() => undefined));
    void store.probe();
    store.reset();
    vi.mocked(api.get).mockRejectedValueOnce(failure());
    expect(await store.probe()).toBe(false);
    expect(store.connected).toBe(false);
    expect(api.get).toHaveBeenCalledTimes(2);
});
it('ignores a probe answer that arrives after logout', async () => {
    let answer: (v: unknown) => void = () => undefined;
    vi.mocked(api.get).mockReturnValueOnce(
        new Promise((_, reject) => (answer = reject)),
    );
    const late = store.probe();
    store.reset();
    answer(failure());
    expect(await late).toBe(false);
    expect(store.connected).toBe(true);
});

/** A JWT-shaped proof whose payload carries only `iat` (seconds). */
const proofWith = (iat: number) =>
    `h.${btoa(JSON.stringify({ iat })).replace(/=+$/, '')}.s`;
it.each([
    ['5 min slow', -300_000],
    ['5 min fast', 300_000],
])(
    'corrects a terminal %s for readiness, enqueue and soldAt (#398)',
    async (_, skew) => {
        const serverNow = Date.now();
        // The terminal's clock reads serverNow + skew.
        vi.spyOn(Date, 'now').mockImplementation(
            () => new Date().getTime() + skew,
        );
        const issued = new Date(serverNow - 200).toISOString();
        const fresh = { ...lease(), issuedAt: issued, serverTime: serverNow };
        // A lease close to expiry in server time but not in a slow clock.
        fresh.expiresAt = new Date(serverNow + 60_000).toISOString();
        vi.mocked(api.post).mockImplementation(async (path, data) =>
            path === '/offline/lease'
                ? { data: fresh }
                : acknowledged(path, data),
        );
        vi.mocked(api.get).mockResolvedValue({
            data: { products: [product()], next: null, serverTime: serverNow },
        });
        store.setConnection(false);
        store.setConnection(true);
        vi.mocked(api.post).mockClear();
        await store.prepare(fresh.shift);
        expect(Math.abs(store.clockOffset + skew)).toBeLessThan(2000);
        expect(store.clockWarning).toBe(true);
        expect(store.ready).toBe(true);
        store.setConnection(false);
        const receipt = await store.queue(body(), items());
        const soldAt = Date.parse(receipt.createdAt);
        // Within the server's accepted window: not before the lease, not
        // after server now + 120 s, before expiry.
        expect(soldAt).toBeGreaterThanOrEqual(Date.parse(issued));
        expect(soldAt).toBeLessThan(serverNow + 120_000);
        expect(soldAt).toBeLessThan(Date.parse(fresh.expiresAt));
    },
);
it('clamps soldAt to the lease and proof iat on a slightly slow terminal (#398)', async () => {
    const issuedMs = Date.now() + 1500;
    const iat = Math.floor(issuedMs / 1000) + 1;
    const saved = (await readOfflineState(USER))!;
    await saveOfflineState({
        ...saved,
        lease: { ...lease(), issuedAt: new Date(issuedMs).toISOString() },
        products: [{ ...product(), proof: proofWith(iat) }],
        clockOffset: 0,
    });
    await store.restore(USER, [Role.Seller]);
    const receipt = await store.queue(body(), items());
    expect(Date.parse(receipt.createdAt)).toBe(iat * 1000);
    expect((await pendingOffline(USER))[0]?.request.soldAt).toBe(
        receipt.createdAt,
    );
});
it('refuses enqueue once the lease expired in corrected time (#398)', async () => {
    const saved = (await readOfflineState(USER))!;
    await saveOfflineState({
        ...saved,
        lease: {
            ...lease(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
        clockOffset: 120_000,
    });
    await store.restore(USER, [Role.Seller]);
    expect(store.ready).toBe(false);
    await expect(store.queue(body(), items())).rejects.toThrow('expired');
});
it('shows no stored clock warning after a reload until a fresh measurement confirms it (#505)', async () => {
    const saved = (await readOfflineState(USER))!;
    await saveOfflineState({ ...saved, lease: lease(), clockOffset: 120_000 });
    await store.restore(USER, [Role.Seller]);
    // The stored offset still corrects time, but doesn't warn on its own.
    expect(store.clockOffset).toBe(120_000);
    expect(store.clockWarning).toBe(false);
    // The fixed clock: the lease answer measures a small offset, shown
    // before the catalogue finishes loading.
    vi.mocked(api.post).mockImplementation(async (path, data) =>
        path === '/offline/lease'
            ? { data: { ...lease(), serverTime: Date.now() } }
            : acknowledged(path, data),
    );
    let finish!: () => void;
    vi.mocked(api.get).mockImplementation(
        () =>
            new Promise((resolve) => {
                finish = () =>
                    resolve({
                        data: {
                            products: [],
                            next: null,
                            serverTime: Date.now(),
                        },
                    });
            }),
    );
    const preparing = store.prepare(lease().shift);
    await vi.waitFor(() => expect(store.clockMeasured).toBe(true));
    expect(Math.abs(store.clockOffset)).toBeLessThan(2000);
    expect(store.clockWarning).toBe(false);
    finish();
    await preparing;
    expect(store.clockWarning).toBe(false);
});
it('warns after a reload once a fresh measurement confirms the skew (#505)', async () => {
    const saved = (await readOfflineState(USER))!;
    await saveOfflineState({ ...saved, lease: lease(), clockOffset: 120_000 });
    await store.restore(USER, [Role.Seller]);
    vi.mocked(api.post).mockImplementation(async (path, data) =>
        path === '/offline/lease'
            ? { data: { ...lease(), serverTime: Date.now() + 120_000 } }
            : acknowledged(path, data),
    );
    vi.mocked(api.get).mockResolvedValue({
        data: {
            products: [product()],
            next: null,
            serverTime: Date.now() + 120_000,
        },
    });
    await store.prepare(lease().shift);
    expect(store.clockWarning).toBe(true);
    store.reset();
    expect(store.clockWarning).toBe(false);
});
it('reads no iat from an unreadable proof', async () => {
    const { proofIat } = await import('./offline');
    expect(proofIat('server-proof')).toBeUndefined();
    expect(proofIat('a.!!!.c')).toBeUndefined();
    expect(proofIat(proofWith(42))).toBe(42);
});
it('sends the saved terminal label with the lease, never the default (#454)', async () => {
    await store.prepare(lease().shift);
    expect(
        vi
            .mocked(api.post)
            .mock.calls.find(([p]) => p === '/offline/lease')?.[1],
    ).not.toHaveProperty('terminalLabel');
    expect(saveTerminalLabel('Counter 2')).toBe(true);
    try {
        vi.mocked(api.post).mockClear();
        await store.prepare(lease().shift);
        expect(
            vi
                .mocked(api.post)
                .mock.calls.find(([p]) => p === '/offline/lease')?.[1],
        ).toMatchObject({ terminalLabel: 'Counter 2' });
    } finally {
        localStorage.clear();
        refreshSavedTerminalLabel();
    }
});
it('skips re-measuring while offline or logged out and drops stale answers (#533)', async () => {
    store.setConnection(false);
    await store.remeasureClock();
    expect(api.get).not.toHaveBeenCalled();
    store.setConnection(true);
    let answer!: (value: unknown) => void;
    vi.mocked(api.get).mockReturnValueOnce(
        new Promise((resolve) => (answer = resolve)) as never,
    );
    const late = store.remeasureClock();
    store.reset();
    answer({
        data: { products: [], next: null, serverTime: Date.now() + 120_000 },
    });
    await late;
    expect(store.clockWarning).toBe(false);
    expect(store.state).toBeNull();
    vi.mocked(api.get).mockClear();
    await store.remeasureClock();
    expect(api.get).not.toHaveBeenCalled();
});
const page = (serverTime = Date.now()) => ({
    data: { products: [], next: null, serverTime },
});
function deferred() {
    let resolve!: (value: unknown) => void;
    const promise = new Promise((r) => (resolve = r));
    return { promise, resolve };
}
it('clears a fixed clock warning on re-measure, throttled on the monotonic clock (#533)', async () => {
    let mono = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => mono);
    // The terminal runs two minutes ahead of the main PC.
    vi.mocked(api.get).mockResolvedValueOnce(page(Date.now() - 120_000));
    await store.remeasureClock();
    expect(store.clockWarning).toBe(true);
    expect(api.post).not.toHaveBeenCalled();
    vi.mocked(api.get).mockClear();
    // Throttled: a second focus right away sends nothing.
    await store.remeasureClock();
    expect(api.get).not.toHaveBeenCalled();
    // The clock is fixed by setting it back two minutes.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() - 120_000);
    mono += CLOCK_REMEASURE_MS;
    vi.mocked(api.get).mockResolvedValueOnce(page(Date.now()));
    await store.remeasureClock();
    vi.useRealTimers();
    expect(api.get).toHaveBeenCalledWith('/offline/catalog', {
        params: { lease: LEASE },
    });
    expect(store.clockWarning).toBe(false);
    expect(
        Math.abs((await readOfflineState(USER))?.clockOffset ?? 1e9),
    ).toBeLessThan(1000);
    vi.mocked(performance.now).mockRestore();
});
it('drops an older re-measure once a newer one answered (#533)', async () => {
    let mono = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => mono);
    const first = deferred();
    vi.mocked(api.get)
        .mockReturnValueOnce(first.promise as never)
        .mockResolvedValueOnce(page());
    const older = store.remeasureClock();
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
    mono += CLOCK_REMEASURE_MS;
    await store.remeasureClock();
    first.resolve(page(Date.now() + 120_000));
    await older;
    expect(store.clockWarning).toBe(false);
    expect(
        Math.abs((await readOfflineState(USER))?.clockOffset ?? 1e9),
    ).toBeLessThan(1000);
    vi.mocked(performance.now).mockRestore();
});
it('drops a re-measure whose lease changed meanwhile (#533)', async () => {
    const answer = deferred();
    vi.mocked(api.get).mockReturnValueOnce(answer.promise as never);
    const late = store.remeasureClock();
    await new Promise((r) => setTimeout(r, 0));
    const saved = (await readOfflineState(USER))!;
    await saveOfflineState({
        ...saved,
        lease: { ...lease(), _id: '555555555555555555555555' },
    });
    answer.resolve(page(Date.now() + 120_000));
    await late;
    expect(store.clockWarning).toBe(false);
    expect((await readOfflineState(USER))?.clockOffset).toBeUndefined();
});
it('waits for a running prepare before re-measuring (#533)', async () => {
    const prepared = deferred();
    vi.mocked(api.get)
        .mockReturnValueOnce(prepared.promise as never)
        .mockResolvedValueOnce(page());
    const preparing = store.prepare(lease().shift);
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
    const measuring = store.remeasureClock();
    await new Promise((r) => setTimeout(r, 0));
    // Nothing is read under the prepare.
    expect(api.get).toHaveBeenCalledTimes(1);
    prepared.resolve(page(Date.now() + 120_000));
    await preparing;
    await measuring;
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(store.clockWarning).toBe(false);
    expect(
        Math.abs((await readOfflineState(USER))?.clockOffset ?? 1e9),
    ).toBeLessThan(1000);
});
it('queues one line per weighed piece of the same product (#547)', async () => {
    const pieces = [
        { ...items()[0], line: 'a', quantity: 450 },
        { ...items()[0], line: 'b', quantity: 500 },
    ];
    const receipt = await store.queue(
        {
            ...body(),
            sellDetails: [
                { product: PRODUCT, quantity: 450 },
                { product: PRODUCT, quantity: 500 },
            ],
            tenders: [{ type: TenderType.CASH, amount: 20000 }],
        },
        pieces,
    );
    expect(receipt.items.map((i) => i.quantity)).toEqual([450, 500]);
    expect(receipt.subtotal).toBe(8100 + 9000);
    const [entry] = await pendingOffline();
    expect(entry.request.lines.map((l) => l.quantity)).toEqual([450, 500]);
});
