<template>
    <BaseModal
        v-model="open"
        :error="labelMissing ? TERMINAL_LABEL_REQUIRED : error"
        error-testid="shift-in-error"
        title="Shift In · Opening Float"
        :subtitle="subtitle"
        max-width="56rem"
        scrollable
        :closable="!submitting"
    >
        <BillCountInput v-model="billCounts" v-model:invalid="countsInvalid" />

        <div
            class="mt-4 bg-leaf-800 text-white rounded-control p-3.5 flex items-center justify-between"
        >
            <div>
                <div
                    class="text-xs uppercase font-bold text-leaf-200 tracking-wider"
                >
                    Total Opening Float ({{ totalPieces }} pieces)
                </div>
                <div class="text-2xl font-display num font-[800] text-leaf-300">
                    {{ currency(total) }}
                </div>
            </div>
            <ShieldCheck class="w-5 h-5 text-leaf-300" />
        </div>

        <template #footer>
            <BaseButton
                variant="outline"
                :disabled="submitting"
                @click="open = false"
                >Cancel</BaseButton
            >
            <BaseButton
                :loading="submitting"
                :disabled="labelMissing"
                data-testid="shift-in-confirm"
                @click="confirm"
            >
                Open Register
                <ArrowRight class="w-4 h-4" />
            </BaseButton>
        </template>
    </BaseModal>
</template>

<script setup lang="ts">
import {
    hasSavedTerminalLabel,
    isLanTerminal,
    refreshSavedTerminalLabel,
    TERMINAL_LABEL_REQUIRED,
    savedTerminalLabel,
} from '@/settings/presentation';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ArrowRight, ShieldCheck } from '@lucide/vue';
import { billCountTotal, SHIFT_LIMITS } from '@grocery-pos/contracts';
import BaseModal from '@/components/ui/BaseModal.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import BillCountInput from './BillCountInput.vue';
import { countPieces, countsError, FLOAT_REQUIRED } from './shift';
import type { BillCounts } from './shift';
import { apiErrorMessage, useShiftStore } from '@/stores/shift';
import { useAuthStore } from '@/stores/auth';
import { formatCurrency } from '@/utils/currency';

const shiftStore = useShiftStore();
const authStore = useAuthStore();

const cashierName = computed(() => authStore.user?.username ?? 'cashier');
// Never a made-up name: without a saved label the terminal is "not set".
const subtitle = computed(() =>
    savedTerminalLabel.value
        ? `Log starting cash in drawer for ${savedTerminalLabel.value} (${cashierName.value})`
        : `Log starting cash in drawer for this terminal (not set) (${cashierName.value})`,
);
// A LAN terminal needs a saved label before a shift (#399, owner decision
// 2026-11-20); openShift sends the label unchanged. Client-only: the label
// has no permission significance.
const labelMissing = computed(
    () => isLanTerminal() && !hasSavedTerminalLabel(),
);
// An admin may save the label in another tab of this browser.
const onStorage = () => refreshSavedTerminalLabel();
onMounted(() => window.addEventListener('storage', onStorage));
onBeforeUnmount(() => window.removeEventListener('storage', onStorage));

const billCounts = ref<BillCounts>({});
const countsInvalid = ref(false);
const submitting = ref(false);
const error = ref('');

// A changed count answers the last refusal; a new one shows on submit.
watch(billCounts, () => {
    if (!submitting.value) error.value = '';
});

const open = computed({
    get: () => shiftStore.shiftInOpen,
    set: (val) => {
        if (!submitting.value) shiftStore.shiftInOpen = val;
    },
});

watch(
    () => shiftStore.shiftInOpen,
    (val) => {
        if (val) {
            billCounts.value = {};
            error.value = '';
        }
    },
);

// Display only: the server adds the counts up itself.
const total = computed(() => billCountTotal(billCounts.value));
const totalPieces = computed(() => countPieces(billCounts.value));

function currency(value: number): string {
    return formatCurrency(value);
}

async function confirm() {
    if (submitting.value) return;
    if (labelMissing.value) return;
    // Refused here with a reason, never silently (issue #25): the server
    // refuses a count below OPENING_FLOAT_MIN too.
    const refused = countsError(billCounts.value, countsInvalid.value);
    if (refused) {
        error.value = refused;
        return;
    }
    if (total.value < SHIFT_LIMITS.OPENING_FLOAT_MIN) {
        error.value = FLOAT_REQUIRED;
        return;
    }
    submitting.value = true;
    error.value = '';
    try {
        await shiftStore.openShift(billCounts.value);
        const { default: router } = await import('@/router');
        await router.push({ name: 'Sell' });
    } catch (err) {
        error.value = apiErrorMessage(err, 'Could not open the shift');
    } finally {
        submitting.value = false;
    }
}
</script>
