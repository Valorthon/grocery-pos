<template>
    <!-- Any click on the page gives the focus back to the scan box (#22). -->
    <div
        class="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden bg-paper text-ink"
        @click="sticky.onPageClick"
    >
        <!-- LEFT: scan input + live ticket (+ the tender footer below lg) -->
        <div
            ref="ticketColumn"
            class="flex-1 flex flex-col min-h-0 min-w-0 overflow-hidden bg-surface"
        >
            <div class="p-4 sm:p-5 bg-surface shrink-0 border-b border-line">
                <div
                    class="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-line"
                >
                    <div>
                        <div class="flex flex-wrap items-center gap-2">
                            <span
                                v-if="shiftStore.activeShift"
                                class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-success-bg text-success-fg border border-success-border text-xs font-bold"
                            >
                                <span>Shift Active</span>
                            </span>
                            <span
                                v-else
                                class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-warning-bg text-warning-fg border border-warning-border text-xs font-bold"
                            >
                                <AlertCircle
                                    class="w-3.5 h-3.5"
                                    aria-hidden="true"
                                />
                                <span>No Active Shift</span>
                            </span>
                        </div>
                        <h1
                            class="font-display text-xl sm:text-2xl font-[800] text-ink tracking-tight mt-1"
                        >
                            Checkout Register
                        </h1>
                    </div>

                    <div class="flex flex-wrap items-center gap-2">
                        <button
                            type="button"
                            class="min-h-11 px-3 py-2 rounded-control bg-surface hover:bg-paper border border-line-strong text-ink text-xs font-bold inline-flex items-center gap-1.5 focus-ring disabled:opacity-40"
                            :disabled="
                                isTicketLocked ||
                                !cartStore.items.length ||
                                !shiftStore.activeShift
                            "
                            :aria-keyshortcuts="REGISTER_KEYS.PARK"
                            data-testid="park-ticket"
                            @click="openPark"
                        >
                            Park Ticket
                            <span class="hidden sm:inline-flex"
                                ><KeyHint>{{
                                    REGISTER_KEYS.PARK
                                }}</KeyHint></span
                            >
                        </button>
                        <button
                            type="button"
                            class="min-h-11 px-3 py-2 rounded-control bg-surface hover:bg-paper border border-line-strong text-ink text-xs font-bold inline-flex items-center gap-1.5 focus-ring disabled:opacity-40"
                            :disabled="isTicketLocked"
                            :aria-keyshortcuts="REGISTER_KEYS.PARKED"
                            data-testid="parked-tickets"
                            @click="parkedOpen = true"
                        >
                            Parked ({{ cartStore.parked.length }})
                            <span class="hidden sm:inline-flex"
                                ><KeyHint>{{
                                    REGISTER_KEYS.PARKED
                                }}</KeyHint></span
                            >
                        </button>
                        <template v-if="shiftStore.activeShift">
                            <button
                                type="button"
                                class="min-h-11 px-3 py-2 rounded-control bg-success-bg hover:bg-leaf-100 border border-success-border text-success-fg text-xs font-bold flex items-center gap-1.5 transition-colors focus-ring"
                                title="Add change when drawer coins or small bills run low"
                                :aria-keyshortcuts="REGISTER_KEYS.CASH_IN"
                                data-testid="cash-in"
                                @click="
                                    shiftStore.drawerAction =
                                        DrawerMovementType.CASH_IN
                                "
                            >
                                <ArrowDownLeft
                                    class="w-3.5 h-3.5"
                                    aria-hidden="true"
                                />
                                <span>+ Cash In</span>
                                <span class="hidden sm:inline-flex"
                                    ><KeyHint>{{
                                        REGISTER_KEYS.CASH_IN
                                    }}</KeyHint></span
                                >
                            </button>

                            <button
                                type="button"
                                class="min-h-11 px-3 py-2 rounded-control bg-warning-bg hover:bg-citrus-100 border border-warning-border text-warning-fg text-xs font-bold flex items-center gap-1.5 transition-colors focus-ring"
                                title="Drop excess cash safely to the back office safe"
                                :aria-keyshortcuts="REGISTER_KEYS.CASH_DROP"
                                data-testid="cash-drop"
                                @click="
                                    shiftStore.drawerAction =
                                        DrawerMovementType.CASH_DROP
                                "
                            >
                                <ArrowUpRight
                                    class="w-3.5 h-3.5"
                                    aria-hidden="true"
                                />
                                <span>- Cash Drop</span>
                                <span class="hidden sm:inline-flex"
                                    ><KeyHint>{{
                                        REGISTER_KEYS.CASH_DROP
                                    }}</KeyHint></span
                                >
                            </button>

                            <button
                                type="button"
                                class="min-h-11 px-3 py-2 rounded-control bg-danger-bg hover:bg-surface border border-danger-border text-danger-fg text-xs font-bold flex items-center gap-1.5 transition-colors focus-ring"
                                title="Count physical cash in drawer, generate Z-Read report"
                                :aria-keyshortcuts="REGISTER_KEYS.END_SHIFT"
                                data-testid="end-shift"
                                @click="shiftStore.shiftOutOpen = true"
                            >
                                <Calculator
                                    class="w-3.5 h-3.5"
                                    aria-hidden="true"
                                />
                                <span>End Shift</span>
                                <span class="hidden sm:inline-flex"
                                    ><KeyHint>{{
                                        REGISTER_KEYS.END_SHIFT
                                    }}</KeyHint></span
                                >
                            </button>
                        </template>
                    </div>
                </div>

                <RegisterScanBox
                    ref="scanBox"
                    v-model="searchQuery"
                    :locked="isTicketLocked"
                    :scan-feedback="scanFeedback"
                    :stock-warning="stockWarning"
                    :no-match="noMatch"
                    @submit="onScanBoxSubmit"
                    @search-change="onSearchChange"
                    @clear="clearQuery"
                />
            </div>

            <!-- Live matches, in a dialog (#572) -->
            <RegisterMatches
                ref="matchesList"
                v-model:query="searchQuery"
                :open="matchesOpen"
                :matches="search.matches.value"
                :highlighted="search.highlighted.value"
                :settled="search.settled.value"
                :error="search.error.value"
                :term="searchTerm"
                :locked="isTicketLocked"
                @select="onMatchPicked"
                @highlight="(i) => (search.highlighted.value = i)"
                @search-change="onSearchChange"
                @submit="onMatchesSubmit"
                @scan="onMatchesScan"
                @dismiss="onMatchesDismissed"
            />

            <!-- Ticket table -->
            <RegisterTicket
                :items="cartStore.items"
                :total-units="cartStore.totalUnits"
                :locked="isTicketLocked"
                :selected-line="selectedLine"
                :qty-drafts="qtyDrafts"
                :qty-errors="qtyErrors"
                :stock-hints="stockHints"
                :undo="undo"
                :bottom-space="toastRoom.clearance.value"
                :set-line-el="setLineEl"
                :set-qty-el="setQtyEl"
                @void="voidTicket"
                @select="(product) => (selectedLine = product)"
                @line-click="onLineClick"
                @move="moveSelection"
                @increment="increment"
                @decrement="decrement"
                @qty-input="onQtyInput"
                @qty-commit="commitQuantity"
                @qty-enter="onQtyEnter"
                @qty-scan="onQtyScan"
                @qty-run="burstLine = $event"
                @qty-cancel="cancelQuantity"
                @qty-leave="onQtyLeave"
                @qty-delete="onQtyDelete"
                @qty-move="onQtyMove"
                @qty-step="onQtyStep"
                @remove="removeWithTrash"
                @undo="undoRemove"
            />

            <!--
                Below lg (product decision 2026-09-25, #26): the total and
                a button that opens the tender panel as a sheet over the
                ticket. The ticket above takes the rest and scrolls.
            -->
            <div
                v-if="!isLarge"
                data-testid="tender-footer"
                class="shrink-0 border-t border-line bg-surface px-4 py-3 flex items-center justify-between gap-3 shadow-overlay"
            >
                <div class="min-w-0">
                    <p
                        class="num text-xs font-bold uppercase tracking-wider text-muted"
                    >
                        Amount Due · {{ cartStore.totalUnits }} Units
                    </p>
                    <p
                        data-testid="footer-total"
                        class="font-display num text-2xl min-[360px]:text-3xl font-[800] text-ink tracking-tight truncate"
                    >
                        {{ currency(total) }}
                    </p>
                </div>
                <button
                    type="button"
                    data-testid="open-tender"
                    aria-haspopup="dialog"
                    :aria-expanded="tender.isSheet.value"
                    aria-controls="tender-panel"
                    class="min-h-11 min-w-11 px-5 py-3 bg-citrus-500 hover:bg-citrus-400 active:bg-citrus-600 active:scale-[0.98] text-ink rounded-card font-bold text-base flex items-center justify-center gap-2 shadow-card transition-all focus-ring shrink-0"
                    @click="tender.show()"
                >
                    <CreditCard class="w-5 h-5" aria-hidden="true" />
                    <span>Tender</span>
                </button>
            </div>
        </div>

        <!--
            RIGHT: the tender panel. From lg up it sits beside the ticket
            (the teleport is off, the wrapper is display: contents). Below
            lg it lives under <body> as a sheet on the modal stack, shown
            from the footer's Tender button (#26).
        -->
        <Teleport to="body" :disabled="isLarge">
            <div
                ref="tenderRoot"
                data-testid="tender-root"
                :class="
                    isLarge
                        ? 'contents'
                        : tender.isSheet.value
                          ? 'fixed inset-0 z-50 flex flex-col justify-end bg-black/40 backdrop-blur-sm'
                          : 'hidden'
                "
                @mousedown.self="tender.hide()"
            >
                <div
                    id="tender-panel"
                    ref="tenderPanel"
                    data-testid="tender-panel"
                    :role="isLarge ? undefined : 'dialog'"
                    :aria-modal="isLarge ? undefined : 'true'"
                    :aria-label="isLarge ? undefined : 'Tender'"
                    :tabindex="isLarge ? undefined : -1"
                    class="w-full lg:w-[400px] bg-surface lg:border-l border-line flex flex-col justify-between shrink-0 shadow-xs z-30 max-h-[90vh] overflow-y-auto rounded-t-2xl lg:max-h-none lg:overflow-visible lg:rounded-none focus:outline-none focus-within:ring-2 focus-within:ring-inset focus-within:ring-leaf-400"
                    @keydown="onTenderKeydown"
                >
                    <RegisterTenderPanel
                        ref="tenderControls"
                        v-model:fixed-text="fixedText"
                        v-model:discount-reason="discountReason"
                        :is-large="isLarge"
                        :locked="isTicketLocked"
                        :offline="offline.offline"
                        :show-discount="showDiscount"
                        :discount-options="discountOptions"
                        :discount-choice="discountChoice"
                        :discount-label="discountLabel"
                        :discount-amount="discountAmount"
                        :fixed-error-shown="fixedErrorShown"
                        :needs-reason="needsReason"
                        :total-units="cartStore.totalUnits"
                        :subtotal="subtotal"
                        :total="total"
                        :can-checkout="canCheckout || !!unweighedLine"
                        @close="tender.hide()"
                        @toggle-discount="showDiscount = !showDiscount"
                        @apply-discount="applyDiscount"
                        @checkout="openCheckout"
                    />
                </div>
            </div>
        </Teleport>

        <BaseModal
            v-model="parkOpen"
            title="Park ticket"
            subtitle="Save this ticket while you serve another customer."
        >
            <label for="park-note" class="block text-sm font-bold mb-2"
                >Label or customer note (optional)</label
            >
            <input
                id="park-note"
                v-model="parkNote"
                :maxlength="PARKED_LABEL_MAX"
                class="w-full min-h-11 border border-line-strong rounded-control px-3 text-sm focus-ring"
                @keydown.enter.prevent="parkTicket"
            />
            <p
                v-if="parkError"
                role="alert"
                class="mt-3 text-sm text-danger-fg"
            >
                {{ parkError }}
            </p>
            <template #footer
                ><BaseButton variant="outline" @click="parkOpen = false"
                    >Keep Ticket</BaseButton
                ><BaseButton @click="parkTicket"
                    >Park Ticket</BaseButton
                ></template
            >
        </BaseModal>
        <ParkedTicketsDialog v-model="parkedOpen" @resumed="resetTicketUi" />

        <CheckoutModal
            v-model="isCheckoutOpen"
            :total="total"
            :initial-method="checkoutMethod"
            :cash-only="offline.offline || !offline.connected"
            :submit="submitSale"
        />

        <ConfirmDialog :request="confirmRequest" @answer="answerConfirm" />

        <ReceiptModal
            v-model="isReceiptOpen"
            :receipt="receipt"
            :notice="receiptNotice"
            @new-sale="onNewSale"
            @scan="onReceiptScan"
        />
    </div>
    <ManagerOverrideDialog
        v-model="isApprovalOpen"
        :request="approvalRequest"
        :summary="approvalSummary"
        @approved="completeApproval"
        @cancel="cancelApproval"
    />
</template>

<script setup lang="ts">
import { quantityError as quantityFieldError } from '@/utils/rules';
import {
    lowStockHint,
    formatQuantity,
    quantityInput,
    quantityScale,
    parseQuantity,
    UnitOfMeasure,
    unitOf,
} from '@grocery-pos/contracts';
import {
    computed,
    nextTick,
    onBeforeUnmount,
    onMounted,
    reactive,
    ref,
    shallowRef,
    useTemplateRef,
    watch,
    watchEffect,
} from 'vue';
import {
    AlertCircle,
    ArrowDownLeft,
    ArrowUpRight,
    Calculator,
    CreditCard,
} from '@lucide/vue';
import api from '@/axios';
import { isAxiosError } from 'axios';
import { useOfflineStore } from '@/stores/offline';
import BaseModal from '@/components/ui/BaseModal.vue';
import { anyModalOpen } from '@/components/ui/modal-stack';
import BaseButton from '@/components/ui/BaseButton.vue';
import ParkedTicketsDialog from '@/components/User/Sales/ParkedTicketsDialog.vue';
import ManagerOverrideDialog from '@/components/User/Sales/ManagerOverrideDialog.vue';
import { useManagerApproval } from '@/composables/useManagerApproval';

import {
    type CartItem,
    isWeighed,
    lineKey,
    PARKED_LABEL_MAX,
    TICKET_AMOUNT_MAX,
    useCartStore,
    weightMissing,
    weightMissingMessage,
} from '@/stores/cart';
import { useShiftStore } from '@/stores/shift';
import KeyHint from '@/components/ui/KeyHint.vue';
import { apiErrorBody, apiErrorCode } from '@/utils/api-error';
import { Color, REGISTER_TOAST_IDLE, useUIStore } from '@/stores/ui';
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue';
import CheckoutModal from '@/components/User/Sales/CheckoutModal.vue';
import ReceiptModal from '@/components/User/Sales/ReceiptModal.vue';
import RegisterScanBox from '@/components/User/Sales/RegisterScanBox.vue';
import RegisterMatches from '@/components/User/Sales/RegisterMatches.vue';
import RegisterTicket from '@/components/User/Sales/RegisterTicket.vue';
import RegisterTenderPanel from '@/components/User/Sales/RegisterTenderPanel.vue';
import {
    fixedDiscountError,
    paymentLabel,
    previewSale,
} from '@/components/User/Sales/checkout';
import { voidTicketMessage } from '@/components/User/Sales/ticket';
import {
    isRejectedSale,
    SaleNotSentError,
    saleErrorMessage,
    useSaleCheckout,
} from '@/components/User/Sales/sale-submission';
import {
    shortStockLines,
    stockWarningText,
} from '@/components/User/Sales/stock-warning';
import {
    isBarcode,
    type Match,
    useProductSearch,
} from '@/components/User/Sales/product-search';
import {
    centavosToPesoInput,
    formatCurrency,
    parsePesos,
} from '@/utils/currency';
import { toSaleTicket } from '@/utils/payloads';
import {
    isTextEntry,
    REGISTER_KEYS,
    useRegisterShortcuts,
} from '@/composables/useRegisterShortcuts';
import { useStickyFocus } from '@/composables/useStickyFocus';
import { useIsLarge } from '@/composables/useMediaQuery';
import { useTenderSheet } from '@/composables/useTenderSheet';
import { useElementBox } from '@/composables/useElementBox';
import {
    MATCHES_DELAY_MS,
    MATCHES_PREFETCH_MS,
} from '@/composables/scan-timing';
import { useToastClearance } from '@/components/User/Sales/toast-clearance';
import { useConfirm } from '@/composables/useConfirm';
import {
    DiscountType,
    type DiscountInput,
    DrawerMovementType,
    ErrorCode,
    OverrideAction,
    type PaymentRequest,
    PaymentType,
    type ProductView,
    type Receipt,
} from '@grocery-pos/contracts';

/** How long a removed line can be put back (decision 2026-09-25, #23). */
const UNDO_MS = 5000;
/** How long a scan success stays; an error stays until the next scan. */
const SUCCESS_MS = 2500;

const PRICES_CHANGED_NOTICE =
    'Prices changed since scanning; the sale summary shows the charged amounts.';

const cartStore = useCartStore();
const uiStore = useUIStore();
const shiftStore = useShiftStore();

const scanBox = useTemplateRef<{ input: HTMLInputElement | null }>('scanBox');
const scanInput = computed(() => scanBox.value?.input ?? null);
const matchesList = useTemplateRef<{
    focusOption: (index: number) => void;
    isTopmost: () => boolean;
}>('matchesList');
/** The matches dialog (#572): opened by a pause in typing, or a typed Enter. */
const matchesOpen = ref(false);
/** Side by side from lg up; below lg the tender panel is a sheet (#26). */
const isLarge = useIsLarge();
const tenderPanel = useTemplateRef<HTMLElement>('tenderPanel');
const tender = useTenderSheet(
    isLarge,
    useTemplateRef<HTMLElement>('tenderRoot'),
    tenderPanel,
);
const tenderControls = useTemplateRef<{
    discountOptionsEl: HTMLElement | null;
    fixedInput: HTMLInputElement | null;
    reasonInput: HTMLInputElement | null;
}>('tenderControls');
const reasonInput = computed(() => tenderControls.value?.reasonInput ?? null);
const fixedInput = computed(() => tenderControls.value?.fixedInput ?? null);
const discountOptionsEl = computed(
    () => tenderControls.value?.discountOptionsEl ?? null,
);
// A ticket line the cashier clicked keeps the focus, so Delete can remove
// it; a printable key typed there still goes to the scan box.
const sticky = useStickyFocus(() => scanInput.value, {
    keepOnClick: (el) => el.matches('[data-ticket-line]'),
    holdsFocus: (el) => tender.holdsFocus(el),
});
const offline = useOfflineStore();
const searchQuery = ref('');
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
    () => searchTerm.value,
);
/** What the live search looks for: the input as typed, trimmed (#550). */
const searchTerm = computed(() => searchQuery.value.trim());
const scanFeedback = ref<{ type: 'success' | 'error'; message: string } | null>(
    null,
);
/**
 * Stock the online lookup reported per product id (#422), for the
 * non-blocking warning when a line asks for more. Offline adds none.
 */
const knownStock = new Map<string, number>();
/** Each looked-up line's "Low stock at" level, for a refreshed hint (#504). */
const knownReorderLevel = new Map<string, number | undefined>();
/** The register's lookups ask for the stock hint; other callers don't. */
const STOCK_LOOKUP = { params: { withStock: true } };
const stockWarning = ref<{ product: string; message: string } | null>(null);
/** The typed text a settled live search found nothing for, shown under the box. */
const noMatch = ref<string | null>(null);
/** Low-stock hints per ticket line from the online lookup (#482). */
const stockHints = ref<Record<string, string>>({});

/** Warns (or clears the warning) for one line against its known stock. */
function checkStock(product: string) {
    // Weighed pieces are separate lines (#547): the product's total counts.
    const lines = cartStore.items.filter((i) => i.product === product);
    const item = lines[0];
    const quantity = lines.reduce((sum, i) => sum + i.quantity, 0);
    const stock = knownStock.get(product);
    const message =
        item && stock !== undefined
            ? stockWarningText(item.name, quantity, stock, item.unit)
            : null;
    if (message) stockWarning.value = { product, message };
    else if (stockWarning.value?.product === product) stockWarning.value = null;
}
// A removed line (or a cleared ticket) takes its warning with it.
watch(
    () => cartStore.items.map((i) => i.product).join(),
    () => {
        const warned = stockWarning.value?.product;
        if (warned && !cartStore.items.some((i) => i.product === warned))
            stockWarning.value = null;
        pruneStockHints();
    },
);
/**
 * Drops the hints of lines that are gone, except the one a pending Undo
 * may put back (#482 review).
 */
function pruneStockHints() {
    const kept = Object.entries(stockHints.value).filter(
        ([product]) =>
            product === undo.value?.item.product ||
            cartStore.items.some((i) => i.product === product),
    );
    if (kept.length !== Object.keys(stockHints.value).length)
        stockHints.value = Object.fromEntries(kept);
}
const isCheckoutOpen = ref(false);
const isReceiptOpen = ref(false);
const checkoutMethod = ref<PaymentType>(PaymentType.CASH);

// The server's response: the receipt and drawer read its totals, never the
// preview below.
const receipt = ref<Receipt | null>(null);
/** Shown on the receipt when the sale had already been recorded earlier. */
const receiptNotice = ref<string | null>(null);
const OFFLINE_RECEIPT_NOTICE =
    'Offline cash sale — pending server sync. Keep this terminal and its browser data until all pending sales are confirmed.';

const discountOptions = [0, 5, 10, 15, 20];

// ---- Discount: kept with the cart, so it survives leaving the page and a
// refresh (#23). A FIXED value is centavos; 0 means not typed yet.

/** The picked option: 0 (none), a percent, or FIXED. */
const discountChoice = computed<number | DiscountType.FIXED>(() => {
    const d = cartStore.discount;
    if (!d) return 0;
    return d.type === DiscountType.FIXED ? DiscountType.FIXED : d.value;
});
const showDiscount = ref(cartStore.discount !== null);
/** The typed fixed amount, in pesos. */
const fixedText = ref(
    cartStore.discount?.type === DiscountType.FIXED && cartStore.discount.value
        ? centavosToPesoInput(cartStore.discount.value)
        : '',
);
const fixedError = computed(() =>
    discountChoice.value === DiscountType.FIXED
        ? fixedDiscountError(fixedText.value, cartStore.subtotal)
        : '',
);
/**
 * The amount's inline error. An empty amount says so too (owner decision
 * 2026-12-01): otherwise Tender & Charge is disabled with no reason shown.
 */
const fixedErrorShown = computed(() =>
    fixedText.value.trim() || !fixedError.value
        ? fixedError.value
        : 'Enter the discount amount, or pick None',
);

watch(fixedText, (text) => {
    const d = cartStore.discount;
    if (d?.type !== DiscountType.FIXED) return;
    const centavos = parsePesos(text);
    cartStore.setDiscount({
        ...d,
        value: centavos !== null && centavos > 0 ? centavos : 0,
    });
});

// The discount changed outside this page (another tab, #23 review): show
// it. Typing here round-trips through the store and changes nothing.
watch(
    () => cartStore.discount,
    (d, before) => {
        if (d && !before) showDiscount.value = true;
        if (d?.type !== DiscountType.FIXED) return;
        const typed = parsePesos(fixedText.value);
        if ((typed !== null && typed > 0 ? typed : 0) !== d.value) {
            fixedText.value = d.value ? centavosToPesoInput(d.value) : '';
        }
    },
    { deep: true },
);

const discountReason = computed({
    get: () => cartStore.discount?.reason ?? '',
    set: (reason: string) => {
        const d = cartStore.discount;
        if (d) cartStore.setDiscount({ ...d, reason });
    },
});

const discountRequest = computed<DiscountInput | null>(() => {
    const d = cartStore.discount;
    return d ? { type: d.type, value: d.value, reason: d.reason.trim() } : null;
});
const discountLabel = computed(() => {
    const d = cartStore.discount;
    if (!d || d.value <= 0) return '';
    return d.type === DiscountType.PERCENT
        ? `${d.value}%`
        : formatCurrency(d.value);
});
// Preview for display and tendering only; the server computes the charge.
const preview = computed(() =>
    previewSale(cartStore.subtotal, discountRequest.value),
);
const subtotal = computed(() => preview.value.subtotal);
const discountAmount = computed(() => preview.value.discountAmount);
const total = computed(() => preview.value.total);
const needsReason = computed(
    () => discountRequest.value !== null && !discountRequest.value.reason,
);

// ---- Ticket lines (#23)

/** The selected line's key (`lineKey`): scanned last, or clicked. */
const selectedLine = ref<string | null>(null);
/** Quantities being typed, by line key, until they are committed. */
const qtyDrafts = reactive<Record<string, string>>({});
const lineEls = new Map<string, HTMLElement>();
const qtyEls = new Map<string, HTMLInputElement>();

/** The ticket line with this key (`lineKey`). */
function lineOf(key: string): CartItem | undefined {
    return cartStore.items.find((i) => lineKey(i) === key);
}

/** The first weighed line still without its weight (#547). */
const unweighedLine = computed(() => cartStore.items.find(weightMissing));

/** Why a typed quantity is refused (`@IsInt() @Min(1)`), or ''. */
function quantityError(product: string, text: string): string {
    const item = lineOf(product);
    if (!item) return '';
    // An empty weight is "Enter weight" on the line, not an error (#547).
    if (weightMissing(item) && text.trim() === '') return '';
    const error = quantityFieldError(text, item.unit);
    if (error) return error;
    const value = parseQuantity(text, item.unit)!;
    // A line gone (e.g. removed in another tab) has nothing to check.
    if (!item) return '';
    const max = cartStore.maxQuantity(product, item.unitPrice);
    return value > max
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

const canCheckout = computed(
    () =>
        cartStore.items.length > 0 &&
        !unweighedLine.value &&
        !needsReason.value &&
        !fixedError.value &&
        Object.keys(qtyErrors.value).length === 0 &&
        preview.value.isChargeable,
);

function setLineEl(product: string, el: HTMLElement | null) {
    if (el) lineEls.set(product, el);
    else lineEls.delete(product);
}

function setQtyEl(product: string, el: HTMLInputElement | null) {
    if (el) qtyEls.set(product, el);
    else qtyEls.delete(product);
}

function onLineClick(product: string, event: MouseEvent) {
    selectedLine.value = product;
    // A click on the row itself (not its buttons or quantity) takes the
    // focus, so Delete removes it.
    const target = event.target as HTMLElement | null;
    if (!target?.closest('button, input')) {
        lineEls.get(product)?.focus({ preventScroll: true });
    }
}

function moveSelection(delta: number) {
    const items = cartStore.items;
    if (!items.length) return;
    const at = items.findIndex((i) => lineKey(i) === selectedLine.value);
    const next = Math.min(Math.max(at + delta, 0), items.length - 1);
    selectedLine.value = lineKey(items[next]);
    lineEls.get(lineKey(items[next]))?.focus({ preventScroll: true });
    revealLine(lineKey(items[next]));
}

/**
 * Keeps a focused line clear of the toasts (#559): the ticket's
 * scroll-padding-bottom makes `nearest` stop above them.
 */
function revealLine(product: string) {
    lineEls.get(product)?.scrollIntoView?.({ block: 'nearest' });
}

// A toast stack that grows over a focused row: scroll it clear again.
const toastRoom = useToastClearance(
    () => document.querySelector<HTMLElement>('[data-testid="ticket-scroll"]'),
    () => {
        const row =
            document.activeElement?.closest<HTMLElement>('[data-ticket-line]');
        const key = row?.dataset.product;
        if (key) revealLine(key);
    },
    () => cartStore.items.length > 0,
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
    cartStore.setQuantity(product, parseQuantity(text, item?.unit)!);
    delete qtyDrafts[product];
    if (item) checkStock(item.product);
    return true;
}

/** Whether this line still waits for its weight (#547). */
function stillUnweighed(key: string): boolean {
    const item = lineOf(key);
    return !!item && weightMissing(item);
}

function onQtyEnter(product: string) {
    // Enter is refused while the weight is empty (#547).
    if (commitQuantity(product) && !stillUnweighed(product))
        scanInput.value?.focus();
}

/**
 * A scanner burst while a quantity had the focus (#323): the typed
 * quantity is committed (a refused one keeps its error and the line its
 * last quantity), then the code goes through the scan box's own flow.
 */
function onQtyScan(product: string, code: string) {
    commitQuantity(product);
    // No next item before this one's weight (#547): the code is dropped
    // and the focus stays in the weight field.
    const unweighed = lineOf(product);
    if (unweighed && weightMissing(unweighed)) {
        showWeightMissing(unweighed);
        return;
    }
    searchQuery.value = code;
    void onScanSubmit(qtyEls.get(product) ?? null, true);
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

/**
 * Escape (#549): the typed quantity is dropped and the focus goes to the
 * scan box (before #549 it went to the line).
 */
function cancelQuantity(product: string) {
    discardQuantity(product);
    scanInput.value?.focus();
}

/**
 * A letter, `*` or other non-digit key in a quantity (#549): the
 * quantity is left as it was and the key goes to the scan box, so the
 * next search just works.
 */
async function onQtyLeave(product: string, key: string) {
    discardQuantity(product);
    searchQuery.value += key;
    const box = scanInput.value;
    box?.focus();
    await nextTick();
    const end = box?.value.length ?? 0;
    box?.setSelectionRange(end, end);
}

/** Delete in a quantity (#549): removes the line, with the usual Undo. */
function onQtyDelete(product: string) {
    removeLine(product, true);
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
 * ↑/↓ in a quantity: the typed value is committed first, as Enter does
 * (owner decision 2026-12-01); a refused one keeps its error and the
 * focus, and a line still waiting for its weight blocks the move (#547).
 * No wrap: the arrows stay inside the ticket.
 */
function onQtyMove(product: string, delta: number) {
    if (!commitQuantity(product)) return;
    const waiting = lineOf(product);
    if (waiting && weightMissing(waiting)) {
        showWeightMissing(waiting);
        return;
    }
    const items = cartStore.items;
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
    cartStore.setQuantity(product, quantity);
    checkStock(item.product);
    const qty = qtyEls.get(product);
    if (qty) {
        qty.value = quantityInput(quantity, item.unit);
        qty.select();
    }
}

/**
 * F4 (owner decision 2026-12-01): the top line's quantity. A quantity
 * being typed in is committed first (#323 review); a refused one keeps
 * the focus.
 */
function focusLineQuantity() {
    const items = cartStore.items;
    if (!items.length || isTicketLocked.value) return;
    const active = document.activeElement as HTMLElement | null;
    const typing =
        active?.dataset.testid === 'line-quantity'
            ? active.dataset.product
            : undefined;
    if (typing && !commitQuantity(typing)) return;
    focusQuantity(lineKey(items[0]));
}

function increment(item: CartItem) {
    const key = lineKey(item);
    selectedLine.value = key;
    delete qtyDrafts[key];
    cartStore.setQuantity(key, item.quantity + quantityScale(item.unit));
    checkStock(item.product);
}

function decrement(item: CartItem) {
    const key = lineKey(item);
    selectedLine.value = key;
    delete qtyDrafts[key];
    if (item.quantity <= quantityScale(item.unit)) removeLine(key, true);
    else cartStore.setQuantity(key, item.quantity - quantityScale(item.unit));
    checkStock(item.product);
}

// ---- Line removal with Undo (decision 2026-09-25, #23)

const undo = shallowRef<{ item: CartItem; index: number } | null>(null);
let undoTimer: ReturnType<typeof setTimeout> | undefined;

function dismissUndo() {
    if (undoTimer) clearTimeout(undoTimer);
    undoTimer = undefined;
    undo.value = null;
}

/**
 * The trash and minus buttons (#460, #471): like any click on the ticket, the scan box
 * takes the focus back afterwards (#421), not the next line.
 */
function removeWithTrash(product: string) {
    removeLine(product, true);
}

/** Removes a line at once; it can be put back for UNDO_MS. */
function removeLine(product: string, toScanBox = false) {
    if (cartStore.locked) return;
    const hadFocus = lineEls.get(product)?.contains(document.activeElement);
    const removed = cartStore.remove(product);
    if (!removed) return;
    delete qtyDrafts[product];

    dismissUndo();
    undo.value = removed;
    undoTimer = setTimeout(() => {
        dismissUndo();
        pruneStockHints();
    }, UNDO_MS);

    // The selection moves to the line that took its place (or the one
    // before), so Delete can go on removing.
    const items = cartStore.items;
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
 * What Delete removes (#23, #85): the line the focus is on (the line or
 * one of its buttons, not its quantity field), or, from the empty scan
 * box, the highlighted line (the one just scanned, `selectedLine`), else
 * the last line. Nothing from the discount, the Qty picker, nowhere, a
 * scan box with text (Delete edits it) or the tender sheet.
 */
function deleteTarget(): string | null {
    // The sheet's focus trap keeps the focus out of the ticket anyway.
    if (cartStore.locked || tender.isTop()) return null;
    const active = document.activeElement;
    if (active && active === scanInput.value) {
        if (searchQuery.value !== '') return null;
        // What is highlighted is what goes: every scan selects its line,
        // a repeat scan too (it merges in place). New lines are appended,
        // so the last one is the fallback.
        const items = cartStore.items;
        const selected = items.find((i) => lineKey(i) === selectedLine.value);
        const target = selected ?? items[items.length - 1];
        return target ? lineKey(target) : null;
    }
    if (isTextEntry(active)) return null;
    // The line the focus is on, which focusing it also selected.
    return (
        active?.closest<HTMLElement>('[data-ticket-line]')?.dataset.product ??
        null
    );
}

function removeSelected() {
    const product = deleteTarget();
    if (product) removeLine(product);
}

/** "2x MILK", or "0.450 kg RICE" for a weighed line (#547). */
function removedText(item: CartItem): string {
    return isWeighed(item.unit)
        ? `${formatQuantity(item.quantity, item.unit)} ${item.name}`
        : `${item.quantity}x ${item.name}`;
}

function undoRemove() {
    const removed = undo.value;
    dismissUndo();
    if (!removed) return;
    if (cartStore.restore(removed.item, removed.index)) {
        selectedLine.value = lineKey(removed.item);
    } else if (!lineOf(lineKey(removed.item))) {
        uiStore.queueMessage(
            Color.ERROR,
            `Couldn't put back ${removedText(removed.item)}: a sale can't exceed ${formatCurrency(TICKET_AMOUNT_MAX)}.`,
        );
    }
    scanInput.value?.focus();
}

/**
 * Lines can go without this page removing them: another tab's sale, void
 * or edit (#23 review). What the page kept for them goes too: a typed
 * quantity (it would hold the charge with no field to show why), the
 * selection and a pending Undo.
 */
watch(
    () => cartStore.items.map(lineKey),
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
// ---- Toasts keep clear of the register (#85): centred on the ticket
// column (it moves with the sidebar), at the top while the tender sheet is
// open (its Tender & Charge is at the bottom), and above the Undo bar.

const ticketColumn = useElementBox(useTemplateRef<HTMLElement>('ticketColumn'));
watchEffect(() => {
    uiStore.registerToast = {
        sheetOpen: tender.isSheet.value,
        undoShown: undo.value !== null,
        column: ticketColumn.value,
    };
});
onBeforeUnmount(() => {
    uiStore.registerToast = { ...REGISTER_TOAST_IDLE };
});

// Another tab replaced the basket: an Undo from before would put a line
// back into a ticket it no longer belongs to.
watch(() => cartStore.remoteChanges, dismissUndo);

// ---- Scanning

let searchTimer: ReturnType<typeof setTimeout> | undefined;
let matchesGateTimer: ReturnType<typeof setTimeout> | undefined;
let feedbackTimer: ReturnType<typeof setTimeout> | undefined;

function currency(value: number): string {
    return formatCurrency(value);
}

function showFeedback(type: 'success' | 'error', message: string) {
    weightRefusalLine.value = null;
    scanFeedback.value = { type, message };
    if (feedbackTimer) clearTimeout(feedbackTimer);
    feedbackTimer = undefined;
    if (type === 'success') {
        feedbackTimer = setTimeout(() => {
            scanFeedback.value = null;
        }, SUCCESS_MS);
    }
}

/** The weighed line a "Enter the weight" refusal names (#641). */
const weightRefusalLine = ref<string | null>(null);

/** Refuses for a line still waiting for its weight (#547). */
function showWeightMissing(item: CartItem) {
    showFeedback('error', weightMissingMessage(item));
    weightRefusalLine.value = lineKey(item);
}

// The refusal goes once its line is weighed or removed (#641).
watch(
    () => {
        const key = weightRefusalLine.value;
        if (key === null || !scanFeedback.value) return false;
        const item = cartStore.items.find((i) => lineKey(i) === key);
        return !item || !weightMissing(item);
    },
    (resolved) => {
        // Only the refusal: a #422 stock warning from the weight stays.
        if (!resolved) return;
        if (feedbackTimer) clearTimeout(feedbackTimer);
        feedbackTimer = undefined;
        scanFeedback.value = null;
        weightRefusalLine.value = null;
    },
);

/** A new scan starts: the last one's message goes. */
function clearFeedback() {
    weightRefusalLine.value = null;
    if (feedbackTimer) clearTimeout(feedbackTimer);
    feedbackTimer = undefined;
    scanFeedback.value = null;
    stockWarning.value = null;
}

function cancelPendingSearch() {
    noMatch.value = null;
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = undefined;
    if (matchesGateTimer) clearTimeout(matchesGateTimer);
    matchesGateTimer = undefined;
}

/**
 * Clears the input after an item is added, but only if it still holds the
 * text that was submitted: a scanner can start the next barcode while this
 * lookup is in flight, and those digits must survive. The submitted text
 * is cleared as a whole.
 */
function resetQuery(submitted: string) {
    if (searchQuery.value !== submitted) return;
    cancelPendingSearch();
    search.reset();
    searchQuery.value = '';
    // Nothing left to pick from (#572).
    matchesOpen.value = false;
}

/**
 * A match clicked, or Enter/Space on the focused one (#322): the dialog
 * closes (#572) and, once it is off the modal stack and the focus is back
 * in the empty scan box, the new line's quantity takes it (#549).
 */
async function onMatchPicked(match: Match) {
    await closeMatches();
    scanInput.value?.focus();
    void selectMatch(match, 1);
}

/**
 * Whether the matches dialog may open now (#572): the cashier is typing
 * in the scan box, with no other dialog or the tender sheet on top and no
 * checkout running.
 */
function canOpenMatches(typing = true): boolean {
    return (
        !matchesOpen.value &&
        !isTicketLocked.value &&
        !anyModalOpen.value &&
        // A pause in typing counts only while the box has the focus.
        (!typing || document.activeElement === scanInput.value)
    );
}

/**
 * Closes the matches dialog and empties the scan box (owner decision
 * 2026-12-01): the text is never carried back. Resolves once the dialog
 * is off the modal stack.
 */
async function closeMatches() {
    if (!matchesOpen.value) return;
    matchesOpen.value = false;
    cancelPendingSearch();
    search.reset();
    searchQuery.value = '';
    await nextTick();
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
    const term = searchTerm.value;
    if (!term) return;
    let found: readonly Match[] | null = search.matches.value;
    if (!search.settled.value) {
        cancelPendingSearch();
        found = await search.search(term);
        if (searchTerm.value !== term || !matchesOpen.value) return;
    }
    if (!found || found.length === 0) return;
    if (found.length === 1) await onMatchPicked(found[0]);
    else matchesList.value?.focusOption(0);
}

/** A scanner burst in the dialog's field: closed, then a normal scan. */
async function onMatchesScan(code: string) {
    await closeMatches();
    searchQuery.value = code;
    scanInput.value?.focus();
    void onScanSubmit(null, true);
}

/** A register key over the dialog (F2, F4, F8, F9, Alt): it closes first. */
async function closeMatchesFirst() {
    if (matchesOpen.value) await closeMatches();
}

function clearQuery() {
    cancelPendingSearch();
    search.reset();
    searchQuery.value = '';
    scanInput.value?.focus();
}

function onSearchChange() {
    cancelPendingSearch();
    // A highlight picked for the previous text must not ride along to Enter.
    search.highlighted.value = -1;
    const term = searchTerm.value;
    if (!term) {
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
        if (!gatePassed || !found || searchTerm.value !== term) return;
        if (!canOpenMatches()) return;
        if (found.length > 0) matchesOpen.value = true;
        else noMatch.value = term;
    };
    searchTimer = setTimeout(() => {
        searchTimer = undefined;
        void search.search(term).then((result) => {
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
 * Nothing happens while the ticket is locked for checkout.
 */
/** The quantity field a burst scan came from, which may give the focus up. */
let scanSource: Element | null = null;

/**
 * A weighed line without its weight holds the next scan or pick (#547):
 * nothing is added, the message names it and its weight field takes the
 * focus. True when refused.
 */
function refuseWhileUnweighed(): boolean {
    const item = unweighedLine.value;
    if (!item) return false;
    showWeightMissing(item);
    const key = lineKey(item);
    selectedLine.value = key;
    const qty = qtyEls.get(key);
    qty?.focus();
    return true;
}

/**
 * A scanner burst after typed text (#576): only the burst's barcode is
 * scanned; the text before it is dropped.
 */
function onScanBoxSubmit(scanned: boolean, code: string | null) {
    if (scanned && code && searchQuery.value.trim() !== code) {
        cancelPendingSearch();
        searchQuery.value = code;
    }
    void onScanSubmit(null, scanned);
}

async function onScanSubmit(source: Element | null = null, scanned = false) {
    scanSource = source;
    if (cartStore.locked) return;
    const submitted = searchQuery.value;
    if (submitted.trim() && refuseWhileUnweighed()) return;
    // A `*` is ordinary text: there is no `N*` multiplier (#550).
    const qty = 1;
    const query = submitted.trim();
    if (!query) return;
    clearFeedback();

    const picked = search.highlightedMatch();
    if (picked) {
        await selectMatch(picked, qty, submitted);
        return;
    }

    const barcode = isBarcode(query);
    cancelPendingSearch();
    if (barcode) {
        const outcome = await lookUpBarcode(query, qty, submitted, scanned);
        if (outcome !== 'missing') return;
        // Retyped while the lookup ran: the live search for the new text
        // must not be cancelled by a search for the old one.
        if (searchTerm.value !== query) return;
    }

    const found = await search.search(query);
    // The input changed, was cleared, or a newer search (a second Enter)
    // took over: that one reports instead.
    if (searchTerm.value !== query || !search.settled.value) return;
    // Superseded (null without an error): the newer search reports.
    if (found === null && !search.error.value) return;

    if (found === null) {
        showFeedback(
            'error',
            `Couldn't search products: ${search.error.value}`,
        );
    } else if (found.length === 0) {
        showFeedback(
            'error',
            barcode
                ? `Barcode "${query}" not found`
                : `No item matching "${query}"`,
        );
        if (scanned) selectScannedMiss(submitted);
    } else if (found.length === 1 && !/^\d+$/.test(query)) {
        await selectMatch(found[0], qty, submitted);
    } else if (!scanned && canOpenMatches(false)) {
        // A typed Enter: pick from the dialog (#572).
        matchesOpen.value = true;
    } else {
        const count =
            found.length === 1
                ? '1 item matches'
                : `${found.length} items match`;
        showFeedback(
            'error',
            `${count} "${query}": type more of the name or code`,
        );
    }
}

/**
 * A scanned code that missed (#545): the whole text is selected, so the
 * next scan or keystroke replaces it. A typed one stays as typed.
 */
function selectScannedMiss(submitted: string) {
    if (searchQuery.value !== submitted) return;
    const el = scanInput.value;
    if (!el || el.disabled) return;
    el.focus();
    el.select();
}

/**
 * The exact lookup of a barcode-shaped input: `added` when it was found
 * (and handed to `addProduct`), `missing` on PRODUCT_NOT_FOUND so the
 * caller searches instead, `failed` (reported here) on any other error.
 */
async function lookUpBarcode(
    EAN: string,
    qty: number,
    submitted: string,
    scanned = false,
): Promise<'added' | 'missing' | 'failed'> {
    const basket = cartStore.items;
    try {
        const res = offline.offline
            ? { data: await offline.product(EAN) }
            : await api.get<ProductView>(
                  `/products/${encodeURIComponent(EAN)}`,
                  STOCK_LOOKUP,
              );
        if (basket !== cartStore.items) return 'failed';
        addProduct(res.data, qty, submitted);
        return 'added';
    } catch (error) {
        if (basket !== cartStore.items) return 'failed';
        if (isAxiosError(error) && !error.response) {
            offline.setConnection(false);
            try {
                const product = await offline.product(EAN);
                if (basket === cartStore.items) {
                    addProduct(product, qty, submitted);
                    return 'added';
                }
            } catch {
                /* No cached match; keep the ticket and explain below. */
            }
        }
        if (apiErrorCode(error) === ErrorCode.PRODUCT_NOT_FOUND) {
            return 'missing';
        }
        showFeedback('error', 'Could not look up that code');
        if (scanned) selectScannedMiss(submitted);
        return 'failed';
    }
}

async function selectMatch(
    match: Match,
    qty: number,
    submitted = searchQuery.value,
) {
    if (cartStore.locked || refuseWhileUnweighed()) return;
    const basket = cartStore.items;
    clearFeedback();
    try {
        const res = offline.offline
            ? { data: await offline.product(match.EAN) }
            : await api.get<ProductView>(
                  `/products/${encodeURIComponent(match.EAN)}`,
                  STOCK_LOOKUP,
              );
        if (basket !== cartStore.items) return;
        addProduct(res.data, qty, submitted);
    } catch {
        if (basket !== cartStore.items) return;
        showFeedback('error', `"${match.name}" could not be added`);
    }
}

function addProduct(product: ProductView, quantity: number, submitted: string) {
    if (cartStore.locked) {
        showFeedback('error', 'Wait for the sale to finish recording');
        return;
    }
    // Another weighed line went unweighed during the lookup (#547).
    if (refuseWhileUnweighed()) return;
    const line = {
        product: product._id,
        EAN: product.EAN,
        name: product.name,
        unitPrice: product.price,
    };
    // A weighed item is a new line per piece, weight first (#547).
    const key = isWeighed(product.unit)
        ? cartStore.addWeighed({ ...line, unit: product.unit! })
        : cartStore.add(
                { ...line, ...(product.unit && { unit: product.unit }) },
                quantity * quantityScale(product.unit),
            )
          ? product._id
          : null;
    if (!key) {
        // Nothing was added: the text stays for a retry.
        showFeedback(
            'error',
            `Can't add ${quantity}x ${product.name}: a sale can't exceed ${formatCurrency(TICKET_AMOUNT_MAX)}`,
        );
        return;
    }
    // Rung up again: the removed line is not put back on top of it.
    if (undo.value && lineKey(undo.value.item) === key) dismissUndo();
    selectedLine.value = key;
    if (!offline.offline && product.stock !== undefined) {
        knownStock.set(product._id, product.stock);
        knownReorderLevel.set(product._id, product.reorderLevel);
    } else knownStock.delete(product._id);
    const hints = { ...stockHints.value };
    const hint = offline.offline ? null : lowStockHint(product);
    if (hint) hints[product._id] = hint;
    else delete hints[product._id];
    stockHints.value = hints;
    checkStock(product._id);
    showFeedback(
        'success',
        `Scanned: ${quantity > 1 ? `${quantity}x ` : ''}${product.name}`,
    );
    const from = scanSource;
    scanSource = null;
    const canRefocus =
        focusIsScanOrMatches() ||
        (from !== null && document.activeElement === from);
    resetQuery(submitted);
    if (canRefocus) void focusQuantityAfterAdd(key, from);
}

function qtyFields(): Element[] {
    return [...qtyEls.values()];
}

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
async function focusQuantityAfterAdd(product: string, from: Element | null) {
    await nextTick();
    if (anyModalOpen.value || isTicketLocked.value) return;
    if (selectedLine.value !== product) return;
    const active = document.activeElement;
    // Only a focus that is gone (the match unmounted), in the empty box
    // (text typed during a slow lookup stays there) or in the quantity
    // the scan was typed in.
    const free =
        !active ||
        active === document.body ||
        !active.isConnected ||
        (active === scanInput.value && searchQuery.value === '') ||
        // A slow lookup from the quantity the scan was typed in: the
        // focus still moves; digits typed there meanwhile are committed
        // by its blur.
        (active === from && qtyFields().includes(active));
    if (!free) return;
    const qty = qtyEls.get(product);
    if (!qty) {
        scanInput.value?.focus();
        return;
    }
    qty.focus();
    qty.select();
    revealLine(product);
}

// ---- Discount actions

/** Resets the discount's on-page state; the cart holds the discount. */
function resetDiscountUi() {
    fixedText.value = '';
    showDiscount.value = false;
}

function applyDiscount(choice: number | DiscountType.FIXED) {
    if (cartStore.locked) return;
    if (choice === 0) {
        cartStore.setDiscount(null);
        resetDiscountUi();
        return;
    }
    const reason = cartStore.discount?.reason ?? '';
    if (choice === DiscountType.FIXED) {
        const centavos = parsePesos(fixedText.value);
        cartStore.setDiscount({
            type: DiscountType.FIXED,
            value: centavos !== null && centavos > 0 ? centavos : 0,
            reason,
        });
        void focusField(fixedInput);
        return;
    }
    cartStore.setDiscount({
        type: DiscountType.PERCENT,
        value: choice,
        reason,
    });
    // The reason is required: take the cashier straight to it.
    if (!reason.trim()) void focusField(reasonInput);
}

async function focusField(field: { value: HTMLInputElement | null }) {
    await nextTick();
    field.value?.focus();
}

// ---- Parked tickets (#35)
const parkOpen = ref(false);
const parkedOpen = ref(false);
const parkNote = ref('');
const parkError = ref('');
function openPark() {
    if (cartStore.locked || !shiftStore.activeShift) return;
    if (!Object.keys(qtyDrafts).map(commitQuantity).every(Boolean)) return;
    // A line without its weight can't be parked (#547).
    if (refuseWhileUnweighed()) return;
    parkNote.value = '';
    parkError.value = '';
    parkOpen.value = true;
}
function resetTicketUi() {
    cancelPendingSearch();
    clearFeedback();
    dismissUndo();
    selectedLine.value = null;
    resetDiscountUi();
    for (const id of Object.keys(qtyDrafts)) delete qtyDrafts[id];
    searchQuery.value = '';
    search.reset();
}
function parkTicket() {
    if (!shiftStore.activeShift) return;
    try {
        cartStore.park(parkNote.value, shiftStore.activeShift._id);
        parkOpen.value = false;
        resetTicketUi();
        uiStore.queueMessage(
            Color.SUCCESS,
            'Ticket parked. You can start the next sale.',
        );
    } catch (err) {
        parkError.value =
            err instanceof Error ? err.message : 'Could not park this ticket.';
    }
}

// ---- Void Ticket (decision 2026-09-25, #23: it asks first)

const {
    request: confirmRequest,
    confirm,
    answer: answerConfirm,
} = useConfirm();

async function voidTicket() {
    if (cartStore.locked || !cartStore.items.length) return;
    const ok = await confirm({
        title: 'Void Ticket',
        message: voidTicketMessage(
            cartStore.items.length,
            cartStore.totalUnits,
        ),
        confirmLabel: 'Void Ticket',
        cancelLabel: 'Keep Ticket',
        danger: true,
    });
    if (!ok || cartStore.locked) return;
    cartStore.clear();
    resetDiscountUi();
    dismissUndo();
    // No refusal from before the sale outlives it (#641).
    clearFeedback();
    for (const product of Object.keys(qtyDrafts)) delete qtyDrafts[product];
    selectedLine.value = null;
    // An identical next ticket must not replay a sale this one may have
    // recorded before its response was lost.
    checkout.discardKey();
}

// ---- Checkout

function openCheckout(method: PaymentType = PaymentType.CASH) {
    if (
        offline.offline &&
        (method !== PaymentType.CASH || discountRequest.value)
    ) {
        showFeedback(
            'error',
            'Offline sales allow cash only and no discounts. Remove the discount or reconnect.',
        );
        return;
    }
    // A quantity still being typed (F9 from its field) counts first; the
    // checkout must tender the ticket as it will be sent.
    const typing = Object.keys(qtyDrafts);
    if (!typing.map(commitQuantity).every(Boolean)) return;
    // The backstop (#547): no charge while a line has no weight; the
    // sheet (below lg) closes so its weight field can take the focus.
    if (unweighedLine.value) {
        void backToTicket().then(refuseWhileUnweighed);
        return;
    }
    if (!canCheckout.value) return;
    checkoutMethod.value = method;
    isCheckoutOpen.value = true;
}

const {
    isApprovalOpen,
    approvalRequest,
    approvalSummary,
    requestApproval,
    completeApproval,
    cancelApproval,
} = useManagerApproval();

const checkout = useSaleCheckout({
    cart: cartStore,
    ticket: () => toSaleTicket(cartStore.items, discountRequest.value),
    post: async (body) => {
        if (offline.offline) return offline.queue(body, cartStore.items);
        try {
            return (await api.post<Receipt>('/sales', body)).data;
        } catch (error) {
            if (apiErrorCode(error) !== ErrorCode.OVERRIDE_REQUIRED)
                throw error;
        }
        const token = await requestApproval(
            {
                action: OverrideAction.DISCOUNT,
                context: {
                    sale: body,
                    expectedSubtotal: cartStore.subtotal,
                },
            },
            `Approve discount of ${currency(discountAmount.value)} on subtotal ${currency(cartStore.subtotal)}. Reason: ${body.discount?.reason ?? ''}`,
        );
        if (!token)
            throw new SaleNotSentError(
                'Manager approval cancelled. Nothing was charged.',
            );
        return (
            await api.post<Receipt>('/sales', body, {
                headers: { 'X-Manager-Approval': token },
            })
        ).data;
    },
    // Saved with the basket (#23 review): a retry after a refresh or crash
    // mid-sale reuses the key, so the server replays the recorded sale.
    attemptStore: {
        get: () => cartStore.attempt,
        set: (attempt) => cartStore.setAttempt(attempt),
        latest: () => cartStore.storedAttempt(),
    },
});

/** True while `POST /sales` is in flight: the ticket cannot be edited. */
const isTicketLocked = computed(() => cartStore.locked);
// The no-match note goes once the ticket locks or a modal opens (#576).
watch([isTicketLocked, anyModalOpen], ([locked, modal]) => {
    if (locked || modal) noMatch.value = null;
});

// Nothing on the ticket may be undone or typed over once it is being sold.
watch(isTicketLocked, (locked) => {
    if (locked) dismissUndo();
});

/**
 * Called by the checkout modal, which stays open until this settles. A
 * rejection carries the message the modal shows inline.
 */
async function submitSale(payment: PaymentRequest) {
    // What the cashier tendered against, priced when the items were scanned.
    const previewTotal = total.value;
    if (
        offline.offline &&
        cartStore.attempt &&
        !(await offline.hasQueued(cartStore.attempt.idempotencyKey))
    )
        throw new Error(
            'This ticket may already be recorded online. Reconnect and retry it before using offline cash.',
        );
    const outcome = await checkout.submit(payment).catch(explainFailure);
    receipt.value = outcome.receipt;
    receiptNotice.value = offline.offline
        ? OFFLINE_RECEIPT_NOTICE
        : outcome.alreadyRecorded
          ? `This sale was already recorded with its original payment (${paymentLabel(outcome.receipt.paymentType)}). Settle change from this sale summary, not the amount just entered.`
          : outcome.receipt.totalAmount !== previewTotal
            ? PRICES_CHANGED_NOTICE
            : null;
    resetDiscountUi();
    dismissUndo();
    for (const product of Object.keys(qtyDrafts)) delete qtyDrafts[product];
    selectedLine.value = null;
    // The ticket is sold: back to it (an empty one) under the receipt.
    tender.hide();
    isReceiptOpen.value = true;
}

/** Rejects with the cashier-facing reason a sale failed. */
async function explainFailure(error: unknown): Promise<never> {
    let message = saleErrorMessage(error);
    // No open shift on the server (e.g. an admin force-closed it): nothing
    // was recorded. Drop the local shift; the layout then sends the
    // cashier to open a new one, with the ticket kept in the cart.
    // Open on another terminal (#509): nothing was recorded either. The
    // layout moves the cashier to the dashboard notice; the ticket is kept.
    if (
        apiErrorCode(error) === ErrorCode.SHIFT_NOT_OPEN ||
        apiErrorCode(error) === ErrorCode.SHIFT_OTHER_TERMINAL
    ) {
        shiftStore.onShiftRefusal(error);
        throw new Error(message);
    }
    // A 400 means nothing was recorded. The usual cause is a price that
    // changed since the item was scanned, so the preview total the tenders
    // were built from is stale: refresh it for the retry.
    if (isRejectedSale(error)) {
        applyShortStock(error);
        if (await refreshCartPrices())
            message += ' Prices have changed and the total is updated.';
    }
    throw new Error(message);
}

/**
 * An insufficient-stock refusal names each short product's current
 * sellable stock: the ticket's hints and warning follow it (#504).
 */
function applyShortStock(error: unknown) {
    const lines = shortStockLines(apiErrorBody(error) ?? undefined);
    if (!lines.length) return;
    const hints = { ...stockHints.value };
    for (const line of lines) {
        const item = cartStore.items.find((i) => i.product === line.product);
        if (!item) continue;
        knownStock.set(line.product, line.available);
        checkStock(line.product);
        // Without a looked-up level (e.g. a line restored from storage)
        // only "Out of stock" is certain; never the default level.
        const known = knownReorderLevel.has(line.product);
        if (!known && line.available > 0) continue;
        const hint = lowStockHint({
            stock: line.available,
            unit: item.unit,
            reorderLevel: knownReorderLevel.get(line.product),
        });
        if (hint) hints[line.product] = hint;
        else delete hints[line.product];
    }
    stockHints.value = hints;
}

/** Re-reads each cart line's price; true if any changed. */
async function refreshCartPrices(): Promise<boolean> {
    try {
        const products = await Promise.all(
            cartStore.items.map(
                async (item) =>
                    (
                        await api.get<ProductView>(
                            `/products/${encodeURIComponent(item.EAN)}`,
                        )
                    ).data,
            ),
        );
        const changed = products.some(
            (p) =>
                cartStore.items.find((item) => item.product === p._id)
                    ?.unitPrice !== p.price,
        );
        cartStore.setUnitPrices(new Map(products.map((p) => [p._id, p.price])));
        return changed;
    } catch {
        return false;
    }
}

// The offline notice goes once this sale, seen queued, is no longer
// queued: it synced (#641).
let offlineReceiptSeenQueued = false;
watch(
    () => {
        if (receiptNotice.value !== OFFLINE_RECEIPT_NOTICE || !receipt.value)
            return null;
        const id = receipt.value._id;
        return offline.pending.some((p) => p.receipt._id === id);
    },
    (queued) => {
        if (queued === null) offlineReceiptSeenQueued = false;
        else if (queued) offlineReceiptSeenQueued = true;
        else if (offlineReceiptSeenQueued) {
            offlineReceiptSeenQueued = false;
            receiptNotice.value = null;
        }
    },
);

function onNewSale() {
    isReceiptOpen.value = false;
    receipt.value = null;
    receiptNotice.value = null;
    scanInput.value?.focus();
}

/** The discount toggle, choices, amount or reason. */
function inDiscount(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return (
        target.getAttribute('aria-controls') === 'discount-options' ||
        !!discountOptionsEl.value?.contains(target) ||
        target === fixedInput.value ||
        target === reasonInput.value
    );
}

/**
 * Escape in the discount (owner decision 2026-12-01): the discount is
 * dropped (as None: amount and reason cleared) and the focus goes back to
 * the scan box, closing the tender sheet below lg.
 */
async function cancelDiscount() {
    applyDiscount(0);
    await backToTicket();
    scanInput.value?.focus();
}

/** The discount grid's columns (RegisterTenderPanel's `grid-cols-3`). */
const DISCOUNT_COLUMNS = 3;

/** The enabled discount choices, in order. */
function discountChoices(): HTMLElement[] {
    return [
        ...(discountOptionsEl.value?.querySelectorAll<HTMLElement>(
            'button:not([disabled])',
        ) ?? []),
    ];
}

/** The tender panel's enabled controls, in order (↑/↓). */
function tenderFocusables(): HTMLElement[] {
    return [
        ...(tenderPanel.value?.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled])',
        ) ?? []),
    ];
}

/**
 * ↑/↓ inside the tender panel (owner decision 2026-12-01): the previous
 * or next control, no wrap; they never leave the panel. ←/→ move through
 * the discount choices.
 */
function onTenderKeydown(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
        return;
    if (event.defaultPrevented || event.isComposing) return;
    if (event.key === 'Escape' && inDiscount(event.target)) {
        // Before the modal stack (it skips a prevented Escape).
        event.preventDefault();
        void cancelDiscount();
        return;
    }
    // ←/→ step through the discount choices (no wrap); Enter/Space apply.
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const options = discountChoices();
        const at = options.indexOf(document.activeElement as HTMLElement);
        if (at < 0) return;
        event.preventDefault();
        options[at + (event.key === 'ArrowLeft' ? -1 : 1)]?.focus();
        return;
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    const up = event.key === 'ArrowUp';
    const controls = tenderFocusables();
    const at = controls.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    event.preventDefault();
    // In the discount grid ↑/↓ go up or down a row; off its top or bottom
    // row, to the control before or after the grid.
    const options = discountChoices();
    const inGrid = options.indexOf(controls[at]);
    if (inGrid >= 0) {
        const row = options[inGrid + (up ? -1 : 1) * DISCOUNT_COLUMNS];
        if (row) return row.focus();
        const edge = up ? options[0] : options[options.length - 1];
        controls[controls.indexOf(edge) + (up ? -1 : 1)]?.focus();
        return;
    }
    controls[at + (up ? -1 : 1)]?.focus();
}

/**
 * The ticket is behind the tender sheet (below lg, #26): close it first,
 * so the focus can go to the scan box or a line.
 */
async function backToTicket() {
    await closeMatchesFirst();
    if (!tender.isSheet.value) return;
    tender.hide();
    await nextTick();
}

/**
 * The register's keys (issues #22, #23). Off while a modal is open; the
 * checkout answers Enter and Escape itself. Delete removes the line the
 * focus is on (the line or one of its buttons), or the highlighted line
 * from the empty scan box (#85); in any field with text it edits the
 * text. A held Delete removes one line (its repeats are ignored).
 *
 * Below lg (#26) they also work while the tender sheet is on top (not
 * under a dialog): F2 and F4 close it and go to the ticket; F8 and F9
 * open it first when it is closed, then do what they do at lg (F9 then
 * opens the checkout over it). Delete does nothing in the sheet: no line
 * has the focus there.
 */
useRegisterShortcuts(
    {
        [REGISTER_KEYS.SCAN]: async () => {
            await backToTicket();
            scanInput.value?.focus();
            scanInput.value?.select();
        },
        [REGISTER_KEYS.DISCOUNT]: async () => {
            await closeMatchesFirst();
            await tender.show();
            showDiscount.value = true;
            await nextTick();
            const options = [
                ...(discountOptionsEl.value?.querySelectorAll('button') ?? []),
            ];
            (
                options.find(
                    (b) => b.getAttribute('aria-pressed') === 'true',
                ) ?? options[0]
            )?.focus();
        },
        [REGISTER_KEYS.CHARGE]: async () => {
            await closeMatchesFirst();
            // A weight still being typed counts first (#547 review): once
            // committed, the line is weighed and the normal path runs.
            if (
                !isTicketLocked.value &&
                !Object.keys(qtyDrafts).map(commitQuantity).every(Boolean)
            )
                return;
            if (unweighedLine.value && !isTicketLocked.value) {
                openCheckout();
            } else if (canCheckout.value && !isTicketLocked.value) {
                await tender.show();
                openCheckout();
            } else if (needsReason.value) {
                await tender.show();
                void focusField(reasonInput);
            }
        },
        [REGISTER_KEYS.LINE_QUANTITY]: async () => {
            await backToTicket();
            focusLineQuantity();
        },
        // Alt + letter (#556): each only where its button would work; over
        // the tender sheet (below lg) it closes the sheet first, as F2/F4.
        [REGISTER_KEYS.PARK]: {
            run: async () => {
                await backToTicket();
                openPark();
            },
            when: () =>
                !isTicketLocked.value &&
                cartStore.items.length > 0 &&
                !!shiftStore.activeShift,
        },
        [REGISTER_KEYS.PARKED]: {
            run: async () => {
                await backToTicket();
                parkedOpen.value = true;
            },
            when: () => !isTicketLocked.value,
        },
        [REGISTER_KEYS.VOID]: {
            run: async () => {
                await backToTicket();
                void voidTicket();
            },
            when: () => !isTicketLocked.value && cartStore.items.length > 0,
        },
        [REGISTER_KEYS.UNDO]: {
            run: async () => {
                await backToTicket();
                undoRemove();
            },
            when: () => !isTicketLocked.value && undo.value !== null,
        },
        [REGISTER_KEYS.CASH_IN]: {
            run: async () => {
                await backToTicket();
                shiftStore.drawerAction = DrawerMovementType.CASH_IN;
            },
            when: () => !!shiftStore.activeShift,
        },
        [REGISTER_KEYS.CASH_DROP]: {
            run: async () => {
                await backToTicket();
                shiftStore.drawerAction = DrawerMovementType.CASH_DROP;
            },
            when: () => !!shiftStore.activeShift,
        },
        [REGISTER_KEYS.END_SHIFT]: {
            run: async () => {
                await backToTicket();
                shiftStore.shiftOutOpen = true;
            },
            when: () => !!shiftStore.activeShift,
        },
        [REGISTER_KEYS.REMOVE_LINE]: {
            run: removeSelected,
            // The scan box is a text field; deleteTarget decides. Not
            // mid-IME composition (the box reads empty then), and a held
            // key removes one line, not the ticket (#85).
            whileTyping: true,
            once: true,
            when: (event) => !event.isComposing && deleteTarget() !== null,
        },
    },
    {
        activeWhile: () =>
            tender.isTop() || (matchesList.value?.isTopmost() ?? false),
    },
);

/**
 * A scan typed while the receipt was up (issue #22): the receipt closes,
 * the next sale starts, and the code goes through the scan box's own flow
 * as if it had been scanned there.
 */
function onReceiptScan(code: string) {
    onNewSale();
    searchQuery.value = code;
    void onScanSubmit(null, true);
}

onMounted(() => {
    scanInput.value?.focus();
});

// The layout's Alt keys (Alt+M, Alt+K) work over the register's own
// overlays and close them first (#572).
uiStore.registerOverlay = {
    isTop: () => tender.isTop() || (matchesList.value?.isTopmost() ?? false),
    close: async () => {
        await closeMatchesFirst();
        if (tender.isTop()) await backToTicket();
    },
};
onBeforeUnmount(() => {
    uiStore.registerOverlay = null;
});

onBeforeUnmount(() => {
    cancelPendingSearch();
    search.cancel();
    if (feedbackTimer) clearTimeout(feedbackTimer);
    dismissUndo();
});
</script>
