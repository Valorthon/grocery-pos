import { draftTable } from '@/components/ui/draft-table';

/** A cell's caption on a phone, read from its `data-label`. */
const CAPTION =
    'max-sm:before:block max-sm:before:text-xs max-sm:before:font-semibold max-sm:before:uppercase max-sm:before:tracking-wider max-sm:before:text-muted max-sm:before:content-[attr(data-label)]';

/**
 * The purchase order lines table (#628): the draft-table look from `sm`;
 * below it every line is a stacked card (product across the top, then
 * its captioned figures in two columns), the empty state spans the
 * visible width and the expected total is one full-width row, so nothing
 * scrolls sideways on a phone.
 */
export const poLinesTable = {
    wrap: `${draftTable.wrap} max-sm:overflow-x-visible`,
    table: `${draftTable.table} max-sm:block`,
    /** Visually hidden on a phone, still read as column headers. */
    head: 'max-sm:sr-only',
    body: `${draftTable.body} max-sm:block`,
    row: `${draftTable.row} max-sm:grid max-sm:grid-cols-2 max-sm:gap-x-3 max-sm:gap-y-2 max-sm:px-5 max-sm:py-3`,
    empty: 'max-sm:block',
    emptyCell: 'py-10 px-5 text-center max-sm:block',
    /** The empty state's own button; the Lines header's is enough on a phone. */
    emptyAdd: 'mt-4 min-h-11 max-sm:hidden',
    tdName: `${draftTable.tdName} max-sm:col-span-2 max-sm:p-0`,
    /** Added beside the `draftTable.tdActions` binding (#317 drift rule). */
    tdActions: 'max-sm:self-end max-sm:p-0',
    tdNum: `${draftTable.tdNum} max-sm:p-0 max-sm:text-left ${CAPTION}`,
    foot: 'max-sm:block',
    footRow:
        'border-t border-line font-bold text-ink max-sm:flex max-sm:justify-between max-sm:gap-3',
    footLabel: 'py-3 px-5 sm:text-right',
    footFiller: 'max-sm:hidden',
} as const;
