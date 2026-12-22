import { ref } from 'vue';
import { PaymentType } from '@grocery-pos/contracts';
import {
    REGISTER_KEYS,
    REGISTER_KEY_LABELS,
} from '@/composables/useRegisterShortcuts';
import { METHOD_KEYS } from './checkout';

/** One row of the keyboard shortcuts list (#557). */
export interface ShortcutRow {
    keys: string;
    label: string;
}

export interface ShortcutGroup {
    title: string;
    rows: ShortcutRow[];
}

const reg = (name: keyof typeof REGISTER_KEYS): ShortcutRow => ({
    keys: REGISTER_KEYS[name],
    label: REGISTER_KEY_LABELS[name],
});

const METHOD_LABELS: Record<PaymentType, string> = {
    [PaymentType.CASH]: 'Pay by cash',
    [PaymentType.GCASH]: 'Pay by GCash',
    [PaymentType.SPLIT]: 'Split payment',
};

/**
 * Every register key, grouped (#557, owner decision 2026-11-30). Built from
 * `REGISTER_KEYS` and `METHOD_KEYS`, so a renamed key shows here too;
 * `shortcuts-list.spec.ts` fails when a bound key is missing.
 */
export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
    {
        title: 'Register',
        rows: [
            reg('SCAN'),
            { keys: 'Escape', label: 'Clear the scan box' },
            reg('DISCOUNT'),
            reg('CHARGE'),
            {
                keys: '↑ ↓',
                label: 'In the tender panel: move between its controls',
            },
            reg('PARK'),
            reg('PARKED'),
            reg('VOID'),
            reg('UNDO'),
            reg('CASH_IN'),
            reg('CASH_DROP'),
            reg('END_SHIFT'),
        ],
    },
    {
        title: 'Ticket line / quantity',
        rows: [
            reg('LINE_QUANTITY'),
            reg('REMOVE_LINE'),
            {
                keys: '↑ ↓',
                label: 'Keep the quantity, go to the line above or below',
            },
            { keys: 'Enter', label: 'Keep the quantity, back to the scan box' },
            {
                keys: 'Escape',
                label: 'Drop the typed quantity, back to the scan box',
            },
        ],
    },
    {
        title: 'Matches',
        rows: [
            { keys: '↓', label: 'From the search field: into the matches' },
            { keys: '← ↑ → ↓', label: 'Move between matches' },
            {
                keys: 'Enter',
                label: 'In the search field: add the only match, else go to the first',
            },
            { keys: 'Enter / Space', label: 'Add the focused match' },
            {
                keys: 'Escape',
                label: 'Close the matches, back to an empty scan box',
            },
        ],
    },
    {
        title: 'Payment',
        rows: [
            ...[PaymentType.CASH, PaymentType.GCASH, PaymentType.SPLIT].map(
                (type) => ({
                    keys: METHOD_KEYS[type],
                    label: METHOD_LABELS[type],
                }),
            ),
            { keys: '← →', label: 'Change the payment method' },
            {
                keys: '↓ / ↑',
                label: 'In a cash field: next / previous quick amount',
            },
            { keys: 'Enter', label: 'Confirm the payment' },
        ],
    },
    {
        title: 'Transaction complete',
        rows: [
            { keys: 'Enter', label: 'Next sale' },
            {
                keys: '↑ ↓ PgUp PgDn Home End',
                label: 'Scroll the sale summary',
            },
            { keys: 'Scan', label: 'Start the next sale with that item' },
        ],
    },
    {
        title: 'Parked tickets',
        rows: [
            { keys: '↑ ↓', label: 'Choose a ticket' },
            { keys: 'Enter', label: 'Resume the chosen ticket' },
            { keys: 'Delete', label: 'Discard the chosen ticket (asks)' },
        ],
    },
    {
        title: 'Seller dashboard',
        rows: [reg('GO_TO_REGISTER'), reg('LAST_ZREAD')],
    },
    {
        title: 'Other',
        rows: [reg('MENU'), reg('SHORTCUTS')],
    },
];

/** Whether the keyboard shortcuts list is open (menu item or Alt+K). */
export const shortcutsListOpen = ref(false);
