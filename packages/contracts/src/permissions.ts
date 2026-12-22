import { ASSIGNABLE_ROLES, holdsRole, Role } from './roles.js';

/**
 * What each role may do (issue #24). `roles` is what the API enforces
 * today; `appRoles` and `pages` say what the app offers, which is what the
 * client's Roles page shows (product decision, 2026-09-25). The API's
 * `role-permissions.spec.ts` checks `roles` against every controller's
 * `@Roles(...)`, so the table cannot drift from the server:
 *
 * - every route listed under a permission has exactly `roles` as its
 *   effective `@Roles(...)` (the handler's, else the controller's);
 * - every route that is not `@Public()` is listed under some permission;
 * - a permission is `ownRoleOnly` exactly when its routes are
 *   `@RequireOwnRole(...)` rather than `@Roles(...)`.
 *
 * ADMIN holds every role (`holdsRole`, as in RoleGuard), so a permission
 * whose `roles` do not name ADMIN is still the ADMIN's too, unless it is
 * `ownRoleOnly`: selling and running a cash shift need the SELLER role
 * itself, so an admin account also needs SELLER to sell (issue #84).
 */
export interface Permission {
    /** Shown on the Roles page. */
    label: string;
    /** The roles the server lets through, before ADMIN's implied access. */
    roles: readonly Role[];
    /**
     * ADMIN alone does not grant it: the caller must hold one of `roles`
     * itself (the routes are `@RequireOwnRole(...)` on the API, #84).
     */
    ownRoleOnly?: boolean;
    /** `METHOD /path` of the routes, without the global `/v1` prefix. */
    routes: readonly string[];
    /**
     * Set when the rule lives inside a handler or service rather than in
     * `@Roles(...)`: names the check, so a reader can find it.
     */
    enforcedBy?: string;
    /**
     * The client pages (route names) that offer this. The client's
     * `role-pages.spec.ts` checks that every role shown the row can open
     * at least one of them.
     */
    pages?: readonly string[];
    /**
     * The roles the Roles page shows it for, exactly as listed: ADMIN is not
     * implied, since the client's seller pages need the SELLER role itself.
     * Absent: every role that holds one of `roles`. Empty: no screen yet,
     * so the page hides it until one exists.
     */
    appRoles?: readonly Role[];
}

