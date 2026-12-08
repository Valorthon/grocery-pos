<template>
    <PageFrame :breadcrumbs="breadcrumbs" :title="pageTitle">
        <template v-if="selected" #badge>
            <StatusBadge
                :status="selected.status"
                :map="STOCK_COUNT_STATUS"
                data-testid="count-title-status"
            />
        </template>
        <template v-if="selected" #actions>
            <BaseButton
                size="sm"
                variant="outline"
                :disabled="busy"
                @click="back"
                >Back to counts</BaseButton
            >
        </template>
        <div class="space-y-4">
            <p v-if="error" role="alert" class="text-danger-fg">
                {{ error }}
                <BaseButton :disabled="busy" @click="retry">Reload</BaseButton>
            </p>
            <p
                v-if="validation && !newOpen"
                role="alert"
                class="text-danger-fg"
            >
                {{ validation }}
            </p>
            <PageCard v-if="!selected">
                <div class="space-y-4 p-5">
                    <SegmentedFilter
                        v-model="statusFilter"
                        label="Status"
                        :options="statusOptions"
                        @update:model-value="applyStatus"
                    />
                    <BaseTable
                        v-model:page="page"
                        v-model:items-per-page="limit"
                        :headers="listHeaders"
                        :items="listRows"
                        :loading="listLoading"
                        :error="listError"
                        :items-length="total"
                        :row-click="!busy"
                        row-hint="Press Enter to open the count"
                        @click:row="(item) => load(item._id)"
                        @retry="loadList"
                    >
                        <template #cell-reference="{ item }">
                            <span class="whitespace-nowrap">{{
                                countReference(item._id)
                            }}</span>
                        </template>
                        <template #cell-createdAt="{ item }">
                            <span class="whitespace-nowrap">{{
                                formatStoreDateTime(item.createdAt)
                            }}</span>
                        </template>
                        <template #cell-status="{ item }">
                            <StatusBadge
                                :status="item.status"
                                :map="STOCK_COUNT_STATUS"
                                data-testid="count-status"
                            />
                        </template>
                        <template #cell-lines="{ item }">
                            {{ item.lines.length }}
                        </template>
                        <template #empty>
                            <EmptyState
                                :title="
                                    applied.status
                                        ? 'No stock counts with this status'
                                        : 'No stock counts yet'
                                "
                                :hint="
                                    applied.status
                                        ? undefined
                                        : 'Use New count to compare shelves with recorded stock.'
                                "
                            >
                                <template #icon
                                    ><ClipboardList :size="24"
                                /></template>
                            </EmptyState>
                        </template>
                    </BaseTable>
                </div>
            </PageCard>
            <template v-else>
                <ul
                    class="flex flex-wrap items-center text-sm text-muted"
                    data-testid="details-meta"
                >
                    <li :class="META_ITEM">
                        Created
                        {{ formatStoreDateTime(selected.createdAt) }}
                    </li>
                    <li v-if="selected.createdBy" :class="META_ITEM">
                        by {{ selected.createdBy.name }}
                    </li>
                    <li :class="META_ITEM">{{ scopeText(selected) }}</li>
                </ul>
                <p class="text-sm text-muted">
                    The adjustment is counted quantity minus opening expected
                    quantity. Later stock movements remain. Blank means not
                    counted; enter 0 explicitly for an empty shelf. Tracked
                    products are counted by batch; this does not invent expiry
                    dates or new lots.
                </p>
                <BaseInput
                    v-if="selected.status === StockCountStatus.OPEN"
                    v-model="scan"
                    label="Scan barcode to focus its count"
                    @keydown.enter.prevent="focusBarcode"
                />
                <BaseTable
                    :headers="lineHeaders"
                    :items="lineRows"
                    :row-class="
                        (line) => (needsCount(line) ? 'bg-danger-bg!' : '')
                    "
                >
                    <template #cell-name="{ item: line }">
                        {{ line.name }}<br /><span class="text-xs text-muted"
                            >{{ line.EAN
                            }}<template v-if="line.tracksExpiry">
                                ·
                                {{ line.batchNo || 'Unnumbered batch' }}
                                ·
                                {{
                                    line.expiryDate ||
                                    'Reconciliation / no expiry'
                                }}</template
                            ></span
                        >
                    </template>
                    <template #cell-expectedQty="{ item: line }">
                        {{ formatQuantity(line.expectedQty, line.unit) }}
                    </template>
                    <template #cell-currentQty="{ item: line }">
                        {{
                            line.currentQty === undefined
                                ? '—'
                                : formatQuantity(line.currentQty, line.unit)
                        }}
                    </template>
                    <template #cell-countedQty="{ item: line }">
                        <input
                            v-if="selected.status === StockCountStatus.OPEN"
                            :id="`count-${line._id}`"
                            v-model="entries[line._id]"
                            class="min-h-11 w-28 rounded-control border border-line-strong bg-surface px-3 text-right text-sm text-ink focus-ring"
                            :aria-label="`Count ${line.name} ${line.batchNo || line._id}`"
                            :aria-invalid="needsCount(line) || undefined"
                            inputmode="decimal"
                            :disabled="busy"
                            @input="dirty = true"
                        /><span v-else>{{
                            line.countedQty === undefined
                                ? 'Not counted'
                                : formatQuantity(line.countedQty, line.unit)
                        }}</span>
                    </template>
                    <template #cell-variance="{ item: line }">
                        <span
                            data-testid="count-variance"
                            :class="varianceClass(displayedVariance(line))"
                            >{{ varianceText(line) }}</span
                        >
                    </template>
                    <template #cell-projected="{ item: line }">
                        {{ projected(line) }}
                    </template>
                </BaseTable>
                <div class="flex flex-wrap gap-3">
                    <BaseButton
                        v-if="selected.status === StockCountStatus.OPEN"
                        :disabled="busy"
                        @click="save"
                        >Save progress</BaseButton
                    >
                    <BaseButton
                        v-if="selected.status === StockCountStatus.OPEN"
                        :disabled="busy"
                        @click="submit"
                        >Submit for approval</BaseButton
                    >
                    <BaseButton
                        v-if="selected.status === StockCountStatus.SUBMITTED"
                        :disabled="busy"
                        @click="approve"
                        >Manager approval and post</BaseButton
                    >
                    <BaseButton
                        v-if="
                            selected.status === StockCountStatus.OPEN ||
                            selected.status === StockCountStatus.SUBMITTED
                        "
                        variant="outline"
                        :disabled="busy"
                        @click="cancel"
                        >Cancel count</BaseButton
                    >
                    <a
                        v-if="selected.adjustment"
                        href="/admin/stock-corrections/adjustments"
                        class="min-h-11 p-2 text-leaf-700 underline"
                        >View adjustments</a
                    >
                </div>
            </template>
        </div>
        <BaseModal
            v-model="newOpen"
            title="New count"
            :error="newOpen ? validation : ''"
            error-testid="new-count-error"
        >
            <form
                id="new-count-form"
                class="space-y-3"
                @submit.prevent="create"
            >
                <BaseSelect
                    label="Count scope"
                    :model-value="scope"
                    :options="scopeOptions"
                    :disabled="busy"
                    @update:model-value="setScope"
                />
                <BaseSelect
                    v-if="scope === 'category'"
                    v-model="category"
                    label="Category"
                    :options="categoryOptions"
                    :disabled="busy"
                />
                <BaseInput
                    v-if="scope === 'products'"
                    v-model="pickedCodes"
                    label="Barcodes (comma or space separated)"
                    :disabled="busy"
                />
                <p v-if="categoryError" role="alert">
                    {{ categoryError }}
                    <BaseButton @click="refreshCategories"
                        >Retry categories</BaseButton
                    >
                </p>
                <p class="text-sm text-muted">
                    Count at the opening reference time. Sales, deliveries,
                    returns and adjustments after that reference are preserved
                    when approved. If your shelf count already includes those
                    movements, start a fresh count at a quiet reference point.
                </p>
            </form>
            <template #footer>
                <BaseButton
                    variant="outline"
                    :disabled="busy"
                    @click="newOpen = false"
                    >Cancel</BaseButton
                >
                <BaseButton type="submit" form="new-count-form" :disabled="busy"
                    >Start count</BaseButton
                >
            </template>
        </BaseModal>
        <BaseModal
            v-model="uncountedErrorOpen"
            title="Count every line before submitting"
            subtitle="Enter a quantity for every highlighted row. Enter 0 for none."
            :closable="false"
            scrollable
        >
            <p class="text-sm text-danger-fg">{{ uncountedMessage }}</p>
            <template #footer>
                <BaseButton data-autofocus @click="acknowledgeUncounted"
                    >I understand</BaseButton
                >
            </template>
        </BaseModal>
        <ConfirmDialog :request="request" @answer="answer" />
        <ManagerOverrideDialog
            :model-value="isApprovalOpen"
            :request="approvalRequest"
            :summary="approvalSummary"
            note="You stay logged in; the approval applies to this count only."
            @approved="completeApproval"
            @cancel="cancelApproval"
            @update:model-value="(open) => !open && cancelApproval()"
        />
    </PageFrame>
