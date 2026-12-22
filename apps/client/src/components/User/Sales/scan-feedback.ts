import { onBeforeUnmount, ref, watch } from 'vue';
import {
    type CartItem,
    lineKey,
    useCartStore,
    weightMissing,
    weightMissingMessage,
} from '@/stores/cart';

/** How long a scan success stays; an error stays until the next scan. */
const SUCCESS_MS = 2500;

/** The message under the scan box: the last scan's result or refusal. */
export function useScanFeedback() {
    const cart = useCartStore();
    const current = ref<{ type: 'success' | 'error'; message: string } | null>(
        null,
    );
    /** The weighed line a "Enter the weight" refusal names (#641). */
    const weightRefusalLine = ref<string | null>(null);
    let timer: ReturnType<typeof setTimeout> | undefined;

    function stopTimer() {
        if (timer) clearTimeout(timer);
        timer = undefined;
    }

    function clear() {
        stopTimer();
        weightRefusalLine.value = null;
        current.value = null;
    }

    function show(type: 'success' | 'error', message: string) {
        clear();
        current.value = { type, message };
        if (type === 'success') timer = setTimeout(clear, SUCCESS_MS);
    }

    /** Refuses for a line still waiting for its weight (#547). */
    function showWeightMissing(item: CartItem) {
        show('error', weightMissingMessage(item));
        weightRefusalLine.value = lineKey(item);
    }

    // The refusal goes once its line is weighed or removed (#641). Only the
    // refusal: a #422 stock warning from the weight stays.
    watch(
        () => {
            const key = weightRefusalLine.value;
            if (key === null) return false;
            const item = cart.items.find((i) => lineKey(i) === key);
            return !item || !weightMissing(item);
        },
        (resolved) => {
            if (resolved) clear();
        },
    );

    onBeforeUnmount(stopTimer);

    return { current, show, showWeightMissing, clear };
}

export type ScanFeedback = ReturnType<typeof useScanFeedback>;
