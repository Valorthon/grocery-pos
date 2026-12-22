import { newUuid } from '@/utils/uuid';
import { CUSTOMER_DISPLAY_PATH } from './channel';

/*
 * Opening the customer display (#603). Chrome's Window Management API
 * places it on the other screen when the PC has one and the cashier allowed
 * it; otherwise it is an ordinary window to drag there. The click that opens
 * a window is spent on that, so full screen takes a second one: pressed
 * again, the button lends its click to the display (capability delegation).
 */

/** The message that lends it. */
export const GO_FULL_SCREEN = 'grocery-pos-customer-display-full-screen';
/** How long the display may take to fill its screen. */
export const FULL_SCREEN_MS = 1000;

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
    /** One was open already, and fills its screen (now). */
    | 'full-screen'
    /** One was open already; the browser did not make it full screen. */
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
 * Lends this click to the open display, and tells whether it fills its
 * screen. Going full screen takes the keyboard focus there, and Chrome lets
 * no script bring it back: the cashier clicks here, which keeps it full
 * screen. Without delegation the display just stays a window.
 */
function fillScreen(target: Window): Promise<DisplayOpening> {
    const page = target.document;
    if (page.fullscreenElement) return Promise.resolve('full-screen');
    return new Promise((resolve) => {
        const settle = () => {
            clearTimeout(timer);
            page.removeEventListener('fullscreenchange', settle);
            resolve(page.fullscreenElement ? 'full-screen' : 'already-open');
        };
        const timer = setTimeout(settle, FULL_SCREEN_MS);
        page.addEventListener('fullscreenchange', settle);
        const lend: WindowPostMessageOptions & { delegate: string } = {
            targetOrigin: window.location.origin,
            delegate: 'fullscreen',
        };
        target.postMessage(GO_FULL_SCREEN, lend);
    });
}

/**
 * Opens the customer display, or makes the open one full screen.
 * `findDisplay` tells whether one is open that this page can't reach, e.g.
 * opened by another register tab.
 */
export async function openCustomerDisplay(
    findDisplay: () => Promise<boolean>,
): Promise<DisplayOpening> {
    nameRegister();
    if (display && !display.closed) return fillScreen(display);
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
        return fillScreen(opened);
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
    placed: 'Customer display opened on the other screen. Press the button again to make it full screen.',
    window: 'Drag the customer display to the second screen, then press the button again to make it full screen.',
    'full-screen':
        'The customer display is full screen. Click back here, then scan.',
    'already-open':
        'The customer display is already open. If it is not full screen, click it once, then click back here to scan.',
    blocked:
        'Chrome blocked the customer display. Allow pop-ups for this site, then try again.',
};