</template>
<script setup lang="ts">
import { STOCK_COUNT_HELP, STOCK_COUNT_STATUS } from './stock-count-help';
import { useBarcodeCapture } from '@/composables/useBarcodeCapture';
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { onBeforeRouteLeave, useRouter } from 'vue-router';
import {
    ErrorCode,
    OverrideAction,
    STOCK_COUNT_LINE_MAX,
    StockCountStatus,
    formatQuantity,
    parseQuantity,
    quantityInput,
    type CreateStockCountRequest,
    type Paginated,
    type ProductView,
    type SaveStockCountRequest,
    type StockCountLineView,
    type StockCountView,
} from '@grocery-pos/contracts';
import api from '@/axios';
import BaseSelect from '@/components/ui/BaseSelect.vue';
import BaseTable from '@/components/ui/BaseTable.vue';
import StatusBadge from '@/components/ui/StatusBadge.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import type { TableHeader } from '@/components/ui/types';
import { ClipboardList } from '@lucide/vue';
import PageFrame from '@/components/ui/PageFrame.vue';
import PageCard from '@/components/ui/PageCard.vue';
import BaseModal from '@/components/ui/BaseModal.vue';
import SegmentedFilter from '@/components/ui/SegmentedFilter.vue';
import type { Breadcrumb } from '@/components/ui/page-primitives';
import { META_ITEM } from '@/components/User/details-meta';
import { stockCountLabel } from '@/components/User/Adjustments/stock-count-ref';
import {
    useAppliedFilters,
    useListFetch,
    useListPaging,
} from '@/composables/useListFetch';
import BaseButton from '@/components/ui/BaseButton.vue';
import BaseInput from '@/components/ui/BaseInput.vue';
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue';
import ManagerOverrideDialog from '@/components/User/Sales/ManagerOverrideDialog.vue';
import { useConfirm } from '@/composables/useConfirm';
import { useManagerApproval } from '@/composables/useManagerApproval';
import { useCategories } from '@/composables/useCategories';
import { apiErrorCode, apiErrorText } from '@/utils/api-error';
import { formatStoreDateTime } from '@/utils/datetime';
import { Color, useUIStore } from '@/stores/ui';
import { useAuthStore } from '@/stores/auth';
import { watch } from 'vue';
const router = useRouter();
const auth = useAuthStore();
const {
    categories,
    error: categoryError,
    refresh: refreshCategories,
} = useCategories();
const { request, answer, confirm } = useConfirm();
const uiStore = useUIStore();
const {
    isApprovalOpen,
    approvalRequest,
    approvalSummary,
    requestApproval,
    completeApproval,
    cancelApproval,
} = useManagerApproval();
const rows = ref<StockCountView[]>([]),
    selected = ref<StockCountView | null>(null),
    entries = ref<Record<string, string>>({});
