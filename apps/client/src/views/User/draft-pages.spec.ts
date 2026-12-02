/**
 * The three draft pages (products, restock, adjustments): row keys, Clear,
 * the unsaved-work guard, single submit and empty saves (issue #19), and
 * the save flow of #18. The add/edit dialogs are stubbed (see
 * `testing/stub-add-dialog.ts`); the save dialogs are real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type App, type Component, createApp, h, ref, type VNode } from 'vue';
import {
    createMemoryHistory,
    createRouter,
    type Router,
    RouterView,
} from 'vue-router';
import { createPinia, type Pinia, setActivePinia } from 'pinia';
import { AxiosError, AxiosHeaders, type AxiosResponse } from 'axios';
import { flush, type, field, headerText } from '@/testing/form-dom';
import { RESTOCK_HELP } from '@/components/User/Restock/restock-help';
import {
    PurchaseOrderStatus,
    UnitOfMeasure,
    type PurchaseOrderView,
} from '@grocery-pos/contracts';
import { nextDraft } from '@/testing/stub-add-dialog';
import { wedgeScan } from '@/testing/scanner';
import { Color, useUIStore } from '@/stores/ui';
import { Role, useAuthStore } from '@/stores/auth';
import ProductsAdd from './Products/Add.vue';
import RestockAdd from './Restock/Add.vue';
import AdjustmentAdd from './Adjustments/Add.vue';
import ChangePasswordDialog from '@/components/User/Account/ChangePasswordDialog.vue';
import {
    PASSWORD_CHANGED,
    PASSWORD_CHANGED_STAYED,
} from '@/components/User/Account/change-password';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
vi.mock('@/axios', () => ({ default: api }));

// The auth store logs out through the app router: point it at this
// spec's router.
const routerRef = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/router', () => ({
    get default() {
        return routerRef.current;
    },
}));

vi.mock('@/components/User/Product/AddDialog.vue', async () =>
    (await import('@/testing/stub-add-dialog')).stubAddDialogModule(),
);
vi.mock('@/components/User/Restock/AddDialog.vue', async () =>
    (await import('@/testing/stub-add-dialog')).stubAddDialogModule(),
);
vi.mock('@/components/User/Adjustments/AddDialog.vue', async () =>
    (await import('@/testing/stub-add-dialog')).stubAddDialogModule(),
);

const PRODUCT = '507f1f77bcf86cd799439011';

interface PageCase {
    page: Component;
    /** The list route the page goes to once saved. */
    list: string;
    /** The page's own save button. */
    saveLabel: string;
    /** The save dialog's title; none for products (saved in place). */
    dialogTitle?: string;
    emptyMessage: string;
    /** Two drafts that share every would-be key (EAN, product). */
    draft: (name: string) => Record<string, unknown>;
    emptyState: string;
}

const cases: [string, PageCase][] = [
    [
        'products',
        {
            page: ProductsAdd,
            list: 'Products',
            saveLabel: 'Save All',
            emptyMessage: 'No products to save',
            emptyState: 'No new products added yet. Click "Add product"',
            // Auto-generated barcodes: both EANs are ''.
            draft: (name) => ({
                EAN: '',
                name,
                price: 1000,
                autoGenerateEAN: true,
            }),
        },
    ],
    [
        'restock',
        {
            page: RestockAdd,
            list: 'Restocks',
            saveLabel: 'Save',
            dialogTitle: 'Save receipt',
            emptyMessage: 'No items to save',
            emptyState:
                'Click "Add item" to add a line for each product received.',
            draft: (name) => ({
                isNewProduct: true,
                autoGenerateEAN: true,
                EAN: '',
                name,
                price: 1000,
                quantity: 2,
                unitCost: 500,
            }),
        },
    ],
    [
        'adjustment',
        {
            page: AdjustmentAdd,
            list: 'Adjustments',
            saveLabel: 'Save',
            dialogTitle: 'Save Adjustment Info',
            emptyMessage: 'No adjustments to save',
            emptyState: 'No adjustments added yet. Click "Add line"',
            // Two lines for the same product.
            draft: (name) => ({
                EAN: '4006381333931',
                name: 'Bread',
                product: PRODUCT,
                change: -1,
                reason: name,
            }),
        },
    ],
];

function httpError(status: number, message: string): AxiosError {
    const config = { headers: new AxiosHeaders() };
    return new AxiosError('Request failed', 'ERR_BAD_REQUEST', config, {}, {
        status,
        statusText: '',
        headers: {},
        config,
        data: { statusCode: status, message },
    } as AxiosResponse);
}

function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((res) => {
        resolve = res;
    });
    return { promise, resolve };
}

let app: App | null = null;
let pinia: Pinia;
let router: Router;

beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    api.post.mockReset();
    api.get.mockImplementation(baseGet);
    nextDraft.value = {};
    openOrders = [];
    pickFirstSupplier = true;
    // Signed in: a user and the session marker cookie.
    Object.defineProperty(document, 'cookie', {
        configurable: true,
        get: () => 'dummy=true',
    });
    useAuthStore().user = { username: 'ana', roles: [Role.Admin] };
});

afterEach(() => {
    app?.unmount();
    app = null;
    document.body.innerHTML = '';
});

const Elsewhere = { render: () => h('p', 'elsewhere') };

/** Open purchase orders the next `/purchase-orders` read answers (#584). */
let openOrders: PurchaseOrderView[] = [];

/** One supplier, its open orders, and an empty answer for the rest. */
async function baseGet(url: string) {
    if (url === '/suppliers')
        return {
            data: {
                data: [{ _id: PRODUCT, name: 'Farm', isActive: true }],
                totalItems: 1,
            },
        };
    if (url === '/purchase-orders')
        return { data: { data: openOrders, totalItems: openOrders.length } };
    return { data: [] };
}

/**
 * `beside`: rendered next to the page, as a layout's own dialogs are
 * (e.g. the profile menu's change-password dialog, #88).
 */
async function mountPage(page: Component, beside?: () => VNode) {
    router = createRouter({
        history: createMemoryHistory(),
        routes: [
            { path: '/draft', name: 'Draft', component: page },
            { path: '/other', name: 'Other', component: Elsewhere },
            { path: '/login', name: 'Login', component: Elsewhere },
            { path: '/products', name: 'Products', component: Elsewhere },
            { path: '/restocks', name: 'Restocks', component: Elsewhere },
            { path: '/adjustments', name: 'Adjustments', component: Elsewhere },
            {
                path: '/purchase-orders',
                name: 'PurchaseOrders',
                component: Elsewhere,
            },
        ],
    });
    routerRef.current = router;
    await router.push('/draft');
    const host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({
        render: () => (beside ? [h(RouterView), beside()] : h(RouterView)),
    });
    app.use(pinia);
    app.use(router);
    app.mount(host);
    await flush();
    // Receive stock takes the supplier before any line (#584).
    if (page === RestockAdd && pickFirstSupplier) await chooseSupplier();
}

/** Whether `mountPage` picks the supplier on Receive stock (#584). */
let pickFirstSupplier = true;

const buttons = () => [...document.body.querySelectorAll('button')];

/** The button whose whole text is `text`. */
function button(text: string): HTMLButtonElement {
    const found = buttons().find((b) => b.textContent?.trim() === text);
    if (!found) throw new Error(`No button "${text}"`);
    return found;
}

async function press(text: string) {
    button(text).click();
    await flush();
}

async function addDraft(c: PageCase, name: string) {
    nextDraft.value = c.draft(name);
    // "Add product", "Add Product" (restock) or "Add line": the page's first button.
    buttons()[0].click();
    await flush();
    await press('Stub submit');
}

const rows = () => [...document.body.querySelectorAll('tbody tr')];
const rowTexts = () => rows().map((r) => r.textContent ?? '');

/** Row actions are named after their row: "Delete draft Bread" (#173). */
function rowAction(row: Element, label: 'Edit draft' | 'Delete draft') {
    return row.querySelector<HTMLButtonElement>(`[aria-label^="${label} "]`)!;
}

const confirmText = () =>
    [...document.body.querySelectorAll('p')]
        .map((p) => p.textContent?.trim())
        .find((t) => t?.includes('draft'));

async function save(c: PageCase) {
    await press(c.saveLabel);
    if (!c.dialogTitle) return;
    await type('Description', 'weekly delivery');
    await chooseSupplier();
    const saves = buttons().filter((b) => b.textContent?.trim() === 'Save');
    saves[saves.length - 1].click();
    await flush();
}

const beforeUnloadBlocked = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
};

