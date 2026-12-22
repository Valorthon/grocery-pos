import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, ref, type App } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import {
    ErrorCode,
    OverrideAction,
    Role,
    StockCountStatus,
    UnitOfMeasure,
    type StockCountView,
} from '@grocery-pos/contracts';
import Index from './Index.vue';
import { useAuthStore } from '@/stores/auth';
import { Color, useUIStore } from '@/stores/ui';
import { AxiosError, AxiosHeaders } from 'axios';
import { field, flush, type } from '@/testing/form-dom';
import { wedgeScan } from '@/testing/scanner';
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
vi.mock('@/axios', () => ({ default: api }));
const routing = vi.hoisted(() => ({
    guard: vi.fn(),
    replace: vi.fn(),
    route: { value: { query: {} as Record<string, string> } },
}));
vi.mock('vue-router', async (importOriginal) => ({
    ...(await importOriginal<typeof import('vue-router')>()),
    onBeforeRouteLeave: routing.guard,
    useRouter: () => ({
        currentRoute: routing.route,
        replace: routing.replace,
    }),
}));
// Reactive like the router's: the section's "New count" is `?new=1` (#580).
routing.route = ref({ query: {} as Record<string, string> });
const id = '507f1f77bcf86cd799439011',
    product = '507f1f77bcf86cd799439012',
    line = '507f1f77bcf86cd799439013';
function fixture(): StockCountView {
    return {
        _id: id,
        scope: 'all',
        status: StockCountStatus.OPEN,
        version: 0,
        createdBy: { _id: 'owner', name: 'counter' },
        createdAt: '2026-11-05T00:00:00.000Z',
        updatedAt: '2026-11-05T00:00:00.000Z',
        lines: [
            {
                _id: line,
                product,
                name: 'Rice',
                EAN: '12345678',
                unit: UnitOfMeasure.KG,
                tracksExpiry: false,
                expectedQty: 1000,
                currentQty: 800,
            },
        ],
    };
}
function conflict(message: string) {
    return new AxiosError(message, '409', undefined, undefined, {
        status: 409,
        statusText: 'Conflict',
        headers: {},
        config: { headers: new AxiosHeaders() },
        data: {
            statusCode: 409,
            error: ErrorCode.CONFLICT,
            message,
            timestamp: 'now',
            path: '/stock-counts',
            requestId: 'r',
        },
    });
}
let app: App | undefined, count: StockCountView;
async function mount() {
    const host = document.createElement('div');
    document.body.append(host);
    app = createApp(Index);
    app.mount(host);
    await flush();
}
async function exact(text: string) {
    // Rows open by row-click alone (#311): the last clickable row.
    if (text === 'Open count') {
        const rows = document.querySelectorAll<HTMLElement>(
            'tbody tr[data-row-click]',
        );
        const row = rows[rows.length - 1];
        if (!row) throw new Error(`No row to open`);
        row.querySelector('td')!.click();
        await flush();
        return;
    }
    const button = [...document.querySelectorAll('button')]
        .reverse()
        .find((b) => b.textContent?.trim() === text);
    if (!button) throw new Error(`No button ${text}`);
    button.click();
    await flush();
}
/** The section's "New count" arrives as `?new=1` (#580, #585). */
async function openNew() {
    routing.route.value = { query: { new: '1' } };
    await flush();
    routing.route.value = { query: {} };
    await flush();
}
const inDialog = (selector: string) =>
    document.querySelectorAll<HTMLSelectElement>(`[role=dialog] ${selector}`);
/** Titles of the dialogs in the page; a closed one stays while it fades out. */
const dialogTitles = () =>
    [...document.querySelectorAll('[role=dialog] h2')].map((h) =>
        h.textContent?.trim(),
    );