const total = ref(0),
    newOpen = ref(false),
    busy = ref(false),
    dirty = ref(false),
    error = ref(''),
    validation = ref('');
const uncountedErrorOpen = ref(false),
    uncountedMessage = ref(''),
    highlightUncounted = ref(false);
const scope = ref<CreateStockCountRequest['scope']>('all'),
    category = ref(''),
    pickedCodes = ref(''),
    scan = ref('');
let generation = 0;
const scopeOptions: {
    label: string;
    value: CreateStockCountRequest['scope'];
}[] = [
    { label: 'All active products', value: 'all' },
    { label: 'Category', value: 'category' },
    { label: 'Picked barcodes', value: 'products' },
];
function setScope(value: string | null) {
    const match = scopeOptions.find((option) => option.value === value);
    if (match) scope.value = match.value;
}
const categoryOptions = computed(() => [
    { label: 'Choose category', value: '' },
    ...categories.value.map((row) => ({ label: row.name, value: row._id })),
]);
const listHeaders: TableHeader[] = [
    { key: 'reference', title: 'Count' },
    { key: 'createdAt', title: 'Opened' },
    { key: 'status', title: 'Status', help: STOCK_COUNT_HELP.status },
    {
        key: 'lines',
        title: 'Lines',
        align: 'right',
        help: STOCK_COUNT_HELP.lines,
    },
];
const listRows = computed(() =>
    rows.value.map((row) => ({ ...row, id: row._id })),
);
const lineHeaders = computed<TableHeader[]>(() => [
    { key: 'name', title: 'Product / batch' },
    {
        key: 'expectedQty',
        title: 'Opening',
        align: 'right',
        help: STOCK_COUNT_HELP.opening,
    },
    {
        key: 'currentQty',
        title: 'Current',
        align: 'right',
        help: STOCK_COUNT_HELP.current,
    },
    { key: 'countedQty', title: 'Counted', align: 'right' },
    {
        key: 'variance',
        title: 'Variance',
        align: 'right',
        help: STOCK_COUNT_HELP.variance,
    },
    ...(selected.value?.status === StockCountStatus.SUBMITTED
        ? [
              {
                  key: 'projected',
                  title: 'Projected balance',
                  align: 'right' as const,
                  help: STOCK_COUNT_HELP.projected,
              },
          ]
        : []),
]);
const lineRows = computed(() =>
    (selected.value?.lines ?? []).map((line) => ({ ...line, id: line._id })),
);
/** Shortage red, surplus green, exact or uncounted muted (#169). */
function varianceClass(variance: number | null): string {
    if (variance === null || variance === 0) return 'text-muted';
    return variance < 0
        ? 'font-bold text-danger-fg'
        : 'font-bold text-success-fg';
}
function varianceText(line: StockCountLineView): string {
    const variance = displayedVariance(line);
    if (variance === null) return 'Not counted';
    const text = formatQuantity(variance, line.unit);
    return variance > 0 ? `+${text}` : text;
}
function live(turn: number, owner: string | undefined) {
    return turn === generation && auth.user?.userId === owner;
}
watch(
    () => auth.user?.userId,
    () => {
        generation++;
        selected.value = null;
        rows.value = [];
        entries.value = {};
        uncountedErrorOpen.value = false;
        highlightUncounted.value = false;
        dirty.value = false;
        busy.value = false;
        cancelApproval();
    },
);
function accept(count: StockCountView) {
    if (selected.value?._id !== count._id) highlightUncounted.value = false;
    selected.value = count;
    entries.value = Object.fromEntries(
        count.lines.map((line) => [
            line._id,
            line.countedQty === undefined
                ? ''
                : quantityInput(line.countedQty, line.unit),
        ]),
    );
    dirty.value = false;
    validation.value = '';
}
/**
 * Runs one request. A failed load is an inline error with Reload; a failed
 * user action is an error toast, except a version conflict, which also
 * offers Reload because the count changed on the server.
 */
