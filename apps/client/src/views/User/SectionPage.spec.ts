import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type App, createApp, defineAsyncComponent, h, nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { RouterView } from 'vue-router';
import { Role } from '@grocery-pos/contracts';

vi.mock('@/axios', () => ({ default: { get: vi.fn(), post: vi.fn() } }));

// The layout and tab pages are stubs; each tab renders a PageFrame, so the
// section's own h1 and the tab's summary can be checked together. It is
// loaded with the router (after resetModules), so both share one module
// graph and the section's provide reaches it.
const PageFrame = defineAsyncComponent(
    () => import('@/components/ui/PageFrame.vue'),
);
const tab = {
    default: {
        render: () => h(PageFrame, null, { default: () => h('p', 'tab') }),
    },
};
const layout = {
    default: { render: () => h(RouterView) },
};
vi.mock('@/layouts/UserLayout.vue', () => layout);
for (const view of [
    'Dashboard',
    'Products/Expiring',
    'Products/Index',
    'Products/Add',
    'Categories/Index',
    'Restock/Index',
    'Restock/Add',
    'PurchaseOrders/Index',
    'Suppliers/Index',
    'StockCounts/Index',
    'Adjustments/Index',
    'Adjustments/Add',
    'Users/Index',
    'Settings/Index',
    'Audit/Index',
    'Sales/Index',
    'Shifts/Index',
    'Reports/Index',
])
    vi.doMock(`@/views/User/${view}.vue`, () => tab);

let app: App | null = null;

async function flush() {
    for (let i = 0; i < 5; i++) await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (let i = 0; i < 5; i++) await nextTick();
}

async function mountAt(path: string, roles: Role[]) {
    localStorage.setItem('user', JSON.stringify({ username: 'u', roles }));
    Object.defineProperty(document, 'cookie', {
        configurable: true,
        get: () => 'dummy=true',
    });
    vi.resetModules();
    const pinia = createPinia();
    setActivePinia(pinia);
    const { default: router } = await import('@/router');
    await router.push(path);
    const host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(RouterView);
    app.use(pinia);
    app.use(router);
    app.mount(host);
    await flush();
    // The async PageFrame loads in real time.
    await vi.waitFor(() => {
        if (!document.querySelector('[data-testid="page-frame"]'))
            throw new Error('no page frame yet');
    });
    return router;
}

const tabs = () =>
    [...document.querySelectorAll<HTMLAnchorElement>('nav a')].map((a) =>
        a.textContent!.trim(),
    );
const actions = () =>
    [
        ...document.querySelectorAll<HTMLAnchorElement>(
            '[data-testid="section-actions"] a',
        ),
    ].map((a) => a.textContent!.trim());

beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
});
afterEach(() => {
    app?.unmount();
    app = null;
    document.body.innerHTML = '';
    localStorage.clear();
});