async function enter(value: string) {
    const input = document.querySelector<HTMLInputElement>(`#count-${line}`)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await flush();
}
function deferred() {
    let resolve!: (v: unknown) => void, reject!: (v: unknown) => void;
    const promise = new Promise((a, b) => {
        resolve = a;
        reject = b;
    });
    return { promise, resolve, reject };
}
beforeEach(() => {
    vi.clearAllMocks();
    document.cookie = 'dummy=1; path=/';
    setActivePinia(createPinia());
    useAuthStore().user = {
        userId: 'owner',
        username: 'counter',
        roles: [Role.Adjuster],
    };
    count = fixture();
    api.get.mockImplementation(async (url: string) => {
        if (url === '/categories')
            return {
                data: {
                    data: [{ _id: 'category', name: 'Food' }],
                    totalItems: 1,
                },
            };
        if (url === '/stock-counts')
            return { data: { data: [structuredClone(count)], totalItems: 1 } };
        if (url.startsWith('/products/')) return { data: { _id: product } };
        return { data: structuredClone(count) };
    });
    api.patch.mockImplementation(
        async (
            _url: string,
            body: {
                version: number;
                lines: { line: string; countedQty: number }[];
            },
        ) => {
            for (const patch of body.lines) {
                const row = count.lines.find((l) => l._id === patch.line)!;
                row.countedQty = patch.countedQty;
                row.variance = patch.countedQty - row.expectedQty;
            }
            count.version++;
            return { data: structuredClone(count) };
        },
    );
    api.post.mockImplementation(async (url: string) => {
        if (url === '/auth/override')
            return {
                data: {
                    token: 'grant',
                    expiresAt: 'later',
                    approver: { _id: 'admin', name: 'Admin' },
                },
            };
        if (url.endsWith('/submit')) {
            count.status = StockCountStatus.SUBMITTED;
            count.version++;
        }
        if (url.endsWith('/cancel')) {
            count.status = StockCountStatus.CANCELLED;
            count.version++;
        }
        if (url.endsWith('/approve')) {
            count.status = StockCountStatus.APPROVED;
            count.version++;
            count.adjustment = 'adjustment';
        }
        return { data: structuredClone(count) };
    });
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = '';
    document.cookie = 'dummy=; max-age=0; path=/';
});
describe('physical stock count workflow', () => {
    it('loads sessions, shows opening reference/caveat, starts and resumes a scoped count', async () => {
        await mount();
        expect(document.body.textContent).not.toContain('opening reference');
        await openNew();
        expect(document.querySelector('[role=dialog]')?.textContent).toContain(
            'opening reference',
        );
        await exact('Start count');
        await vi.waitFor(() =>
            expect(document.querySelector('[role=dialog]')).toBeNull(),
        );
        expect(api.post).toHaveBeenCalledWith('/stock-counts', {
            scope: 'all',
        });
        expect(document.body.textContent).toContain('Nov 5, 2026');
        expect(document.body.textContent).not.toContain('2026-11-05T');
        expect(document.body.textContent).toContain('1.000 kg');
        expect(document.body.textContent).toContain('0.800 kg');
        await exact('Back to counts');
        await exact('Open count');
        expect(api.get).toHaveBeenCalledWith(`/stock-counts/${id}`);
    });
    it('opens a count from its row (click, Enter, Space) badged by status, with no open-only column; count lines are not clickable (#243, #311)', async () => {
        await mount();
        const badge = document.querySelector('[data-testid="count-status"]')!;
        expect(badge.textContent?.trim()).toBe('Open');
        expect(badge.className).toContain('bg-info-bg');
        expect(document.querySelector('[data-testid="count-open"]')).toBeNull();
        expect(document.body.textContent).toContain(
            'Press Enter to open the count',
        );
        const row = () =>
            document.querySelector<HTMLTableRowElement>('tbody tr')!;
        expect(row().tabIndex).toBe(0);
        row().querySelector('td')!.click();
        await flush();
        expect(api.get).toHaveBeenCalledWith(`/stock-counts/${id}`);
        expect(document.querySelector('tr[data-row-click]')).toBeNull();
        for (const key of ['Enter', ' ']) {
            await exact('Back to counts');
            api.get.mockClear();
            row().dispatchEvent(
                new KeyboardEvent('keydown', { key, bubbles: true }),
            );
            await flush();
            expect(api.get).toHaveBeenCalledWith(`/stock-counts/${id}`);
        }
    });
    it('saves explicit zero and measured quantities without overwriting opening expectations', async () => {
        await mount();
        await exact('Open count');
        await enter('0.450');
        await exact('Save progress');
        expect(api.patch).toHaveBeenCalledWith(`/stock-counts/${id}`, {
            version: 0,
            lines: [{ line, countedQty: 450 }],
        });
        expect(document.body.textContent).toContain('-0.550 kg');
        await enter('0');
        await exact('Save progress');
        expect(count.lines[0].countedQty).toBe(0);
        expect(count.lines[0].expectedQty).toBe(1000);
    });
    it.each(['-1', '1.0001', 'abc', '9007199254740992'])(
        'rejects invalid measured entry %s without request',
        async (value) => {
            await mount();
            await exact('Open count');
            await enter(value);
            await exact('Save progress');
            expect(api.patch).not.toHaveBeenCalled();
            expect(document.body.textContent).toContain('valid nonnegative');
        },
    );
    it('keeps blanks uncounted, refuses clearing saved progress, and avoids empty save requests', async () => {
        await mount();
        await exact('Open count');
        await exact('Save progress');
        expect(api.patch).not.toHaveBeenCalled();
        await enter('0');
        await exact('Save progress');
        api.patch.mockClear();
        await enter('');
        await exact('Save progress');
        expect(document.body.textContent).toContain('cannot be cleared');
        expect(api.patch).not.toHaveBeenCalled();
    });
    it('saves before submitting, displays movement-adjusted projection and uses count/version manager context', async () => {
        await mount();
        await exact('Open count');
        await enter('0.900');
        await exact('Submit for approval');
        await exact('Submit count');
        expect(count.status).toBe(StockCountStatus.SUBMITTED);
        expect(document.body.textContent).toContain('0.700 kg');
        await exact('Manager approval and post');
        await type('Manager username', 'boss');
        await type('6-digit manager PIN', '012345');
        await exact('Approve action');
        await vi.waitFor(() =>
            expect(api.post).toHaveBeenCalledWith(
                `/stock-counts/${id}/approve`,
                { version: count.version - 1 },
                { headers: { 'X-Manager-Approval': 'grant' } },
            ),
        );
        expect(api.post).toHaveBeenCalledWith(
            '/auth/override',
            expect.objectContaining({
                action: OverrideAction.STOCK_COUNT,
                context: { stockCount: { countId: id, version: 2 } },
            }),
        );
        expect(
            document
                .querySelector('[data-testid="count-title-status"]')
                ?.textContent?.trim(),
        ).toBe('Approved');
    });
    it('cancels only after confirmation and leaves stock untouched before the confirmed call', async () => {
        await mount();
        await exact('Open count');
        await exact('Cancel count');
        expect(api.post).not.toHaveBeenCalled();
        await exact('Cancel');
        await vi.waitFor(() =>
            expect(document.querySelector('[role=dialog]')).toBeNull(),
        );
        expect(api.post).not.toHaveBeenCalled();
        await exact('Cancel count');
        await exact('Cancel count');
        expect(count.status).toBe(StockCountStatus.CANCELLED);
    });
    it('retains unsaved entries and shows save failure; blocks duplicate save and navigation while pending', async () => {
        const pending = deferred();
        api.patch.mockReturnValueOnce(pending.promise);
        await mount();
        await exact('Open count');
        await enter('0.9');
        await exact('Save progress');
        await exact('Save progress');
        expect(api.patch).toHaveBeenCalledTimes(1);
        const guard = routing.guard.mock.calls[
            routing.guard.mock.calls.length - 1
        ]?.[0] as () => Promise<boolean>;
        await expect(guard()).resolves.toBe(false);
        pending.reject(new Error('network'));
        await flush();
        expect(useUIStore().toasts).toEqual([
            expect.objectContaining({
                color: Color.ERROR,
                lines: [expect.stringContaining('Stock count could not')],
            }),
        ]);
        expect(document.body.textContent).not.toContain('Reload');
        expect(
            document.querySelector<HTMLInputElement>(`#count-${line}`)?.value,
        ).toBe('0.9');
    });
    it('ignores late loads after account change or unmount', async () => {
        const pending = deferred();
        api.get.mockImplementation((url: string) =>
            url === '/stock-counts'
                ? pending.promise
                : Promise.resolve({ data: { data: [], totalItems: 0 } }),
        );
        await mount();
        useAuthStore().user = {
            userId: 'other',
            username: 'other',
            roles: [Role.Adjuster],
        };
        await flush();
        pending.resolve({ data: { data: [count], totalItems: 1 } });
        await flush();
        expect(document.body.textContent).not.toContain('Open count');
    });
    it('preserves unsaved edits when Back is cancelled and warns on browser unload', async () => {
        await mount();
        await exact('Open count');
        await enter('0.5');
        const event = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
        await exact('Back to counts');
        await exact('Stay');
        expect(document.querySelector(`#count-${line}`)).not.toBeNull();
        await exact('Back to counts');
        await exact('Discard unsaved entries');
        expect(document.querySelector(`#count-${line}`)).toBeNull();
    });
    it('focuses a matching barcode and reports a barcode outside the scope', async () => {
        await mount();
        await exact('Open count');
        await type('Scan barcode', '12345678');
        field('Scan barcode').dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
        await flush();
        expect(document.activeElement?.id).toBe(`count-${line}`);
        await type('Scan barcode', 'missing');
        field('Scan barcode').dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
        await flush();
        expect(useUIStore().toasts).toEqual([
            expect.objectContaining({
                color: Color.ERROR,
                lines: ['Barcode is not in this count scope.'],
                durationMs: 5000,
            }),
        ]);
        expect(document.body.textContent).not.toContain('not in this count');
    });
    it('focuses a scanned line page-wide, the first uncounted batch first (#214)', async () => {
        const second = '507f1f77bcf86cd799439014';
        const base = count.lines[0];
        count.lines = [
            { ...base, tracksExpiry: true, batch: 'b1', batchNo: 'L7' },
            { ...base, _id: second, tracksExpiry: true, batch: 'b2' },
        ];
        await mount();
        await exact('Open count');
        (document.activeElement as HTMLElement | null)?.blur();
        wedgeScan('12345678', document.body);
        await flush();
        expect(document.activeElement?.id).toBe(`count-${line}`);
        await enter('5');
        (document.activeElement as HTMLElement).blur();
        wedgeScan('12345670', document.body);
        await flush();
        expect(useUIStore().toasts).toEqual([
            expect.objectContaining({
                color: Color.ERROR,
                lines: ['Barcode is not in this count scope.'],
                durationMs: 5000,
            }),
        ]);
        expect(document.body.textContent).not.toContain('not in this count');
        wedgeScan('12345678', document.body);
        await flush();
        expect(document.activeElement?.id).toBe(`count-${second}`);
        expect(document.body.textContent).not.toContain('not in this count');
    });
    it('colours the variance by sign in a right-aligned numeric column (#169)', async () => {
        await mount();
        await exact('Open count');
        const variance = () =>
            document.querySelector('[data-testid="count-variance"]')!;
        expect(variance().textContent).toBe('Not counted');
        expect(variance().className).toBe('text-muted');
        await enter('0.450');
        expect(variance().className.split(' ')).toContain('text-danger-fg');
        await enter('1.200');
        expect(variance().textContent).toBe('+0.200 kg');
        expect(variance().className.split(' ')).toContain('text-success-fg');
        await enter('1');
        expect(variance().className).toBe('text-muted');
        expect(variance().closest('td')!.className.split(/\s+/)).toEqual(
            expect.arrayContaining(['text-right', 'num']),
        );
    });
    it('creates a picked scope from server-resolved barcodes and category scope with explicit reference', async () => {
        await mount();
        await openNew();
        const select = inDialog('select')[0];
        select.value = 'products';
        select.dispatchEvent(new Event('change'));
        await flush();
        await type('Barcodes', '12345678 12345678');
        await exact('Start count');
        expect(api.post).toHaveBeenCalledWith('/stock-counts', {
            scope: 'products',
            products: [product],
        });
        await exact('Back to counts');
        await openNew();
        const scopeSelect = inDialog('select')[0];
        scopeSelect.value = 'category';
        scopeSelect.dispatchEvent(new Event('change'));
        await flush();
        const category = inDialog('select')[1];
        category.value = 'category';
        category.dispatchEvent(new Event('change'));
        await flush();
        await exact('Start count');
        expect(api.post).toHaveBeenCalledWith('/stock-counts', {
            scope: 'category',
            category: 'category',
        });
    });
    it('shows the empty state only after a successful empty load (#169)', async () => {
        const pending = deferred();
        api.get.mockImplementation((url: string) =>
            url === '/stock-counts'
                ? pending.promise
                : Promise.resolve({ data: { data: [], totalItems: 0 } }),
        );
        await mount();
        expect(document.body.textContent).not.toContain('No stock counts yet');
        pending.resolve({ data: { data: [], totalItems: 0 } });
        await flush();
        expect(document.body.textContent).toContain('No stock counts yet');
    });
    it('never says there are no counts after a failed first load (#169)', async () => {
        api.get.mockImplementation((url: string) =>
            url === '/stock-counts'
                ? Promise.reject(new Error('network'))
                : Promise.resolve({ data: { data: [], totalItems: 0 } }),
        );
        await mount();
        expect(document.body.textContent).not.toContain('No stock counts yet');
        expect(
            document.querySelector('[data-testid="table-error"]')?.textContent,
        ).toContain('Stock counts could not be loaded.');
    });
    it('shows list loading errors with retry and paginates sessions', async () => {
        let failed = false;
        api.get.mockImplementation((url: string) => {
            if (url === '/stock-counts' && !failed) {
                failed = true;
                return Promise.reject(new Error('network'));
            }
            return Promise.resolve({
                data: {
                    data: url === '/stock-counts' ? [count] : [],
                    totalItems: url === '/stock-counts' ? 1 : 0,
                },
            });
        });
        await mount();
        expect(document.querySelector('[role=alert]')).not.toBeNull();
        await exact('Retry');
        expect(document.querySelector('[role=alert]')).toBeNull();
        expect(
            document.querySelector('[data-testid="count-status"]'),
        ).not.toBeNull();
    });
    it('validates category and picked scope before sending a snapshot request', async () => {
        await mount();
        await openNew();
        const scope = inDialog('select')[0];
        scope.value = 'category';
        scope.dispatchEvent(new Event('change'));
        await flush();
        await exact('Start count');
        expect(api.post).not.toHaveBeenCalled();
        expect(
            document.querySelector('[data-testid="new-count-error"]')
                ?.textContent,
        ).toContain('Choose a category');
        scope.value = 'products';
        scope.dispatchEvent(new Event('change'));
        await flush();
        await exact('Start count');
        expect(api.post).not.toHaveBeenCalled();
        expect(document.body.textContent).toContain('distinct barcodes');
    });
    it('loads the next page without changing the saved count list until the response', async () => {
        api.get.mockImplementation((url: string) =>
            url === '/stock-counts'
                ? Promise.resolve({ data: { data: [count], totalItems: 40 } })
                : Promise.resolve({ data: { data: [], totalItems: 0 } }),
        );
        await mount();
        expect(api.get).toHaveBeenCalledWith('/stock-counts', {
            params: { page: 1, limit: 10 },
        });
        api.get.mockClear();
        await exact('Next');
        expect(api.get).toHaveBeenCalledTimes(1);
        expect(api.get).toHaveBeenCalledWith('/stock-counts', {
            params: { page: 2, limit: 10 },
        });
    });
    it('reloads a stale detail only after confirming unsaved edits, not merely the background list', async () => {
        await mount();
        await exact('Open count');
        await enter('0.5');
        api.patch.mockRejectedValueOnce(
            conflict('Stock count changed. Reload it before continuing.'),
        );
        await exact('Save progress');
        await exact('Reload');
        await exact('Stay');
        expect(
            document.querySelector<HTMLInputElement>(`#count-${line}`)?.value,
        ).toBe('0.5');
        await vi.waitFor(() =>
            expect(document.querySelector('[role=dialog]')).toBeNull(),
        );
        count.version = 5;
        count.lines[0].countedQty = 800;
        await exact('Reload');
        await exact('Discard unsaved entries');
        expect(api.get).toHaveBeenLastCalledWith(`/stock-counts/${id}`);
        expect(
            document.querySelector<HTMLInputElement>(`#count-${line}`)?.value,
        ).toBe('0.800');
    });
    it('shows the opening time in the store timezone', async () => {
        count.createdAt = '2026-11-05T16:30:00.000Z';
        await mount();
        expect(document.body.textContent).toContain('Nov 6, 2026');
        expect(document.body.textContent).toContain('12:30');
        await exact('Open count');
        expect(document.body.textContent).toMatch(/Created\s*Nov 6, 2026/);
    });
    it('requires acknowledging uncounted lines before focusing the first missing quantity', async () => {
        await mount();
        await exact('Open count');
        const input = document.getElementById(`count-${line}`)!;
        expect(input.closest('tr')!.className).not.toContain('bg-danger-bg!');
        await exact('Submit for approval');
        const dialog = document.querySelector('[role=dialog]')!;
        expect(dialog.textContent).toContain(
            'Count every line before submitting',
        );
        expect(dialog.textContent).toContain('Enter 0 for none');
        expect(dialog.textContent).toContain('Uncounted: Rice');
        expect(document.activeElement?.textContent?.trim()).toBe(
            'I understand',
        );
        expect(dialog.querySelector('[aria-label="Close"]')).toBeNull();
        document.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        );
        dialog.parentElement!.dispatchEvent(
            new MouseEvent('mousedown', { bubbles: true }),
        );
        await flush();
        expect(document.querySelector('[role=dialog]')).not.toBeNull();
        expect(api.post).not.toHaveBeenCalled();
        expect(api.patch).not.toHaveBeenCalled();
        await exact('I understand');
        await vi.waitFor(() =>
            expect(document.querySelector('[role=dialog]')).toBeNull(),
        );
        expect(document.activeElement?.id).toBe(`count-${line}`);
        expect(input.getAttribute('aria-invalid')).toBe('true');
        expect(input.closest('tr')!.className).toContain('bg-danger-bg!');
    });
    it('highlights only missing rows, clears each when counted, and retains highlights after saving progress', async () => {
        const second = '507f1f77bcf86cd799439014';
        count.lines.push({ ...count.lines[0], _id: second, name: 'Apples' });
        await mount();
        await exact('Open count');
        await exact('Submit for approval');
        await exact('I understand');
        await enter('abc');
        expect(
            document.getElementById(`count-${line}`)!.closest('tr')!.className,
        ).toContain('bg-danger-bg!');
        await enter('0');
        const firstInput = document.getElementById(`count-${line}`)!;
        const secondInput = document.getElementById(
            `count-${second}`,
        ) as HTMLInputElement;
        expect(firstInput.closest('tr')!.className).not.toContain(
            'bg-danger-bg!',
        );
        expect(firstInput.hasAttribute('aria-invalid')).toBe(false);
        expect(secondInput.closest('tr')!.className).toContain('bg-danger-bg!');
        await exact('Save progress');
        expect(secondInput.closest('tr')!.className).toContain('bg-danger-bg!');
        secondInput.value = '1';
        secondInput.dispatchEvent(new Event('input'));
        await flush();
        expect(secondInput.closest('tr')!.className).not.toContain(
            'bg-danger-bg!',
        );
        expect(secondInput.hasAttribute('aria-invalid')).toBe(false);
        await exact('Submit for approval');
        expect(dialogTitles()).toContain('Submit stock count?');
        await exact('Cancel');
    });
    it('starts another count without showing missing-row errors from the previous count', async () => {
        await mount();
        await exact('Open count');
        await exact('Submit for approval');
        await exact('I understand');
        await exact('Back to counts');
        await exact('Open count');
        expect(
            document.getElementById(`count-${line}`)!.closest('tr')!.className,
        ).not.toContain('bg-danger-bg!');
    });
    it('shows a server refusal of submit as an error toast, not a load error', async () => {
        await mount();
        await exact('Open count');
        await enter('1');
        api.post.mockRejectedValueOnce(new Error('refused'));
        await exact('Submit for approval');
        await exact('Submit count');
        expect(useUIStore().toasts[0]?.color).toBe(Color.ERROR);
        expect(document.body.textContent).not.toContain('Reload');
    });
    it('confirms a saved count with a success toast', async () => {
        await mount();
        await exact('Open count');
        await enter('0.5');
        await exact('Save progress');
        expect(useUIStore().toasts).toEqual([
            expect.objectContaining({
                color: Color.SUCCESS,
                lines: ['Count progress saved.'],
            }),
        ]);
    });
    it('words the manager approval for a stock count, not the register', async () => {
        count.status = StockCountStatus.SUBMITTED;
        count.lines[0].countedQty = 900;
        await mount();
        await exact('Open count');
        await exact('Manager approval and post');
        expect(document.body.textContent).toContain(
            'applies to this count only',
        );
        expect(document.body.textContent).not.toContain('cashier');
    });
    it('names each uncounted batch of a tracked product by batch or expiry', async () => {
        const base = count.lines[0];
        count.lines = [
            { ...base, tracksExpiry: true, batch: 'b1', batchNo: 'L7' },
            {
                ...base,
                _id: '507f1f77bcf86cd799439014',
                tracksExpiry: true,
                batch: 'b2',
                expiryDate: '2026-12-01',
            },
        ];
        await mount();
        await exact('Open count');
        await exact('Submit for approval');
        expect(document.body.textContent).toContain(
            'Uncounted: Rice (batch L7), Rice (expires 2026-12-01).',
        );
    });
    it('does not claim a save when nothing changed', async () => {
        await mount();
        await exact('Open count');
        await exact('Save progress');
        expect(api.patch).not.toHaveBeenCalled();
        expect(useUIStore().toasts).toEqual([]);
    });
});