describe.each(cases)('%s draft page (issue #19)', (_, c) => {
    it('keeps each row on its own key through edit and delete', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await mountPage(c.page);
        await addDraft(c, 'First');
        await addDraft(c, 'Second');
        const [first, second] = rows();
        expect(rowTexts()[0]).toContain('First');
        expect(rowTexts()[1]).toContain('Second');

        // Edit the second row: only it changes, in place.
        nextDraft.value = c.draft('Second edited');
        rowAction(second, 'Edit draft').click();
        await flush();
        await press('Stub submit');
        expect(rows()).toHaveLength(2);
        expect(rowTexts()[0]).toContain('First');
        expect(rowTexts()[1]).toContain('Second edited');
        expect(rows()[0]).toBe(first);
        expect(rows()[1]).toBe(second);

        // Delete the first: the second row's own element stays.
        rowAction(first, 'Delete draft').click();
        await flush();
        expect(rows()).toHaveLength(1);
        expect(rows()[0]).toBe(second);
        expect(rowTexts()[0]).toContain('Second edited');
        expect(
            warn.mock.calls.some((args) =>
                String(args[0]).includes('Duplicate keys'),
            ),
        ).toBe(false);
    });

    it('never sends the draft ids', async () => {
        api.post.mockResolvedValueOnce({ data: {} });
        await mountPage(c.page);
        await addDraft(c, 'First');
        await addDraft(c, 'Second');

        await save(c);

        expect(api.post).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(api.post.mock.calls[0][1])).not.toContain(
            'draft',
        );
    });

    it('clears the drafts only once confirmed', async () => {
        await mountPage(c.page);
        await addDraft(c, 'First');
        await addDraft(c, 'Second');

        button('Clear Drafts').focus();
        await press('Clear Drafts');
        expect(confirmText()).toBe(
            'Clear all 2 drafts? This cannot be undone.',
        );
        // The safe choice has the focus.
        expect(document.activeElement).toBe(button('Keep'));
        await press('Keep');
        expect(rows()).toHaveLength(2);
        // The focus goes back to the button that asked.
        expect(document.activeElement).toBe(button('Clear Drafts'));

        await press('Clear Drafts');
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await flush();
        expect(rows()).toHaveLength(2);

        await press('Clear Drafts');
        await press('Clear');
        expect(rows()).toHaveLength(0);
        expect(button('Clear Drafts').disabled).toBe(true);

        // Nothing left to lose: leaving no longer asks.
        await router.push('/other');
        expect(router.currentRoute.value.name).toBe('Other');
    });

    it('asks before leaving with drafts: Stay stays, Leave leaves', async () => {
        await mountPage(c.page);
        await addDraft(c, 'First');

        const leaving = router.push('/other');
        await flush();
        expect(confirmText()).toBe(
            'You have 1 unsaved draft. Leave and discard it?',
        );
        expect(document.activeElement).toBe(button('Stay'));
        await press('Stay');
        await leaving;
        expect(router.currentRoute.value.name).toBe('Draft');
        expect(rows()).toHaveLength(1);

        await addDraft(c, 'Second');
        const again = router.push('/other');
        await flush();
        expect(confirmText()).toBe(
            'You have 2 unsaved drafts. Leave and discard them?',
        );
        await press('Leave');
        await again;
        expect(router.currentRoute.value.name).toBe('Other');
    });

    it('says what to add while empty (#143)', async () => {
        await mountPage(c.page);
        expect(document.body.textContent).toContain(c.emptyState);
    });

    it('draws the shared draft table: tokens, right-aligned numbers, 44px actions (#173)', async () => {
        await mountPage(c.page);
        expect(document.querySelector('table')).toBeNull();
        await addDraft(c, 'First');
        const heads = [...document.querySelectorAll('thead th')];
        for (const th of heads) expect(th.className).toContain('bg-paper');
        const numeric = heads.filter((th) =>
            /Quantity|Unit Cost|Total Cost|Change|Price/.test(
                th.textContent ?? '',
            ),
        );
        expect(numeric.length).toBeGreaterThan(0);
        for (const th of numeric) expect(th.className).toContain('text-right');
        // Each numeric column's cell is right-aligned tabular figures.
        const cells = [...rows()[0].querySelectorAll('td')];
        for (const th of numeric) {
            const td = cells[heads.indexOf(th)];
            expect(td.classList.contains('num')).toBe(true);
            expect(td.classList.contains('text-right')).toBe(true);
        }
        for (const label of ['Edit draft', 'Delete draft'] as const) {
            const action = rowAction(rows()[0], label);
            expect(action.className).toContain('h-11');
            expect(action.className).toContain('w-11');
            expect(action.className).toContain('focus-ring');
            expect(action.className).not.toContain('outline-none');
            // Named after its row, so ten drafts are ten distinct buttons.
            expect(action.getAttribute('aria-label')).toMatch(
                new RegExp(`^${label} \\S`),
            );
        }
        expect(document.querySelector('table')!.outerHTML).not.toMatch(
            /slate-|bg-white|primary-/,
        );
    });

    it('says when the search hides every draft (#173)', async () => {
        await mountPage(c.page);
        await addDraft(c, 'First');
        const search = document.querySelector<HTMLInputElement>('input')!;
        search.value = 'zzz-no-such-draft';
        search.dispatchEvent(new Event('input'));
        await flush();
        expect(document.querySelector('table')).toBeNull();
        expect(document.body.textContent).toContain('No matching drafts');
    });

    it('leaves without asking when there are no drafts', async () => {
        await mountPage(c.page);
        await router.push('/other');
        expect(router.currentRoute.value.name).toBe('Other');
    });

    it('asks before Log out: Stay keeps the session and the drafts', async () => {
        await mountPage(c.page);
        const auth = useAuthStore();
        await addDraft(c, 'First');

        const stayed = auth.requestLogout();
        await flush();
        expect(confirmText()).toBe(
            'You have 1 unsaved draft. Log out and discard it?',
        );
        expect(document.activeElement).toBe(button('Stay'));
        await press('Stay');

        expect(await stayed).toBe(false);
        expect(router.currentRoute.value.name).toBe('Draft');
        expect(api.post).not.toHaveBeenCalled();
        expect(auth.user).not.toBeNull();
        expect(auth.userLogoutPending).toBe(false);
        expect(rows()).toHaveLength(1);
    });

    describe('after a password change (#88)', () => {
        const dialogOpen = ref(false);
        const dialog = () =>
            h(ChangePasswordDialog, {
                modelValue: dialogOpen.value,
                'onUpdate:modelValue': (value: boolean) => {
                    dialogOpen.value = value;
                },
            });

        async function changePassword() {
            dialogOpen.value = true;
            await flush();
            await type('Current password', 'secret');
            await type('New password', 'new-secret');
            await type('Confirm new password', 'new-secret');
            await press('Change password');
        }

        beforeEach(() => {
            dialogOpen.value = false;
            api.patch.mockReset().mockResolvedValue({ data: '' });
        });

        it('asks before logging out; Stay keeps the drafts and says to log out later', async () => {
            await mountPage(c.page, dialog);
            const auth = useAuthStore();
            await addDraft(c, 'First');

            await changePassword();

            expect(api.patch).toHaveBeenCalledTimes(1);
            expect(dialogOpen.value).toBe(false);
            expect(confirmText()).toBe(
                'You have 1 unsaved draft. Log out and discard it?',
            );
            await press('Stay');

            expect(router.currentRoute.value.name).toBe('Draft');
            expect(api.post).not.toHaveBeenCalled();
            expect(auth.user).not.toBeNull();
            expect(rows()).toHaveLength(1);
            // Only the notice: the page's own toasts (e.g. products' "added")
            // may be up too.
            const notice = useUIStore().toasts.filter((t) =>
                t.lines.includes(PASSWORD_CHANGED_STAYED),
            );
            expect(notice.map((t) => [t.color, t.sticky])).toEqual([
                [Color.INFO, true],
            ]);
        });

        it('logs out to Login with the notice once "Log out" is chosen', async () => {
            api.post.mockResolvedValue({});
            await mountPage(c.page, dialog);
            await addDraft(c, 'First');

            await changePassword();
            await press('Log out');

            expect(router.currentRoute.value.name).toBe('Login');
            expect(api.post.mock.calls).toEqual([['/auth/logout']]);
            expect(useAuthStore().user).toBeNull();
            expect(useUIStore().toasts.map((t) => [t.color, t.lines])).toEqual([
                [Color.SUCCESS, [PASSWORD_CHANGED]],
            ]);
        });
    });

    it('logs out once "Log out" is chosen', async () => {
        api.post.mockResolvedValue({});
        await mountPage(c.page);
        const auth = useAuthStore();
        await addDraft(c, 'First');

        const done = auth.requestLogout();
        await flush();
        await press('Log out');

        expect(await done).toBe(true);
        expect(router.currentRoute.value.name).toBe('Login');
        expect(api.post.mock.calls).toEqual([['/auth/logout']]);
        expect(auth.user).toBeNull();
        expect(useUIStore().toasts).toEqual([]);
    });

    it('logs out without asking when there are no drafts', async () => {
        api.post.mockResolvedValue({});
        await mountPage(c.page);
        const auth = useAuthStore();

        expect(await auth.requestLogout()).toBe(true);

        expect(confirmText()).toBeUndefined();
        expect(router.currentRoute.value.name).toBe('Login');
        expect(api.post.mock.calls).toEqual([['/auth/logout']]);
    });

    it('never holds up a forced logout (the session ended)', async () => {
        api.post.mockResolvedValue({});
        await mountPage(c.page);
        const auth = useAuthStore();
        await addDraft(c, 'First');

        // What the axios interceptor runs when the refresh gets a 401.
        await auth.logout('Please log in to continue');

        expect(confirmText()).toBeUndefined();
        expect(router.currentRoute.value.name).toBe('Login');
        expect(api.post.mock.calls).toEqual([['/auth/logout']]);
        expect(useUIStore().toasts.map((t) => t.lines)).toEqual([
            ['Please log in to continue'],
        ]);
    });

    it('never holds up the way to Login when the session is gone', async () => {
        await mountPage(c.page);
        await addDraft(c, 'First');
        useAuthStore().user = null;

        // The router guard's redirect when no session is left.
        await router.push({ name: 'Login' });

        expect(router.currentRoute.value.name).toBe('Login');
        expect(confirmText()).toBeUndefined();
    });

    it('still asks on the way to Login while signed in (not a logout)', async () => {
        await mountPage(c.page);
        await addDraft(c, 'First');

        const leaving = router.push('/login');
        await flush();
        expect(confirmText()).toBe(
            'You have 1 unsaved draft. Leave and discard it?',
        );
        await press('Stay');
        await leaving;
        expect(router.currentRoute.value.name).toBe('Draft');
    });

    it('holds navigation without asking while the save is in flight', async () => {
        const pending = deferred<{ data: object }>();
        api.post.mockReturnValueOnce(pending.promise);
        await mountPage(c.page);
        await addDraft(c, 'First');
        useUIStore().clear(); // "Product added"
        await save(c);
        expect(api.post).toHaveBeenCalledTimes(1);

        await router.push('/other');
        expect(router.currentRoute.value.name).toBe('Draft');
        expect(confirmText()).toBeUndefined();
        expect(useUIStore().toasts.map((t) => [t.color, t.lines])).toEqual([
            [Color.INFO, ['Saving… please wait']],
        ]);

        // Log out waits too.
        expect(await useAuthStore().requestLogout()).toBe(false);
        expect(router.currentRoute.value.name).toBe('Draft');
        expect(api.post).toHaveBeenCalledTimes(1);

        pending.resolve({ data: {} });
        await flush();
        expect(router.currentRoute.value.name).toBe(c.list);
    });

    it('stays on Login when a save settles after a forced logout', async () => {
        const pending = deferred<{ data: object }>();
        api.post.mockReturnValueOnce(pending.promise);
        await mountPage(c.page);
        await addDraft(c, 'First');
        await save(c);

        api.post.mockResolvedValue({});
        await useAuthStore().logout('Please log in to continue');
        expect(router.currentRoute.value.name).toBe('Login');

        pending.resolve({ data: {} });
        await flush();
        expect(router.currentRoute.value.name).toBe('Login');
        expect(useUIStore().toasts.map((t) => t.lines)).toEqual([
            ['Please log in to continue'],
        ]);
    });

    it('reports nothing when a save fails after a forced logout', async () => {
        let fail!: (e: unknown) => void;
        api.post.mockReturnValueOnce(
            new Promise((_, reject) => {
                fail = reject;
            }),
        );
        await mountPage(c.page);
        await addDraft(c, 'First');
        await save(c);

        api.post.mockResolvedValue({});
        await useAuthStore().logout('Please log in to continue');
        fail(httpError(401, 'Unauthorized'));
        await flush();

        expect(router.currentRoute.value.name).toBe('Login');
        expect(useUIStore().toasts.map((t) => t.lines)).toEqual([
            ['Please log in to continue'],
        ]);
    });

    it('goes to the list without asking once saved', async () => {
        api.post.mockResolvedValueOnce({ data: {} });
        await mountPage(c.page);
        await addDraft(c, 'First');
        useUIStore().clear(); // "Product added"

        await save(c);

        expect(router.currentRoute.value.name).toBe(c.list);
        expect(confirmText()).toBeUndefined();
        // Every dialog closed: the page scrolls again.
        expect(document.body.style.overflow).toBe('');
        expect(useUIStore().toasts.map((t) => t.color)).toEqual([
            Color.SUCCESS,
        ]);
    });

    it('keeps the drafts and the guard when the save fails', async () => {
        api.post.mockRejectedValueOnce(httpError(400, 'Items too many'));
        await mountPage(c.page);
        await addDraft(c, 'First');
        useUIStore().clear(); // "Product added"

        await save(c);

        expect(router.currentRoute.value.name).toBe('Draft');
        expect(rows()).toHaveLength(1);
        expect(beforeUnloadBlocked()).toBe(true);
        if (c.dialogTitle) {
            // #18: the dialog stays open with the error.
            const titles = [...document.querySelectorAll('h2')].map((t) =>
                t.textContent?.trim(),
            );
            expect(titles).toContain(c.dialogTitle);
            expect(document.body.style.overflow).toBe('hidden');
        }
        expect(useUIStore().toasts.map((t) => [t.color, t.lines])).toEqual([
            [Color.ERROR, ['Items too many']],
        ]);
    });

    it('refuses an empty save with a message and no request', async () => {
        await mountPage(c.page);

        await press(c.saveLabel);

        expect(api.post).not.toHaveBeenCalled();
        expect(document.querySelector('h2')).toBeNull();
        expect(useUIStore().toasts.map((t) => [t.color, t.lines])).toEqual([
            [Color.ERROR, [c.emptyMessage]],
        ]);
    });

    it('prompts on tab close only while there are drafts', async () => {
        const add = vi.spyOn(window, 'addEventListener');
        const remove = vi.spyOn(window, 'removeEventListener');
        await mountPage(c.page);
        expect(beforeUnloadBlocked()).toBe(false);

        await addDraft(c, 'First');
        expect(beforeUnloadBlocked()).toBe(true);

        rowAction(rows()[0], 'Delete draft').click();
        await flush();
        expect(beforeUnloadBlocked()).toBe(false);

        await addDraft(c, 'Again');
        expect(beforeUnloadBlocked()).toBe(true);
        app!.unmount();
        app = null;
        expect(beforeUnloadBlocked()).toBe(false);

        const listener = (spy: typeof add) =>
            spy.mock.calls.filter(([type]) => type === 'beforeunload');
        expect(listener(add)).toHaveLength(2);
        expect(listener(remove)).toHaveLength(2);
    });
});

