import { onBeforeUnmount, onMounted } from 'vue';
import { anyModalOpen } from '@/components/ui/modal-stack';

/**
 * The register's keys (issue #22, product decision 2026-09-25). F5 is
 * never bound: it stays the browser's refresh. F4 and Delete are the
 * ticket's line keys (#23).
 */
export const REGISTER_KEYS = {
    /** Focus the scan / search box. */
    SCAN: 'F2',
    /** Open the order discount. */
    DISCOUNT: 'F8',
    /** Open Tender & Charge. */
    CHARGE: 'F9',
    /** The top ticket line's quantity; ↑/↓ then move between lines. */
    LINE_QUANTITY: 'F4',
    /**
     * Remove the focused ticket line, or the highlighted line from an
     * empty scan box (#85), with Undo. Never while typing text.
     */
    REMOVE_LINE: 'Delete',
    // Alt + letter for the occasional actions (#556, owner decisions
    // 2026-11-30). Never Alt+D, E or F: Chrome owns those.
    /** Park the ticket. */
    PARK: 'Alt+P',
    /** Open the parked tickets (resume). */
    PARKED: 'Alt+R',
    /** Void the ticket (asks first). */
    VOID: 'Alt+V',
    /** Undo the last line removal, while the Undo bar shows. */
    UNDO: 'Alt+U',
    /** Cash In. */
    CASH_IN: 'Alt+I',
    /** Cash Drop. */
    CASH_DROP: 'Alt+O',
    /** End shift. */
    END_SHIFT: 'Alt+S',
    /** The seller menu: the drawer below lg, else focus the sidebar. */
    MENU: 'Alt+M',
    /** The keyboard shortcuts list (#557). */
    SHORTCUTS: 'Alt+K',
    /** Seller dashboard (#642): Go to register, or Start shift. */
    GO_TO_REGISTER: 'Alt+G',
    /** Seller dashboard (#642): the last Z-read. */
    LAST_ZREAD: 'Alt+Z',
} as const;

export type RegisterKey = (typeof REGISTER_KEYS)[keyof typeof REGISTER_KEYS];

/**
 * What each register key does, in words, for the shortcuts list (#557).
 * Typed by `REGISTER_KEYS`, so a new key without a label fails to compile.
 */
export const REGISTER_KEY_LABELS: Record<keyof typeof REGISTER_KEYS, string> = {
    SCAN: 'Scan box',
    DISCOUNT: 'Discount',
    CHARGE: 'Tender & Charge',
    LINE_QUANTITY: 'Quantity of the top line',
    REMOVE_LINE: 'Remove the selected line',
    PARK: 'Park ticket',
    PARKED: 'Parked tickets',
    VOID: 'Void ticket',
    UNDO: 'Undo the last removal',
    CASH_IN: 'Cash In',
    CASH_DROP: 'Cash Drop',
    END_SHIFT: 'End shift',
    MENU: 'Seller menu',
    SHORTCUTS: 'Keyboard shortcuts',
    GO_TO_REGISTER: 'Go to register, or Start shift',
    LAST_ZREAD: 'Last Z-read',
};

/** Alt + one of these letters is never bound: the browser's menus. */
export const RESERVED_ALT_LETTERS = ['D', 'E', 'F'] as const;

export interface Shortcut {
    /** May be async: the handler is not awaited (fire and forget). */
    run: (event: KeyboardEvent) => void | Promise<void>;
    /**
     * Whether the key works while the focus is in a text field. Defaults
     * to true for function keys (they type nothing) and false for every
     * other key, so e.g. Delete still deletes text in a field.
     */
    whileTyping?: boolean;
    /**
     * Checked last: when it answers false the key is left alone (its
     * default is not prevented), e.g. Delete in a scan box with text.
     */
    when?: (event: KeyboardEvent) => boolean;
    /**
     * Acts on the first press only: an auto-repeat (a held or stuck key)
     * is left alone. For keys that destroy, like Delete (#85).
     */
    once?: boolean;
}

/** `KeyboardEvent.key` → what it does. */
export type ShortcutMap = Record<string, Shortcut | Shortcut['run']>;

/** True for elements that take typed text (not buttons, checkboxes…). */
export function isTextEntry(el: Element | null): boolean {
    if (!(el instanceof HTMLElement)) return false;
    if (el.isContentEditable || el instanceof HTMLTextAreaElement) return true;
    if (!(el instanceof HTMLInputElement)) return false;
    return ![
        'button',
        'checkbox',
        'radio',
        'submit',
        'reset',
        'range',
        'color',
        'file',
        'image',
    ].includes(el.type);
}

const isFunctionKey = (key: string) => /^F\d{1,2}$/.test(key);

/**
 * `Alt+<LETTER>` for an Alt + letter press (Ctrl, Meta and Shift not
 * held), read from the physical key (`code`), since Alt changes `key` on
 * some layouts (macOS Option); else null.
 */
export function altLetterKey(event: KeyboardEvent): string | null {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
        return null;
    const match = /^Key([A-Z])$/.exec(event.code);
    if (!match) return null;
    const letter = match[1];
    if ((RESERVED_ALT_LETTERS as readonly string[]).includes(letter))
        return null;
    return `Alt+${letter}`;
}

/**
 * Page-level shortcuts, active while the calling component is mounted
 * (the register only). They are off while any modal is open: a modal
 * answers its own keys (the checkout's Enter and Escape). `activeWhile`
 * names the exceptions: the register's own tender sheet below lg (#26)
 * and its matches dialog (#572), modals that are part of the register
 * (`uiStore.registerOverlay` for the layout's keys). A key with
 * Ctrl, Alt, Meta or Shift held, or one already handled, is left alone,
 * except Alt + letter (`Alt+P`, #556): it types nothing, so it works from
 * text fields too, and only its first press counts (repeats ignored).
 * A handled key's default is prevented.
 */
export function useRegisterShortcuts(
    shortcuts: ShortcutMap,
    options: {
        /** True while the keys work although a modal is open. */
        activeWhile?: () => boolean;
    } = {},
): void {
    function onKeydown(event: KeyboardEvent) {
        if (event.defaultPrevented) return;
        if (anyModalOpen.value && !options.activeWhile?.()) return;
        const alt = altLetterKey(event);
        if (
            !alt &&
            (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey)
        ) {
            return;
        }
        const name = alt ?? event.key;
        const binding = shortcuts[name];
        if (!binding) return;
        const {
            run,
            whileTyping = alt !== null || isFunctionKey(name),
            when,
            once = alt !== null,
        }: Shortcut = typeof binding === 'function'
            ? { run: binding }
            : binding;
        if (!whileTyping && isTextEntry(document.activeElement)) return;
        if (once && event.repeat) return;
        if (when && !when(event)) return;
        event.preventDefault();
        void run(event);
    }

    onMounted(() => window.addEventListener('keydown', onKeydown));
    onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));
}