describe('New count from the Stock corrections section (#580)', () => {
    afterEach(() => {
        routing.route.value = { query: {} };
        routing.replace.mockReset();
    });

    it('focuses the start form on ?new=1 and drops the flag', async () => {
        api.get.mockResolvedValue({ data: { data: [], totalItems: 0 } });
        routing.route.value = { query: { new: '1' } };
        await mount();
        await flush();
        const dialog = document.activeElement?.closest('[role=dialog]');
        expect(dialog?.textContent).toContain('New count');
        expect(dialog?.textContent).toContain('Start count');
        expect(routing.replace).toHaveBeenCalledWith({ query: {} });
    });

    it('keeps the open count addressed when Stay is chosen (review)', async () => {
        await mount();
        await exact('Open count');
        await enter('0.5');
        routing.route.value = { query: { new: '1' } };
        await flush();
        await exact('Stay');
        await flush();

        expect(document.querySelector(`#count-${line}`)).not.toBeNull();
        expect(routing.replace).toHaveBeenLastCalledWith({
            query: { source: id },
        });
    });
});

describe('Counts list pattern (#585)', () => {
    afterEach(() => {
        routing.route.value = { query: {} };
        routing.replace.mockReset();
    });
    const listCalls = () =>
        api.get.mock.calls.filter(([url]) => url === '/stock-counts');
    const chip = (label: string) =>
        [
            ...document.querySelectorAll<HTMLButtonElement>(
                'button[aria-pressed]',
            ),
        ].find((b) => b.textContent?.trim() === label)!;

    it('offers every status as a chip and applies one on page 1 with one load, kept in ?status=', async () => {
        api.get.mockImplementation((url: string) =>
            Promise.resolve({
                data: {
                    data: url === '/stock-counts' ? [count] : [],
                    totalItems: url === '/stock-counts' ? 40 : 0,
                },
            }),
        );
        await mount();
        expect(
            [...document.querySelectorAll('button[aria-pressed]')].map((b) =>
                b.textContent?.trim(),
            ),
        ).toEqual(['All', 'Open', 'Submitted', 'Approved', 'Cancelled']);
        await exact('Next');
        api.get.mockClear();
        chip('Submitted').click();
        await flush();
        expect(listCalls()).toEqual([
            [
                '/stock-counts',
                { params: { page: 1, limit: 10, status: 'SUBMITTED' } },
            ],
        ]);
        expect(routing.replace).toHaveBeenLastCalledWith({
            query: { status: 'SUBMITTED' },
        });
        api.get.mockClear();
        chip('All').click();
        await flush();
        expect(listCalls()).toEqual([
            ['/stock-counts', { params: { page: 1, limit: 10 } }],
        ]);
        expect(routing.replace).toHaveBeenLastCalledWith({ query: {} });
    });

    it('opens filtered by a ?status= deep link, and ignores an unknown one', async () => {
        routing.route.value = { query: { status: 'SUBMITTED' } };
        await mount();
        expect(listCalls()).toEqual([
            [
                '/stock-counts',
                { params: { page: 1, limit: 10, status: 'SUBMITTED' } },
            ],
        ]);
        expect(chip('Submitted').getAttribute('aria-pressed')).toBe('true');
        app?.unmount();
        document.body.innerHTML = '';
        api.get.mockClear();
        routing.route.value = { query: { status: 'bogus' } };
        await mount();
        expect(listCalls()).toEqual([
            ['/stock-counts', { params: { page: 1, limit: 10 } }],
        ]);
    });

    it('follows a ?status= link that arrives while the list is open', async () => {
        await mount();
        api.get.mockClear();
        routing.route.value = { query: { status: 'OPEN' } };
        await flush();
        expect(listCalls()).toEqual([
            [
                '/stock-counts',
                { params: { page: 1, limit: 10, status: 'OPEN' } },
            ],
        ]);
        expect(chip('Open').getAttribute('aria-pressed')).toBe('true');
    });

    it('names a filtered empty list by its status', async () => {
        routing.route.value = { query: { status: 'CANCELLED' } };
        api.get.mockResolvedValue({ data: { data: [], totalItems: 0 } });
        await mount();
        expect(document.body.textContent).toContain(
            'No stock counts with this status',
        );
    });

    it('lists counts by reference and heads the editor with reference, badge and meta line', async () => {
        count.scope = 'category';
        count.category = 'category';
        await mount();
        expect(document.querySelector('tbody')?.textContent).toContain(
            'Stock count 99439011',
        );
        await exact('Open count');
        expect(document.querySelector('h1')?.textContent).toContain(
            'Stock count 99439011',
        );
        const badge = document.querySelector(
            '[data-testid="count-title-status"]',
        )!;
        expect(badge.textContent?.trim()).toBe('Open');
        const meta = document.querySelector('[data-testid="details-meta"]')!;
        expect(meta.textContent).toContain('Created');
        expect(meta.textContent).toContain('by counter');
        expect(meta.textContent).toContain('Category: Food');
        expect(document.body.textContent).not.toContain('Reference:');
    });

    it('closes the New count dialog on Cancel without a request', async () => {
        await mount();
        await openNew();
        await exact('Cancel');
        await vi.waitFor(() =>
            expect(document.querySelector('[role=dialog]')).toBeNull(),
        );
        expect(api.post).not.toHaveBeenCalled();
    });
});