describe('page-wide scanning on restock and adjustments (#214)', () => {
    const SOAP = { _id: PRODUCT, name: 'soap', EAN: '4800000000017' };
    const DRAFT = {
        ...SOAP,
        product: PRODUCT,
        quantity: 1,
        unitCost: 100,
        change: 1,
        reason: 'count',
    };
    function failure(status: number, error: string) {
        return new AxiosError('x', String(status), undefined, undefined, {
            status,
            statusText: '',
            headers: {},
            config: { headers: new AxiosHeaders() },
            data: { statusCode: status, error, message: 'x' },
        } as AxiosResponse);
    }
    beforeEach(() => {
        api.get.mockImplementation(async (url: string) => {
            if (url === '/products/4800000000017') return { data: SOAP };
            if (url === '/products/4800000000024')
                throw failure(400, 'VALIDATION_001');
            if (url.startsWith('/products/')) throw failure(404, 'PRODUCT_001');
            return baseGet(url);
        });
    });
    const scanned = () =>
        document
            .querySelector<HTMLButtonElement>('button[data-scanned]')
            ?.getAttribute('data-scanned');
    const toasts = () => useUIStore().toasts.map((t) => t.lines.join(' '));

    it.each([
        ['restock', RestockAdd],
        ['adjustments', AdjustmentAdd],
    ])(
        '%s: a known product opens the add dialog with it, as a new line',
        async (_, page) => {
            await mountPage(page);
            wedgeScan('4800000000017', document.body);
            await flush();
            expect(JSON.parse(scanned()!)).toEqual({ product: SOAP });
            nextDraft.value = { ...DRAFT };
            await press('Stub submit');
            wedgeScan('4800000000017', document.body);
            await flush();
            await press('Stub submit');
            expect(rows()).toHaveLength(2);
        },
    );

    it.each([
        ['restock', RestockAdd],
        ['adjustments', AdjustmentAdd],
    ])('%s: an archived product is refused', async (_, page) => {
        await mountPage(page);
        wedgeScan('4800000000024', document.body);
        await flush();
        expect(scanned()).toBeUndefined();
        expect(toasts()).toContain('Product archived');
    });

    it('restock: an unknown valid code opens a new product with its EAN', async () => {
        await mountPage(RestockAdd);
        wedgeScan('4800000000040', document.body);
        await flush();
        expect(JSON.parse(scanned()!)).toEqual({ EAN: '4800000000040' });
    });

    it('restock: a reserved or bad check-digit code starts no new product', async () => {
        await mountPage(RestockAdd);
        wedgeScan('2000000000015', document.body);
        await flush();
        wedgeScan('4800000000049', document.body);
        await flush();
        expect(scanned()).toBeUndefined();
        expect(toasts().join(' ')).toContain('reserved');
        expect(toasts().join(' ')).toContain('check digit');
    });

    it('a plain Add Product opens without the last scan', async () => {
        await mountPage(RestockAdd);
        wedgeScan('4800000000017', document.body);
        await flush();
        nextDraft.value = { ...DRAFT };
        await press('Stub submit');
        buttons()[0].click();
        await flush();
        expect(scanned()).toBeUndefined();
    });
});