async function run(
    action: (turn: number, owner: string | undefined) => Promise<void>,
    kind: 'load' | 'action' = 'action',
) {
    if (busy.value) return;
    const turn = ++generation,
        owner = auth.user?.userId;
    busy.value = true;
    error.value = '';
    validation.value = '';
    try {
        await action(turn, owner);
    } catch (cause) {
        if (!live(turn, owner)) return;
        const text = apiErrorText(cause, 'Stock count could not be updated.');
        // A refused Start count stays in the dialog's error row (#282, #321).
        if (kind === 'action' && newOpen.value) {
            validation.value = text;
            return;
        }
        if (kind === 'action') uiStore.queueMessage(Color.ERROR, text);
        if (kind === 'load' || apiErrorCode(cause) === ErrorCode.CONFLICT)
            error.value = text;
    } finally {
        if (live(turn, owner)) busy.value = false;
    }
}
// The list (#585): BaseTable's pager, a status filter and inline Retry.
// '' is "All" (SegmentedFilter has no null) and sends no status.
const statusFilter = ref<StockCountStatus | ''>(statusFromQuery());
const statusOptions = [
    { label: 'All', value: '' as const },
    ...Object.values(StockCountStatus).map((value) => ({
        label: STOCK_COUNT_STATUS[value].label,
        value,
    })),
];
function statusFromQuery(): StockCountStatus | '' {
    const value = router.currentRoute?.value.query.status;
    return Object.values(StockCountStatus).find((s) => s === value) ?? '';
}
const { page, limit, search } = useListPaging(() => loadList(), 10);
const { applied, apply } = useAppliedFilters(
    () => ({ status: statusFilter.value }),
    search,
);
const {
    loading: listLoading,
    error: listError,
    load: loadList,
} = useListFetch(
    () =>
        api.get<Paginated<StockCountView>>('/stock-counts', {
            params: {
                page: page.value,
                limit: limit.value,
                ...(applied.value.status && { status: applied.value.status }),
            },
        }),
    (result) => {
        rows.value = result.data.data;
        total.value = result.data.totalItems;
    },
    'Stock counts could not be loaded.',
);
/** A chip applies on page 1 with one load and keeps `?status=` in step. */
function applyStatus() {
    const query = { ...(router.currentRoute?.value.query ?? {}) };
    if (statusFilter.value) query.status = statusFilter.value;
    else delete query.status;
    void router.replace({ query });
    apply();
}
// A `?status=` link arriving while the page is open (Home's To do, #583).
watch(
    () => router.currentRoute?.value.query.status,
    async () => {
        const next = statusFromQuery();
        if (selected.value) {
            // Leave the open count first, asking about unsaved entries.
            if (busy.value || !(await discardLocal())) {
                // Declined: the address names the count still shown.
                const query = { ...(router.currentRoute?.value.query ?? {}) };
                delete query.status;
                if (selected.value)
                    void router.replace({
                        query: { ...query, source: selected.value._id },
                    });
                return;
            }
            selected.value = null;
            dirty.value = false;
            statusFilter.value = next;
            apply();
            return;
        }
        if (next === applied.value.status) return;
        statusFilter.value = next;
        apply();
    },
);
async function refresh() {
    await loadList();
}
/** "Stock count 1A2B3C4D" (last 8 of the id), as adjustments name it. */
function countReference(countId: string): string {
    return stockCountLabel(`stock count ${countId}`);
}
function scopeText(count: StockCountView): string {
    if (count.scope === 'all') return 'All active products';
    if (count.scope === 'category') {
        const name = categories.value.find(
            (row) => row._id === count.category,
        )?.name;
        // Categories failed or are still loading: say so, no guessed name.
        return name ? `Category: ${name}` : 'Category (name unavailable)';
    }
    return 'Picked barcodes';
}
const breadcrumbs = computed<Breadcrumb[] | undefined>(() =>
    selected.value
        ? [
              { label: 'Stock counts' },
              { label: countReference(selected.value._id) },
          ]
        : undefined,
);
const pageTitle = computed(() =>
    selected.value ? countReference(selected.value._id) : undefined,
);
async function load(id: string) {
    await run(async (turn, owner) => {
        const { data } = await api.get<StockCountView>(`/stock-counts/${id}`);
        if (live(turn, owner)) accept(data);
    }, 'load');
}
async function retry() {
    if (busy.value) return;
    if (selected.value) {
        if (!(await discardLocal())) return;
        await load(selected.value._id);
    } else await refresh();
}
async function create() {
    await run(async (turn, owner) => {
        const body: CreateStockCountRequest = { scope: scope.value };
        if (scope.value === 'category') {
            if (!category.value) {
                validation.value = 'Choose a category.';
                return;
            }
            body.category = category.value;
        }
        if (scope.value === 'products') {
            const codes = [
                ...new Set(pickedCodes.value.split(/[\s,]+/).filter(Boolean)),
            ];
            if (!codes.length || codes.length > STOCK_COUNT_LINE_MAX) {
                validation.value = `Choose 1–${STOCK_COUNT_LINE_MAX} distinct barcodes.`;
                return;
            }
            const products: string[] = [];
            for (const EAN of codes) {
                const { data } = await api.get<ProductView>(
                    `/products/${encodeURIComponent(EAN)}`,
                );
                if (!live(turn, owner)) return;
                products.push(data._id);
            }
            body.products = products;
        }
        const { data } = await api.post<StockCountView>('/stock-counts', body);
        if (!live(turn, owner)) return;
        newOpen.value = false;
        accept(data);
    });
}
function patches(): SaveStockCountRequest | null {
    if (!selected.value) return null;
    const lines: SaveStockCountRequest['lines'] = [];
    for (const line of selected.value.lines) {
        const text = entries.value[line._id] ?? '';
        if (!text.trim()) {
            if (line.countedQty !== undefined) {
                validation.value =
                    'Previously saved quantities cannot be cleared; enter a count or cancel and restart.';
                return null;
            }
            continue;
        }
        const qty = parseQuantity(text, line.unit);
        if (
            qty === null ||
            qty < 0 ||
            !Number.isSafeInteger(qty - line.expectedQty)
        ) {
            validation.value = `Enter a valid nonnegative count for ${line.name} in its unit.`;
            return null;
        }
        if (qty !== line.countedQty)
            lines.push({ line: line._id, countedQty: qty });
    }
    return { version: selected.value.version, lines };
}
async function persist(
    turn: number,
    owner: string | undefined,
): Promise<boolean> {
    const body = patches();
    if (!body || !selected.value) return false;
    if (!body.lines.length) {
        dirty.value = false;
        return true;
    }
    const { data } = await api.patch<StockCountView>(
        `/stock-counts/${selected.value._id}`,
        body,
    );
    if (!live(turn, owner)) return false;
    accept(data);
    return true;
}
async function save() {
    await run(async (turn, owner) => {
        const before = selected.value?.version;
        if ((await persist(turn, owner)) && selected.value?.version !== before)
            uiStore.queueMessage(Color.SUCCESS, 'Count progress saved.');
    });
}
function lineLabel(line: StockCountLineView): string {
    if (!line.tracksExpiry) return line.name;
    if (line.batchNo) return `${line.name} (batch ${line.batchNo})`;
    return line.expiryDate
        ? `${line.name} (expires ${line.expiryDate})`
        : `${line.name} (no expiry)`;
}
function uncountedLines(): StockCountLineView[] {
    return (selected.value?.lines ?? []).filter(
        (line) => !(entries.value[line._id] ?? '').trim(),
    );
}
function needsCount(line: StockCountLineView): boolean {
    const qty = parseQuantity(entries.value[line._id] ?? '', line.unit);
    return (
        selected.value?.status === StockCountStatus.OPEN &&
        highlightUncounted.value &&
        (qty === null ||
            qty < 0 ||
            !Number.isSafeInteger(qty - line.expectedQty))
    );
}
async function acknowledgeUncounted() {
    uncountedErrorOpen.value = false;
    await nextTick();
    const first = uncountedLines()[0];
    if (first) document.getElementById(`count-${first._id}`)?.focus();
}
async function submit() {
    if (!selected.value) return;
    const blank = uncountedLines();
    if (blank.length) {
        const names = blank.slice(0, 3).map(lineLabel);
        validation.value = '';
        uncountedMessage.value = `Uncounted: ${names.join(', ')}${blank.length > 3 ? ` and ${blank.length - 3} more` : ''}.`;
        highlightUncounted.value = true;
        uncountedErrorOpen.value = true;
        return;
    }
    if (
        !(await confirm({
            title: 'Submit stock count?',
            message:
                'Every line is counted. Submission freezes these quantities for manager approval.',
            confirmLabel: 'Submit count',
        }))
    )
        return;
    await run(async (turn, owner) => {
        if (!(await persist(turn, owner)) || !selected.value) return;
        const { data } = await api.post<StockCountView>(
            `/stock-counts/${selected.value._id}/submit`,
            { version: selected.value.version },
        );
        if (live(turn, owner)) accept(data);
    });
}
async function cancel() {
    if (
        !selected.value ||
        !(await confirm({
            title: 'Cancel stock count?',
            message:
                'This count will remain in history and will not change stock.',
            confirmLabel: 'Cancel count',
        }))
    )
        return;
    await run(async (turn, owner) => {
        if (!selected.value) return;
        const { data } = await api.post<StockCountView>(
            `/stock-counts/${selected.value._id}/cancel`,
            { version: selected.value.version },
        );
        if (live(turn, owner)) accept(data);
    });
}
async function approve() {
    if (!selected.value || busy.value) return;
    const id = selected.value._id,
        version = selected.value.version,
        owner = auth.user?.userId,
        turn = generation;
    const token = await requestApproval(
        {
            action: OverrideAction.STOCK_COUNT,
            context: { stockCount: { countId: id, version } },
        },
        'Approve these exact stock-count variances. Later stock movements remain; a change that would make stock negative is refused.',
    );
    if (
        !token ||
        !live(turn, owner) ||
        selected.value?._id !== id ||
        selected.value.version !== version
    )
        return;
    await run(async (saveTurn, saveOwner) => {
        const { data } = await api.post<StockCountView>(
            `/stock-counts/${id}/approve`,
            { version },
            { headers: { 'X-Manager-Approval': token } },
        );
        if (live(saveTurn, saveOwner)) accept(data);
    });
}
function displayedVariance(line: StockCountLineView): number | null {
    const qty =
        selected.value?.status === StockCountStatus.OPEN
            ? parseQuantity(entries.value[line._id] ?? '', line.unit)
            : line.countedQty;
    return qty === null ||
        qty === undefined ||
        !Number.isSafeInteger(qty - line.expectedQty)
        ? null
        : qty - line.expectedQty;
}
function projected(line: StockCountLineView): string {
    if (line.countedQty === undefined || line.currentQty === undefined)
        return '—';
    const balance = line.currentQty + (line.countedQty - line.expectedQty);
    return Number.isSafeInteger(balance)
        ? formatQuantity(balance, line.unit)
        : 'Outside limits';
}
/**
 * Focuses the counted field of the line scanned (#214): with several
 * batches, the first one not yet counted. The scope is fixed, so a scan
 * never adds a line.
 */
