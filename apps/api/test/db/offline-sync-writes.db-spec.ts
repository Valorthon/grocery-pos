/**
 * What one offline cash upload stores, document by document (#596): every
 * collection `OfflineService.sync` writes, the order it writes them in, and
 * that nothing stays behind when any one of those writes fails.
 */
import { randomUUID } from 'node:crypto';
import mongoose, { Types } from 'mongoose';
import {
    ErrorCode,
    offlineSaleNumber,
    Role,
    UnitOfMeasure,
    type AppErrorResponse,
    type OfflineCatalogPage,
    type OfflineLeaseView,
    type OfflineSaleRequest,
    type Receipt,
} from '@grocery-pos/contracts';
import {
    bootDbApp,
    caller,
    cashSale,
    openShift,
    productDocs,
    read,
    type Caller,
    type DbApp,
} from './db-app';

type Row = Record<string, unknown> & { _id: Types.ObjectId };
interface Item {
    price: number;
    unit?: UnitOfMeasure;
    /** Absent: the product has no inventory row at all. */
    stock?: number;
    lastCost?: number;
}
interface Fixture {
    seller: Caller;
    admin: Caller;
    lease: OfflineLeaseView;
    terminalId: string;
    ids: string[];
    proofs: string[];
}

// Generated values, typed `unknown` so a document literal stays type-safe.
const ANY_DATE: unknown = expect.any(Date);
const ANY_ID: unknown = expect.any(Types.ObjectId);
const ANY_HASH: unknown = expect.stringMatching(/^[0-9a-f]{64}$/);

let db: DbApp;
beforeAll(async () => {
    db = await bootDbApp();
});
afterEach(() => jest.restoreAllMocks());
afterAll(async () => {
    await db?.close();
});

const oid = (id: string) => new Types.ObjectId(id);
const rows = (name: string, filter: Record<string, unknown> = {}) =>
    db.connection
        .collection<Row>(name)
        .find(filter)
        .sort({ $natural: 1 })
        .toArray();
const row = async (name: string, filter: Record<string, unknown>) => {
    const found = await rows(name, filter);
    expect(found).toHaveLength(1);
    return found[0];
};
const ledger = async (product: string) =>
    (await rows('stockmovements', { product: oid(product) })).sort(
        (a, b) => Number(a.sequence) - Number(b.sequence),
    );
const stock = async (product: string) =>
    (await row('inventories', { product: oid(product) })).stock as number;

async function proofsOf(who: Caller, lease: string, ids: string[]) {
    const found = new Map<string, string>();
    let after: string | null = null;
    do {
        const page: { status: number; body: OfflineCatalogPage } =
            await read<OfflineCatalogPage>(
                await db.call(
                    who,
                    'GET',
                    `/offline/catalog?lease=${lease}${after ? `&after=${encodeURIComponent(after)}` : ''}`,
                ),
            );
        expect(page.status).toBe(200);
        for (const item of page.body.products) found.set(item._id, item.proof);
        after = page.body.next;
    } while (after);
    return ids.map((id) => found.get(id)!);
}

/** A cashier with an open shift, a lease and signed prices for `items`. */
async function setup(items: Item[]): Promise<Fixture> {
    const seller = caller(`sync-${randomUUID().slice(0, 8)}`, Role.Seller);
    const admin = caller(`sync-admin-${randomUUID().slice(0, 8)}`, Role.Admin);
    await db.model('User').create(
        [seller, admin].map((user) => ({
            _id: oid(user.userId),
            name: user.username,
            roles: user.roles,
            isActive: true,
            passwordHash: 'test-only',
        })),
    );
    await db.model('RefreshToken').create({
        user: seller.userId,
        family: seller.userId,
        expiry: new Date(Date.now() + 3_600_000),
    });
    await openShift(db, seller);
    const ids: string[] = [];
    for (const { price, unit, stock, lastCost } of items) {
        const docs = productDocs(price, stock ?? 0);
        await db.model('Product').create({
            ...docs.product,
            ...(unit && { unit }),
            ...(lastCost !== undefined && { lastCost }),
        });
        if (stock !== undefined)
            await db.model('Inventory').create(docs.inventory);
        ids.push(String(docs.product._id));
    }
    const terminalId = randomUUID();
    const leased = await read<OfflineLeaseView>(
        await db.call(seller, 'POST', '/offline/lease', { terminalId }),
    );
    expect(leased.status).toBe(201);
    return {
        seller,
        admin,
        lease: leased.body,
        terminalId,
        ids,
        proofs: await proofsOf(seller, leased.body._id, ids),
    };
}

