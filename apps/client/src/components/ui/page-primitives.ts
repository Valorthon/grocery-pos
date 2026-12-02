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
