<template>
    <PageFrame>
        <template #actions>
            <BaseButton size="sm" :disabled="!supplier" @click="openAddDialog">
                <Plus class="w-4 h-4" />
                Add item
            </BaseButton>
            <BaseButton
                size="sm"
                variant="outline"
                :disabled="costDefaultsPending"
                @click="openSaveDialog"
            >
                <Save class="w-4 h-4" />
                Save
            </BaseButton>
        </template>
        <PageCard>
            <!-- Supplier first (#584): its open orders are offered before
                 any ad-hoc line. -->
            <div
                class="px-5 py-4 border-b border-line grid grid-cols-1 md:grid-cols-2 gap-3"
                data-testid="receive-supplier"
            >
                <SupplierSelect
                    :key="supplierKey"
                    v-model:name="supplierName"
                    :model-value="supplier"
                    :disabled="saving"
                    :field-error="supplierError"
                    @update:model-value="pickSupplier"
                />
                <p
                    v-if="!supplier"
                    class="text-sm text-muted md:self-end md:pb-3"
                    data-testid="supplier-first"
                >
                    Choose the supplier first. Its open purchase orders show
                    here; otherwise add the items received.
                </p>
            </div>
            <section
                v-if="openOrders.length"
                class="px-5 py-4 border-b border-line"
                aria-labelledby="open-orders-title"
                data-testid="open-orders"
            >
                <h2 id="open-orders-title" class="text-base font-bold">
                    Open orders from {{ supplierName }}
                </h2>
                <p class="text-sm text-muted">
                    Receiving one of these? Receive it against the order.
                    Otherwise add the items below.
                </p>
                <ul class="mt-2 divide-y divide-line">
                    <li
                        v-for="order in openOrders"
                        :key="order._id"
                        class="flex flex-wrap items-center justify-between gap-2 py-2"
                        data-testid="open-order"
                    >
                        <span class="min-w-0">
                            <span class="font-semibold">{{
                                purchaseOrderReference(order._id)
                            }}</span>
                            <span class="text-sm text-muted">
                                · {{ formatStoreDateTime(order.createdAt) }} ·
                                {{ countOf(outstandingLines(order), 'line') }}
                                outstanding</span
                            >
                        </span>
                        <RouterLink
                            :to="{
                                name: 'PurchaseOrders',
                                query: { id: order._id, receive: '1' },
                            }"
                            class="inline-flex min-h-11 items-center rounded-control border border-line px-3 text-sm font-semibold text-ink hover:bg-paper focus-ring"
                            >Receive this order</RouterLink
                        >
                    </li>
                </ul>
                <p
                    v-if="openOrdersTotal > openOrders.length"
                    class="mt-1 text-sm text-muted"
                >
                    The newest {{ openOrders.length }} of
                    {{ openOrdersTotal }} open orders are shown.
                </p>
            </section>
            <p
                v-else-if="openOrdersError"
                role="alert"
                class="px-5 py-3 border-b border-line text-sm text-danger-fg"
            >
                {{ openOrdersError }}
                <BaseButton size="sm" variant="outline" @click="loadOpenOrders"
                    >Retry</BaseButton
                >
            </p>
            <div
                class="px-5 py-4 bg-paper border-b border-line grid grid-cols-1 md:grid-cols-4 gap-3"
            >
                <BaseInput
                    v-model="search"
                    label="Search restocked products..."
                    clearable
                    class="md:col-span-3"
                />
                <div class="flex items-end">
                    <BaseButton
                        variant="outline"
                        size="sm"
                        block
                        :disabled="items.length === 0"
                        @click="confirmClear"
                    >
                        <Trash2 class="w-4 h-4" />
                        Clear Drafts
                    </BaseButton>
                </div>
            </div>

            <EmptyState
                v-if="filteredItems.length === 0"
                :title="items.length ? 'No matching drafts' : 'No items yet'"
                :hint="
                    items.length
                        ? 'No draft matches the search.'
                        : supplier
                          ? 'Click &quot;Add item&quot; to add a line for each product received.'
                          : 'Choose the supplier, then click &quot;Add item&quot; to add a line for each product received.'
                "
            >
                <template #icon><PackagePlus class="w-6 h-6" /></template>
            </EmptyState>
            <div v-else :class="draftTable.wrap">
                <table :class="draftTable.table">
                    <thead>
                        <tr :class="draftTable.headRow">
                            <th scope="col" :class="draftTable.th">Name</th>
                            <th scope="col" :class="draftTable.thNum">
                                Quantity
                            </th>
                            <th scope="col" :class="draftTable.thNum">
                                <span
                                    class="inline-flex items-center gap-0.5"
                                    data-column-help
                                >
                                    Unit Cost
                                    <InfoTooltip
                                        class="-my-3 -ml-3"
                                        label="About Unit Cost"
                                        >{{
                                            RESTOCK_HELP.unitCost
                                        }}</InfoTooltip
                                    >
                                </span>
                            </th>
                            <th scope="col" :class="draftTable.thNum">
                                Total Cost
                            </th>
                            <th scope="col" :class="draftTable.thNum">
                                Actions
                            </th>
                        </tr>
                    </thead>
                    <tbody :class="draftTable.body">
                        <tr
                            v-for="item in filteredItems"
                            :key="item.draftId"
                            :class="draftTable.row"
                        >
                            <td :class="draftTable.tdName">
                                {{ item.name }}
                            </td>
                            <td :class="draftTable.tdNum">
                                {{ formatQuantity(item.quantity, item.unit) }}
                            </td>
                            <td :class="draftTable.tdNum">
                                {{ formatCurrency(item.unitCost ?? 0) }}
                            </td>
                            <td :class="[draftTable.tdNum, 'font-bold']">
                                {{
                                    formatCurrency(
                                        quantityAmount(
                                            item.unitCost ?? 0,
                                            item.quantity ?? 0,
                                            item.unit,
                                        ),
                                    )
                                }}
                            </td>
                            <td :class="draftTable.tdActions">
                                <DraftRowActions
                                    :edit-label="`Edit draft ${item.name}`"
                                    :delete-label="`Delete draft ${item.name}`"
                                    @edit="editDraft(item)"
                                    @delete="deleteDraft(item)"
                                />
                            </td>
                        </tr>
                    </tbody>
                </table>
            </div>
        </PageCard>
    </PageFrame>

    <RestockAddDialog
        v-model="isAddDialogOpen"
        :item="editItem"
        :scanned="scanned"
        @add="handleNewItem"
        @update="handleUpdateItem"
    />

    <RestockSaveDialog
        v-model="isSaveDialogOpen"
        :save="saveToDB"
        :supplier-name="supplierName"
    />

    <ConfirmDialog :request="confirmRequest" @answer="answerConfirm" />
