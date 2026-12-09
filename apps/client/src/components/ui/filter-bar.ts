/**
 * One height for every field in a compact filter row (#254): the 44px of
 * its buttons (`min-h-11`), so selects, inputs and buttons line up.
 */
export const COMPACT_HEIGHT = '[&_input]:min-h-11 [&_select]:min-h-11';

/** Tailwind's `sm` breakpoint (40rem): below it FilterBar folds (#632). */
export const SM_QUERY = '(min-width: 40rem)';
