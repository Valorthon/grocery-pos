import type { Component } from 'vue';

/**
 * One of the register's occasional actions (Park Ticket, Parked, Cash In,
 * Cash Drop, End Shift, Customer display). The single source for its button (from `sm`), its
 * item in the phone's "Actions" menu (#702) and its Alt key.
 */
export interface RegisterAction {
    /** Also the button's and the menu item's `data-testid`. */
    id:
        | 'park-ticket'
        | 'parked-tickets'
        | 'cash-in'
        | 'cash-drop'
        | 'end-shift'
        | 'customer-display';
    label: string;
    /** Its Alt key (`REGISTER_KEYS`), if it has one. */
    shortcut?: string;
    /**
     * An icon button with `label` as its name, and never in the phone's
     * menu (the customer display #603: a phone has no second screen).
     */
    iconOnly?: boolean;
    title?: string;
    icon?: Component;
    tone: 'plain' | 'success' | 'warning' | 'danger';
    disabled?: boolean;
    run: () => void;
}
