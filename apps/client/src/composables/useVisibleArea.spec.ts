import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type App, createApp, defineComponent, h, ref } from 'vue';
import { flush } from '@/testing/form-dom';
import { stubVisualViewport } from '@/testing/visual-viewport';
import { KEYBOARD_MIN, useVisibleArea, visibleArea } from './useVisibleArea';

describe('visibleArea (#721)', () => {
    const view = (height: number, offsetTop = 0, scale = 1) => ({
        height,
        offsetTop,
        scale,
    });

    it('is null while the whole page is visible', () => {
        expect(visibleArea(view(673), 673)).toBeNull();
        // Browser zoom gives fractions; a rounding error is no keyboard.
        expect(visibleArea(view(818.18), 819)).toBeNull();
        expect(visibleArea(view(673 - KEYBOARD_MIN + 1), 673)).toBeNull();
    });

    it('is the part above the keyboard, moved by a pan', () => {
        expect(visibleArea(view(335), 673)).toEqual({ top: 0, height: 335 });
        expect(visibleArea(view(335, 200.4), 673)).toEqual({
            top: 200,
            height: 335,
        });
    });

    it('never leaves the page, whatever the browser reports', () => {
        expect(visibleArea(view(335, -40), 673)?.top).toBe(0);
        expect(visibleArea(view(335, 900), 673)?.top).toBe(338);
    });

    it('ignores a pinch-zoom, with and without the keyboard', () => {
        expect(visibleArea(view(336.5, 120, 2), 673)).toBeNull();
        // The keyboard is up, then the user zooms and pans around.
        expect(visibleArea(view(167.5, 300, 2), 673, 50)).toEqual({
            top: 50,
            height: 335,
        });
    });
});

describe('useVisibleArea (#721)', () => {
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

    function mount(initial: boolean) {
        const active = ref(initial);
        let area!: ReturnType<typeof useVisibleArea>;
        const host = document.createElement('div');
        document.body.append(host);
        app = createApp(
            defineComponent({
                setup() {
                    area = useVisibleArea(
                        () => active.value,
                        () => host,
                        () => host,
                    );
                    return () => h('div');
                },
            }),
        );
        app.mount(host);
        return { active, area: () => area.value };
    }

    it('listens only while active', async () => {
        const { active, area } = mount(false);
        expect(viewport.listeners()).toBe(0);
        viewport.set({ height: 335 });
        expect(area()).toBeNull();

        active.value = true;
        await flush();
        expect(viewport.heard()).toEqual(['resize', 'scroll']);
        expect(viewport.listeners()).toBe(2);
        // The keyboard was already up when it opened.
        expect(area()).toEqual({ top: 0, height: 335 });

        active.value = false;
        await flush();
        expect(viewport.listeners()).toBe(0);
    });

    it('drops its listeners when unmounted while active', () => {
        mount(true);
        expect(viewport.listeners()).toBe(2);
        app!.unmount();
        app = null;
        expect(viewport.listeners()).toBe(0);
    });

    it('does not keep an old area for the next opening', async () => {
        const { active, area } = mount(true);
        viewport.set({ height: 335 });
        active.value = false;
        await flush();
        viewport.set({ height: 673 });
        active.value = true;
        await flush();
        expect(area()).toBeNull();
    });

    it('is null without visualViewport', () => {
        vi.stubGlobal('visualViewport', undefined);
        try {
            expect(mount(true).area()).toBeNull();
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