function focusCode(code: string) {
    const lines = selected.value?.lines.filter((row) => row.EAN === code);
    if (!lines?.length) {
        uiStore.queueMessage(
            Color.ERROR,
            'Barcode is not in this count scope.',
            { durationMs: 5000 },
        );
        return;
    }
    const line =
        lines.find((row) => !(entries.value[row._id] ?? '').trim()) ?? lines[0];
    document.getElementById(`count-${line._id}`)?.focus();
}
function focusBarcode() {
    focusCode(scan.value.trim());
    scan.value = '';
}
// The scan box works only while focused; this works page-wide (#214).
useBarcodeCapture(focusCode, {
    enabled: () => selected.value?.status === StockCountStatus.OPEN,
});
async function discardLocal(): Promise<boolean> {
    return (
        !dirty.value ||
        (await confirm({
            title: 'Leave unsaved counts?',
            message:
                'Saved progress stays on the server; unsaved entries will be discarded.',
            confirmLabel: 'Discard unsaved entries',
            cancelLabel: 'Stay',
        }))
    );
}
async function back() {
    if (busy.value || !(await discardLocal())) return;
    selected.value = null;
    dirty.value = false;
    await refresh();
}
onBeforeRouteLeave(
    async () =>
        !auth.isAuthenticated ||
        (!busy.value && !isApprovalOpen.value && (await discardLocal())),
);
const unload = (event: BeforeUnloadEvent) => {
    if (dirty.value || busy.value) {
        event.preventDefault();
        event.returnValue = '';
    }
};
// The Stock corrections section's "New count" (#580) arrives as `?new=1`:
// back to the list (asking about unsaved entries), then the New count
// dialog (#585), and the address without it.
async function newFromQuery(flag: unknown) {
    if (flag !== '1') return;
    const query = { ...(router.currentRoute?.value.query ?? {}) };
    delete query.new;
    void router.replace({ query });
    if (selected.value) {
        await back();
        if (selected.value) {
            // Declined: the open count stays, addressed as its deep link
            // (`?source=`), so a reload opens it again.
            void router.replace({
                query: { ...query, source: selected.value._id },
            });
            return;
        }
    }
    if (selected.value) return;
    validation.value = '';
    newOpen.value = true;
}
watch(() => router.currentRoute?.value.query.new, newFromQuery);
onMounted(() => {
    window.addEventListener('beforeunload', unload);
    const source = router.currentRoute?.value.query.source;
    if (typeof source === 'string' && /^[a-f0-9]{24}$/i.test(source))
        void load(source);
    else void refresh();
    void newFromQuery(router.currentRoute?.value.query.new);
});
onBeforeUnmount(() => {
    generation++;
    window.removeEventListener('beforeunload', unload);
    cancelApproval();
});
</script>
