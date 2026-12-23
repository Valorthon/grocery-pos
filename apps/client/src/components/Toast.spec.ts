import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type App, createApp, nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import {
    Color,
    REGISTER_TOAST_IDLE,
    TOAST_DEDUPE_MS,
    TOAST_DURATION_MS,
    useUIStore,
} from '@/stores/ui';
import Toast from './Toast.vue';
import { REGISTER_BOTTOM } from './toast-placement';
import { type ModalEntry, pushModal, removeModal } from './ui/modal-stack';

let app: App | null = null;

beforeEach(() => {
    vi.useFakeTimers();
    const pinia = createPinia();
    setActivePinia(pinia);
    const host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(Toast);
    app.use(pinia);
    app.mount(host);
});

afterEach(() => {
    app?.unmount();
    app = null;
    document.body.innerHTML = '';
    vi.useRealTimers();
});

const toasts = () => [
    ...document.querySelectorAll<HTMLElement>('[data-testid="toast"]'),
];

describe('Toast over an open modal (issue #423)', () => {
    const stack = () =>
        document.querySelector<HTMLElement>('[data-testid="toast-stack"]')!;

    function openModal(): ModalEntry {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const entry: ModalEntry = {
            root: () => host,
            panel: () => host,
            closable: () => true,
            close: () => undefined,
            opener: null,
        };
        pushModal(entry);
        return entry;
    }

    it('moves the stack to the top while a modal is open', async () => {
        const ui = useUIStore();
        ui.toastPlacement = 'bottom-center';
        ui.queueMessage(Color.ERROR, 'Save failed');
        await nextTick();
        expect(stack().className).toContain('bottom-4');

        const entry = openModal();
        await nextTick();
        expect(stack().className).toContain('top-4');
        expect(stack().className).not.toMatch(/\bbottom-/);

        removeModal(entry);
        await nextTick();
        expect(stack().className).toContain('bottom-4');
    });

    it('moves the register stack to the top while a modal is open', async () => {
        const ui = useUIStore();
        ui.toastPlacement = 'register';
        ui.queueMessage(Color.ERROR, 'Charge failed');
        await nextTick();
        expect(stack().className).toMatch(/\bbottom-24\b/);

        const entry = openModal();
        await nextTick();
        expect(stack().className).toContain('top-4');
        expect(stack().className).not.toMatch(/\bbottom-/);
        removeModal(entry);
    });

    it('keeps admin errors clear of an open modal', async () => {
        useUIStore().queueMessage(Color.ERROR, 'Save failed');
        await nextTick();
        expect(stack().className).toContain('left-1/2');
        const entry = openModal();
        await nextTick();
        expect(stack().className).toContain('top-4');
        expect(stack().className).not.toContain('right-4');
        removeModal(entry);
        await nextTick();
        expect(stack().className).toContain('left-1/2');
    });

    it('keeps admin notices off a phone dialog footer (#631)', async () => {
        useUIStore().queueMessage(Color.INFO, 'Saved');
        await nextTick();
        expect(stack().className).toMatch(/(^|\s)bottom-4\b/);
        const entry = openModal();
        await nextTick();
        expect(stack().className.split(/\s+/)).toContain('top-4');
        expect(stack().className.split(/\s+/)).not.toContain('bottom-4');
        expect(stack().className).toContain('sm:right-4');
        removeModal(entry);
    });

    it('gives the close button a 44px target', async () => {
        useUIStore().queueMessage(Color.INFO, 'No access');
        await nextTick();
        const close = toasts()[0].querySelector<HTMLElement>(
            '[aria-label="Dismiss notification"]',
        )!;
        expect(close.className).toContain('min-h-11');
        expect(close.className).toContain('min-w-11');
    });
});

