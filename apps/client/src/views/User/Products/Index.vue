<template>
    <PageFrame>
        <template #actions>
            <BaseButton
                v-if="canRestock && (applied.lowStock || applied.outOfStock)"
                size="sm"
                :disabled="loading || !!loadError || sourceRows.length === 0"
                @click="createRestock"
                >Restock listed items</BaseButton
            >
            <BaseButton
                v-if="canRestock && (applied.lowStock || applied.outOfStock)"
                size="sm"
                variant="outline"
                :disabled="loading || !!loadError || sourceRows.length === 0"
                @click="createPurchaseOrder"
                >Create purchase order</BaseButton
            >
        </template>
        <PageCard>
            <FilterBar
                v-model:search="searchTerm"
                search-label="Search name or barcode"
                :active="filtersActive"
                :filters-count="filtersApplied"
                class="px-5 py-4 border-b border-line"
                @search="onSearch"
                @clear="resetFilters"
            >
                <BaseSelect
                    :model-value="stockFilter"
                    :options="stockFilterOptions"
                    label="Stock status"
                    data-testid="stock-filter"
                    @update:model-value="setStockFilter($event as StockFilter)"
                />
                <BaseSelect
                    :model-value="productStatus"
                    :options="productStatusOptions"
                    label="Product status"
                    data-testid="status-filter"
                    @update:model-value="
                        setProductStatus($event as ProductStatusFilter)
                    "
                />
                <BaseSelect
                    v-model="categoryFilter"
                    label="Category"
                    :options="
                        categories.map((row) => ({
                            value: row._id,
                            label:
                                row.name + (row.isActive ? '' : ' (archived)'),
                        }))
                    "
                    all-label="All categories"
                    @update:model-value="applySearch"
                />
            </FilterBar>
            <p
                v-if="categoryError"
                role="alert"
                class="px-5 py-3 text-sm text-red-700"
            >
                {{ categoryError }}
                <button
                    type="button"
                    class="min-h-11 underline"
                    @click="refreshCategories"
                >
                    Retry
                </button>
            </p>
            <p
                v-if="deepLinkNote"
                class="px-5 py-2 text-sm text-muted"
                data-testid="deep-link-note"
            >
                {{ deepLinkNote }}
            </p>
            <p
                v-if="searchPending"
                class="px-5 py-2 text-sm text-muted"
                data-testid="search-pending-note"
                aria-live="polite"
            >
                Tap Search or press Enter to update the list.
            </p>
            <BaseTable
                v-model:page="page"
                v-model:items-per-page="limit"
                :class="{ 'opacity-50': searchPending }"
                :data-search-pending="searchPending || undefined"
                :headers="headers"
                :items="serverItems"
                :loading="loading"
                :error="loadError"
                row-click
                :row-hint="rowHint"
                :items-length="totalItems"
                @click:row="openRow"
                @retry="fetchCatalogue"
            >
                <template #empty>
                    <EmptyState
                        title="No products found"
                        :hint="
                            filtersActive
                                ? 'Try another search or clear the filters.'
                                : undefined
                        "
                    >
                        <template #icon><Inbox :size="24" /></template>
                        <template v-if="filtersActive" #action>
                            <BaseButton
                                variant="outline"
                                data-testid="empty-clear-filters"
                                @click="resetFilters"
                                >Clear filters</BaseButton
                            >
                        </template>
                    </EmptyState>
                </template>
                <template #cell-name="{ item }"
                    ><ProductCell :name="item.name" :ean="item.EAN" /><span
                        v-if="item.isActive === false"
                        class="mt-1 block"
                        ><StatusBadge
                            status="archived"
                            :map="PRODUCT_STATUS"
                            data-testid="product-status" /></span
                ></template>
                <template #cell-category="{ item }">{{
                    categories.find((row) => row._id === item.category)?.name ??
                    (item.category ? 'Unavailable category' : 'Uncategorized')
                }}</template>
                <template #cell-stock="{ item }"
                    ><span class="block">{{ item.stockText }}</span
                    ><span class="mt-1 block"
                        ><StatusBadge
                            :status="item.stockStatus"
                            :map="STATUS"
                            class="whitespace-nowrap"
                            data-testid="stock-status" /></span
                ></template>
                <template #cell-reorderLevel="{ item }"
                    ><span class="text-muted">{{
                        item.reorderLevelText
                    }}</span></template
                >
                <template #cell-price="{ item }">
                    <span class="font-medium">{{
                        formatCurrency(item.price) + '/' + unitLabel(item.unit)
                    }}</span>
                </template>
                <template #cell-cost="{ item }"
                    ><ProductCostSummary :product="item._id" :unit="item.unit"
                /></template>
                <template #cell-actions="{ item }">
                    <RowActions
                        :label="item.name"
                        :actions="rowActions(item)"
                    />
                </template>
            </BaseTable>
            <ProductPanel
                v-if="panel"
                :key="panel.product._id"
                :product="panel.product"
                :editable="canAddProducts"
                :initial-tab="panel.tab"
                @close="panel = null"
                @saved="fetchCatalogue"
            />
            <ConfirmDialog :request="request" @answer="answer" />
        </PageCard>
    </PageFrame>
