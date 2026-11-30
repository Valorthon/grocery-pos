import { onBeforeUnmount, onMounted, ref, watch, nextTick } from 'vue';
import { useUIStore } from '@/stores/ui';
import { anyModalOpen } from '@/components/ui/modal-stack';

/** Room under the last ticket row with no toast showing (#559). */
export const TOAST_CLEARANCE_MIN = 16;
/** Kept between the focused row and the toast stack's top edge. */
export const TOAST_CLEARANCE_GAP = 8;

/** A vertical extent in viewport px. */
export interface Span {
    top: number;
    bottom: number;
}

/**
 * How much room the ticket's scroller needs under its rows so a row
 * scrolled into view sits above the toast stack (#559): how far the
 * stack's top edge reaches into the scroller from its bottom, plus a gap;
 * never below the minimum. Only a stack in the scroller's lower half
 * counts: one at the top (a modal or the tender sheet is open), or not
 * over the scroller at all, gives the minimum. Null = nothing showing.
 */
export function toastClearance(
    scroller: Span | null,
    stack: Span | null,
): number {
    if (!scroller || !stack) return TOAST_CLEARANCE_MIN;
    const overlaps = stack.top < scroller.bottom && stack.bottom > scroller.top;
    const low =
        (stack.top + stack.bottom) / 2 > (scroller.top + scroller.bottom) / 2;
    if (!overlaps || !low) return TOAST_CLEARANCE_MIN;
    return Math.max(
        TOAST_CLEARANCE_MIN,
        Math.ceil(scroller.bottom - stack.top + TOAST_CLEARANCE_GAP),
    );
}

/**
 * Measures the register's toast stack against the ticket's scroller,
 * whenever toasts come or go, the Undo bar, a modal or the tender sheet
 * shows or hides, `rows` changes (the scroller exists only with lines),
 * the stack resizes or the window does.
 * `onGrow` runs after the clearance grew (re-reveal a focused row).
 */
export function useToastClearance(
    scroller: () => HTMLElement | null,
    onGrow: () => void,
    rows: () => unknown,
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
            box ?? null,
            top && top.height > 0 ? top : null,
        );
        if (next === clearance.value) return;
        const grew = next > clearance.value;
        clearance.value = next;
        if (grew) void nextTick(onGrow);
    }

    watch(
        () => [
            ui.toasts.length,
            ui.registerToast.undoShown,
            ui.registerToast.sheetOpen,
            anyModalOpen.value,
            rows(),
        ],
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