describe('Toast (issue #18)', () => {
    it('renders every message queued in the same tick', async () => {
        const ui = useUIStore();
        ui.queueMessage(Color.ERROR, 'first');
        ui.queueMessage(Color.ERROR, 'second');
        ui.queueMessage(Color.SUCCESS, 'third');
        await nextTick();

        expect(toasts().map((t) => t.textContent?.trim())).toEqual([
            'first',
            'second',
            'third',
        ]);
    });

    it('announces errors as alerts and the rest as status', async () => {
        const ui = useUIStore();
        ui.queueMessage(Color.ERROR, 'Sale failed');
        ui.queueMessage(Color.SUCCESS, 'Saved');
        await nextTick();

        const [error, success] = toasts();
        expect(error.getAttribute('role')).toBe('alert');
        // Success sits in one persistent polite live region, not its own.
        expect(success.getAttribute('role')).toBeNull();
        const region = document.querySelector('[data-testid="toast-status"]')!;
        expect(region.getAttribute('aria-live')).toBe('polite');
        expect(region.contains(success)).toBe(true);
    });

    it('keeps the polite live region in the page while it is empty', () => {
        expect(
            document
                .querySelector('[data-testid="toast-status"]')
                ?.getAttribute('aria-live'),
        ).toBe('polite');
    });

    it('removes an expired success from the page', async () => {
        useUIStore().queueMessage(Color.SUCCESS, 'Saved');
        await nextTick();
        expect(toasts()).toHaveLength(1);

        vi.advanceTimersByTime(TOAST_DURATION_MS);
        await nextTick();
        // Let the leave transition finish.
        vi.advanceTimersByTime(1000);
        await nextTick();

        expect(toasts()).toHaveLength(0);
    });

    it('reads a repeat count as text, not an aria-label', async () => {
        const ui = useUIStore();
        ui.queueMessage(Color.ERROR, 'Sale failed');
        vi.advanceTimersByTime(TOAST_DEDUPE_MS);
        ui.queueMessage(Color.ERROR, 'Sale failed');
        await nextTick();

        const toast = toasts()[0];
        expect(toast.querySelector('.sr-only')?.textContent).toBe(
            '(repeated 2 times)',
        );
        expect(toast.querySelector('[aria-label^="shown"]')).toBeNull();
    });

    it('scrolls a long stack instead of covering the page', () => {
        const stack = document.querySelector('[data-testid="toast-stack"]')!;
        expect(stack.className).toContain('overflow-y-auto');
        expect(stack.className).toMatch(/max-h-/);
    });

    it('keeps an error on screen and lets a success expire', async () => {
        const ui = useUIStore();
        ui.queueMessage(Color.ERROR, 'Please log in to continue');
        ui.queueMessage(Color.SUCCESS, 'Saved');
        await nextTick();

        vi.advanceTimersByTime(TOAST_DURATION_MS * 5);
        await nextTick();

        expect(ui.toasts.map((t) => t.lines[0])).toEqual([
            'Please log in to continue',
        ]);
    });

    it('closes a toast from its labelled close button', async () => {
        const ui = useUIStore();
        ui.queueMessage(Color.ERROR, 'Sale failed');
        await nextTick();

        const close = toasts()[0].querySelector<HTMLButtonElement>(
            'button[aria-label="Dismiss notification"]',
        )!;
        close.click();
        await nextTick();

        expect(ui.toasts).toEqual([]);
    });

    it('shows a list of messages as one toast', async () => {
        useUIStore().queueMessage(Color.ERROR, ['Item 1: bad', 'Item 2: bad']);
        await nextTick();

        expect(toasts()).toHaveLength(1);
        expect(
            [...toasts()[0].querySelectorAll('li')].map((li) =>
                li.textContent?.trim(),
            ),
        ).toEqual(['Item 1: bad', 'Item 2: bad']);
    });
});