</template>

<script setup lang="ts">
/**
 * The Catalogue (#581): Product list and Inventory in one list, built on
 * `GET /inventories` (stock plus the populated product), one request per
 * load. Every product gets an inventory row when it is created (Add
 * products and a restock's new product both write one).
 */
import { PRODUCT_HELP, PRODUCT_STATUS } from '../list-help';
import {
    INVENTORY_HELP,
    STOCK_STATUS as STATUS,
    type StockStatus,
} from '@/components/User/Inventory/inventory-help';
import { useCategories } from '@/composables/useCategories';
import { findExactProduct, scannedTerm } from '@/composables/useBarcodeCapture';
import ProductCostSummary from '@/components/User/Product/ProductCostSummary.vue';
import {
    Role,
    unitLabel,
    formatQuantity,
    reorderLevelOf,
} from '@grocery-pos/contracts';
import type {
    InventoryRow,
    Paginated,
    ProductView,
} from '@grocery-pos/contracts';
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import FilterBar from '@/components/ui/FilterBar.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import { Inbox } from '@lucide/vue';
import api from '@/axios';
import PageCard from '@/components/ui/PageCard.vue';
import PageFrame from '@/components/ui/PageFrame.vue';
import ProductPanel from '@/components/User/Product/ProductPanel.vue';
import type { ProductPanelTab } from '@/components/User/Product/product-panel';
import BaseSelect from '@/components/ui/BaseSelect.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import ProductCell from '@/components/ui/ProductCell.vue';
import StatusBadge from '@/components/ui/StatusBadge.vue';
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue';
import { useConfirm } from '@/composables/useConfirm';
import { useUIStore, Color } from '@/stores/ui';
import { apiErrorText } from '@/utils/api-error';
import BaseTable from '@/components/ui/BaseTable.vue';
import RowActions from '@/components/ui/RowActions.vue';
import type { RowAction } from '@/components/ui/row-actions';
import { formatCurrency } from '@/utils/currency';
import { useAuthStore } from '@/stores/auth';
import { useRestockPrefillStore } from '@/stores/restockPrefill';
import { usePurchaseOrderPrefillStore } from '@/stores/purchaseOrderPrefill';
import { canOpenRoute, type RouteAccessMeta } from '@/router/access';
import {
    useAppliedFilters,
    useListFetch,
    useListPaging,
} from '@/composables/useListFetch';

const {
    categories,
    error: categoryError,
    refresh: refreshCategories,
} = useCategories();
const categoryFilter = ref<string | number | null>(null);
const router = useRouter();
const route = useRoute();
const authStore = useAuthStore();
/** The open product panel (#582) and the tab it opened on. */
const panel = ref<{ product: ProductView; tab?: ProductPanelTab } | null>(null);
function openPanel(product: ProductView, tab?: ProductPanelTab) {
    panel.value = { product, tab };
}
// Offered only to whoever the router lets onto Products/Add (#83): an
// Adjuster can list products but not edit them.
const canAddProducts = computed(() =>
    canOpenRoute(
        router.resolve({ name: 'Products/Add' }).meta as RouteAccessMeta,
        authStore.user?.roles ?? [],
    ),
);
const canRestock = computed(
    () => authStore.isAdmin || authStore.hasRole(Role.Restocker),
);
const prefill = useRestockPrefillStore();
const poPrefill = usePurchaseOrderPrefillStore();

const lowStock = ref(route?.query.lowStock === 'true');
// Low stock and out of stock are exclusive (#212); low stock wins a URL with both.
const outOfStock = ref(!lowStock.value && route?.query.outOfStock === 'true');
type StockFilter = 'all' | 'low' | 'out';
const STOCK_FILTERS: { value: StockFilter; label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'low', label: 'Low stock' },
    { value: 'out', label: 'Out of stock' },
];
const stockFilter = computed<StockFilter>(() =>
    lowStock.value ? 'low' : outOfStock.value ? 'out' : 'all',
);
function setStockFilter(value: StockFilter) {
    lowStock.value = value === 'low';
    outOfStock.value = value === 'out';
    syncStockQuery();
}
type ProductStatusFilter = 'active' | 'archived' | 'all';
const PRODUCT_STATUS_FILTERS: { value: ProductStatusFilter; label: string }[] =
    [
        { value: 'active', label: 'Active' },
        { value: 'archived', label: 'Archived' },
        { value: 'all', label: 'All' },
    ];
