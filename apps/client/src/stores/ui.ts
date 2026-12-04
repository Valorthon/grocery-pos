import { ref, shallowRef } from 'vue';
import { defineStore } from 'pinia';

export enum Color {
    INFO = 'info',
    SUCCESS = 'success',
    ERROR = 'error',
}

/** A message on screen (Toast.vue renders every one of them). */
export interface ToastMessage {
    id: number;
    color: Color;
    /** One line, or several shown as a list (one failed action). */
    lines: string[];
    /** How many times the identical message was queued while shown. */
    count: number;
    /**
     * Stays until closed although it is not an error (`queueMessage`'s
     * `sticky`): a notice asking for a later action (#88).
     */
    sticky?: boolean;
    /** Optional expiry, including for an error that can close automatically. */
    durationMs?: number;
}

/** Options of `queueMessage`. */
export interface QueueOptions {
    /** Close after this many milliseconds; errors otherwise stay until closed. */
    durationMs?: number;
    /**
     * Keep a success or info toast until the user closes it, as errors
     * are. Only for a notice that asks for something later; the default
     * (closing after TOAST_DURATION_MS) is right for everything else.
     */
    sticky?: boolean;
}

/** Default success/info duration. Errors stay until closed unless given a duration. */
export const TOAST_DURATION_MS = 4000;

/**
 * The most toasts on screen at once. A burst past it drops the oldest
 * success/info first (they would close by themselves anyway), and only
 * then the oldest error, so what needs attention stays visible.
 */
export const MAX_TOASTS = 5;

/**
 * An identical message queued again within this window is the same event
 * reported twice (e.g. a failed refresh seen by both the axios
 * interceptor and the router guard): it is dropped, not counted.
 */
export const TOAST_DEDUPE_MS = 1000;

/**
 * Where the toast stack sits (#85). `top-right` everywhere but the seller
 * layout, which sets `bottom-center`, or `register` on the register (see
 * RegisterToastState).
 */
export type ToastPlacement = 'top-right' | 'bottom-center' | 'register';

/**
 * What the register's toasts must keep clear of (#85), set by Sell.vue
 * while it is mounted. Toast.vue reads it for the `register` placement.
 */
export interface RegisterToastState {
    /** The tender sheet is open (below lg): the stack goes to the top. */
    sheetOpen: boolean;
    /** The Undo bar is showing: the stack sits above it. */
    undoShown: boolean;
    /**
     * The ticket column, in viewport px, to centre the stack on (it moves
     * with the sidebar); null centres on the viewport.
     */
    column: { center: number; width: number } | null;
}

export const REGISTER_TOAST_IDLE: RegisterToastState = {
    sheetOpen: false,
    undoShown: false,
    column: null,
};

const keyOf = (color: Color, lines: string[]) => `${color}|${lines.join('\n')}`;

/** The register's own overlay on top of the modal stack (#572). */
export interface RegisterOverlay {
    /** True while one of the register's overlays is the topmost modal. */
    isTop: () => boolean;
    /** Closes it; resolves once it is off the modal stack. */
    close: () => Promise<void>;
}

export const useUIStore = defineStore('ui', () => {
    const toasts = ref<ToastMessage[]>([]);
    /** Set by SellerLayout while it is mounted (#85). */
    const toastPlacement = ref<ToastPlacement>('top-right');
    /** Set by the register while it is mounted (#85). */
    const registerToast = ref<RegisterToastState>({ ...REGISTER_TOAST_IDLE });
    /**
     * The register's own overlays (the tender sheet #26, the matches
     * dialog #572), set by the register while it is mounted, so the
     * layout's Alt keys work over them and close them first.
     */
    const registerOverlay = shallowRef<RegisterOverlay | null>(null);
    const timers = new Map<number, ReturnType<typeof setTimeout>>();
    /** When each on-screen toast was last queued (for TOAST_DEDUPE_MS). */
    const lastQueued = new Map<number, number>();
    let nextId = 0;

    function dismiss(id: number) {
        const timer = timers.get(id);
        if (timer !== undefined) clearTimeout(timer);
        timers.delete(id);
        lastQueued.delete(id);
        toasts.value = toasts.value.filter((t) => t.id !== id);
    }

    /**
     * Removes every toast. The auth store calls it when the session
     * changes, so one cashier's errors never stay up for the next.
     */
    function clear() {
        for (const timer of timers.values()) clearTimeout(timer);
        timers.clear();
        lastQueued.clear();
        toasts.value = [];
    }

    function scheduleExpiry(toast: ToastMessage) {
        if (
            toast.sticky ||
            (toast.color === Color.ERROR && toast.durationMs === undefined)
        )
            return;
        const old = timers.get(toast.id);
        if (old !== undefined) clearTimeout(old);
        timers.set(
            toast.id,
            setTimeout(
                () => dismiss(toast.id),
                toast.durationMs ?? TOAST_DURATION_MS,
            ),
        );
    }

    /** Makes room for `added`, never dropping it. */
    function enforceCap(added: number) {
        while (toasts.value.length > MAX_TOASTS) {
            const others = toasts.value.filter((t) => t.id !== added);
            // Timed ones first (they would close anyway), then sticky
            // notices, and errors last.
            const victim =
                others.find((t) => t.color !== Color.ERROR && !t.sticky) ??
                others.find((t) => t.color !== Color.ERROR) ??
                others[0];
            dismiss(victim.id);
        }
    }

    /**
     * Shows a toast. `text` may be a list (e.g. `apiErrorMessages`), shown
     * as one toast for the one failed action. Errors stay until the user
     * closes them; success and info close after TOAST_DURATION_MS, unless
     * `options.sticky` keeps them too. `options.durationMs` opts into a
     * custom expiry, including for errors.
     *
     * An identical message already on screen is not repeated. Queued
     * again within TOAST_DEDUPE_MS it is the same event and is dropped;
     * later, it is a genuine repeat: its count goes up (and a timed one
     * restarts its clock).
     */
    function queueMessage(
        color: Color,
        text: string | string[],
        options: QueueOptions = {},
    ) {
        const lines = (Array.isArray(text) ? text : [text]).filter(
            (line) => line.trim() !== '',
        );
        if (lines.length === 0) return;

        const key = keyOf(color, lines);
        const same = toasts.value.find((t) => keyOf(t.color, t.lines) === key);
        const now = Date.now();
        if (same) {
            const last = lastQueued.get(same.id) ?? 0;
            lastQueued.set(same.id, now);
            if (now - last < TOAST_DEDUPE_MS) return;
            same.count += 1;
            scheduleExpiry(same);
            return;
        }

        const toast: ToastMessage = {
            id: ++nextId,
            color,
            lines,
            count: 1,
            ...(options.sticky && { sticky: true }),
            ...(options.durationMs !== undefined && {
                durationMs: options.durationMs,
            }),
        };
        toasts.value.push(toast);
        lastQueued.set(toast.id, now);
        scheduleExpiry(toast);
        enforceCap(toast.id);
    }

    return {
        toasts,
        toastPlacement,
        registerToast,
        registerOverlay,
        queueMessage,
        dismiss,
        clear,
    };
});
