import { InventoryBatchService } from '../inventory-man/batch/batch.service';
import {
    settingsMock,
    batchesMock,
} from '../common/testing/business-collaborators';
import { SettingsService } from '../settings/settings.service';
/**
 * Who reaches GET /dashboard and which fields they get, over real HTTP
 * (issue #13). The real DashboardController and DashboardService run behind
 * the real guards and filter; only the models are faked. The fake restock
 * query honours `select`, so a projection that let `totalCost` through
 * would show up here.
 */
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { Role } from '../auth/types';
import {
    AccessHarness,
    ALL_ROLES,
    bootAccessHarness,
    caller,
} from '../common/testing/access-harness';
import { Sales } from '../sales/sales.schema';
import { Inventory } from '../inventory-man/inventory/inventory.schema';
import { Product } from '../product/product.schema';
import { Restock } from '../inventory-man/restock/restock.schema';
import { Adjustment } from '../inventory-man/adjustment/adjustment.schema';
import { StockCount } from '../stock-count/stock-count.schema';
import { PurchaseOrder } from '../purchase-order/purchase-order.schema';
import { Shift } from '../shift/shift.schema';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';

type Row = Record<string, unknown>;

/** A `find()` chain over fixed rows that applies a `select` projection. */
function findOver(rows: Row[]) {
    return () => {
        let fields: string[] | null = null;
        const chain = {
            sort: () => chain,
            limit: () => chain,
            populate: () => chain,
            select: (projection: string) => {
                fields = projection.split(/\s+/);
                return chain;
            },
            lean: () =>
                Promise.resolve(
                    rows.map((row) =>
                        fields
                            ? Object.fromEntries(
                                  Object.entries(row).filter(([key]) =>
                                      fields!.includes(key),
                                  ),
                              )
                            : row,
                    ),
                ),
        };
        return chain;
    };
}

/** Sums `$amount` only when the pipeline asks for revenue. */
function aggregate(pipeline: Array<{ $group?: Row }>) {
    const group = pipeline.find((stage) => stage.$group)!.$group!;
    return Promise.resolve([
        { count: 2, ...('revenue' in group && { revenue: 12_500 }) },
    ]);
}

const SALE = {
    _id: new Types.ObjectId().toString(),
    amount: 12_500,
    paymentType: 'CASH',
    cashier: { name: 'ana' },
    createdAt: new Date().toISOString(),
};
const RESTOCK = {
    _id: new Types.ObjectId().toString(),
    description: 'weekly delivery',
    totalCost: 90_000,
    restockedBy: { name: 'rex' },
    createdAt: new Date().toISOString(),
};
const ADJUSTMENT = {
    _id: new Types.ObjectId().toString(),
    description: 'broken jars',
    adjustedBy: { name: 'ada' },
    createdAt: new Date().toISOString(),
};

/** `countDocuments` answering a fixed figure per status filter. */
function countByStatus(figures: Record<string, number>) {
    return (filter: { status: unknown }) => ({
        exec: () =>
            Promise.resolve(
                figures[
                    typeof filter.status === 'string' ? filter.status : 'open'
                ],
            ),
    });
}

/** The management roles that reach the dashboard without ADMIN. */
const MANAGEMENT = [Role.Adjuster, Role.Restocker, Role.UserManager];

