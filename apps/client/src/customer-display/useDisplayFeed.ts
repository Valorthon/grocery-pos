import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import {
    CUSTOMER_DISPLAY_VERSION as v,
    type CustomerDisplayState,
    type GcashQrImage,
    isNewerCustomerDisplayMessage,
    parseCustomerDisplayMessage,
} from '@grocery-pos/contracts';
import { openDisplayChannel } from './channel';

/** How often the display asks the register whether it is still there. */
export const PING_MS = 5_000;
/** Pings in a row left unanswered before the register counts as gone. */
export const MAX_MISSED_PINGS = 3;
/** A display reloads for a newer build at most once in this time. */
export const RELOAD_EVERY_MS = 60_000;
const RELOADED_KEY = 'grocery_pos_customer_display_reload_v1';

const IDLE: CustomerDisplayState = { screen: 'idle' };

/** The display's reload (a seam for tests). */
export const displayReloader = { reload: () => window.location.reload() };

function reloadForNewBuild() {
    try {
        const last = Number(sessionStorage.getItem(RELOADED_KEY) ?? 0);
        if (Math.abs(Date.now() - last) < RELOAD_EVERY_MS) return;
        sessionStorage.setItem(RELOADED_KEY, String(Date.now()));
    } catch {
        // Without the note above it could reload forever: stay as it is.
        return;
    }
    displayReloader.reload();
}

/**
 * What the customer display shows (#603), all of it from the register's
 * messages.
 *
 * With more than one register tab it follows one: the tab last in use
 * (highest `activeAt`), whatever the others send. It lets go when that tab
 * says goodbye or misses `MAX_MISSED_PINGS` pings (a crash), shows the
 * welcome screen, and asks the remaining tabs. The register answers a ping
 * from its message handler, so a throttled background tab still counts as
 * there.
 */
export function useDisplayFeed() {
    const state = shallowRef<CustomerDisplayState>(IDLE);
    const storeName = ref('');
    let followed: { source: string; activeAt: number } | null = null;
    /** Each register tab's latest QR, by `source`. */
    const images = new Map<string, { id: number; image: GcashQrImage }>();
    let missed = 0;

    const channel = openDisplayChannel((data) => {
        if (isNewerCustomerDisplayMessage(data)) return reloadForNewBuild();
        const message = parseCustomerDisplayMessage(data);
        switch (message?.type) {
            case 'find':
                hello();
                break;
            case 'gone':
                images.delete(message.source);
                if (message.source === followed?.source) letGo();
                break;
            case 'alive':
                if (message.source === followed?.source) missed = 0;
                else if (!followed || message.activeAt > followed.activeAt)
                    hello();
                break;
            case 'qr':
                images.set(message.source, message);
                break;
            case 'state': {
                const { source, activeAt } = message;
                if (
                    followed &&
                    source !== followed.source &&
                    activeAt <= followed.activeAt
                )
                    return;
                followed = { source, activeAt };
                missed = 0;
                storeName.value = message.storeName;
                state.value = message.state;
                break;
            }
        }
    });

    const hello = () => channel.post({ v, type: 'hello' });
    const bye = () => channel.post({ v, type: 'bye' });
    function letGo() {
        if (followed) images.delete(followed.source);
        followed = null;
        missed = 0;
        state.value = IDLE;
        hello();
    }
    function tick() {
        if (followed && missed >= MAX_MISSED_PINGS) letGo();
        missed += 1;
        channel.post({ v, type: 'ping' });
    }
    const onPageShow = (event: PageTransitionEvent) => {
        if (event.persisted) hello();
    };

    let timer: ReturnType<typeof setInterval> | undefined;
    onMounted(() => {
        hello();
        timer = setInterval(tick, PING_MS);
        window.addEventListener('pagehide', bye);
        window.addEventListener('pageshow', onPageShow);
    });
    onBeforeUnmount(() => {
        clearInterval(timer);
        window.removeEventListener('pagehide', bye);
        window.removeEventListener('pageshow', onPageShow);
        bye();
        channel.close();
    });

    /** The image the state names; it always came before that state. */
    const qr = computed(() => {
        const s = state.value;
        if (s.screen !== 'gcash' || s.qr === null || !followed) return null;
        const sent = images.get(followed.source);
        return sent?.id === s.qr ? sent.image : null;
    });

    return { state, storeName, qr };
}
