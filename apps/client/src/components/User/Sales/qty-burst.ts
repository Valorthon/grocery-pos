import { hasValidCheckDigit } from '@grocery-pos/contracts';
import { SCAN_KEY_INTERVAL_MS } from '@/composables/scan-timing';
import { isBarcode } from './product-search';

/** A scanner burst: a barcode length with a valid check digit (#323). */
export function isScannedCode(code: string): boolean {
    return isBarcode(code) && hasValidCheckDigit(code);
}

/** The trailing barcode of a held run, or null (#323 review). */
function scannedTail(held: string): string | null {
    for (const length of [13, 12, 8]) {
        const tail = held.slice(-length);
        if (tail.length === length && isScannedCode(tail)) return tail;
    }
    return null;
}

/**
 * Keeps a keyboard-wedge scan out of a ticket line's quantity field
 * (#323, #548). Digits are typed into the field at once, as usual. Each
 * digit of a fast run (at most `intervalMs` apart) remembers the field's
 * value and selection from just before it. Enter right after a fast run
 * whose trailing digits form a valid EAN-13, UPC-A or EAN-8 is a scan:
 * the field goes back to its value from before the code's first digit
 * (digits typed before the code stay, `input` fires so the draft
 * follows) and `onScan(code)` runs instead of Enter. Anything else (slow
 * typing, a short run, an invalid code, another key, a blur) ends the
 * run and leaves the field as typed. The code may show for a moment.
 * `onRun(input)` tells whether a possible scan (a fast run of two or
 * more digits) is in progress in `input`, so the field's error can wait;
 * `onRun(null)` when it ends (a key, a blur, or `intervalMs` without one).
 */
export function createQtyBurst(
    onScan: (input: HTMLInputElement, code: string) => void,
    intervalMs = SCAN_KEY_INTERVAL_MS,
    onRun: (input: HTMLInputElement | null) => void = () => {},
) {
    interface Before {
        value: string;
        start: number | null;
        end: number | null;
    }
    let run = '';
    let befores: Before[] = [];
    let last = 0;
    let field: HTMLInputElement | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;

    function setRunning(next: HTMLInputElement | null) {
        if (!next && !running) return;
        running = !!next;
        onRun(next);
    }

    /** Ends the run; the field keeps what was typed. */
    function reset() {
        if (timer) clearTimeout(timer);
        timer = undefined;
        run = '';
        befores = [];
        field = null;
        setRunning(null);
    }

    function restore(el: HTMLInputElement, before: Before) {
        el.value = before.value;
        el.setSelectionRange(before.start, before.end);
        el.dispatchEvent(new Event('input', { bubbles: true }));
    }

    function onKeydown(event: KeyboardEvent) {
        const el = event.target as HTMLInputElement;
        if (field && field !== el) reset();
        if (
            event.isComposing ||
            event.ctrlKey ||
            event.altKey ||
            event.metaKey
        ) {
            reset();
            return;
        }
        const now = performance.now();
        const fast = run !== '' && now - last <= intervalMs;
        const code = fast ? scannedTail(run) : null;
        if (event.key === 'Enter' && code) {
            const before = befores[run.length - code.length];
            if (before && el.isConnected) restore(el, before);
            reset();
            event.preventDefault();
            event.stopImmediatePropagation();
            onScan(el, code);
            return;
        }
        if (/^\d$/.test(event.key) && !event.repeat) {
            if (!fast) reset();
            befores.push({
                value: el.value,
                start: el.selectionStart,
                end: el.selectionEnd,
            });
            run += event.key;
            field = el;
            last = now;
            if (run.length >= 2) setRunning(el);
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => setRunning(null), intervalMs);
            return;
        }
        // Enter, Escape, Delete, a decimal point…: the field keeps what
        // was typed and the key does what it always does.
        reset();
    }

    return { onKeydown, reset };
}
