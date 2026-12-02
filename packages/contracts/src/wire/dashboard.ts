import type { WireShape } from '../wire-shape.js';
import type { AdjustmentRow, RestockRow } from './catalog.js';
import type { SaleRow } from './sales.js';

/**
 * A restock in the dashboard's activity feed. For a non-admin the API
 * sends only these fields (`RESTOCK_ACTIVITY_FIELDS`): never `totalCost`.
 * An ADMIN gets the whole row.
 */
export type RestockActivity = Pick<
    RestockRow,
    '_id' | 'description' | 'restockedBy' | 'createdAt'
> &
    Partial<Pick<RestockRow, 'totalCost' | 'updatedAt'>>;

export const RESTOCK_ACTIVITY_SHAPE: WireShape<RestockActivity> = {
    _id: 'required',
    description: 'required',
    restockedBy: 'required',
    createdAt: 'required',
    totalCost: 'optional',
    updatedAt: 'optional',
};

/**
 * `GET /dashboard`. Money is ADMIN-only and left out on the server for
 * every other role (issue #13): `todayRevenue` and `recentSales` are
 * absent, and `recentRestocks` carry no `totalCost`.
 */
export interface DashboardView {
    /** Lots of active products in stock, expiring within `expiryAlertDays` or expired. */
    expiringBatchCount?: number;
    /** The store's expiry alert window the count used (#213). */
    expiryAlertDays?: number;
    totalProducts: number;
    /** Active products at or below their reorder level. */
    lowStockCount: number;
    /** Products with 0 (or fewer) units on hand. */
    outOfStockCount: number;
    /** Store-wide count of today's sales that were not reversed. ADMIN only (#213). */
    todaySalesCount?: number;
    /** Newest first, at most 5. */
    recentRestocks: RestockActivity[];
    /** Newest first, at most 5. */
    recentAdjustments: AdjustmentRow[];
    /** Centavos. ADMIN only. */
    todayRevenue?: number;
    /** Newest first, at most 5. ADMIN only. */
    recentSales?: SaleRow[];
    /** To do (#583): SUBMITTED stock counts. ADMIN only. */
    countsAwaitingApproval?: number;
    /** To do (#583): OPEN stock counts. ADJUSTER, ADMIN. */
    countsInProgress?: number;
    /** To do (#583): SENT + PARTIALLY_RECEIVED purchase orders. RESTOCKER, ADMIN. */
    purchaseOrdersAwaitingDelivery?: number;
    /** To do (#583): DRAFT purchase orders. RESTOCKER, ADMIN. */
    purchaseOrderDrafts?: number;
    /** To do (#583): OPEN shifts, every cashier. ADMIN only. */
    openShifts?: number;
}

export const DASHBOARD_VIEW_SHAPE: WireShape<DashboardView> = {
    expiringBatchCount: 'optional',
    expiryAlertDays: 'optional',
    totalProducts: 'required',
    lowStockCount: 'required',
    outOfStockCount: 'required',
    todaySalesCount: 'optional',
    recentRestocks: 'required',
    recentAdjustments: 'required',
    todayRevenue: 'optional',
    recentSales: 'optional',
    countsAwaitingApproval: 'optional',
    countsInProgress: 'optional',
    purchaseOrdersAwaitingDelivery: 'optional',
    purchaseOrderDrafts: 'optional',
    openShifts: 'optional',
};

/** The dashboard keys only an ADMIN receives. */
export const DASHBOARD_MONEY_KEYS = [
    'todayRevenue',
    'recentSales',
    'todaySalesCount',
] as const;
