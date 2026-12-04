import { useAuthStore, Role } from '@/stores/auth';
import { writeStorage } from '@/utils/storage';
import { Color, useUIStore } from '@/stores/ui';
import { createRouter, createWebHistory } from 'vue-router';
import type { RouteLocation, RouteRecordRaw } from 'vue-router';
import {
    canOpenRoute,
    DASHBOARD_ROLES,
    homeRouteFor,
    type RouteAccessMeta,
} from './access';
import { pageTitle, routeTitle } from './page-title';
import { sectionByKey, type SectionKey } from './sections';

/** An old address (before #580) moved to a named route, query kept. */
function moved(name: string) {
    return (to: RouteLocation) => ({ name, query: to.query, hash: to.hash });
}

/**
 * A bare section address goes to the first tab the viewer can open (#580),
 * query kept (the old `/admin/products?…` lands on Products). With none,
 * the first tab: the guard then turns the viewer away as before. Signed
 * out, `roles` is empty and no tab qualifies, so the first tab is the
 * target and the guard sends the visitor to Login.
 */
function firstTab(key: SectionKey) {
    return (to: RouteLocation) => {
        const tabs = sectionByKey(key)?.tabs ?? [];
        const roles = useAuthStore().user?.roles ?? [];
        const tab =
            tabs.find((t) =>
                canOpenRoute(
                    router.resolve({ name: t.name }).meta as RouteAccessMeta,
                    roles,
                ),
            ) ?? tabs[0];
        return { name: tab.name, query: to.query, hash: to.hash };
    };
}