export const PERMISSIONS: Permission[] = [
    {
        label: 'Read store identity, settings and date',
        roles: ASSIGNABLE_ROLES,
        routes: ['GET /settings', 'GET /settings/today'],
        appRoles: [],
    },
    {
        label: 'Manage store settings',
        roles: [Role.Admin],
        routes: ['PATCH /settings'],
        pages: ['Settings'],
    },
    {
        label: 'Read the store GCash QR',
        roles: [Role.Seller, Role.Admin],
        routes: ['GET /settings/gcash-qr'],
        // No seller screen until the customer display (#603).
        appRoles: [],
    },
    {
        label: 'Upload, replace or remove the store GCash QR',
        roles: [Role.Admin],
        routes: ['POST /settings/gcash-qr', 'POST /settings/gcash-qr/remove'],
        pages: ['Settings'],
    },
    {
        label: 'View sensitive-action audit log',
        roles: [Role.Admin],
        routes: ['GET /audit'],
        pages: ['AuditLog'],
    },
    {
        label: 'View stock movement history',
        roles: [Role.Restocker, Role.Adjuster],
        routes: [
            'GET /products/:id/movements',
            'GET /products/:id/movements/integrity',
        ],
        pages: ['Products'],
    },
    {
        label: 'View sales reports and export CSV',
        roles: [Role.Admin],
        routes: [
            'GET /reports/options',
            'GET /reports/sales',
            'GET /reports/sales.csv',
        ],
        pages: ['Reports'],
    },
    {
        label: 'Count stock with manager approval',
        roles: [Role.Adjuster],
        routes: [
            'GET /stock-counts',
            'GET /stock-counts/:id',
            'POST /stock-counts',
            'PATCH /stock-counts/:id',
            'POST /stock-counts/:id/submit',
            'POST /stock-counts/:id/cancel',
            'POST /stock-counts/:id/approve',
        ],
        pages: ['StockCounts'],
    },
    {
        label: 'Review inventory batches and expiry',
        roles: [Role.Restocker, Role.Adjuster],
        routes: [
            'GET /inventories/expiring',
            'GET /inventories/batches',
            'GET /inventories/expiry-tracking',
        ],
        pages: ['ProductsExpiring'],
    },
    {
        label: 'Manage suppliers and receipt cost defaults',
        roles: [Role.Restocker],
        routes: [
            'GET /suppliers',
            'GET /suppliers/costs',
            'POST /suppliers',
            'PATCH /suppliers/:id',
            'DELETE /suppliers/:id',
        ],
        pages: ['Suppliers'],
    },
    {
        label: 'Manage and receive purchase orders',
        roles: [Role.Restocker],
        routes: [
            'GET /purchase-orders',
            'GET /purchase-orders/:id',
            'POST /purchase-orders',
            'PATCH /purchase-orders/:id',
            'POST /purchase-orders/:id/send',
            'POST /purchase-orders/:id/cancel',
            'POST /purchase-orders/:id/receive',
        ],
        pages: ['PurchaseOrders'],
    },

    {
        label: 'Manage categories',
        roles: [Role.Admin],
        routes: [
            'POST /categories',
            'PATCH /categories/:id',
            'DELETE /categories/:id',
        ],
        pages: ['Categories'],
    },
    {
        label: 'Look up categories',
        roles: [Role.Restocker, Role.Adjuster],
        routes: ['GET /categories'],
        pages: ['Products'],
    },
    {
        label: 'Prepare and sync offline cash sales',
        roles: [Role.Seller],
        ownRoleOnly: true,
        routes: [
            'POST /offline/lease',
            'GET /offline/catalog',
            'POST /offline/leases/:id/release',
            'POST /offline/sync',
        ],
        pages: ['Sell'],
        appRoles: [Role.Seller],
    },
    {
        label: 'Reconcile collected offline cash',
        roles: [Role.Admin],
        routes: ['POST /offline/reconcile'],
        pages: ['Dashboard'],
    },
    {
        label: 'Change own password',
        roles: ASSIGNABLE_ROLES,
        // `POST /auth/reauth` re-enters the own password for a step-up
        // before sensitive account changes (#310).
        routes: [
            'GET /users/profile',
            'PATCH /users/me/password',
            'POST /auth/reauth',
        ],
        // The profile menu's "Change password" dialog (#88), in both
        // layouts, so on every signed-in page: listed here as each role's
        // home page (the admin dashboard, or the seller dashboard).
        pages: ['Dashboard', 'SellerDashboard'],
        appRoles: ASSIGNABLE_ROLES.filter((r) => r !== Role.Supervisor),
    },
    {
        label: 'Stock dashboard',
        roles: [Role.Adjuster, Role.Restocker, Role.UserManager],
        routes: ['GET /dashboard'],
        pages: ['Dashboard'],
    },
    {
        label: 'Sales figures on the dashboard',
        roles: [Role.Admin],
        routes: [],
        enforcedBy: 'DashboardController.getDashboard (includeMoney)',
        pages: ['Dashboard'],
    },
    {
        label: 'Look up products',
        roles: [Role.Restocker, Role.Adjuster, Role.Seller],
        routes: ['GET /products/matches', 'GET /products/:EAN'],
        pages: ['Sell', 'Products/Add', 'Restocks/Add', 'Adjustments/Add'],
    },
    {
        label: 'Run own cash shift',
        roles: [Role.Seller],
        // An admin account also needs SELLER (#84).
        ownRoleOnly: true,
        routes: [
            'POST /shifts',
            'GET /shifts/current',
            'POST /shifts/current/drawer',
            'POST /shifts/current/close',
            'GET /shifts/last-closed',
        ],
        pages: ['SellerDashboard'],
    },
    {
        label: 'Sell at the register',
        roles: [Role.Seller],
        // An admin account also needs SELLER (#84).
        ownRoleOnly: true,
        routes: ['POST /sales'],
        pages: ['Sell'],
    },
    {
        label: 'View own sales in the open shift',
        roles: [Role.Seller],
        routes: ['GET /sales', 'GET /sales/details/:sales'],
        pages: ['Sales'],
        // The /seller pages need the SELLER role itself (router sellerOnly).
        appRoles: [Role.Seller],
    },
    {
        label: 'View all sales',
        roles: [Role.Admin],
        routes: [],
        enforcedBy: 'saleScope (sales.service.ts)',
        pages: ['SalesHistory'],
    },
    {
        label: 'Void and refund any sale with manager approval',
        // A SELLER: any cashier's sale from the last
        // SELLER_REVERSAL_WINDOW_DAYS, paid from their own open shift on
        // this terminal (#526); older sales are ADMIN only.
        roles: [Role.Seller, Role.Admin],
        routes: ['POST /sales/:id/void', 'POST /sales/:id/refund'],
        pages: ['Sales', 'SalesHistory'],
        appRoles: [Role.Seller, Role.Admin],
    },
    {
        label: 'Request manager approval',
        roles: [Role.Seller, Role.Admin, Role.Adjuster],
        routes: ['POST /auth/override'],
        pages: ['Sell', 'Sales', 'SalesHistory', 'StockCounts'],
        appRoles: [Role.Seller, Role.Admin, Role.Adjuster],
    },
    {
        label: 'Set or remove manager PINs',
        roles: [Role.Admin],
        routes: ['PATCH /users/:id/override-pin'],
        pages: ['Users'],
    },
    {
        label: 'Approve sale reversals (PIN)',
        roles: [Role.Admin, Role.Supervisor],
        routes: [],
        enforcedBy: 'ManagerOverrideService.issue and consume',
        appRoles: [],
    },
    {
        label: 'View and force-close shifts',
        roles: [Role.Admin],
        routes: [
            'GET /shifts',
            'GET /shifts/terminals',
            'GET /shifts/:id',
            'POST /shifts/:id/close',
        ],
        pages: ['Shifts'],
    },
    {
        label: 'View products',
        roles: [Role.Restocker, Role.Adjuster],
        routes: ['GET /products'],
        pages: ['Products'],
    },
    {
        label: 'Add products',
        // Restocker and Admin only (#83).
        roles: [Role.Restocker],
        routes: ['POST /products/bulk', 'GET /products/ensureValid'],
        pages: ['Products/Add'],
    },
    {
        label: 'Edit product details (not price)',
        // Restocker and Admin only (#83).
        roles: [Role.Restocker],
        routes: ['PATCH /products'],
        // No screen until #38.
        appRoles: [],
    },
    {
        label: 'Change prices',
        roles: [Role.Admin],
        routes: [],
        enforcedBy: 'assertMayChangePrices (product.service.ts)',
        // No screen until #38.
        appRoles: [],
    },
    {
        label: 'View inventory',
        roles: [Role.Restocker, Role.Adjuster],
        routes: ['GET /inventories'],
        pages: ['Products'],
    },
    {
        label: 'Create and view restocks',
        roles: [Role.Restocker],
        routes: [
            'POST /restocks',
            'GET /restocks',
            'GET /restocks/details/:restock',
            'GET /restocks/users',
        ],
        pages: ['Restocks', 'Restocks/Add'],
    },
    {
        label: 'Create and view adjustments',
        roles: [Role.Adjuster],
        routes: [
            'POST /adjustments',
            'GET /adjustments',
            'GET /adjustments/details/:adjustment',
            'GET /adjustments/users',
        ],
        pages: ['Adjustments', 'Adjustments/Add'],
    },
    {
        label: 'Manage seller, adjuster and restocker accounts',
        roles: [Role.UserManager],
        routes: ['GET /users', 'POST /users', 'PATCH /users'],
        pages: ['Users'],
    },
    {
        label: "Manage admin and user manager accounts, reset others' passwords",
        roles: [Role.Admin],
        routes: [],
        enforcedBy:
            'user.policy.ts (canManageUser, canGrantRole; assertCanUpdate rule 4 for password resets)',
        pages: ['Users'],
    },
];

/** What the server lets someone holding only `role` do, in table order. */
export function permissionsOf(role: Role): Permission[] {
    return PERMISSIONS.filter((p) =>
        p.ownRoleOnly
            ? p.roles.includes(role)
            : p.roles.some((r) => holdsRole([role], r)),
    );
}

/**
 * What the app offers someone holding only `role`, in table order: the
 * Roles page's rows. A subset of `permissionsOf(role)`.
 */
export function appPermissionsOf(role: Role): Permission[] {
    return permissionsOf(role).filter((p) =>
        p.appRoles ? p.appRoles.includes(role) : true,
    );
}
