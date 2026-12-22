import { newUuid } from '@/utils/uuid';
import { CUSTOMER_DISPLAY_PATH } from './channel';

/*
 * Opening the customer display (#603). Chrome's Window Management API
 * places it on the other screen when the PC has one and the cashier allowed
 * it; otherwise it is an ordinary window to drag there. Chrome has no way to
 * open a window full screen from one click (`window.open(…, 'fullscreen')`
 * was a trial, dropped in 2024), so the display goes full screen on its own
 * first click (CustomerDisplay.vue).
 */

/** The window's name: a reloaded register finds its display by it. */
export const DISPLAY_WINDOW = 'grocery-pos-customer-display';

/** The parts of the Window Management API used; not in TypeScript's DOM. */
interface ScreenDetailed {
    availLeft: number;
    availTop: number;
    availWidth: number;
    availHeight: number;
    isPrimary: boolean;
}
interface ScreenDetails {
    screens: readonly ScreenDetailed[];
    currentScreen: ScreenDetailed;
}
type ManagedWindow = Window & {
    getScreenDetails?: () => Promise<ScreenDetails>;
};

/**
 * The screen to use: not the one the register is on, and not the primary
 * one if there is a choice. Null when there is one screen, no such API, or
 * the permission is refused.
 */
async function otherScreen(): Promise<ScreenDetailed | null> {
    const { getScreenDetails } = window as ManagedWindow;
    const { isExtended } = window.screen as Screen & { isExtended?: boolean };
    if (!getScreenDetails || !isExtended) return null;
    try {
        const { screens, currentScreen } = await getScreenDetails.call(window);
        const others = screens.filter((s) => s !== currentScreen);
        return others.find((s) => !s.isPrimary) ?? others[0] ?? null;
    } catch {
        return null;
    }
}

export type DisplayOpening =
    /** Opened on the other screen. */
    | 'placed'
    /** Opened as an ordinary window. */
    | 'window'
    /** One was open already. */
    | 'already-open'
    /** The browser's pop-up blocker refused it. */
    | 'blocked';

let display: Window | null = null;

/**
 * Names this page, so the display can bring it forward again
 * (`focusRegister` in CustomerDisplay.vue). Unique per tab; kept on reload.
 */
function nameRegister() {
    window.name ||= `grocery-pos-register-${newUuid()}`;
}

/**
 * Opens the customer display, or brings the open one to the front.
 * `findDisplay` tells whether one is open that this page can't reach, e.g.
 * opened by another register tab.
 */
export async function openCustomerDisplay(
    findDisplay: () => Promise<boolean>,
): Promise<DisplayOpening> {
    nameRegister();
    if (display && !display.closed) {
        display.focus();
        return 'already-open';
    }
    const elsewhere = await findDisplay();
    const screen = elsewhere ? null : await otherScreen();
    const box = screen
        ? `left=${screen.availLeft},top=${screen.availTop},width=${screen.availWidth},height=${screen.availHeight}`
        : 'width=1024,height=600';
    // No address yet: a window of this name keeps its page (and its full
    // screen) instead of being loaded again; only a new one is blank.
    const opened = window.open('', DISPLAY_WINDOW, `popup,${box}`);
    if (!opened) return elsewhere ? 'already-open' : 'blocked';
    if (opened.location.href !== 'about:blank') {
        display = opened;
        opened.focus();
        return 'already-open';
    }
    if (elsewhere) {
        opened.close();
        return 'already-open';
    }
    opened.location.href = CUSTOMER_DISPLAY_PATH;
    display = opened;
    return screen ? 'placed' : 'window';
}

/** What to tell the cashier after each outcome. */
export const DISPLAY_OPENING_TEXT: Record<DisplayOpening, string> = {
    placed: 'Customer display opened on the other screen. Click it once to make it full screen, then click back here to scan.',
    window: 'Drag the customer display to the second screen and click it once to make it full screen, then click back here to scan.',
    'already-open':
        'The customer display is already open. Click back here to scan.',
    blocked:
        'Chrome blocked the customer display. Allow pop-ups for this site, then try again.',
};
