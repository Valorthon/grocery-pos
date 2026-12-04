import { readonly, shallowRef, ref } from 'vue';
import {
    TERMINAL_NOT_SET,
    SETTINGS_LIMITS,
    type StoreSettings,
} from '@grocery-pos/contracts';
export const initialSettings: StoreSettings = {
    storeName: 'Grocery POS',
    branchName: '',
    address: '',
    contactNumber: '',
    tin: '',
    receiptFooter: 'Thank you for shopping!',
    timezone: 'Asia/Manila',
    currency: 'PHP',
    defaultReorderLevel: 10,
    expiryAlertDays: SETTINGS_LIMITS.EXPIRY_ALERT_DAYS_DEFAULT,
    version: 0,
};
export const storePresentation = shallowRef<StoreSettings>({
    ...initialSettings,
});
const TERMINAL_KEY = 'grocery_pos_terminal_label_v1';
/** The saved label, or '' when none is saved (or storage is unreadable). */
function readSavedTerminal(): string {
    try {
        return (
            localStorage
                .getItem(TERMINAL_KEY)
                ?.trim()
                .slice(0, SETTINGS_LIMITS.TERMINAL) ?? ''
        );
    } catch {
        return '';
    }
}
const savedTerminal = ref(readSavedTerminal());
/** The label for display: the saved one, else "Not set" (never made up). */
export const terminalLabel = ref(savedTerminal.value || TERMINAL_NOT_SET);
/** The saved label itself, '' while none is saved ("Not set", #502). */
export const savedTerminalLabel = readonly(savedTerminal);
/**
 * Fallback threshold (#502): below this storage quota the browser is most
 * likely a Guest or Incognito window, whose storage ends when it closes.
 * Used only where the JS heap limit is unknown.
 */
export const EPHEMERAL_QUOTA_BYTES = 120 * 1024 * 1024;
/**
 * Best-effort guess that this is a Guest/Incognito window (#502). Chromium
 * caps such a profile's quota near its memory budget, so where
 * `performance.memory` exists a quota under twice the JS heap limit counts;
 * elsewhere a quota under `EPHEMERAL_QUOTA_BYTES`. No estimate is false.
 *
 * Only older browsers can be caught (#532, owner decision 2026-11-28: best
 * effort only). Chrome M148+ reports `quota` as usage + 10 GiB in Incognito,
 * Guest and normal profiles alike, on purpose, so such windows can't be
 * detected (blink-dev PSA "Predictable reported storage quota",
 * chromestatus.com/feature/4977371751645184). The real safeguard is the
 * README/RECOVERY advice: a normal profile, never Guest/Incognito.
 */
export async function looksEphemeralBrowser(
    storage: Pick<StorageManager, 'estimate'> | undefined = typeof navigator ===
    'undefined'
        ? undefined
        : navigator.storage,
    heapLimit: number | undefined = (
        globalThis.performance as
            | (Performance & { memory?: { jsHeapSizeLimit?: number } })
            | undefined
    )?.memory?.jsHeapSizeLimit,
): Promise<boolean> {
    if (!storage || typeof storage.estimate !== 'function') return false;
    try {
        const quota = (await storage.estimate())?.quota;
        if (typeof quota !== 'number' || quota <= 0) return false;
        const threshold =
            typeof heapLimit === 'number' && heapLimit > 0
                ? 2 * heapLimit
                : EPHEMERAL_QUOTA_BYTES;
        return quota < threshold;
    } catch {
        return false;
    }
}
/** Whether this browser has a saved label, apart from the default (#399). */
export function hasSavedTerminalLabel(): boolean {
    return savedTerminal.value !== '';
}
/** Re-read the saved label, e.g. after another tab saved it (#399). */
export function refreshSavedTerminalLabel(): void {
    savedTerminal.value = readSavedTerminal();
    terminalLabel.value = savedTerminal.value || TERMINAL_NOT_SET;
}
/**
 * A LAN terminal (#399): a single-pc build opened by any address but
 * localhost (the main PC). It must have a saved label before opening a
 * shift, so its Z-reads never all read "Not set". Presentation only: the
 * label has no permission significance and the API checks nothing.
 */
export function isLanTerminal(
    appEnv: string | undefined = import.meta.env.VITE_APP_ENV as
        string | undefined,
    hostname: string = window.location.hostname,
): boolean {
    return appEnv === 'single-pc' && hostname !== 'localhost';
}
export const TERMINAL_LABEL_REQUIRED =
    "Ask an admin to set this terminal's label in Store settings.";
export function saveTerminalLabel(value: string): boolean {
    const label = value.trim();
    if (!label || label.length > SETTINGS_LIMITS.TERMINAL) return false;
    try {
        localStorage.setItem(TERMINAL_KEY, label);
        terminalLabel.value = label;
        savedTerminal.value = label;
        return true;
    } catch {
        return false;
    }
}
export function validSettings(value: unknown): value is StoreSettings {
    if (!value || typeof value !== 'object') return false;
    const row = value as Record<string, unknown>;
    const fields = [
        'storeName',
        'branchName',
        'address',
        'contactNumber',
        'tin',
        'receiptFooter',
        'timezone',
    ] as const;
    if (
        !fields.every(
            (key) => typeof row[key] === 'string' && row[key].length <= 1000,
        ) ||
        row.currency !== 'PHP' ||
        !Number.isSafeInteger(row.version) ||
        Number(row.version) < 0 ||
        !Number.isInteger(row.defaultReorderLevel) ||
        Number(row.defaultReorderLevel) < 0 ||
        Number(row.defaultReorderLevel) > SETTINGS_LIMITS.REORDER_LEVEL ||
        !validExpiryAlertDays(row.expiryAlertDays)
    )
        return false;
    try {
        new Intl.DateTimeFormat('en', {
            timeZone: row.timezone as string,
        }).format();
        return true;
    } catch {
        return false;
    }
}
/** Whole days, as the API's settings DTO accepts (#213). */
export function validExpiryAlertDays(value: unknown): value is number {
    return (
        Number.isInteger(value) &&
        Number(value) >= SETTINGS_LIMITS.EXPIRY_ALERT_DAYS_MIN &&
        Number(value) <= SETTINGS_LIMITS.EXPIRY_ALERT_DAYS_MAX
    );
}