const routes: RouteRecordRaw[] = [
    // GUEST LAYOUT
    {
        path: '/',
        component: () => import('@/layouts/GuestLayout.vue'),
        children: [
            {
                path: '',
                redirect: { name: 'Login' },
            },
            {
                path: 'login',
                name: 'Login',
                component: () => import('@/views/Guest/Login.vue'),
                meta: {
                    title: 'Log in',
                    guest: true,
                    hideAppBar: true,
                    hideFooter: true,
                },
            },
        ],
    },

    // SELLER LAYOUT (SELLER role only)
    {
        path: '/seller',
        component: () => import('@/layouts/SellerLayout.vue'),
        meta: { requiresAuth: true, sellerOnly: true, roles: [Role.Seller] },
        children: [
            {
                path: '',
                name: 'SellerDashboard',
                component: () =>
                    import('@/views/User/Sales/SellerDashboard.vue'),
                meta: { title: 'Dashboard' },
            },
            {
                path: 'register',
                name: 'Sell',
                component: () => import('@/views/User/Sales/Sell.vue'),
                meta: { title: 'Register' },
            },
            {
                path: 'orders',
                name: 'Sales',
                component: () => import('@/views/User/Sales/Index.vue'),
                meta: {
                    title: 'Sales history',
                    description:
                        'With a shift open: its sales, or any sale of the last 30 days by number. Voids and refunds need a manager.',
                },
            },
        ],
    },

    // USER LAYOUT (management roles)
    {
        path: '/admin',
        component: () => import('@/layouts/UserLayout.vue'),
        meta: { requiresAuth: true },
        children: [
            {
                // Management roles only; money tiles are ADMIN-only (the
                // API leaves them out). See DASHBOARD_ROLES.
                path: '',
                name: 'Dashboard',
                component: () => import('@/views/User/Dashboard.vue'),
                meta: { title: 'Dashboard', roles: [...DASHBOARD_ROLES] },
            },
            {
                path: 'sales',
                component: () => import('@/views/User/SectionPage.vue'),
                meta: { section: 'sales' },
                children: [
                    { path: '', redirect: firstTab('sales') },
                    {
                        // Admins void and refund sales from here; sellers see the
                        // same view under /seller/orders.
                        path: 'history',
                        name: 'SalesHistory',
                        component: () => import('@/views/User/Sales/Index.vue'),
                        meta: {
                            title: 'Sales history',
                            description:
                                'Every sale, with payment, cashier and items. Open a sale to void or refund it.',
                            roles: [Role.Admin],
                        },
                    },
                    {
                        // Every cashier's shifts and Z-reads, and force-close
                        // (issue #2). The API's list, view and force-close routes
                        // are Admin-only too.
                        path: 'shifts',
                        name: 'Shifts',
                        component: () =>
                            import('@/views/User/Shifts/Index.vue'),
                        meta: {
                            title: 'Shifts',
                            description:
                                "Every cashier's shifts, newest first, with their close reports. Force-close a shift left open.",
                            roles: [Role.Admin],
                        },
                    },
                    {
                        path: 'reports',
                        name: 'Reports',
                        component: () =>
                            import('@/views/User/Reports/Index.vue'),
                        meta: {
                            title: 'Sales reports',
                            description:
                                'Sales, discounts, costs and margins for any date range, with CSV export.',
                            roles: [Role.Admin],
                        },
                    },
                ],
            },
            {
                path: 'products',
                component: () => import('@/views/User/SectionPage.vue'),
                meta: { section: 'products' },
                children: [
                    { path: '', redirect: firstTab('products') },
                    {
                        path: 'list',
                        name: 'Products',
                        component: () =>
                            import('@/views/User/Products/Index.vue'),
                        meta: {
                            title: 'Catalogue',
                            description:
                                'Every product with its stock. Restockers edit, archive and set low stock levels; only an admin changes prices.',
                            queryTitle: [
                                {
                                    key: 'lowStock',
                                    value: 'true',
                                    title: 'Low stock',
                                    description:
                                        'Active products at or below their low stock level, biggest shortfall first.',
                                },
                                {
                                    key: 'outOfStock',
                                    value: 'true',
                                    title: 'Out of stock',
                                    description:
                                        'Active products with no stock left, including negative stock.',
                                },
                            ],
                            roles: [Role.Restocker, Role.Adjuster, Role.Admin],
                        },
                    },
                    {
                        path: 'add',
                        name: 'Products/Add',
                        component: () =>
                            import('@/views/User/Products/Add.vue'),
                        meta: {
                            tab: 'Products',
                            title: 'Add products',
                            description:
                                "Add products with barcode, unit and price. A product's unit can't be changed later.",
                            roles: [Role.Restocker, Role.Admin],
                        },
                    },
                    {
                        path: 'expiring',
                        name: 'ProductsExpiring',
                        component: () =>
                            import('@/views/User/Products/Expiring.vue'),
                        meta: {
                            title: 'Expiring',
                            description:
                                'Batches with expiry dates, expiring soonest first. Expired stock is never sold.',
                            roles: [Role.Restocker, Role.Adjuster, Role.Admin],
                        },
                    },
                    {
                        // Inventory joined the Catalogue in #581: its old
                        // name redirects there with the same query, and its
                        // expiring deep link to the Expiring tab.
                        path: 'inventory',
                        name: 'Inventories',
                        redirect: (to) => ({
                            name:
                                to.query.expiring === 'true'
                                    ? 'ProductsExpiring'
                                    : 'Products',
                            query: to.query,
                            hash: to.hash,
                        }),
                    },
                    {
                        path: 'categories',
                        name: 'Categories',
                        component: () =>
                            import('@/views/User/Categories/Index.vue'),
                        meta: {
                            title: 'Categories',
                            description:
                                'Group products for filters and reports. Archiving a category keeps its products on sale.',
                            roles: [Role.Admin],
                        },
                    },
                ],
            },
            {
                path: 'purchasing',
                component: () => import('@/views/User/SectionPage.vue'),
                meta: { section: 'purchasing' },
                children: [
                    { path: '', redirect: firstTab('purchasing') },
                    {
                        path: 'orders',
                        name: 'PurchaseOrders',
                        component: () =>
                            import('@/views/User/PurchaseOrders/Index.vue'),
                        meta: {
                            title: 'Purchase orders',
                            description:
                                'Order stock from suppliers and receive it on arrival. Stock changes only when you receive.',
                            roles: [Role.Restocker, Role.Admin],
                        },
                    },
                    {
                        path: 'receipts',
                        name: 'Restocks',
                        component: () =>
                            import('@/views/User/Restock/Index.vue'),
                        meta: {
                            title: 'Receipts',
                            description:
                                'Every stock receipt, with supplier, quantities, costs and invoice numbers.',
                            roles: [Role.Restocker, Role.Admin],
                        },
                    },
                    {
                        path: 'receive',
                        name: 'Restocks/Add',
                        component: () => import('@/views/User/Restock/Add.vue'),
                        meta: {
                            tab: 'Restocks',
                            title: 'Receive stock',
                            description:
                                'Record goods received from a supplier. Stock goes up when you save.',
                            roles: [Role.Restocker, Role.Admin],
                        },
                    },
                    {
                        path: 'suppliers',
                        name: 'Suppliers',
                        component: () =>
                            import('@/views/User/Suppliers/Index.vue'),
                        meta: {
                            title: 'Suppliers',
                            description:
                                'The suppliers you buy from. Archive one instead of deleting it to keep its receipts.',
                            roles: [Role.Restocker, Role.Admin],
                        },
                    },
                ],
            },
            {
                path: 'stock-corrections',
                component: () => import('@/views/User/SectionPage.vue'),
                meta: { section: 'stock-corrections' },
                children: [
                    { path: '', redirect: firstTab('stock-corrections') },
                    {
                        path: 'counts',
                        name: 'StockCounts',
                        component: () =>
                            import('@/views/User/StockCounts/Index.vue'),
                        meta: {
                            title: 'Stock counts',
                            description:
                                "Count what's on the shelves. Stock changes only after an admin or supervisor approves the count.",
                            roles: [Role.Adjuster, Role.Admin],
                        },
                    },
                    {
                        path: 'adjustments',
                        name: 'Adjustments',
                        component: () =>
                            import('@/views/User/Adjustments/Index.vue'),
                        meta: {
                            title: 'Adjustments',
                            description:
                                'Every manual stock correction, with its reason and who made it.',
                            roles: [Role.Adjuster, Role.Admin],
                        },
                    },
                    {
                        path: 'adjustments/add',
                        name: 'Adjustments/Add',
                        component: () =>
                            import('@/views/User/Adjustments/Add.vue'),
                        meta: {
                            tab: 'Adjustments',
                            title: 'New adjustment',
                            description:
                                'Correct stock for damage, loss or miscounts. Each line needs a reason.',
                            roles: [Role.Adjuster, Role.Admin],
                        },
                    },
                ],
            },
            {
                path: 'manage',
                component: () => import('@/views/User/SectionPage.vue'),
                meta: { section: 'manage' },
                children: [
                    { path: '', redirect: firstTab('manage') },
                    {
                        path: 'users',
                        name: 'Users',
                        component: () => import('@/views/User/Users/Index.vue'),
                        meta: {
                            title: 'Users',
                            description:
                                'Add staff accounts and choose their roles. Only an admin manages admin and user-manager accounts and PINs.',
                            roles: [Role.UserManager, Role.Admin],
                        },
                    },
                    {
                        path: 'settings',
                        name: 'Settings',
                        component: () =>
                            import('@/views/User/Settings/Index.vue'),
                        meta: {
                            title: 'Store settings',
                            description:
                                "Your store's name, timezone and defaults. A timezone change needs all shifts closed and terminals released.",
                            roles: [Role.Admin],
                        },
                    },
                    {
                        path: 'audit',
                        name: 'AuditLog',
                        component: () => import('@/views/User/Audit/Index.vue'),
                        meta: {
                            title: 'Audit log',
                            description:
                                "Sensitive actions such as price changes, discounts and voids. Entries can't be edited or deleted in the app.",
                            roles: [Role.Admin],
                        },
                    },
                ],
            },
            {
                // The Roles page is a dialog on Users since #580.
                path: 'roles',
                name: 'Roles',
                redirect: (to) => ({
                    name: 'Users',
                    query: { ...to.query, roles: '1' },
                    hash: to.hash,
                }),
            },
            // Old addresses (before #580), with their query strings.
            { path: 'inventories', redirect: moved('Inventories') },
            { path: 'categories', redirect: moved('Categories') },
            { path: 'restocks', redirect: moved('Restocks') },
            { path: 'restocks/add', redirect: moved('Restocks/Add') },
            { path: 'purchase-orders', redirect: moved('PurchaseOrders') },
            { path: 'suppliers', redirect: moved('Suppliers') },
            { path: 'stock-counts', redirect: moved('StockCounts') },
            { path: 'adjustments', redirect: moved('Adjustments') },
            { path: 'adjustments/add', redirect: moved('Adjustments/Add') },
            { path: 'users', redirect: moved('Users') },
            { path: 'audit', redirect: moved('AuditLog') },
            { path: 'settings', redirect: moved('Settings') },
            { path: 'reports', redirect: moved('Reports') },
            { path: 'shifts', redirect: moved('Shifts') },
        ],
    },

    {
        path: '/:pathMatch(.*)*',
        // Unknown paths (#162). Known protected routes match above and
        // still send a logged-out visitor to Login.
        name: 'NotFound',
        component: () => import('@/views/NotFound.vue'),
        meta: { title: 'Page not found' },
    },
];

