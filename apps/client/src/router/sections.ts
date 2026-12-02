import type { RouteLocationRaw } from 'vue-router';

/**
 * The admin sections (#580, tracking #587): each sidebar entry past Home
 * is a section page with a title, a bar of tabs (child routes, their
 * names unchanged) and header actions. Who sees a tab or an action is
 * the router's own rule (`canOpenRoute` on the target route's meta).
 */
export type SectionKey =
    'sales' | 'products' | 'purchasing' | 'stock-corrections' | 'manage';

export interface SectionTab {
    /** The child route's name. */
    name: string;
    label: string;
}

export interface SectionAction {
    label: string;
    /** The route whose access decides who sees the action. */
    name: string;
    to: RouteLocationRaw;
    testid: string;
}

export interface AdminSection {
    key: SectionKey;
    title: string;
    path: string;
    tabs: SectionTab[];
    actions: SectionAction[];
}

export const ADMIN_SECTIONS: readonly AdminSection[] = [
    {
        key: 'sales',
        title: 'Sales',
        path: '/admin/sales',
        tabs: [
            { name: 'SalesHistory', label: 'Sales' },
            { name: 'Shifts', label: 'Shifts' },
            { name: 'Reports', label: 'Reports' },
        ],
        actions: [],
    },
    {
        key: 'products',
        title: 'Products',
        path: '/admin/products',
        tabs: [
            { name: 'Products', label: 'Catalogue' },
            { name: 'ProductsExpiring', label: 'Expiring' },
            { name: 'Categories', label: 'Categories' },
        ],
        actions: [
            {
                label: 'Add products',
                name: 'Products/Add',
                to: { name: 'Products/Add' },
                testid: 'section-add-products',
            },
        ],
    },
    {
        key: 'purchasing',
        title: 'Purchasing',
        path: '/admin/purchasing',
        tabs: [
            { name: 'PurchaseOrders', label: 'Purchase orders' },
            { name: 'Restocks', label: 'Receipts' },
            { name: 'Suppliers', label: 'Suppliers' },
        ],
        actions: [
            {
                label: 'Receive stock',
                name: 'Restocks/Add',
                to: { name: 'Restocks/Add' },
                testid: 'section-receive-stock',
            },
            {
                label: 'New purchase order',
                name: 'PurchaseOrders',
                to: { name: 'PurchaseOrders', query: { new: '1' } },
                testid: 'section-new-purchase-order',
            },
        ],
    },
    {
        key: 'stock-corrections',
        title: 'Stock corrections',
        path: '/admin/stock-corrections',
        tabs: [
            { name: 'StockCounts', label: 'Counts' },
            { name: 'Adjustments', label: 'Adjustments' },
        ],
        actions: [
            {
                label: 'New count',
                name: 'StockCounts',
                to: { name: 'StockCounts', query: { new: '1' } },
                testid: 'section-new-count',
            },
            {
                label: 'Adjust stock',
                name: 'Adjustments/Add',
                to: { name: 'Adjustments/Add' },
                testid: 'section-adjust-stock',
            },
        ],
    },
    {
        key: 'manage',
        title: 'Admin',
        path: '/admin/manage',
        tabs: [
            { name: 'Users', label: 'Users' },
            { name: 'Settings', label: 'Store settings' },
            { name: 'AuditLog', label: 'Audit log' },
        ],
        actions: [],
    },
];

export function sectionByKey(key: unknown): AdminSection | undefined {
    return ADMIN_SECTIONS.find((s) => s.key === key);
}

declare module 'vue-router' {
    interface RouteMeta {
        /** The admin section a route belongs to (#580). */
        section?: SectionKey;
        /**
         * A page without a tab of its own (an add page): the tab shown as
         * current, and the target of its Back link.
         */
        tab?: string;
    }
}
