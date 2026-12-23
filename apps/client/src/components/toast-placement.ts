import type { RegisterToastState, ToastPlacement } from '@/stores/ui';

/** Where Toast.vue puts its stack and how it aligns the toasts. */
export interface Placement {
    stack: string;
    items: string;
    /** Only the register's measured centre and width (CSSOM, CSP-safe). */
    style?: Record<string, string>;
}

const CENTER = 'left-1/2 -translate-x-1/2 items-center';

const FIXED: Record<Exclude<ToastPlacement, 'register'>, Placement> = {
    /** Bottom-centre below sm, the phone convention (#631); top-right from sm. */
    'top-right': {
        stack: 'bottom-4 left-1/2 -translate-x-1/2 items-center max-h-[calc(100dvh-2rem)] sm:bottom-auto sm:top-4 sm:left-auto sm:right-4 sm:translate-x-0 sm:items-end',
        items: 'items-center sm:items-end',
    },
    'bottom-center': {
        stack: `bottom-4 ${CENTER} max-h-[calc(100dvh-2rem)]`,
        items: 'items-center',
    },
};

/**
 * The register's bottom offsets (#85). Below lg the sticky Tender footer
 * is about 77px tall (69px below sm, #702) and the Undo bar above it
 * reaches 182px (142px below sm, 158px with a name on two lines); from lg
 * there is no footer and the Undo bar reaches 105px (measured in #714).
 */
export const REGISTER_BOTTOM = {
    plain: 'bottom-24 max-h-[calc(100dvh-7rem)] lg:bottom-4 lg:max-h-[calc(100dvh-2rem)]',
    aboveUndo:
        'bottom-44 max-h-[calc(100dvh-12rem)] sm:bottom-48 sm:max-h-[calc(100dvh-13rem)] lg:bottom-28 lg:max-h-[calc(100dvh-8rem)]',
} as const;

/** Admin layout with a modal open: top-centre on phones, top-right from sm. */
export const ADMIN_MODAL_TOP =
    'top-4 left-1/2 -translate-x-1/2 items-center max-h-[calc(100dvh-2rem)] sm:left-auto sm:right-4 sm:translate-x-0 sm:items-end';

/** While the tender sheet is open: the top of the page, centred. */
export const REGISTER_TOP = `top-4 ${CENTER} max-h-[calc(100dvh-2rem)]`;

/**
 * On the register (#85): at the top while the tender sheet is open (its
 * Tender & Charge is at the bottom; the page behind it is inert);
 * otherwise at the bottom, above the footer, and above the Undo bar while
 * it shows, centred on the ticket column once that is measured (it moves
 * with the sidebar), else on the viewport.
 */
function registerPlacement(state: RegisterToastState): Placement {
    if (state.sheetOpen) return { stack: REGISTER_TOP, items: 'items-center' };
    const bottom = state.undoShown
        ? REGISTER_BOTTOM.aboveUndo
        : REGISTER_BOTTOM.plain;
    const column = state.column;
    if (!column) return { stack: `${bottom} ${CENTER}`, items: 'items-center' };
    return {
        stack: `${bottom} -translate-x-1/2 items-center`,
        items: 'items-center',
        style: {
            left: `${column.center}px`,
            maxWidth: `min(28rem, ${Math.max(column.width - 32, 0)}px)`,
        },
    };
}

/**
 * The stack's placement for the layout's choice (`uiStore`, #85). While
 * any modal is open (#423) the stack goes to the top of the page, so it
 * never covers a dialog's footer buttons (as for the tender sheet).
 */
export function toastPlacement(
    placement: ToastPlacement,
    register: RegisterToastState,
    modalOpen = false,
): Placement {
    if (modalOpen && placement === 'top-right')
        return { stack: ADMIN_MODAL_TOP, items: 'items-center sm:items-end' };
    if (modalOpen) return { stack: REGISTER_TOP, items: 'items-center' };
    return placement === 'register'
        ? registerPlacement(register)
        : FIXED[placement];
}