const productStatus = ref<ProductStatusFilter>('active');
function setProductStatus(value: ProductStatusFilter) {
    productStatus.value = value;
    applySearch();
}
const stockFilterOptions = computed(() =>
    STOCK_FILTERS.map((option) => ({
        ...option,
        disabled: productStatus.value === 'archived' && option.value !== 'all',
    })),
);
const productStatusOptions = computed(() =>
    PRODUCT_STATUS_FILTERS.map((option) => ({
        ...option,
        disabled: stockFilter.value !== 'all' && option.value === 'archived',
    })),
);
/** Applies the stock filters and mirrors them in the URL. */
function syncStockQuery() {
    applySearch();
    void router.replace({
        query: {
            ...route?.query,
            lowStock: lowStock.value ? 'true' : undefined,
            outOfStock: outOfStock.value ? 'true' : undefined,
        },
    });
}
watch(
    () => [route?.query.lowStock, route?.query.outOfStock],
    ([low, out]) => {
        const nextLow = low === 'true';
        const nextOut = !nextLow && out === 'true';
        if (lowStock.value !== nextLow || outOfStock.value !== nextOut) {
            lowStock.value = nextLow;
            outOfStock.value = nextOut;
            applySearch();
        }
    },
);

const sourceRows = ref<InventoryRow[]>([]);
async function createRestock() {
    if (
        !canRestock.value ||
        !sourceRows.value.length ||
        loadError.value ||
        loading.value
    )
        return;
    if (prefill.prepare(sourceRows.value))
        await router.push({ name: 'Restocks/Add' });
}
async function createPurchaseOrder() {
    if (
        !canRestock.value ||
        !sourceRows.value.length ||
        loadError.value ||
        loading.value
    )
        return;
    if (poPrefill.prepare(sourceRows.value))
        await router.push({ name: 'PurchaseOrders' });
}

const { page, limit, search } = useListPaging(() => fetchCatalogue(), 25);
const totalItems = ref(0);
const searchTerm = ref('');
// Typed but not yet searched (#635): the rows still answer the last
// search, so they are dimmed until Search/Enter (no search-as-you-type, #20).
const searchPending = computed(
    () =>
        searchTerm.value.trim() !==
        (applied.value.EAN || applied.value.name || ''),
);
// A scanned code searches barcodes; any other term, names.
const searchEAN = ref('');
const saving = ref(false);
const { request, confirm, answer } = useConfirm();
async function archive(item: CatalogueRow) {
    if (saving.value) return;
    const restore = item.isActive === false;
    if (
        !(await confirm({
            title: restore ? 'Restore product?' : 'Archive product?',
            message: restore
                ? `Restore ${item.name} for sale?`
                : `Discontinue ${item.name}? Past records will be retained.`,
            confirmLabel: restore ? 'Restore' : 'Archive',
            danger: !restore,
        }))
    )
        return;
    saving.value = true;
    try {
        await api.patch('/products', {
            updates: [{ product: item._id, update: { isActive: restore } }],
        });
        await fetchCatalogue();
    } catch (cause) {
        useUIStore().queueMessage(Color.ERROR, apiErrorText(cause));
    } finally {
        saving.value = false;
    }
}

// What the list was last searched for: paging and Retry reuse it.
const { applied, apply: applySearch } = useAppliedFilters(
    () => ({
        name: searchEAN.value ? '' : searchTerm.value.trim(),
        EAN: searchEAN.value,
        lowStock: lowStock.value,
        outOfStock: outOfStock.value,
        status: productStatus.value,
        category: categoryFilter.value,
    }),
    search,
);

/**
 * A scan (a barcode-shaped term + Enter) opens its one exact product's
 * panel, archived too (#214, #582).
 * Found or not, the list is searched for the code (#444).
 */
// Only the latest search acts: a late exact lookup is dropped (#444).
let searchSeq = 0;
async function onSearch() {
    const seq = ++searchSeq;
    const code = scannedTerm(searchTerm.value);
    searchEAN.value = '';
    if (code) {
        const found = await findExactProduct(code).catch(() => null);
        if (seq !== searchSeq) return;
        if (found) {
            openPanel(found);
            // An archived product's row shows under All (#444, #445).
            if (found.isActive === false) productStatus.value = 'all';
        }
        searchEAN.value = code;
    }
    applySearch();
}

