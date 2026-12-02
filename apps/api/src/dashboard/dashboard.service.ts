import { SettingsService } from '../settings/settings.service';
import { Inject as InjectSettings } from '@nestjs/common';
import { InventoryBatchService } from '../inventory-man/batch/batch.service';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, PipelineStage } from 'mongoose';
import {
    COUNTED_SALES_FILTER,
    INTERNAL_SALE_FIELDS,
    Sales,
    type SaleRowDoc,
} from '../sales/sales.schema';
import { Inventory } from '../inventory-man/inventory/inventory.schema';
import { Product } from '../product/product.schema';
import {
    Restock,
    type RestockRowDoc,
} from '../inventory-man/restock/restock.schema';
import {
    Adjustment,
    type AdjustmentRowDoc,
} from '../inventory-man/adjustment/adjustment.schema';
import { calendarDateInZone, dayRangeInZone } from '../common/utils/timezone';
import { reorderLevelExpression } from '../inventory-man/inventory/reorder-query';
import type { NameRef } from '../common/wire';
import { Role } from '../auth/types';
import {
    OPEN_PURCHASE_ORDER_STATUSES,
    PurchaseOrderStatus,
    ShiftStatus,
    StockCountStatus,
} from '@grocery-pos/contracts';
import { StockCount } from '../stock-count/stock-count.schema';
import { PurchaseOrder } from '../purchase-order/purchase-order.schema';
import { Shift } from '../shift/shift.schema';

/**
 * A restock in the activity feed: for a non-admin only
 * `RESTOCK_ACTIVITY_FIELDS`, for an ADMIN the whole row.
 */
export type RestockActivityDoc = Pick<
    RestockRowDoc,
    '_id' | 'description' | 'restockedBy' | 'createdAt'
> &
    Partial<Pick<RestockRowDoc, 'totalCost' | 'updatedAt'>>;

/** What every dashboard role sees: stock and activity, no money. */
export interface DashboardStats {
    /** Active products (`isActive != false`), #213. */
    totalProducts: number;
    /** Lots of active products in stock, expiring within `expiryAlertDays` or expired. */
    expiringBatchCount?: number;
    expiryAlertDays?: number;
    /** Active products at or below their per-product reorder level, including zero/negative stock. */
    lowStockCount: number;
    /** Products with 0 (or fewer) units on hand. */
    outOfStockCount: number;
    /** Newest restocks; without `totalCost` unless the caller is ADMIN. */
    recentRestocks: RestockActivityDoc[];
    recentAdjustments: AdjustmentRowDoc[];
}

/** The money figures only ADMIN receives (issue #13). */
export interface DashboardMoney {
    /** Store-wide count of today's sales that were not reversed (#213). */
    todaySalesCount: number;
    /** Centavos. */
    todayRevenue: number;
    /** The newest sales store-wide, with their amounts and cashiers. */
    recentSales: SaleRowDoc[];
}

/**
 * The To do counts (#583). Each is present only for the roles that may act
 * on it today; absent for everyone else, like the money figures.
 */
export interface DashboardTodo {
    /** SUBMITTED stock counts. ADMIN. */
    countsAwaitingApproval: number;
    /** OPEN stock counts. ADJUSTER, ADMIN. */
    countsInProgress: number;
    /** SENT + PARTIALLY_RECEIVED purchase orders. RESTOCKER, ADMIN. */
    purchaseOrdersAwaitingDelivery: number;
    /** DRAFT purchase orders. RESTOCKER, ADMIN. */
    purchaseOrderDrafts: number;
    /** OPEN shifts of every cashier. ADMIN. */
    openShifts: number;
}

export type DashboardResponse = DashboardStats &
    Partial<DashboardMoney> &
    Partial<DashboardTodo>;

export interface DashboardOptions {
    /** Whether to include money figures: true for ADMIN only. */
    includeMoney: boolean;
    /** The caller's roles, for the To do counts (#583). None: no To do counts. */
    roles?: readonly Role[];
}

