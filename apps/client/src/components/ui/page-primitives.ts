import type { InjectionKey } from 'vue';
import type { RouteLocationRaw } from 'vue-router';

/** One PageHeader breadcrumb; the last one usually has no `to`. */
export interface Breadcrumb {
    label: string;
    to?: RouteLocationRaw;
}

/**
 * Provided by an admin section page (#580): a PageFrame inside it leaves
 * the h1, the width and the tab bar to the section and shows only the
 * tab's summary, its own title when it passes one, and its actions.
 */
export const IN_SECTION: InjectionKey<boolean> = Symbol('in-section');

/**
 * A header with buttons (SectionPage's, PageHeader's). From `sm` the
 * buttons sit beside the title; on phones (#729) they go under it.
 */
export const HEADER_ROW =
    'flex flex-wrap items-end justify-between gap-3 max-sm:flex-col max-sm:flex-nowrap max-sm:items-stretch';

/**
 * The buttons of such a header. On phones (#729) they share the full width,
 * two to a row and a lone or last odd one full width. The half-row basis
 * makes a pair exactly equal, or, when either label is wider than its half
 * (`min-w-fit`), wraps it to full-width rows; no label is ever cut off.
 * Only direct buttons and links stretch, not a count tile or status chips.
 */
export const HEADER_ACTIONS =
    'flex flex-wrap items-center gap-2 max-sm:[&>:is(a,button)]:min-h-11 max-sm:[&>:is(a,button)]:min-w-fit max-sm:[&>:is(a,button)]:flex-[1_1_calc(50%-0.25rem)] max-sm:[&>:is(a,button)]:px-3 max-sm:[&>:is(a,button)]:text-center max-sm:[&>:is(a,button)]:text-sm';