describe('products Save All (issue #19)', () => {
    it('is busy while saving, so a double click posts once', async () => {
        const pending = deferred<{ data: object }>();
        api.post.mockReturnValueOnce(pending.promise);
        await mountPage(ProductsAdd);
        await addDraft(cases[0][1], 'First');

        const saveAll = button('Save All');
        saveAll.click();
        saveAll.click();
        await flush();

        expect(api.post).toHaveBeenCalledTimes(1);
        // Busy: the spinner replaces the label and the button is disabled.
        expect(saveAll.disabled).toBe(true);
        expect(button('Clear Drafts').disabled).toBe(true);
        expect(button('Add product').disabled).toBe(true);
        saveAll.click();
        await flush();
        expect(api.post).toHaveBeenCalledTimes(1);

        pending.resolve({ data: {} });
        await flush();
        expect(router.currentRoute.value.name).toBe('Products');
    });

    it('is usable again after a failed save', async () => {
        api.post.mockRejectedValueOnce(httpError(400, 'Duplicate name'));
        await mountPage(ProductsAdd);
        await addDraft(cases[0][1], 'First');

        await press('Save All');

        expect(button('Save All').disabled).toBe(false);
        expect(rows()).toHaveLength(1);
    });
});

describe('a confirmation over the save dialog (issue #19)', () => {
    it.each([
        ['restock', cases[1][1]],
        ['adjustment', cases[2][1]],
    ])('%s: Escape closes only the confirmation', async (_, c) => {
        await mountPage(c.page);
        await addDraft(c, 'First');
        await press(c.saveLabel);
        await type('Description', 'weekly delivery');
        await chooseSupplier();

        // The back button while the save dialog is open.
        const leaving = router.push('/other');
        await flush();
        expect(confirmText()).toBe(
            'You have 1 unsaved draft. Leave and discard it?',
        );

        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await leaving;
        await flush();

        // The confirmation answered "Stay"; the save dialog is still open.
        expect(router.currentRoute.value.name).toBe('Draft');
        const titles = [...document.querySelectorAll('h2')].map((t) =>
            t.textContent?.trim(),
        );
        expect(titles).toContain(c.dialogTitle);
        expect(field('Description').value).toBe('weekly delivery');
        expect(document.body.style.overflow).toBe('hidden');
    });
});

