/**
 * The at-most-one OPEN shift per cashier rule (issue #2) against a real
 * MongoDB (issue #30). `ShiftService.open` checks for an open shift first,
 * but two concurrent opens both pass that check: only the unique partial
 * index `one_open_shift_per_cashier` stops the second, and only a real
 * database enforces it.
 */
import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import {
    CURRENT_SHIFT_VIEW_SHAPE,
    DEFAULT_TERMINAL,
    ErrorCode,
    type CurrentShiftView,
    type Paginated,
    type Receipt,
    SHIFT_LIST_ITEM_SHAPE,
    type ShiftListItem,
    ShiftStatus,
    TERMINAL_NOT_SET,
    type TerminalsSeenResponse,
    wireShapeDiff,
    Z_READ_REPORT_SHAPE,
    type ZReadReport,
} from '@grocery-pos/contracts';
import { Role } from '../../src/auth/types';
import {
    bootDbApp,
    caller,
    DbApp,
    FLOAT_COUNTS,
    cashSale,
    openShift,
    read,
    seedProduct,
} from './db-app';
import type { Shift } from '../../src/shift/shift.schema';

const MONGO_DUPLICATE_KEY = 11000;

let db: DbApp;

beforeAll(async () => {
    db = await bootDbApp();
    await db.model('Shift').init();
});

afterAll(async () => {
    await db?.close();
});

function newSeller() {
    return caller(`seller-${randomUUID().slice(0, 8)}`, Role.Seller);
}

function shiftDoc(cashier: string, status: ShiftStatus) {
    return {
        cashier: new Types.ObjectId(cashier),
        cashierName: 'x',
        terminal: DEFAULT_TERMINAL,
        status,
        openedAt: new Date(),
        openingFloat: 100_000,
        openingCounts: FLOAT_COUNTS,
        movements: [],
        saleCount: 0,
    };
}

function openCount(cashier: string) {
    return db.model('Shift').countDocuments({
        cashier: new Types.ObjectId(cashier),
        status: ShiftStatus.OPEN,
    });
}

describe('one open shift per cashier (e2e, real MongoDB)', () => {
    it('is a unique index on cashier, partial on status OPEN', async () => {
        const indexes = await db.connection.db!.collection('shifts').indexes();
        expect(
            indexes.find((i) => i.name === 'one_open_shift_per_cashier'),
        ).toMatchObject({
            key: { cashier: 1 },
            unique: true,
            partialFilterExpression: { status: ShiftStatus.OPEN },
        });
    });

    it('10 concurrent opens by one cashier open exactly one shift; the rest are 409 SHIFT_ALREADY_OPEN', async () => {
        const seller = newSeller();
        const results = await Promise.all(
            Array.from({ length: 10 }, () =>
                db
                    .call(seller, 'POST', '/shifts', { counts: FLOAT_COUNTS })
                    .then(read),
            ),
        );

        // Never a 500: a clash at the index is turned into the same 409
        // the pre-check gives.
        expect(results.filter((r) => r.status === 201)).toHaveLength(1);
        const refused = results.filter((r) => r.status !== 201);
        expect(refused).toHaveLength(9);
        for (const r of refused) {
            expect(r.status).toBe(409);
            expect(r.body.error).toBe(ErrorCode.SHIFT_ALREADY_OPEN);
        }
        expect(await openCount(seller.userId)).toBe(1);
    });

    it('closed shifts do not count: a cashier closes and opens again, as often as needed', async () => {
        const seller = newSeller();
        for (let i = 0; i < 3; i++) {
            await openShift(db, seller);
            const closed = await db.call(
                seller,
                'POST',
                '/shifts/current/close',
                { counts: FLOAT_COUNTS },
            );
            expect(closed.status).toBe(201);
        }
        await openShift(db, seller);

        expect(await openCount(seller.userId)).toBe(1);
        expect(
            await db.model('Shift').countDocuments({
                cashier: new Types.ObjectId(seller.userId),
                status: ShiftStatus.CLOSED,
            }),
        ).toBe(3);
    });

    it('two cashiers each hold their own open shift', async () => {
        const a = newSeller();
        const b = newSeller();
        await Promise.all([openShift(db, a), openShift(db, b)]);
        expect(await openCount(a.userId)).toBe(1);
        expect(await openCount(b.userId)).toBe(1);
    });

    it('the index itself refuses a second OPEN shift written past the service', async () => {
        const seller = newSeller();
        const shifts = db.connection.db!.collection('shifts');
        await shifts.insertOne(shiftDoc(seller.userId, ShiftStatus.OPEN));
        await expect(
            shifts.insertOne(shiftDoc(seller.userId, ShiftStatus.OPEN)),
        ).rejects.toMatchObject({
            code: MONGO_DUPLICATE_KEY,
            keyPattern: { cashier: 1 },
        });
        // ...while CLOSED ones pile up freely beside it.
        await shifts.insertMany([
            shiftDoc(seller.userId, ShiftStatus.CLOSED),
            shiftDoc(seller.userId, ShiftStatus.CLOSED),
        ]);
    });
});

