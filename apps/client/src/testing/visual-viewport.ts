/**
 * A controllable `window.visualViewport` for jsdom, which has none (#721),
 * over a page `layoutHeight` px tall (every element's `clientHeight`, as
 * jsdom has no layout). `set` changes it and notifies the listeners, as an
 * on-screen keyboard, a pan or a pinch-zoom does; `listeners` counts them.
 * `restore` removes both stubs again.
 */
export function stubVisualViewport(layoutHeight: number, width = 384) {
    const state = { height: layoutHeight, offsetTop: 0, scale: 1 };
    const heard = new Set<string>();
    const target = new EventTarget();
    let count = 0;
    const view = {
        get height() {
            return state.height;
        },
        get offsetTop() {
            return state.offsetTop;
        },
        get scale() {
            return state.scale;
        },
        width,
        addEventListener(type: string, listener: EventListener) {
            count++;
            heard.add(type);
            target.addEventListener(type, listener);
        },
        removeEventListener(type: string, listener: EventListener) {
            count--;
            target.removeEventListener(type, listener);
        },
    };
    const previous = Object.getOwnPropertyDescriptor(window, 'visualViewport');
    Object.defineProperty(window, 'visualViewport', {
        configurable: true,
        value: view,
    });
    let layout = layoutHeight;
    const clientHeight = Object.getOwnPropertyDescriptor(
        Element.prototype,
        'clientHeight',
    )!;
    Object.defineProperty(Element.prototype, 'clientHeight', {
        configurable: true,
        get: () => layout,
    });

    return {
        listeners: () => count,
        heard: () => [...heard].sort(),
        /** The page itself resizes (rotation, address bar). */
        setLayout(height: number) {
            layout = height;
        },
        set(next: Partial<typeof state>, type: 'resize' | 'scroll' = 'resize') {
            Object.assign(state, next);
            target.dispatchEvent(new Event(type));
        },
        restore() {
            Object.defineProperty(
                Element.prototype,
                'clientHeight',
                clientHeight,
            );
            if (previous) {
                Object.defineProperty(window, 'visualViewport', previous);
            } else {
                Reflect.deleteProperty(window, 'visualViewport');
            }
        },
    };
}
