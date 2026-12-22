import { computed, nextTick, onBeforeUnmount, type Ref, ref, watch } from 'vue';
import { isAxiosError } from 'axios';
import {
    ErrorCode,
    type ProductView,
    quantityScale,
} from '@grocery-pos/contracts';
import api from '@/axios';
import { anyModalOpen } from '@/components/ui/modal-stack';
import {
    MATCHES_DELAY_MS,
    MATCHES_PREFETCH_MS,
} from '@/composables/scan-timing';
import {
    isWeighed,
    TICKET_AMOUNT_MAX,
    useCartStore,
    weightMissing,
} from '@/stores/cart';
import { useOfflineStore } from '@/stores/offline';
import { apiErrorCode } from '@/utils/api-error';
import { formatCurrency } from '@/utils/currency';
import { isBarcode, type Match, useProductSearch } from './product-search';
import { isScannedCode } from './qty-burst';
import type { ScanFeedback } from './scan-feedback';
import type { StockHints } from './stock-hints';
import type { TicketLines } from './ticket-lines';

/** The register's lookups ask for the stock hint; other callers don't. */
const STOCK_LOOKUP = { params: { withStock: true } };

/**
 * From a scan, typed text or a picked match to a ticket line: the scan
 * box's text, the live search with its matches dialog (#572), the product
 * lookup (online, else the offline catalogue) and where the focus goes
 * after an add. A scanner burst typed elsewhere (a quantity, the matches
 * dialog, the receipt) comes through here too.
 */
