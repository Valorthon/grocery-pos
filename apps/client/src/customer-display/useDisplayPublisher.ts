import {
    onBeforeUnmount,
    onMounted,
    ref,
    shallowRef,
    watch,
    watchEffect,
} from 'vue';
import {
    CUSTOMER_DISPLAY_VERSION as v,
    type CustomerDisplayRegisterMessage,
    type CustomerDisplayState,
    type GcashQrImage,
    parseCustomerDisplayMessage,
    type Receipt,
} from '@grocery-pos/contracts';
import { useGcashQr } from '@/composables/useGcashQr';
import { type CartItem, lineKey } from '@/stores/cart';
import { newUuid } from '@/utils/uuid';
import { openDisplayChannel } from './channel';
import { basketState, paidState } from './display-state';

/** How long `findDisplay` waits for an open display to answer. */
export const FIND_DISPLAY_MS = 250;

export interface DisplaySource {
    items: readonly CartItem[];
    amounts: Parameters<typeof basketState>[2];
    /** The sale just recorded, while its summary is open. */
    receipt: Receipt | null;
    /** Centavos to pay by GCash while it is picked in Complete Payment. */
    gcashDue: number | null;
    storeName: string;
    /** Whose register this is; null when nobody may sell here now. */
    cashier: string | null;
}

/**
 * Sends the register's state to the customer display (#603), only while a
 * display is open: without one nothing is built, sent or fetched. Nothing
 * here runs inside a scan or a sale (it follows them, after the render),
 * and the channel never throws.
 */