describe('restock at a ₱0 unit cost (#85)', () => {
    const restockCase = cases[1][1];

    async function addRestockLine(name: string, unitCost: number) {
        nextDraft.value = { ...restockCase.draft(name), unitCost };
        buttons()[0].click();
        await flush();
        await press('Stub submit');
    }

    const dialogTitles = () =>
        [...document.querySelectorAll('h2')].map((t) => t.textContent?.trim());
    const question = () =>
        [...document.body.querySelectorAll('p')]
            .map((p) => p.textContent?.trim())
            .find((t) => t?.includes('₱0 unit cost'));

    it('explains Unit Cost in the draft table header (#309)', async () => {
        await mountPage(restockCase.page);
        await addRestockLine('Paid', 500);
        const th = [...document.querySelectorAll('thead th')].find(
            (el) => headerText(el) === 'Unit Cost',
        );
        expect(th).toBeDefined();
        const button = th!.querySelector(
            '[data-info-tooltip][aria-label="About Unit Cost"]',
        );
        expect(button).not.toBeNull();
        expect(
            document
                .getElementById(button!.getAttribute('aria-describedby')!)
                ?.textContent?.trim(),
        ).toBe(RESTOCK_HELP.unitCost);
    });

    it('asks first, naming the ₱0 lines; Go back keeps the drafts and sends nothing', async () => {
        await mountPage(restockCase.page);
        await addRestockLine('Paid', 500);
        await addRestockLine('Sample', 0);
        useUIStore().clear();

        await press('Save');

        expect(dialogTitles()).toContain('Record at ₱0 cost?');
        expect(question()).toBe(
            '1 line has a ₱0 unit cost: Sample. Record it at ₱0 cost?',
        );
        expect(dialogTitles()).not.toContain(restockCase.dialogTitle);

        await press('Go back');

        expect(dialogTitles()).not.toContain(restockCase.dialogTitle);
        expect(rows()).toHaveLength(2);
        expect(api.post).not.toHaveBeenCalled();
        expect(router.currentRoute.value.name).toBe('Draft');
    });

    it('sends a unit cost of 0 once confirmed', async () => {
        api.post.mockResolvedValueOnce({ data: {} });
        await mountPage(restockCase.page);
        await addRestockLine('Paid', 500);
        await addRestockLine('Sample', 0);
        useUIStore().clear();

        await press('Save');
        await press('Record at ₱0');
        expect(dialogTitles()).toContain(restockCase.dialogTitle);
        await type('Description', 'free samples');
        await chooseSupplier();
        const saves = buttons().filter((b) => b.textContent?.trim() === 'Save');
        saves[saves.length - 1].click();
        await flush();

        expect(api.post).toHaveBeenCalledTimes(1);
        const [url, body] = api.post.mock.calls[0] as [
            string,
            { restockDetails: { unitCost: number }[] },
        ];
        expect(url).toBe('/restocks');
        expect(body.restockDetails.map((d) => d.unitCost)).toEqual([500, 0]);
        expect(router.currentRoute.value.name).toBe('Restocks');
    });

    it('does not ask when every line has a cost', async () => {
        await mountPage(restockCase.page);
        await addRestockLine('Paid', 500);

        await press('Save');

        expect(question()).toBeUndefined();
        expect(dialogTitles()).toContain(restockCase.dialogTitle);
    });
});

