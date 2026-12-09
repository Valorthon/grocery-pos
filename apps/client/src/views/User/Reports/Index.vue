<template>
    <PageFrame>
        <template #actions
            ><BaseButton
                :disabled="loading || exporting || !report"
                @click="exportCsv"
                >{{ exporting ? 'Exporting…' : 'Export CSV' }}</BaseButton
            ></template
        >
        <PageCard>
            <div class="space-y-5 p-5">
                <FilterBar
                    :searchable="false"
                    compact
                    :active="filtersActive && !!options"
                    :filters-count="moreFiltersApplied"
                    @search="apply"
                    @clear="clearFilters"
                >
                    <DateRangeFilter
                        v-model:from="filters.from"
                        v-model:to="filters.to"
                        id-prefix="report"
                        to-label="To (inclusive)"
                        :preset="preset"
                        :allow-all="false"
                        :limit-range="false"
                        @preset="onPreset"
                        @edit="preset = 'Custom'"
                    />
                    <BaseSelect
                        id="report-group"
                        v-model="filters.groupBy"
                        aria-label="Group by"
                        :options="
                            Object.values(SalesReportGroup).map((value) => ({
                                label: `Group by ${GROUP_LABELS[value].toLowerCase()}`,
                                value,
                            }))
                        "
                    />
                    <template #more>
                        <BaseSelect
                            id="report-cashier"
                            v-model="filters.cashier"
                            label="Cashier"
                            all-label="All cashiers"
                            :options="
                                cashiers.map((row) => ({
                                    label: row.name,
                                    value: row._id,
                                }))
                            "
                        />
                        <BaseSelect
                            id="report-payment"
                            v-model="filters.paymentType"
                            label="Payment"
                            all-label="All payments"
                            :options="
                                Object.values(PaymentType).map((value) => ({
                                    label: value,
                                    value,
                                }))
                            "
                        />
                        <BaseSelect
                            id="report-category"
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
                        />
                        <p class="text-xs text-muted">
                            Changes here apply with Run report.
                        </p>
                    </template>
                    <template #actions>
                        <BaseButton
                            type="submit"
                            class="min-h-11"
                            :disabled="loading || !options"
                            >{{
                                loading ? 'Loading…' : 'Run report'
                            }}</BaseButton
                        >
                    </template>
                </FilterBar>
                <p v-if="filterError" role="alert" class="text-sm text-red-700">
                    {{ filterError }}
                    <BaseButton variant="outline" @click="refreshFilters"
                        >Retry filters</BaseButton
                    >
                </p>
                <p v-if="error" role="alert" class="text-sm text-red-700">
                    {{ error }}
                    <BaseButton
                        variant="outline"
                        :disabled="loading"
                        @click="retry"
                        >Retry report</BaseButton
                    >
                </p>
                <p v-if="exportError" role="alert" class="text-sm text-red-700">
                    {{ exportError }}
                </p>
                <template v-if="report">
                    <p
                        class="text-sm font-semibold"
                        data-testid="report-applied"
                    >
                        {{ report.from }} through {{ report.to }} ·
                        {{ GROUP_LABELS[report.groupBy] }} ·
                        {{ report.timeZone }}
                    </p>
                    <div
                        data-testid="report-figures"
                        class="grid grid-cols-2 gap-3 sm:grid-cols-3"
                    >
                        <div class="rounded-xl border border-slate-200 p-3">
                            <p class="text-sm">Net sales</p>
                            <p class="text-xl font-bold">
                                {{ formatCurrency(report.totals.netSales) }}
                            </p>
                        </div>
                        <div class="rounded-xl border border-slate-200 p-3">
                            <p class="text-sm">Known COGS · latest receipt</p>
                            <p class="text-xl font-bold">
                                {{ formatCurrency(report.totals.knownCogs) }}
                            </p>
                        </div>
                        <div class="rounded-xl border border-slate-200 p-3">
                            <p class="text-sm">Gross margin estimate</p>
                            <p class="text-xl font-bold">
                                {{
                                    report.totals.grossMargin === null
                                        ? 'Incomplete cost coverage'
                                        : formatCurrency(
                                              report.totals.grossMargin,
                                          )
                                }}
                            </p>
                        </div>
                    </div>
                    <details
                        data-testid="report-notes"
                        class="rounded-xl border border-line p-3 text-sm"
                    >
                        <summary
                            class="cursor-pointer rounded-control font-bold focus-ring"
                        >
                            About these numbers
                        </summary>
                        <div class="mt-2 space-y-2">
                            <p class="text-sm text-slate-600">
                                Event-date reports: sales use their original
                                time; voids and refunds affect the day they
                                happened. Costs use latest-receipt estimates.
                            </p>
                            <p
                                class="text-sm text-slate-600"
                                data-testid="non-vat-notice"
                            >
                                {{ NON_VAT_NOTICE }}
                            </p>
                            <p v-if="options" class="text-sm">
                                Store timezone: {{ options.timeZone }} · Maximum
                                {{ options.maxDays }} days. Weeks start Monday.
                            </p>
                        </div>
                    </details>
                    <p class="text-sm" data-testid="cost-coverage">
                        {{ report.totals.knownCostLines }} known-cost /
                        {{ report.totals.unknownCostLines }} unknown-cost event
                        lines.
                        <span v-if="!report.totals.costCoverageComplete"
                            >Known-cost portion margin:
                            {{
                                formatCurrency(report.totals.knownGrossMargin)
                            }}. Missing costs are not zero.</span
                        >
                    </p>
                    <svg
                        v-if="chart"
                        viewBox="0 0 600 200"
                        role="img"
                        :aria-label="chart.label"
                        data-testid="report-chart"
                        class="h-48 w-full rounded-xl border border-slate-200 bg-surface"
                    >
                        <line
                            x1="10"
                            :y1="chart.zero"
                            x2="590"
                            :y2="chart.zero"
                            class="stroke-line-strong"
                        />
                        <text
                            x="10"
                            y="14"
                            class="fill-slate-600 text-xs"
                            data-chart="max"
                        >
                            {{ chart.maxText }}
                        </text>
                        <polyline
                            :points="
                                chart.points
                                    .map((p) => `${p.x},${p.y}`)
                                    .join(' ')
                            "
                            fill="none"
                            class="stroke-leaf-600"
                            stroke-width="3"
                        />
                        <circle
                            v-for="point in chart.points"
                            :key="point.key"
                            :cx="point.x"
                            :cy="point.y"
                            r="5"
                            class="fill-leaf-600"
                        >
                            <title>{{ point.key }}: {{ point.text }}</title>
                        </circle>
                        <text
                            :x="chart.last.x - 8"
                            :y="Math.max(chart.last.y - 10, 14)"
                            text-anchor="end"
                            class="fill-slate-900 text-xs font-bold"
                            data-chart="last"
                        >
                            {{ chart.last.text }}
                        </text>
                        <text
                            x="10"
                            y="194"
                            class="fill-slate-600 text-xs"
                            data-chart="from"
                        >
                            {{ chart.first.key }}
                        </text>
                        <text
                            x="590"
                            y="194"
                            text-anchor="end"
                            class="fill-slate-600 text-xs"
                            data-chart="to"
                        >
                            {{ chart.last.key }}
                        </text>
                    </svg>
                    <BaseTable
                        :headers="reportHeaders"
                        :items="report.rows"
                        caption="All amounts are pesos. Quantities remain separated by unit. A transaction can appear in several product/category groups; totals count it once."
                    >
                        <template #cell-transactions="{ item }">
                            {{ item.transactions }} /
                            {{ item.reversalTransactions }}
                        </template>
                        <template #cell-quantities="{ item }">
                            {{ quantityText(item.quantities) }}
                        </template>
                        <template
                            v-for="key in MONEY_KEYS"
                            :key="key"
                            #[`cell-${key}`]="{ item }"
                        >
                            {{ formatCurrency(item[key]) }}
                        </template>
                        <template #cell-grossMargin="{ item }">
                            {{
                                item.grossMargin === null
                                    ? 'Incomplete'
                                    : formatCurrency(item.grossMargin)
                            }}
                        </template>
                        <template #empty>
                            <EmptyState
                                title="No matching sales or reversal events."
                                hint="Try another date range or filter."
                            >
                                <template #icon
                                    ><ChartColumn :size="24"
                                /></template>
                            </EmptyState>
                        </template>
                        <template #footer>
                            <tr data-testid="report-totals" class="font-bold">
                                <th scope="row" class="py-3.5 px-5 text-left">
                                    Total
                                </th>
                                <td class="py-3.5 px-5 text-right num">
                                    {{ report.totals.transactions }} /
                                    {{ report.totals.reversalTransactions }}
                                </td>
                                <td class="py-3.5 px-5 text-right num">
                                    {{ quantityText(report.totals.quantities) }}
                                </td>
                                <td
                                    v-for="key in MONEY_KEYS"
                                    :key="key"
                                    class="py-3.5 px-5 text-right num"
                                >
                                    {{ formatCurrency(report.totals[key]) }}
                                </td>
                                <td class="py-3.5 px-5 text-right num">
                                    {{
                                        report.totals.grossMargin === null
                                            ? 'Incomplete'
                                            : formatCurrency(
                                                  report.totals.grossMargin,
                                              )
                                    }}
                                </td>
                            </tr>
                        </template>
                    </BaseTable>
                    <section
                        data-testid="reconciliation"
                        aria-labelledby="reconciliation-title"
                        class="flex flex-col gap-3"
                    >
                        <h2 id="reconciliation-title" class="text-sm font-bold">
                            Reconcile with shift Z-reads
                        </h2>
                        <div
                            class="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
                        >
                            <StatTile
                                v-for="tile in reconciliationTiles"
                                :key="tile.key"
                                :data-reconcile="tile.key"
                                :label="tile.label"
                                :value="tile.value"
                                :hint="tile.hint"
                            />
                        </div>
                        <details
                            data-testid="reconciliation-notes"
                            class="rounded-xl border border-line p-3 text-sm"
                        >
                            <summary
                                class="cursor-pointer rounded-control font-bold focus-ring"
                            >
                                How these numbers work
                            </summary>
                            <ul class="mt-2 list-disc space-y-1 pl-5">
                                <li
                                    v-for="line in SALES_REPORT_RECONCILIATION_NOTES"
                                    :key="line"
                                >
                                    {{ line }}
                                </li>
                            </ul>
                        </details>
                        <div>
                            <RouterLink
                                :to="{ name: 'Shifts' }"
                                data-testid="reconciliation-shifts"
                                :class="[...buttonClass('outline'), 'min-h-11']"
                                >Review original Z-reads and late
                                addenda</RouterLink
                            >
                        </div>
                    </section>
                </template>
            </div>
        </PageCard>
    </PageFrame>