export function useRegisterScan(deps: {
    scanInput: Readonly<Ref<HTMLInputElement | null>>;
    /** Moves the focus to a match in the open dialog. */
    focusMatch: (index: number) => void;
    lines: Pick<
        TicketLines,
        | 'commitQuantity'
        | 'discardQuantity'
        | 'focusQuantity'
        | 'lineOf'
        | 'onAdded'
        | 'qtyEls'
        | 'refuseWhileUnweighed'
        | 'selectedLine'
    >;
    stock: Pick<StockHints, 'clearWarning' | 'record'>;
    feedback: Pick<ScanFeedback, 'clear' | 'show' | 'showWeightMissing'>;
}) {
    const { scanInput, focusMatch, lines, stock, feedback } = deps;
    const cart = useCartStore();
    const offline = useOfflineStore();

    const query = ref('');
    /** What the live search looks for: the input as typed, trimmed (#550). */
    const term = computed(() => query.value.trim());
    const search = useProductSearch(
        async (name, signal) => {
            if (offline.offline) return offline.matches(name);
            try {
                return (
                    await api.get<Match[]>('/products/matches', {
                        params: { name, withStock: true },
                        signal,
                    })
                ).data;
            } catch (cause) {
                if (isAxiosError(cause) && !cause.response && !signal.aborted) {
                    offline.setConnection(false);
                    return offline.matches(name);
                }
                throw cause;
            }
        },
        () => term.value,
    );
    /** The matches dialog (#572): opened by a pause in typing, or a typed Enter. */
    const matchesOpen = ref(false);
    /** The typed text a settled live search found nothing for, shown under the box. */
    const noMatch = ref<string | null>(null);

    let searchTimer: ReturnType<typeof setTimeout> | undefined;
    let matchesGateTimer: ReturnType<typeof setTimeout> | undefined;

    /** A new scan starts, or the ticket ended: the last one's messages go. */
    function clearMessages() {
        feedback.clear();
        stock.clearWarning();
    }

    function cancelPendingSearch() {
        noMatch.value = null;
        if (searchTimer) clearTimeout(searchTimer);
        searchTimer = undefined;
        if (matchesGateTimer) clearTimeout(matchesGateTimer);
        matchesGateTimer = undefined;
    }

    /**
     * The last scanned text or whole barcode submitted, until the box is
     * emptied (#694).
     */
    let scannedText: string | null = null;
    /** What was around the caret when something was typed into that text. */
    let around: { head: string; tail: string } | null = null;

    /**
     * Before every change typed in the box (#694). A scanned code can stay
     * there (refused for a weight, a miss, a slow lookup), and a click or an
     * arrow key drops the selection that would let the next scan replace it:
     * where the typing starts tells the two apart at Enter.
     */
    function onBeforeInput() {
        const el = scanInput.value;
        if (!el || scannedText === null || query.value !== scannedText) return;
        const start = el.selectionStart ?? scannedText.length;
        const end = el.selectionEnd ?? start;
        around = {
            head: scannedText.slice(0, start),
            tail: scannedText.slice(end),
        };
    }

    /** What was typed into a scanned code left in the box, or ''. */
    function typedIntoScanned(): string {
        if (!around) return '';
        const { head, tail } = around;
        const text = query.value;
        if (!text.startsWith(head) || !text.endsWith(tail)) return '';
        return text.slice(head.length, text.length - tail.length).trim();
    }

    /** Empties the box and drops the search for what was in it. */
    function emptyBox() {
        cancelPendingSearch();
        scannedText = null;
        around = null;
        search.reset();
        query.value = '';
    }

    /**
     * Clears the input after an item is added, but only if it still holds the
     * text that was submitted: a scanner can start the next barcode while this
     * lookup is in flight, and those digits must survive. The submitted text
     * is cleared as a whole.
     */
    function resetQuery(submitted: string) {
        if (query.value !== submitted) return;
        emptyBox();
        // Nothing left to pick from (#572).
        matchesOpen.value = false;
    }

    /** The box's × and Escape in it. */
    function clearQuery() {
        emptyBox();
        scanInput.value?.focus();
    }

    // ---- The matches dialog (#572)

    /**
     * Whether the matches dialog may open now (#572): the cashier is typing
     * in the scan box, with no other dialog or the tender sheet on top and no
     * checkout running.
     */
    function canOpenMatches(typing = true): boolean {
        return (
            !matchesOpen.value &&
            !cart.locked &&
            !anyModalOpen.value &&
            // A pause in typing counts only while the box has the focus.
            (!typing || document.activeElement === scanInput.value)
        );
    }

    /**
     * Closes the matches dialog, if open, and empties the scan box (owner
     * decision 2026-12-01): the text is never carried back. Resolves once the
     * dialog is off the modal stack.
     */
    async function closeMatches() {
        if (!matchesOpen.value) return;
        matchesOpen.value = false;
        emptyBox();
        await nextTick();
    }

    /**
     * A match clicked, or Enter/Space on the focused one (#322): the dialog
     * closes (#572) and, once it is off the modal stack and the focus is back
     * in the empty scan box, the new line's quantity takes it (#549).
     */
    async function onMatchPicked(match: Match) {
        await closeMatches();
        scanInput.value?.focus();
        void selectMatch(match);
    }

    /** Escape, × or the backdrop: back to the scan box, empty. */
    async function onMatchesDismissed() {
        await closeMatches();
        if (!anyModalOpen.value) scanInput.value?.focus();
    }

    /**
     * Enter in the dialog's field: the one match is added at once; with
     * several, the focus moves to the first (#572).
     */
    async function onMatchesSubmit() {
        const wanted = term.value;
        if (!wanted) return;
        let found: readonly Match[] | null = search.matches.value;
        if (!search.settled.value) {
            cancelPendingSearch();
            found = await search.search(wanted);
            if (term.value !== wanted || !matchesOpen.value) return;
        }
        if (!found || found.length === 0) return;
        if (found.length === 1) await onMatchPicked(found[0]);
        else focusMatch(0);
    }

    /** A scanner burst in the dialog's field: closed, then a normal scan. */
    async function onMatchesScan(code: string) {
        await closeMatches();
        query.value = code;
        scanInput.value?.focus();
        void submit(null, true);
    }

    /** The text changed, in the box or in the dialog's field. */
    function onSearchChange() {
        cancelPendingSearch();
        // A highlight picked for the previous text must not ride along to Enter.
        search.highlighted.value = -1;
        const wanted = term.value;
        if (!wanted) {
            search.reset();
            // Emptying the dialog's field closes it, back to the scan box.
            if (matchesOpen.value) void onMatchesDismissed();
            return;
        }
        // The search starts after a short pause (MATCHES_PREFETCH_MS); the
        // dialog opens only after a pause no scanner's burst makes
        // (MATCHES_DELAY_MS > SCAN_KEY_INTERVAL_MS) and once a match is back,
        // whichever comes last. Enter cancels both (#572).
        let gatePassed = false;
        let found: Match[] | null = null;
        const openIfReady = () => {
            if (!gatePassed || !found || term.value !== wanted) return;
            if (!canOpenMatches()) return;
            if (found.length > 0) matchesOpen.value = true;
            else noMatch.value = wanted;
        };
        searchTimer = setTimeout(() => {
            searchTimer = undefined;
            void search.search(wanted).then((result) => {
                found = result;
                openIfReady();
            });
        }, MATCHES_PREFETCH_MS);
        matchesGateTimer = setTimeout(() => {
            matchesGateTimer = undefined;
            gatePassed = true;
            openIfReady();
        }, MATCHES_DELAY_MS);
    }

    // The register's own match list keeps the highlighted option in view (#23).
    watch(
        () => search.highlighted.value,
        async (index) => {
            if (index < 0) return;
            await nextTick();
            document
                .getElementById(`product-match-${index}`)
                ?.scrollIntoView?.({ block: 'nearest' });
        },
    );

    // The no-match note goes once the ticket locks or a modal opens (#576).
    watch([() => cart.locked, anyModalOpen], ([locked, modal]) => {
        if (locked || modal) noMatch.value = null;
    });

    // ---- Scans and Enter

    /** The quantity field a burst scan came from, which may give the focus up. */
    let scanSource: Element | null = null;

    /**
     * A scanner burst after typed text (#576): only the burst's barcode is
     * scanned; the text before it is dropped. So is an earlier scan's code
     * still in the box, wherever the caret was in it (#694): all that was
     * typed into it is taken, so a slow wedge's pause cuts nothing off, and
     * a whole barcode counts even if that pause hid the burst.
     */
    function onScanBoxSubmit(scanned: boolean, code: string | null) {
        const typed = typedIntoScanned();
        const next = code ?? (scanned || isScannedCode(typed) ? typed : '');
        if (next && term.value !== next) {
            cancelPendingSearch();
            query.value = next;
        }
        void submit(null, scanned);
    }

    /**
     * A scanner burst while a quantity had the focus (#323): the typed
     * quantity is committed (a refused one keeps its error and the line its
     * last quantity), then the code goes through the scan box's own flow.
     */
    function onQtyScan(line: string, code: string) {
        lines.commitQuantity(line);
        // No next item before this one's weight (#547): the code is dropped
        // and the focus stays in the weight field.
        const unweighed = lines.lineOf(line);
        if (unweighed && weightMissing(unweighed)) {
            feedback.showWeightMissing(unweighed);
            return;
        }
        query.value = code;
        void submit(lines.qtyEls.get(line) ?? null, true);
    }

    /**
     * A letter, `*` or other non-digit key in a quantity (#549): the
     * quantity is left as it was and the key goes to the scan box, so the
     * next search just works.
     */
    async function onQtyLeave(line: string, key: string) {
        lines.discardQuantity(line);
        // A scanned code left there is done with: the key replaces it (#694).
        if (query.value === scannedText) emptyBox();
        query.value += key;
        const box = scanInput.value;
        box?.focus();
        await nextTick();
        const end = box?.value.length ?? 0;
        box?.setSelectionRange(end, end);
    }

    /** A code scanned while the receipt was up, as if in the scan box. */
    function scanCode(code: string) {
        query.value = code;
        void submit(null, true);
    }

    /**
     * Enter / the Scan button. In order:
     * 1. a highlighted match (picked with the arrow keys) is added;
     * 2. digits as long as a barcode (13, 12 or 8, `isBarcode`) are looked up
     *    exactly first, as a scanner expects, and a hit is added. The check
     *    digit is not checked, so a legacy code saved with a wrong one still
     *    scans. A miss falls through to the search (#87): the digits may be a
     *    typed fragment of a longer code;
     * 3. otherwise the input is searched now, and a single match of a *name*
     *    is added straight away. A digits-only fragment is never auto-added,
     *    even with one match: it may be the tail of a scan that lost its first
     *    digits, or a short number that happens to hit one product;
     * 4. a typed Enter with matches left to pick from (several, or a digit
     *    fragment) opens the matches dialog (#572); every other outcome (no
     *    match, a failed search, a scanned fragment) gets a message.
     *    A barcode that missed and matches nothing says "Barcode … not found".
     * A `*` is ordinary text: there is no `N*` multiplier (#550). Nothing
     * happens while the ticket is locked for checkout.
     */
    async function submit(source: Element | null, scanned: boolean) {
        scanSource = source;
        if (cart.locked) return;
        const submitted = query.value;
        const wanted = submitted.trim();
        if (!wanted) return;
        around = null;
        // A whole barcode too: a wedge's pause can hide its burst.
        if (scanned || isScannedCode(wanted)) scannedText = submitted;
        if (lines.refuseWhileUnweighed()) {
            if (scanned) {
                // Its live search must not open the matches dialog later.
                cancelPendingSearch();
                void selectRefusedScan(submitted);
            }
            return;
        }
        clearMessages();

        const picked = search.highlightedMatch();
        if (picked) {
            await selectMatch(picked, submitted);
            return;
        }

        const barcode = isBarcode(wanted);
        cancelPendingSearch();
        if (barcode) {
            const outcome = await lookUpBarcode(wanted, submitted, scanned);
            if (outcome !== 'missing') return;
            // Retyped while the lookup ran: the live search for the new text
            // must not be cancelled by a search for the old one.
            if (term.value !== wanted) return;
        }

        const found = await search.search(wanted);
        // The input changed, was cleared, or a newer search (a second Enter)
        // took over: that one reports instead.
        if (term.value !== wanted || !search.settled.value) return;
        // Superseded (null without an error): the newer search reports.
        if (found === null && !search.error.value) return;

        if (found === null) {
            feedback.show(
                'error',
                `Couldn't search products: ${search.error.value}`,
            );
        } else if (found.length === 0) {
            feedback.show(
                'error',
                barcode
                    ? `Barcode "${wanted}" not found`
                    : `No item matching "${wanted}"`,
            );
            if (scanned) selectScannedMiss(submitted);
        } else if (found.length === 1 && !/^\d+$/.test(wanted)) {
            await selectMatch(found[0], submitted);
        } else if (!scanned && canOpenMatches(false)) {
            // A typed Enter: pick from the dialog (#572).
            matchesOpen.value = true;
        } else {
            const count =
                found.length === 1
                    ? '1 item matches'
                    : `${found.length} items match`;
            feedback.show(
                'error',
                `${count} "${wanted}": type more of the name or code`,
            );
        }
    }

    /**
     * A scanned code that missed (#545): the whole text is selected, so the
     * next scan or keystroke replaces it. A typed one stays as typed.
     */
    function selectScannedMiss(submitted: string) {
        if (query.value !== submitted) return;
        const el = scanInput.value;
        if (!el || el.disabled) return;
        el.focus();
        el.select();
    }

    /**
     * A scan refused for a missing weight (#694): its code stays, selected,
     * so the next scan replaces it. The weight field keeps the focus, so no
     * `select()`, which also focuses in Chromium.
     */
    async function selectRefusedScan(submitted: string) {
        // A code scanned elsewhere reaches the box on the next render.
        await nextTick();
        if (query.value !== submitted) return;
        scanInput.value?.setSelectionRange(0, submitted.length);
    }

    // ---- Product lookup and add

    async function lookUp(EAN: string): Promise<ProductView> {
        if (offline.offline) return offline.product(EAN);
        return (
            await api.get<ProductView>(
                `/products/${encodeURIComponent(EAN)}`,
                STOCK_LOOKUP,
            )
        ).data;
    }

    /**
     * The exact lookup of a barcode-shaped input: `added` when it was found
     * (and handed to `addProduct`), `missing` on PRODUCT_NOT_FOUND so the
     * caller searches instead, `failed` (reported here) on any other error.
     */
    async function lookUpBarcode(
        EAN: string,
        submitted: string,
        scanned: boolean,
    ): Promise<'added' | 'missing' | 'failed'> {
        const basket = cart.items;
        try {
            const product = await lookUp(EAN);
            if (basket !== cart.items) return 'failed';
            addProduct(product, submitted, scanned);
            return 'added';
        } catch (error) {
            if (basket !== cart.items) return 'failed';
            if (isAxiosError(error) && !error.response) {
                offline.setConnection(false);
                try {
                    const product = await offline.product(EAN);
                    if (basket === cart.items) {
                        addProduct(product, submitted, scanned);
                        return 'added';
                    }
                } catch {
                    /* No cached match; keep the ticket and explain below. */
                }
            }
            if (apiErrorCode(error) === ErrorCode.PRODUCT_NOT_FOUND) {
                return 'missing';
            }
            feedback.show('error', 'Could not look up that code');
            if (scanned) selectScannedMiss(submitted);
            return 'failed';
        }
    }

    async function selectMatch(match: Match, submitted = query.value) {
        if (cart.locked || lines.refuseWhileUnweighed()) return;
        const basket = cart.items;
        clearMessages();
        try {
            const product = await lookUp(match.EAN);
            if (basket !== cart.items) return;
            addProduct(product, submitted);
        } catch {
            if (basket !== cart.items) return;
            feedback.show('error', `"${match.name}" could not be added`);
        }
    }

    /** Rings up one of the product (a weighed one waits for its weight). */
    function addProduct(
        product: ProductView,
        submitted: string,
        scanned = false,
    ) {
        if (cart.locked) {
            feedback.show('error', 'Wait for the sale to finish recording');
            return;
        }
        // Another weighed line went unweighed during the lookup (#547).
        if (lines.refuseWhileUnweighed()) {
            if (scanned) void selectRefusedScan(submitted);
            return;
        }
        const line = {
            product: product._id,
            EAN: product.EAN,
            name: product.name,
            unitPrice: product.price,
        };
        // A weighed item is a new line per piece, weight first (#547).
        const key = isWeighed(product.unit)
            ? cart.addWeighed({ ...line, unit: product.unit! })
            : cart.add(
                    { ...line, ...(product.unit && { unit: product.unit }) },
                    quantityScale(product.unit),
                )
              ? product._id
              : null;
        if (!key) {
            // Nothing was added: the text stays for a retry.
            feedback.show(
                'error',
                `Can't add 1x ${product.name}: a sale can't exceed ${formatCurrency(TICKET_AMOUNT_MAX)}`,
            );
            return;
        }
        lines.onAdded(key);
        stock.record(product, offline.offline);
        feedback.show('success', `Scanned: ${product.name}`);
        const from = scanSource;
        scanSource = null;
        const canRefocus =
            focusIsScanOrMatches() ||
            (from !== null && document.activeElement === from);
        resetQuery(submitted);
        if (canRefocus) void focusQuantityAfterAdd(key, from);
    }

    // ---- The focus after an add

    /**
     * Whether the focus is where an add starts: the scan box, the matches,
     * or nowhere. A field the cashier moved to during a slow lookup keeps it.
     */
    function focusIsScanOrMatches(): boolean {
        const active = document.activeElement;
        if (!active || active === document.body) return true;
        if (active === scanInput.value) return true;
        return active.closest('[role="listbox"]') !== null;
    }

    /**
     * After an add (#549, supersedes #421): the new or incremented line is
     * selected and its quantity takes the focus with the value selected, so
     * digits replace it; Enter or Escape go back to the scan box, and any
     * other printable key moves there with that key typed. Not while a modal
     * is open or the ticket is locked.
     */
    async function focusQuantityAfterAdd(key: string, from: Element | null) {
        await nextTick();
        if (anyModalOpen.value || cart.locked) return;
        if (lines.selectedLine.value !== key) return;
        const active = document.activeElement;
        // Only a focus that is gone (the match unmounted), in the empty box
        // (text typed during a slow lookup stays there) or in the quantity
        // the scan was typed in.
        const free =
            !active ||
            active === document.body ||
            !active.isConnected ||
            (active === scanInput.value && query.value === '') ||
            // A slow lookup from the quantity the scan was typed in: the
            // focus still moves; digits typed there meanwhile are committed
            // by its blur.
            (active === from &&
                [...lines.qtyEls.values()].some((el) => el === active));
        if (!free) return;
        if (lines.qtyEls.has(key)) lines.focusQuantity(key);
        else scanInput.value?.focus();
    }

    onBeforeUnmount(() => {
        cancelPendingSearch();
        search.cancel();
    });

    return {
        query,
        term,
        search,
        noMatch,
        matchesOpen,
        onBeforeInput,
        onSearchChange,
        clearQuery,
        emptyBox,
        clearMessages,
        onScanBoxSubmit,
        onQtyScan,
        onQtyLeave,
        scanCode,
        onMatchPicked,
        onMatchesSubmit,
        onMatchesScan,
        onMatchesDismissed,
        closeMatches,
    };
}
