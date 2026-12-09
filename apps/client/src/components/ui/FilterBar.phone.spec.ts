import { afterEach, describe, expect, it, vi } from 'vitest';
import { type App, createApp, h } from 'vue';
import { flush } from '@/testing/form-dom';
import { stubMatchMedia } from '@/testing/match-media';
import FilterBar from './FilterBar.vue';

let app: App | null = null;

afterEach(() => {
    app?.unmount();
    app = null;
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
});

/** Stubs matchMedia so `sm` (40rem) matches or not. */
function viewport(wide: boolean) {
    vi.stubGlobal(
        'matchMedia',
        (query: string) =>
            ({
                matches: query.includes('40rem') ? wide : false,
                media: query,
                addEventListener: () => undefined,
                removeEventListener: () => undefined,
            }) as unknown as MediaQueryList,
    );
}

async function mount(props: Record<string, unknown>) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({
        render: () =>
            h(FilterBar, { searchLabel: 'Search name', ...props }, () =>
                h('select', { 'aria-label': 'Category' }),
            ),
    });
    app.mount(host);
    await flush();
    return host;
}

describe('FilterBar on a phone (#632)', () => {
    it('puts the labelled filters behind a Filters · N button', async () => {
        viewport(false);
        const host = await mount({ filtersCount: 2 });
        expect(host.querySelector('select[aria-label="Category"]')).toBeNull();
        const more = host.querySelector<HTMLButtonElement>(
            '[data-more-filters]',
        )!;
        expect(more.textContent).toContain('Filters · 2');
        more.click();
        await flush();
        expect(
            document.querySelector(
                '[role="dialog"] select[aria-label="Category"]',
            ),
        ).not.toBeNull();
    });

    it('keeps an icon-only Search button beside the box', async () => {
        viewport(false);
        const host = await mount({});
        const submit = host.querySelector('[data-search-submit]')!;
        expect(submit.parentElement).toBe(
            host.querySelector('input')!.closest('.sm\\:contents'),
        );
        expect(submit.querySelector('.max-sm\\:sr-only')?.textContent).toBe(
            'Search',
        );
        expect(submit.className).toContain('min-w-11');
    });

    it('hides Clear Filters until a filter is active', async () => {
        viewport(false);
        let host = await mount({ active: false });
        expect(host.querySelector('[data-clear-filters]')!.className).toContain(
            'max-sm:hidden',
        );
        app?.unmount();
        host = await mount({ active: true });
        expect(
            host.querySelector('[data-clear-filters]')!.className,
        ).not.toContain('max-sm:hidden');
    });

    it('keeps the labelled filters inline from sm', async () => {
        viewport(true);
        const host = await mount({ filtersCount: 2 });
        expect(
            host.querySelector('select[aria-label="Category"]'),
        ).not.toBeNull();
        expect(host.querySelector('[data-more-filters]')).toBeNull();
    });

    it('closes the dialog when the window grows past sm (#632)', async () => {
        const media = stubMatchMedia(false);
        try {
            const host = await mount({});
            host.querySelector<HTMLButtonElement>(
                '[data-more-filters]',
            )!.click();
            await flush();
            expect(document.querySelector('[role="dialog"]')).not.toBeNull();
            media.set(true);
            await flush();
            expect(document.querySelector('[role="dialog"]')).toBeNull();
            expect(
                host.querySelector('select[aria-label="Category"]'),
            ).not.toBeNull();
            media.set(false);
            await flush();
            expect(document.querySelector('[role="dialog"]')).toBeNull();
            expect(
                host.querySelector('select[aria-label="Category"]'),
            ).toBeNull();
            expect(host.querySelector('[data-more-filters]')).not.toBeNull();
        } finally {
            media.restore();
        }
    });
});
