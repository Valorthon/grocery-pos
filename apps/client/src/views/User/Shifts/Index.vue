<template>
    <PageFrame>
        <template #actions>
            <SegmentedFilter
                v-model="filters.status"
                label="Status"
                :options="statusOptions"
                @update:model-value="applyFilters"
            />
        </template>
        <FilterBar
            :searchable="false"
            compact
            :active="filtersActive"
            :filters-count="filters.cashier ? 1 : 0"
            class="mb-4"
            @clear="clearFilters"
        >
            <DateRangeFilter
                v-model:from="filters.dateFrom"
                v-model:to="filters.dateTo"
                id-prefix="shifts"
                to-label="To (inclusive)"
                :preset="datePreset"
                :error="dateRangeError(filters.dateFrom, filters.dateTo)"
                edit-on="change"
                :limit-range="false"
                @preset="pickPreset"
                @edit="editDate"
            />
            <template #more>
                <BaseSelect
                    id="shifts-cashier"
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
            </template>
        </FilterBar>
        <p v-if="filterError" role="alert" class="mb-4 text-sm text-red-700">
            {{ filterError }}
            <BaseButton variant="outline" @click="refreshLookups"
                >Retry filters</BaseButton
            >
        </p>
        <p
            v-if="linkNotice"
            role="status"
            data-testid="shift-link-notice"
            class="mb-4 text-sm text-muted"
        >
            {{ linkNotice }}
        </p>
        <BaseTable
            v-model:page="page"
            v-model:items-per-page="limit"
            :headers="headers"
            :items="rows"
            :loading="loading"
            :error="loadError"
            empty-text="No shifts found"
            :items-length="totalItems"
            row-click
            row-hint="Press Enter to open the shift report"
            @click:row="select"
            @retry="fetchShifts"
        >
            <template #cell-cashier="{ item }">
                {{ item.cashier }}
                <!-- Phones (#627): when it opened, on a second line. -->
                <span
                    class="block text-xs text-muted sm:hidden"
                    data-testid="row-meta"
                    >{{ item.opened }}</span
                >
            </template>
            <template #cell-status="{ item }"
                ><StatusBadge
                    :status="item.status"
                    :map="SHIFT_STATUS"
                    data-testid="shift-status"
            /></template>
            <template #cell-overShort="{ item }">
                <span
                    v-if="item.shift.report"
                    class="font-bold"
                    :class="overShortClass(item.shift.report)"
                    >{{ signed(item.shift.report.drawer.overShort) }}</span
                >
                <span v-else class="text-slate-400">—</span>
            </template>
        </BaseTable>

        <BaseModal
            v-model="isDialogOpen"
            :error="closeError"
            error-testid="force-close-error"
            :title="selected?.report ? '' : 'Open Shift'"
            max-width="56rem"
            scrollable
            :closable="!closing"
        >
            <template v-if="selected?.report" #header>
                <span class="text-xs font-bold text-emerald-700"
                    >Shift Close Report (Z-Read)</span
                >
            </template>

            <div v-if="selected?.report" class="mx-auto max-w-md">
                <ZReadReportView :report="selected.report" />
            </div>

            <div v-else-if="selected" class="space-y-4 text-sm">
                <div class="grid grid-cols-2 gap-2 text-slate-700">
                    <span class="text-slate-500">Cashier</span>
                    <span class="font-semibold">{{
                        selected.cashierName
                    }}</span>
                    <span class="text-slate-500">Terminal</span>
                    <span>{{ terminalDisplay(selected.terminal) }}</span>
                    <span class="text-slate-500">Opened</span>
                    <span>{{ formatDate(selected.openedAt) }}</span>
                    <span class="text-slate-500">Opening float</span>
                    <span>{{ formatCurrency(selected.openingFloat) }}</span>
                </div>

                <div
                    class="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800"
                >
                    Force-close an abandoned shift: count the cash in its drawer
                    below. The report records that you closed it.
                </div>

                <BillCountInput
                    v-model="closeCounts"
                    v-model:invalid="countsInvalid"
                />

                <div
                    class="flex items-center justify-between rounded-xl bg-slate-900 p-3.5 text-white"
                >
                    <span
                        class="text-xs font-bold uppercase tracking-wider text-slate-400"
                        >Counted cash</span
                    >
                    <span class="font-mono text-xl font-black text-leaf-300">
                        {{ formatCurrency(countedCash) }}
                    </span>
                </div>
            </div>

            <template #footer>
                <BaseButton
                    v-if="selected"
                    variant="outline"
                    data-testid="shift-view-sales"
                    :disabled="closing"
                    @click="viewSales(selected)"
                    >View sales</BaseButton
                >
                <BaseButton
                    v-if="selected && !selected.report"
                    variant="danger"
                    :loading="closing"
                    @click="forceClose"
                    >Force-close shift</BaseButton
                >
                <BaseButton
                    variant="outline"
                    :disabled="closing"
                    @click="isDialogOpen = false"
                    >Close</BaseButton
                >
            </template>
        </BaseModal>
        <ConfirmDialog :request="request" @answer="answer" />
    </PageFrame>
</template>

<script setup lang="ts">
import { SHIFT_HELP, SHIFT_STATUS } from '../list-help';
import PageFrame from '@/components/ui/PageFrame.vue';
import { computed, reactive, ref, toRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import SegmentedFilter from '@/components/ui/SegmentedFilter.vue';
import FilterBar from '@/components/ui/FilterBar.vue';
import DateRangeFilter from '@/components/ui/DateRangeFilter.vue';
import BaseSelect from '@/components/ui/BaseSelect.vue';
import { useDatePreset } from '@/composables/useDatePreset';
import { type DatePreset } from '@/views/User/Reports/presets';
import { useSalesLookups } from '@/composables/useSalesLookups';
import { dateRangeError } from '@/utils/rules';
import {
    billCountTotal,
    type BillCounts,
    type CloseShiftRequest,
    type Paginated,
    type ShiftListItem,
    ShiftStatus,
    terminalDisplay,
    type ZReadReport,
} from '@grocery-pos/contracts';
import api from '@/axios';
import BaseTable from '@/components/ui/BaseTable.vue';
import BaseModal from '@/components/ui/BaseModal.vue';
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue';
import { useConfirm } from '@/composables/useConfirm';
import BaseButton from '@/components/ui/BaseButton.vue';
import StatusBadge from '@/components/ui/StatusBadge.vue';
import BillCountInput from '@/components/User/Sales/BillCountInput.vue';
import { countsError } from '@/components/User/Sales/shift';
import ZReadReportView from '@/components/User/Sales/ZReadReportView.vue';
import { apiErrorMessage } from '@/stores/shift';
import { Color, useUIStore } from '@/stores/ui';
import { formatCurrency } from '@/utils/currency';
import { formatStoreDateTime } from '@/utils/datetime';
import { useListFetch, useListPaging } from '@/composables/useListFetch';

/**
 * ADMIN only (issue #2): every shift, open and closed, with each closed
 * shift's stored Z-read and a force-close for open ones. CSV and fuller
 * reporting are #44.
 */
const uiStore = useUIStore();

const { page, limit, search } = useListPaging(() => fetchShifts(), 10);
const totalItems = ref(0);
const shifts = ref<ShiftListItem[]>([]);
const router = useRouter();
const route = useRoute();
const {
    cashiers,
    error: filterError,
    refresh: refreshLookups,
} = useSalesLookups(true);

const statusOptions: { label: string; value: '' | ShiftStatus }[] = [
    { label: 'All shifts', value: '' },
    { label: 'Open', value: ShiftStatus.OPEN },
    { label: 'Closed', value: ShiftStatus.CLOSED },
];

function queryString(key: string): string {
    const value = route?.query[key];
    return typeof value === 'string' ? value : '';
}

/** `?status=OPEN|CLOSED` (Home's To do, #583) applies that status. */
const linkedStatus = Object.values(ShiftStatus).find(
    (status) => String(status) === queryString('status'),
);
/** `?id=<shift>` (Sale details, #586) opens that shift's dialog once. */
const linkedId = /^[a-f\d]{24}$/i.test(queryString('id'))
    ? queryString('id')
    : null;

const filters = reactive({
    dateFrom: '',
    dateTo: '',
    status: '',
    cashier: null as string | null,
});
if (linkedStatus) filters.status = linkedStatus;
const applied = ref<Record<string, string>>(
    linkedStatus ? { status: linkedStatus } : {},
);
const linkNotice = ref('');

/** Shifts opened in the date range, by status and cashier (#586). */
function applyFilters() {
    linkNotice.value = '';
    if (dateRangeError(filters.dateFrom, filters.dateTo)) return;
    applied.value = Object.fromEntries(
        Object.entries(filters)
            .filter(([, value]) => value)
            .map(([key, value]) => [key, String(value)]),
    );
    if (route?.query.status || route?.query.id) {
        const query = { ...route.query };
        delete query.status;
        delete query.id;
        void router?.replace({ query });
    }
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
function pickPreset(value: string | null) {
    void choosePreset(value as DatePreset | null);
}
function editDate() {
    presetEdited();
    applyFilters();
}
const filtersActive = computed(
    () =>
        !!datePreset.value ||
        Object.values(filters).some((value) => !!value) ||
        Object.keys(applied.value).length > 0,
);
function clearFilters() {
    resetPreset();
    Object.assign(filters, {
        dateFrom: '',
        dateTo: '',
        status: '',
        cashier: null,
    });
    applyFilters();
}

/** Sales history narrowed to this shift (#586). */
function viewSales(shift: ShiftListItem) {
    isDialogOpen.value = false;
    void router?.push({ name: 'SalesHistory', query: { shift: shift._id } });
}

const headers = [
    { key: 'cashier', title: 'Cashier' },
    {
        key: 'terminal',
        title: 'Terminal',
        help: SHIFT_HELP.terminal,
        hideBelow: 'md' as const,
    },
    { key: 'status', title: 'Status', help: SHIFT_HELP.status },
    { key: 'opened', title: 'Opened', hideBelow: 'sm' as const },
    { key: 'closed', title: 'Closed', hideBelow: 'sm' as const },
    {
        key: 'overShort',
        title: 'Over / Short',
        align: 'right' as const,
        help: SHIFT_HELP.overShort,
    },
];

const rows = computed(() =>
    shifts.value.map((shift) => ({
        id: shift._id,
        shift,
        cashier: shift.cashierName,
        terminal: terminalDisplay(shift.terminal),
        status: shift.status,
        opened: formatDate(shift.openedAt),
        closed: shift.closedAt ? formatDate(shift.closedAt) : '—',
    })),
);

function formatDate(value: string): string {
    return formatStoreDateTime(value);
}

function signed(value: number): string {
    return value > 0 ? `+${formatCurrency(value)}` : formatCurrency(value);
}

function overShortClass(report: ZReadReport): string {
    const v = report.drawer.overShort;
    if (v === 0) return 'text-emerald-700';
    return v > 0 ? 'text-amber-700' : 'text-rose-700';
}

const {
    loading,
    error: loadError,
    load: fetchShifts,
} = useListFetch(
    () =>
        api.get<Paginated<ShiftListItem>>('/shifts', {
            params: {
                page: page.value,
                limit: limit.value,
                ...applied.value,
            },
        }),
    (res) => {
        shifts.value = res.data.data;
        totalItems.value = res.data.totalItems;
    },
    'Could not load the shifts.',
);

void fetchShifts();
if (linkedId) void openLinked(linkedId);

/** Opens the deep-linked shift, whatever page it is on. */
async function openLinked(id: string) {
    try {
        const res = await api.get<ShiftListItem>(`/shifts/${id}`);
        select({ shift: res.data });
    } catch {
        linkNotice.value = "That shift couldn't be found.";
    }
    if (route?.query.id) {
        const query = { ...route.query };
        delete query.id;
        void router?.replace({ query });
    }
}

const { request, confirm, answer } = useConfirm();
const isDialogOpen = ref(false);
const selected = ref<ShiftListItem | null>(null);
const closeCounts = ref<BillCounts>({});
const countsInvalid = ref(false);
const closing = ref(false);
const closeError = ref('');
// Display only: the server adds the count up itself.
const countedCash = computed(() => billCountTotal(closeCounts.value));

// A changed count answers the last refusal; a new one shows on submit.
watch(closeCounts, () => {
    if (!closing.value) closeError.value = '';
});

function select(row: { shift: ShiftListItem }) {
    selected.value = row.shift;
    closeCounts.value = {};
    closeError.value = '';
    isDialogOpen.value = true;
}

async function forceClose() {
    const shift = selected.value;
    if (!shift || closing.value) return;
    const refused = countsError(closeCounts.value, countsInvalid.value);
    if (refused) {
        closeError.value = refused;
        return;
    }
    const ok = await confirm({
        title: 'Force-close shift?',
        message: `Close ${shift.cashierName}'s shift with ${formatCurrency(countedCash.value)} counted? This can't be undone: it saves their Z-read now.`,
        confirmLabel: 'Force-close',
        cancelLabel: 'Go back',
        danger: true,
    });
    if (!ok || selected.value !== shift || closing.value) return;
    closing.value = true;
    closeError.value = '';
    try {
        const res = await api.post<ZReadReport>(`/shifts/${shift._id}/close`, {
            counts: closeCounts.value,
        } satisfies CloseShiftRequest);
        selected.value = {
            ...shift,
            status: ShiftStatus.CLOSED,
            closedAt: res.data.closedAt,
            report: res.data,
        };
        uiStore.queueMessage(
            Color.SUCCESS,
            `Closed ${shift.cashierName}'s shift`,
        );
        await fetchShifts();
    } catch (err) {
        closeError.value = apiErrorMessage(err, 'Could not close the shift');
    } finally {
        closing.value = false;
    }
}
</script>
