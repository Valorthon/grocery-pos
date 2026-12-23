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
            <div
                class="px-4 py-2 sm:p-5 bg-surface shrink-0 border-b border-line"
            >
                <div
                    class="flex sm:flex-wrap items-center justify-between gap-3 pb-2 sm:pb-3.5 border-b border-line"
                >
                    <div class="min-w-0">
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
                            <!-- Seen without opening the menu (#702). -->
                            <span
                                class="sm:hidden num px-2.5 py-0.5 rounded-full bg-paper text-ink border border-line text-xs font-bold"
                                data-testid="parked-count"
                            >
                                {{ parkedLabel }}
                            </span>
                            <!--
                                The customer display (#603). It takes no
                                room of its own, so it never costs the
                                ticket a row (#710): a 44px target around a
                                small icon, its extra height in negative
                                margins, and no wider with the badge than
                                the title below. None on a phone, which has
                                no second screen.
                            -->
                            <button
                                v-if="customerDisplaySupported()"
                                type="button"
                                class="hidden sm:inline-flex relative -my-3 -ml-2 h-11 w-11 items-center justify-center text-ink outline-none group"
                                aria-label="Open customer display"
                                title="Open customer display: show the sale to the customer on a second screen"
                                data-testid="customer-display"
                                @click="showCustomerDisplay"
                            >
                                <span
                                    class="inline-flex h-7 w-7 items-center justify-center rounded-control border border-line-strong bg-surface transition-colors group-hover:bg-paper group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-leaf-500"
                                >
                                    <MonitorUp
                                        class="w-4 h-4"
                                        aria-hidden="true"
                                    />
                                </span>
                            </button>
                        </div>
                        <h1
                            class="font-display text-xl sm:text-2xl font-[800] text-ink tracking-tight sm:mt-1"
                        >
                            Checkout Register
                        </h1>
                    </div>

                    <RegisterActions :actions="actions" />
                </div>

                <RegisterScanBox
                    ref="scanBox"
                    v-model="scan.query.value"
                    :locked="isTicketLocked"
                    :scan-feedback="feedback.current.value"
                    :stock-warning="stock.warning.value"
                    :no-match="scan.noMatch.value"
                    @submit="scan.onScanBoxSubmit"
                    @before-input="scan.onBeforeInput"
                    @search-change="scan.onSearchChange"
                    @clear="scan.clearQuery"
                />
            </div>

            <!-- Live matches, in a dialog (#572) -->
            <RegisterMatches
                ref="matchesList"
                v-model:query="scan.query.value"
                :open="scan.matchesOpen.value"
                :matches="scan.search.matches.value"
                :highlighted="scan.search.highlighted.value"
                :settled="scan.search.settled.value"
                :error="scan.search.error.value"
                :term="scan.term.value"
                :locked="isTicketLocked"
                @select="scan.onMatchPicked"
                @highlight="(i) => (scan.search.highlighted.value = i)"
                @search-change="scan.onSearchChange"
                @submit="scan.onMatchesSubmit"
                @scan="scan.onMatchesScan"
                @dismiss="scan.onMatchesDismissed"
            />

            <!-- Ticket table -->
            <RegisterTicket
                :items="cartStore.items"
                :total-units="cartStore.totalUnits"
                :locked="isTicketLocked"
                :selected-line="lines.selectedLine.value"
                :qty-drafts="lines.qtyDrafts"
                :qty-errors="lines.qtyErrors.value"
                :stock-hints="stock.hints.value"
                :undo="lines.undo.value"
                :bottom-space="toastRoom.clearance.value"
                :set-line-el="lines.setLineEl"
                :set-qty-el="lines.setQtyEl"
                @void="voidTicket"
                @select="(product) => (lines.selectedLine.value = product)"
                @line-click="lines.onLineClick"
                @move="lines.moveSelection"
                @increment="lines.increment"
                @decrement="lines.decrement"
                @qty-input="lines.onQtyInput"
                @qty-commit="lines.commitQuantity"
                @qty-enter="lines.onQtyEnter"
                @qty-scan="scan.onQtyScan"
                @qty-run="lines.burstLine.value = $event"
                @qty-cancel="lines.cancelQuantity"
                @qty-leave="scan.onQtyLeave"
                @qty-delete="lines.removeToScanBox"
                @qty-move="lines.onQtyMove"
                @qty-step="lines.onQtyStep"
                @remove="lines.removeToScanBox"
                @undo="lines.undoRemove"
            />

            <!--
                Below lg (product decision 2026-09-25, #26): the total and
                a button that opens the tender panel as a sheet over the
                ticket. The ticket above takes the rest and scrolls.
            -->
            <div
                v-if="!isLarge"
                data-testid="tender-footer"
                class="shrink-0 border-t border-line bg-surface px-3 py-2 sm:px-4 sm:py-3 flex items-center justify-between gap-2 sm:gap-3 shadow-overlay"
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
                        {{ formatCurrency(amounts.total) }}
                    </p>
                </div>
                <button
                    type="button"
                    data-testid="open-tender"
                    aria-haspopup="dialog"
                    :aria-expanded="tender.isSheet.value"
                    aria-controls="tender-panel"
                    class="min-h-11 min-w-11 px-3 sm:px-5 py-3 bg-citrus-500 hover:bg-citrus-400 active:bg-citrus-600 active:scale-[0.98] text-ink rounded-card font-bold text-base flex items-center justify-center gap-2 shadow-card transition-all focus-ring shrink-0"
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
                          ? [
                                'fixed inset-0 z-50 bg-black/40 backdrop-blur-sm',
                                sheetArea
                                    ? 'grid grid-cols-1 content-start'
                                    : 'flex flex-col justify-end',
                            ]
                          : 'hidden'
                "
                :style="sheetArea ? visibleAreaRows(sheetArea) : undefined"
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
                    class="w-full lg:w-[400px] bg-surface lg:border-l border-line flex flex-col justify-between shrink-0 shadow-xs z-30 overflow-y-auto rounded-t-2xl lg:max-h-none lg:overflow-visible lg:rounded-none focus:outline-none focus-within:ring-2 focus-within:ring-inset focus-within:ring-leaf-400"
                    :class="
                        sheetArea
                            ? 'row-start-2 self-end max-h-full overscroll-contain'
                            : 'max-h-[90dvh]'
                    "
                    @keydown="onTenderKeydown"
                >
                    <RegisterTenderPanel
                        ref="tenderControls"
                        v-model:fixed-text="discount.fixedText.value"
                        v-model:discount-reason="discount.reason.value"
                        :is-large="isLarge"
                        :locked="isTicketLocked"
                        :offline="offline.offline"
                        :show-discount="discount.shown.value"
                        :discount-options="discountOptions"
                        :discount-choice="discount.choice.value"
                        :discount-label="discount.label.value"
                        :discount-amount="amounts.discountAmount"
                        :fixed-error-shown="discount.fixedErrorShown.value"
                        :needs-reason="discount.needsReason.value"
                        :total-units="cartStore.totalUnits"
                        :subtotal="preview.subtotal"
                        :total="amounts.total"
                        :can-checkout="
                            canCheckout || !!lines.unweighedLine.value
                        "
                        @close="tender.hide()"
                        @toggle-discount="
                            discount.shown.value = !discount.shown.value
                        "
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
            :total="amounts.total"
            :initial-method="checkoutMethod"
            :cash-only="offline.offline || !offline.connected"
            :blocked="checkoutBlocked"
            :may-replay="checkout.mayReplay()"
            :submit="checkout.submitSale"
            @gcash-due="gcashDue = $event"
        />

        <ConfirmDialog :request="confirmRequest" @answer="answerConfirm" />

        <ReceiptModal
            v-model="checkout.isReceiptOpen.value"
            :receipt="checkout.receipt.value"
            :notice="checkout.receiptNotice.value"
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
import {
    computed,
    nextTick,
    onBeforeUnmount,
    onMounted,
    ref,
    useTemplateRef,
    watchEffect,
} from 'vue';
import {
    AlertCircle,
    ArrowDownLeft,
    ArrowUpRight,
    Calculator,
    CreditCard,
    MonitorUp,
} from '@lucide/vue';
import { useOfflineStore } from '@/stores/offline';
import BaseModal from '@/components/ui/BaseModal.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import ParkedTicketsDialog from '@/components/User/Sales/ParkedTicketsDialog.vue';
import ManagerOverrideDialog from '@/components/User/Sales/ManagerOverrideDialog.vue';
import {
    lineKey,
    PARKED_LABEL_MAX,
    TICKET_AMOUNT_MAX,
    useCartStore,
    weightMissingMessage,
} from '@/stores/cart';
import { useShiftStore } from '@/stores/shift';
import { Color, REGISTER_TOAST_IDLE, useUIStore } from '@/stores/ui';
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue';
import CheckoutModal from '@/components/User/Sales/CheckoutModal.vue';
import ReceiptModal from '@/components/User/Sales/ReceiptModal.vue';
import RegisterActions from '@/components/User/Sales/RegisterActions.vue';
import type { RegisterAction } from '@/components/User/Sales/register-actions';
import RegisterScanBox from '@/components/User/Sales/RegisterScanBox.vue';
import RegisterMatches from '@/components/User/Sales/RegisterMatches.vue';
import RegisterTicket from '@/components/User/Sales/RegisterTicket.vue';
import RegisterTenderPanel from '@/components/User/Sales/RegisterTenderPanel.vue';
import { voidTicketMessage } from '@/components/User/Sales/ticket';
import { useRegisterCheckout } from '@/components/User/Sales/register-checkout';
import { useRegisterDiscount } from '@/components/User/Sales/register-discount';
import { useRegisterScan } from '@/components/User/Sales/register-scan';
import { useScanFeedback } from '@/components/User/Sales/scan-feedback';
import { useStockHints } from '@/components/User/Sales/stock-hints';
import { useTicketLines } from '@/components/User/Sales/ticket-lines';
import { customerDisplaySupported } from '@/customer-display/channel';
import {
    DISPLAY_OPENING_TEXT,
    openCustomerDisplay,
} from '@/customer-display/open-window';
import { useDisplayPublisher } from '@/customer-display/useDisplayPublisher';
import { useSettingsStore } from '@/stores/settings';
import { formatCurrency } from '@/utils/currency';
import {
    isTextEntry,
    REGISTER_KEYS,
    type Shortcut,
    useRegisterShortcuts,
} from '@/composables/useRegisterShortcuts';
import { useStickyFocus } from '@/composables/useStickyFocus';
import { useIsLarge } from '@/composables/useMediaQuery';
import { useTenderSheet } from '@/composables/useTenderSheet';
import { useVisibleArea, visibleAreaRows } from '@/composables/useVisibleArea';
import { useElementBox } from '@/composables/useElementBox';
import { useToastClearance } from '@/components/User/Sales/toast-clearance';
import { useConfirm } from '@/composables/useConfirm';
import {
    type DiscountType,
    DrawerMovementType,
    PaymentType,
} from '@grocery-pos/contracts';

const cartStore = useCartStore();
const uiStore = useUIStore();
const shiftStore = useShiftStore();

const scanBox = useTemplateRef<{ input: HTMLInputElement | null }>('scanBox');
const scanInput = computed(() => scanBox.value?.input ?? null);
const matchesList = useTemplateRef<{
    focusOption: (index: number) => void;
    isTopmost: () => boolean;
}>('matchesList');
/** Side by side from lg up; below lg the tender panel is a sheet (#26). */
const isLarge = useIsLarge();
const tenderPanel = useTemplateRef<HTMLElement>('tenderPanel');
const tenderRoot = useTemplateRef<HTMLElement>('tenderRoot');
const tender = useTenderSheet(isLarge, tenderRoot, tenderPanel);
/** Over an on-screen keyboard the sheet sits just above it (#721). */
const visibleSheetArea = useVisibleArea(
    () => tender.isSheet.value,
    () => tenderRoot.value,
    () => tenderPanel.value,
);
const sheetArea = computed(() =>
    tender.isSheet.value ? visibleSheetArea.value : null,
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
    // The open Actions menu's button too, or opening it would close it (#702).
    keepOnClick: (el) =>
        el.matches(
            '[data-ticket-line], [data-testid="register-actions"][aria-expanded="true"]',
        ),
    // A scan with the menu open must not press its items (#702).
    leaveOnTyping: (el) => el.matches('[data-register-action]'),
    holdsFocus: (el) => tender.holdsFocus(el),
});
const offline = useOfflineStore();

// ---- The register's workflows (#596). The ticket's lines, the scan box and
// the checkout each keep their own state; this page wires them to the
// panels, the keys and each other.

const stock = useStockHints();
const feedback = useScanFeedback();
const discount = useRegisterDiscount();
// For display and tendering only; the server computes the charge.
const { preview, amounts } = discount;
const lines = useTicketLines({ scanInput, stock, feedback });
const scan = useRegisterScan({
    scanInput,
    focusMatch: (index) => matchesList.value?.focusOption(index),
    lines,
    stock,
    feedback,
});
const checkout = useRegisterCheckout({
    discount,
    stock,
    onSold: () => {
        resetTicketEdits();
        // The ticket is sold: back to it (an empty one) under the receipt.
        tender.hide();
    },
});
const {
    isApprovalOpen,
    approvalRequest,
    approvalSummary,
    completeApproval,
    cancelApproval,
} = checkout.approval;

/** True while `POST /sales` is in flight: the ticket cannot be edited. */
const isTicketLocked = computed(() => cartStore.locked);

/**
 * What every ended ticket (sold, voided or parked) leaves on the page: the
 * discount's fields, the typed quantities, the selection and the Undo.
 */
function resetTicketEdits() {
    discount.reset();
    lines.reset();
}

const isCheckoutOpen = ref(false);
const checkoutMethod = ref<PaymentType>(PaymentType.CASH);

const discountOptions = [0, 5, 10, 15, 20];

const canCheckout = computed(
    () =>
        cartStore.items.length > 0 &&
        !lines.unweighedLine.value &&
        !discount.needsReason.value &&
        !discount.fixedError.value &&
        Object.keys(lines.qtyErrors.value).length === 0 &&
        preview.value.isChargeable,
);

/**
 * Why the ticket behind the open checkout dialog can't be charged any more:
 * a refusal re-read its prices, or another tab changed it (#710). The panel
 * says so too, but the dialog covers it. Offline sales keep their own checks.
 */
const checkoutBlocked = computed(() => {
    if (!isCheckoutOpen.value || offline.offline) return null;
    if (!cartStore.items.length)
        return 'This ticket is empty now. If another tab sold it, it is in Sales History. Close this.';
    if (lines.unweighedLine.value)
        return `${weightMissingMessage(lines.unweighedLine.value)}. Close this to weigh it.`;
    if (cartStore.subtotal > TICKET_AMOUNT_MAX)
        return `A sale can't exceed ${formatCurrency(TICKET_AMOUNT_MAX)}. Close this and remove some items.`;
    return discount.refusal.value;
});

// A toast stack that grows over a focused row: scroll it clear again.
const toastRoom = useToastClearance(
    () => document.querySelector<HTMLElement>('[data-testid="ticket-scroll"]'),
    () => {
        const row =
            document.activeElement?.closest<HTMLElement>('[data-ticket-line]');
        const key = row?.dataset.product;
        if (key) lines.revealLine(key);
    },
    () => cartStore.items.length > 0,
);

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
        if (scan.query.value !== '') return null;
        // What is highlighted is what goes: every scan selects its line,
        // a repeat scan too (it merges in place). New lines are appended,
        // so the last one is the fallback.
        const items = cartStore.items;
        const selected = items.find(
            (i) => lineKey(i) === lines.selectedLine.value,
        );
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
    if (product) lines.removeLine(product);
}

// ---- Toasts keep clear of the register (#85): centred on the ticket
// column (it moves with the sidebar), at the top while the tender sheet is
// open (its Tender & Charge is at the bottom), and above the Undo bar.

const ticketColumn = useElementBox(useTemplateRef<HTMLElement>('ticketColumn'));
watchEffect(() => {
    uiStore.registerToast = {
        sheetOpen: tender.isSheet.value,
        undoShown: lines.undo.value !== null,
        column: ticketColumn.value,
    };
});
onBeforeUnmount(() => {
    uiStore.registerToast = { ...REGISTER_TOAST_IDLE };
});

// ---- Discount actions

function applyDiscount(choice: number | DiscountType.FIXED) {
    const next = discount.apply(choice);
    if (next === 'amount') void focusField(fixedInput);
    if (next === 'reason') void focusField(reasonInput);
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
    if (!lines.commitAll()) return;
    // A line without its weight can't be parked (#547).
    if (lines.refuseWhileUnweighed()) return;
    parkNote.value = '';
    parkError.value = '';
    parkOpen.value = true;
}
/** Parked or resumed: the scan box and its messages start over too. */
function resetTicketUi() {
    resetTicketEdits();
    scan.clearMessages();
    scan.emptyBox();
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

// ---- The occasional actions: buttons, or the phone's menu (#702), and keys

const parkedLabel = computed(() => `Parked (${cartStore.parked.length})`);

const actions = computed<RegisterAction[]>(() => [
    {
        id: 'park-ticket',
        label: 'Park Ticket',
        shortcut: REGISTER_KEYS.PARK,
        tone: 'plain',
        disabled:
            isTicketLocked.value ||
            !cartStore.items.length ||
            !shiftStore.activeShift,
        run: openPark,
    },
    {
        id: 'parked-tickets',
        label: parkedLabel.value,
        shortcut: REGISTER_KEYS.PARKED,
        tone: 'plain',
        disabled: isTicketLocked.value,
        run: () => (parkedOpen.value = true),
    },
    ...(shiftStore.activeShift ? shiftActions : []),
]);

const shiftActions: RegisterAction[] = [
    {
        id: 'cash-in',
        label: '+ Cash In',
        shortcut: REGISTER_KEYS.CASH_IN,
        title: 'Add change when drawer coins or small bills run low',
        icon: ArrowDownLeft,
        tone: 'success',
        run: () => (shiftStore.drawerAction = DrawerMovementType.CASH_IN),
    },
    {
        id: 'cash-drop',
        label: '- Cash Drop',
        shortcut: REGISTER_KEYS.CASH_DROP,
        title: 'Drop excess cash safely to the back office safe',
        icon: ArrowUpRight,
        tone: 'warning',
        run: () => (shiftStore.drawerAction = DrawerMovementType.CASH_DROP),
    },
    {
        id: 'end-shift',
        label: 'End Shift',
        shortcut: REGISTER_KEYS.END_SHIFT,
        title: 'Count physical cash in drawer, generate Z-Read report',
        icon: Calculator,
        tone: 'danger',
        run: () => (shiftStore.shiftOutOpen = true),
    },
];

// ---- The customer's screen (#603): it follows this page, never the reverse

/** Centavos the customer is asked to pay by GCash, while it is picked. */
const gcashDue = ref<number | null>(null);
const settings = useSettingsStore();
const customerDisplay = useDisplayPublisher(() => ({
    items: cartStore.items,
    amounts: amounts.value,
    receipt: checkout.receipt.value,
    // Never asked to pay again for a sale that may be recorded (#709).
    gcashDue: checkout.mayBeRecorded() ? null : gcashDue.value,
    storeName: settings.settings.storeName,
    cashier:
        shiftStore.activeShift && !shiftStore.otherTerminalNotice
            ? cartStore.owner
            : null,
}));

let openingDisplay = false;
async function showCustomerDisplay() {
    // Still looking for the open one, or Chrome is asking for permission.
    if (openingDisplay) return;
    openingDisplay = true;
    const opening = await openCustomerDisplay(
        customerDisplay.findDisplay,
    ).catch(() => 'blocked' as const);
    openingDisplay = false;
    uiStore.queueMessage(
        opening === 'blocked' ? Color.ERROR : Color.INFO,
        DISPLAY_OPENING_TEXT[opening],
        opening === 'blocked' ? {} : { durationMs: 8000 },
    );
    // Ready for the next scan once this window is back in front; Chrome
    // leaves the new one there and lets no page change that by itself.
    sticky.refocus();
}

/** An action's Alt key: only while its button or menu item would work. */
function actionShortcut(id: RegisterAction['id']): Shortcut {
    const find = () => actions.value.find((a) => a.id === id);
    return {
        run: async () => {
            await backToTicket();
            find()?.run();
        },
        when: () => {
            const action = find();
            return !!action && !action.disabled;
        },
    };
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
    resetTicketEdits();
    // No refusal from before the sale outlives it (#641); text in the scan
    // box stays.
    scan.clearMessages();
    // An identical next ticket must not replay a sale this one may have
    // recorded before its response was lost.
    checkout.discardKey();
}

// ---- Checkout

function openCheckout(method: PaymentType = PaymentType.CASH) {
    if (
        offline.offline &&
        (method !== PaymentType.CASH || discount.request.value)
    ) {
        feedback.show(
            'error',
            'Offline sales allow cash only and no discounts. Remove the discount or reconnect.',
        );
        return;
    }
    // A quantity still being typed (F9 from its field) counts first; the
    // checkout must tender the ticket as it will be sent.
    if (!lines.commitAll()) return;
    // The backstop (#547): no charge while a line has no weight; the
    // sheet (below lg) closes so its weight field can take the focus.
    if (lines.unweighedLine.value) {
        void backToTicket().then(lines.refuseWhileUnweighed);
        return;
    }
    if (!canCheckout.value) return;
    checkoutMethod.value = method;
    isCheckoutOpen.value = true;
}

function onNewSale() {
    checkout.closeReceipt();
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
    await scan.closeMatches();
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
            await scan.closeMatches();
            await tender.show();
            discount.shown.value = true;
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
            await scan.closeMatches();
            // A weight still being typed counts first (#547 review): once
            // committed, the line is weighed and the normal path runs.
            if (!isTicketLocked.value && !lines.commitAll()) return;
            if (lines.unweighedLine.value && !isTicketLocked.value) {
                openCheckout();
            } else if (canCheckout.value && !isTicketLocked.value) {
                await tender.show();
                openCheckout();
            } else if (discount.needsReason.value) {
                await tender.show();
                void focusField(reasonInput);
            }
        },
        [REGISTER_KEYS.LINE_QUANTITY]: async () => {
            await backToTicket();
            lines.focusTopQuantity();
        },
        // Alt + letter (#556): each only where its button would work; over
        // the tender sheet (below lg) it closes the sheet first, as F2/F4.
        [REGISTER_KEYS.PARK]: actionShortcut('park-ticket'),
        [REGISTER_KEYS.PARKED]: actionShortcut('parked-tickets'),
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
                lines.undoRemove();
            },
            when: () => !isTicketLocked.value && lines.undo.value !== null,
        },
        [REGISTER_KEYS.CASH_IN]: actionShortcut('cash-in'),
        [REGISTER_KEYS.CASH_DROP]: actionShortcut('cash-drop'),
        [REGISTER_KEYS.END_SHIFT]: actionShortcut('end-shift'),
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
    scan.scanCode(code);
}

onMounted(() => {
    scanInput.value?.focus();
});

// The layout's Alt keys (Alt+M, Alt+K) work over the register's own
// overlays and close them first (#572).
uiStore.registerOverlay = {
    isTop: () => tender.isTop() || (matchesList.value?.isTopmost() ?? false),
    close: async () => {
        await scan.closeMatches();
        if (tender.isTop()) await backToTicket();
    },
};
onBeforeUnmount(() => {
    uiStore.registerOverlay = null;
});
</script>
