import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type App, nextTick } from 'vue';
import {
    CUSTOMER_DISPLAY_CHANNEL,
    CUSTOMER_DISPLAY_VERSION as v,
    type CustomerDisplayState,
    UnitOfMeasure,
} from '@grocery-pos/contracts';
import { stubBroadcastChannel } from '@/testing/broadcast-channel';
import { startCustomerDisplay } from './boot';
import { GO_FULL_SCREEN } from './open-window';
import {
    displayReloader,
    MAX_MISSED_PINGS,
    PING_MS,
    RELOAD_EVERY_MS,
} from './useDisplayFeed';

let app: App | null = null;
let bus: ReturnType<typeof stubBroadcastChannel>;
let register: BroadcastChannel;

beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    bus = stubBroadcastChannel();
    register = new BroadcastChannel(CUSTOMER_DISPLAY_CHANNEL);
});
afterEach(() => {
    app?.unmount();
    app = null;
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

function open() {
    const host = document.createElement('div');
    document.body.appendChild(host);
    app = startCustomerDisplay(host);
}

const line = (name: string, quantity = 1, amount = 100) => ({
    name,
    quantity,
    unit: UnitOfMeasure.PIECE,
    amount,
});
const basket = (
    names: string[],
    active: number | null = names.length - 1,
): CustomerDisplayState => ({
    screen: 'basket',
    lines: names.map((n) => line(n)),
    active,
    discount: 0,
    total: names.length * 100,
});

/** A register tab's messages. */
function tab(source: string, activeAt = 1) {
    const base = () => ({ v, source, activeAt });
    return {
        async show(state: unknown, at = activeAt) {
            activeAt = at;
            register.postMessage({
                ...base(),
                type: 'state',
                storeName: 'ANA STORE',
                state,
            });
            await nextTick();
            await nextTick();
        },
        qr: (id: number, data: string) =>
            register.postMessage({
                v,
                source,
                type: 'qr',
                id,
                image: { mimeType: 'image/png', data },
            }),
        alive: () => register.postMessage({ ...base(), type: 'alive' }),
        async gone() {
            register.postMessage({ v, source, type: 'gone' });
            await nextTick();
        },
    };
}

const text = () =>
    document.querySelector('main')!.textContent!.replace(/\s+/g, ' ');
const screen = () => document.querySelector('main')!.dataset.screen;
const sentTypes = () => bus.sent.map((m) => m.type);
const lastType = () => bus.sent[bus.sent.length - 1].type;

describe('customer display page (#603)', () => {
    it('opens on a welcome, names the tab, calls no API and asks the register', async () => {
        const fetched = vi.fn();
        vi.stubGlobal('fetch', fetched);
        const request = vi.spyOn(XMLHttpRequest.prototype, 'open');
        open();
        expect(document.title).toBe('Customer display · Grocery POS');
        expect(screen()).toBe('idle');
        expect(text()).toContain('Welcome!');
        expect(sentTypes()).toEqual(['hello']);

        await tab('a').show({ screen: 'idle' });
        expect(document.querySelector('h1')!.textContent).toContain(
            'ANA STORE',
        );
        expect(fetched).not.toHaveBeenCalled();
        expect(request).not.toHaveBeenCalled();
    });

    it('has nothing to press, and says goodbye when it closes', () => {
        open();
        expect(
            document.querySelectorAll('button, a, input, select, [tabindex]'),
        ).toHaveLength(0);
        window.dispatchEvent(new Event('pagehide'));
        expect(sentTypes()).toEqual(['hello', 'bye']);
        window.dispatchEvent(
            new PageTransitionEvent('pageshow', { persisted: true }),
        );
        expect(lastType()).toBe('hello');
    });

    it('shows the ticket: quantities in display units, discount and total', async () => {
        open();
        await tab('a').show({
            screen: 'basket',
            lines: [
                line('MILK', 2, 19000),
                { name: 'RICE', quantity: 1250, unit: 'KG', amount: 22500 },
                { name: 'FISH', quantity: 0, unit: 'KG', amount: 0 },
                { name: 'OIL', quantity: 0, unit: 'L', amount: 0 },
            ],
            active: 1,
            discount: 1500,
            total: 40000,
        });
        const rows = [...document.querySelectorAll('li')].map((li) =>
            [...li.children].map((c) => c.textContent?.trim()),
        );
        expect(rows).toEqual([
            ['MILK', '2 pc', '₱190.00'],
            ['RICE', '1.250 kg', '₱225.00'],
            ['FISH', 'Weighing…', ''],
            ['OIL', 'Measuring…', ''],
        ]);
        expect(document.querySelector('[data-active]')!.textContent).toContain(
            'RICE',
        );
        expect(
            document.querySelector('[data-testid="discount"]')!.textContent,
        ).toMatch(/Discount\s*-₱15.00/);
        expect(
            document.querySelector('[data-testid="total"]')!.textContent,
        ).toContain('₱400.00');
        expect(document.querySelector('[role="status"]')!.textContent).toBe(
            'RICE, 1.250 kg. Total ₱400.00',
        );
    });

    it('keeps the changed line in view, else the last one', async () => {
        open();
        // 40px rows in a 100px list.
        vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(
            40,
        );
        vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(
            100,
        );
        vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(
            function (this: HTMLElement) {
                return [...this.parentElement!.children].indexOf(this) * 40;
            },
        );
        const names = Array.from({ length: 200 }, (_, i) => `ITEM ${i}`);
        const a = tab('a');
        await a.show(basket(names));
        const list = document.querySelector('ol')!;
        expect(list.children).toHaveLength(200);
        expect(list.scrollTop).toBe(200 * 40 - 100);
        await a.show(basket(names, 3));
        expect(list.scrollTop).toBe(120);
        window.dispatchEvent(new Event('resize'));
        await nextTick();
        expect(list.scrollTop).toBe(120);
        await a.show(basket(names, null));
        expect(list.scrollTop).toBe(200 * 40 - 100);
        await a.show(basket([], null));
        expect(list.children).toHaveLength(0);
    });

    it('asks for the GCash amount, with the QR when there is one', async () => {
        open();
        const a = tab('a');
        await a.show({ screen: 'gcash', amount: 12345, qr: null });
        expect(text()).toMatch(/Pay\s*₱123.45\s*via GCash/);
        expect(document.querySelector('img')).toBeNull();
        // Another tab's image, or one it never got, is never shown.
        tab('b').qr(1, 'Tg==');
        await a.show({ screen: 'gcash', amount: 12345, qr: 1 });
        expect(document.querySelector('img')).toBeNull();
        a.qr(2, 'QQ==');
        await a.show({ screen: 'gcash', amount: 12345, qr: 2 });
        expect(document.querySelector('img')!.getAttribute('src')).toBe(
            'data:image/png;base64,QQ==',
        );
        expect(document.querySelector('[role="status"]')!.textContent).toBe(
            'Pay ₱123.45 via GCash',
        );
    });

    it.each([
        [
            'cash',
            { cash: 50000, gcash: null, change: 10000 },
            ['Total₱400.00', 'Cash received₱500.00', 'Change₱100.00'],
        ],
        [
            'GCash',
            { cash: null, gcash: 40000, change: 0 },
            ['Total₱400.00', 'Paid by GCash₱400.00'],
        ],
        [
            'split',
            { cash: 10000, gcash: 30000, change: 0 },
            [
                'Total₱400.00',
                'Cash received₱100.00',
                'Paid by GCash₱300.00',
                'Change₱0.00',
            ],
        ],
    ])('shows a %s sale', async (_, paid, rows) => {
        open();
        await tab('a').show({ screen: 'paid', total: 40000, ...paid });
        expect(
            [...document.querySelectorAll('dl > div')].map((d) =>
                d.textContent?.replace(/\s*\n\s*/g, '').trim(),
            ),
        ).toEqual(rows);
        expect(text()).toContain('This is not an official receipt.');
        expect(
            document.querySelector('[role="status"]')!.textContent,
        ).toContain('Total ₱400.00');
    });

    it('ignores messages that are malformed or of an older build', async () => {
        open();
        const a = tab('a');
        await a.show(basket(['MILK']));
        register.postMessage('hello');
        register.postMessage({ v: v - 1, type: 'gone', source: 'a' });
        await a.show({ screen: 'login' });
        await a.show({ ...basket(['EGG']), total: -1 });
        expect(text()).toContain('MILK');
        expect(text()).not.toContain('EGG');
    });

    it('reloads itself for a newer build, not in a loop', () => {
        const reload = vi
            .spyOn(displayReloader, 'reload')
            .mockImplementation(() => {});
        open();
        const newer = { v: v + 1, type: 'state' };
        register.postMessage(newer);
        register.postMessage(newer);
        expect(reload).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(RELOAD_EVERY_MS);
        register.postMessage(newer);
        expect(reload).toHaveBeenCalledTimes(2);
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
            throw new Error('denied');
        });
        vi.advanceTimersByTime(RELOAD_EVERY_MS);
        register.postMessage(newer);
        expect(reload).toHaveBeenCalledTimes(2);
    });
});