async function chooseSupplier() {
    const select = [
        ...document.querySelectorAll<HTMLSelectElement>('select'),
    ].find((el) => [...el.options].some((option) => option.value === PRODUCT));
    if (select) {
        select.value = PRODUCT;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await flush();
    }
}

describe('Receive stock: supplier first, open orders offered (#584)', () => {
    const restockCase = cases[1][1];
    const ORDER = (id: string, outstanding: number[]): PurchaseOrderView =>
        ({
            _id: id,
            supplier: { _id: PRODUCT, name: 'Farm', isActive: true },
            status: PurchaseOrderStatus.SENT,
            version: 1,
            lines: outstanding.map((qty, i) => ({
                _id: `${id.slice(0, 22)}0${i}`,
                product: PRODUCT,
                productName: 'MILK',
                productActive: true,
                unit: UnitOfMeasure.PIECE,
                orderedQty: 5,
                receivedQty: 5 - qty,
                outstandingQty: qty,
                expectedCost: 100,
            })),
            expectedTotal: 500,
            receipts: [],
            createdAt: '2026-11-30T02:00:00.000Z',
            updatedAt: '2026-11-30T02:00:00.000Z',
        }) as unknown as PurchaseOrderView;
    const PO = 'aaaaaaaaaaaaaaaaaaaaaaaa';
    const offered = () =>
        [...document.querySelectorAll('[data-testid="open-order"]')].map((li) =>
            li.textContent?.replace(/\s+/g, ' ').trim(),
        );
    const supplierSelect = () =>
        document.querySelector<HTMLSelectElement>(
            '[data-testid="receive-supplier"] select',
        )!;
    async function pick(value: string) {
        supplierSelect().value = value;
        supplierSelect().dispatchEvent(new Event('change', { bubbles: true }));
        await flush();
    }

    it('refuses Add item and scans until a supplier is chosen', async () => {
        pickFirstSupplier = false;
        await mountPage(RestockAdd);
        expect(button('Add item').disabled).toBe(true);
        expect(document.body.textContent).toContain(
            'Choose the supplier, then click "Add item"',
        );
        wedgeScan('4800000000017', document.body);
        await flush();
        expect(useUIStore().toasts.map((t) => t.lines)).toEqual([
            ['Choose the supplier first.'],
        ]);
        await chooseSupplier();
        expect(button('Add item').disabled).toBe(false);
        expect(
            document.querySelector('[data-testid="supplier-first"]'),
        ).toBeNull();
    });

    it("lists the supplier's open orders with one request, none when it has none", async () => {
        openOrders = [ORDER(PO, [2, 0, 1])];
        await mountPage(RestockAdd);
        const calls = api.get.mock.calls.filter(
            ([url]) => url === '/purchase-orders',
        );
        expect(calls).toEqual([
            [
                '/purchase-orders',
                {
                    params: {
                        page: 1,
                        limit: 100,
                        supplier: PRODUCT,
                        open: true,
                    },
                },
            ],
        ]);
        expect(document.body.textContent).toContain('Open orders from Farm');
        expect(offered()).toHaveLength(1);
        expect(offered()[0]).toContain('PO-AAAAAAAA');
        expect(offered()[0]).toContain('2 lines outstanding');
        const link = document.querySelector<HTMLAnchorElement>(
            '[data-testid="open-order"] a',
        )!;
        expect(link.textContent?.trim()).toBe('Receive this order');
        expect(link.getAttribute('href')).toBe(
            `/purchase-orders?id=${PO}&receive=1`,
        );

        app?.unmount();
        app = null;
        openOrders = [];
        await mountPage(RestockAdd);
        expect(
            document.querySelector('[data-testid="open-orders"]'),
        ).toBeNull();
    });

    it('asks before a change that hides offered orders, keeping the lines', async () => {
        openOrders = [ORDER(PO, [1])];
        await mountPage(RestockAdd);
        await addDraft(restockCase, 'First');
        await pick('');
        expect(document.body.textContent).toContain(
            'The open orders from Farm will no longer be offered.',
        );
        await press('Keep supplier');
        expect(supplierSelect().value).toBe(PRODUCT);
        expect(offered()).toHaveLength(1);

        await pick('');
        await press('Change supplier');
        expect(supplierSelect().value).toBe('');
        expect(offered()).toHaveLength(0);
        expect(rows()).toHaveLength(1);
    });

    it('asks for the supplier before saving lines handed over without one', async () => {
        pickFirstSupplier = false;
        await mountPage(RestockAdd);
        // Lines without a supplier, as the low-stock handoff leaves them.
        await chooseSupplier();
        await addDraft(restockCase, 'First');
        await pick('');
        await press('Save');
        expect(document.querySelector('h2')?.textContent).not.toBe(
            restockCase.dialogTitle,
        );
        expect(supplierSelect().getAttribute('aria-invalid')).toBe('true');
        expect(document.activeElement).toBe(supplierSelect());
        expect(api.post).not.toHaveBeenCalled();
    });

    it('sends "Delivery from <supplier>" when the description is empty', async () => {
        api.post.mockResolvedValueOnce({ data: {} });
        await mountPage(RestockAdd);
        await addDraft(restockCase, 'First');
        await press('Save');
        const saves = buttons().filter((b) => b.textContent?.trim() === 'Save');
        saves[saves.length - 1].click();
        await flush();
        const [, body] = api.post.mock.calls[0] as [
            string,
            { description: string; supplier: string },
        ];
        expect(body.description).toBe('Delivery from Farm');
        expect(body.supplier).toBe(PRODUCT);
    });
});