describe('GET /dashboard access by role (e2e)', () => {
    let harness: AccessHarness;

    beforeAll(async () => {
        harness = await bootAccessHarness(
            [DashboardController],
            [
                DashboardService,
                { provide: SettingsService, useValue: settingsMock() },
                { provide: InventoryBatchService, useValue: batchesMock() },
                {
                    provide: getModelToken(Sales.name),
                    useValue: { aggregate, find: findOver([SALE]) },
                },
                {
                    provide: getModelToken(Inventory.name),
                    useValue: {
                        aggregate: () =>
                            Promise.resolve([
                                {
                                    _id: null,
                                    lowStockCount: 3,
                                    outOfStockCount: 1,
                                },
                            ]),
                    },
                },
                {
                    provide: getModelToken(Product.name),
                    useValue: { countDocuments: () => Promise.resolve(40) },
                },
                {
                    provide: getModelToken(Restock.name),
                    useValue: { find: findOver([RESTOCK]) },
                },
                {
                    provide: getModelToken(Adjustment.name),
                    useValue: { find: findOver([ADJUSTMENT]) },
                },
                {
                    provide: getModelToken(StockCount.name),
                    useValue: {
                        countDocuments: countByStatus({
                            SUBMITTED: 1,
                            OPEN: 2,
                        }),
                    },
                },
                {
                    provide: getModelToken(PurchaseOrder.name),
                    useValue: {
                        countDocuments: countByStatus({ open: 3, DRAFT: 4 }),
                    },
                },
                {
                    provide: getModelToken(Shift.name),
                    useValue: { countDocuments: countByStatus({ OPEN: 5 }) },
                },
            ],
        );
    });

    afterAll(async () => {
        await harness.close();
    });

    function get(...roles: Role[]) {
        return harness.call(caller(...roles), 'GET', '/dashboard');
    }

    it.each(
        ALL_ROLES.map(
            (role) =>
                [
                    role,
                    role !== Role.Seller && role !== Role.Supervisor,
                ] as const,
        ),
    )('as %s -> allowed: %s', async (role, allowed) => {
        const res = await get(role);
        expect(res.status).toBe(allowed ? 200 : 403);
    });

    it('gives an admin every money figure', async () => {
        const body = (await (await get(Role.Admin)).json()) as Row;

        expect(body).toEqual({
            expiringBatchCount: 0,
            expiryAlertDays: 7,
            totalProducts: 40,
            lowStockCount: 3,
            outOfStockCount: 1,
            todaySalesCount: 2,
            todayRevenue: 12_500,
            recentSales: [SALE],
            recentRestocks: [RESTOCK],
            recentAdjustments: [ADJUSTMENT],
            countsAwaitingApproval: 1,
            countsInProgress: 2,
            purchaseOrdersAwaitingDelivery: 3,
            purchaseOrderDrafts: 4,
            openShifts: 5,
        });
    });

    it.each([
        [Role.Adjuster, { countsInProgress: 2 }],
        [
            Role.Restocker,
            { purchaseOrdersAwaitingDelivery: 3, purchaseOrderDrafts: 4 },
        ],
        [Role.UserManager, {}],
    ] as const)(
        'gives %s only its own To do counts (#583)',
        async (role, todo) => {
            const body = (await (await get(role)).json()) as Row;
            const keys = [
                'countsAwaitingApproval',
                'countsInProgress',
                'purchaseOrdersAwaitingDelivery',
                'purchaseOrderDrafts',
                'openShifts',
            ];
            expect(
                Object.fromEntries(
                    keys.filter((k) => k in body).map((k) => [k, body[k]]),
                ),
            ).toEqual(todo);
        },
    );

    it.each(MANAGEMENT)(
        'gives %s stock and activity, with no money fields',
        async (role) => {
            const body = (await (await get(role)).json()) as Row;

            expect(body).toEqual({
                expiringBatchCount: 0,
                expiryAlertDays: 7,
                totalProducts: 40,
                lowStockCount: 3,
                outOfStockCount: 1,
                recentRestocks: [
                    {
                        _id: RESTOCK._id,
                        description: RESTOCK.description,
                        restockedBy: RESTOCK.restockedBy,
                        createdAt: RESTOCK.createdAt,
                    },
                ],
                recentAdjustments: [ADJUSTMENT],
                ...(role === Role.Adjuster && { countsInProgress: 2 }),
                ...(role === Role.Restocker && {
                    purchaseOrdersAwaitingDelivery: 3,
                    purchaseOrderDrafts: 4,
                }),
            });
            expect(JSON.stringify(body)).not.toMatch(
                /todayRevenue|todaySalesCount|recentSales|totalCost|amount/,
            );
        },
    );

    it('treats a cashier who is also a restocker as management, without money', async () => {
        const res = await get(Role.Seller, Role.Restocker);
        const body = (await res.json()) as Row;

        expect(res.status).toBe(200);
        expect(body).not.toHaveProperty('todayRevenue');
        expect(body).not.toHaveProperty('recentSales');
        expect(body).not.toHaveProperty('todaySalesCount');
    });
});
