<template>
    <!--
        The dialog itself takes the focus (issue #22). Enter is Next Sale
        (#640, owner decision 2026-12-08), except within ENTER_GUARD_MS of
        opening, so a double Enter on checkout or a scanner's trailing
        Enter keeps the change due on screen. A scan typed here starts the
        next sale, and the arrow keys scroll the summary (see onKeydown).
    -->
    <BaseModal
        ref="modal"
        v-model="model"
        max-width="28rem"
        scrollable
        initial-focus="dialog"
    >
        <template #header>
            <span v-if="review" class="text-xs font-bold text-ink"
                >Sale summary</span
            >
            <div v-else class="flex items-center gap-2 text-success-fg">
                <CheckCircle2 class="w-4 h-4 text-success-fg" />
                <span class="text-xs font-bold">Transaction Complete</span>
            </div>
        </template>

        <div
            v-if="notice"
            role="status"
            class="mx-4 sm:mx-5 mt-4 p-3 rounded-control border border-warning-border bg-warning-bg text-xs font-semibold text-warning-fg"
            data-testid="receipt-notice"
        >
            {{ notice }}
        </div>
        <div
            ref="paperBox"
            class="p-4 sm:p-5 overflow-y-auto bg-paper num text-xs text-ink drop-shadow-sm"
        >
            <div
                class="receipt-paper max-w-xs mx-auto bg-surface px-5 py-7 space-y-4"
                data-testid="receipt-paper"
            >
                <div class="text-center space-y-1">
                    <div
                        class="w-8 h-8 rounded-control bg-leaf-800 text-white font-bold text-sm flex items-center justify-center mx-auto"
                    >
                        {{ identity.storeName.charAt(0) || 'G' }}
                    </div>
                    <h3
                        class="font-bold text-sm tracking-widest text-ink uppercase"
                    >
                        {{ identity.storeName }}
                    </h3>
                    <p v-if="identity.branchName">{{ identity.branchName }}</p>
                    <p v-if="identity.address">{{ identity.address }}</p>
                    <p v-if="identity.contactNumber">
                        {{ identity.contactNumber }}
                    </p>
                    <p v-if="identity.tin">TIN {{ identity.tin }}</p>
                </div>

                <div
                    class="border-t border-dashed border-line-strong pt-3 text-xs space-y-1 text-muted"
                >
                    <div class="flex justify-between gap-2">
                        <time
                            :datetime="receipt?.createdAt"
                            data-testid="receipt-date"
                            >{{ formattedDate }}</time
                        >
                        <span data-testid="receipt-terminal">{{
                            identity.terminalLabel
                        }}</span>
                    </div>
                    <div class="flex justify-between gap-2">
                        <span>Cashier: {{ receipt?.cashierName }}</span>
                        <span
                            class="font-bold text-ink"
                            data-testid="receipt-sale-number"
                            >Sale #{{ number }}</span
                        >
                    </div>
                    <div
                        class="text-xs text-muted break-all text-right"
                        data-testid="receipt-sale-id"
                    >
                        ID {{ receipt?._id }}
                    </div>
                    <div
                        v-if="offlineNumber"
                        class="text-right"
                        data-testid="receipt-offline-number"
                    >
                        Offline #{{ offlineNumber }}
                    </div>
                </div>

                <div
                    class="border-t border-dashed border-line-strong pt-3 space-y-2"
                >
                    <div
                        class="flex justify-between font-bold text-xs text-muted uppercase border-b border-line pb-1"
                    >
                        <span>Item</span>
                        <span>Total</span>
                    </div>
                    <div
                        v-for="(item, idx) in receipt?.items ?? []"
                        :key="idx"
                        class="flex justify-between text-xs items-start"
                    >
                        <div class="pr-2">
                            <p class="font-bold text-ink">
                                {{ item.productName }}
                            </p>
                            <p class="text-xs text-muted">
                                {{
                                    item.unit
                                        ? formatQuantity(
                                              item.quantity,
                                              item.unit,
                                          )
                                        : item.quantity
                                }}
                                x
                                {{
                                    currency(
                                        item.unitPrice ??
                                            item.amount / item.quantity,
                                    )
                                }}{{
                                    item.unit ? `/${unitLabel(item.unit)}` : ''
                                }}
                            </p>
                        </div>
                        <span class="font-bold text-ink">{{
                            currency(item.amount)
                        }}</span>
                    </div>
                </div>

                <div
                    class="border-t border-dashed border-line-strong pt-3 space-y-1 text-xs"
                >
                    <div class="flex justify-between text-muted">
                        <span
                            >Subtotal ({{ countOf(itemCount, 'Item') }}):</span
                        >
                        <span class="font-bold text-ink">{{
                            currency(receipt?.subtotal ?? 0)
                        }}</span>
                    </div>
                    <template v-if="receipt?.discount">
                        <div
                            class="flex justify-between text-success-fg font-bold"
                        >
                            <span>Discount ({{ discountLabel }}):</span>
                            <span
                                >-{{ currency(receipt.discount.amount) }}</span
                            >
                        </div>
                        <div class="text-xs text-muted">
                            Reason: {{ receipt.discount.reason }}
                        </div>
                    </template>
                    <div
                        class="flex justify-between text-sm font-bold text-ink pt-2 border-t border-line"
                    >
                        <span>TOTAL:</span>
                        <span class="text-base font-bold">{{
                            currency(receipt?.totalAmount ?? 0)
                        }}</span>
                    </div>
                </div>

                <div
                    class="border-t border-dashed border-line-strong pt-3 space-y-1.5 text-xs text-muted"
                >
                    <div class="flex justify-between">
                        <span>Payment Method:</span>
                        <span class="font-bold text-ink">{{
                            methodLabel
                        }}</span>
                    </div>

                    <div
                        v-for="tender in receipt?.tenders ?? []"
                        :key="tender.type"
                        class="flex justify-between text-ink font-semibold"
                    >
                        <span>{{ tenderLabel(tender.type) }}:</span>
                        <span>{{ currency(tender.amount) }}</span>
                    </div>
                    <div
                        v-if="receipt && hasCashTender(receipt)"
                        class="flex justify-between text-success-fg font-bold"
                        data-testid="receipt-change"
                    >
                        <span>Change:</span>
                        <span>{{ currency(receipt.changeGiven) }}</span>
                    </div>
                    <div
                        v-if="receipt?.referenceNumber"
                        class="flex justify-between"
                    >
                        <span>GCash Ref:</span>
                        <span>#{{ receipt.referenceNumber }}</span>
                    </div>
                </div>

                <div
                    class="border-t border-dashed border-line-strong pt-3 text-center space-y-1.5"
                >
                    <p class="text-xs text-muted">
                        {{ identity.receiptFooter }}
                    </p>
                    <p
                        class="text-xs font-bold text-ink"
                        data-testid="not-official-receipt"
                    >
                        This is not an official receipt.
                    </p>
                    <p class="text-xs text-muted" data-testid="non-vat-notice">
                        {{ NON_VAT_NOTICE }}
                    </p>
                </div>
            </div>
        </div>

        <template #footer>
            <BaseButton
                v-if="review"
                variant="outline"
                class="flex-1 min-h-11"
                data-testid="receipt-close"
                @click="model = false"
                >Close</BaseButton
            >
            <BaseButton v-else class="flex-1" @click="nextSale">
                <RotateCcw class="w-3.5 h-3.5" />
                Next Sale
            </BaseButton>
        </template>
    </BaseModal>
</template>

<script setup lang="ts">
import { NON_VAT_NOTICE } from '@/utils/tax-notice';
import { countOf } from '@/utils/plural';
import { storePresentation, terminalLabel } from '@/settings/presentation';
import {
    formatQuantity,
    UnitOfMeasure,
    unitLabel,
} from '@grocery-pos/contracts';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { CheckCircle2, RotateCcw } from '@lucide/vue';
import BaseModal from '@/components/ui/BaseModal.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import type { Receipt } from '@grocery-pos/contracts';
import { formatCurrency } from '@/utils/currency';
import { paymentLabel, tenderLabel } from './checkout';
import { receiptStoreIdentity } from '@grocery-pos/contracts';
import { formatStoreDateTime } from '@/utils/datetime';
import {
    discountLabel as receiptDiscountLabel,
    hasCashTender,
    saleNumber,
} from './receipt';

const props = defineProps<{
    modelValue: boolean;
    /** The server's receipt: its subtotal, discount and total are shown as-is. */
    receipt: Receipt | null;
    /** Shown above the receipt, e.g. when the sale was recorded earlier. */
    notice?: string | null;
    /** The offline summary's number, on a synced offline sale (#416). */
    offlineNumber?: string | null;
    /**
     * Reopened from Sale Details (#417): titled "Sale summary", closed by
     * Close, and a typed key is not a scan for the next sale.
     */
    review?: boolean;
}>();

const emit = defineEmits<{
    (e: 'update:modelValue', value: boolean): void;
    (e: 'new-sale'): void;
    /** A code typed or scanned while the receipt is up; see onKeydown. */
    (e: 'scan', code: string): void;
}>();

const model = computed({
    get: () => props.modelValue,
    set: (val) => emit('update:modelValue', val),
});

const itemCount = computed(
    () =>
        props.receipt?.items.reduce(
            (sum, i) =>
                sum +
                (i.unit && i.unit !== UnitOfMeasure.PIECE ? 1 : i.quantity),
            0,
        ) ?? 0,
);

const discountLabel = computed(() =>
    props.receipt?.discount ? receiptDiscountLabel(props.receipt.discount) : '',
);

const methodLabel = computed(() =>
    props.receipt ? paymentLabel(props.receipt.paymentType) : '—',
);

// The server's time for this sale, in the store's timezone: each receipt
// shows its own sale's time, never the time it was opened (issue #24).
const identity = computed(
    () =>
        props.receipt?.storeIdentity ??
        receiptStoreIdentity(storePresentation.value, terminalLabel.value),
);
const formattedDate = computed(() =>
    formatStoreDateTime(props.receipt?.createdAt, identity.value.timezone),
);

const number = computed(() => saleNumber(props.receipt?._id));

function currency(value: number): string {
    return formatCurrency(value);
}

function nextSale() {
    model.value = false;
    emit('new-sale');
}

/**
 * The next customer's first scan while the receipt is up (product
 * decision, 2026-09-25): printable keys are collected, and the Enter that
 * ends them emits `scan` with the code; the register then starts the next
 * sale and adds it through its usual scan path, so the scan is never lost.
 * An Enter with nothing collected is Next Sale (#640), unless it comes
 * within ENTER_GUARD_MS of opening (a double Enter on checkout or a
 * scanner's trailing Enter) or a button the cashier tabbed to has the
 * focus (Enter presses that button). The arrows, Page Up/Down, Home and
 * End scroll the summary (#640).
 */
const ENTER_GUARD_MS = 300;
const LINE_SCROLL_PX = 40;
const SCROLL_KEYS = new Set([
    'ArrowUp',
    'ArrowDown',
    'PageUp',
    'PageDown',
    'Home',
    'End',
]);

let collected = '';
let openedAt = 0;
const paperBox = ref<HTMLElement | null>(null);
const modal = ref<{ isTopmost: () => boolean } | null>(null);

/** The element that scrolls: the summary box, else the modal's body. */
function scroller(): HTMLElement | null {
    let el: HTMLElement | null = paperBox.value;
    while (el && el !== document.body) {
        if (el.scrollHeight > el.clientHeight) return el;
        el = el.parentElement;
    }
    return paperBox.value?.parentElement ?? null;
}

function scrollSummary(key: string): boolean {
    const el = scroller();
    if (!el) return false;
    const page = Math.max(LINE_SCROLL_PX, el.clientHeight * 0.9);
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    const by: Record<string, number> = {
        ArrowUp: -LINE_SCROLL_PX,
        ArrowDown: LINE_SCROLL_PX,
        PageUp: -page,
        PageDown: page,
    };
    const next =
        key === 'Home'
            ? 0
            : key === 'End'
              ? max
              : Math.min(max, Math.max(0, el.scrollTop + (by[key] ?? 0)));
    el.scrollTop = next;
    return true;
}

function onKeydown(event: KeyboardEvent) {
    if (event.defaultPrevented) return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    // Another dialog on top (e.g. the Alt+K shortcuts list) owns its keys.
    if (modal.value && !modal.value.isTopmost()) return;
    const target = event.target as HTMLElement | null;
    if (event.key === 'Enter') {
        if (!collected) {
            if (event.repeat) return;
            if (target?.closest('button, a, input, select, textarea')) return;
            if (Date.now() - openedAt < ENTER_GUARD_MS) return;
            event.preventDefault();
            event.stopPropagation();
            nextSale();
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        const code = collected;
        collected = '';
        emit('scan', code);
    } else if (SCROLL_KEYS.has(event.key)) {
        if (target?.closest('input, select, textarea')) return;
        if (scrollSummary(event.key)) event.preventDefault();
    } else if (event.key === 'Backspace') {
        collected = collected.slice(0, -1);
    } else if (event.key.length === 1 && event.key !== ' ') {
        collected += event.key;
    }
}

function listen(on: boolean) {
    collected = '';
    if (on) openedAt = Date.now();
    if (on && !props.review) document.addEventListener('keydown', onKeydown);
    else document.removeEventListener('keydown', onKeydown);
}

watch(() => props.modelValue, listen, { immediate: true });
onBeforeUnmount(() => listen(false));
</script>
