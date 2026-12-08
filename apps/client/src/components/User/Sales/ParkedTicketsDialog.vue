<template>
    <BaseModal
        v-model="open"
        title="Parked tickets"
        subtitle="Saved in this browser for your account. Stock is not reserved."
        scrollable
        :closable="!busy"
    >
        <p v-if="!cart.parked.length" class="text-sm text-muted">
            No parked tickets.
        </p>
        <p v-if="cart.items.length" class="mb-3 text-sm text-warning-fg">
            Park or clear the current ticket before resuming another.
        </p>
        <p v-if="error" role="alert" class="mb-3 text-sm text-danger-fg">
            {{ error }}
        </p>
        <p
            v-if="cart.parked.length"
            class="mb-3 text-xs text-muted"
            data-testid="parked-hints"
        >
            <template v-if="canResume">Tap a ticket to resume it. </template
            >Enter: resume · Delete: discard · ↑/↓: choose
        </p>
        <ul class="space-y-3" aria-label="Parked tickets">
            <li
                v-for="(ticket, i) in cart.parked"
                :key="ticket.id"
                :data-index="i"
                :tabindex="list.tabindex(i)"
                :data-autofocus="i === 0 ? '' : undefined"
                :aria-label="ticket.label || 'Unnamed ticket'"
                aria-keyshortcuts="Enter Delete"
                data-testid="parked-ticket"
                :aria-disabled="canResume ? undefined : 'true'"
                class="relative rounded-control border border-line p-3 pr-14 focus-ring"
                :class="
                    canResume
                        ? 'cursor-pointer hover:border-leaf-600 hover:bg-leaf-50'
                        : 'opacity-60'
                "
                @click="resume(ticket)"
                @keydown="list.onKeydown($event, i)"
                @focus="list.onFocus($event, i)"
            >
                <button
                    type="button"
                    tabindex="-1"
                    class="absolute top-1 right-1 inline-flex h-11 w-11 items-center justify-center rounded-control text-muted hover:text-danger-fg hover:bg-danger-bg disabled:opacity-40 focus-ring"
                    :aria-label="`Discard ${ticket.label || 'Unnamed ticket'}`"
                    data-testid="parked-ticket-discard"
                    :disabled="busy || cart.locked"
                    @click.stop="discard(ticket)"
                >
                    <Trash2 class="w-4 h-4" aria-hidden="true" />
                </button>
                <h3 class="font-bold text-sm break-words">
                    {{ ticket.label || 'Unnamed ticket' }}
                </h3>
                <p class="text-xs text-muted">
                    {{ new Date(ticket.parkedAt).toLocaleString() }} ·
                    {{ countOf(ticket.items.length, 'line') }} ·
                    {{
                        countOf(
                            ticket.items.reduce(
                                (n, item) =>
                                    n +
                                    (item.unit &&
                                    item.unit !== UnitOfMeasure.PIECE
                                        ? 1
                                        : item.quantity),
                                0,
                            ),
                            'item',
                        )
                    }}
                </p>
                <p class="text-xs text-muted">
                    Prices refresh on resume. Discounts need fresh admin
                    approval at checkout.
                </p>
            </li>
        </ul>
        <p v-if="!shift.activeShift" class="mt-3 text-sm text-warning-fg">
            Open a shift to resume a ticket.
        </p>
    </BaseModal>
    <ConfirmDialog :request="request" @answer="answer" />
</template>

<script setup lang="ts">
import { countOf } from '@/utils/plural';
import { isAxiosError } from 'axios';
import { Trash2 } from '@lucide/vue';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import {
    unitOf,
    UnitOfMeasure,
    type ProductView,
} from '@grocery-pos/contracts';
import api from '@/axios';
import BaseModal from '@/components/ui/BaseModal.vue';
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue';
import { useConfirm } from '@/composables/useConfirm';
import { useRovingList } from '@/composables/useRovingList';
import { useCartStore, type ParkedTicket } from '@/stores/cart';
import { useShiftStore } from '@/stores/shift';
import { Color, useUIStore } from '@/stores/ui';
import { apiErrorText } from '@/utils/api-error';

const props = defineProps<{ modelValue: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [boolean]; resumed: [] }>();
const cart = useCartStore();
const shift = useShiftStore();
const ui = useUIStore();
const busy = ref(false);
const error = ref('');
let disposed = false;
onBeforeUnmount(() => {
    disposed = true;
});
const open = computed({
    get: () => props.modelValue,
    set: (value) => {
        if (!busy.value) emit('update:modelValue', value);
    },
});
const canResume = computed(
    () =>
        !busy.value &&
        !cart.locked &&
        !cart.items.length &&
        !!shift.activeShift,
);
const { request, confirm, answer } = useConfirm();
// One Tab stop; ↑/↓ move, Enter resumes, Delete asks to discard (#562).
const list = useRovingList(() => cart.parked.map((t) => t.id), {
    onEnter: (i) => {
        const ticket = cart.parked[i];
        if (ticket) void resume(ticket);
    },
    onDelete: (i) => {
        const ticket = cart.parked[i];
        if (ticket) void discard(ticket);
    },
});
watch(
    () => props.modelValue,
    () => {
        error.value = '';
    },
);

async function resume(ticket: ParkedTicket) {
    if (busy.value || cart.locked || !shift.activeShift || cart.items.length)
        return;
    busy.value = true;
    error.value = '';
    const owner = cart.owner;
    const currentShift = shift.activeShift._id;
    const expected = JSON.stringify(ticket);
    try {
        const refreshed = await Promise.all(
            ticket.items.map(async (item) => {
                const { data: product } = await api.get<ProductView>(
                    `/products/${encodeURIComponent(item.EAN)}`,
                );
                if (
                    product._id !== item.product ||
                    unitOf(product.unit) !== unitOf(item.unit)
                )
                    throw new Error(
                        `${item.name} is no longer available. The parked ticket is kept.`,
                    );
                return {
                    ...item,
                    EAN: product.EAN,
                    name: product.name,
                    unitPrice: product.price,
                };
            }),
        );
        if (
            disposed ||
            owner !== cart.owner ||
            currentShift !== shift.activeShift?._id
        )
            return;
        cart.resumeParked(ticket.id, refreshed, expected);
        ui.queueMessage(
            Color.INFO,
            'Ticket resumed with current prices. Stock is checked at checkout.',
        );
        emit('update:modelValue', false);
        emit('resumed');
    } catch (err) {
        if (!disposed)
            error.value =
                err instanceof Error && !isAxiosError(err)
                    ? err.message
                    : apiErrorText(
                          err,
                          'Could not refresh all products. The parked ticket is kept.',
                      );
    } finally {
        busy.value = false;
    }
}

async function discard(ticket: ParkedTicket) {
    if (busy.value || cart.locked) return;
    const owner = cart.owner;
    const ok = await confirm({
        title: 'Discard parked ticket',
        message: `Discard ${ticket.label || 'this ticket'} (${ticket.items.length} lines)?`,
        confirmLabel: 'Discard',
        cancelLabel: 'Keep Ticket',
        danger: true,
    });
    if (!ok || owner !== cart.owner) return;
    try {
        cart.discardParked(ticket.id);
    } catch (err) {
        error.value =
            err instanceof Error && !isAxiosError(err)
                ? err.message
                : apiErrorText(err, 'Could not discard this ticket.');
    }
}
</script>