</template>

<script setup lang="ts">
import {
    formatQuantity,
    PAGINATION,
    purchaseOrderReference,
    quantityAmount,
    type Paginated,
    type ProductCostView,
    type PurchaseOrderView,
} from '@grocery-pos/contracts';
import { computed, nextTick, onBeforeUnmount, ref } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import SupplierSelect from '@/components/User/Supplier/SupplierSelect.vue';
import { formatStoreDateTime } from '@/utils/datetime';
import { countOf } from '@/utils/plural';
import { PackagePlus, Plus, Save, Trash2 } from '@lucide/vue';
import DraftRowActions from '@/components/ui/DraftRowActions.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import InfoTooltip from '@/components/ui/InfoTooltip.vue';
import { RESTOCK_HELP } from '@/components/User/Restock/restock-help';
import { draftTable } from '@/components/ui/draft-table';
import api from '@/axios';
import PageCard from '@/components/ui/PageCard.vue';
import PageFrame from '@/components/ui/PageFrame.vue';
import BaseInput from '@/components/ui/BaseInput.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue';
import RestockAddDialog from '@/components/User/Restock/AddDialog.vue';
import RestockSaveDialog from '@/components/User/Restock/SaveDialog.vue';
import { AddForm, SaveForm } from '@/components/User/Restock/dto';
import { zeroCostRequest } from '@/components/User/Restock/validation';
import { Color, useUIStore } from '@/stores/ui';
import { formatCurrency } from '@/utils/currency';
import { apiErrorMessages, apiErrorText } from '@/utils/api-error';
import { isExpiryDate } from '@grocery-pos/contracts';
import { newProductLines, toRestockBody } from '@/utils/payloads';
import { useRestockPrefillStore } from '@/stores/restockPrefill';
import { useConfirm } from '@/composables/useConfirm';
import {
    lookupActiveBarcode,
    useBarcodeCapture,
    type ScannedLine,
} from '@/composables/useBarcodeCapture';
import { barcodeError } from '@grocery-pos/contracts';
import {
    clearDraftsRequest,
    useDraftList,
    useUnsavedDraftsGuard,
    type WithDraftId,
} from '@/composables/useDrafts';

type Row = WithDraftId<AddForm>;

const NOTHING_TO_SAVE = 'No items to save';

const isAddDialogOpen = ref(false);
const isSaveDialogOpen = ref(false);
const search = ref('');
const { items, add, replace, remove, clear } = useDraftList<AddForm>();
const editItem = ref<AddForm>();
const editingId = ref<string | null>(null);
/** True while the save request is in flight (the save dialog is busy). */
const saving = ref(false);