describe('which register the display follows (#603)', () => {
    it('stays with the tab last in use, whatever another tab sends', async () => {
        open();
        const a = tab('a', 10);
        const b = tab('b', 5);
        await a.show(basket(['MILK']));
        await b.show(basket(['EGG']));
        await b.show({ screen: 'idle' });
        b.alive();
        await b.gone();
        expect(text()).toContain('MILK');
        // The same moment is not later: no flicker between two equals.
        await b.show(basket(['EGG']), 10);
        expect(text()).toContain('MILK');
        // The cashier goes to the other tab.
        await b.show(basket(['EGG']), 20);
        expect(text()).toContain('EGG');
        await a.show(basket(['MILK', 'BREAD']));
        expect(text()).not.toContain('BREAD');
    });

    it('goes idle at once when its register closes, and asks the others', async () => {
        open();
        const a = tab('a', 10);
        await a.show(basket(['MILK']));
        bus.sent.length = 0;
        await a.gone();
        expect(screen()).toBe('idle');
        expect(text()).toContain('ANA STORE');
        expect(sentTypes()).toContain('hello');
        await tab('b', 5).show(basket(['EGG']));
        expect(text()).toContain('EGG');
    });

    it('goes idle when its register crashed, not while it answers', async () => {
        open();
        const a = tab('a');
        await a.show({ screen: 'gcash', amount: 100, qr: null });
        for (let i = 0; i < 10; i++) {
            await vi.advanceTimersByTimeAsync(PING_MS);
            a.alive();
        }
        expect(screen()).toBe('gcash');
        await vi.advanceTimersByTimeAsync(PING_MS * MAX_MISSED_PINGS);
        expect(screen()).toBe('gcash');
        await vi.advanceTimersByTimeAsync(PING_MS);
        expect(screen()).toBe('idle');
        // It was only asleep: its next answer brings it back.
        bus.sent.length = 0;
        a.alive();
        expect(sentTypes()).toEqual(['alive', 'hello']);
    });

    it('asks when a tab in use is heard late or looks for it', async () => {
        open();
        const a = tab('a', 10);
        await a.show(basket(['MILK']));
        bus.sent.length = 0;
        a.alive();
        expect(sentTypes()).toEqual(['alive']);
        tab('b', 20).alive();
        expect(lastType()).toBe('hello');
        register.postMessage({ v, type: 'find', source: 'b' });
        expect(lastType()).toBe('hello');
    });
});