</template>
<script setup lang="ts">
import { NON_VAT_NOTICE } from '@/utils/tax-notice';
import { GROUP_LABELS } from './group-labels';
import { REPORT_HELP } from './column-help';
import { computed, onMounted, onBeforeUnmount, reactive, ref } from 'vue';
import { isAxiosError } from 'axios';
import { RouterLink } from 'vue-router';
import {
    SALES_REPORT_RECONCILIATION_NOTES,
    PaymentType,
    REPORT_LIMITS,
    SalesReportGroup,
    formatQuantity,
    type SalesReport,
    type ReportOptions,
} from '@grocery-pos/contracts';
import api from '@/axios';
import PageCard from '@/components/ui/PageCard.vue';
import PageFrame from '@/components/ui/PageFrame.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import BaseSelect from '@/components/ui/BaseSelect.vue';
import FilterBar from '@/components/ui/FilterBar.vue';
import DateRangeFilter from '@/components/ui/DateRangeFilter.vue';
import BaseTable from '@/components/ui/BaseTable.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import type { TableHeader } from '@/components/ui/types';
import { ChartColumn } from '@lucide/vue';
import { apiErrorText } from '@/utils/api-error';
import { formatCurrency } from '@/utils/currency';
import { useSalesLookups } from '@/composables/useSalesLookups';
import StatTile from '@/components/ui/StatTile.vue';
import { buttonClass } from '@/components/ui/button-class';
import { presetRange, type ReportPreset } from './presets';

