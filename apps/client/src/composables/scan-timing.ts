/**
 * The longest gap between two keystrokes of one scan (issue #214). Hand
 * typing is far slower; Bluetooth wedges can be slow or bursty, so this is
 * generous. Kept free of imports so pure helpers can share it (#323).
 */
export const SCAN_KEY_INTERVAL_MS = 200;

/**
 * The pause in typing after which the register's matches dialog may open
 * (#572). Longer than `SCAN_KEY_INTERVAL_MS`, so a scanner's burst never
 * opens it; the search itself starts earlier (`MATCHES_PREFETCH_MS`).
 */
export const MATCHES_DELAY_MS = 250;

/**
 * The pause in typing after which the register's live search request goes
 * out, ahead of `MATCHES_DELAY_MS`, so the answer is usually back by the
 * time the dialog may open. A scanner's burst that pauses this long only
 * costs a request that its Enter aborts.
 */
export const MATCHES_PREFETCH_MS = 80;
