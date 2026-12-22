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
                <p class="text-sm text-slate-600" data-testid="non-vat-notice">
                    {{ NON_VAT_NOTICE }}
                </p>
                <p v-if="options" class="text-sm" data-testid="report-limits">
                    Store timezone: {{ options.timeZone }} · Maximum
                    {{ options.maxDays }} days. Weeks start Monday.
                </p>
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
                    <!--
                        On a phone two figures share a row only while both
                        fit; a wider one takes its own row (#697).
                    -->
                    <div
                        data-testid="report-figures"
                        class="flex flex-wrap gap-3 sm:grid sm:grid-cols-3"
                    >
                        <div
                            class="grow basis-2/5 rounded-xl border border-slate-200 p-3"
                        >
                            <p class="text-sm">Net sales</p>
                            <p class="text-xl font-bold">
                                {{ formatCurrency(report.totals.netSales) }}
                            </p>
                        </div>
                        <div
                            class="grow basis-2/5 rounded-xl border border-slate-200 p-3"
                        >
                            <p class="text-sm">Known COGS · latest receipt</p>
                            <p class="text-xl font-bold">
                                {{ formatCurrency(report.totals.knownCogs) }}
                            </p>
                        </div>
                        <div
                            class="grow basis-2/5 rounded-xl border border-slate-200 p-3"
                        >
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
                        <p class="mt-2 text-sm text-slate-600">
                            Event-date reports: sales use their original time;
                            voids and refunds affect the day they happened.
                            Costs use latest-receipt estimates.
                        </p>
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
                    <figure
                        v-if="chart"
                        data-testid="report-chart"
                        class="rounded-xl border border-slate-200 bg-surface p-3 text-xs text-slate-600"
                    >
                        <div class="flex flex-wrap justify-between gap-2">
                            <span v-if="chart.maxText" data-chart="max"
                                >Highest: {{ chart.maxText }}</span
                            >
                            <span
                                class="ml-auto font-bold text-slate-900"
                                data-chart="last"
                                >{{ chart.last.key }}:
                                {{ chart.last.text }}</span
                            >
                        </div>
                        <svg
                            viewBox="0 0 600 180"
                            role="img"
                            :aria-label="chart.label"
                            preserveAspectRatio="none"
                            class="h-40 w-full"
                        >
                            <line
                                x1="0"
                                :y1="chart.zero"
                                x2="600"
                                :y2="chart.zero"
                                class="stroke-line-strong"
                            />
                            <polyline
                                :points="chart.polyline"
                                fill="none"
                                class="stroke-leaf-600"
                                stroke-width="3"
                                vector-effect="non-scaling-stroke"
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
                        </svg>
                        <div class="flex justify-between gap-2">
                            <span data-chart="from">{{ chart.from }}</span>
                            <span v-if="chart.minText" data-chart="min"
                                >Lowest: {{ chart.minText }} (line = ₱0)</span
                            >
                            <span data-chart="to">{{ chart.to }}</span>
                        </div>
                        <figcaption class="mt-1" data-chart="caption">
                            Net sales per day; days without sales are left out.
                            Each day's figures are in the table below.
                        </figcaption>
                    </figure>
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
                                class="inline-flex min-h-11 items-center rounded-control text-sm font-semibold text-leaf-700 underline focus-ring"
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
function dayNumber(day: string) {
    const [year, month, date] = day.split('-').map(Number);
    return Date.UTC(year, month - 1, date) / 86_400_000;
}
/**
 * Daily trend (#630): only for a day-grouped report over more than one day
 * with events. Rows exist only for days with events, so points sit at their
 * date's offset in the report range; labels are HTML (readable at any width).
 */
const chart = computed(() => {
    const current = report.value;
    if (!current || current.groupBy !== SalesReportGroup.DAY) return null;
    const rows = current.rows;
    const start = dayNumber(current.from);
    const span = dayNumber(current.to) - start;
    if (rows.length === 0 || span < 1) return null;
    const values = rows.map((row) => row.netSales);
    const realMax = Math.max(...values);
    const realMin = Math.min(...values);
    const min = Math.min(0, realMin);
    const max = Math.max(0, realMax, 1);
    const y = (value: number) => 170 - ((value - min) / (max - min)) * 160;
    const points = rows.map((row) => ({
        key: row.key,
        x: ((dayNumber(row.key) - start) / span) * 600,
        y: y(row.netSales),
        text: formatCurrency(row.netSales),
    }));
    const last = points[points.length - 1];
    return {
        points,
        last,
        polyline: points.map((p) => `${p.x},${p.y}`).join(' '),
        from: current.from,
        to: current.to,
        zero: y(0),
        maxText: realMax > 0 ? formatCurrency(realMax) : '',
        minText: realMin < 0 ? formatCurrency(realMin) : '',
        label: `Daily net sales trend, ${current.from} to ${current.to}; last sales day ${last.key} ${last.text}. Figures per day are in the table below.`,
    };
});
onMounted(() => void initialize());
onBeforeUnmount(() => {
    alive = false;
    generation++;
});
</script>
