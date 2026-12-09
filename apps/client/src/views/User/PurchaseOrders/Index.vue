<template>
    <PageFrame :breadcrumbs="breadcrumbs" :title="pageTitle">
        <template v-if="editing && current" #badge>
            <StatusBadge
                :status="current.status"
                :map="PURCHASE_ORDER_STATUS"
                data-testid="po-title-status"
            />
        </template>
        <template #actions>
            <template v-if="editing">
                <BaseButton
                    size="sm"
                    variant="outline"
                    :disabled="busy"
                    @click="closeEditor"
                    >Back to list</BaseButton
                >
                <template v-if="isDraft">
                    <BaseButton
                        size="sm"
                        :variant="sendReady ? 'outline' : 'primary'"
                        :disabled="busy"
                        @click="saveDraft"
                        >Save draft</BaseButton
                    >
                    <BaseButton
                        v-if="current"
                        size="sm"
                        :variant="sendReady ? 'primary' : 'outline'"
                        :disabled="busy || dirty"
                        @click="send"
                        >Mark as sent</BaseButton
                    >
                </template>
                <BaseButton
                    v-if="isOpen"
                    size="sm"
                    :disabled="busy"
                    @click="openReceive"
                    >Receive</BaseButton
                >
                <BaseButton
                    v-if="current && (isDraft || isOpen)"
                    size="sm"
                    variant="outline"
                    :disabled="busy"
                    @click="cancelOrder"
                    >Cancel order</BaseButton
                >
                <p
                    v-if="isDraft && current && dirty"
                    class="basis-full text-right text-sm text-muted"
                    data-testid="po-send-hint"
                >
                    Save the draft before marking it as sent.
                </p>
            </template>
        </template>
        <PageCard>
            <div v-if="!editing" class="space-y-4 p-5">
                <!-- Capture: "All" drops a supplier deep link before the
                     chip applies (a re-picked All emits nothing). -->
                <div @click.capture="onChipClick">
                    <SegmentedFilter
                        v-model="statusFilter"
                        label="Status"
                        :options="statusOptions"
                        @update:model-value="applyStatus"
                    />
                </div>
                <p
                    v-if="applied.supplier"
                    class="text-sm text-muted"
                    data-testid="deep-link-note"
                >
                    Showing orders from
                    {{ linkedSupplierName || 'this supplier' }}
                </p>
                <BaseTable
                    v-model:page="page"
                    v-model:items-per-page="limit"
                    :headers="headers"
                    :items="rows"
                    :loading="listLoading"
                    :error="listError"
                    empty-text="No purchase orders"
                    :items-length="totalItems"
                    row-click
                    row-hint="Press Enter to open the order"
                    @click:row="open"
                    @retry="load"
                >
                    <template #cell-reference="{ item }">
                        <span class="whitespace-nowrap">{{
                            purchaseOrderReference(item._id)
                        }}</span>
                        <!-- Phones (#627): the hidden columns on a second line. -->
                        <span
                            class="block text-xs text-muted sm:hidden"
                            data-testid="row-meta"
                            >{{ supplierLabel(item) }} ·
                            {{ formatDate(item.createdAt) }} ·
                            {{ formatCurrency(item.expectedTotal) }}</span
                        >
                    </template>
                    <template #cell-createdAt="{ item }">
                        {{ formatDate(item.createdAt) }}
                    </template>
                    <template #cell-supplier="{ item }">
                        {{ supplierLabel(item) }}
                    </template>
                    <template #cell-status="{ item }">
                        <StatusBadge
                            :status="item.status"
                            :map="PURCHASE_ORDER_STATUS"
                            data-testid="po-status"
                        />
                        <span
                            v-if="draftSendBlockers(item).length"
                            class="block text-xs font-medium text-amber-700"
                            >Needs review before sending</span
                        >
                    </template>
                    <template #cell-lines="{ item }">
                        {{ item.lines.length }}
                    </template>
                    <template #cell-expectedTotal="{ item }">
                        {{ formatCurrency(item.expectedTotal) }}
                    </template>
                </BaseTable>
            </div>
            <template v-else>
                <div
                    v-if="isDraft"
                    class="px-5 py-4 bg-paper border-b border-line grid grid-cols-1 md:grid-cols-2 gap-3"
                    data-testid="po-top-band"
                >
                    <SupplierSelect v-model="supplier" :disabled="busy" />
                    <BaseInput
                        v-model="note"
                        label="Note (optional)"
                        :maxlength="PURCHASE_ORDER_LIMITS.NOTE"
                        :disabled="busy"
                    />
                </div>
                <div v-else-if="current" class="px-5 py-4 border-b border-line">
                    <div class="flex items-start justify-between gap-4">
                        <h2
                            class="min-w-0 break-words text-base"
                            :class="
                                current.supplier
                                    ? 'font-bold'
                                    : 'font-medium text-muted'
                            "
                            data-testid="details-heading"
                        >
                            {{ supplierLabel(current) }}
                        </h2>
                        <div
                            class="shrink-0 text-base font-bold text-leaf-600 num"
                            data-testid="details-total"
                        >
                            {{ formatCurrency(current.expectedTotal) }}
                        </div>
                    </div>
                    <ul
                        class="mt-1 flex flex-wrap items-center text-sm text-muted"
                        data-testid="details-meta"
                    >
                        <li :class="META_ITEM">
                            Created {{ formatStoreDateTime(current.createdAt) }}
                        </li>
                        <li v-if="current.createdBy" :class="META_ITEM">
                            by {{ current.createdBy.name }}
                        </li>
                        <li v-if="current.closedShort" :class="META_ITEM">
                            Closed short
                        </li>
                        <li
                            v-if="current.receipts.length && canViewReceipts"
                            :class="META_ITEM"
                        >
                            <button
                                type="button"
                                class="rounded text-leaf-700 underline hover:text-ink focus-ring"
                                @click="viewReceipts(current._id)"
                            >
                                View receipts
                            </button>
                        </li>
                    </ul>
                    <p
                        v-if="current.note"
                        class="mt-1 text-sm text-muted break-words"
                        data-testid="details-note"
                    >
                        Note: {{ current.note }}
                    </p>
                </div>
                <div
                    v-if="blockers.length || validation"
                    class="space-y-3 px-5 pt-4"
                >
                    <div
                        v-if="blockers.length"
                        role="status"
                        class="rounded-control border border-warning-border bg-warning-bg p-3 text-sm text-warning-fg"
                    >
                        <p class="font-medium">
                            This draft can't be sent as it stands.
                        </p>
                        <p v-for="text in blockers" :key="text">{{ text }}</p>
                        <p>
                            Choose an active supplier or remove the archived
                            products, then save.
                        </p>
                    </div>
                    <p
                        v-if="validation"
                        role="alert"
                        class="text-sm text-danger-fg"
                    >
                        {{ validation }}
                    </p>
                </div>
                <div
                    v-if="isDraft"
                    class="flex items-center justify-between gap-3 px-5 py-3 border-b border-line"
                    data-testid="po-lines-header"
                >
                    <h2 class="text-base font-bold">Lines</h2>
                    <BaseButton
                        size="sm"
                        class="min-h-11"
                        :disabled="busy"
                        data-testid="po-add-product"
                        @click="openAddLine(null)"
                    >
                        <Plus class="w-4 h-4" aria-hidden="true" />
                        Add product
                    </BaseButton>
                </div>
                <div :class="poLinesTable.wrap">
                    <table role="table" :class="poLinesTable.table">
                        <thead role="rowgroup" :class="poLinesTable.head">
                            <tr role="row" :class="draftTable.headRow">
                                <th
                                    role="columnheader"
                                    scope="col"
                                    :class="draftTable.th"
                                >
                                    Product
                                </th>
                                <th
                                    role="columnheader"
                                    scope="col"
                                    :class="draftTable.thNum"
                                >
                                    <span
                                        class="inline-flex items-center gap-0.5"
                                        data-column-help
                                    >
                                        Ordered
                                        <InfoTooltip
                                            class="-my-3 -ml-3"
                                            label="About Ordered"
                                            >{{
                                                PURCHASE_ORDER_HELP.ordered
                                            }}</InfoTooltip
                                        >
                                    </span>
                                </th>
                                <th
                                    v-if="!isDraft"
                                    role="columnheader"
                                    scope="col"
                                    :class="draftTable.thNum"
                                >
                                    Received
                                </th>
                                <th
                                    v-if="!isDraft"
                                    role="columnheader"
                                    scope="col"
                                    :class="draftTable.thNum"
                                >
                                    Outstanding
                                </th>
                                <th
                                    role="columnheader"
                                    scope="col"
                                    :class="draftTable.thNum"
                                >
                                    <span
                                        class="inline-flex items-center gap-0.5"
                                        data-column-help
                                    >
                                        Expected cost
                                        <InfoTooltip
                                            class="-my-3 -ml-3"
                                            label="About Expected cost"
                                            >{{
                                                PURCHASE_ORDER_HELP.expectedCost
                                            }}</InfoTooltip
                                        >
                                    </span>
                                </th>
                                <th
                                    v-if="isDraft"
                                    role="columnheader"
                                    scope="col"
                                    :class="draftTable.thNum"
                                >
                                    Line total
                                </th>
                                <th
                                    v-if="isDraft"
                                    role="columnheader"
                                    scope="col"
                                    :class="draftTable.thNum"
                                >
                                    Actions
                                </th>
                            </tr>
                        </thead>
                        <tbody
                            v-if="isDraft"
                            role="rowgroup"
                            :class="poLinesTable.body"
                        >
                            <tr
                                v-if="draft.length === 0"
                                role="row"
                                :class="poLinesTable.empty"
                            >
                                <td
                                    role="cell"
                                    colspan="5"
                                    :class="poLinesTable.emptyCell"
                                    data-testid="po-no-lines"
                                >
                                    <p class="font-bold text-ink">
                                        No products yet
                                    </p>
                                    <p class="mt-1 text-sm text-muted">
                                        Scan a barcode or click Add product.
                                    </p>
                                    <BaseButton
                                        size="sm"
                                        :class="poLinesTable.emptyAdd"
                                        :disabled="busy"
                                        data-testid="po-empty-add"
                                        @click="openAddLine(null)"
                                    >
                                        <Plus
                                            class="w-4 h-4"
                                            aria-hidden="true"
                                        />
                                        Add product
                                    </BaseButton>
                                </td>
                            </tr>
                            <tr
                                v-for="(line, index) in draft"
                                :key="line.product"
                                role="row"
                                :class="poLinesTable.row"
                            >
                                <td role="cell" :class="poLinesTable.tdName">
                                    {{ line.name }}
                                    <span
                                        class="block text-xs font-normal text-muted num"
                                        >{{ line.EAN }}</span
                                    >
                                </td>
                                <td
                                    role="cell"
                                    :class="poLinesTable.tdNum"
                                    data-label="Ordered"
                                >
                                    <BaseInput
                                        v-model="line.quantity"
                                        class="min-w-24"
                                        :data-scan-line="line.product"
                                        numeric
                                        :aria-label="`Ordered quantity (${unitLabel(line.unit)}) for ${line.name}`"
                                        :inputmode="
                                            decimalUnit(line.unit)
                                                ? 'decimal'
                                                : 'numeric'
                                        "
                                        :error="lineErrors[index]?.quantity"
                                        :disabled="busy"
                                    />
                                </td>
                                <td
                                    role="cell"
                                    :class="poLinesTable.tdNum"
                                    data-label="Expected cost"
                                >
                                    <BaseInput
                                        v-model="line.cost"
                                        class="min-w-28"
                                        numeric
                                        :aria-label="`Expected unit cost (₱/${unitLabel(line.unit)}) for ${line.name}`"
                                        inputmode="decimal"
                                        :error="lineErrors[index]?.cost"
                                        :disabled="busy"
                                        @update:model-value="
                                            editedCosts.add(line)
                                        "
                                    />
                                </td>
                                <td
                                    role="cell"
                                    :class="poLinesTable.tdNum"
                                    data-label="Line total"
                                    data-testid="po-line-total"
                                >
                                    {{
                                        lineTotal(line) === null
                                            ? '—'
                                            : formatCurrency(lineTotal(line)!)
                                    }}
                                </td>
                                <td
                                    role="cell"
                                    :class="draftTable.tdActions"
                                    v-bind="{ class: poLinesTable.tdActions }"
                                >
                                    <DraftRowActions
                                        :editable="false"
                                        :delete-label="`Remove ${line.name}`"
                                        :disabled="busy"
                                        @delete="removeLine(index)"
                                    />
                                </td>
                            </tr>
                        </tbody>
                        <tbody
                            v-else-if="current"
                            role="rowgroup"
                            :class="poLinesTable.body"
                        >
                            <tr
                                v-for="line in current.lines"
                                :key="line._id"
                                role="row"
                                :class="poLinesTable.row"
                            >
                                <td role="cell" :class="poLinesTable.tdName">
                                    {{ line.name }}
                                    <span
                                        class="block text-xs font-normal text-muted num"
                                        >{{ line.EAN }}</span
                                    >
                                </td>
                                <td
                                    role="cell"
                                    :class="poLinesTable.tdNum"
                                    data-label="Ordered"
                                >
                                    {{
                                        formatQuantity(
                                            line.orderedQty,
                                            line.unit,
                                        )
                                    }}
                                </td>
                                <td
                                    role="cell"
                                    :class="poLinesTable.tdNum"
                                    data-label="Received"
                                >
                                    {{
                                        formatQuantity(
                                            line.receivedQty,
                                            line.unit,
                                        )
                                    }}
                                </td>
                                <td
                                    role="cell"
                                    :class="poLinesTable.tdNum"
                                    data-label="Outstanding"
                                >
                                    {{
                                        formatQuantity(
                                            line.outstandingQty,
                                            line.unit,
                                        )
                                    }}
                                </td>
                                <td
                                    role="cell"
                                    :class="poLinesTable.tdNum"
                                    data-label="Expected cost"
                                >
                                    {{ formatCurrency(line.expectedCost) }}/{{
                                        unitLabel(line.unit)
                                    }}
                                </td>
                            </tr>
                        </tbody>
                        <tfoot
                            role="rowgroup"
                            :class="poLinesTable.foot"
                            data-testid="po-expected-total"
                        >
                            <tr role="row" :class="poLinesTable.footRow">
                                <th
                                    role="rowheader"
                                    scope="row"
                                    :colspan="isDraft ? 3 : 4"
                                    :class="poLinesTable.footLabel"
                                >
                                    Expected total
                                </th>
                                <td
                                    role="cell"
                                    class="py-3 px-5 text-right num"
                                >
                                    {{
                                        formatCurrency(
                                            isDraft
                                                ? draftTotal(draft)
                                                : (current?.expectedTotal ?? 0),
                                        )
                                    }}
                                </td>
                                <td
                                    v-if="isDraft"
                                    role="cell"
                                    :class="poLinesTable.footFiller"
                                />
                            </tr>
                        </tfoot>
                    </table>
                </div>
            </template>

            <AddLineDialog
                v-model="addingLine"
                :lines="draft"
                :scanned="scannedProduct"
                @save="saveLine"
            />
            <BaseModal
                v-model="receiving"
                :error="receiveError"
                error-testid="receive-error"
                title="Receive purchase order"
                :closable="!busy"
                max-width="48rem"
                scrollable
            >
                <div class="space-y-3">
                    <p class="text-sm text-muted">
                        Enter what arrived, at the invoice's actual unit cost.
                        Leave a quantity blank or 0 to skip a line. Extra goods
                        beyond the outstanding quantity go through a normal
                        restock.
                    </p>
                    <div
                        v-for="(line, index) in receipt"
                        :key="line.line"
                        class="border-t border-line pt-2 space-y-2"
                    >
                        <p class="text-sm font-medium">
                            {{ line.name }} · outstanding
                            <span class="num">{{
                                formatQuantity(line.outstandingQty, line.unit)
                            }}</span>
                        </p>
                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <BaseInput
                                v-model="line.quantity"
                                :label="`Received (${unitLabel(line.unit)})`"
                                :inputmode="
                                    decimalUnit(line.unit)
                                        ? 'decimal'
                                        : 'numeric'
                                "
                                :error="receiptErrs[index]?.quantity"
                                :disabled="busy"
                            />
                            <BaseInput
                                v-model="line.cost"
                                :label="`Actual unit cost (₱/${unitLabel(line.unit)})`"
                                inputmode="decimal"
                                :error="receiptErrs[index]?.cost"
                                :disabled="busy"
                            />
                        </div>
                        <p class="text-xs text-muted num">
                            Expected {{ formatCurrency(line.expectedCost) }} ·
                            {{ varianceText(line) }}
                        </p>
                        <div
                            v-if="line.tracksExpiry"
                            class="grid grid-cols-1 sm:grid-cols-2 gap-3"
                        >
                            <BaseInput
                                v-model="line.expiryDate"
                                type="date"
                                label="Expiry date (required)"
                                :error="receiptErrs[index]?.expiryDate"
                                :disabled="busy"
                            />
                            <BaseInput
                                v-model="line.batchNo"
                                label="Batch number (optional)"
                                :maxlength="EXPIRY_LIMITS.BATCH_NO"
                                :disabled="busy"
                            />
                        </div>
                    </div>
                    <BaseInput
                        v-model="invoiceNumber"
                        label="Supplier invoice / DR number (optional)"
                        :maxlength="SUPPLIER_LIMITS.INVOICE"
                        :disabled="busy"
                    />
                    <BaseInput
                        v-model="description"
                        label="Description (optional)"
                        :maxlength="STRING_LIMITS.DESCRIPTION"
                        :disabled="busy"
                    />
                </div>
                <template #footer>
                    <BaseButton
                        variant="outline"
                        :disabled="busy"
                        @click="receiving = false"
                        >Close</BaseButton
                    >
                    <BaseButton :disabled="busy" @click="submitReceive">
                        {{ busy ? 'Receiving…' : 'Record receipt' }}
                    </BaseButton>
                </template>
            </BaseModal>
            <ConfirmDialog :request="confirmRequest" @answer="answerConfirm" />
        </PageCard>
    </PageFrame>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import {
    EXPIRY_LIMITS,
    OPEN_PURCHASE_ORDER_STATUSES,
    draftSendBlockers,
    purchaseOrderReference,
    PURCHASE_ORDER_LIMITS,
    PurchaseOrderStatus,
    quantityAmount,
    STRING_LIMITS,
    SUPPLIER_LIMITS,
    formatQuantity,
    parseQuantity,
    quantityInput,
    quantityScale,
    UnitOfMeasure as Unit,
    unitLabel,
    unitOf,
    type Paginated,
    type ProductCostView,
    type ProductView,
    type PurchaseOrderView,
    type UnitOfMeasure,
} from '@grocery-pos/contracts';
import { useRouter } from 'vue-router';
import api from '@/axios';
import PageCard from '@/components/ui/PageCard.vue';
import PageFrame from '@/components/ui/PageFrame.vue';
import DraftRowActions from '@/components/ui/DraftRowActions.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import StatusBadge from '@/components/ui/StatusBadge.vue';
import BaseInput from '@/components/ui/BaseInput.vue';
import SegmentedFilter from '@/components/ui/SegmentedFilter.vue';
import BaseTable from '@/components/ui/BaseTable.vue';
import InfoTooltip from '@/components/ui/InfoTooltip.vue';
import {
    useAppliedFilters,
    useListFetch,
    useListPaging,
} from '@/composables/useListFetch';
import BaseModal from '@/components/ui/BaseModal.vue';
import AddLineDialog from '@/components/User/PurchaseOrder/AddLineDialog.vue';
import { anyModalOpen } from '@/components/ui/modal-stack';
import { Plus } from '@lucide/vue';
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue';
import { draftTable } from '@/components/ui/draft-table';
import { poLinesTable } from '@/components/User/PurchaseOrder/lines-table';
import type { Breadcrumb } from '@/components/ui/page-primitives';
import { META_ITEM } from '@/components/User/details-meta';
import { useAuthStore } from '@/stores/auth';
import { formatStoreDateTime } from '@/utils/datetime';
import { canOpenRoute, type RouteAccessMeta } from '@/router/access';
import SupplierSelect from '@/components/User/Supplier/SupplierSelect.vue';
import { zeroCostRequest } from '@/components/User/Restock/validation';
import {
    STATUS_LABELS,
    PURCHASE_ORDER_STATUS,
    costVariance,
    draftLineErrors,
    draftLinesOf,
    draftTotal,
    newReceiveKey,
    receiptErrors,
    receiptForm,
    receivedLines,
    toPurchaseOrderBody,
    toReceiveBody,
    type PurchaseOrderDraftLine,
    type ReceiptFormLine,
    PURCHASE_ORDER_HELP,
} from '@/components/User/PurchaseOrder/purchase-order';
import { useConfirm } from '@/composables/useConfirm';
import { lookupSupplierName } from '@/composables/supplier-name';
import { useUnsavedDraftsGuard } from '@/composables/useDrafts';
import {
    lookupActiveBarcode,
    useBarcodeCapture,
} from '@/composables/useBarcodeCapture';
import { usePurchaseOrderPrefillStore } from '@/stores/purchaseOrderPrefill';
import { Color, useUIStore } from '@/stores/ui';
import {
    centavosToPesoInput,
    formatCurrency,
    parsePesos,
} from '@/utils/currency';
import { apiErrorBody, apiErrorText } from '@/utils/api-error';

const ui = useUIStore();
const {
    request: confirmRequest,
    confirm,
    answer: answerConfirm,
} = useConfirm();

let unmounted = false;
onBeforeUnmount(() => {
    unmounted = true;
});

// ---------------------------------------------------------------- list
const headers = [
    { key: 'reference', title: 'Order' },
    { key: 'createdAt', title: 'Created', hideBelow: 'sm' as const },
    { key: 'supplier', title: 'Supplier', hideBelow: 'sm' as const },
    { key: 'status', title: 'Status', help: PURCHASE_ORDER_HELP.status },
    {
        key: 'lines',
        title: 'Lines',
        align: 'right' as const,
        help: PURCHASE_ORDER_HELP.lines,
        hideBelow: 'md' as const,
    },
    {
        key: 'expectedTotal',
        title: 'Expected total',
        align: 'right' as const,
        help: PURCHASE_ORDER_HELP.expectedTotal,
        hideBelow: 'sm' as const,
    },
];
const router = useRouter();
const rows = ref<PurchaseOrderView[]>([]);
const totalItems = ref(0);
// Chips (#261): '' is "All" (SegmentedFilter has no null) and sends no status.
// `?status=` (Home's To do, #583) picks the chip the page opens with.
// Pure (#620): watchers call these outside setup, so no useRouter() here.
function statusQuery(candidate: unknown): PurchaseOrderStatus | '' {
    return (
        Object.values(PurchaseOrderStatus).find((s) => s === candidate) ?? ''
    );
}
const statusFilter = ref<PurchaseOrderStatus | ''>(
    statusQuery(router.currentRoute?.value.query.status),
);
const statusOptions = [
    { label: 'All', value: '' as const },
    ...Object.values(PurchaseOrderStatus).map((value) => ({
        label: STATUS_LABELS[value],
        value,
    })),
];
const { page, limit, search } = useListPaging(() => load(), 10);
/** `?supplier=<id>`, a supplier's "View orders" (#584). */
function supplierQuery(candidate: unknown): string {
    return typeof candidate === 'string' && /^[a-f0-9]{24}$/i.test(candidate)
        ? candidate
        : '';
}
const supplierFilter = ref(
    supplierQuery(router.currentRoute?.value.query.supplier),
);
/** The linked supplier's name: from its loaded orders, else looked up. */
const linkedSupplierName = ref('');
const { applied, apply } = useAppliedFilters(
    () => ({ status: statusFilter.value, supplier: supplierFilter.value }),
    search,
);
/** A chip applies on page 1 with one load and keeps `?status=` in step. */
function applyStatus() {
    const query = { ...(router.currentRoute?.value.query ?? {}) };
    if (statusFilter.value) query.status = statusFilter.value;
    else delete query.status;
    // onChipClick may have just dropped the supplier link.
    if (!supplierFilter.value) delete query.supplier;
    void router.replace({ query });
    apply();
}
/** "All" clears the supplier deep link too (#584), in the same load. */
function onChipClick(event: MouseEvent) {
    const chip = (event.target as Element | null)?.closest('button');
    if (!supplierFilter.value || chip?.getAttribute('data-value') !== '')
        return;
    supplierFilter.value = '';
    linkedSupplierName.value = '';
    const query = { ...(router.currentRoute?.value.query ?? {}) };
    delete query.supplier;
    void router.replace({ query });
    // A re-picked All emits nothing, so apply here; otherwise the chip does.
    if (statusFilter.value === '') apply();
}
const {
    loading: listLoading,
    error: listError,
    load,
} = useListFetch(
    () =>
        api.get<Paginated<PurchaseOrderView>>('/purchase-orders', {
            params: {
                page: page.value,
                limit: limit.value,
                ...(applied.value.status && { status: applied.value.status }),
                ...(applied.value.supplier && {
                    supplier: applied.value.supplier,
                }),
            },
        }),
    (result) => {
        const linked = result.data.data.find(
            (po) => po.supplier?._id === applied.value.supplier,
        )?.supplier?.name;
        if (linked) linkedSupplierName.value = linked;
        rows.value = result.data.data;
        totalItems.value = result.data.totalItems;
    },
    'Unable to load purchase orders.',
);

function supplierLabel(po: PurchaseOrderView) {
    if (!po.supplier) return 'Unknown supplier';
    return po.supplier.isActive
        ? po.supplier.name
        : `${po.supplier.name} (archived)`;
}
function formatDate(value: string) {
    return new Date(value).toLocaleString();
}
function decimalUnit(unit?: UnitOfMeasure) {
    return quantityScale(unit) === 1000;
}

// ---------------------------------------------------------------- editor
const editing = ref(false);
const current = ref<PurchaseOrderView | null>(null);
const supplier = ref<string | number | null>('');
const note = ref('');
const draft = ref<PurchaseOrderDraftLine[]>([]);
const saved = ref('');
// Pending defaults belong to one editor generation, not merely a product id.
let editorGeneration = 0;
const editedCosts = new WeakSet<PurchaseOrderDraftLine>();
const busy = ref(false);
const validation = ref('');
const lineErrors = ref<Record<number, Record<string, string>>>({});

const isDraft = computed(
    () =>
        editing.value &&
        (!current.value || current.value.status === PurchaseOrderStatus.DRAFT),
);
const blockers = computed(() =>
    current.value ? draftSendBlockers(current.value) : [],
);
function viewReceipts(id: string) {
    void router.push({ name: 'Restocks', query: { purchaseOrder: id } });
}
/**
 * The editor's trail (#173): Purchase orders › its reference (or "New").
 * The list crumb is text, not a link: "Back to list" leaves the editor,
 * through its unsaved-changes question.
 */
const breadcrumbs = computed<Breadcrumb[] | undefined>(() =>
    editing.value
        ? [
              { label: 'Purchase orders' },
              {
                  label: current.value
                      ? purchaseOrderReference(current.value._id)
                      : 'New purchase order',
              },
          ]
        : undefined,
);
/** Editor title (#275): "New purchase order" or the order's reference. */
const pageTitle = computed(() =>
    editing.value
        ? current.value
            ? purchaseOrderReference(current.value._id)
            : 'New purchase order'
        : undefined,
);
const authStore = useAuthStore();
// Offered only to whoever the router lets onto Restock History.
const canViewReceipts = computed(() =>
    canOpenRoute(
        router.resolve({ name: 'Restocks' }).meta as RouteAccessMeta,
        authStore.user?.roles ?? [],
    ),
);
/** A draft line's total in centavos, or null while qty/cost are invalid. */
function lineTotal(line: PurchaseOrderDraftLine): number | null {
    const qty = parseQuantity(line.quantity, line.unit);
    const cost = parsePesos(line.cost);
    return qty && cost !== null ? quantityAmount(cost, qty, line.unit) : null;
}
const isOpen = computed(
    () =>
        !!current.value &&
        OPEN_PURCHASE_ORDER_STATUSES.includes(current.value.status),
);
const snapshot = () =>
    JSON.stringify({ s: supplier.value, n: note.value, d: draft.value });
const dirty = computed(() => isDraft.value && snapshot() !== saved.value);
/** A saved, unchanged draft: Mark as sent is the primary action. */
const sendReady = computed(() => !!current.value && !dirty.value);

useUnsavedDraftsGuard({
    count: () => (dirty.value ? Math.max(1, draft.value.length) : 0),
    saving: () => busy.value,
    confirm,
});

function show(po: PurchaseOrderView | null, lines: PurchaseOrderDraftLine[]) {
    editorGeneration++;
    current.value = po;
    supplier.value = po?.supplier?._id ?? '';
    note.value = po?.note ?? '';
    draft.value = lines;
    validation.value = '';
    lineErrors.value = {};
    saved.value = po ? snapshot() : JSON.stringify({ s: '', n: '', d: [] });
    editing.value = true;
}
function startNew(lines: PurchaseOrderDraftLine[]) {
    show(null, lines);
}
function open(po: PurchaseOrderView) {
    show(po, draftLinesOf(po));
}
async function closeEditor() {
    if (
        dirty.value &&
        !(await confirm({
            title: 'Discard changes?',
            message: 'The purchase order draft has unsaved changes.',
            confirmLabel: 'Discard',
            danger: true,
        }))
    )
        return;
    editorGeneration++;
    editing.value = false;
    current.value = null;
    draft.value = [];
    void load();
}
function removeLine(index: number) {
    draft.value = draft.value.filter((_, i) => i !== index);
    lineErrors.value = {};
}

// ------------------------------------------------ add / edit a line (#284)
const addingLine = ref(false);
const scannedProduct = ref<ProductView | null>(null);
function openAddLine(product: ProductView | null) {
    scannedProduct.value = product;
    addingLine.value = true;
}
/** A dialog's line: updates the product's line, else appends it. */
function saveLine(line: PurchaseOrderDraftLine) {
    validation.value = '';
    const existing = draft.value.find((l) => l.product === line.product);
    if (existing) {
        existing.quantity = line.quantity;
        existing.cost = line.cost;
        editedCosts.add(existing);
    } else draft.value = [...draft.value, line];
    lineErrors.value = {};
}

/** Focuses a draft line's ordered quantity field. */
async function focusQuantity(product: string) {
    await nextTick();
    [...document.querySelectorAll<HTMLInputElement>('input[data-scan-line]')]
        .find((el) => el.dataset.scanLine === product)
        ?.focus();
}

/**
 * A page-wide scan on a DRAFT (#214, #284): a product not on the order
 * opens the Add product dialog with it picked; one already on it gets +1
 * piece. A measured unit (KG/G/L) is never counted up: its quantity field
 * takes the focus so the weight is typed. Locked orders ignore scans.
 */
async function onScan(code: string) {
    let found;
    try {
        found = await lookupActiveBarcode(code);
    } catch (cause) {
        if (!unmounted)
            ui.queueMessage(
                Color.ERROR,
                apiErrorText(cause, 'Could not look up the barcode.'),
            );
        return;
    }
    // The lookup may answer after the dialog (or another modal) opened.
    if (
        unmounted ||
        !isDraft.value ||
        busy.value ||
        addingLine.value ||
        anyModalOpen.value
    )
        return;
    if (found.kind === 'archived') {
        ui.queueMessage(Color.ERROR, 'Product archived');
        return;
    }
    if (found.kind === 'unknown') {
        ui.queueMessage(Color.ERROR, 'Product not found');
        return;
    }
    const product = found.product;
    const unit = unitOf(product.unit);
    const piece = unit === Unit.PIECE;
    validation.value = '';
    const existing = draft.value.find((line) => line.product === product._id);
    if (existing) {
        const qty = parseQuantity(existing.quantity, unit);
        if (piece && (existing.quantity.trim() === '' || qty !== null))
            existing.quantity = quantityInput((qty ?? 0) + 1, unit);
        else await focusQuantity(product._id);
        return;
    }
    openAddLine(product);
}
// Scans apply one at a time, in order; a scan while the dialog is open is
// ignored (#284).
let scans: Promise<void> = Promise.resolve();
useBarcodeCapture(
    (code) => {
        scans = scans.then(() => onScan(code));
    },
    { enabled: () => isDraft.value && !busy.value && !addingLine.value },
);

/** Known latest costs fill this draft's original untouched lines only. */
async function prefillCosts() {
    const generation = editorGeneration;
    const before = new Map(
        draft.value.map((line) => [line.product, { line, cost: line.cost }]),
    );
    if (!before.size) return;
    const isCurrent = () =>
        !unmounted && generation === editorGeneration && isDraft.value;
    try {
        const result = await api.get<ProductCostView[]>('/suppliers/costs', {
            params: { products: [...before.keys()].join(',') },
        });
        if (!isCurrent()) return;
        for (const row of result.data) {
            const original = before.get(row.product);
            if (!original || row.lastCost === undefined) continue;
            const { line, cost } = original;
            if (
                !draft.value.includes(line) ||
                editedCosts.has(line) ||
                line.cost !== cost
            )
                continue;
            line.cost = centavosToPesoInput(row.lastCost);
        }
    } catch (cause) {
        if (isCurrent())
            ui.queueMessage(
                Color.ERROR,
                apiErrorText(
                    cause,
                    'Cost defaults unavailable. Enter expected costs.',
                ),
            );
    }
}

function checkDraft(): boolean {
    validation.value = '';
    lineErrors.value = draftLineErrors(draft.value);
    if (!supplier.value) validation.value = 'Choose an active supplier.';
    else if (!draft.value.length)
        validation.value = 'Add at least one product.';
    else if (Object.keys(lineErrors.value).length)
        validation.value = 'Fix the highlighted lines.';
    return !validation.value;
}

async function saveDraft() {
    if (busy.value || !checkDraft()) return;
    // The submitted body is fixed; a late default must not change its editor.
    editorGeneration++;
    busy.value = true;
    const body = toPurchaseOrderBody(
        String(supplier.value),
        note.value,
        draft.value,
    );
    try {
        const result = current.value
            ? await api.patch<PurchaseOrderView>(
                  `/purchase-orders/${current.value._id}`,
                  { ...body, version: current.value.version },
              )
            : await api.post<PurchaseOrderView>('/purchase-orders', body);
        if (unmounted) return;
        show(result.data, draftLinesOf(result.data));
        ui.queueMessage(Color.SUCCESS, 'Purchase order draft saved.');
    } catch (cause) {
        if (!unmounted) ui.queueMessage(Color.ERROR, apiErrorText(cause));
    } finally {
        busy.value = false;
    }
}

async function transition(path: 'send' | 'cancel', success: string) {
    const po = current.value;
    if (!po || busy.value) return;
    busy.value = true;
    try {
        const result = await api.post<PurchaseOrderView>(
            `/purchase-orders/${po._id}/${path}`,
            { version: po.version },
        );
        if (unmounted) return;
        show(result.data, draftLinesOf(result.data));
        ui.queueMessage(Color.SUCCESS, success);
    } catch (cause) {
        if (unmounted) return;
        ui.queueMessage(Color.ERROR, apiErrorText(cause));
        await reloadOnConflict(cause);
    } finally {
        busy.value = false;
    }
}

/** After a 409 the order changed elsewhere: show its current state. */
async function reloadOnConflict(
    cause: unknown,
    notice = 'Purchase order reloaded.',
): Promise<boolean> {
    const po = current.value;
    if (!po || apiErrorBody(cause)?.statusCode !== 409) return false;
    try {
        const fresh = await api.get<PurchaseOrderView>(
            `/purchase-orders/${po._id}`,
        );
        if (unmounted || current.value?._id !== po._id) return false;
        show(fresh.data, draftLinesOf(fresh.data));
        ui.queueMessage(Color.INFO, notice);
        return true;
    } catch {
        return false;
    }
}
async function send() {
    if (
        await confirm({
            title: 'Mark as sent?',
            message:
                'Its lines are locked once sent. To change it later, cancel it and create a new order.',
            confirmLabel: 'Mark as sent',
        })
    )
        await transition('send', 'Purchase order marked as sent.');
}
async function cancelOrder() {
    const partial =
        current.value?.status === PurchaseOrderStatus.PARTIALLY_RECEIVED;
    if (
        await confirm({
            title: 'Cancel purchase order?',
            message: partial
                ? 'Received stock stays. The remaining quantities are closed as short.'
                : 'It stays in the history as cancelled.',
            confirmLabel: 'Cancel order',
            cancelLabel: 'Keep it',
            danger: true,
        })
    )
        await transition('cancel', 'Purchase order cancelled.');
}

// ---------------------------------------------------------------- receive
const receiving = ref(false);
const receipt = ref<ReceiptFormLine[]>([]);
const receiptErrs = ref<Record<number, Record<string, string>>>({});
const invoiceNumber = ref('');
const description = ref('');
const receiveError = ref('');
/**
 * The receive attempt's key and the body it was sent with. Like the
 * register's checkout attempt, the key is reused only for an unchanged
 * body (a retry after a lost answer replays); any edit makes a new one.
 */
let receiveKey = '';
let keySignature = '';

function openReceive() {
    if (!current.value) return;
    receipt.value = receiptForm(current.value);
    receiptErrs.value = {};
    invoiceNumber.value = '';
    description.value = '';
    receiveError.value = '';
    receiveKey = '';
    keySignature = '';
    receiving.value = true;
}
function varianceText(line: ReceiptFormLine) {
    const variance = costVariance(line);
    if (variance === null) return 'enter the actual cost';
    if (variance === 0) return 'no cost variance';
    return `variance ${variance > 0 ? '+' : '−'}${formatCurrency(Math.abs(variance))}`;
}
async function submitReceive() {
    const po = current.value;
    if (!po || busy.value) return;
    receiveError.value = '';
    receiptErrs.value = receiptErrors(receipt.value);
    if (Object.keys(receiptErrs.value).length) {
        receiveError.value = 'Fix the highlighted lines.';
        return;
    }
    const lines = receivedLines(receipt.value);
    if (!lines.length) {
        receiveError.value = 'Enter a received quantity on at least one line.';
        return;
    }
    const zero = zeroCostRequest(
        lines.map((line) => ({
            unitCost: parsePesos(line.cost) ?? -1,
            name: line.name,
            EAN: line.EAN,
        })),
    );
    if (zero && !(await confirm(zero))) return;
    const body = toReceiveBody(
        po,
        '',
        receipt.value,
        invoiceNumber.value,
        description.value,
    );
    const signature = JSON.stringify(body);
    if (!receiveKey || signature !== keySignature) {
        receiveKey = newReceiveKey();
        keySignature = signature;
    }
    busy.value = true;
    try {
        const result = await api.post<PurchaseOrderView>(
            `/purchase-orders/${po._id}/receive`,
            { ...body, idempotencyKey: receiveKey },
        );
        if (unmounted) return;
        receiving.value = false;
        show(result.data, draftLinesOf(result.data));
        ui.queueMessage(Color.SUCCESS, 'Receipt recorded.');
    } catch (cause) {
        if (unmounted) return;
        // A definite refusal never applied, so the next attempt is new; a
        // lost answer keeps the key so an unchanged retry replays.
        if (apiErrorBody(cause)) receiveKey = '';
        receiveError.value = apiErrorText(cause);
        if (
            await reloadOnConflict(
                cause,
                'Purchase order reloaded. The receipt you entered was not recorded; enter it again.',
            )
        )
            receiving.value = false;
    } finally {
        busy.value = false;
    }
}

// ---------------------------------------------------------------- start
const prefilled = usePurchaseOrderPrefillStore().take();
if (prefilled.length) {
    startNew(prefilled);
    ui.queueMessage(
        Color.INFO,
        'Choose a supplier and review quantities and expected costs before saving.',
    );
    void prefillCosts();
}
// The Purchasing section's "New purchase order" (#580) arrives as `?new=1`:
// it opens an empty draft (after the open one's discard question) and
// leaves the address without it.
async function newFromQuery(flag: unknown) {
    if (flag !== '1') return;
    const query = { ...(router.currentRoute?.value.query ?? {}) };
    delete query.new;
    void router.replace({ query });
    if (editing.value) {
        await closeEditor();
        if (editing.value) {
            // Declined: the open order stays, and so does its address.
            if (current.value)
                void router.replace({
                    query: { ...query, id: current.value._id },
                });
            return;
        }
    }
    startNew([]);
}
watch(() => router.currentRoute?.value.query.new, newFromQuery);
const deepLink = router.currentRoute?.value.query.id;
const receiveLink = router.currentRoute?.value.query.receive;
if (receiveLink !== undefined) {
    const query = { ...(router.currentRoute?.value.query ?? {}) };
    delete query.receive;
    void router.replace({ query });
}
// The open order is in the address as `?id=` (#143), so it can be
// bookmarked or shared; replace, so opening orders adds no history.
watch(
    () => (editing.value ? current.value?._id : undefined),
    (id) => {
        const query = { ...(router.currentRoute?.value.query ?? {}) };
        if ((query.id ?? undefined) === id) return;
        if (id) query.id = id;
        else delete query.id;
        void router.replace({ query });
    },
);
if (!prefilled.length && deepLink === undefined)
    void newFromQuery(router.currentRoute?.value.query.new);
if (
    !prefilled.length &&
    typeof deepLink === 'string' &&
    /^[a-f0-9]{24}$/i.test(deepLink)
)
    void api
        .get<PurchaseOrderView>(`/purchase-orders/${deepLink}`)
        .then((result) => {
            if (unmounted || editing.value) return;
            open(result.data);
            // "Receive this order" from Receive stock (#584) arrives as
            // `?receive=1`: the receive dialog opens over the order.
            if (receiveLink === '1' && isOpen.value) openReceive();
        })
        .catch((cause) => {
            if (!unmounted) ui.queueMessage(Color.ERROR, apiErrorText(cause));
        });
// A `?status=` arriving while mounted (#583) picks its chip with one
// load; applyStatus's own replace already matches, so it loads nothing.
watch(
    () => statusQuery(router.currentRoute?.value.query.status),
    (status) => {
        if (status === statusFilter.value) return;
        statusFilter.value = status;
        apply();
    },
);
// The section's tabs reuse this page (#584): a new `?supplier=` (or none,
// e.g. the Purchase orders tab after View orders) replaces the filter.
watch(
    () => supplierQuery(router.currentRoute?.value.query.supplier),
    (id) => {
        if (id === supplierFilter.value) return;
        supplierFilter.value = id;
        apply();
    },
);
watch(
    () => applied.value.supplier,
    (id) => {
        linkedSupplierName.value = '';
        if (!id) return;
        void lookupSupplierName(id).then((name) => {
            if (!unmounted && applied.value.supplier === id && name)
                linkedSupplierName.value = name;
        });
    },
    { immediate: true },
);
void load();
</script>