const headers = [
    { key: 'name', title: 'Product', rowHeader: true },
    { key: 'category', title: 'Category', hideBelow: 'md' as const },
    {
        key: 'stock',
        title: 'Stock',
        align: 'right' as const,
        help: INVENTORY_HELP.stock,
    },
    {
        key: 'reorderLevel',
        title: 'Low stock at',
        align: 'right' as const,
        help: INVENTORY_HELP.reorderLevel,
        // Hidden below md (#210); the Stock history dialog shows it.
        hideBelow: 'md' as const,
    },
    {
        key: 'price',
        title: 'Price',
        align: 'right' as const,
        hideBelow: 'sm' as const,
    },
    ...(authStore.user?.roles.includes(Role.Admin)
        ? [
              {
                  key: 'cost',
                  title: 'Latest cost / margin estimate',
                  align: 'right' as const,
                  help: PRODUCT_HELP.cost,
                  hideBelow: 'lg' as const,
              },
          ]
        : []),
    { key: 'actions', title: 'Actions', align: 'right' as const },
];

/**
 * A row opens the product panel (#582): on Details for product editors,
 * else on Stock history.
 */
const rowHint = 'Press Enter to open the product';
function openRow(item: CatalogueRow) {
    openPanel(item);
}

/** Stock history for everyone here; Archive/Restore for editors (#83). */
function rowActions(item: CatalogueRow): RowAction[] {
    return [
        {
            label: 'Stock history',
            onSelect: () => openPanel(item, 'history'),
        },
        ...(canAddProducts.value
            ? [
                  {
                      label: item.isActive === false ? 'Restore' : 'Archive',
                      disabled: saving.value,
                      danger: item.isActive !== false,
                      onSelect: () => void archive(item),
                  },
              ]
            : []),
    ];
}

/** The #40 / dashboard predicate: out at ≤ 0, low at ≤ the low stock level. */
function stockStatus(stock: number, reorderLevel: number): StockStatus {
    if (stock <= 0) return 'out';
    return stock <= reorderLevel ? 'low' : 'ok';
}

/** A row of the Catalogue: the product plus its stock. */
interface CatalogueRow extends ProductView {
    id: string;
    stockText: string;
    stockStatus: StockStatus;
    reorderLevelText: string;
}

function toRow(row: Pick<InventoryRow, 'product' | 'stock'>): CatalogueRow {
    const product = row.product;
    return {
        ...product,
        id: product._id,
        stockText: formatQuantity(row.stock, product.unit),
        stockStatus: stockStatus(row.stock, reorderLevelOf(product)),
        reorderLevelText: formatQuantity(reorderLevelOf(product), product.unit),
    };
}

const serverItems = ref<CatalogueRow[]>([]);

/** The note above the table for a deep-linked filter (#215). */
const deepLinkNote = computed(() =>
    applied.value.lowStock
        ? 'Showing products at or below their low stock level'
        : applied.value.outOfStock
          ? 'Showing products out of stock'
          : '',
);

/**
 * Applied filters behind the phone Filters button (#632). These selects
 * apply on change, so the live values are the applied ones.
 */
const filtersApplied = computed(
    () =>
        (stockFilter.value !== 'all' ? 1 : 0) +
        (productStatus.value !== 'active' ? 1 : 0) +
        (categoryFilter.value ? 1 : 0),
);
/** Clear Filters is enabled while any filter or deep link is set (#215). */
const filtersActive = computed(
    () =>
        !!(
            searchTerm.value ||
            lowStock.value ||
            outOfStock.value ||
            productStatus.value !== 'active' ||
            categoryFilter.value ||
            applied.value.status !== 'active' ||
            applied.value.name ||
            applied.value.EAN ||
            applied.value.lowStock ||
            applied.value.outOfStock ||
            applied.value.category
        ),
);

const resetFilters = () => {
    searchSeq++; // a pending scan lookup no longer acts
    searchEAN.value = '';
    searchTerm.value = '';
    lowStock.value = false;
    outOfStock.value = false;
    productStatus.value = 'active';
    categoryFilter.value = null;
    applySearch();
    if (route?.query.lowStock || route?.query.outOfStock)
        void router.replace({
            query: {
                ...route?.query,
                lowStock: undefined,
                outOfStock: undefined,
            },
        });
};

const {
    loading,
    error: loadError,
    load: fetchCatalogue,
} = useListFetch(
    () =>
        api.get<Paginated<InventoryRow>>('/inventories', {
            params: {
                page: page.value,
                limit: limit.value,
                name: applied.value.name?.toUpperCase(),
                EAN: applied.value.EAN,
                lowStock: applied.value.lowStock || undefined,
                outOfStock: applied.value.outOfStock || undefined,
                status: applied.value.status,
                ...(applied.value.category && {
                    category: applied.value.category,
                }),
            },
        }),
    (result) => {
        sourceRows.value = result.data.data;
        serverItems.value = result.data.data.map(toRow);
        totalItems.value = result.data.totalItems;
    },
    'Could not load the products.',
);

void fetchCatalogue();
</script>
