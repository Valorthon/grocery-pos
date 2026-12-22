import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Opened = { href: string; close: () => void; focus: () => void };
let openCustomerDisplay: typeof import('./open-window').openCustomerDisplay;
let DISPLAY_WINDOW: string;
let GO_FULL_SCREEN: string;
let FULL_SCREEN_MS: number;

const REGISTER = {
    availLeft: 0,
    availTop: 0,
    availWidth: 1920,
    availHeight: 1040,
    isPrimary: true,
};
const SECOND = {
    availLeft: 1920,
    availTop: 10,
    availWidth: 1024,
    availHeight: 600,
    isPrimary: false,
};
const nobody = () => Promise.resolve(false);
const somebody = () => Promise.resolve(true);

/**
 * The window `window.open` answers with, at `href`. `fills`: it goes full
 * screen when a click is lent to it.
 */
function fakeWindow(href = 'about:blank', fills = true) {
    const page = Object.assign(new EventTarget(), {
        fullscreenElement: null as unknown,
    });
    const w = {
        closed: false,
        location: { href },
        document: page,
        focus: vi.fn(),
        close: vi.fn(),
        postMessage: vi.fn(() => {
            if (!fills) return;
            page.fullscreenElement = {};
            page.dispatchEvent(new Event('fullscreenchange'));
        }),
    };
    return w as unknown as typeof w & Window & Opened;
}
function screens(
    list: (typeof REGISTER)[] | Error,
    current = REGISTER,
    isExtended = true,
) {
    const getScreenDetails = vi.fn(() =>
        list instanceof Error
            ? Promise.reject(list)
            : Promise.resolve({ screens: list, currentScreen: current }),
    );
    vi.stubGlobal('getScreenDetails', getScreenDetails);
    Object.defineProperty(window.screen, 'isExtended', {
        value: isExtended,
        configurable: true,
    });
    return getScreenDetails;
}
const open = () => vi.mocked(window.open);

beforeEach(async () => {
    vi.resetModules();
    ({ openCustomerDisplay, DISPLAY_WINDOW, GO_FULL_SCREEN, FULL_SCREEN_MS } =
        await import('./open-window'));
    vi.spyOn(window, 'open');
    window.name = '';
});
afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(window.screen, 'isExtended');
});

describe('opening the customer display (#603)', () => {
    it('fills the other screen when Chrome allows it', async () => {
        screens([REGISTER, SECOND]);
        const w = fakeWindow();
        open().mockReturnValue(w);
        expect(await openCustomerDisplay(nobody)).toBe('placed');
        expect(open()).toHaveBeenCalledExactlyOnceWith(
            '',
            DISPLAY_WINDOW,
            'popup,left=1920,top=10,width=1024,height=600',
        );
        expect(w.location.href).toBe('/customer-display');
        // Named, so the display can bring this window forward again.
        expect(window.name).toMatch(/^grocery-pos-register-/);
    });

    it('never covers the register, even on the second screen', async () => {
        screens([REGISTER, SECOND], SECOND);
        open().mockReturnValue(fakeWindow());
        await openCustomerDisplay(nobody);
        expect(open().mock.calls[0][2]).toContain('left=0,');
    });

    it('prefers a non-primary screen of several', async () => {
        const third = { ...SECOND, availLeft: 5000 };
        screens([REGISTER, SECOND, third], third);
        open().mockReturnValue(fakeWindow());
        await openCustomerDisplay(nobody);
        expect(open().mock.calls[0][2]).toContain('left=1920,');
    });

    it.each([
        ['the permission is refused', () => void screens(new Error('denied'))],
        ['no other screen is listed', () => void screens([REGISTER])],
        ['there is no such API', () => {}],
    ])('opens an ordinary window when %s', async (_, arrange) => {
        arrange();
        open().mockReturnValue(fakeWindow());
        expect(await openCustomerDisplay(nobody)).toBe('window');
        expect(open().mock.calls[0][2]).toBe('popup,width=1024,height=600');
    });

    it('asks for no permission with one screen', async () => {
        const details = screens([REGISTER], REGISTER, false);
        open().mockReturnValue(fakeWindow());
        expect(await openCustomerDisplay(nobody)).toBe('window');
        expect(details).not.toHaveBeenCalled();
    });

    it('reuses the open window, and opens again once it is closed', async () => {
        const w = fakeWindow();
        open().mockReturnValue(w);
        await openCustomerDisplay(nobody);
        expect(await openCustomerDisplay(somebody)).toBe('full-screen');
        expect(w.postMessage).toHaveBeenCalledExactlyOnceWith(GO_FULL_SCREEN, {
            targetOrigin: window.location.origin,
            delegate: 'fullscreen',
        });
        // Full screen already: there is nothing to lend.
        expect(await openCustomerDisplay(somebody)).toBe('full-screen');
        expect(w.postMessage).toHaveBeenCalledTimes(1);
        expect(open()).toHaveBeenCalledTimes(1);
        // The scanner types where the focus is.
        expect(w.focus).not.toHaveBeenCalled();
        Object.assign(w, { closed: true });
        open().mockReturnValue(fakeWindow());
        expect(await openCustomerDisplay(nobody)).toBe('window');
    });

    it('finds its display after a reload without loading it again', async () => {
        const w = fakeWindow('https://pos.example/customer-display');
        open().mockReturnValue(w);
        expect(await openCustomerDisplay(somebody)).toBe('full-screen');
        expect(w.location.href).toBe('https://pos.example/customer-display');
        await openCustomerDisplay(somebody);
        expect(open()).toHaveBeenCalledTimes(1);
    });

    it('says so when the browser keeps it a window', async () => {
        vi.useFakeTimers();
        open().mockReturnValue(fakeWindow('about:blank', false));
        await openCustomerDisplay(nobody);
        const again = openCustomerDisplay(somebody);
        await vi.advanceTimersByTimeAsync(FULL_SCREEN_MS);
        expect(await again).toBe('already-open');
        vi.useRealTimers();
    });

    it('leaves no second window when another tab has the display', async () => {
        const w = fakeWindow();
        open().mockReturnValue(w);
        expect(await openCustomerDisplay(somebody)).toBe('already-open');
        expect(w.close).toHaveBeenCalled();
        open().mockReturnValue(null);
        expect(await openCustomerDisplay(somebody)).toBe('already-open');
    });

    it('says so when pop-ups are blocked', async () => {
        open().mockReturnValue(null);
        expect(await openCustomerDisplay(nobody)).toBe('blocked');
    });
});
