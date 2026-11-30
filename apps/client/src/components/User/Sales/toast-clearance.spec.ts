import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import {
    TOAST_CLEARANCE_GAP,
    TOAST_CLEARANCE_MIN,
    toastClearance,
    useToastClearance,
} from './toast-clearance';
import { Color, useUIStore } from '@/stores/ui';

describe('toastClearance (#559)', () => {
    it('is the minimum with no toast showing', () => {
        expect(toastClearance(700, null)).toBe(TOAST_CLEARANCE_MIN);
        expect(toastClearance(null, 600)).toBe(TOAST_CLEARANCE_MIN);
    });

    it('clears the stack top edge plus the gap', () => {
        // One toast (46px) at bottom-4 over a scroller ending 25px up (lg).
        expect(toastClearance(775, 738)).toBe(37 + TOAST_CLEARANCE_GAP);
        // Two toasts: 46 + 8 + 46.
        expect(toastClearance(775, 684)).toBe(91 + TOAST_CLEARANCE_GAP);
    });

    it('never drops below the minimum when the stack is lower', () => {
        expect(toastClearance(500, 700)).toBe(TOAST_CLEARANCE_MIN);
    });
});

describe('useToastClearance (#559)', () => {
    afterEach(() => {
        document.body.innerHTML = '';
    });

    function rect(top: number, bottom: number): DOMRect {
        return { top, bottom, height: bottom - top } as DOMRect;
    }

    it('measures the stack when toasts come and re-reveals on growth', async () => {
        const pinia = createPinia();
        setActivePinia(pinia);
        const scroller = document.createElement('div');
        scroller.getBoundingClientRect = () => rect(100, 775);
        const stack = document.createElement('div');
        stack.dataset.testid = 'toast-stack';
        let stackRect = rect(800, 800);
        stack.getBoundingClientRect = () => stackRect;
        document.body.append(scroller, stack);
        const onGrow = vi.fn();
        let api!: ReturnType<typeof useToastClearance>;
        const app = createApp(
            defineComponent({
                setup() {
                    api = useToastClearance(() => scroller, onGrow);
                    return () => h('div');
                },
            }),
        );
        app.use(pinia);
        app.mount(document.createElement('div'));
        expect(api.clearance.value).toBe(TOAST_CLEARANCE_MIN);

        stackRect = rect(684, 784);
        useUIStore().queueMessage(Color.SUCCESS, 'Saved');
        await nextTick();
        await nextTick();
        await nextTick();
        expect(api.clearance.value).toBe(91 + TOAST_CLEARANCE_GAP);
        await nextTick();
        expect(onGrow).toHaveBeenCalledTimes(1);
        app.unmount();
    });
});
