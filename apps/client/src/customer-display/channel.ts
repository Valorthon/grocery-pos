import {
    CUSTOMER_DISPLAY_CHANNEL,
    type CustomerDisplayMessage,
} from '@grocery-pos/contracts';

/** The display page's address. It is not a router route: see `boot.ts`. */
export const CUSTOMER_DISPLAY_PATH = '/customer-display';

export function isCustomerDisplayPath(pathname: string): boolean {
    return pathname.replace(/\/+$/, '') === CUSTOMER_DISPLAY_PATH;
}

/** Whether this browser can feed a customer display at all. */
export function customerDisplaySupported(): boolean {
    return typeof BroadcastChannel === 'function';
}

export interface DisplayChannel {
    post: (message: CustomerDisplayMessage) => void;
    close: () => void;
}

/**
 * The channel between the register and the customer display (#603). It
 * never throws: the display is an extra, and a missing or broken channel
 * must not disturb a sale.
 */
export function openDisplayChannel(
    onMessage: (data: unknown) => void,
): DisplayChannel {
    let channel: BroadcastChannel | null = null;
    try {
        if (customerDisplaySupported()) {
            channel = new BroadcastChannel(CUSTOMER_DISPLAY_CHANNEL);
            channel.onmessage = (event: MessageEvent<unknown>) => {
                try {
                    onMessage(event.data);
                } catch {
                    // One bad message; the next one starts afresh.
                }
            };
        }
    } catch {
        channel = null;
    }
    return {
        post(message) {
            try {
                channel?.postMessage(message);
            } catch {
                // Closed or refused: the register goes on without a display.
            }
        },
        close() {
            channel?.close();
            channel = null;
        },
    };
}