/** An upload of `[item index, quantity]` lines. */
function upload(
    f: Fixture,
    lines: [item: number, quantity: number][],
    amountTendered: number,
): OfflineSaleRequest {
    return {
        lease: f.lease._id,
        idempotencyKey: randomUUID(),
        soldAt: new Date().toISOString(),
        amountTendered,
        lines: lines.map(([item, quantity]) => ({
            product: f.ids[item],
            quantity,
            proof: f.proofs[item],
        })),
    };
}
const sync = async <T = Receipt>(f: Fixture, body: OfflineSaleRequest) =>
    read<T>(await db.call(f.seller, 'POST', '/offline/sync', body));
const reconcile = async <T = Receipt>(
    f: Fixture,
    body: OfflineSaleRequest,
    reason = 'Counted with the cashier',
) =>
    read<T>(
        await db.call(f.admin, 'POST', '/offline/reconcile', {
            ...body,
            reason,
        }),
    );

/** The documents a sync touches, before and after it. */
async function state(f: Fixture) {
    return {
        shift: await row('shifts', { _id: oid(f.lease.shift._id) }),
        lease: await row('offlineleases', { _id: oid(f.lease._id) }),
        cashier: await row('users', { _id: oid(f.seller.userId) }),
        admin: await row('users', { _id: oid(f.admin.userId) }),
        products: await Promise.all(
            f.ids.map((id) => row('products', { _id: oid(id) })),
        ),
    };
}
const count = (value: unknown) => (value as number | undefined) ?? 0;

/** Every document of the database, in a stable order. */
async function everything() {
    const names = (await db.connection.db!.listCollections().toArray())
        .map((c) => c.name)
        .filter((name) => !name.startsWith('system.'))
        .sort();
    const all: Record<string, Row[]> = {};
    for (const name of names)
        all[name] = await db.connection
            .collection<Row>(name)
            .find()
            .sort({ _id: 1 })
            .toArray();
    return all;
}

// `insertMany` is left out: the driver sends it through `bulkWrite`.
const WRITES = [
    'insertOne',
    'updateOne',
    'updateMany',
    'findOneAndUpdate',
    'bulkWrite',
] as const;
/**
 * Lists the collection of each driver write, and refuses write number
 * `failAt` (0-based). It sits in the driver, so it doesn't matter which
 * service makes the write.
 */
function watchWrites(failAt?: number) {
    const seen: string[] = [];
    const proto = mongoose.mongo.Collection.prototype as unknown as Record<
        string,
        (...args: unknown[]) => unknown
    >;
    for (const method of WRITES) {
        const original = proto[method];
        jest.spyOn(proto, method).mockImplementation(function (
            this: { collectionName: string },
            ...args: unknown[]
        ) {
            seen.push(this.collectionName);
            if (seen.length - 1 === failAt)
                return Promise.reject(new Error('injected write failure'));
            return original.apply(this, args);
        });
    }
    return seen;
}

