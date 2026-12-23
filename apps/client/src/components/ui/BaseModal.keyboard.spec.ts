import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type App, createApp, h, ref } from 'vue';
import { flush } from '@/testing/form-dom';
import { stubVisualViewport } from '@/testing/visual-viewport';
import BaseModal from './BaseModal.vue';

/** An on-screen keyboard over a 384x673 phone page (#721). */
let app: App | null = null;
let viewport: ReturnType<typeof stubVisualViewport>;

beforeEach(() => {
    viewport = stubVisualViewport(673);
});
afterEach(() => {
    app?.unmount();
    app = null;
    document.body.innerHTML = '';
    viewport.restore();
});

/** One modal per title, all closed; `open[i].value = true` opens it. */
function mountModals(titles: string[], props: Record<string, unknown> = {}) {
    const open = titles.map(() => ref(false));
    const host = document.createElement('div');
    document.body.append(host);
    app = createApp({
        render: () =>
            titles.map((title, i) =>
                h(
                    BaseModal,
                    {
                        modelValue: open[i].value,
                        'onUpdate:modelValue': (v: boolean) =>
                            (open[i].value = v),
                        title,
                        ...props,
                    },
                    {
                        default: () => h('input'),
                        footer: () => h('button', 'Save'),
                    },
                ),
            ),
    });
    app.mount(host);
    return open;
}

const dialog = (title = 'Add supplier') =>
    [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(
        (el) => el.querySelector('h2')?.textContent?.trim() === title,
    )!;
const backdrop = (title?: string) => dialog(title).parentElement!;
const body = () => dialog().querySelector<HTMLElement>('[data-modal-body]')!;
/** An element's classes without the enter transition's own. */
const settled = (el: HTMLElement) =>
    el.className.replace(
        / (?:opacity|scale|duration|ease)-\S+| transition\b/g,
        '',
    );
const rows = (title?: string) => backdrop(title).style.gridTemplateRows;

async function openOne(props: Record<string, unknown> = {}) {
    const [open] = mountModals(['Add supplier'], props);
    open.value = true;
    await flush();
    return open;
}

async function setView(
    ...args: Parameters<ReturnType<typeof stubVisualViewport>['set']>
) {
    viewport.set(...args);
    await flush();
}

describe('BaseModal over an on-screen keyboard (#721)', () => {
    it.each([true, false])(
        'fits the visible part and scrolls its body (scrollable: %s)',
        async (scrollable) => {
            await openOne({ scrollable });
            const before = [settled(backdrop()), settled(dialog())];
            const bodyBefore = body().className;
            expect(rows()).toBe('');

            await setView({ height: 335 });
            expect(rows()).toBe('0px 335px');
            // The backdrop still covers the whole page.
            expect(backdrop().className).toMatch(/\bfixed inset-0\b/);
            expect(dialog().className).toMatch(/\brow-start-2\b/);
            expect(dialog().className).toContain('max-h-[calc(100%-1rem)]');
            expect(dialog().className).not.toContain('92dvh');
            expect(body().className).toMatch(/\boverflow-y-auto\b/);

            // Closing the keyboard gives the dialog back exactly.
            await setView({ height: 673 });
            expect(rows()).toBe('');
            expect([settled(backdrop()), settled(dialog())]).toEqual(before);
            expect(body().className).toBe(bodyBefore);
        },
    );

    it('follows the browser panning the page', async () => {
        await openOne();
        await setView({ height: 335 });
        await setView({ offsetTop: 210 }, 'scroll');
        expect(rows()).toBe('210px 335px');
        await setView({ offsetTop: 0 }, 'scroll');
        expect(rows()).toBe('0px 335px');
    });

    it('ignores a pinch-zoom', async () => {
        await openOne();
        await setView({ height: 336.5, scale: 2, offsetTop: 100 });
        expect(rows()).toBe('');

        await setView({ height: 335, scale: 1, offsetTop: 40 });
        expect(rows()).toBe('40px 335px');
        await setView({ height: 167.5, scale: 2, offsetTop: 300 });
        expect(rows()).toBe('40px 335px');
    });

    it('scrolls as a whole when there is very little room', async () => {
        await openOne({ scrollable: true });
        await setView({ height: 130 });
        expect(dialog().className).toMatch(/\boverflow-y-auto\b/);
        expect(body().className).not.toMatch(/\boverflow-y-auto\b/);
        expect(body().className).not.toMatch(/\bmin-h-0\b/);
    });

    it('measures the page again after a rotation', async () => {
        await openOne();
        await setView({ height: 335, offsetTop: 338 });
        viewport.setLayout(320);
        await setView({ height: 150, offsetTop: 0 });
        expect(rows()).toBe('0px 150px');
        await setView({ height: 320 });
        expect(rows()).toBe('');
    });

    it('keeps nested dialogs in the visible part, each cleaning up', async () => {
        const [lower, upper] = mountModals(['Lower', 'Upper']);
        lower.value = true;
        await flush();
        expect(viewport.listeners()).toBe(2);
        await setView({ height: 335 });
        upper.value = true;
        await flush();
        expect(viewport.listeners()).toBe(4);
        expect([rows('Lower'), rows('Upper')]).toEqual([
            '0px 335px',
            '0px 335px',
        ]);

        upper.value = false;
        await flush();
        expect(viewport.listeners()).toBe(2);
        await setView({ height: 300 });
        expect(rows('Lower')).toBe('0px 300px');

        app!.unmount();
        app = null;
        expect(viewport.listeners()).toBe(0);
    });

    it('stays as it was without visualViewport', async () => {
        vi.stubGlobal('visualViewport', undefined);
        try {
            await openOne({ scrollable: true });
            expect(rows()).toBe('');
            expect(dialog().className).toContain('92dvh');
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('scrolls the focused field into the shrunken body', async () => {
        await openOne({ scrollable: true });
        const input = body().querySelector('input')!;
        input.focus();
        const box = (top: number, bottom: number) => () =>
            ({ top, bottom }) as DOMRect;
        body().style.overflowY = 'auto';
        Object.defineProperty(body(), 'scrollHeight', { value: 2000 });
        body().getBoundingClientRect = box(60, 240);
        input.getBoundingClientRect = box(500, 544);

        await setView({ height: 335 });
        // Centred: 522 is brought to 150.
        expect(body().scrollTop).toBe(372);

        // Already in view: a further resize leaves it alone.
        input.getBoundingClientRect = box(120, 164);
        await setView({ height: 330 });
        expect(body().scrollTop).toBe(372);
    });
});