const uiStore = useUIStore();
const prefilled = useRestockPrefillStore().take();
const costDefaultsPending = ref(prefilled.length > 0);
for (const line of prefilled) add(line);
if (prefilled.length)
    uiStore.queueMessage(
        Color.INFO,
        'Choose the supplier, then review the quantities and enter the actual unit costs before saving.',
    );
const router = useRouter();

const {
    request: confirmRequest,
    confirm,
    answer: answerConfirm,
} = useConfirm();
useUnsavedDraftsGuard({
    count: () => items.value.length,
    saving: () => saving.value,
    confirm,
});

// A save that settles after the page is gone (only a forced logout can
// take it away mid-save) must not navigate or report here.
let unmounted = false;
onBeforeUnmount(() => {
    unmounted = true;
});

// Only untouched imported drafts receive a procurement default; no selling price fallback.
if (prefilled.length) {
    const snapshots = items.value.map((line) => ({ ...line }));
    void api
        .get<ProductCostView[]>('/suppliers/costs', {
            params: {
                products: prefilled
                    .filter((line) => !line.isNewProduct)
                    .map((line) => line.product)
                    .join(','),
            },
        })
        .then((response) => {
            if (unmounted) return;
            for (const snapshot of snapshots) {
                const current = items.value.find(
                    (line) => line.draftId === snapshot.draftId,
                );
                if (
                    !current ||
                    JSON.stringify(current) !== JSON.stringify(snapshot) ||
                    current.isNewProduct
                )
                    continue;
                const cost = response.data.find(
                    (row) => row.product === current.product,
                )?.lastCost;
                if (cost !== undefined)
                    replace(current.draftId, {
                        ...current,
                        unitCost: cost,
                        totalCost: quantityAmount(
                            cost,
                            current.quantity,
                            current.unit,
                        ),
                    });
            }
        })
        .catch((cause) => {
            if (!unmounted)
                uiStore.queueMessage(
                    Color.ERROR,
                    apiErrorMessages(
                        cause,
                        'Cost defaults unavailable. Review actual unit costs before saving.',
                    ),
                );
        })
        .finally(() => {
            costDefaultsPending.value = false;
        });
}

// ------------------------------------------------ supplier first (#584)
const supplier = ref('');
const supplierName = ref('');
const supplierError = ref('');
/** Bumped to redraw the select with the kept supplier after a "Keep". */
const supplierKey = ref(0);
const openOrders = ref<PurchaseOrderView[]>([]);
const openOrdersTotal = ref(0);
const openOrdersError = ref('');
let ordersGeneration = 0;

/** The chosen supplier's SENT / PARTIALLY_RECEIVED orders, newest first. */
async function loadOpenOrders() {
    const current = ++ordersGeneration;
    const id = supplier.value;
    openOrders.value = [];
    openOrdersTotal.value = 0;
    openOrdersError.value = '';
    if (!id) return;
    try {
        const result = await api.get<Paginated<PurchaseOrderView>>(
            '/purchase-orders',
            {
                params: {
                    page: 1,
                    limit: PAGINATION.LIMIT_MAX,
                    supplier: id,
                    open: true,
                },
            },
        );
        if (unmounted || current !== ordersGeneration) return;
        openOrders.value = result.data.data;
        openOrdersTotal.value = result.data.totalItems;
    } catch (cause) {
        if (unmounted || current !== ordersGeneration) return;
        openOrdersError.value = apiErrorText(
            cause,
            'Could not load the open orders.',
        );
    }
}

/** Brings the refused supplier select into view with the focus (#584). */
async function focusSupplier() {
    await nextTick();
    const select = document.querySelector<HTMLSelectElement>(
        '[data-testid="receive-supplier"] select',
    );
    select?.focus();
    select?.scrollIntoView?.({ block: 'nearest' });
}

function outstandingLines(order: PurchaseOrderView): number {
    return order.lines.filter((line) => line.outstandingQty > 0).length;
}

/**
 * Lines are kept on a change (the supplier is a header field); it asks
 * first only when lines exist and the change would hide offered orders.
 */
async function pickSupplier(value: string | number | null) {
    const next = String(value ?? '');
    if (next === supplier.value) return;
    if (items.value.length && openOrders.value.length) {
        const change = await confirm({
            title: 'Change supplier?',
            message: `The open orders from ${supplierName.value} will no longer be offered. Your lines are kept.`,
            confirmLabel: 'Change supplier',
            cancelLabel: 'Keep supplier',
        });
        if (!change || unmounted) {
            supplierKey.value++;
            return;
        }
    }
    supplier.value = next;
    supplierError.value = '';
    void loadOpenOrders();
}