describe('Toast placement (#85)', () => {
    const stack = () =>
        document.querySelector<HTMLElement>('[data-testid="toast-stack"]')!;
    const classes = () => stack().className.split(/\s+/);

    it('sits top-right from sm and bottom-centre on phones by default (the admin layout, #631)', () => {
        expect(useUIStore().toastPlacement).toBe('top-right');
        expect(classes()).toEqual(
            expect.arrayContaining([
                'fixed',
                'bottom-4',
                'left-1/2',
                '-translate-x-1/2',
                'sm:top-4',
                'sm:right-4',
                'sm:bottom-auto',
            ]),
        );
        expect(classes()).not.toContain('top-4');
    });

    it('sits bottom-center in the seller layout', async () => {
        useUIStore().toastPlacement = 'bottom-center';
        await nextTick();
        expect(classes()).toEqual(
            expect.arrayContaining([
                'bottom-4',
                'left-1/2',
                '-translate-x-1/2',
                'items-center',
            ]),
        );
        expect(classes()).not.toContain('top-4');
        expect(classes()).not.toContain('right-4');
    });

    it('shows admin errors at the top centre and restores the corner when dismissed', async () => {
        const ui = useUIStore();
        ui.queueMessage(Color.ERROR, 'Barcode is not in this count scope.');
        await nextTick();
        expect(classes()).toEqual(
            expect.arrayContaining([
                'top-4',
                'left-1/2',
                '-translate-x-1/2',
                'items-center',
            ]),
        );
        expect(classes()).not.toContain('right-4');
        expect(classes()).not.toContain('-translate-y-1/2');
        ui.dismiss(ui.toasts[0].id);
        await nextTick();
        expect(classes()).toEqual(
            expect.arrayContaining(['sm:top-4', 'sm:right-4']),
        );
    });

    it('clears the Tender footer on the register, centred on the viewport until the column is measured', async () => {
        useUIStore().toastPlacement = 'register';
        await nextTick();
        expect(classes()).toEqual(
            expect.arrayContaining([
                'bottom-24',
                'lg:bottom-4',
                'left-1/2',
                '-translate-x-1/2',
            ]),
        );
        expect(classes()).not.toContain('top-4');
        expect(stack().style.left).toBe('');
    });

    it('goes to the top while the tender sheet is open (#85 review)', async () => {
        const ui = useUIStore();
        ui.toastPlacement = 'register';
        ui.registerToast = { ...REGISTER_TOAST_IDLE, sheetOpen: true };
        await nextTick();
        expect(classes()).toEqual(
            expect.arrayContaining(['top-4', 'left-1/2', '-translate-x-1/2']),
        );
        expect(stack().className).not.toMatch(/\bbottom-/);

        ui.registerToast = { ...REGISTER_TOAST_IDLE };
        await nextTick();
        expect(classes()).toContain('bottom-24');
        expect(classes()).not.toContain('top-4');
    });

    it('rises above the Undo bar while it shows (#85 review)', async () => {
        const ui = useUIStore();
        ui.toastPlacement = 'register';
        ui.registerToast = { ...REGISTER_TOAST_IDLE, undoShown: true };
        await nextTick();
        expect(classes()).toEqual(
            expect.arrayContaining([
                'bottom-44',
                'sm:bottom-48',
                'lg:bottom-28',
            ]),
        );
        expect(classes()).not.toContain('bottom-24');
        expect(classes()).not.toContain('lg:bottom-4');
    });

    it('centres on the measured ticket column, sidebar included (#85 review)', async () => {
        const ui = useUIStore();
        ui.toastPlacement = 'register';
        // lg, sidebar expanded (256px) and a 400px tender panel at 1024px.
        ui.registerToast = {
            ...REGISTER_TOAST_IDLE,
            column: { center: 440, width: 368 },
        };
        await nextTick();
        expect(stack().style.left).toBe('440px');
        expect(stack().style.maxWidth).toBe('min(28rem, 336px)');
        expect(classes()).toContain('-translate-x-1/2');
        expect(classes()).not.toContain('left-1/2');
    });

    it('keeps errors as alerts, above the rest, wherever it sits', async () => {
        const ui = useUIStore();
        ui.toastPlacement = 'register';
        ui.queueMessage(Color.SUCCESS, 'Saved');
        ui.queueMessage(Color.ERROR, 'Sale failed');
        await nextTick();

        const [error, success] = toasts();
        expect(error.textContent?.trim()).toBe('Sale failed');
        expect(error.getAttribute('role')).toBe('alert');
        expect(success.textContent?.trim()).toBe('Saved');
        expect(stack().contains(error)).toBe(true);
    });
});

