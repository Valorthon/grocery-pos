/**
 * The longest gap between two keystrokes of one scan (issue #214). Hand
 * typing is far slower; Bluetooth wedges can be slow or bursty, so this is
 * generous. Kept free of imports so pure helpers can share it (#323).
 */
export const SCAN_KEY_INTERVAL_MS = 200;

/**
 * The pause in typing after which the register's live search runs and,
 * with a match, opens the matches dialog (#572). Longer than
 * `SCAN_KEY_INTERVAL_MS`, so a scanner's burst never opens it.
 */
export const MATCHES_DELAY_MS = 300;