describe("the display's window (#603)", () => {
    const key = (key: string, init: KeyboardEventInit = {}) =>
        window.dispatchEvent(new KeyboardEvent('keydown', { key, ...init }));
    let requestFullscreen: ReturnType<typeof vi.fn>;
    beforeEach(() => {
        requestFullscreen = vi.fn().mockRejectedValue(new Error('no gesture'));
        Object.assign(document.documentElement, { requestFullscreen });
    });
    afterEach(() => {
        Reflect.deleteProperty(document.documentElement, 'requestFullscreen');
        Reflect.deleteProperty(document, 'fullscreenElement');
        window.opener = null;
    });

    it('goes full screen on a click, once', async () => {
        open();
        expect(requestFullscreen).not.toHaveBeenCalled();
        // Refused or not, it goes on; the next click asks again.
        window.dispatchEvent(new MouseEvent('click'));
        window.dispatchEvent(new MouseEvent('click'));
        expect(requestFullscreen).toHaveBeenCalledTimes(2);
        await nextTick();
        Object.defineProperty(document, 'fullscreenElement', {
            value: document.documentElement,
            configurable: true,
        });
        window.dispatchEvent(new MouseEvent('click'));
        expect(requestFullscreen).toHaveBeenCalledTimes(2);
    });

    it("goes full screen on the register's click, and on no other message", () => {
        const say = (init: MessageEventInit) =>
            window.dispatchEvent(new MessageEvent('message', init));
        const origin = window.location.origin;
        open();
        // Opened by hand: nobody to take it from.
        say({ origin, data: GO_FULL_SCREEN });
        window.opener = window;
        for (const init of [
            { origin, data: GO_FULL_SCREEN, source: null },
            { origin, data: { type: GO_FULL_SCREEN }, source: window },
            {
                origin: 'https://evil.example',
                data: GO_FULL_SCREEN,
                source: window,
            },
        ])
            say(init);
        expect(requestFullscreen).not.toHaveBeenCalled();
        say({ origin, data: GO_FULL_SCREEN, source: window });
        expect(requestFullscreen).toHaveBeenCalledTimes(1);
    });

    it('gives a key typed on it back to the register', () => {
        const openWindow = vi.spyOn(window, 'open').mockReturnValue(null);
        open();
        key('4');
        expect(openWindow).not.toHaveBeenCalled();
        window.opener = { closed: false, name: 'reg' };
        for (const k of ['Escape', 'F11', 'Shift']) key(k);
        key('c', { ctrlKey: true });
        expect(openWindow).not.toHaveBeenCalled();
        key('4');
        key('Enter');
        expect(openWindow.mock.calls).toEqual([
            ['', 'reg'],
            ['', 'reg'],
        ]);
        window.opener = {
            get closed(): boolean {
                throw new Error('cross-origin');
            },
        };
        expect(() => key('4')).not.toThrow();
        expect(openWindow).toHaveBeenCalledTimes(2);
    });
});
