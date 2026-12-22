import { ref } from 'vue';
import { lowStockHint, type ProductView } from '@grocery-pos/contracts';
import { useCartStore } from '@/stores/cart';
import { apiErrorBody } from '@/utils/api-error';
import { shortStockLines, stockWarningText } from './stock-warning';

/**
 * What the register knows about the stock of the products on the ticket:
 * the warning when a line asks for more (#422) and the low-stock hints on
 * the lines (#482). Neither blocks anything; checkout stays the check.
 */
export function useStockHints() {
    const cart = useCartStore();
    /**
     * Stock the online lookup reported per product id (#422), for the
     * non-blocking warning when a line asks for more. Offline adds none.
     */
    const knownStock = new Map<string, number>();
    /** Each looked-up line's "Low stock at" level, for a refreshed hint (#504). */
    const knownReorderLevel = new Map<string, number | undefined>();
    const warning = ref<{ product: string; message: string } | null>(null);
    /** Low-stock hints per ticket line from the online lookup (#482). */
    const hints = ref<Record<string, string>>({});

    const onTicket = (product: string) =>
        cart.items.some((i) => i.product === product);

    /** Warns (or clears the warning) for one line against its known stock. */
    function check(product: string) {
        // Weighed pieces are separate lines (#547): the product's total counts.
        const lines = cart.items.filter((i) => i.product === product);
        const item = lines[0];
        const quantity = lines.reduce((sum, i) => sum + i.quantity, 0);
        const stock = knownStock.get(product);
        const message =
            item && stock !== undefined
                ? stockWarningText(item.name, quantity, stock, item.unit)
                : null;
        if (message) warning.value = { product, message };
        else if (warning.value?.product === product) warning.value = null;
    }

    /**
     * Drops the warning and hints of products no longer on the ticket.
     * `undoable`, which a pending Undo may put back, keeps its hint (#482
     * review).
     */
    function prune(undoable?: string) {
        if (warning.value && !onTicket(warning.value.product))
            warning.value = null;
        const kept = Object.entries(hints.value).filter(
            ([product]) => product === undoable || onTicket(product),
        );
        if (kept.length !== Object.keys(hints.value).length)
            hints.value = Object.fromEntries(kept);
    }

    /** A product just rung up, as the lookup described it. */
    function record(product: ProductView, offline: boolean) {
        if (!offline && product.stock !== undefined) {
            knownStock.set(product._id, product.stock);
            knownReorderLevel.set(product._id, product.reorderLevel);
        } else knownStock.delete(product._id);
        const next = { ...hints.value };
        const hint = offline ? null : lowStockHint(product);
        if (hint) next[product._id] = hint;
        else delete next[product._id];
        hints.value = next;
        check(product._id);
    }

    /**
     * An insufficient-stock refusal names each short product's current
     * sellable stock: the ticket's hints and warning follow it (#504).
     */
    function applyRefusal(error: unknown) {
        const lines = shortStockLines(apiErrorBody(error) ?? undefined);
        if (!lines.length) return;
        const next = { ...hints.value };
        for (const line of lines) {
            const item = cart.items.find((i) => i.product === line.product);
            if (!item) continue;
            knownStock.set(line.product, line.available);
            check(line.product);
            // Without a looked-up level (e.g. a line restored from storage)
            // only "Out of stock" is certain; never the default level.
            const known = knownReorderLevel.has(line.product);
            if (!known && line.available > 0) continue;
            const hint = lowStockHint({
                stock: line.available,
                unit: item.unit,
                reorderLevel: knownReorderLevel.get(line.product),
            });
            if (hint) next[line.product] = hint;
            else delete next[line.product];
        }
        hints.value = next;
    }

    function clearWarning() {
        warning.value = null;
    }

    return {
        warning,
        hints,
        check,
        prune,
        record,
        applyRefusal,
        clearWarning,
    };
}

export type StockHints = ReturnType<typeof useStockHints>;
