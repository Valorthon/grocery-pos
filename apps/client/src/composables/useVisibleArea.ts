import {
    nextTick,
    onBeforeUnmount,
    onMounted,
    type ShallowRef,
    shallowRef,
    watch,
} from 'vue';

/** The part of a full-page overlay an on-screen keyboard leaves free (px). */
export interface VisibleArea {
    top: number;
    height: number;
}

/** What `visibleArea` reads of `window.visualViewport`. */
export type ViewBox = Pick<VisualViewport, 'height' | 'offsetTop' | 'scale'>;

/** Covered by less than this, nothing changes: rounding, not a keyboard. */
export const KEYBOARD_MIN = 24;
/** Shorter than this, a dialog scrolls as a whole, not only its body. */
export const COMPACT_HEIGHT = 240;
/** Kept free above and below a revealed field, e.g. for its label. */
const REVEAL_ROOM = 28;

/**
 * The visible part of an overlay `layoutHeight` px tall, or null while no
 * keyboard covers it. A pinch-zoom shrinks the visual viewport too, but
 * height times scale stays the same, so zooming alone changes nothing;
 * while zoomed, `offsetTop` is the user's panning and `lastTop` is kept.
 */
export function visibleArea(
    view: ViewBox,
    layoutHeight: number,
    lastTop = 0,
): VisibleArea | null {
    const height = Math.round(view.height * view.scale);
    const covered = layoutHeight - height;
    if (covered < KEYBOARD_MIN) return null;
    const top = view.scale > 1.01 ? lastTop : Math.round(view.offsetTop);
    return { top: Math.max(0, Math.min(top, covered)), height };
}

/**
 * Scrolls the focused element of `panel` into its scrolling ancestors, up
 * to `panel`. Not `scrollIntoView`: that may also pan the visual viewport.
 */
function revealFocused(panel: HTMLElement): void {
    const el = document.activeElement;
    if (!el || el === panel || !panel.contains(el)) return;
    let box = el.parentElement;
    while (box) {
        if (
            box.scrollHeight > box.clientHeight &&
            /auto|scroll/.test(getComputedStyle(box).overflowY)
        ) {
            const field = el.getBoundingClientRect();
            const port = box.getBoundingClientRect();
            if (
                field.top < port.top + REVEAL_ROOM ||
                field.bottom > port.bottom - REVEAL_ROOM
            ) {
                box.scrollTop +=
                    (field.top + field.bottom - port.top - port.bottom) / 2;
            }
        }
        if (box === panel) return;
        box = box.parentElement;
    }
}

/**
 * Follows `window.visualViewport` while `active` (#721). An on-screen
 * keyboard covers the page without resizing it, and the browser may pan
 * the visible part, so an overlay sized to the page has its buttons behind
 * the keyboard. `root` is that overlay (`fixed inset-0`): the caller lays
 * `panel` out inside the returned area, and the focused field is scrolled
 * back into view when the area's height changes. Always null without a
 * keyboard or without `visualViewport`.
 */
export function useVisibleArea(
    active: () => boolean,
    root: () => HTMLElement | null,
    panel: () => HTMLElement | null,
): Readonly<ShallowRef<VisibleArea | null>> {
    const area = shallowRef<VisibleArea | null>(null);
    let view: VisualViewport | null = null;

    function update() {
        const el = root();
        if (!view || !el) return;
        const last = area.value;
        const next = visibleArea(view, el.clientHeight, last?.top);
        if (next?.top === last?.top && next?.height === last?.height) return;
        area.value = next;
        if (!next || next.height === last?.height) return;
        void nextTick(() => {
            const box = panel();
            if (box) revealFocused(box);
        });
    }

    function stop() {
        view?.removeEventListener('resize', update);
        view?.removeEventListener('scroll', update);
        view = null;
    }

    function start() {
        stop();
        view = window.visualViewport ?? null;
        view?.addEventListener('resize', update);
        view?.addEventListener('scroll', update);
        update();
    }

    // The area is kept on closing, so a fading dialog does not jump.
    watch(active, (on) => (on ? start() : stop()), { flush: 'post' });
    onMounted(() => {
        if (active()) start();
    });
    onBeforeUnmount(stop);

    return area;
}

/**
 * The rows of a grid overlay: what is above the visible area, then the
 * area itself, where the panel goes (`row-start-2`).
 */
export function visibleAreaRows(area: VisibleArea): Record<string, string> {
    return { gridTemplateRows: `${area.top}px ${area.height}px` };
}
