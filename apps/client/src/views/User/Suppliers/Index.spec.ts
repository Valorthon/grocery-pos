import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, type App } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import Index from './Index.vue';
import {
    click,
    flush,
    type,
    headerText,
    headerClasses,
} from '@/testing/form-dom';
import { Color, useUIStore } from '@/stores/ui';
const api = vi.hoisted(() => ({
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
}));
vi.mock('@/axios', () => ({ default: api }));
const push = vi.hoisted(() => vi.fn());
vi.mock('vue-router', async (importOriginal) => ({
    ...(await importOriginal<typeof import('vue-router')>()),
    useRouter: () => ({ push }),
}));
const row = {
    _id: '507f1f77bcf86cd799439011',
    name: 'Farm',
    contactPerson: 'Ana',
    phone: '123',
    email: 'ana@example.com',
    address: 'Manila',
    TIN: '001-234',
    isActive: true,
    createdAt: '',
    updatedAt: '',
};
let app: App | undefined;
async function mount() {
    const host = document.createElement('div');
    document.body.append(host);
    app = createApp(Index);
    app.mount(host);
    await flush();
}
async function exact(text: string) {
    const button = [...document.querySelectorAll('button')]
        .reverse()
        .find((b) => b.textContent?.trim() === text);
    if (!button) throw new Error(text);
    button.click();
    await flush();
}
/** Answers the confirmation dialog. */
async function confirmWith(text: string) {
    const button = [
        ...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button'),
    ].find((b) => b.textContent?.trim() === text);
    if (!button) throw new Error(text);
    button.click();
    await flush();
}
/** Opens Farm's action menu (#172) and picks one of its items. */
async function rowAction(label: string) {
    const trigger = document.querySelector<HTMLButtonElement>(
        'button[aria-label="Actions for Farm"]',
    );
    if (!trigger) throw new Error('no row menu');
    trigger.click();
    await flush();
    const item = [
        ...document.querySelectorAll<HTMLButtonElement>('[role=menuitem]'),
    ].find((b) => b.textContent?.trim() === label);
    if (!item) throw new Error(label);
    item.click();
    await flush();
}
function deferred() {
    let resolve!: (value: unknown) => void, reject!: (value: unknown) => void;
    const promise = new Promise((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
}
beforeEach(() => {
    setActivePinia(createPinia());
    api.get.mockResolvedValue({ data: { data: [row], totalItems: 1 } });
    api.post.mockResolvedValue({ data: row });
    api.patch.mockResolvedValue({ data: row });
    api.delete.mockResolvedValue({ data: null });
});
afterEach(() => {
    app?.unmount();
    document.body.innerHTML = '';
});
describe('supplier administration', () => {
    it('shows an empty state when there are no suppliers (#169)', async () => {
        api.get.mockResolvedValue({ data: { data: [], totalItems: 0 } });
        await mount();
        expect(document.body.textContent).toContain('No suppliers yet');
    });
    it('loads all pages and creates a supplier with trimmed contact details', async () => {
        api.get
            .mockResolvedValueOnce({ data: { data: [row], totalItems: 2 } })
            .mockResolvedValueOnce({
                data: {
                    data: [{ ...row, _id: 'other', name: 'Other farm' }],
                    totalItems: 2,
                },
            });
        await mount();
        expect(document.body.textContent).toContain('Other farm');
        await click('Add supplier');
        await type('Supplier name', '  Dairy Farm  ');
        await type('Phone', '  +63 123  ');
        await type('TIN', ' 123-456 ');
        await exact('Save');
        expect(api.post).toHaveBeenCalledWith('/suppliers', {
            name: 'Dairy Farm',
            contactPerson: '',
            phone: '+63 123',
            email: '',
            address: '',
            TIN: '123-456',
        });
        await vi.waitFor(() =>
            expect(document.querySelector('[role=dialog]')).toBeNull(),
        );
    });
    it('edits and clears optional contact fields without losing the supplier identity', async () => {
        await mount();
        await rowAction('Edit');
        await type('Supplier name', 'Fresh Farm');
        await type('Email', '');
        await exact('Save');
        expect(api.patch).toHaveBeenCalledWith(`/suppliers/${row._id}`, {
            name: 'Fresh Farm',
            contactPerson: 'Ana',
            phone: '123',
            email: '',
            address: 'Manila',
            TIN: '001-234',
        });
    });
    it.each(['', '   ', 'x'.repeat(121)])(
        'rejects invalid name before submitting %s',
        async (name) => {
            await mount();
            await click('Add supplier');
            await type('Supplier name', name);
            await exact('Save');
            expect(api.post).not.toHaveBeenCalled();
            expect(document.querySelector('[role=alert]')).not.toBeNull();
        },
    );
    it('keeps pending saves open, retains failure and supports retry', async () => {
        const pending = deferred();
        api.post.mockReturnValueOnce(pending.promise);
        await mount();
        await click('Add supplier');
        await type('Supplier name', 'Farm');
        await exact('Save');
        document.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        );
        await flush();
        expect(document.querySelector('[role=dialog]')).not.toBeNull();
        pending.reject(new Error('offline'));
        await flush();
        expect(document.querySelector('[role=alert]')).not.toBeNull();
        await exact('Save');
        await vi.waitFor(() =>
            expect(document.querySelector('[role=dialog]')).toBeNull(),
        );
    });
    it('scrolls the supplier dialog body on short screens (#624)', async () => {
        await mount();
        await click('Add supplier');
        const body = document.querySelector<HTMLElement>('[data-modal-body]')!;
        expect(body.className).toContain('overflow-y-auto');
    });

    it('cancels unsaved editing', async () => {
        await mount();
        await click('Add supplier');
        await exact('Cancel');
        expect(api.post).not.toHaveBeenCalled();
    });
    it('confirms archiving and restoring while retaining history rows', async () => {
        await mount();
        await rowAction('Archive');
        expect(api.patch).not.toHaveBeenCalled();
        await confirmWith('Archive');
        expect(api.patch).toHaveBeenCalledWith(`/suppliers/${row._id}`, {
            isActive: false,
        });
    });
    it('restores an archived supplier', async () => {
        api.get.mockResolvedValue({
            data: { data: [{ ...row, isActive: false }], totalItems: 1 },
        });
        await mount();
        await rowAction('Restore');
        await confirmWith('Restore');
        expect(api.patch).toHaveBeenCalledWith(`/suppliers/${row._id}`, {
            isActive: true,
        });
    });
    it('reports referenced deletion failure without losing supplier rows', async () => {
        api.delete.mockRejectedValue(new Error('Referenced'));
        await mount();
        await rowAction('Delete');
        await confirmWith('Delete');
        expect(api.delete).toHaveBeenCalledWith(`/suppliers/${row._id}`);
        expect(document.body.textContent).toContain('Farm');
        // Only the error, no "deleted" (#692).
        expect(useUIStore().toasts.map((t) => t.color)).toEqual([Color.ERROR]);
    });
    it('retries list errors and deletes unused suppliers', async () => {
        api.get.mockRejectedValueOnce(new Error('offline'));
        await mount();
        expect(document.querySelector('[role=alert]')).not.toBeNull();
        await exact('Retry');
        await rowAction('Delete');
        await confirmWith('Delete');
        expect(api.delete).toHaveBeenCalled();
    });
    it('says the supplier was deleted, even when the list then fails to reload (#692)', async () => {
        await mount();
        await rowAction('Delete');
        const dialog = document.querySelector('[role=dialog]')?.textContent;
        expect(dialog).toContain('Delete supplier?');
        expect(dialog).toContain(
            'Delete Farm? Suppliers with receipt or purchase-order history must be archived instead.',
        );
        const reload = deferred();
        api.get.mockReturnValueOnce(reload.promise);
        await confirmWith('Delete');
        const shown = () =>
            useUIStore().toasts.map(({ color, lines }) => ({ color, lines }));
        const deleted = [{ color: Color.SUCCESS, lines: ['Supplier deleted'] }];
        expect(shown()).toEqual(deleted);
        reload.reject(new Error('offline'));
        await flush();
        expect(document.querySelector('[role=alert]')).not.toBeNull();
        expect(shown()).toEqual(deleted);
    });
    it('reports archive errors and lets cancelled confirmation return to list', async () => {
        api.patch.mockRejectedValue(new Error('offline'));
        await mount();
        await rowAction('Archive');
        await confirmWith('Cancel');
        await vi.waitFor(() =>
            expect(document.querySelector('[role=dialog]')).toBeNull(),
        );
        expect(api.patch).not.toHaveBeenCalled();
        await rowAction('Archive');
        await confirmWith('Archive');
        expect(useUIStore().toasts.length).toBeGreaterThan(0);
    });
    it('ignores an unfinished lookup after the page unmounts', async () => {
        const pending = deferred();
        api.get.mockReturnValue(pending.promise);
        await mount();
        app?.unmount();
        app = undefined;
        pending.resolve({ data: { data: [row], totalItems: 1 } });
        await flush();
        expect(document.body.textContent).not.toContain('Farm');
    });
});

describe('columns and row menu (#172)', () => {
    it('splits contact details into columns and collapses actions into one menu', async () => {
        await mount();
        const titles = [...document.querySelectorAll('thead th')].map((th) =>
            headerText(th),
        );
        expect(titles).toEqual([
            'Supplier',
            'Contact person',
            'Phone',
            'Email',
            'Status',
            'Actions',
        ]);
        const cells = [
            ...document.querySelectorAll('tbody tr:first-child > *'),
        ].map((td) => td.textContent?.trim());
        expect(cells.slice(0, 4)).toEqual([
            'Farm',
            'Ana',
            '123',
            'ana@example.com',
        ]);
        const trigger = document.querySelector<HTMLButtonElement>(
            'button[aria-label="Actions for Farm"]',
        )!;
        expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
        trigger.click();
        await flush();
        expect(
            [...document.querySelectorAll('[role=menuitem]')].map((b) =>
                b.textContent?.trim(),
            ),
        ).toEqual([
            'Edit',
            'View orders',
            'View receipts',
            'Archive',
            'Delete',
        ]);
    });
    it.each([
        ['View orders', 'PurchaseOrders'],
        ['View receipts', 'Restocks'],
    ])('%s deep-links to the supplier (#584)', async (label, name) => {
        await mount();
        await rowAction(label);
        expect(push).toHaveBeenCalledWith({
            name,
            query: { supplier: row._id },
        });
    });
    it('opens Edit from the row (click, Enter), right-aligns Actions (#311)', async () => {
        await mount();
        const th = Array.from(document.querySelectorAll('thead th')).pop()!;
        expect(th.className).toContain('text-right');
        const row = () =>
            document.querySelector<HTMLTableRowElement>('tbody tr')!;
        row().querySelector('td')!.click();
        await flush();
        expect(document.querySelector('[role=dialog]')?.textContent).toContain(
            'Edit supplier',
        );
        expect(api.patch).not.toHaveBeenCalled();
        document.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        );
        await vi.waitFor(() =>
            expect(document.querySelector('[role=dialog]')).toBeNull(),
        );
        row().dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
        await flush();
        expect(document.querySelector('[role=dialog]')?.textContent).toContain(
            'Edit supplier',
        );
    });

    it('keeps the Actions column on screen on phones (#625)', async () => {
        await mount();
        expect(headerClasses('Contact person')).toEqual(
            expect.arrayContaining(['hidden', 'md:table-cell']),
        );
        expect(headerClasses('Phone')).toEqual(
            expect.arrayContaining(['hidden', 'sm:table-cell']),
        );
        expect(headerClasses('Email')).toEqual(
            expect.arrayContaining(['hidden', 'lg:table-cell']),
        );
        for (const shown of ['Supplier', 'Status', 'Actions'])
            expect(headerClasses(shown)).not.toContain('hidden');
    });
});