describe('the documents of one upload', () => {
    it('stores mixed units, repeated lines and known/zero/unknown costs exactly', async () => {
        const f = await setup([
            {
                price: 18000,
                unit: UnitOfMeasure.KG,
                stock: 1000,
                lastCost: 12000,
            },
            { price: 2500, stock: 10, lastCost: 0 },
            { price: 9000, unit: UnitOfMeasure.L, stock: 2000 },
        ]);
        // A later receipt and price change must not reach this sale.
        await db.connection
            .collection('products')
            .updateMany(
                { _id: { $in: f.ids.map(oid) } },
                { $set: { lastCost: 77, price: 99999 } },
            );
        const before = await state(f);
        const audits = await rows('auditlogs');
        // 450 g and 125 g of the KG item, 3 pieces and 333 mL.
        const body = upload(
            f,
            [
                [0, 450],
                [1, 3],
                [0, 125],
                [2, 333],
            ],
            25000,
        );
        const total = 8100 + 7500 + 2250 + 2997;
        const answer = await sync(f, body);
        expect(answer.status).toBe(201);
        expect(answer.body).toMatchObject({
            subtotal: total,
            totalAmount: total,
            amountTendered: 25000,
            changeGiven: 25000 - total,
        });

        const sale = await row('sales', {
            idempotencyKey: body.idempotencyKey,
        });
        expect(sale).toEqual({
            _id: oid(answer.body._id),
            storeIdentity: f.lease.storeIdentity,
            cashier: oid(f.seller.userId),
            shift: oid(f.lease.shift._id),
            amount: total,
            paymentType: 'CASH',
            tenders: [{ type: 'CASH', amount: 25000 }],
            amountTendered: 25000,
            changeGiven: 25000 - total,
            status: 'COMPLETED',
            idempotencyKey: body.idempotencyKey,
            requestHash: ANY_HASH,
            soldAt: new Date(body.soldAt),
            offline: true,
            offlineNumber: offlineSaleNumber(body.idempotencyKey),
            stockShortfall: false,
            createdAt: ANY_DATE,
            updatedAt: ANY_DATE,
            __v: 0,
        });
        const line = (item: number, quantity: number, rest: object) => ({
            _id: ANY_ID,
            sales: sale._id,
            product: oid(f.ids[item]),
            quantity,
            __v: 0,
            ...rest,
        });
        // The unknown cost stays absent; zero is a known cost.
        expect(await rows('salesdetails', { sales: sale._id })).toEqual([
            line(0, 450, { unitPrice: 18000, unit: 'KG', unitCost: 12000 }),
            line(1, 3, { unitPrice: 2500, unit: 'PIECE', unitCost: 0 }),
            line(0, 125, { unitPrice: 18000, unit: 'KG', unitCost: 12000 }),
            line(2, 333, { unitPrice: 9000, unit: 'L' }),
        ]);

        for (const [item, left] of [425, 7, 1667].entries()) {
            const inventory = await row('inventories', {
                product: oid(f.ids[item]),
            });
            expect(inventory.stock).toBe(left);
            expect(inventory.updatedBy).toEqual(oid(f.seller.userId));
            expect(inventory).not.toHaveProperty('offlineShortfall');
        }
        // The ledger nets the repeated product into one movement.
        const movement = {
            type: 'SALE',
            sequence: 1,
            refModel: 'Sales',
            refId: sale._id,
            user: oid(f.seller.userId),
            occurredAt: new Date(body.soldAt),
            historical: false,
        };
        expect((await ledger(f.ids[0]))[1]).toMatchObject({
            ...movement,
            quantity: -575,
            balanceAfter: 425,
            unit: 'KG',
        });
        expect((await ledger(f.ids[1]))[1]).toMatchObject({
            ...movement,
            quantity: -3,
            balanceAfter: 7,
            unit: 'PIECE',
        });
        expect((await ledger(f.ids[2]))[1]).toMatchObject({
            ...movement,
            quantity: -333,
            balanceAfter: 1667,
            unit: 'L',
        });

        // The counters that make a concurrent close, edit or revocation
        // conflict: one per upload, but one per line for the products.
        const after = await state(f);
        expect(after.shift).toEqual({
            ...before.shift,
            saleCount: count(before.shift.saleCount) + 1,
            updatedAt: ANY_DATE,
        });
        expect(after.lease).toEqual({
            ...before.lease,
            syncLock: count(before.lease.syncLock) + 1,
            updatedAt: ANY_DATE,
        });
        expect(count(after.cashier.overrideApprovalLock)).toBe(
            count(before.cashier.overrideApprovalLock) + 1,
        );
        expect(after.admin).toEqual(before.admin);
        expect(after.products).toEqual(
            before.products.map((product, i) => ({
                ...product,
                saleVersion: count(product.saleVersion) + [2, 1, 1][i],
                updatedAt: ANY_DATE,
            })),
        );
        // Uploads themselves write no audit entry.
        expect(await rows('auditlogs')).toEqual(audits);
    });

    it('goes negative line by line, flags the deficit and creates a missing stock row', async () => {
        const f = await setup([
            { price: 1000, stock: 5 },
            { price: 1000, stock: 5 },
            { price: 1000 },
        ]);
        // 4 then 4 of the first: only the second line runs short. The last
        // line is in stock and must not clear the sale's flag.
        const body = upload(
            f,
            [
                [0, 4],
                [0, 4],
                [2, 2],
                [1, 5],
            ],
            15000,
        );
        const answer = await sync(f, body);
        expect(answer.status).toBe(201);
        const inventories = await Promise.all(
            f.ids.map((id) => row('inventories', { product: oid(id) })),
        );
        expect(
            inventories.map((r) => [r.stock, r.offlineShortfall, r.updatedBy]),
        ).toEqual([
            [-3, true, oid(f.seller.userId)],
            [0, undefined, oid(f.seller.userId)],
            [-2, true, oid(f.seller.userId)],
        ]);
        expect(inventories[2]).toEqual({
            _id: ANY_ID,
            product: oid(f.ids[2]),
            stock: -2,
            offlineShortfall: true,
            updatedBy: oid(f.seller.userId),
            createdAt: ANY_DATE,
            updatedAt: ANY_DATE,
            __v: 0,
        });
        expect(
            await row('sales', { idempotencyKey: body.idempotencyKey }),
        ).toMatchObject({ stockShortfall: true });
        for (const id of f.ids)
            expect(
                (await ledger(id)).reduce((n, r) => n + Number(r.quantity), 0),
            ).toBe(await stock(id));
    });

    it('records an expiry-tracked product only for an admin, one undated batch per line', async () => {
        const f = await setup([
            { price: 1000, stock: 5 },
            { price: 500, stock: 9 },
        ]);
        const product = oid(f.ids[0]);
        // Tracked after the price was signed: a price from before #42.
        await db.connection
            .collection('products')
            .updateOne({ _id: product }, { $set: { tracksExpiry: true } });
        await db.model('InventoryBatch').create({
            product,
            receivedQty: 5,
            remainingQty: 5,
            expiryDate: '2099-01-01',
        });
        const [lot] = await rows('inventorybatches', { product });
        const body = upload(
            f,
            [
                [0, 3],
                [1, 1],
                [0, 4],
            ],
            7500,
        );
        const before = await everything();
        const refused = await sync<AppErrorResponse>(f, body);
        expect([refused.status, refused.body.error]).toEqual([
            409,
            ErrorCode.OFFLINE_RECONCILIATION_REQUIRED,
        ]);
        expect(await everything()).toEqual(before);

        const answer = await reconcile(f, body);
        expect(answer.status).toBe(201);
        const batch = (quantity: number) => ({
            _id: ANY_ID,
            product,
            receivedQty: 0,
            remainingQty: -quantity,
            reconciliation: true,
            createdAt: ANY_DATE,
            updatedAt: ANY_DATE,
            __v: 0,
        });
        expect(await rows('inventorybatches', { product })).toEqual([
            lot,
            batch(3),
            batch(4),
        ]);
        expect(await stock(f.ids[0])).toBe(-2);
        expect(
            await rows('inventorybatches', { product: oid(f.ids[1]) }),
        ).toEqual([]);
        // No lot is claimed on the sale lines.
        for (const line of await rows('salesdetails', {
            sales: oid(answer.body._id),
        }))
            expect(line).not.toHaveProperty('batchAllocations');
    });
});

