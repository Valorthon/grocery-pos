<template>
    <div
        class="flex-1 overflow-y-auto p-2 sm:p-6 bg-paper flex flex-col justify-between"
    >
        <div
            data-testid="ticket-section"
            class="bg-surface rounded-card border border-line shadow-card overflow-hidden flex flex-col h-full focus-within:ring-2 focus-within:ring-leaf-400"
        >
            <div
                class="px-5 py-1 sm:py-3 border-b border-line flex items-center justify-between gap-3"
            >
                <div class="flex items-center gap-2">
                    <ShoppingBag
                        class="w-4 h-4 text-leaf-600"
                        aria-hidden="true"
                    />
                    <h2
                        class="font-display text-base sm:text-lg font-bold text-ink"
                    >
                        Ticket
                    </h2>
                    <span
                        v-if="items.length"
                        class="hidden sm:inline-flex"
                        aria-hidden="true"
                        data-testid="ticket-key-hint"
                        ><KeyHint>{{
                            REGISTER_KEYS.LINE_QUANTITY
                        }}</KeyHint></span
                    >
                </div>
                <div class="flex items-center gap-3">
                    <span
                        class="num bg-leaf-50 text-leaf-700 border border-leaf-100 text-xs font-bold px-2.5 py-0.5 rounded-full"
                    >
                        {{ totalUnits }} Units
                    </span>
                    <button
                        v-if="items.length"
                        type="button"
                        :disabled="locked"
                        class="min-h-11 text-xs font-bold text-danger-fg hover:bg-danger-bg px-3 py-2 rounded-control transition-colors focus-ring disabled:opacity-40 inline-flex items-center gap-1.5"
                        :aria-keyshortcuts="REGISTER_KEYS.VOID"
                        data-testid="void-ticket"
                        @click="emit('void')"
                    >
                        Void Ticket
                        <span class="hidden sm:inline-flex"
                            ><KeyHint>{{ REGISTER_KEYS.VOID }}</KeyHint></span
                        >
                    </button>
                </div>
            </div>

            <div
                v-if="items.length === 0"
                class="py-20 px-6 text-center text-muted flex-1 flex flex-col items-center justify-center"
            >
                <div
                    class="w-14 h-14 rounded-card bg-leaf-50 border border-leaf-100 text-leaf-600 flex items-center justify-center mb-3"
                >
                    <Barcode class="w-7 h-7" aria-hidden="true" />
                </div>
                <h3 class="font-display text-lg font-bold text-ink">
                    Register Ready
                </h3>
                <p
                    class="text-xs sm:text-sm text-muted max-w-sm mt-1 leading-relaxed"
                >
                    Scan a barcode, enter a EAN code, or search an item above to
                    ring up products.
                </p>
            </div>

            <!--
                The rows' wrapper is the ticket's real vertical scroller
                (overflow-x: auto makes overflow-y auto; the card is
                h-full). Focus not obscured (#559): a spacer under the
                rows gives real room to scroll the last row clear of the
                toast stack, and scroll padding of the same size stops a
                row scrolled into view above it. Sell.vue measures the
                stack (useToastClearance).

                Below `sm` (#697) each line is a stacked block, so nothing
                scrolls sideways: item and line total on top, quantity and
                remove under them (Tab still follows the DOM order). The
                explicit roles keep it a table for assistive tech.
            -->
            <div
                v-else
                data-testid="ticket-scroll"
                class="overflow-x-auto"
                :style="{ scrollPaddingBottom: `${bottomSpace}px` }"
            >
                <table
                    role="table"
                    class="w-full text-left border-collapse max-sm:block"
                >
                    <thead role="rowgroup" class="max-sm:sr-only">
                        <tr
                            role="row"
                            class="border-b border-line text-muted text-xs font-bold uppercase tracking-wider"
                        >
                            <th role="columnheader" class="py-2.5 pl-5 pr-3">
                                Item
                            </th>
                            <th
                                role="columnheader"
                                class="py-2.5 px-3 text-center"
                            >
                                Quantity
                            </th>
                            <th
                                role="columnheader"
                                class="py-2.5 px-3 text-right"
                            >
                                Line Total
                            </th>
                            <th
                                role="columnheader"
                                class="py-2.5 pl-3 pr-4 w-14"
                            >
                                <span class="sr-only">Remove</span>
                            </th>
                        </tr>
                    </thead>
                    <tbody
                        role="rowgroup"
                        class="divide-y divide-line text-ink text-xs sm:text-sm max-sm:block"
                    >
                        <!--
                            A line is selected by scanning it or
                            clicking it (#23): F4 edits its
                            quantity, Delete removes it (with Undo).
                        -->
                        <tr
                            v-for="(item, index) in items"
                            :key="lineKey(item)"
                            :ref="
                                (el) =>
                                    setLineEl(
                                        lineKey(item),
                                        el as HTMLElement | null,
                                    )
                            "
                            role="row"
                            tabindex="-1"
                            data-ticket-line
                            :data-product="lineKey(item)"
                            :data-testid="`ticket-line-${index}`"
                            :aria-current="
                                selectedLine === lineKey(item)
                                    ? 'true'
                                    : undefined
                            "
                            class="transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-leaf-500 max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto_auto] max-sm:gap-x-3 max-sm:gap-y-1 max-sm:px-5 max-sm:py-1.5"
                            :class="
                                /*
                                 * The selected line (#164): a leaf tint and
                                 * a leaf bar on its leading edge.
                                 */
                                selectedLine === lineKey(item)
                                    ? 'bg-leaf-50 shadow-[inset_4px_0_0_var(--color-leaf-600)]'
                                    : 'hover:bg-paper'
                            "
                            @click="emit('line-click', lineKey(item), $event)"
                            @focusin="emit('select', lineKey(item))"
                            @keydown.up.self.prevent="emit('move', -1)"
                            @keydown.down.self.prevent="emit('move', 1)"
                        >
                            <td
                                role="cell"
                                class="py-3 pl-5 pr-3 max-sm:p-0"
                                data-testid="line-item"
                            >
                                <div
                                    class="font-bold text-ink text-sm leading-snug max-sm:break-words"
                                >
                                    {{ item.name }}
                                </div>
                                <div
                                    class="mt-0.5 text-xs text-muted flex flex-wrap gap-x-2"
                                    data-testid="line-detail"
                                >
                                    <span class="num"
                                        >{{ currency(item.unitPrice) }}/{{
                                            unitLabel(item.unit)
                                        }}</span
                                    >
                                    <span class="font-mono">{{
                                        item.EAN
                                    }}</span>
                                </div>
                                <div
                                    v-if="stockHints?.[item.product]"
                                    data-testid="line-stock-hint"
                                    class="mt-0.5 text-xs font-semibold text-warning-fg"
                                >
                                    {{ stockHints[item.product] }}
                                </div>
                                <div
                                    v-if="weightMissing(item)"
                                    data-testid="line-weight-missing"
                                    class="mt-0.5 text-xs font-semibold text-warning-fg"
                                >
                                    Enter weight
                                </div>
                            </td>
                            <td
                                role="cell"
                                class="py-3 px-3 text-center max-sm:col-span-2 max-sm:row-start-2 max-sm:p-0 max-sm:text-left"
                            >
                                <div
                                    class="inline-flex items-center bg-surface border border-line-strong rounded-control p-0.5"
                                >
                                    <button
                                        type="button"
                                        :disabled="locked"
                                        :aria-label="`One less ${item.name}`"
                                        class="w-11 h-11 rounded flex items-center justify-center text-muted hover:bg-paper hover:text-ink transition-colors focus-ring disabled:opacity-40"
                                        @click="emit('decrement', item)"
                                    >
                                        <Minus
                                            class="w-4 h-4"
                                            aria-hidden="true"
                                        />
                                    </button>
                                    <input
                                        :ref="
                                            (el) =>
                                                setQtyEl(
                                                    lineKey(item),
                                                    el as HTMLInputElement | null,
                                                )
                                        "
                                        type="text"
                                        :inputmode="
                                            quantityScale(item.unit) === 1000
                                                ? 'decimal'
                                                : 'numeric'
                                        "
                                        autocomplete="off"
                                        :value="
                                            qtyDrafts[lineKey(item)] ??
                                            (weightMissing(item)
                                                ? ''
                                                : quantityInput(
                                                      item.quantity,
                                                      item.unit,
                                                  ))
                                        "
                                        :disabled="locked"
                                        :placeholder="
                                            weightMissing(item)
                                                ? 'Weight'
                                                : undefined
                                        "
                                        :aria-label="`Quantity of ${item.name}`"
                                        :aria-keyshortcuts="
                                            REGISTER_KEYS.LINE_QUANTITY
                                        "
                                        :aria-invalid="
                                            !!qtyErrors[lineKey(item)]
                                        "
                                        :aria-describedby="
                                            qtyErrors[lineKey(item)]
                                                ? `qty-error-${index}`
                                                : undefined
                                        "
                                        data-testid="line-quantity"
                                        :data-product="lineKey(item)"
                                        class="num w-14 h-11 text-center font-bold text-ink text-sm rounded border focus:outline-2 focus:outline-offset-0 focus:outline-leaf-500"
                                        :class="
                                            qtyErrors[lineKey(item)]
                                                ? 'border-danger-border bg-danger-bg'
                                                : 'border-transparent'
                                        "
                                        @focus="emit('select', lineKey(item))"
                                        @keydown="
                                            onQtyKeydown(
                                                $event,
                                                lineKey(item),
                                                item.unit,
                                            )
                                        "
                                        @blur="
                                            burst.reset();
                                            emit('qty-commit', lineKey(item));
                                        "
                                        @input="
                                            emit(
                                                'qty-input',
                                                lineKey(item),
                                                $event,
                                            )
                                        "
                                        @change="
                                            emit('qty-commit', lineKey(item))
                                        "
                                        @keydown.enter.prevent="
                                            emit('qty-enter', lineKey(item))
                                        "
                                        @keydown.esc.prevent.stop="
                                            emit('qty-cancel', lineKey(item))
                                        "
                                    />
                                    <button
                                        type="button"
                                        :disabled="
                                            locked || weightMissing(item)
                                        "
                                        :aria-label="`One more ${item.name}`"
                                        class="w-11 h-11 rounded flex items-center justify-center text-muted hover:bg-paper hover:text-ink transition-colors focus-ring disabled:opacity-40"
                                        @click="emit('increment', item)"
                                    >
                                        <Plus
                                            class="w-4 h-4"
                                            aria-hidden="true"
                                        />
                                    </button>
                                </div>
                                <p
                                    v-if="qtyErrors[lineKey(item)]"
                                    :id="`qty-error-${index}`"
                                    data-testid="line-quantity-error"
                                    class="mt-1 text-xs font-semibold text-danger-fg"
                                >
                                    {{ qtyErrors[lineKey(item)] }}
                                </p>
                            </td>
                            <td
                                role="cell"
                                class="num py-3 px-3 text-right font-bold text-ink text-sm whitespace-nowrap max-sm:col-span-2 max-sm:col-start-2 max-sm:row-start-1 max-sm:p-0"
                                data-testid="line-total"
                            >
                                {{
                                    currency(
                                        quantityAmount(
                                            item.unitPrice,
                                            item.quantity,
                                            item.unit,
                                        ),
                                    )
                                }}
                            </td>
                            <td
                                role="cell"
                                class="py-3 pl-3 pr-4 text-center max-sm:col-start-3 max-sm:row-start-2 max-sm:p-0 max-sm:pt-[3px]"
                            >
                                <button
                                    type="button"
                                    :disabled="locked"
                                    :aria-label="`Remove ${item.name}`"
                                    :aria-keyshortcuts="
                                        REGISTER_KEYS.REMOVE_LINE
                                    "
                                    class="min-h-11 min-w-11 inline-flex items-center justify-center text-muted hover:text-danger-fg hover:bg-danger-bg rounded-control transition-colors focus-ring disabled:opacity-40"
                                    @click="emit('remove', lineKey(item))"
                                >
                                    <Trash2
                                        class="w-4 h-4"
                                        aria-hidden="true"
                                    />
                                </button>
                            </td>
                        </tr>
                    </tbody>
                </table>
                <div
                    aria-hidden="true"
                    data-testid="ticket-spacer"
                    :style="{ height: `${bottomSpace}px` }"
                />
            </div>

            <!--
                A removed line can be put back for a few seconds
                (decision 2026-09-25, #23).
            -->
            <div role="status" aria-live="polite" class="mt-auto">
                <div
                    v-if="undo"
                    data-testid="undo-bar"
                    class="m-2 p-1.5 pl-3 sm:m-3 sm:p-3 rounded-card bg-ink text-white flex items-center justify-between gap-3 text-sm font-semibold"
                >
                    <span
                        >Removed
                        {{
                            isWeighed(undo.item.unit)
                                ? formatQuantity(
                                      undo.item.quantity,
                                      undo.item.unit,
                                  )
                                : `${undo.item.quantity}×`
                        }}
                        {{ undo.item.name }}</span
                    >
                    <button
                        type="button"
                        :disabled="locked"
                        class="min-h-11 px-4 py-2 rounded-control bg-surface text-ink text-sm font-bold hover:bg-paper focus-ring-inverse inline-flex items-center gap-1.5"
                        :aria-keyshortcuts="REGISTER_KEYS.UNDO"
                        data-testid="undo-button"
                        @click="emit('undo')"
                    >
                        Undo
                        <span class="hidden sm:inline-flex"
                            ><KeyHint>{{ REGISTER_KEYS.UNDO }}</KeyHint></span
                        >
                    </button>
                </div>
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
/**
 * The register's ticket table and Undo bar (#163). Each line shows its
 * name over a muted price/unit and EAN line, with tabular totals (#164). Selection, typed
 * quantities and removal live in ticket-lines.ts; this renders them and reports
 * the cashier's actions.
 */
import { Barcode, Minus, Plus, ShoppingBag, Trash2 } from '@lucide/vue';
import {
    formatQuantity,
    quantityAmount,
    quantityInput,
    quantityScale,
    unitLabel,
} from '@grocery-pos/contracts';
import {
    isWeighed,
    lineKey,
    weightMissing,
    type CartItem,
} from '@/stores/cart';
import type { UnitOfMeasure } from '@grocery-pos/contracts';
import { createQtyBurst } from './qty-burst';
import { REGISTER_KEYS } from '@/composables/useRegisterShortcuts';
import KeyHint from '@/components/ui/KeyHint.vue';
import { formatCurrency as currency } from '@/utils/currency';

defineProps<{
    items: readonly CartItem[];
    totalUnits: number;
    locked: boolean;
    selectedLine: string | null;
    qtyDrafts: Readonly<Record<string, string>>;
    qtyErrors: Readonly<Record<string, string>>;
    /** Low-stock hints by product id (not line) from the online lookup (#482). */
    stockHints?: Readonly<Record<string, string>>;
    undo: { item: CartItem; index: number } | null;
    /** Room under the rows, clear of the toasts (#559), in px. */
    bottomSpace: number;
    setLineEl: (product: string, el: HTMLElement | null) => void;
    setQtyEl: (product: string, el: HTMLInputElement | null) => void;
}>();
const emit = defineEmits<{
    void: [];
    select: [product: string];
    'line-click': [product: string, event: MouseEvent];
    move: [delta: number];
    increment: [item: CartItem];
    decrement: [item: CartItem];
    'qty-input': [product: string, event: Event];
    'qty-commit': [product: string];
    'qty-enter': [product: string];
    /** A scanner burst while this line's quantity had the focus (#323). */
    'qty-scan': [product: string, code: string];
    'qty-cancel': [product: string];
    /** A non-digit printable key: it goes to the scan box (#549). */
    'qty-leave': [product: string, key: string];
    /** A possible scan is in this line's quantity, or none (#548). */
    'qty-run': [product: string | null];
    /** Delete in a quantity removes the line (#549). */
    'qty-delete': [product: string];
    /** ↑/↓ in a quantity: the previous or next line's quantity. */
    'qty-move': [product: string, delta: number];
    /** + / − in a quantity: one more or one less (pieces only). */
    'qty-step': [product: string, delta: number];
    remove: [product: string];
    undo: [];
}>();
const burst = createQtyBurst(
    (input, code) => {
        const product = input.dataset.product;
        if (product) emit('qty-scan', product, code);
    },
    undefined,
    (input) => emit('qty-run', input?.dataset.product ?? null),
);

/**
 * A quantity field's keys (#549): the scan burst first (#323); Delete
 * removes the line; a printable key that isn't a digit (or `.` in a KG/L
 * weight) goes to the scan box, leaving the quantity unchanged.
 */
function onQtyKeydown(
    event: KeyboardEvent,
    product: string,
    unit: UnitOfMeasure | undefined,
) {
    burst.onKeydown(event);
    if (event.defaultPrevented) return;
    if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey)
        return;
    if (event.key === 'Delete') {
        if (event.repeat) return;
        event.preventDefault();
        emit('qty-delete', product);
        return;
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        emit('qty-move', product, event.key === 'ArrowUp' ? -1 : 1);
        return;
    }
    if (event.key === '+' || event.key === '-') {
        // Held keys count too: + held is a quick 24.
        event.preventDefault();
        emit('qty-step', product, event.key === '+' ? 1 : -1);
        return;
    }
    if (event.key.length !== 1 || /^\d$/.test(event.key)) return;
    if (event.key === '.' && quantityScale(unit) === 1000) return;
    // A digit typed just before (already in the draft) is dropped with
    // the draft: intended for a name like "7up" (#549).
    event.preventDefault();
    emit('qty-leave', product, event.key);
}
</script>
