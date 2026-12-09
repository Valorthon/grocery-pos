<template>
    <!-- The seller layout's main does not scroll; the admin one does. -->
    <div
        :class="
            inSellerLayout ? 'flex-1 min-h-0 overflow-y-auto p-4 sm:p-6' : ''
        "
    >
        <PageFrame>
            <template #actions>
                <div
                    class="bg-slate-50 border border-slate-200 px-3.5 py-1.5 rounded-xl text-right"
                >
                    <span
                        class="text-xs font-bold uppercase tracking-wider text-slate-500"
                        >Transactions</span
                    >
                    <p class="text-base font-extrabold text-slate-900">
                        {{ totalItems }}
                    </p>
                </div>
                <BaseButton
                    v-if="canSell"
                    @click="router.push({ name: 'Sell' })"
                >
                    <Plus class="w-4 h-4" />
                    New Sale
                </BaseButton>
            </template>
            <PageCard>
                <FilterBar
                    v-model:search="filters.saleNumber"
                    search-id="sales-number"
                    search-label="Sale number or full ID"
                    :maxlength="24"
                    compact
                    :active="filtersActive"
                    :filters-count="moreFiltersApplied"
                    class="px-5 py-4 border-b border-line"
                    @search="applyFilters"
                    @clear="clearFilters"
                >
                    <DateRangeFilter
                        v-model:from="filters.dateFrom"
                        v-model:to="filters.dateTo"
                        id-prefix="sales"
                        to-label="To (inclusive)"
                        :preset="datePreset"
                        :error="
                            dateRangeError(filters.dateFrom, filters.dateTo)
                        "
                        edit-on="change"
                        :limit-range="false"
                        @preset="pickPreset"
                        @edit="editDate"
                    />
                    <BaseSelect
                        id="sales-payment"
                        v-model="filters.paymentType"
                        aria-label="Payment"
                        all-label="All payments"
                        :options="
                            Object.values(PaymentType).map((value) => ({
                                label: value,
                                value,
                            }))
                        "
                        @update:model-value="applyFilters"
                    />
                    <template v-if="authStore.isAdmin" #more>
                        <BaseSelect
                            id="sales-cashier"
                            v-model="filters.cashier"
                            label="Cashier"
                            all-label="All cashiers"
                            :options="
                                cashiers.map((row) => ({
                                    label: row.name,
                                    value: row._id,
                                }))
                            "
                            @update:model-value="applyFilters"
                        />
                        <BaseSelect
                            id="sales-category"
                            v-model="filters.category"
                            label="Category"
                            all-label="All categories"
                            :options="
                                categories.map((row) => ({
                                    label:
                                        row.name +
                                        (row.isActive ? '' : ' (archived)'),
                                    value: row._id,
                                }))
                            "
                            @update:model-value="applyFilters"
                        />
                    </template>
                </FilterBar>
                <p
                    v-if="filterError"
                    role="alert"
                    class="px-5 py-3 text-sm text-red-700"
                >
                    {{ filterError }}
                    <BaseButton variant="outline" @click="refreshLookups"
                        >Retry filters</BaseButton
                    >
                </p>
                <p
                    v-if="needsOpenShift"
                    role="status"
                    data-testid="sales-no-shift-notice"
                    class="px-5 py-3 text-sm text-muted"
                >
                    {{ NO_SHIFT_NOTICE }}
                </p>
                <p
                    v-if="shiftNote"
                    role="status"
                    data-testid="deep-link-note"
                    class="px-5 py-3 text-sm text-muted"
                >
                    {{ shiftNote }}
                </p>
                <p
                    v-if="linkNotice"
                    role="status"
                    data-testid="sale-link-notice"
                    class="px-5 py-3 text-sm text-muted"
                >
                    {{ linkNotice }}
                </p>
                <p
                    v-if="searchError"
                    role="alert"
                    class="px-5 py-3 text-sm text-red-700"
                >
                    {{ searchError }}
                </p>
                <BaseTable
                    v-model:page="page"
                    v-model:items-per-page="limit"
                    :headers="headers"
                    :items="serverItems"
                    :loading="loading"
                    :error="loadError"
                    :empty-text="
                        needsOpenShift ? 'No open shift' : 'No orders found'
                    "
                    :items-length="totalItems"
                    row-click
                    row-hint="Press Enter to open the sale details"
                    @click:row="showDetails"
                    @retry="fetchSales"
                >
                    <template #cell-saleNumber="{ item }">
                        <span class="whitespace-nowrap">{{
                            item.saleNumber
                        }}</span>
                        <!-- Phones (#627): the hidden columns on a second line. -->
                        <span
                            class="block text-xs text-muted lg:hidden"
                            data-testid="row-meta"
                            >{{ item.date
                            }}<span class="md:hidden" data-testid="row-cashier">
                                · {{ item.cashier }}</span
                            ><span class="sm:hidden" data-testid="row-payment">
                                · {{ item.paymentType }}</span
                            ></span
                        >
                    </template>
                    <template #cell-amount="{ value }">
                        <span class="font-bold">{{ value }}</span>
                    </template>
                    <template #cell-paymentType="{ value }">
                        <Badge
                            :color="
                                value === PaymentType.CASH ? 'success' : 'info'
                            "
                            >{{ value }}</Badge
                        >
                    </template>
                    <template #cell-status="{ item }"
                        ><StatusBadge
                            :status="item.status"
                            :map="SALE_STATUS"
                            data-testid="sale-status"
                    /></template>
                </BaseTable>
            </PageCard>

            <BaseModal
                v-model="isDialogOpen"
                :title="pendingReversal ? reversalTitle : 'Sale Details'"
                max-width="32rem"
                scrollable
                :closable="!reversing"
            >
                <!-- The sale summary (#218, #328); the void/refund panel replaces it. -->
                <div
                    v-if="selectedSale && !pendingReversal"
                    class="space-y-4 text-sm"
                    data-testid="sale-receipt"
                >
                    <p
                        class="text-xs font-bold text-ink"
                        data-testid="not-official-receipt"
                    >
                        This is not an official receipt.
                    </p>
                    <p class="text-xs text-muted" data-testid="non-vat-notice">
                        {{ NON_VAT_NOTICE }}
                    </p>
                    <header class="space-y-2">
                        <p
                            class="text-xs font-bold uppercase tracking-widest text-muted"
                            data-testid="sale-store"
                        >
                            {{ identity.storeName
                            }}<template v-if="identity.branchName">
                                · {{ identity.branchName }}</template
                            >
                        </p>
                        <div
                            class="flex items-center justify-between gap-2"
                            data-testid="sale-total-row"
                        >
                            <p
                                class="num text-2xl font-extrabold text-ink"
                                data-testid="sale-total"
                            >
                                {{ formatCurrency(selectedSale.amount) }}
                            </p>
                            <StatusBadge
                                :status="selectedSale.status"
                                :map="SALE_STATUS"
                            />
                        </div>
                        <dl
                            class="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1 text-xs"
                            data-testid="sale-detail-grid"
                        >
                            <template v-if="selectedSale.offline">
                                <div
                                    class="contents"
                                    data-testid="sale-detail-date"
                                >
                                    <dt class="text-muted">Occurred</dt>
                                    <dd class="text-ink">
                                        <time :datetime="selectedSale.soldAt">{{
                                            receiptDate(selectedSale.soldAt)
                                        }}</time>
                                    </dd>
                                </div>
                                <div
                                    class="contents"
                                    data-testid="sale-detail-recorded"
                                >
                                    <dt class="text-muted">Recorded</dt>
                                    <dd class="text-ink">
                                        <time
                                            :datetime="selectedSale.createdAt"
                                            >{{
                                                receiptDate(
                                                    selectedSale.createdAt,
                                                )
                                            }}</time
                                        >
                                    </dd>
                                </div>
                            </template>
                            <template v-else>
                                <div
                                    class="contents"
                                    data-testid="sale-detail-date"
                                >
                                    <dt class="text-muted">Date</dt>
                                    <dd class="text-ink">
                                        <time
                                            :datetime="selectedSale.createdAt"
                                            >{{
                                                receiptDate(
                                                    selectedSale.createdAt,
                                                )
                                            }}</time
                                        >
                                    </dd>
                                </div>
                            </template>
                            <template v-if="selectedRow">
                                <div
                                    class="contents"
                                    data-testid="sale-detail-cashier"
                                >
                                    <dt class="text-muted">Cashier</dt>
                                    <dd class="text-ink">
                                        {{ selectedRow.cashier }}
                                    </dd>
                                </div>
                            </template>
                            <div
                                v-if="saleShift"
                                class="contents"
                                data-testid="sale-detail-shift"
                            >
                                <dt class="text-muted">Shift</dt>
                                <dd>
                                    <RouterLink
                                        :to="{
                                            name: 'Shifts',
                                            query: { id: saleShift._id },
                                        }"
                                        class="font-semibold text-leaf-700 underline"
                                        data-testid="sale-shift-link"
                                        >{{ saleShift.cashierName }} ·
                                        {{
                                            formatDate(saleShift.openedAt)
                                        }}</RouterLink
                                    >
                                </dd>
                            </div>
                            <dt class="text-muted">Sale</dt>
                            <dd class="min-w-0">
                                <div class="flex items-center gap-1">
                                    <span
                                        class="font-bold text-ink"
                                        data-testid="sale-number"
                                        >#{{ saleNumber(selectedId) }}</span
                                    >
                                    <BaseButton
                                        variant="ghost"
                                        size="sm"
                                        class="w-11 h-11"
                                        aria-label="Copy full ID"
                                        title="Copy full ID"
                                        data-testid="sale-id-copy"
                                        @click="copyId"
                                        ><Copy class="w-4 h-4"
                                    /></BaseButton>
                                    <span
                                        v-if="selectedSale.offlineNumber"
                                        class="text-muted"
                                        data-testid="sale-offline-number"
                                        >Offline #{{
                                            selectedSale.offlineNumber
                                        }}</span
                                    >
                                </div>
                                <code
                                    class="block break-all text-xs text-muted"
                                    data-testid="sale-full-id"
                                    >{{ selectedId }}</code
                                >
                            </dd>
                        </dl>
                    </header>

                    <p
                        v-if="selectedSale.offline"
                        class="rounded-control border border-warning-border bg-warning-bg p-2.5 text-xs text-warning-fg"
                        data-testid="sale-offline-notice"
                    >
                        Offline cash sale.
                        <strong v-if="selectedSale.stockShortfall"
                            >Stock shortfall — reconcile inventory.</strong
                        >
                        <span v-if="selectedSale.lateOffline"
                            >Admin-recorded after shift close; shown as a
                            separate closing-report addendum.</span
                        >
                    </p>

                    <section
                        class="border-t border-dashed border-line-strong pt-3"
                        data-testid="details-table"
                        aria-label="Items"
                    >
                        <div
                            v-if="detailsLoading"
                            class="flex justify-center py-4 text-muted"
                        >
                            <Spinner />
                        </div>
                        <div
                            v-else-if="detailsError"
                            role="alert"
                            class="flex flex-wrap items-center gap-2 text-sm text-danger-fg"
                            data-testid="table-error"
                        >
                            <span class="flex-1">{{ detailsError }}</span>
                            <BaseButton
                                variant="outline"
                                size="sm"
                                @click="loadDetails"
                                >Retry</BaseButton
                            >
                        </div>
                        <p v-else-if="!details.length" class="text-muted">
                            No lines on this sale
                        </p>
                        <ul v-else class="space-y-2">
                            <li
                                v-for="line in details"
                                :key="line._id"
                                class="flex items-start justify-between gap-3"
                                data-testid="sale-line"
                            >
                                <div>
                                    <p class="font-bold text-ink">
                                        {{ line.product?.name ?? 'N/A' }}
                                    </p>
                                    <p class="text-xs text-muted num">
                                        {{ lineQuantity(line) }} ×
                                        {{ formatCurrency(line.unitPrice ?? 0)
                                        }}{{ perUnit(line) }}
                                    </p>
                                </div>
                                <span class="num font-bold text-ink">{{
                                    formatCurrency(
                                        quantityAmount(
                                            line.unitPrice ?? 0,
                                            line.quantity,
                                            line.unit,
                                        ),
                                    )
                                }}</span>
                            </li>
                        </ul>
                    </section>

                    <!-- From the list row, so it stays visible when the lines fail to load. -->
                    <section
                        v-if="!detailsLoading"
                        class="space-y-1 border-t border-dashed border-line-strong pt-3"
                        aria-label="Totals"
                    >
                        <template v-if="selectedSale.discount">
                            <div class="flex justify-between text-muted">
                                <span>Subtotal</span>
                                <span class="num">{{
                                    formatCurrency(
                                        selectedSale.amount +
                                            selectedSale.discount.amount,
                                    )
                                }}</span>
                            </div>
                            <div
                                class="flex justify-between gap-3 text-success-fg"
                                data-testid="sale-discount"
                            >
                                <span
                                    >Discount ({{
                                        discountLabel(selectedSale.discount)
                                    }}) —
                                    {{ selectedSale.discount.reason }}</span
                                >
                                <span class="num"
                                    >-{{
                                        formatCurrency(
                                            selectedSale.discount.amount,
                                        )
                                    }}</span
                                >
                            </div>
                        </template>
                        <p
                            data-testid="details-total"
                            class="flex justify-between font-bold text-ink"
                        >
                            <span>Total charged</span>
                            <span class="num">{{
                                formatCurrency(selectedSale.amount)
                            }}</span>
                        </p>
                    </section>

                    <section
                        class="space-y-1 border-t border-dashed border-line-strong pt-3"
                        aria-label="Payment"
                    >
                        <div class="flex justify-between">
                            <span class="text-muted">Payment</span>
                            <span class="font-semibold">{{
                                paymentLabel(selectedSale.paymentType)
                            }}</span>
                        </div>
                        <div
                            v-for="tender in selectedSale.tenders"
                            :key="tender.type"
                            class="flex justify-between"
                        >
                            <span class="text-muted">{{
                                tenderLabel(tender.type)
                            }}</span>
                            <span class="num">{{
                                formatCurrency(tender.amount)
                            }}</span>
                        </div>
                        <div
                            v-if="hasCashTender(selectedSale)"
                            class="flex justify-between"
                            data-testid="sale-change"
                        >
                            <span class="text-muted">Change</span>
                            <span class="num">{{
                                formatCurrency(selectedSale.changeGiven)
                            }}</span>
                        </div>
                        <div
                            v-if="selectedSale.referenceNumber"
                            class="flex justify-between"
                            data-testid="sale-reference"
                        >
                            <span class="text-muted">GCash Ref</span>
                            <span class="font-mono"
                                >#{{ selectedSale.referenceNumber }}</span
                            >
                        </div>
                    </section>

                    <section
                        v-if="selectedSale.reversal"
                        class="space-y-1 rounded-control border border-danger-border bg-danger-bg p-3 text-xs text-danger-fg"
                        data-testid="sale-reversal"
                        aria-label="Reversal"
                    >
                        <p class="font-bold">
                            {{ reversedLabel(selectedSale.reversal.type) }} on
                            {{ receiptDate(selectedSale.reversal.at) }}
                        </p>
                        <p>Reason: {{ selectedSale.reversal.reason }}</p>
                        <p v-if="selectedSale.reversal.payoutAmount">
                            {{
                                formatCurrency(
                                    selectedSale.reversal.payoutAmount,
                                )
                            }}
                            cash paid back
                        </p>
                    </section>

                    <section
                        v-if="adminFacts.length"
                        class="space-y-1 border-t border-line pt-3 text-xs"
                        data-testid="sale-admin-facts"
                        aria-label="Approvals"
                    >
                        <div
                            v-for="fact in adminFacts"
                            :key="fact.label"
                            class="flex justify-between gap-3"
                        >
                            <span class="text-muted">{{ fact.label }}</span>
                            <span class="font-semibold text-right">{{
                                fact.value
                            }}</span>
                        </div>
                    </section>
                </div>

                <!-- The void/refund panel (#218): Back keeps what was entered. -->
                <div
                    v-if="pendingReversal && selectedSale"
                    class="space-y-3 text-sm"
                    data-testid="reversal-panel"
                >
                    <p class="text-center">
                        <span class="block text-xs text-muted"
                            >Sale #{{ saleNumber(selectedId) }}</span
                        >
                        <span
                            class="num text-3xl font-extrabold text-ink"
                            data-testid="reversal-amount"
                            >{{ formatCurrency(selectedSale.amount) }}</span
                        >
                    </p>
                    <p class="text-xs text-muted">
                        Every item goes back into stock and the sale no longer
                        counts toward revenue. This cannot be undone.
                    </p>
                    <BaseInput
                        id="reversal-reason"
                        v-model="reversalReason"
                        label="Reason"
                        :maxlength="STRING_LIMITS.REASON"
                        :placeholder="
                            pendingReversal === ReversalType.VOID
                                ? 'e.g. rang up twice'
                                : 'e.g. customer returned the items'
                        "
                    />
                    <p
                        v-if="reversalCash === 0"
                        class="text-xs text-muted"
                        data-testid="payout-none"
                    >
                        No cash is paid back: the sale was paid by GCash.
                    </p>
                    <p
                        v-else-if="loadingShifts"
                        class="text-xs text-muted"
                        data-testid="payout-loading"
                    >
                        Checking open shifts…
                    </p>
                    <div
                        v-else-if="shiftsError"
                        role="alert"
                        class="flex flex-wrap items-center gap-2 text-xs font-bold text-danger-fg"
                        data-testid="payout-shifts-error"
                    >
                        <span class="flex-1"
                            >Could not load open shifts: {{ shiftsError }}</span
                        >
                        <BaseButton
                            variant="outline"
                            size="sm"
                            @click="loadPayoutShifts(payoutRequired)"
                            >Retry</BaseButton
                        >
                    </div>
                    <p
                        v-else-if="!payoutRequired"
                        class="text-xs text-muted"
                        data-testid="payout-own-shift"
                    >
                        <template v-if="authStore.isAdmin"
                            >{{ formatCurrency(reversalCash) }} cash is paid
                            back out of the drawer of the shift this sale was
                            rung in.</template
                        >
                        <template v-else
                            >{{ formatCurrency(reversalCash) }} cash is paid
                            back out of your drawer.</template
                        >
                    </p>
                    <template v-else>
                        <p
                            v-if="openShifts.length === 0"
                            class="text-xs font-bold text-danger-fg"
                            data-testid="payout-no-open-shift"
                        >
                            {{ formatCurrency(reversalCash) }} cash must be paid
                            back, but no shift is open to pay it from. Open a
                            shift first.
                        </p>
                        <BaseSelect
                            v-else
                            id="payout-shift"
                            v-model="payoutShiftId"
                            :label="`Pay ${formatCurrency(reversalCash)} back from`"
                            :options="payoutOptions"
                            data-testid="payout-shift"
                        />
                    </template>
                </div>

                <template #footer>
                    <div
                        ref="saleFooter"
                        class="flex w-full flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between"
                        data-testid="sale-footer"
                    >
                        <template v-if="pendingReversal">
                            <BaseButton
                                variant="outline"
                                class="min-h-11"
                                :disabled="reversing"
                                data-testid="reversal-back"
                                @click="backToReceipt"
                                >Back</BaseButton
                            >
                            <BaseButton
                                variant="danger-solid"
                                class="min-h-11 disabled:bg-paper disabled:text-muted disabled:border disabled:border-line-strong disabled:shadow-none"
                                :loading="reversing"
                                :disabled="!canConfirmReversal"
                                data-testid="reversal-confirm"
                                @click="confirmReversal"
                                >Confirm
                                {{
                                    reversalLabel(pendingReversal).toLowerCase()
                                }}</BaseButton
                            >
                        </template>
                        <template v-else>
                            <div
                                v-if="canReverse"
                                class="grid grid-cols-2 gap-2.5 sm:flex sm:flex-row"
                                data-testid="sale-reverse-actions"
                            >
                                <BaseButton
                                    variant="danger"
                                    class="min-h-11 border border-danger-border bg-danger-bg"
                                    data-testid="sale-void"
                                    @click="startReversal(ReversalType.VOID)"
                                    >Void sale</BaseButton
                                >
                                <BaseButton
                                    variant="danger"
                                    class="min-h-11 border border-danger-border bg-danger-bg"
                                    data-testid="sale-refund"
                                    @click="startReversal(ReversalType.REFUND)"
                                    >Refund sale</BaseButton
                                >
                            </div>
                            <BaseButton
                                variant="outline"
                                class="min-h-11 sm:ml-auto"
                                :disabled="!summaryReceipt"
                                data-testid="sale-view-summary"
                                @click="isSummaryOpen = true"
                                >View sale summary</BaseButton
                            >
                            <BaseButton
                                variant="outline"
                                class="min-h-11 max-sm:hidden"
                                data-testid="sale-close"
                                @click="isDialogOpen = false"
                                >Close</BaseButton
                            >
                        </template>
                    </div>
                </template>
            </BaseModal>
        </PageFrame>
    </div>
    <ReceiptModal
        v-model="isSummaryOpen"
        review
        :receipt="summaryReceipt"
        :offline-number="selectedSale?.offlineNumber ?? null"
        :notice="summaryNotice"
    />
    <ManagerOverrideDialog
        v-model="isApprovalOpen"
        :request="approvalRequest"
        :summary="approvalSummary"
        @approved="completeApproval"
        @cancel="cancelApproval"
    />
</template>

<script setup lang="ts">
import { NON_VAT_NOTICE } from '@/utils/tax-notice';
import {
    formatQuantity,
    quantityAmount,
    receiptStoreIdentity,
    type ReceiptStoreIdentity,
    type SaleDiscountView,
    terminalDisplay,
    UnitOfMeasure,
    unitLabel,
} from '@grocery-pos/contracts';
import { computed, nextTick, reactive, ref, toRef } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import PageFrame from '@/components/ui/PageFrame.vue';
import { Copy, Plus } from '@lucide/vue';
import api from '@/axios';
import { useOfflineStore } from '@/stores/offline';
import ReceiptModal from '@/components/User/Sales/ReceiptModal.vue';
import { saleSummaryReceipt } from '@/components/User/Sales/receipt';
import ManagerOverrideDialog from '@/components/User/Sales/ManagerOverrideDialog.vue';
import { useManagerApproval } from '@/composables/useManagerApproval';

import BaseTable from '@/components/ui/BaseTable.vue';
import Spinner from '@/components/ui/Spinner.vue';
import BaseInput from '@/components/ui/BaseInput.vue';
import PageCard from '@/components/ui/PageCard.vue';
import FilterBar from '@/components/ui/FilterBar.vue';
import DateRangeFilter from '@/components/ui/DateRangeFilter.vue';
import { useDatePreset } from '@/composables/useDatePreset';
import { type DatePreset } from '@/views/User/Reports/presets';
import { useSalesLookups } from '@/composables/useSalesLookups';
import BaseModal from '@/components/ui/BaseModal.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import Badge from '@/components/ui/Badge.vue';
import StatusBadge from '@/components/ui/StatusBadge.vue';
import { SALE_HELP, SALE_STATUS } from '@/components/User/Sales/sale-status';
import BaseSelect from '@/components/ui/BaseSelect.vue';
import { formatCurrency } from '@/utils/currency';
import { dateRangeError } from '@/utils/rules';
import {
    discountLabel,
    hasCashTender,
    saleNumber,
} from '@/components/User/Sales/receipt';
import { storePresentation, terminalLabel } from '@/settings/presentation';
import { formatStoreDateTime } from '@/utils/datetime';
import {
    apiErrorCode,
    apiErrorMessages,
    apiErrorText,
} from '@/utils/api-error';
import { useListFetch, useListPaging } from '@/composables/useListFetch';
import {
    REPORT_LIMITS,
    ErrorCode,
    OverrideAction,
    type Paginated,
    PaymentType,
    ReversalType,
    type ReverseSaleRequest,
    Role,
    type Receipt,
    type SaleLine,
    type SaleReversalView,
    type SaleRow,
    saleNetCash,
    SaleStatus,
    type ShiftListItem,
    ShiftStatus,
    STRING_LIMITS,
    type Tender,
} from '@grocery-pos/contracts';
import { paymentLabel, tenderLabel } from '@/components/User/Sales/checkout';
import { useAuthStore } from '@/stores/auth';
import { Color, useUIStore } from '@/stores/ui';
import { useShiftStore } from '@/stores/shift';

/** The ledger fields of a sale that explain its total (centavos). */
interface SaleTotals {
    offline?: boolean;
    /** The offline summary's number, on synced offline sales (#416). */
    offlineNumber?: string;
    soldAt?: string;
    stockShortfall?: boolean;
    lateOffline?: boolean;
    amount: number;
    discount: SaleDiscountView | null;
    status: SaleStatus;
    paymentType: PaymentType;
    /** Empty for sales recorded before tenders were stored. */
    tenders: Tender[];
    changeGiven: number;
    referenceNumber: string | null;
    reversal: SaleReversalView | null;
    /** The shift the sale was rung in; null for sales from before shifts. */
    shift: string | null;
    /** ISO: when the server recorded it. */
    createdAt: string;
    /** Absent on sales from before store settings (#47). */
    storeIdentity?: ReceiptStoreIdentity;
}

/** A row of the sales table. */
interface SaleListRow {
    id: string;
    saleNumber: string;
    cashier: string;
    /** Formatted. */
    amount: string;
    totals: SaleTotals;
    paymentType: PaymentType;
    status: SaleStatus;
    /** Formatted in the store timezone. */
    date: string;
}

const authStore = useAuthStore();
const {
    isApprovalOpen,
    approvalRequest,
    approvalSummary,
    requestApproval,
    completeApproval,
    cancelApproval,
} = useManagerApproval();

const uiStore = useUIStore();
const shiftStore = useShiftStore();

/**
 * A non-admin without an open shift reads no sales, not even by number
 * (#526): say why the list is empty instead of "No orders found" (#531).
 */
const NO_SHIFT_NOTICE =
    'Open a shift to see your sales or find a sale by its number.';
const needsOpenShift = computed(
    () => !authStore.isAdmin && shiftStore.loaded && !shiftStore.activeShift,
);
const canSell = computed(() => authStore.hasRole(Role.Seller));

const router = useRouter();
const route = useRoute();
const inSellerLayout = computed(() => route?.name === 'Sales');
const { page, limit, search } = useListPaging(() => fetchSales(), 10);
const {
    categories,
    cashiers,
    error: filterError,
    refresh: refreshLookups,
} = useSalesLookups(authStore.isAdmin);
const filters = reactive({
    saleNumber:
        typeof router.currentRoute?.value.query.saleNumber === 'string' &&
        REPORT_LIMITS.SALE_SEARCH.test(
            router.currentRoute.value.query.saleNumber,
        )
            ? router.currentRoute.value.query.saleNumber
            : '',
    dateFrom: '',
    dateTo: '',
    paymentType: null as string | null,
    cashier: null as string | null,
    category: null as string | null,
});
/**
 * `?saleNumber=<full id>&details=1` (the dashboard's Recent Sales row, #243)
 * opens that sale's details once its row loads.
 */
let openOnLoad =
    router.currentRoute?.value.query.details === '1' &&
    /^[a-f\d]{24}$/i.test(filters.saleNumber)
        ? filters.saleNumber.toLowerCase()
        : null;
/**
 * `?shift=<id>` (a shift's View sales, #586, ADMIN only): that shift's
 * sales, named by a note above the table, until Clear Filters.
 */
const linkedShiftId =
    authStore.isAdmin &&
    typeof router.currentRoute?.value.query.shift === 'string' &&
    /^[a-f\d]{24}$/i.test(router.currentRoute.value.query.shift)
        ? router.currentRoute.value.query.shift
        : '';
const shiftFilter = ref(linkedShiftId);
const shiftNote = ref('');
if (linkedShiftId) void describeShift(linkedShiftId);
async function describeShift(id: string) {
    try {
        const { data } = await api.get<ShiftListItem>(`/shifts/${id}`);
        if (shiftFilter.value === id)
            shiftNote.value = `Showing sales of ${data.cashierName}'s shift opened ${formatDate(data.openedAt)}`;
    } catch {
        if (shiftFilter.value === id)
            shiftNote.value = 'Showing sales of one shift';
    }
}
const appliedFilters = ref<Record<string, string>>({
    ...(filters.saleNumber && { saleNumber: filters.saleNumber }),
    ...(linkedShiftId && { shift: linkedShiftId }),
});
const searchError = ref('');
/**
 * Says why a dashboard deep link opened no details (#248). Cleared by the
 * next applied search, filter, date preset or Clear Filters.
 */
const linkNotice = ref('');
/**
 * Consumed once: a reload or Back must not reopen it (#243), and a later
 * search or filter must not raise the not-found notice (#248).
 */
function consumeDeepLink() {
    if (openOnLoad === null) return;
    openOnLoad = null;
    const query = { ...router.currentRoute.value.query };
    delete query.details;
    void router.replace({ query });
}
function applyFilters() {
    consumeDeepLink();
    searchError.value = '';
    linkNotice.value = '';
    if (
        filters.saleNumber &&
        !REPORT_LIMITS.SALE_SEARCH.test(filters.saleNumber.trim())
    ) {
        searchError.value =
            'Enter a full sale ID or its final eight hexadecimal characters.';
        return;
    }
    if (dateRangeError(filters.dateFrom, filters.dateTo)) {
        // Shown by the date-range control itself (#254).
        return;
    }
    appliedFilters.value = {
        ...Object.fromEntries(
            Object.entries(filters)
                .filter(([, value]) => value)
                .map(([key, value]) => [key, String(value).trim()]),
        ),
        ...(shiftFilter.value && { shift: shiftFilter.value }),
    };
    search();
}
const {
    preset: datePreset,
    choose: choosePreset,
    edited: presetEdited,
    reset: resetPreset,
} = useDatePreset(
    toRef(filters, 'dateFrom'),
    toRef(filters, 'dateTo'),
    applyFilters,
);
/** A preset fills both dates, then applies once (#215). */
function pickPreset(value: string | null) {
    void choosePreset(value as DatePreset | null);
}
/** A manual date edit switches the preset to Custom and applies. */
function editDate() {
    presetEdited();
    applyFilters();
}
/** Applied filters in the Filters dialog: Cashier and Category (#254). */
const moreFiltersApplied = computed(
    () =>
        [appliedFilters.value.cashier, appliedFilters.value.category].filter(
            Boolean,
        ).length,
);
/** Clear Filters is enabled while any filter or preset is set. */
const filtersActive = computed(
    () =>
        !!datePreset.value ||
        Object.values(filters).some((value) => !!value) ||
        Object.keys(appliedFilters.value).length > 0 ||
        !!shiftFilter.value,
);
function clearFilters() {
    resetPreset();
    shiftFilter.value = '';
    shiftNote.value = '';
    if (router.currentRoute?.value.query.shift) {
        const query = { ...router.currentRoute.value.query };
        delete query.shift;
        void router.replace({ query });
    }
    Object.assign(filters, {
        saleNumber: '',
        dateFrom: '',
        dateTo: '',
        paymentType: null,
        cashier: null,
        category: null,
    });
    applyFilters();
}
const totalItems = ref(0);
const serverItems = ref<SaleListRow[]>([]);

const headers = [
    { key: 'saleNumber', title: 'Sale #' },
    { key: 'cashier', title: 'Cashier', hideBelow: 'md' as const },
    {
        key: 'amount',
        title: 'Amount',
        align: 'right' as const,
        help: SALE_HELP.amount,
    },
    {
        key: 'paymentType',
        title: 'Payment',
        hideBelow: 'sm' as const,
        help: SALE_HELP.payment,
    },
    { key: 'status', title: 'Status', help: SALE_HELP.status },
    { key: 'date', title: 'Date', hideBelow: 'lg' as const },
];

function formatDate(value: string | Date): string {
    return formatStoreDateTime(
        value instanceof Date ? value.toISOString() : value,
    );
}

function reversalLabel(type: ReversalType): string {
    return type === ReversalType.VOID ? 'Void' : 'Refund';
}

function reversedLabel(type: ReversalType): string {
    return type === ReversalType.VOID ? 'Voided' : 'Refunded';
}

const {
    loading,
    error: loadError,
    load: fetchSales,
} = useListFetch(
    () =>
        api.get<Paginated<SaleRow>>(`/sales`, {
            params: {
                page: page.value,
                limit: limit.value,
                ...appliedFilters.value,
            },
        }),
    (result) => {
        serverItems.value = result.data.data.map((sale) => ({
            id: sale._id,
            saleNumber: sale.offlineNumber
                ? `${saleNumber(sale._id)} · Offline #${sale.offlineNumber}`
                : saleNumber(sale._id),
            cashier: sale.cashier?.name ?? 'N/A',
            amount: formatCurrency(sale.amount ?? 0),
            totals: {
                offline: sale.offline,
                offlineNumber: sale.offlineNumber,
                soldAt: sale.soldAt,
                stockShortfall: sale.stockShortfall,
                lateOffline: sale.lateOffline,
                amount: sale.amount ?? 0,
                discount: sale.discount ?? null,
                // Sales from before statuses existed are completed.
                status: sale.status ?? SaleStatus.COMPLETED,
                paymentType: sale.paymentType,
                tenders: sale.tenders ?? [],
                changeGiven: sale.changeGiven ?? 0,
                referenceNumber: sale.referenceNumber ?? null,
                reversal: sale.reversal ?? null,
                shift: sale.shift ?? null,
                createdAt: sale.createdAt,
                storeIdentity: sale.storeIdentity,
            } satisfies SaleTotals,
            paymentType: sale.paymentType,
            status: sale.status ?? SaleStatus.COMPLETED,
            date: formatDate(sale.soldAt ?? sale.createdAt),
        }));

        totalItems.value = result.data.totalItems;
        const opening = serverItems.value.find(
            (row) => openOnLoad !== null && row.id.toLowerCase() === openOnLoad,
        );
        const linkMissing = openOnLoad !== null && !opening;
        consumeDeepLink();
        if (opening) void showDetails(opening);
        else if (linkMissing) {
            linkNotice.value = authStore.isAdmin
                ? "That sale couldn't be found."
                : "That sale isn't available here. Sales history shows only your current shift's sales.";
        }
    },
    'Could not load the sales.',
);

void fetchSales();

const isDialogOpen = ref(false);
const detailsLoading = ref(false);
const details = ref<SaleLine[]>([]);
const detailsError = ref('');
const selectedId = ref('');
const selectedSale = ref<SaleTotals | null>(null);
/** The clicked row: its cashier and date, hidden from the list at phone width (#210). */
const selectedRow = ref<SaleListRow | null>(null);

/** The sale's own store snapshot, else the current settings, as the register receipt. */
const identity = computed(
    () =>
        selectedSale.value?.storeIdentity ??
        receiptStoreIdentity(storePresentation.value, terminalLabel.value),
);

/** A receipt time, in the timezone the sale was recorded under. */
function receiptDate(iso: string | undefined): string {
    return formatStoreDateTime(iso, identity.value.timezone);
}

function lineQuantity(line: SaleLine): string {
    return line.unit
        ? formatQuantity(line.quantity, line.unit)
        : String(line.quantity);
}

function perUnit(line: SaleLine): string {
    return line.unit && line.unit !== UnitOfMeasure.PIECE
        ? `/${unitLabel(line.unit)}`
        : '';
}

/** Approvers and the paying drawer: ADMIN only, as the API sends them. */
const adminFacts = computed(() => {
    const sale = selectedSale.value;
    if (!authStore.isAdmin || !sale) return [];
    const facts: { label: string; value: string }[] = [];
    const approver = sale.discount?.approvedByName ?? sale.discount?.approvedBy;
    if (approver)
        facts.push({ label: 'Discount approved by', value: approver });
    const reversalApprover =
        sale.reversal?.approvedByName ?? sale.reversal?.approvedBy;
    if (sale.reversal && reversalApprover) {
        facts.push({
            label: `${reversalLabel(sale.reversal.type)} approved by`,
            value: reversalApprover,
        });
    }
    if (sale.reversal?.payoutShift) {
        facts.push({
            label: 'Paid back from shift',
            value: `#${saleNumber(sale.reversal.payoutShift)}`,
        });
    }
    return facts;
});

async function copyId() {
    try {
        await navigator.clipboard.writeText(selectedId.value);
        uiStore.queueMessage(Color.SUCCESS, 'Sale ID copied');
    } catch {
        uiStore.queueMessage(Color.ERROR, 'Could not copy the sale ID');
    }
}

// Whole-sale reversals require manager approval; a seller may reverse any
// cashier's sale from the last 30 days, found by its number (#526).
const canReverse = computed(
    () =>
        !useOfflineStore().offline &&
        (authStore.isAdmin || authStore.user?.roles.includes(Role.Seller)) &&
        selectedSale.value?.status === SaleStatus.COMPLETED,
);
const pendingReversal = ref<ReversalType | null>(null);
const reversalTitle = computed(() =>
    pendingReversal.value === ReversalType.VOID ? 'Void sale' : 'Refund sale',
);
const reversalReason = ref('');
const reversing = ref(false);

/**
 * Cash a void or refund hands back (issue #2): the sale's cash tender less
 * change, the same `saleNetCash` the API pays out. It comes out of the
 * sale's own shift while that is open; otherwise the admin picks an open
 * shift whose drawer pays it.
 */
const reversalCash = computed(() =>
    selectedSale.value
        ? saleNetCash({
              paymentType: selectedSale.value.paymentType,
              amount: selectedSale.value.amount,
              tenders: selectedSale.value.tenders,
              changeGiven: selectedSale.value.changeGiven,
          })
        : 0,
);
const openShifts = ref<ShiftListItem[]>([]);
const loadingShifts = ref(false);
/** Why the open shifts could not be loaded; never read as "none open". */
const shiftsError = ref('');
/** True when an open shift must be chosen to pay the cash back. */
const payoutRequired = ref(false);
const payoutShiftId = ref('');

const payoutOptions = computed(() => [
    { value: '', label: 'Choose an open shift…' },
    ...openShifts.value.map((shift) => ({
        value: shift._id,
        label: `${shift.cashierName} · ${terminalDisplay(shift.terminal)} · opened ${formatDate(shift.openedAt)}`,
    })),
]);

const canConfirmReversal = computed(
    () =>
        !!reversalReason.value.trim() &&
        !loadingShifts.value &&
        (!payoutRequired.value || !!payoutShiftId.value),
);

/** Loads the open shifts and works out whether one must be chosen. */
/** Counts open-shift loads, so only the latest one may write (#218). */
let shiftsCall = 0;

async function loadPayoutShifts(forceChoice = false) {
    const call = ++shiftsCall;
    const sale = selectedSale.value;
    if (!sale || reversalCash.value === 0 || !authStore.isAdmin) {
        payoutRequired.value = false;
        loadingShifts.value = false;
        return;
    }
    loadingShifts.value = true;
    shiftsError.value = '';
    try {
        const res = await api.get<Paginated<ShiftListItem>>('/shifts', {
            params: { page: 1, limit: 100, status: ShiftStatus.OPEN },
        });
        if (call !== shiftsCall) return;
        openShifts.value = res.data.data;
    } catch (error) {
        if (call !== shiftsCall) return;
        // Unknown, not "none open": say so and offer a retry. Without a
        // forced choice the server decides; it answers
        // SHIFT_PAYOUT_REQUIRED if a shift must be chosen.
        shiftsError.value = apiErrorText(error, 'Please try again.');
        openShifts.value = [];
        payoutRequired.value = forceChoice;
        return;
    } finally {
        if (call === shiftsCall) loadingShifts.value = false;
    }
    const ownShiftOpen =
        !!sale.shift && openShifts.value.some((s) => s._id === sale.shift);
    payoutRequired.value = forceChoice || !ownShiftOpen;
    // Never preselected: the admin picks the drawer that pays.
    if (
        !payoutRequired.value ||
        !openShifts.value.some((s) => s._id === payoutShiftId.value)
    ) {
        payoutShiftId.value = '';
    }
}

/**
 * Opens the void/refund panel. What was entered before Back stays; the
 * open shifts are checked again, keeping a chosen one that is still open.
 */
/** The type whose inputs the panel holds; another type starts afresh. */
let draftType: ReversalType | null = null;

function startReversal(type: ReversalType) {
    if (draftType !== type) {
        reversalReason.value = '';
        payoutShiftId.value = '';
    }
    draftType = type;
    pendingReversal.value = type;
    shiftsError.value = '';
    payoutRequired.value = false;
    void loadPayoutShifts();
    // The clicked button unmounts with the receipt (#561): the reason takes
    // the focus so it never drops to the panel or <body>.
    void focusAfterRender('#reversal-reason');
}

/** The details dialog's footer; its dialog scopes the focus lookups. */
const saleFooter = ref<HTMLElement | null>(null);

/**
 * Once the view has swapped, focuses the first of `selectors` found in the
 * details dialog, so the focus never drops to the panel or <body>.
 */
/** False for an element not rendered (`display: none`) where the browser can tell. */
function isRendered(el: HTMLElement): boolean {
    return typeof el.checkVisibility === 'function'
        ? el.checkVisibility()
        : true;
}

async function focusAfterRender(...selectors: string[]) {
    await nextTick();
    const dialog = saleFooter.value?.closest<HTMLElement>('[role="dialog"]');
    if (!dialog) return;
    for (const selector of selectors) {
        const el = dialog.querySelector<HTMLElement>(selector);
        // Skip controls hidden at this width, e.g. Close on phones (#631).
        if (el && !(el as HTMLButtonElement).disabled && isRendered(el)) {
            el.focus();
            return;
        }
    }
}

/**
 * Back to the receipt, keeping the reason and chosen shift. The focus
 * returns to the Void or Refund button that opened the panel (#561).
 */
function backToReceipt() {
    const type = pendingReversal.value;
    pendingReversal.value = null;
    void focusAfterRender(
        type === ReversalType.REFUND
            ? '[data-testid="sale-refund"]'
            : '[data-testid="sale-void"]',
        // The opener is gone when the sale can no longer be reversed here.
        // Close is hidden on phones (#631): then View sale summary, else ×.
        '[data-testid="sale-close"]',
        '[data-testid="sale-view-summary"]',
        '[data-modal-close]',
    );
}

function cancelReversal() {
    // Drops any open-shift load still in flight, e.g. across a sale switch.
    shiftsCall++;
    loadingShifts.value = false;
    draftType = null;
    pendingReversal.value = null;
    shiftsError.value = '';
    reversalReason.value = '';
    payoutShiftId.value = '';
    payoutRequired.value = false;
}

async function confirmReversal() {
    const type = pendingReversal.value;
    const reason = reversalReason.value.trim();
    if (!type || !canConfirmReversal.value || reversing.value) return;

    // A cashier's reversal is paid from their own shift, only on the
    // terminal it is bound to, GCash-only included (#509, #526): say so
    // before asking a manager.
    if (!authStore.isAdmin && shiftStore.otherTerminalNotice) {
        uiStore.queueMessage(Color.ERROR, shiftStore.otherTerminalNotice);
        return;
    }
    reversing.value = true;
    const action = type === ReversalType.VOID ? 'void' : 'refund';
    try {
        const body = {
            reason,
            ...(payoutRequired.value && { payoutShiftId: payoutShiftId.value }),
        } satisfies ReverseSaleRequest;
        const token = await requestApproval(
            {
                action:
                    type === ReversalType.VOID
                        ? OverrideAction.VOID
                        : OverrideAction.REFUND,
                context: { reversal: { saleId: selectedId.value, ...body } },
            },
            `${reversalLabel(type)} sale ${selectedId.value} for ${formatCurrency(selectedSale.value?.amount ?? 0)}. Reason: ${reason}`,
        );
        if (!token) return;
        await api.post(`/sales/${selectedId.value}/${action}`, body, {
            headers: { 'X-Manager-Approval': token },
        });
        uiStore.queueMessage(
            Color.SUCCESS,
            `Sale ${type === ReversalType.VOID ? 'voided' : 'refunded'}; stock returned`,
        );
        cancelReversal();
        isDialogOpen.value = false;
        await fetchSales();
    } catch (error) {
        const code = apiErrorCode(error);
        // The sale's shift closed since the check: ask for a shift now.
        if (
            code === ErrorCode.SHIFT_PAYOUT_REQUIRED ||
            code === ErrorCode.SHIFT_CLOSED
        ) {
            await loadPayoutShifts(true);
        }
        if (code === ErrorCode.SHIFT_OTHER_TERMINAL)
            shiftStore.onShiftRefusal(error);
        uiStore.queueMessage(
            Color.ERROR,
            apiErrorMessages(error, `Could not ${action} the sale`),
        );
    } finally {
        reversing.value = false;
    }
}

/** The sale summary reopened from Sale Details (#417). */
const isSummaryOpen = ref(false);

/**
 * The selected sale's summary, built from the server's sale and its
 * loaded lines only; null until the lines are in (#417).
 */
const summaryReceipt = computed<Receipt | null>(() => {
    const sale = selectedSale.value;
    const row = selectedRow.value;
    if (!sale || !row || detailsLoading.value || detailsError.value)
        return null;
    return saleSummaryReceipt({
        id: row.id,
        cashierName: row.cashier,
        occurredAt: sale.soldAt ?? sale.createdAt,
        status: sale.status,
        paymentType: sale.paymentType,
        referenceNumber: sale.referenceNumber,
        tenders: sale.tenders,
        changeGiven: sale.changeGiven,
        amount: sale.amount,
        discount: sale.discount,
        storeIdentity: sale.storeIdentity,
        lines: details.value,
    });
});

/** A reversed sale's summary says so above the paper. */
const summaryNotice = computed(() => {
    const reversal = selectedSale.value?.reversal;
    return reversal
        ? `${reversedLabel(reversal.type)} on ${receiptDate(reversal.at)}.`
        : null;
});

/** ADMIN Sale details: the shift it was rung in, linked to it (#586). */
const saleShift = ref<ShiftListItem | null>(null);
let shiftCall = 0;
async function loadSaleShift(id: string | null) {
    const call = ++shiftCall;
    saleShift.value = null;
    if (!authStore.isAdmin || !id) return;
    try {
        const { data } = await api.get<ShiftListItem>(`/shifts/${id}`);
        if (call === shiftCall && data?._id) saleShift.value = data;
    } catch {
        // The link is a convenience; the details still show.
    }
}

async function showDetails(row: SaleListRow) {
    isSummaryOpen.value = false;
    cancelReversal();
    selectedId.value = row.id;
    selectedSale.value = row.totals;
    selectedRow.value = row;
    isDialogOpen.value = true;
    const lines = loadDetails();
    void loadSaleShift(row.totals.shift);
    await lines;
}

/** Counts detail loads, so only the latest one may write (issue #20). */
let detailsCall = 0;

/**
 * Loads the selected sale's lines. The previous sale's lines are cleared
 * first, so they never show under this one's spinner, and a slower
 * response for a sale clicked earlier is dropped when it lands after a
 * later click (issue #20).
 */
async function loadDetails() {
    const call = ++detailsCall;
    detailsLoading.value = true;
    detailsError.value = '';
    details.value = [];
    try {
        const res = await api.get<SaleLine[]>(
            `/sales/details/${selectedId.value}`,
        );
        if (call === detailsCall) details.value = res.data;
    } catch (error) {
        if (call === detailsCall) {
            detailsError.value = apiErrorText(
                error,
                'Could not load the sale details.',
            );
        }
    } finally {
        if (call === detailsCall) detailsLoading.value = false;
    }
}
</script>
