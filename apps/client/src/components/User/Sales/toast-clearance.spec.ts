import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import {
    TOAST_CLEARANCE_GAP,
    TOAST_CLEARANCE_MIN,
    toastClearance,
    useToastClearance,
} from './toast-clearance';
import { Color, useUIStore } from '@/stores/ui';

describe('toastClearance (#559)', () => {
    const scroller = { top: 100, bottom: 775 };

    it('is the minimum with no toast showing', () => {
        expect(toastClearance(scroller, null)).toBe(TOAST_CLEARANCE_MIN);
        expect(toastClearance(null, { top: 600, bottom: 650 })).toBe(
            TOAST_CLEARANCE_MIN,
        );
    });

    it('clears the stack top edge plus the gap', () => {
        // One toast (46px) at bottom-4 over a scroller ending 25px up (lg).
        expect(toastClearance(scroller, { top: 738, bottom: 784 })).toBe(
            37 + TOAST_CLEARANCE_GAP,
        );
        // Two toasts: 46 + 8 + 46.
        expect(toastClearance(scroller, { top: 684, bottom: 784 })).toBe(
            91 + TOAST_CLEARANCE_GAP,
        );
    });

    it('is the minimum for a stack at the top (modal or sheet open)', () => {
        expect(toastClearance(scroller, { top: 16, bottom: 116 })).toBe(
            TOAST_CLEARANCE_MIN,
        );
        expect(toastClearance(scroller, { top: 110, bottom: 210 })).toBe(
            TOAST_CLEARANCE_MIN,
        );
    });

    it('is the minimum when the stack is below the scroller', () => {
        expect(toastClearance(scroller, { top: 790, bottom: 836 })).toBe(
            TOAST_CLEARANCE_MIN,
        );
    });
});

describe('useToastClearance (#559)', () => {
    afterEach(() => {
        document.body.innerHTML = '';
    });

    function rect(top: number, bottom: number): DOMRect {
        return { top, bottom, height: bottom - top } as DOMRect;
    }

    async function settle() {
        for (let i = 0; i < 4; i++) await nextTick();
    }

    function setup() {
        const pinia = createPinia();
        setActivePinia(pinia);
        const scroller = document.createElement('div');
        scroller.getBoundingClientRect = () => rect(100, 775);
        const stack = document.createElement('div');
        stack.dataset.testid = 'toast-stack';
        const state = {
            stack: rect(800, 800),
            hasScroller: true,
            rows: ref(1),
        };
        stack.getBoundingClientRect = () => state.stack;
        document.body.append(scroller, stack);
        const onGrow = vi.fn();
        let api!: ReturnType<typeof useToastClearance>;
        const app = createApp(
            defineComponent({
                setup() {
                    api = useToastClearance(
                        () => (state.hasScroller ? scroller : null),
                        onGrow,
                        () => state.rows.value > 0,
                    );
                    return () => h('div');
                },
            }),
        );
        app.use(pinia);
        app.mount(document.createElement('div'));
        return { api: () => api, onGrow, state, app };
    }

    it('measures the stack when toasts come and re-reveals on growth', async () => {
        const { api, onGrow, state, app } = setup();
        expect(api().clearance.value).toBe(TOAST_CLEARANCE_MIN);

        state.stack = rect(684, 784);
        useUIStore().queueMessage(Color.SUCCESS, 'Saved');
        await settle();
        expect(api().clearance.value).toBe(91 + TOAST_CLEARANCE_GAP);
        expect(onGrow).toHaveBeenCalledTimes(1);
        app.unmount();
    });

    it('re-measures when the first line adds the scroller under a toast', async () => {
        const { api, state, app } = setup();
        state.hasScroller = false;
        state.rows.value = 0;
        await settle();
        state.stack = rect(738, 784);
        useUIStore().queueMessage(Color.ERROR, 'Failed');
        await settle();
        expect(api().clearance.value).toBe(TOAST_CLEARANCE_MIN);

        state.hasScroller = true;
        state.rows.value = 1;
        await settle();
        expect(api().clearance.value).toBe(37 + TOAST_CLEARANCE_GAP);
        app.unmount();
    });

    it('re-measures when the tender sheet closes and the stack moves down', async () => {
        const { api, state, app } = setup();
        const ui = useUIStore();
        ui.registerToast = { ...ui.registerToast, sheetOpen: true };
        state.stack = rect(16, 62);
        ui.queueMessage(Color.ERROR, 'Failed');
        await settle();
        expect(api().clearance.value).toBe(TOAST_CLEARANCE_MIN);

        state.stack = rect(738, 784);
        ui.registerToast = { ...ui.registerToast, sheetOpen: false };
        await settle();
        expect(api().clearance.value).toBe(37 + TOAST_CLEARANCE_GAP);

        // Back to the top: the spacer shrinks to the minimum again.
        state.stack = rect(16, 62);
        ui.registerToast = { ...ui.registerToast, sheetOpen: true };
        await settle();
        expect(api().clearance.value).toBe(TOAST_CLEARANCE_MIN);
        app.unmount();
    });
});