describe('Toast width (#714)', () => {
    // jsdom has no layout: these pin the classes the geometry rests on.
    const stack = () =>
        document.querySelector<HTMLElement>('[data-testid="toast-stack"]')!;
    const classes = (el: HTMLElement) => el.className.split(/\s+/);

    it.each([
        ['top-right', {}],
        ['bottom-center', {}],
        ['register', {}],
        ['register', { column: { center: 188, width: 375 } }],
        ['register', { sheetOpen: true }],
    ] as const)(
        'takes its width from the text, capped, at %s %o',
        async (placement, state) => {
            const ui = useUIStore();
            ui.toastPlacement = placement;
            ui.registerToast = { ...REGISTER_TOAST_IDLE, ...state };
            ui.queueMessage(Color.INFO, 'Saved');
            await nextTick();
            expect(classes(stack())).toEqual(
                expect.arrayContaining([
                    'w-max',
                    'max-w-[calc(100vw-2rem)]',
                    'sm:max-w-md',
                ]),
            );
        },
    );

    it('lets a word longer than the box wrap inside it', async () => {
        useUIStore().queueMessage(Color.INFO, 'X'.repeat(90));
        await nextTick();
        const text = toasts()[0].querySelector('span')!.parentElement!;
        expect(classes(text)).toContain('wrap-anywhere');
    });

    it('takes presses on the toasts only while no modal is open', async () => {
        useUIStore().queueMessage(Color.INFO, 'Saved');
        await nextTick();
        expect(classes(stack())).toContain('pointer-events-none');
        expect(classes(stack())).not.toContain('pointer-events-auto');
        expect(classes(toasts()[0])).toContain('pointer-events-auto');
    });

    it('takes every press over a modal, so none reaches its backdrop', async () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const entry: ModalEntry = {
            root: () => host,
            panel: () => host,
            closable: () => true,
            close: () => undefined,
            opener: null,
        };
        useUIStore().queueMessage(Color.INFO, 'Saved');
        pushModal(entry);
        await nextTick();
        expect(classes(stack())).toContain('pointer-events-auto');
        expect(classes(stack())).not.toContain('pointer-events-none');

        removeModal(entry);
        await nextTick();
        expect(classes(stack())).toContain('pointer-events-none');
    });
});

describe('Register toast offsets (#714)', () => {
    /** Each breakpoint's bottom offset and max-height cut, in rem. */
    function offsets(classes: string) {
        const found: Record<string, { bottom?: number; cut?: number }> = {};
        for (const name of classes.split(/\s+/)) {
            const [, at = '', bottom, cut] =
                /^(?:(\w+):)?(?:bottom-(\d+)|max-h-\[calc\(100dvh-(\d+)rem\)\])$/.exec(
                    name,
                ) ?? [];
            found[at] ??= {};
            if (bottom) found[at].bottom = Number(bottom) / 4;
            if (cut) found[at].cut = Number(cut);
        }
        return found;
    }

    it.each([
        ['plain', { '': 6, lg: 1 }],
        ['aboveUndo', { '': 11, sm: 12, lg: 7 }],
    ] as const)(
        '%s keeps 1rem free above the tallest stack at every size',
        (key, bottoms) => {
            expect(offsets(REGISTER_BOTTOM[key])).toEqual(
                Object.fromEntries(
                    Object.entries(bottoms).map(([at, bottom]) => [
                        at,
                        { bottom, cut: bottom + 1 },
                    ]),
                ),
            );
        },
    );
});

describe('ToastItem tokens (#156)', () => {
    it('colours each kind with the status tokens', async () => {
        const ui = useUIStore();
        ui.queueMessage(Color.SUCCESS, 'ok');
        ui.queueMessage(Color.ERROR, 'bad');
        ui.queueMessage(Color.INFO, 'fyi');
        await nextTick();
        const cls = (color: string) =>
            toasts()
                .find((t) => t.dataset.color === color)!
                .className.split(/\s+/);
        const [ok, bad, fyi] = ['success', 'error', 'info'].map(cls);
        expect(ok).toEqual(
            expect.arrayContaining(['bg-success-bg', 'text-success-fg']),
        );
        expect(bad).toEqual(
            expect.arrayContaining(['bg-danger-bg', 'text-danger-fg']),
        );
        expect(fyi).toEqual(expect.arrayContaining(['bg-ink', 'text-surface']));
        for (const t of toasts()) {
            const dismiss = t.querySelector<HTMLElement>(
                '[aria-label="Dismiss notification"]',
            )!;
            expect(dismiss.className.split(/\s+/)).toEqual(
                expect.arrayContaining(['focus-ring', 'rounded-control']),
            );
            expect(dismiss.className).not.toMatch(/outline-none/);
            expect(t.outerHTML).not.toMatch(/\b(?:slate|red|emerald)-\d/);
        }
    });
});
