/** Lists keep one fixed order when rows share a creation time (#695). */
import { Types } from 'mongoose';
import { Role } from '../../src/auth/types';
import { bootDbApp, caller, type DbApp, read } from './db-app';

const ROWS = 60;
const createdAt = new Date('2026-03-10T04:00:00.000Z');
const admin = caller('paging-ties-admin', Role.Admin);
const actor = new Types.ObjectId();
const supplier = new Types.ObjectId();
const purchaseOrder = new Types.ObjectId();

const lists = [
    {
        model: 'User',
        route: '/users',
        fields: (i: number) => ({
            name: `tied${i}`,
            passwordHash: 'x',
            roles: [Role.Seller],
            isActive: true,
        }),
        queries: ['', 'name=tied'],
    },
    {
        model: 'Restock',
        route: '/restocks',
        fields: (i: number) => ({
            description: `Tied ${i}`,
            restockedBy: actor,
            supplier,
            purchaseOrder,
            totalCost: 100,
        }),
        queries: [
            '',
            `supplier=${supplier.toString()}`,
            `purchaseOrder=${purchaseOrder.toString()}`,
            `restockedBy=${actor.toString()}&dateFrom=2026-03-10&dateTo=2026-03-10`,
        ],
    },
    {
        model: 'Adjustment',
        route: '/adjustments',
        fields: (i: number) => ({
            description: `Tied ${i}`,
            adjustedBy: actor,
        }),
        queries: [
            '',
            `adjustedBy=${actor.toString()}&dateFrom=2026-03-10&dateTo=2026-03-10`,
        ],
    },
];

describe('paging rows with one creation time (#695)', () => {
    let db: DbApp;
    /** Newest id first: the tie-break of every newest-first list. */
    const expected: Record<string, string[]> = {};

    beforeAll(async () => {
        db = await bootDbApp();
        for (const { model, fields } of lists) {
            await db.model(model).init();
            const rows = Array.from({ length: ROWS }, (_, i) => ({
                _id: new Types.ObjectId(),
                ...fields(i),
                createdAt,
                updatedAt: createdAt,
            }));
            expected[model] = rows.map((row) => row._id.toString()).reverse();
            await db.model(model).collection.insertMany(rows);
        }
    });
    afterAll(async () => db?.close());

    const cases = lists.flatMap(({ model, route, queries }) =>
        queries.flatMap((query) =>
            [7, 10, 25].map((limit) => ({ model, route, query, limit })),
        ),
    );
    it.each(cases)(
        '$route?$query at $limit a page shows every row once, newest id first',
        async ({ model, route, query, limit }) => {
            const seen: string[] = [];
            for (let page = 1; page <= Math.ceil(ROWS / limit); page++) {
                const { status, body } = await read<{
                    data: Array<{ _id: string }>;
                    totalItems: number;
                }>(
                    await db.call(
                        admin,
                        'GET',
                        `${route}?page=${page}&limit=${limit}&${query}`,
                    ),
                );
                expect(status).toBe(200);
                expect(body.totalItems).toBe(ROWS);
                seen.push(...body.data.map((row) => row._id));
            }
            expect(new Set(seen).size).toBe(ROWS);
            expect(seen).toEqual(expected[model]);
        },
    );
});
