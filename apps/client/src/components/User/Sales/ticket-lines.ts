import {
    computed,
    nextTick,
    onBeforeUnmount,
    reactive,
    type Ref,
    ref,
    shallowRef,
    watch,
} from 'vue';
import {
    formatQuantity,
    parseQuantity,
    quantityInput,
    quantityScale,
    UnitOfMeasure,
    unitOf,
} from '@grocery-pos/contracts';
import {
    type CartItem,
    isWeighed,
    lineKey,
    TICKET_AMOUNT_MAX,
    useCartStore,
    weightMissing,
} from '@/stores/cart';
import { Color, useUIStore } from '@/stores/ui';
import { formatCurrency } from '@/utils/currency';
import { quantityError as quantityFieldError } from '@/utils/rules';
import type { ScanFeedback } from './scan-feedback';
import type { StockHints } from './stock-hints';

/** How long a removed line can be put back (decision 2026-09-25, #23). */
const UNDO_MS = 5000;

/** "2x MILK", or "0.450 kg RICE" for a weighed line (#547). */
function removedText(item: CartItem): string {
    return isWeighed(item.unit)
        ? `${formatQuantity(item.quantity, item.unit)} ${item.name}`
        : `${item.quantity}x ${item.name}`;
}

/**
 * The register's ticket lines (#23): which one is selected, the quantities
 * being typed, and removal with Undo. Lines are named by `lineKey`. The
 * cart holds the committed ticket; this holds only what the page adds, and
 * `reset` drops that.
 */