const filteredItems = computed(() => {
    const q = search.value.trim().toLowerCase();
    if (!q) return items.value;
    return items.value.filter(
        (i) =>
            i.name?.toLowerCase().includes(q) ||
            i.EAN?.toLowerCase().includes(q),
    );
});

/**
 * An empty restock is never sent: say so instead of asking for details.
 * Lines at a ₱0 unit cost are named and confirmed first (#85); "Go back"
 * keeps every draft as it is.
 */
const openSaveDialog = async () => {
    if (costDefaultsPending.value) return;
    if (items.value.length === 0) {
        uiStore.queueMessage(Color.ERROR, NOTHING_TO_SAVE);
        return;
    }
    if (!supplier.value) {
        supplierError.value = 'Choose an active supplier.';
        await focusSupplier();
        return;
    }
    const zeroCost = zeroCostRequest(items.value);
    if (zeroCost && !(await confirm(zeroCost))) return;
    isSaveDialogOpen.value = true;
};

/** The save dialog waits on this and closes only when it is true. */
const saveToDB = async (saveForm: SaveForm): Promise<boolean> => {
    if (items.value.length === 0) {
        uiStore.queueMessage(Color.ERROR, NOTHING_TO_SAVE);
        return false;
    }
    if (
        items.value.some(
            (line) => line.tracksExpiry && !isExpiryDate(line.expiryDate),
        )
    ) {
        uiStore.queueMessage(
            Color.ERROR,
            'Edit each expiry-tracked line and choose its expiry date before saving.',
        );
        return false;
    }
    // The API numbers insert errors among the new products only.
    const newLines = newProductLines(items.value);
    saving.value = true;
    try {
        await api.post(
            '/restocks',
            toRestockBody(
                items.value,
                saveForm.description,
                supplier.value,
                saveForm.invoiceNumber,
            ),
        );
    } catch (error) {
        if (unmounted) return false;
        uiStore.queueMessage(
            Color.ERROR,
            apiErrorMessages(error, 'Error saving. Try again.', {
                insertLine: (index) => newLines[index] ?? index,
            }),
        );
        return false;
    } finally {
        saving.value = false;
    }

    if (unmounted) return true;
    // Saved: nothing is left unsaved, so the leave guard lets this go.
    clear();
    uiStore.queueMessage(Color.SUCCESS, 'Receipt saved.');
    void router.push({ name: 'Restocks' });
    return true;
};

/** The scan the add dialog opens with; undefined for a plain Add. */
const scanned = ref<ScannedLine>();

function openScanned(line: ScannedLine) {
    if (unmounted || isAddDialogOpen.value) return;
    editItem.value = undefined;
    editingId.value = null;
    scanned.value = line;
    isAddDialogOpen.value = true;
}

/**
 * A page-wide scan (#214) opens the add dialog for a new line with the
 * product filled in. Archived products are refused.
 */
async function onScan(code: string) {
    if (!supplier.value) {
        supplierError.value = 'Choose an active supplier.';
        uiStore.queueMessage(Color.ERROR, 'Choose the supplier first.');
        return;
    }
    try {
        const found = await lookupActiveBarcode(code);
        if (unmounted) return;
        if (found.kind === 'found') openScanned({ product: found.product });
        else if (found.kind === 'archived')
            uiStore.queueMessage(Color.ERROR, 'Product archived');
        else {
            const invalid = barcodeError(code);
            if (invalid) uiStore.queueMessage(Color.ERROR, invalid);
            else openScanned({ EAN: code });
        }
    } catch (error) {
        if (!unmounted)
            uiStore.queueMessage(
                Color.ERROR,
                apiErrorMessages(error, 'Could not look up the barcode.'),
            );
    }
}
useBarcodeCapture((code) => void onScan(code), {
    enabled: () => !saving.value,
});

const confirmClear = async () => {
    const count = items.value.length;
    if (count === 0) return;
    if (await confirm(clearDraftsRequest(count))) clear();
};

const openAddDialog = () => {
    if (!supplier.value) return;
    scanned.value = undefined;
    editItem.value = undefined;
    editingId.value = null;
    isAddDialogOpen.value = true;
};

const handleNewItem = (newItem: AddForm) => {
    const totalCost = quantityAmount(
        newItem.unitCost,
        newItem.quantity,
        newItem.unit,
    );
    add({ ...newItem, totalCost });
    isAddDialogOpen.value = false;
};

const editDraft = (item: Row) => {
    scanned.value = undefined;
    editingId.value = item.draftId;
    editItem.value = { ...item };
    isAddDialogOpen.value = true;
};

const handleUpdateItem = (updatedProduct: AddForm) => {
    if (editingId.value) replace(editingId.value, updatedProduct);
    editingId.value = null;
    isAddDialogOpen.value = false;
};

const deleteDraft = (item: Row) => {
    remove(item.draftId);
};
</script>
