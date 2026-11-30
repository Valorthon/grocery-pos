import { onBeforeUnmount, onMounted, ref, watch, nextTick } from 'vue';
import { useUIStore } from '@/stores/ui';

/** Room under the last ticket row with no toast showing (#559). */
export const TOAST_CLEARANCE_MIN = 16;
/** Kept between the focused row and the toast stack's top edge. */
export const TOAST_CLEARANCE_GAP = 8;

/**
 * How much room the ticket's scroller needs under its rows so a row
 * scrolled into view sits above the toast stack (#559): the overlap of
 * the stack (its top edge) with the scroller's bottom, plus a gap; never
 * below the minimum. Rects are viewport px; null = nothing showing.
 */
export function toastClearance(
    scrollerBottom: number | null,
    stackTop: number | null,
): number {
    if (scrollerBottom === null || stackTop === null) {
        return TOAST_CLEARANCE_MIN;
    }
    return Math.max(
        TOAST_CLEARANCE_MIN,
        Math.ceil(scrollerBottom - stackTop + TOAST_CLEARANCE_GAP),
    );
}

/**
 * Measures the register's toast stack against the ticket's scroller,
 * whenever toasts come or go, the stack resizes or the window does.
 * `onGrow` runs after the clearance grew (re-reveal a focused row).
 */
export function useToastClearance(
    scroller: () => HTMLElement | null,
    onGrow: () => void,
) {
    const ui = useUIStore();
    const clearance = ref(TOAST_CLEARANCE_MIN);
    let observer: ResizeObserver | null = null;

    function stack(): HTMLElement | null {
        return document.querySelector<HTMLElement>(
            '[data-testid="toast-stack"]',
        );
    }

    function measure() {
        const box = scroller()?.getBoundingClientRect();
        const toasts = ui.toasts.length > 0 ? stack() : null;
        const top = toasts?.getBoundingClientRect();
        const next = toastClearance(
            box ? box.bottom : null,
            top && top.height > 0 ? top.top : null,
        );
        if (next === clearance.value) return;
        const grew = next > clearance.value;
        clearance.value = next;
        if (grew) void nextTick(onGrow);
    }

    watch(
        () => [ui.toasts.length, ui.registerToast.undoShown],
        () => void nextTick(measure),
        { flush: 'post' },
    );
    onMounted(() => {
        window.addEventListener('resize', measure);
        const el = stack();
        if (typeof ResizeObserver !== 'undefined' && el) {
            observer = new ResizeObserver(measure);
            observer.observe(el);
        }
        measure();
    });
    onBeforeUnmount(() => {
        window.removeEventListener('resize', measure);
        observer?.disconnect();
        observer = null;
    });
    return { clearance, measure };
}