const {
    categories,
    cashiers,
    error: filterError,
    refresh: refreshFilters,
} = useSalesLookups();
const right = 'right' as const;
/** Every numeric column is right-aligned with tabular figures (#170). */
const reportHeaders: TableHeader[] = [
    { key: 'label', title: 'Group', rowHeader: true },
    {
        key: 'transactions',
        title: 'Sales / reversals',
        align: right,
        help: REPORT_HELP.transactions,
    },
    {
        key: 'quantities',
        title: 'Quantity (net)',
        align: right,
        help: REPORT_HELP.quantities,
    },
    {
        key: 'grossSales',
        title: 'Gross',
        align: right,
        help: REPORT_HELP.grossSales,
    },
    { key: 'discounts', title: 'Discounts', align: right },
    {
        key: 'voids',
        title: 'Voids',
        align: right,
        help: REPORT_HELP.voids,
    },
    {
        key: 'refunds',
        title: 'Refunds',
        align: right,
        help: REPORT_HELP.refunds,
    },
    {
        key: 'netSales',
        title: 'Net',
        align: right,
        help: REPORT_HELP.netSales,
    },
    {
        key: 'knownCogs',
        title: 'Known COGS',
        align: right,
        help: REPORT_HELP.knownCogs,
    },
    {
        key: 'grossMargin',
        title: 'Margin estimate',
        align: right,
        help: REPORT_HELP.grossMargin,
    },
];
const MONEY_KEYS = [
    'grossSales',
    'discounts',
    'voids',
    'refunds',
    'netSales',
    'knownCogs',
] as const;
function quantityText(quantities: SalesReport['totals']['quantities']): string {
    return quantities.map((q) => formatQuantity(q.net, q.unit)).join(', ');
}
const options = ref<ReportOptions | null>(null);
const preset = ref<ReportPreset>('Today');
const filters = reactive({
    from: '',
    to: '',
    groupBy: SalesReportGroup.DAY,
    cashier: null as string | null,
    category: null as string | null,
    paymentType: null as string | null,
});
type Query = {
    from: string;
    to: string;
    groupBy: SalesReportGroup;
    cashier?: string;
    category?: string;
    paymentType?: string;
};
const applied = ref<Query | null>(null);
const requested = ref<Query | null>(null);
const report = ref<SalesReport | null>(null);
// The four Z-read reconciliation figures as tiles (#216).
const reconciliationTiles = computed(() => {
    const r = report.value?.reconciliation;
    if (!r) return [];
    return [
        {
            key: 'charged',
            label: 'Original charged sales',
            value: formatCurrency(r.chargedSales),
            hint: 'Gross sales less discounts, by sale date',
        },
        {
            key: 'reversals',
            label: 'Reversal events',
            value: formatCurrency(r.reversalAmount),
            hint: 'Voids and refunds, by reversal date',
        },
        {
            key: 'prior',
            label: 'Prior-period reversals',
            value: formatCurrency(r.priorPeriodReversalAmount),
            hint: `${r.priorPeriodReversals} ${r.priorPeriodReversals === 1 ? 'reversal' : 'reversals'} of sales before this range`,
        },
        {
            key: 'late',
            label: 'Late offline occurrences',
            value: formatCurrency(r.lateOfflineNetSales),
            hint: `${r.lateOfflineTransactions} ${r.lateOfflineTransactions === 1 ? 'sale' : 'sales'} uploaded after ${r.lateOfflineTransactions === 1 ? 'its' : 'their'} shift closed`,
        },
    ];
});
const loading = ref(false);
const exporting = ref(false);
const error = ref('');
const exportError = ref('');
let generation = 0;
let alive = true;
function choosePreset() {
    const range = options.value
        ? presetRange(preset.value, options.value.today)
        : null;
    if (range) Object.assign(filters, range);
}
/** A pick from the date-range control. */
function onPreset(value: ReportPreset | null) {
    if (!value) return;
    preset.value = value;
    pickPreset();
}
/** Applied report filters in the Filters dialog (#254). */
const moreFiltersApplied = computed(
    () =>
        [
            applied.value?.cashier,
            applied.value?.paymentType,
            applied.value?.category,
        ].filter(Boolean).length,
);
/** A preset applies at once (#215); Custom waits for Run report. */
function pickPreset() {
    if (preset.value === 'Custom') return;
    choosePreset();
    apply();
}
/** Clear is enabled while the form is off Today with the default grouping. */
const filtersActive = computed(() => {
    const today = options.value
        ? presetRange('Today', options.value.today)
        : null;
    return !!(
        preset.value !== 'Today' ||
        filters.from !== today?.from ||
        filters.to !== today?.to ||
        filters.groupBy !== SalesReportGroup.DAY ||
        filters.cashier ||
        filters.category ||
        filters.paymentType
    );
});
/** Back to Today with the default grouping and every filter cleared. */
function clearFilters() {
    preset.value = 'Today';
    Object.assign(filters, {
        groupBy: SalesReportGroup.DAY,
        cashier: null,
        category: null,
        paymentType: null,
    });
    choosePreset();
    apply();
}
function requestFilters(): Query {
    return {
        from: filters.from,
        to: filters.to,
        groupBy: filters.groupBy,
        ...(filters.cashier ? { cashier: filters.cashier } : {}),
        ...(filters.category ? { category: filters.category } : {}),
        ...(filters.paymentType ? { paymentType: filters.paymentType } : {}),
    };
}
async function load(query: Query) {
    requested.value = { ...query };
    const turn = ++generation;
    loading.value = true;
    error.value = '';
    try {
        const { data } = await api.get<SalesReport>('/reports/sales', {
            params: query,
        });
        if (alive && turn === generation) {
            report.value = data;
            applied.value = { ...query };
        }
    } catch (cause) {
        if (alive && turn === generation)
            error.value = apiErrorText(cause, 'Could not load sales report.');
    } finally {
        if (alive && turn === generation) loading.value = false;
    }
}
function apply() {
    const from = Date.parse(filters.from);
    const to = Date.parse(filters.to);
    if (
        !Number.isFinite(from) ||
        !Number.isFinite(to) ||
        to < from ||
        (to - from) / 86400000 + 1 > REPORT_LIMITS.DAYS_MAX
    ) {
        error.value = `Choose a valid inclusive range of at most ${REPORT_LIMITS.DAYS_MAX} days.`;
        return;
    }
    void load(requestFilters());
}
async function initialize() {
    const turn = ++generation;
    loading.value = true;
    error.value = '';
    try {
        const { data } = await api.get<ReportOptions>('/reports/options');
        if (!alive || turn !== generation) return;
        options.value = data;
        choosePreset();
        apply();
    } catch (cause) {
        if (alive && turn === generation) {
            error.value = apiErrorText(
                cause,
                'Could not load report settings.',
            );
            loading.value = false;
        }
    }
}
function retry() {
    if (!options.value) void initialize();
    else if (requested.value) void load({ ...requested.value });
    else apply();
}
async function exportCsv() {
    if (!applied.value || exporting.value) return;
    exporting.value = true;
    exportError.value = '';
    const query = { ...applied.value };
    try {
        const { data } = await api.get<Blob>('/reports/sales.csv', {
            params: query,
            responseType: 'blob',
        });
        if (!alive) return;
        const url = URL.createObjectURL(data);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `sales-${query.from}-${query.to}-${query.groupBy}.csv`;
        anchor.click();
        URL.revokeObjectURL(url);
    } catch (cause) {
        if (isAxiosError(cause) && cause.response?.data instanceof Blob) {
            try {
                cause.response.data = JSON.parse(
                    await cause.response.data.text(),
                ) as unknown;
            } catch {
                /* Fall back to fixed error text. */
            }
        }
        if (alive)
            exportError.value = apiErrorText(
                cause,
                'Could not export sales report.',
            );
    } finally {
        if (alive) exporting.value = false;
    }
}
/**
 * Daily trend (#630): drawn only for a day-grouped report with two or more
 * days (one day has no trend; its figures are in the tiles), with the end
 * dates, the top of the scale and the last day's value as text, and each
 * day's value as a point title.
 */
const chart = computed(() => {
    const current = report.value;
    if (!current || current.groupBy !== SalesReportGroup.DAY) return null;
    const rows = current.rows;
    if (rows.length < 2) return null;
    const values = rows.map((row) => row.netSales);
    const min = Math.min(0, ...values);
    const max = Math.max(0, ...values, 1);
    const y = (value: number) => 170 - ((value - min) / (max - min)) * 150;
    const points = rows.map((row, index) => ({
        key: row.key,
        x: 10 + (index / (rows.length - 1)) * 580,
        y: y(row.netSales),
        text: formatCurrency(row.netSales),
    }));
    const first = points[0];
    const last = points[points.length - 1];
    return {
        points,
        first,
        last,
        zero: y(0),
        maxText: formatCurrency(max),
        label: `Daily net sales trend, ${first.key} to ${last.key}; last day ${last.text}`,
    };
});
onMounted(() => void initialize());
onBeforeUnmount(() => {
    alive = false;
    generation++;
});
</script>