/** Which To do counts a caller receives (#583), by today's access. */
export function todoAccess(roles: readonly Role[]): {
    countApprovals: boolean;
    countsInProgress: boolean;
    purchaseOrders: boolean;
    openShifts: boolean;
} {
    const admin = roles.includes(Role.Admin);
    return {
        countApprovals: admin,
        countsInProgress: admin || roles.includes(Role.Adjuster),
        purchaseOrders: admin || roles.includes(Role.Restocker),
        openShifts: admin,
    };
}

/**
 * Restock fields a non-admin dashboard may see. A whitelist, so a money
 * field added to Restock later stays out by default.
 */
export const RESTOCK_ACTIVITY_FIELDS = '_id description restockedBy createdAt';

/** Alerts include zero/negative stock (owner #40); archived products and orphans are excluded. */
export function stockAlertPipeline(): PipelineStage[] {
    return [
        {
            $lookup: {
                from: 'products',
                localField: 'product',
                foreignField: '_id',
                pipeline: [
                    {
                        $project: {
                            _id: 1,
                            unit: 1,
                            isActive: 1,
                            reorderLevel: 1,
                        },
                    },
                ],
                as: 'product',
            },
        },
        { $unwind: '$product' },
        { $match: { 'product.isActive': { $ne: false } } },
        {
            $group: {
                _id: null,
                lowStockCount: {
                    $sum: {
                        $cond: [
                            { $lte: ['$stock', reorderLevelExpression()] },
                            1,
                            0,
                        ],
                    },
                },
                outOfStockCount: {
                    $sum: { $cond: [{ $lte: ['$stock', 0] }, 1, 0] },
                },
            },
        },
    ];
}

@Injectable()
export class DashboardService {
    constructor(
        @InjectModel(Sales.name) private salesModel: Model<Sales>,
        @InjectModel(Inventory.name) private inventoryModel: Model<Inventory>,
        @InjectModel(Product.name) private productModel: Model<Product>,
        @InjectModel(Restock.name) private restockModel: Model<Restock>,
        @InjectModel(Adjustment.name)
        private adjustmentModel: Model<Adjustment>,
        private batches: InventoryBatchService,
        @InjectSettings(SettingsService)
        private settings: SettingsService,
        @InjectModel(StockCount.name)
        private stockCountModel: Model<StockCount>,
        @InjectModel(PurchaseOrder.name)
        private purchaseOrderModel: Model<PurchaseOrder>,
        @InjectModel(Shift.name) private shiftModel: Model<Shift>,
    ) {}

    /** The To do counts the roles may see (#583), exact and status-indexed. */
    private async todo(
        roles: readonly Role[],
    ): Promise<Partial<DashboardTodo>> {
        const access = todoAccess(roles);
        const count = <T>(
            enabled: boolean,
            model: Model<T>,
            filter: Record<string, unknown>,
        ): Promise<number | undefined> =>
            enabled
                ? model.countDocuments(filter).exec()
                : Promise.resolve(undefined);
        const [
            countsAwaitingApproval,
            countsInProgress,
            purchaseOrdersAwaitingDelivery,
            purchaseOrderDrafts,
            openShifts,
        ] = await Promise.all([
            count(access.countApprovals, this.stockCountModel, {
                status: StockCountStatus.SUBMITTED,
            }),
            count(access.countsInProgress, this.stockCountModel, {
                status: StockCountStatus.OPEN,
            }),
            count(access.purchaseOrders, this.purchaseOrderModel, {
                status: { $in: [...OPEN_PURCHASE_ORDER_STATUSES] },
            }),
            count(access.purchaseOrders, this.purchaseOrderModel, {
                status: PurchaseOrderStatus.DRAFT,
            }),
            count(access.openShifts, this.shiftModel, {
                status: ShiftStatus.OPEN,
            }),
        ]);
        const todo: Partial<DashboardTodo> = {};
        if (countsAwaitingApproval !== undefined)
            todo.countsAwaitingApproval = countsAwaitingApproval;
        if (countsInProgress !== undefined)
            todo.countsInProgress = countsInProgress;
        if (purchaseOrdersAwaitingDelivery !== undefined)
            todo.purchaseOrdersAwaitingDelivery =
                purchaseOrdersAwaitingDelivery;
        if (purchaseOrderDrafts !== undefined)
            todo.purchaseOrderDrafts = purchaseOrderDrafts;
        if (openShifts !== undefined) todo.openShifts = openShifts;
        return todo;
    }