describe('Review fixes (#585)', () => {
    afterEach(() => {
        routing.route.value = { query: {} };
        routing.replace.mockReset();
    });
    const listCalls = () =>
        api.get.mock.calls.filter(([url]) => url === '/stock-counts');

    it('shows a refused Start count in the dialog, not a toast', async () => {
        await mount();
        await openNew();
        api.post.mockRejectedValueOnce(conflict('Too many lines.'));
        await exact('Start count');
        expect(
            document.querySelector('[data-testid="new-count-error"]')
                ?.textContent,
        ).toContain('Too many lines.');
        expect(useUIStore().toasts).toEqual([]);
        expect(document.querySelector('[role=dialog]')).not.toBeNull();
    });

    it('leaves an open count for a ?status= link and lists that status', async () => {
        await mount();
        await exact('Open count');
        api.get.mockClear();
        routing.route.value = { query: { status: 'SUBMITTED' } };
        await flush();
        expect(document.querySelector(`#count-${line}`)).toBeNull();
        expect(listCalls()).toEqual([
            [
                '/stock-counts',
                { params: { page: 1, limit: 10, status: 'SUBMITTED' } },
            ],
        ]);
    });

    it('keeps the count and its address when unsaved entries are kept', async () => {
        await mount();
        await exact('Open count');
        await enter('0.5');
        routing.route.value = { query: { status: 'SUBMITTED' } };
        await flush();
        await exact('Stay');
        await flush();
        expect(document.querySelector(`#count-${line}`)).not.toBeNull();
        expect(routing.replace).toHaveBeenLastCalledWith({
            query: { source: id },
        });
    });

    it('never guesses a category name it could not load', async () => {
        count.scope = 'category';
        count.category = 'unknown';
        await mount();
        await exact('Open count');
        expect(
            document.querySelector('[data-testid="details-meta"]')?.textContent,
        ).toContain('Category (name unavailable)');
    });

    it('drops the New count hint from a filtered empty list', async () => {
        routing.route.value = { query: { status: 'CANCELLED' } };
        api.get.mockResolvedValue({ data: { data: [], totalItems: 0 } });
        await mount();
        expect(document.body.textContent).not.toContain('Use New count');
    });
});