describe('admin reconciliation', () => {
    it('counts into a still-open shift like a normal upload, naming the admin', async () => {
        const f = await setup([{ price: 1000, stock: 5 }]);
        await db.connection
            .collection('refreshtokens')
            .deleteMany({ user: oid(f.seller.userId) });
        const before = await state(f);
        const body = upload(f, [[0, 2]], 2000);
        const refused = await sync<AppErrorResponse>(f, body);
        expect(refused.body.error).toBe(
            ErrorCode.OFFLINE_RECONCILIATION_REQUIRED,
        );
        const answer = await reconcile(f, body, 'Session was revoked');
        expect(answer.status).toBe(201);
        // The receipt keeps the cashier's name, not the admin's.
        expect(answer.body.cashierName).toBe(f.seller.username);
        expect(await row('sales', { _id: oid(answer.body._id) })).toMatchObject(
            {
                cashier: oid(f.seller.userId),
                reconciledBy: oid(f.admin.userId),
                reconciliationReason: 'Session was revoked',
                lateOffline: false,
            },
        );
        const after = await state(f);
        expect(after.shift).toEqual({
            ...before.shift,
            saleCount: count(before.shift.saleCount) + 1,
            updatedAt: ANY_DATE,
        });
        for (const who of ['cashier', 'admin'] as const)
            expect(count(after[who].overrideApprovalLock)).toBe(
                count(before[who].overrideApprovalLock) + 1,
            );
        // Stock is the cashier's sale; the posting is the admin's.
        expect(
            (await row('inventories', { product: oid(f.ids[0]) })).updatedBy,
        ).toEqual(oid(f.seller.userId));
        expect((await ledger(f.ids[0]))[1].user).toEqual(oid(f.admin.userId));
    });

    it.each(['own close', 'force close'])(
        '%s: adds a late sale without touching the Z-read',
        async (mode) => {
            const f = await setup([{ price: 1000, stock: 5 }]);
            const body = upload(f, [[0, 2]], 5000);
            const released = await db.call(
                f.seller,
                'POST',
                `/offline/leases/${f.lease._id}/release`,
                { terminalId: f.terminalId },
            );
            expect(released.status).toBe(201);
            const closed =
                mode === 'own close'
                    ? await db.call(f.seller, 'POST', '/shifts/current/close', {
                          counts: { '1000': 1 },
                      })
                    : await db.call(
                          f.admin,
                          'POST',
                          `/shifts/${f.lease.shift._id}/close`,
                          { counts: {} },
                      );
            expect(closed.status).toBe(201);
            const before = await state(f);
            expect((await sync<AppErrorResponse>(f, body)).body.error).toBe(
                ErrorCode.OFFLINE_RECONCILIATION_REQUIRED,
            );
            expect(await state(f)).toEqual(before);
            const answer = await reconcile(f, body);
            expect(answer.status).toBe(201);
            const after = await state(f);
            expect(after.shift).toEqual({
                ...before.shift,
                lateOfflineCount: count(before.shift.lateOfflineCount) + 1,
                updatedAt: ANY_DATE,
            });
            expect(
                await row('sales', { _id: oid(answer.body._id) }),
            ).toMatchObject({
                lateOffline: true,
                shift: oid(f.lease.shift._id),
            });
            const shift = await read<{
                report: { offlineAddendum: unknown };
            }>(await db.call(f.admin, 'GET', `/shifts/${f.lease.shift._id}`));
            expect(shift.body.report.offlineAddendum).toEqual({
                count: 1,
                netCash: 2000,
            });
        },
    );
});