    /**
     * The dashboard figures. Without `includeMoney` nothing in centavos is
     * read or returned: no revenue sum, no recent-sales feed (a sale is a
     * money record, and other cashiers' sales are not a non-admin's to
     * browse; see SalesService.getAll), and restocks without `totalCost`.
     */
    async getDashboard({
        includeMoney,
        roles = [],
    }: DashboardOptions): Promise<DashboardResponse> {
        const settings = await this.settings.read();
        const timeZone = settings.timezone;
        const expiryAlertDays = settings.expiryAlertDays;
        const { start: startOfDay, end: endOfDay } = dayRangeInZone(
            calendarDateInZone(new Date(), timeZone),
            timeZone,
        );

        const restocks = this.restockModel
            .find()
            .sort({ createdAt: -1 })
            .limit(5);
        restocks.select(
            RESTOCK_ACTIVITY_FIELDS +
                (includeMoney ? ' totalCost updatedAt' : ''),
        );

        const [
            totalProducts,
            stockAlertAgg,
            todaySalesAgg,
            recentSales,
            recentRestocks,
            recentAdjustments,
            todo,
        ] = await Promise.all([
            // Exact: a user-facing figure (issue #16); active only (#213).
            this.productModel.countDocuments({ isActive: { $ne: false } }),
            this.inventoryModel.aggregate<{
                lowStockCount: number;
                outOfStockCount: number;
            }>(stockAlertPipeline()),
            // Today's sales are ADMIN-only (#213): not even read otherwise.
            includeMoney
                ? this.salesModel.aggregate<{ count: number; revenue: number }>(
                      [
                          {
                              $match: {
                                  $or: [
                                      {
                                          soldAt: {
                                              $gte: startOfDay,
                                              $lt: endOfDay,
                                          },
                                      },
                                      {
                                          soldAt: { $exists: false },
                                          createdAt: {
                                              $gte: startOfDay,
                                              $lt: endOfDay,
                                          },
                                      },
                                  ],
                                  // Voided and refunded sales are not revenue.
                                  ...COUNTED_SALES_FILTER,
                              },
                          },
                          {
                              $group: {
                                  _id: null,
                                  count: { $sum: 1 },
                                  revenue: { $sum: '$amount' },
                              },
                          },
                      ],
                  )
                : Promise.resolve([]),
            includeMoney
                ? this.salesModel
                      .find({}, INTERNAL_SALE_FIELDS)
                      .sort({ createdAt: -1 })
                      .limit(5)
                      .populate<{ cashier: NameRef | null }>({
                          path: 'cashier',
                          select: 'name',
                      })
                      .lean<SaleRowDoc[]>()
                : Promise.resolve(null),
            restocks
                .populate<{ restockedBy: NameRef | null }>({
                    path: 'restockedBy',
                    select: 'name',
                })
                .lean<RestockActivityDoc[]>(),
            this.adjustmentModel
                .find()
                .sort({ createdAt: -1 })
                .limit(5)
                .populate<{ adjustedBy: NameRef | null }>({
                    path: 'adjustedBy',
                    select: 'name',
                })
                .lean<AdjustmentRowDoc[]>(),
            this.todo(roles),
        ]);

        const todaySales = todaySalesAgg[0];
        const stockAlerts = stockAlertAgg[0];

        const stats: DashboardStats = {
            totalProducts,
            expiringBatchCount: await this.batches.expiringCount({
                timezone: timeZone,
                expiryAlertDays,
            }),
            expiryAlertDays,
            lowStockCount: stockAlerts?.lowStockCount ?? 0,
            outOfStockCount: stockAlerts?.outOfStockCount ?? 0,
            recentRestocks,
            recentAdjustments,
        };

        if (!includeMoney) return { ...stats, ...todo };

        return {
            ...stats,
            ...todo,
            todaySalesCount: todaySales?.count ?? 0,
            todayRevenue: todaySales?.revenue ?? 0,
            recentSales: recentSales ?? [],
        };
    }
}