export function useTicketLines(deps: {
    /** Where the focus goes back to after an edit. */
    scanInput: Readonly<Ref<HTMLInputElement | null>>;
    stock: Pick<StockHints, 'check' | 'prune'>;
    feedback: Pick<ScanFeedback, 'showWeightMissing'>;
}) {
    const { scanInput, stock, feedback } = deps;
    const cart = useCartStore();
    const uiStore = useUIStore();

    /** The selected line's key (`lineKey`): scanned last, or clicked. */
    const selectedLine = ref<string | null>(null);
    /** Quantities being typed, by line key, until they are committed. */
    const qtyDrafts = reactive<Record<string, string>>({});
    const lineEls = new Map<string, HTMLElement>();
    const qtyEls = new Map<string, HTMLInputElement>();

    /** The ticket line with this key (`lineKey`). */
    function lineOf(key: string): CartItem | undefined {
        return cart.items.find((i) => lineKey(i) === key);
    }

    /** The first weighed line still without its weight (#547). */
    const unweighedLine = computed(() => cart.items.find(weightMissing));

    function setLineEl(product: string, el: HTMLElement | null) {
        if (el) lineEls.set(product, el);
        else lineEls.delete(product);
    }

    function setQtyEl(product: string, el: HTMLInputElement | null) {
        if (el) qtyEls.set(product, el);
        else qtyEls.delete(product);
    }

    // ---- Quantities being typed

    /** Why a typed quantity is refused (`@IsInt() @Min(1)`), or ''. */
    function quantityError(product: string, text: string): string {
        const item = lineOf(product);
        // A line gone (e.g. removed in another tab) has nothing to check.
        if (!item) return '';
        // An empty weight is "Enter weight" on the line, not an error (#547).
        if (weightMissing(item) && text.trim() === '') return '';
        const error = quantityFieldError(text, item.unit);
        if (error) return error;
        const max = cart.maxQuantity(product, item.unitPrice);
        return parseQuantity(text, item.unit)! > max
            ? `At most ${formatQuantity(max, item.unit)}: a sale can't exceed ${formatCurrency(TICKET_AMOUNT_MAX)}`
            : '';
    }

    /** The line whose quantity may be taking a scan (#548): its error waits. */
    const burstLine = ref<string | null>(null);

    const qtyErrors = computed<Record<string, string>>(() =>
        Object.fromEntries(
            Object.entries(qtyDrafts)
                .filter(([product]) => product !== burstLine.value)
                .map(([product, text]): [string, string] => [
                    product,
                    quantityError(product, text),
                ])
                .filter(([, error]) => error),
        ),
    );

    function onQtyInput(product: string, event: Event) {
        qtyDrafts[product] = (event.target as HTMLInputElement).value;
    }

    /** Applies a typed quantity; false (and the error shown) when refused. */
    function commitQuantity(product: string): boolean {
        const text = qtyDrafts[product];
        if (text === undefined) return true;
        const item = lineOf(product);
        // An emptied weight field leaves the line waiting for its weight.
        if (item && weightMissing(item) && text.trim() === '') {
            delete qtyDrafts[product];
            return true;
        }
        if (quantityError(product, text)) return false;
        cart.setQuantity(product, parseQuantity(text, item?.unit)!);
        delete qtyDrafts[product];
        if (item) stock.check(item.product);
        return true;
    }

    /** Commits every typed quantity; false when any was refused. */
    function commitAll(): boolean {
        return Object.keys(qtyDrafts).map(commitQuantity).every(Boolean);
    }

    /** Drops a typed quantity: the field shows the line's quantity again. */
    function discardQuantity(product: string) {
        delete qtyDrafts[product];
        const qty = qtyEls.get(product);
        const item = lineOf(product);
        if (qty && item)
            qty.value = weightMissing(item)
                ? ''
                : quantityInput(item.quantity, item.unit);
    }

    function onQtyEnter(product: string) {
        // Enter is refused while the weight is empty (#547), and says why (#639).
        if (!commitQuantity(product)) return;
        const item = lineOf(product);
        if (item && weightMissing(item)) feedback.showWeightMissing(item);
        else scanInput.value?.focus();
    }

    /**
     * Escape (#549): the typed quantity is dropped and the focus goes to the
     * scan box (before #549 it went to the line).
     */
    function cancelQuantity(product: string) {
        discardQuantity(product);
        scanInput.value?.focus();
    }

    /**
     * ↑/↓ in a quantity: the typed value is committed first, as Enter does
     * (owner decision 2026-12-01); a refused one keeps its error and the
     * focus, and a line still waiting for its weight blocks the move (#547).
     * No wrap: the arrows stay inside the ticket.
     */
    function onQtyMove(product: string, delta: number) {
        if (!commitQuantity(product)) return;
        const waiting = lineOf(product);
        if (waiting && weightMissing(waiting)) {
            feedback.showWeightMissing(waiting);
            return;
        }
        const items = cart.items;
        const at = items.findIndex((i) => lineKey(i) === product);
        const next = at + delta;
        if (at < 0 || next < 0 || next >= items.length) return;
        focusQuantity(lineKey(items[next]));
    }

    /**
     * + / − in a quantity (owner decision 2026-12-01): the typed value is
     * committed first, then one piece more or less. − stops at 1 (Delete
     * removes a line); weighed lines (KG/G/L) ignore both.
     */
    function onQtyStep(product: string, delta: number) {
        const item = lineOf(product);
        if (!item || unitOf(item.unit) !== UnitOfMeasure.PIECE) return;
        if (!commitQuantity(product)) return;
        const quantity = lineOf(product)!.quantity + delta;
        if (quantity < 1) return;
        cart.setQuantity(product, quantity);
        stock.check(item.product);
        const qty = qtyEls.get(product);
        if (qty) {
            qty.value = quantityInput(quantity, item.unit);
            qty.select();
        }
    }

    // The − and + buttons.

    function increment(item: CartItem) {
        const key = lineKey(item);
        selectedLine.value = key;
        delete qtyDrafts[key];
        cart.setQuantity(key, item.quantity + quantityScale(item.unit));
        stock.check(item.product);
    }

    function decrement(item: CartItem) {
        const key = lineKey(item);
        selectedLine.value = key;
        delete qtyDrafts[key];
        if (item.quantity <= quantityScale(item.unit)) removeLine(key, true);
        else cart.setQuantity(key, item.quantity - quantityScale(item.unit));
        stock.check(item.product);
    }

    // ---- Selection and focus

    /**
     * Keeps a focused line clear of the toasts (#559): the ticket's
     * scroll-padding-bottom makes `nearest` stop above them. A stacked
     * phone row can be taller than the ticket's scroller (#697), so the
     * focused quantity or button in it is brought into view last.
     */
    function revealLine(product: string) {
        const line = lineEls.get(product);
        line?.scrollIntoView?.({ block: 'nearest' });
        const active = document.activeElement;
        if (active !== line && line?.contains(active)) {
            active?.scrollIntoView?.({ block: 'nearest' });
        }
    }

    function onLineClick(product: string, event: MouseEvent) {
        // The trash and minus buttons may have just removed this line; their
        // click still arrives here, and the next line stays selected (#689).
        if (!lineOf(product)) return;
        selectedLine.value = product;
        // A click on the row itself (not its buttons or quantity) takes the
        // focus, so Delete removes it.
        const target = event.target as HTMLElement | null;
        if (!target?.closest('button, input')) {
            lineEls.get(product)?.focus({ preventScroll: true });
        }
    }

    function moveSelection(delta: number) {
        const items = cart.items;
        if (!items.length) return;
        const at = items.findIndex((i) => lineKey(i) === selectedLine.value);
        const next = Math.min(Math.max(at + delta, 0), items.length - 1);
        const key = lineKey(items[next]);
        selectedLine.value = key;
        lineEls.get(key)?.focus({ preventScroll: true });
        revealLine(key);
    }

    /** Focuses a line's quantity, value selected, and selects the line. */
    function focusQuantity(product: string) {
        selectedLine.value = product;
        const qty = qtyEls.get(product);
        qty?.focus();
        qty?.select();
        revealLine(product);
    }

    /**
     * F4 (owner decision 2026-12-01): the top line's quantity. A quantity
     * being typed in is committed first (#323 review); a refused one keeps
     * the focus.
     */
    function focusTopQuantity() {
        const items = cart.items;
        if (!items.length || cart.locked) return;
        const active = document.activeElement as HTMLElement | null;
        const typing =
            active?.dataset.testid === 'line-quantity'
                ? active.dataset.product
                : undefined;
        if (typing && !commitQuantity(typing)) return;
        focusQuantity(lineKey(items[0]));
    }

    /**
     * A weighed line without its weight holds the next scan, pick, park or
     * charge (#547): nothing happens, the message names it and its weight
     * field takes the focus. True when refused.
     */
    function refuseWhileUnweighed(): boolean {
        const item = unweighedLine.value;
        if (!item) return false;
        feedback.showWeightMissing(item);
        const key = lineKey(item);
        selectedLine.value = key;
        qtyEls.get(key)?.focus();
        return true;
    }

    // ---- Line removal with Undo (decision 2026-09-25, #23)

    const undo = shallowRef<{ item: CartItem; index: number } | null>(null);
    let undoTimer: ReturnType<typeof setTimeout> | undefined;

    function dismissUndo() {
        if (undoTimer) clearTimeout(undoTimer);
        undoTimer = undefined;
        undo.value = null;
    }

    /** Removes a line at once; it can be put back for UNDO_MS. */
    function removeLine(product: string, toScanBox = false) {
        if (cart.locked) return;
        const hadFocus = lineEls.get(product)?.contains(document.activeElement);
        const removed = cart.remove(product);
        if (!removed) return;
        delete qtyDrafts[product];

        dismissUndo();
        undo.value = removed;
        undoTimer = setTimeout(() => {
            dismissUndo();
            stock.prune();
        }, UNDO_MS);

        // The selection moves to the line that took its place (or the one
        // before), so Delete can go on removing.
        const items = cart.items;
        const next = items[removed.index] ?? items[removed.index - 1] ?? null;
        selectedLine.value = next ? lineKey(next) : null;
        if (toScanBox) {
            void nextTick(() => scanInput.value?.focus());
        } else if (hadFocus) {
            void nextTick(() => {
                const el = next && lineEls.get(lineKey(next));
                if (el) el.focus({ preventScroll: true });
                else scanInput.value?.focus();
            });
        }
    }

    /**
     * The trash and minus buttons (#460, #471) and Delete in a quantity
     * (#549): like any click on the ticket, the scan box takes the focus
     * back afterwards (#421), not the next line.
     */
    function removeToScanBox(product: string) {
        removeLine(product, true);
    }

    function undoRemove() {
        const removed = undo.value;
        dismissUndo();
        if (!removed) return;
        if (cart.restore(removed.item, removed.index)) {
            selectedLine.value = lineKey(removed.item);
        } else if (!lineOf(lineKey(removed.item))) {
            uiStore.queueMessage(
                Color.ERROR,
                `Couldn't put back ${removedText(removed.item)}: a sale can't exceed ${formatCurrency(TICKET_AMOUNT_MAX)}.`,
            );
        }
        scanInput.value?.focus();
    }

    /** A line was just rung up: selected, and never put back on top of itself. */
    function onAdded(key: string) {
        if (undo.value && lineKey(undo.value.item) === key) dismissUndo();
        selectedLine.value = key;
    }

    /** Drops all of the above: the ticket was sold, voided or parked. */
    function reset() {
        dismissUndo();
        for (const product of Object.keys(qtyDrafts)) delete qtyDrafts[product];
        selectedLine.value = null;
    }

    // A removed line (or a cleared ticket) takes its warning and hint with it.
    watch(
        () => cart.items.map((i) => i.product).join(),
        () => stock.prune(undo.value?.item.product),
    );

    /**
     * Lines can go without this page removing them: another tab's sale, void
     * or edit (#23 review). What the page kept for them goes too: a typed
     * quantity (it would hold the charge with no field to show why) and the
     * selection.
     */
    watch(
        () => cart.items.map(lineKey),
        (products) => {
            const onTicket = new Set(products);
            for (const product of Object.keys(qtyDrafts)) {
                if (!onTicket.has(product)) delete qtyDrafts[product];
            }
            if (selectedLine.value && !onTicket.has(selectedLine.value)) {
                selectedLine.value = null;
            }
        },
    );

    // Another tab replaced the basket: an Undo from before would put a line
    // back into a ticket it no longer belongs to.
    watch(() => cart.remoteChanges, dismissUndo);

    // Nothing on the ticket may be undone once it is being sold.
    watch(
        () => cart.locked,
        (locked) => {
            if (locked) dismissUndo();
        },
    );

    onBeforeUnmount(dismissUndo);

    return {
        selectedLine,
        qtyDrafts,
        qtyErrors,
        burstLine,
        undo,
        unweighedLine,
        qtyEls: qtyEls as ReadonlyMap<string, HTMLInputElement>,
        lineOf,
        setLineEl,
        setQtyEl,
        onLineClick,
        moveSelection,
        revealLine,
        focusQuantity,
        focusTopQuantity,
        onQtyInput,
        onQtyEnter,
        onQtyMove,
        onQtyStep,
        commitQuantity,
        commitAll,
        discardQuantity,
        cancelQuantity,
        increment,
        decrement,
        removeLine,
        removeToScanBox,
        undoRemove,
        onAdded,
        refuseWhileUnweighed,
        reset,
    };
}

export type TicketLines = ReturnType<typeof useTicketLines>;