describe('all or nothing', () => {
    it.each(['upload', 'reconciliation'])(
        '%s: leaves nothing behind when any one write fails, then records it once',
        async (mode) => {
            const f = await setup([
                { price: 1000, stock: 5, lastCost: 600 },
                { price: 500 },
            ]);
            const admin = mode === 'reconciliation';
            if (admin) {
                const product = oid(f.ids[0]);
                await db.connection
                    .collection('products')
                    .updateOne(
                        { _id: product },
                        { $set: { tracksExpiry: true } },
                    );
                await db.model('InventoryBatch').create({
                    product,
                    receivedQty: 5,
                    remainingQty: 5,
                    expiryDate: '2099-01-01',
                });
                const closed = await db.call(
                    f.admin,
                    'POST',
                    `/shifts/${f.lease.shift._id}/close`,
                    { counts: {} },
                );
                expect(closed.status).toBe(201);
            }
            const body = upload(
                f,
                [
                    [0, 3],
                    [1, 2],
                ],
                4000,
            );
            const send = <T>() =>
                admin ? reconcile<T>(f, body) : sync<T>(f, body);
            const order = [
                ...(admin ? ['users'] : []),
                'users',
                'offlineleases',
                'shifts',
                'products',
                'inventories',
                ...(admin ? ['inventorybatches'] : []),
                'products',
                'inventories',
                'sales',
                'salesdetails',
                'stockmovements',
            ];
            const before = await everything();
            for (const [index, collection] of order.entries()) {
                const seen = watchWrites(index);
                const failed = await send<AppErrorResponse>();
                jest.restoreAllMocks();
                expect(failed.status).toBe(500);
                expect(seen).toEqual(order.slice(0, index + 1));
                expect(seen.at(-1)).toBe(collection);
                expect(await everything()).toEqual(before);
            }
            const seen = watchWrites();
            const recorded = await send<Receipt>();
            jest.restoreAllMocks();
            expect(recorded.status).toBe(201);
            expect(seen).toEqual(order);
            const after = await everything();
            const replayed = await send<Receipt>();
            expect(replayed).toEqual(recorded);
            expect(await everything()).toEqual(after);
        },
    );

    it('undoes the first line when a later product no longer matches its price', async () => {
        const f = await setup([
            { price: 1000, stock: 5 },
            { price: 500, stock: 5 },
        ]);
        await db.connection
            .collection('products')
            .updateOne(
                { _id: oid(f.ids[1]) },
                { $set: { unit: UnitOfMeasure.KG } },
            );
        const body = upload(
            f,
            [
                [0, 1],
                [1, 1],
            ],
            1500,
        );
        const before = await everything();
        for (const send of [sync, reconcile]) {
            const refused = await send<AppErrorResponse>(f, body);
            expect([refused.status, refused.body.error]).toEqual([
                409,
                ErrorCode.OFFLINE_INVALID,
            ]);
            expect(await everything()).toEqual(before);
        }
    });

    it('refuses a reused key with another body and changes nothing', async () => {
        const f = await setup([{ price: 1000, stock: 5 }]);
        const body = upload(f, [[0, 1]], 1000);
        expect((await sync(f, body)).status).toBe(201);
        const before = await everything();
        const refused = await sync<AppErrorResponse>(f, {
            ...body,
            amountTendered: 2000,
        });
        expect(refused.status).toBe(409);
        expect(refused.body).toMatchObject({
            error: ErrorCode.SALE_IDEMPOTENCY_MISMATCH,
            message:
                'This offline receipt key already belongs to another sale. Keep the pending entry for admin review.',
            details: null,
        });
        expect(await everything()).toEqual(before);
    });
});