const router = createRouter({
    history: createWebHistory(),
    routes,
    scrollBehavior() {
        return { top: 0 };
    },
});

function homeFor(authStore: ReturnType<typeof useAuthStore>) {
    const home = homeRouteFor(authStore.user?.roles ?? []);

    if (home.name === 'Login') {
        // A session whose roles open no page (none, or only legacy ones).
        // Drop the local user now, synchronously, so the redirect to Login
        // is not bounced straight back here as "already logged in"; then
        // end the server session too (best-effort, as logout always is).
        authStore.user = null;
        writeStorage('user', null);
        void authStore.logout(
            'Your account has no access. Please log in again.',
        );
    }

    return home;
}

// Navigation Guard
router.beforeEach(async (to) => {
    const authStore = useAuthStore();
    const uiStore = useUIStore();
    // Decide on the server's current roles, not the localStorage copy: the
    // first navigation waits for the one-off profile fetch (later ones get
    // the settled promise). A 401 there has cleared the user, so a
    // protected route falls through to Login below; Login itself needs no
    // session, so this cannot loop.
    await authStore.initSession();
    const isAuthenticated = authStore.isAuthenticated;

    const requiresAuth = to.matched.some((r) => r.meta?.requiresAuth);

    if (requiresAuth && !isAuthenticated) {
        // The session is gone (cookie expired or cleared) without a
        // logout: drop the register state as logout does. Local only, no
        // navigation, so this cannot loop.
        authStore.resetRegister();
        uiStore.queueMessage(Color.ERROR, 'Please log in to continue');
        return { name: 'Login' };
    }

    // A temporary password (#361): the API refuses everything until it is
    // changed, so the account stays on Login, where the change is asked.
    if (isAuthenticated && authStore.user?.mustChangePassword) {
        return to.name === 'Login' ? true : { name: 'Login' };
    }

    // Logging out goes to Login before the session ends (requestLogout).
    if (
        to.name === 'Login' &&
        isAuthenticated &&
        !authStore.userLogoutPending
    ) {
        return homeFor(authStore);
    }

    // Seller-only routes need the SELLER role itself (ADMIN alone cannot
    // sell); other routes need ADMIN or one of their `roles`. The Roles
    // page's rows are checked against the same rule (role-pages.spec.ts).
    if (
        !canOpenRoute(to.meta as RouteAccessMeta, authStore.user?.roles ?? [])
    ) {
        uiStore.queueMessage(Color.INFO, 'You do not have access to that page');
        return homeFor(authStore);
    }

    return true;
});

// A route's `meta.title` names the tab. A cancelled or redirected
// navigation (a draft guard's "Stay") keeps the current page's title.
router.afterEach((to, _from, failure) => {
    if (failure) return;
    document.title = pageTitle(routeTitle(to));
});

export default router;
