import {
    settingsMock,
    batchesMock,
} from '../common/testing/business-collaborators';
import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import {
    DashboardService,
    RESTOCK_ACTIVITY_FIELDS,
    stockAlertPipeline,
} from './dashboard.service';
import { INTERNAL_SALE_FIELDS, Sales } from '../sales/sales.schema';
import { Inventory } from '../inventory-man/inventory/inventory.schema';
import { Product } from '../product/product.schema';
import { Restock } from '../inventory-man/restock/restock.schema';
import { Adjustment } from '../inventory-man/adjustment/adjustment.schema';
import { TypedConfigService } from '../common/typed-config/typed-config.service';
import { InventoryBatchService } from '../inventory-man/batch/batch.service';
import { SettingsService } from '../settings/settings.service';
import { StockCount } from '../stock-count/stock-count.schema';
import { PurchaseOrder } from '../purchase-order/purchase-order.schema';
import { Shift } from '../shift/shift.schema';
import { Role } from '../auth/types';
import {
    DASHBOARD_MONEY_KEYS,
    DASHBOARD_VIEW_SHAPE,
    LOW_STOCK_THRESHOLD,
    SaleStatus,
    wireShapeDiff,
} from '@grocery-pos/contracts';

interface RecentQuery {
    sort: () => RecentQuery;
    limit: () => RecentQuery;
    populate: () => RecentQuery;
    select: jest.Mock;
    lean: () => Promise<unknown[]>;
}

function recentQuery(rows: unknown[] = []): RecentQuery {
    const chain: RecentQuery = {
        sort: () => chain,
        limit: () => chain,
        populate: () => chain,
        select: jest.fn(() => chain),
        lean: () => Promise.resolve(rows),
    };
    return chain;
}