describe('section page (#580)', () => {
    it('has one h1, the section title, and the tab summary under the bar', async () => {
        await mountAt('/admin/purchasing/receipts', [Role.Admin]);
        const h1s = [...document.querySelectorAll('h1')];
        expect(h1s.map((e) => e.textContent!.trim())).toEqual(['Purchasing']);
        expect(document.body.textContent).toContain(
            'Every stock receipt, with supplier',
        );
        expect(document.title).toBe('Receipts · Grocery POS');
    });

    it('shows navigation links, not a tablist, the current one aria-current and 44px', async () => {
        await mountAt('/admin/purchasing/receipts', [Role.Admin]);
        const nav = document.querySelector('[data-testid="section-tabs"]')!;
        expect(nav.tagName).toBe('NAV');
        expect(nav.getAttribute('aria-label')).toBe('Purchasing pages');
        expect(document.querySelector('[role="tablist"]')).toBeNull();
        expect(nav.className).toContain('overflow-x-auto');
        expect(tabs()).toEqual(['Purchase orders', 'Receipts', 'Suppliers']);
        const links = [...nav.querySelectorAll('a')];
        expect(links.map((a) => a.getAttribute('aria-current'))).toEqual([
            null,
            'page',
            null,
        ]);
        for (const a of links) expect(a.className).toMatch(/\bmin-h-11\b/);
        expect(links[0].getAttribute('href')).toBe('/admin/purchasing/orders');
    });

    it('never scrolls the tab strip vertically and keeps focus rings inside it (#634)', async () => {
        await mountAt('/admin/purchasing/receipts', [Role.Admin]);
        const nav = document.querySelector('[data-testid="section-tabs"]')!;
        expect(nav.className).toMatch(/\boverflow-x-auto\b/);
        expect(nav.className).toMatch(/\boverflow-y-hidden\b/);
        expect(nav.className).toContain('[scrollbar-width:none]');
        for (const a of nav.querySelectorAll('a')) {
            expect(a.className).toMatch(/\bmin-h-11\b/);
            expect(a.className).toContain('focus-visible:-outline-offset-2!');
        }
    });

    it.each([
        [[Role.Admin], ['Catalogue', 'Expiring', 'Categories']],
        [[Role.Restocker], ['Catalogue', 'Expiring']],
        [[Role.Adjuster], ['Catalogue', 'Expiring']],
    ])('shows %j only the Products tabs it can open', async (roles, shown) => {
        await mountAt('/admin/products/list', roles);
        expect(tabs()).toEqual(shown);
    });

    it('shows a title without a tab bar when one tab is visible', async () => {
        await mountAt('/admin/manage/users', [Role.UserManager]);
        expect(document.querySelector('h1')!.textContent!.trim()).toBe('Admin');
        expect(
            document.querySelector('[data-testid="section-tabs"]'),
        ).toBeNull();
    });

    it.each([
        ['/admin/products/list', [Role.Admin], ['Add products']],
        ['/admin/products/list', [Role.Adjuster], []],
        [
            '/admin/purchasing/orders',
            [Role.Restocker],
            ['Receive stock', 'New purchase order'],
        ],
        [
            '/admin/stock-corrections/adjustments',
            [Role.Adjuster],
            ['New count', 'Adjust stock'],
        ],
        ['/admin/sales/history', [Role.Admin], []],
    ])('offers on %s to %j the actions %j', async (path, roles, shown) => {
        await mountAt(path, roles);
        expect(actions()).toEqual(shown);
    });

    it('lays its actions out like a tab page does, after the title (#729)', async () => {
        const { HEADER_ACTIONS, HEADER_ROW } =
            await import('@/components/ui/page-primitives');
        await mountAt('/admin/purchasing/orders', [Role.Admin]);
        const box = document.querySelector('[data-testid="section-actions"]')!;
        const header = box.parentElement!;
        for (const cls of HEADER_ACTIONS.split(' '))
            expect(box.classList).toContain(cls);
        for (const cls of HEADER_ROW.split(' '))
            expect(header.classList).toContain(cls);
        expect(header.firstElementChild!.tagName).toBe('H1');
        expect(header.lastElementChild).toBe(box);
    });

    it('links the actions to their pages', async () => {
        await mountAt('/admin/stock-corrections/counts', [Role.Admin]);
        const href = (id: string) =>
            document
                .querySelector(`[data-testid="${id}"]`)!
                .getAttribute('href');
        expect(href('section-new-count')).toBe(
            '/admin/stock-corrections/counts?new=1',
        );
        expect(href('section-adjust-stock')).toBe(
            '/admin/stock-corrections/adjustments/add',
        );
    });

    it.each([
        ['/admin/products/add', 'Catalogue', '/admin/products/list'],
        ['/admin/purchasing/receive', 'Receipts', '/admin/purchasing/receipts'],
        [
            '/admin/stock-corrections/adjustments/add',
            'Adjustments',
            '/admin/stock-corrections/adjustments',
        ],
    ])(
        'marks the parent tab of %s current, with a Back link to it',
        async (path, label, back) => {
            await mountAt(path, [Role.Admin]);
            const current = document.querySelector(
                '[data-testid="section-tabs"] [aria-current="page"]',
            )!;
            expect(current.textContent!.trim()).toBe(label);
            const link = document.querySelector(
                '[data-testid="section-back"]',
            )!;
            expect(link.textContent!.trim()).toBe(`Back to ${label}`);
            expect(link.getAttribute('href')).toBe(back);
            // The page's own action is not offered on it.
            expect(actions()).not.toContain('Add products');
            expect(actions()).not.toContain('Receive stock');
            expect(actions()).not.toContain('Adjust stock');
        },
    );

    it('shows no Back link on a tab', async () => {
        await mountAt('/admin/products/list', [Role.Admin]);
        expect(
            document.querySelector('[data-testid="section-back"]'),
        ).toBeNull();
    });
});