describe('concurrent writers', () => {
    it('counts simultaneous duplicate uploads once everywhere', async () => {
        const f = await setup([{ price: 1000, stock: 5 }]);
        const before = await state(f);
        const body = upload(
            f,
            [
                [0, 1],
                [0, 2],
            ],
            3000,
        );
        const answers = await Promise.all(
            Array.from({ length: 5 }, () => sync(f, body)),
        );
        expect(answers.map((a) => a.status)).toEqual([201, 201, 201, 201, 201]);
        for (const answer of answers) expect(answer).toEqual(answers[0]);
        const after = await state(f);
        expect(count(after.shift.saleCount)).toBe(
            count(before.shift.saleCount) + 1,
        );
        expect(count(after.lease.syncLock)).toBe(
            count(before.lease.syncLock) + 1,
        );
        expect(
            await rows('salesdetails', { product: oid(f.ids[0]) }),
        ).toHaveLength(2);
        expect(await ledger(f.ids[0])).toHaveLength(2);
        expect(await stock(f.ids[0])).toBe(2);
    });

    it.each([
        ['enough for both', 10],
        ['enough for one', 3],
    ])(
        'keeps stock and ledger together beside an online sale (%s)',
        async (_, opening) => {
            const f = await setup([{ price: 1000, stock: opening }]);
            const body = upload(f, [[0, 3]], 3000);
            const [offline, online] = await Promise.all([
                sync(f, body),
                db
                    .call(
                        f.seller,
                        'POST',
                        '/sales',
                        cashSale(f.ids[0], 3, 3000),
                    )
                    .then((r) => read(r)),
            ]);
            // Collected cash is always recorded; the online sale never oversells.
            expect(offline.status).toBe(201);
            if (opening === 10) expect(online.status).toBe(201);
            else expect([201, 400]).toContain(online.status);
            const sold = online.status === 201 ? 6 : 3;
            const inventory = await row('inventories', {
                product: oid(f.ids[0]),
            });
            expect(inventory.stock).toBe(opening - sold);
            const short = opening - sold < 0;
            expect(inventory.offlineShortfall).toBe(short ? true : undefined);
            expect(
                (await row('sales', { _id: oid(offline.body._id) }))
                    .stockShortfall,
            ).toBe(short);
            const movements = await ledger(f.ids[0]);
            expect(movements).toHaveLength(sold / 3 + 1);
            expect(movements.at(-1)!.balanceAfter).toBe(opening - sold);
            expect(movements.reduce((n, r) => n + Number(r.quantity), 0)).toBe(
                opening - sold,
            );
            expect(count((await state(f)).shift.saleCount)).toBe(sold / 3);
        },
    );
});