export function useDisplayPublisher(read: () => DisplaySource) {
    const source = newUuid();
    /** A display has spoken and not said goodbye. */
    const present = ref(false);
    /**
     * Leaving: nothing may follow the goodbye, or the display would take this
     * page up again. A change can still be waiting for its flush by then.
     */
    let left = false;
    let answer: (() => void) | null = null;
    let refused = false;
    /** When this page was last the one in use; the display follows the latest. */
    let activeAt = 0;
    /** The latest `activeAt` of another register tab, whatever the clock did. */
    let othersActiveAt = 0;

    const channel = openDisplayChannel((data) => {
        if (left) return;
        const message = parseCustomerDisplayMessage(data);
        switch (message?.type) {
            case 'hello':
                sentPick = 0;
                answer?.();
                if (present.value) publish();
                else present.value = true;
                break;
            case 'ping':
                present.value = true;
                channel.post({ v, type: 'alive', source, activeAt });
                break;
            case 'bye':
                present.value = false;
                break;
            case 'state':
            case 'alive':
                othersActiveAt = Math.max(othersActiveAt, message.activeAt);
                break;
        }
    });

    // ---- GCash: the QR is read again on every pick, since a register stays
    // open all day. It shows only once this pick's read has answered, so a
    // replaced or removed one never does.

    const qr = shallowRef<GcashQrImage | null>(null);
    let pick = 0;
    /** The pick whose image the display already has. */
    let sentPick = 0;
    watch(
        () => present.value && owned().gcashDue !== null,
        async (picked) => {
            const mine = ++pick;
            qr.value = null;
            if (!picked) return;
            const store = useGcashQr();
            await store.load();
            if (mine === pick) qr.value = store.qr.value?.image ?? null;
        },
    );

    // ---- A payment or a sale belongs to the cashier it began under: another
    // tab of this browser may log someone else in while it is on screen.

    const gcashCashier = ref<string | null>(null);
    const receiptCashier = ref<string | null>(null);
    watch(
        () => read().gcashDue !== null,
        (on) => (gcashCashier.value = on ? read().cashier : null),
        { immediate: true, flush: 'sync' },
    );
    watch(
        () => read().receipt,
        (receipt) => (receiptCashier.value = receipt ? read().cashier : null),
        { immediate: true, flush: 'sync' },
    );
    function owned() {
        const { cashier, receipt, gcashDue } = read();
        return {
            receipt:
                cashier && receiptCashier.value === cashier ? receipt : null,
            gcashDue:
                cashier && gcashCashier.value === cashier ? gcashDue : null,
        };
    }

    // ---- The newest or last changed line

    let quantities: Map<string, number> | null = null;
    let activeKey: string | null = null;
    /** Compares the ticket with the one last sent. */
    function activeLine(items: readonly CartItem[]): number | null {
        const before = quantities;
        quantities = new Map(items.map((i) => [lineKey(i), i.quantity]));
        for (const [key, quantity] of quantities)
            if (before && before.get(key) !== quantity) activeKey = key;
        const index = items.findIndex((i) => lineKey(i) === activeKey);
        return index < 0 ? null : index;
    }

    function currentState(): CustomerDisplayState {
        const { items, amounts, cashier } = read();
        const active = activeLine(cashier ? items : []);
        if (!cashier) return { screen: 'idle' };
        const { receipt, gcashDue } = owned();
        if (receipt) return paidState(receipt);
        if (!items.length) return { screen: 'idle' };
        if (gcashDue !== null) {
            const id = qr.value && pick;
            return { screen: 'gcash', amount: gcashDue, qr: id };
        }
        return basketState(items, active, amounts);
    }

    function publish() {
        if (left) return;
        const state = currentState();
        const image = qr.value;
        if (state.screen === 'gcash' && image && sentPick !== pick) {
            sentPick = pick;
            const { mimeType, data } = image;
            send({
                v,
                type: 'qr',
                source,
                id: pick,
                image: { mimeType, data },
            });
        }
        const message = {
            v,
            type: 'state',
            source,
            activeAt,
            storeName: read().storeName,
        } as const;
        // Better a welcome than a ticket that is no longer true.
        if (!send({ ...message, state }))
            send({ ...message, storeName: '', state: { screen: 'idle' } });
    }
    /**
     * Sends what the display will accept. It refuses anything else and would
     * stay on the previous ticket, so a refusal is a bug here: say so once.
     */
    function send(message: CustomerDisplayRegisterMessage): boolean {
        if (parseCustomerDisplayMessage(message)) {
            channel.post(message);
            return true;
        }
        if (!refused)
            console.error('Customer display: refused message', message.type);
        refused = true;
        return false;
    }
    // After the render, so a scan is never held up; and only for a display.
    watchEffect(
        () => {
            if (present.value) publish();
        },
        { flush: 'post' },
    );

    /** This tab is the one being used now: the display shows it. */
    function markActive() {
        activeAt = Math.max(Date.now(), othersActiveAt + 1);
        if (present.value) publish();
    }
    /** An open display answers `hello`, and is sent the state. */
    const find = () => channel.post({ v, type: 'find', source });
    const leave = () => {
        left = true;
        channel.post({ v, type: 'gone', source });
    };
    /** Back from the browser's page cache. */
    const onPageShow = (event: PageTransitionEvent) => {
        if (!event.persisted) return;
        left = false;
        find();
    };

    onMounted(() => {
        if (document.hasFocus()) markActive();
        find();
        window.addEventListener('focus', markActive);
        window.addEventListener('pagehide', leave);
        window.addEventListener('pageshow', onPageShow);
    });
    onBeforeUnmount(() => {
        window.removeEventListener('focus', markActive);
        window.removeEventListener('pagehide', leave);
        window.removeEventListener('pageshow', onPageShow);
        leave();
        channel.close();
    });

    /** Whether a display is open somewhere in this browser. */
    function findDisplay(): Promise<boolean> {
        return new Promise((resolve) => {
            const settle = (found: boolean) => {
                clearTimeout(timer);
                answer = null;
                resolve(found);
            };
            const timer = setTimeout(() => settle(false), FIND_DISPLAY_MS);
            answer = () => settle(true);
            find();
        });
    }

    return { findDisplay };
}