describe('DashboardService.getDashboard', () => {
    const originalTz = process.env.TZ;
    let service: DashboardService;
    let aggregate: jest.Mock;
    let salesFind: jest.Mock;
    let restockQuery: RecentQuery;
    let inventoryAggregate: jest.Mock;
    let productCount: jest.Mock;
    let countCount: jest.Mock;
    let poCount: jest.Mock;
    let shiftCount: jest.Mock;

    beforeEach(async () => {
        // The API container runs in UTC; the store is in Manila (UTC+8).
        process.env.TZ = 'UTC';
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });

        aggregate = jest.fn().mockResolvedValue([{ count: 1, revenue: 500 }]);

        const find = () => recentQuery();
        salesFind = jest.fn(() => recentQuery([{ _id: 's1', amount: 500 }]));
        restockQuery = recentQuery();
        inventoryAggregate = jest.fn().mockResolvedValue([]);
        productCount = jest.fn().mockResolvedValue(0);
        const counter = (byStatus: (f: { status: unknown }) => number) =>
            jest.fn((filter: { status: unknown }) => ({
                exec: () => Promise.resolve(byStatus(filter)),
            }));
        countCount = counter((f) => (f.status === 'SUBMITTED' ? 2 : 3));
        poCount = counter((f) => (f.status === 'DRAFT' ? 4 : 5));
        shiftCount = counter(() => 6);

        const moduleRef = await Test.createTestingModule({
            providers: [
                { provide: SettingsService, useValue: settingsMock() },
                { provide: InventoryBatchService, useValue: batchesMock() },
                DashboardService,
                {
                    provide: getModelToken(Sales.name),
                    useValue: { aggregate, find: salesFind },
                },
                {
                    provide: getModelToken(Inventory.name),
                    useValue: { aggregate: inventoryAggregate },
                },
                {
                    provide: getModelToken(Product.name),
                    useValue: { countDocuments: productCount },
                },
                {
                    provide: getModelToken(Restock.name),
                    useValue: { find: () => restockQuery },
                },
                {
                    provide: getModelToken(Adjustment.name),
                    useValue: { find },
                },
                {
                    provide: getModelToken(StockCount.name),
                    useValue: { countDocuments: countCount },
                },
                {
                    provide: getModelToken(PurchaseOrder.name),
                    useValue: { countDocuments: poCount },
                },
                {
                    provide: getModelToken(Shift.name),
                    useValue: { countDocuments: shiftCount },
                },
                {
                    provide: TypedConfigService,
                    useValue: { get: () => 'Asia/Manila' },
                },
            ],
        }).compile();

        service = moduleRef.get(DashboardService);
    });

    afterEach(() => {
        jest.useRealTimers();
        process.env.TZ = originalTz;
    });

    function matchedRange(): { $gte: Date; $lt: Date } {
        const pipeline = aggregate.mock.calls[0][0] as Array<{
            $match?: { $or: Array<{ soldAt: { $gte: Date; $lt: Date } }> };
        }>;
        return pipeline[0].$match!.$or[0].soldAt;
    }

    it('bounds "today" by Manila midnight, not server midnight', async () => {
        // 07:00 Manila on 2026-01-05 is 23:00 UTC on 2026-01-04.
        jest.setSystemTime(new Date('2026-01-04T23:00:00.000Z'));

        await service.getDashboard({ includeMoney: true });

        const { $gte, $lt } = matchedRange();
        expect($gte.toISOString()).toBe('2026-01-04T16:00:00.000Z');
        expect($lt.toISOString()).toBe('2026-01-05T16:00:00.000Z');
    });

    it('counts a 07:00 Manila sale as today', async () => {
        const saleAt = new Date('2026-01-04T23:00:00.000Z');
        jest.setSystemTime(new Date('2026-01-05T02:00:00.000Z')); // 10:00 PHT

        const result = await service.getDashboard({ includeMoney: true });

        const { $gte, $lt } = matchedRange();
        expect(saleAt >= $gte && saleAt < $lt).toBe(true);
        expect(result.todayRevenue).toBe(500);
    });

    it('rolls over at Manila midnight', async () => {
        // 23:59 Manila on 2026-01-05.
        jest.setSystemTime(new Date('2026-01-05T15:59:00.000Z'));
        await service.getDashboard({ includeMoney: true });
        expect(matchedRange().$gte.toISOString()).toBe(
            '2026-01-04T16:00:00.000Z',
        );

        aggregate.mockClear();

        // 00:00 Manila on 2026-01-06.
        jest.setSystemTime(new Date('2026-01-05T16:00:00.000Z'));
        await service.getDashboard({ includeMoney: true });
        expect(matchedRange().$gte.toISOString()).toBe(
            '2026-01-05T16:00:00.000Z',
        );
    });

    it('leaves voided and refunded sales out of revenue and the count', async () => {
        jest.setSystemTime(new Date('2026-01-05T02:00:00.000Z'));

        await service.getDashboard({ includeMoney: true });

        const pipeline = aggregate.mock.calls[0][0] as Array<{
            $match?: Record<string, unknown>;
        }>;
        // "Not reversed" rather than "COMPLETED", so sales stored before the
        // status field existed still count.
        expect(pipeline[0].$match).toMatchObject({
            status: { $nin: [SaleStatus.VOIDED, SaleStatus.REFUNDED] },
        });
    });

    describe('money figures (issue #13)', () => {
        beforeEach(() => {
            jest.setSystemTime(new Date('2026-01-05T02:00:00.000Z'));
        });

        function groupStage(): Record<string, unknown> {
            const pipeline = aggregate.mock.calls[0][0] as Array<{
                $group?: Record<string, unknown>;
            }>;
            return pipeline[1].$group!;
        }

        it('gives an admin revenue, the recent-sales feed and restock costs', async () => {
            const result = await service.getDashboard({ includeMoney: true });

            expect(result.todayRevenue).toBe(500);
            expect(result.recentSales).toEqual([{ _id: 's1', amount: 500 }]);
            // Never the checkout internals (#27).
            expect(salesFind).toHaveBeenCalledWith({}, INTERNAL_SALE_FIELDS);
            expect(groupStage()).toHaveProperty('revenue');
            expect(restockQuery.select).toHaveBeenCalledWith(
                RESTOCK_ACTIVITY_FIELDS + ' totalCost updatedAt',
            );
        });

        it('leaves every money field out for other roles', async () => {
            const result = await service.getDashboard({ includeMoney: false });

            expect(result).toEqual({
                expiringBatchCount: 0,
                expiryAlertDays: 7,
                totalProducts: 0,
                lowStockCount: 0,
                outOfStockCount: 0,
                recentRestocks: [],
                recentAdjustments: [],
            });
        });

        it('sends the contracts DashboardView keys, money keys to an admin only (#27)', async () => {
            const admin = await service.getDashboard({ includeMoney: true });
            const other = await service.getDashboard({ includeMoney: false });

            const none = { missing: [], unexpected: [] };
            expect(wireShapeDiff(admin, DASHBOARD_VIEW_SHAPE)).toEqual(none);
            expect(wireShapeDiff(other, DASHBOARD_VIEW_SHAPE)).toEqual(none);
            for (const key of DASHBOARD_MONEY_KEYS) {
                expect(admin).toHaveProperty(key);
                expect(other).not.toHaveProperty(key);
            }
        });

        it('does not even read money for other roles', async () => {
            await service.getDashboard({ includeMoney: false });

            // No sales count or revenue sum (#213), no sales feed query,
            // restocks without totalCost.
            expect(aggregate).not.toHaveBeenCalled();
            expect(salesFind).not.toHaveBeenCalled();
            expect(restockQuery.select).toHaveBeenCalledWith(
                RESTOCK_ACTIVITY_FIELDS,
            );
            expect(RESTOCK_ACTIVITY_FIELDS).not.toMatch(/totalCost/);
        });
    });

    describe('stock tiles (issue #16)', () => {
        beforeEach(() => {
            jest.setSystemTime(new Date('2026-01-05T02:00:00.000Z'));
        });

        it('keeps the product owner’s threshold of 10 in contracts', () => {
            expect(LOW_STOCK_THRESHOLD).toBe(10);
        });

        it('counts products exactly, not by the collection estimate', async () => {
            productCount.mockResolvedValue(42);

            const result = await service.getDashboard({ includeMoney: false });

            // Active products only, like the stock tiles (#213).
            expect(productCount).toHaveBeenCalledWith({
                isActive: { $ne: false },
            });
            expect(result.totalProducts).toBe(42);
        });

        it.each([true, false])(
            'reports low and out-of-stock counts (includeMoney: %s)',
            async (includeMoney) => {
                inventoryAggregate.mockResolvedValue([
                    { _id: null, lowStockCount: 4, outOfStockCount: 2 },
                ]);

                const result = await service.getDashboard({ includeMoney });

                expect(inventoryAggregate).toHaveBeenCalledWith(
                    stockAlertPipeline(),
                );
                expect(result).toMatchObject({
                    lowStockCount: 4,
                    outOfStockCount: 2,
                });
            },
        );

        it('reports zero for both when no row is at or below the threshold', async () => {
            const result = await service.getDashboard({ includeMoney: false });

            expect(result).toMatchObject({
                lowStockCount: 0,
                outOfStockCount: 0,
            });
        });

        describe('stockAlertPipeline', () => {
            const pipeline = stockAlertPipeline() as unknown as Array<
                Record<string, unknown>
            >;
            it('joins all stock rows before applying product-specific levels', () => {
                expect(pipeline[0]).toMatchObject({
                    $lookup: {
                        from: 'products',
                        localField: 'product',
                        foreignField: '_id',
                        as: 'product',
                    },
                });
                expect(pipeline[1]).toEqual({ $unwind: '$product' });
            });
            it('excludes archived products and keeps zero/negative stock in alert counting', () => {
                expect(pipeline[2]).toEqual({
                    $match: { 'product.isActive': { $ne: false } },
                });
                expect(pipeline[3]).toMatchObject({
                    $group: {
                        outOfStockCount: {
                            $sum: { $cond: [{ $lte: ['$stock', 0] }, 1, 0] },
                        },
                    },
                });
                expect(JSON.stringify(pipeline[3])).toContain('reorderLevel');
            });
        });
    });

    describe("expiry alerts and today's sales (#213)", () => {
        beforeEach(() => {
            jest.setSystemTime(new Date('2026-01-05T02:00:00.000Z'));
        });

        it('counts expiring lots at the configured window and reports it', async () => {
            const expiringCount = jest.fn().mockResolvedValue(3);
            Reflect.set(service, 'batches', {
                expiringCount,
            } as unknown as InventoryBatchService);
            Reflect.set(service, 'settings', {
                read: jest.fn().mockResolvedValue({
                    timezone: 'Asia/Manila',
                    expiryAlertDays: 30,
                }),
            } as unknown as SettingsService);

            const result = await service.getDashboard({ includeMoney: false });

            expect(expiringCount).toHaveBeenCalledWith({
                timezone: 'Asia/Manila',
                expiryAlertDays: 30,
            });
            expect(result).toMatchObject({
                expiringBatchCount: 3,
                expiryAlertDays: 30,
            });
            expect(wireShapeDiff(result, DASHBOARD_VIEW_SHAPE)).toEqual({
                missing: [],
                unexpected: [],
            });
        });

        it('falls back to the 7-day window without store settings', async () => {
            const expiringCount = jest.fn().mockResolvedValue(0);
            Reflect.set(service, 'batches', {
                expiringCount,
            } as unknown as InventoryBatchService);

            const result = await service.getDashboard({ includeMoney: true });

            expect(expiringCount).toHaveBeenCalledWith({
                timezone: 'Asia/Manila',
                expiryAlertDays: 7,
            });
            expect(result.expiryAlertDays).toBe(7);
        });

        it('gives the store-wide sales count to an admin only', async () => {
            const admin = await service.getDashboard({ includeMoney: true });
            const other = await service.getDashboard({ includeMoney: false });

            expect(admin.todaySalesCount).toBe(1);
            expect(other).not.toHaveProperty('todaySalesCount');
        });
    });

    describe('To do counts (#583)', () => {
        const TODO_KEYS = [
            'countsAwaitingApproval',
            'countsInProgress',
            'purchaseOrdersAwaitingDelivery',
            'purchaseOrderDrafts',
            'openShifts',
        ] as const;

        it.each([
            [
                [Role.Admin],
                {
                    countsAwaitingApproval: 2,
                    countsInProgress: 3,
                    purchaseOrdersAwaitingDelivery: 5,
                    purchaseOrderDrafts: 4,
                    openShifts: 6,
                },
            ],
            [[Role.Adjuster], { countsInProgress: 3 }],
            [
                [Role.Restocker],
                { purchaseOrdersAwaitingDelivery: 5, purchaseOrderDrafts: 4 },
            ],
            [
                [Role.Adjuster, Role.Restocker],
                {
                    countsInProgress: 3,
                    purchaseOrdersAwaitingDelivery: 5,
                    purchaseOrderDrafts: 4,
                },
            ],
            [[Role.UserManager], {}],
            [[Role.Supervisor, Role.Adjuster], { countsInProgress: 3 }],
        ])('roles %j get exactly %j', async (roles, expected) => {
            const result = await service.getDashboard({
                includeMoney: roles.includes(Role.Admin),
                roles,
            });
            const todo = Object.fromEntries(
                TODO_KEYS.filter((k) => k in result).map((k) => [k, result[k]]),
            );
            expect(todo).toEqual(expected);
            expect(wireShapeDiff(result, DASHBOARD_VIEW_SHAPE)).toEqual({
                missing: [],
                unexpected: [],
            });
        });

        it('counts by indexed status filters, nothing for a role without access', async () => {
            await service.getDashboard({
                includeMoney: true,
                roles: [Role.Admin],
            });
            expect(countCount).toHaveBeenCalledWith({ status: 'SUBMITTED' });
            expect(countCount).toHaveBeenCalledWith({ status: 'OPEN' });
            expect(poCount).toHaveBeenCalledWith({
                status: { $in: ['SENT', 'PARTIALLY_RECEIVED'] },
            });
            expect(poCount).toHaveBeenCalledWith({ status: 'DRAFT' });
            expect(shiftCount).toHaveBeenCalledWith({ status: 'OPEN' });

            countCount.mockClear();
            poCount.mockClear();
            shiftCount.mockClear();
            await service.getDashboard({
                includeMoney: false,
                roles: [Role.UserManager],
            });
            expect(countCount).not.toHaveBeenCalled();
            expect(poCount).not.toHaveBeenCalled();
            expect(shiftCount).not.toHaveBeenCalled();
        });
    });
});
