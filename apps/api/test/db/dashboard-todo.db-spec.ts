/**
 * The dashboard's To do counts (#583) over the real AppModule: each count
 * matches the documents by status, reaches only the roles that may act on
 * it, and is answered from a status index.
 */
import { Types } from 'mongoose';
import {
    DASHBOARD_VIEW_SHAPE,
    PurchaseOrderStatus,
    Role,
    ShiftStatus,
    StockCountStatus,
    wireShapeDiff,
    type DashboardView,
} from '@grocery-pos/contracts';
import { bootDbApp, caller, read, type DbApp } from './db-app';

let db: DbApp;
const admin = caller('todo-admin', Role.Admin);
const adjuster = caller('todo-adjuster', Role.Adjuster);
const restocker = caller('todo-restocker', Role.Restocker);
const userManager = caller('todo-usermanager', Role.UserManager);

const TODO_KEYS = [
    'countsAwaitingApproval',
    'countsInProgress',
    'purchaseOrdersAwaitingDelivery',
    'purchaseOrderDrafts',
    'openShifts',
] as const;

beforeAll(async () => {
    db = await bootDbApp();
    // Raw inserts: only `status` matters to the counts.
    const raw = (status: string, extra: Record<string, unknown> = {}) => ({
        _id: new Types.ObjectId(),
        status,
        createdAt: new Date(),
        ...extra,
    });
    await db
        .model('StockCount')
        .collection.insertMany([
            raw(StockCountStatus.SUBMITTED),
            raw(StockCountStatus.SUBMITTED),
            raw(StockCountStatus.OPEN),
            raw(StockCountStatus.APPROVED),
            raw(StockCountStatus.CANCELLED),
        ]);
    await db
        .model('PurchaseOrder')
        .collection.insertMany([
            raw(PurchaseOrderStatus.DRAFT),
            raw(PurchaseOrderStatus.SENT),
            raw(PurchaseOrderStatus.SENT),
            raw(PurchaseOrderStatus.PARTIALLY_RECEIVED),
            raw(PurchaseOrderStatus.RECEIVED),
            raw(PurchaseOrderStatus.CANCELLED),
        ]);
    await db.model('Shift').collection.insertMany([
        raw(ShiftStatus.OPEN, {
            cashier: new Types.ObjectId(),
            openedAt: new Date(),
        }),
        raw(ShiftStatus.CLOSED, {
            cashier: new Types.ObjectId(),
            openedAt: new Date(),
        }),
    ]);
});
afterAll(async () => {
    await db?.close();
});

async function todo(who: ReturnType<typeof caller>) {
    const { status, body } = await read<DashboardView>(
        await db.call(who, 'GET', '/dashboard'),
    );
    expect(status).toBe(200);
    expect(wireShapeDiff(body, DASHBOARD_VIEW_SHAPE)).toEqual({
        missing: [],
        unexpected: [],
    });
    return Object.fromEntries(
        TODO_KEYS.filter((k) => k in body).map((k) => [k, body[k]]),
    );
}

it('gives each role exactly the To do counts it may act on', async () => {
    expect(await todo(admin)).toEqual({
        countsAwaitingApproval: 2,
        countsInProgress: 1,
        purchaseOrdersAwaitingDelivery: 3,
        purchaseOrderDrafts: 1,
        openShifts: 1,
    });
    expect(await todo(adjuster)).toEqual({ countsInProgress: 1 });
    expect(await todo(restocker)).toEqual({
        purchaseOrdersAwaitingDelivery: 3,
        purchaseOrderDrafts: 1,
    });
    expect(await todo(userManager)).toEqual({});
});

it.each([
    ['StockCount', { status: StockCountStatus.SUBMITTED }],
    ['PurchaseOrder', { status: { $in: ['SENT', 'PARTIALLY_RECEIVED'] } }],
    ['Shift', { status: ShiftStatus.OPEN }],
])(
    'counts %s by a status index, not a collection scan',
    async (name, filter) => {
        const model = db.model(name);
        await model.syncIndexes();
        const plan = JSON.stringify(
            await model.collection.find(filter).explain('queryPlanner'),
        );
        expect(plan).toMatch(/IXSCAN/);
        expect(plan).not.toMatch(/COLLSCAN/);
    },
);