describe('shift and sales filters (#586, real MongoDB)', () => {
    const admin = caller(`admin-${randomUUID().slice(0, 8)}`, Role.Admin);

    it('indexes shifts by cashier and opened time', async () => {
        const indexes = await db.connection.db!.collection('shifts').indexes();
        expect(
            indexes.some(
                (i) =>
                    JSON.stringify(i.key) ===
                    JSON.stringify({ cashier: 1, openedAt: -1 }),
            ),
        ).toBe(true);
    });

    it('lists an ADMIN the shifts of one cashier opened on store days', async () => {
        const seller = newSeller();
        const other = newSeller();
        const [late, early] = await db.model<Shift>('Shift').create([
            // 00:00:00 on 2026-09-25 in Manila...
            {
                ...shiftDoc(seller.userId, ShiftStatus.CLOSED),
                openedAt: new Date('2026-09-24T16:00:00Z'),
            },
            // ...and one second before, still the 24th.
            {
                ...shiftDoc(seller.userId, ShiftStatus.CLOSED),
                openedAt: new Date('2026-09-24T15:59:59Z'),
            },
        ]);
        await db.model('Shift').create({
            ...shiftDoc(other.userId, ShiftStatus.CLOSED),
            openedAt: new Date('2026-09-24T17:00:00Z'),
        });
        const list = async (query: string) => {
            const { status, body } = await read<{
                data: { _id: string }[];
                totalItems: number;
            }>(
                await db.call(
                    admin,
                    'GET',
                    `/shifts?page=1&limit=10&cashier=${seller.userId}&${query}`,
                ),
            );
            expect(status).toBe(200);
            return body.data.map((row) => row._id);
        };

        expect(await list('')).toEqual([String(late._id), String(early._id)]);
        expect(await list('dateFrom=2026-09-25&dateTo=2026-09-25')).toEqual([
            String(late._id),
        ]);
        expect(await list('dateTo=2026-09-24')).toEqual([String(early._id)]);
        expect(
            (
                await db.call(
                    admin,
                    'GET',
                    '/shifts?page=1&limit=10&dateFrom=2026-09-25&dateTo=2026-09-24',
                )
            ).status,
        ).toBe(400);
    });

    it('lists an ADMIN one shift’s sales; a seller’s shift filter lists nothing', async () => {
        const ana = newSeller();
        const ben = newSeller();
        const product = await seedProduct(db, 100, 10);
        const anaShift = await openShift(db, ana);
        await openShift(db, ben);
        for (const who of [ana, ben])
            expect(
                (
                    await db.call(
                        who,
                        'POST',
                        '/sales',
                        cashSale(product, 1, 100),
                    )
                ).status,
            ).toBe(201);
        const list = async (who: typeof ana, shift: string) =>
            (
                await read<{ data: { shift: string }[]; totalItems: number }>(
                    await db.call(
                        who,
                        'GET',
                        `/sales?page=1&limit=10&shift=${shift}`,
                    ),
                )
            ).body;

        const forAdmin = await list(admin, anaShift);
        expect(forAdmin.totalItems).toBe(1);
        expect(forAdmin.data.map((sale) => sale.shift)).toEqual([anaShift]);
        expect(await list(ana, anaShift)).toEqual({ data: [], totalItems: 0 });
    });
});

describe('a shift opened without a terminal label (real MongoDB)', () => {
    const clean = { missing: [], unexpected: [] };

    it('stores no terminal, answers without one and snapshots "Not set"', async () => {
        const seller = newSeller();
        const admin = caller(`admin-${randomUUID().slice(0, 8)}`, Role.Admin);
        const shiftId = await openShift(db, seller);

        const stored = await db
            .model('Shift')
            .findById(shiftId)
            .lean<Record<string, unknown>>();
        expect(stored).not.toHaveProperty('terminal');

        const current = await read<{ shift: CurrentShiftView }>(
            await db.call(seller, 'GET', '/shifts/current'),
        );
        expect(current.body.shift).not.toHaveProperty('terminal');
        expect(
            wireShapeDiff(current.body.shift, CURRENT_SHIFT_VIEW_SHAPE),
        ).toEqual(clean);

        const product = await seedProduct(db, 100, 10);
        const sale = await read<Receipt>(
            await db.call(seller, 'POST', '/sales', cashSale(product, 1, 100)),
        );
        expect(sale.status).toBe(201);
        expect(sale.body.storeIdentity?.terminalLabel).toBe(TERMINAL_NOT_SET);

        const list = await read<Paginated<ShiftListItem>>(
            await db.call(admin, 'GET', '/shifts?page=1&limit=100'),
        );
        expect(list.status).toBe(200);
        const row = list.body.data.find((item) => item._id === shiftId)!;
        expect(row).not.toHaveProperty('terminal');
        expect(wireShapeDiff(row, SHIFT_LIST_ITEM_SHAPE)).toEqual(clean);

        const closed = await read<ZReadReport>(
            await db.call(seller, 'POST', '/shifts/current/close', {
                counts: FLOAT_COUNTS,
            }),
        );
        expect(closed.status).toBe(201);
        expect(closed.body).not.toHaveProperty('terminal');
        expect(wireShapeDiff(closed.body, Z_READ_REPORT_SHAPE)).toEqual(clean);
        expect(closed.body.storeIdentity?.terminalLabel).toBe(TERMINAL_NOT_SET);
    });

    it('counts unlabelled and legacy "Lane #1" shifts as one "(no label)" row in Terminals seen', async () => {
        const admin = caller(`admin-${randomUUID().slice(0, 8)}`, Role.Admin);
        await openShift(db, newSeller());
        await db
            .model('Shift')
            .create(
                shiftDoc(new Types.ObjectId().toString(), ShiftStatus.CLOSED),
            );

        const seen = await read<TerminalsSeenResponse>(
            await db.call(admin, 'GET', '/shifts/terminals'),
        );
        const rows = seen.body.terminals.filter(
            (t) => t.label === DEFAULT_TERMINAL,
        );
        expect(rows).toHaveLength(1);
        expect(rows[0].shifts).toBeGreaterThanOrEqual(2);
    });
});
