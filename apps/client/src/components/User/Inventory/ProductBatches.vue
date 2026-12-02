<template>
    <div class="p-5 space-y-4" data-testid="product-batches">
        <p class="text-sm text-muted">
            Batches with stock left, soonest expiry first. Stock is usable
            through its expiry date; expired batches cannot be sold.
        </p>
        <BaseTable
            :headers="headers"
            :items="rows"
            :loading="loading"
            :error="error"
            @retry="load"
        >
            <template #cell-batch="{ item }">{{
                item.batchNo || item._id.slice(-8)
            }}</template>
            <template #cell-expiry="{ item }"
                ><span class="block">{{
                    item.expiryDate || 'Reconciliation / unknown'
                }}</span
                ><span class="mt-1 block"
                    ><StatusBadge
                        :status="batchStatus(item)"
                        :map="BATCH_STATUS"
                        data-testid="batch-status" /></span
            ></template>
            <template #cell-daysLeft="{ item }">{{
                item.daysLeft === undefined
                    ? '—'
                    : item.daysLeft < 0
                      ? `Expired ${-item.daysLeft} days ago`
                      : item.daysLeft
            }}</template>
            <template #cell-received="{ item }">{{
                formatQuantity(item.receivedQty, product.unit)
            }}</template>
            <template #cell-remaining="{ item }">{{
                formatQuantity(item.remainingQty, product.unit)
            }}</template>
            <template #cell-actions="{ item }">
                <RowActions
                    v-if="batchActions(item).length"
                    :label="`Batch ${item.batchNo || item._id.slice(-8)}`"
                    :actions="batchActions(item)"
                />
            </template>
            <template #empty>
                <EmptyState
                    title="No batches with stock left."
                    hint="Receive stock with an expiry date to add one."
                >
                    <template #icon><PackageSearch :size="24" /></template>
                </EmptyState>
            </template>
        </BaseTable>
        <div v-if="!error && total > LIMIT" class="flex items-center gap-3">
            <BaseButton
                variant="outline"
                :disabled="loading || page === 1"
                @click="
                    page--;
                    load();
                "
                >Previous</BaseButton
            >
            <span class="text-sm">Page {{ page }} · {{ total }} batches</span>
            <BaseButton
                variant="outline"
                :disabled="loading || page * LIMIT >= total"
                @click="
                    page++;
                    load();
                "
                >Next</BaseButton
            >
        </div>
    </div>
</template>
<script setup lang="ts">
/**
 * One product's batches in the product panel (#582), from
 * `GET /inventories/batches?product=` (the Expiring list's roles, no costs).
 */
import { BATCH_HELP, BATCH_STATUS, type BatchStatus } from './inventory-help';
import { computed, onBeforeUnmount, ref } from 'vue';
import { useRouter } from 'vue-router';
import {
    Role,
    formatQuantity,
    type InventoryBatchView,
    type Paginated,
    type ProductView,
} from '@grocery-pos/contracts';
import api from '@/axios';
import { apiErrorText } from '@/utils/api-error';
import BaseButton from '@/components/ui/BaseButton.vue';
import BaseTable from '@/components/ui/BaseTable.vue';
import RowActions from '@/components/ui/RowActions.vue';
import type { RowAction } from '@/components/ui/row-actions';
import EmptyState from '@/components/ui/EmptyState.vue';
import StatusBadge from '@/components/ui/StatusBadge.vue';
import type { TableHeader } from '@/components/ui/types';
import { PackageSearch } from '@lucide/vue';
import { useAuthStore } from '@/stores/auth';
import { useAdjustmentPrefillStore } from '@/stores/adjustmentPrefill';
import { useSettingsStore } from '@/stores/settings';
// A plain Previous/Next pager, like StockHistory's, rather than
// BaseTable's #20 pager: a modal tab has no page-size choice or URL state.
const LIMIT = 25;
const props = defineProps<{
    product: Pick<ProductView, '_id' | 'unit'>;
    /** Asked before Write off leaves the page (the panel's unsaved edits). */
    beforeLeave?: () => Promise<boolean>;
}>();
const auth = useAuthStore(),
    router = useRouter(),
    prefill = useAdjustmentPrefillStore(),
    settings = useSettingsStore();
const canAdjust = computed(() => auth.isAdmin || auth.hasRole(Role.Adjuster));
const rows = ref<InventoryBatchView[]>([]),
    page = ref(1),
    total = ref(0),
    loading = ref(false),
    error = ref('');
const baseHeaders: TableHeader[] = [
    { key: 'batch', title: 'Batch', help: BATCH_HELP.batch },
    { key: 'expiry', title: 'Expiry', help: BATCH_HELP.expiry },
    {
        key: 'daysLeft',
        title: 'Days left',
        align: 'right',
        help: BATCH_HELP.daysLeft,
    },
    { key: 'received', title: 'Received', align: 'right', hideBelow: 'sm' },
    { key: 'remaining', title: 'Remaining', align: 'right' },
];
function batchActions(batch: InventoryBatchView): RowAction[] {
    return canAdjust.value && batch.remainingQty > 0
        ? [
              {
                  label: 'Write off',
                  danger: true,
                  onSelect: () => void writeOff(batch),
              },
          ]
        : [];
}
const headers = computed<TableHeader[]>(() =>
    rows.value.some((row) => batchActions(row).length)
        ? [...baseHeaders, { key: 'actions', title: 'Actions', align: 'right' }]
        : baseHeaders,
);
function batchStatus(batch: InventoryBatchView): BatchStatus {
    if (!batch.expiryDate) return 'reconciliation';
    if (batch.daysLeft === undefined) return 'check';
    if (batch.daysLeft < 0) return 'expired';
    return batch.daysLeft <= settings.settings.expiryAlertDays ? 'soon' : 'ok';
}
async function writeOff(batch: InventoryBatchView) {
    if (!canAdjust.value) return;
    if (props.beforeLeave && !(await props.beforeLeave())) return;
    if (prefill.prepare(batch)) await router.push({ name: 'Adjustments/Add' });
}
let generation = 0;
onBeforeUnmount(() => generation++);
async function load() {
    const turn = ++generation;
    loading.value = true;
    error.value = '';
    try {
        const { data } = await api.get<Paginated<InventoryBatchView>>(
            '/inventories/batches',
            {
                params: {
                    product: props.product._id,
                    page: page.value,
                    limit: LIMIT,
                },
            },
        );
        if (turn !== generation) return;
        rows.value = data.data;
        total.value = data.totalItems;
    } catch (cause) {
        if (turn === generation) {
            rows.value = [];
            error.value = apiErrorText(cause, 'Could not load the batches.');
        }
    } finally {
        if (turn === generation) loading.value = false;
    }
}
void load();
</script>
