import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQtyBurst } from './qty-burst';

const CODE = '4006381333931';

describe('createQtyBurst (#548)', () => {
    let el: HTMLInputElement;
    let now = 0;
    const onScan = vi.fn();
    let burst: ReturnType<typeof createQtyBurst>;

    beforeEach(() => {
        now = 1000;
        vi.spyOn(performance, 'now').mockImplementation(() => now);
        el = document.createElement('input');
        document.body.append(el);
        onScan.mockClear();
        burst = createQtyBurst(onScan, 200);
        el.addEventListener('keydown', burst.onKeydown);
    });

    afterEach(() => {
        el.remove();
        vi.restoreAllMocks();
    });

    /**
     * A key as the browser types it, `gap` ms after the last one. It
     * fires no `input` event, so any counted `input` is the restore's.
     */
    function key(name: string, gap = 20) {
        now += gap;
        const event = new KeyboardEvent('keydown', {
            key: name,
            cancelable: true,
        });
        el.dispatchEvent(event);
        if (!event.defaultPrevented && name.length === 1) {
            el.setRangeText(
                name,
                el.selectionStart ?? 0,
                el.selectionEnd ?? 0,
                'end',
            );
        }
        return event;
    }

    it('a digit is not held back', () => {
        el.value = '1';
        el.select();
        expect(key('3').defaultPrevented).toBe(false);
        expect(el.value).toBe('3');
    });

    it('a burst into a field holding 3 restores 3 and scans', () => {
        el.value = '3';
        el.setSelectionRange(1, 1);
        const inputs = vi.fn();
        el.addEventListener('input', inputs);
        for (const k of CODE) key(k);
        expect(el.value).toBe(`3${CODE}`);
        const enter = key('Enter');
        expect(enter.defaultPrevented).toBe(true);
        expect(el.value).toBe('3');
        expect(inputs).toHaveBeenCalledTimes(1);
        expect(onScan).toHaveBeenCalledWith(el, CODE);
    });

    it('restores the value from before a select-all replacement', () => {
        el.value = '1';
        el.select();
        for (const k of CODE) key(k);
        key('Enter');
        expect(el.value).toBe('1');
        expect(el.selectionStart).toBe(0);
        expect(el.selectionEnd).toBe(1);
    });

    it('keeps digits typed in the same run before the code', () => {
        el.value = '1';
        el.select();
        for (const k of `3${CODE}`) key(k);
        key('Enter');
        expect(el.value).toBe('3');
        expect(onScan).toHaveBeenCalledWith(el, CODE);
    });

    it('an empty field is empty again', () => {
        for (const k of CODE) key(k);
        key('Enter');
        expect(el.value).toBe('');
    });

    it('a fast run that is no barcode, slow typing or a late Enter is kept', () => {
        for (const k of '12') key(k);
        expect(key('Enter').defaultPrevented).toBe(false);
        expect(el.value).toBe('12');

        el.value = '';
        for (const k of CODE) key(k, 300);
        key('Enter');
        expect(el.value).toBe(CODE);

        el.value = '';
        for (const k of CODE) key(k);
        key('Enter', 300);
        expect(el.value).toBe(CODE);
        expect(onScan).not.toHaveBeenCalled();
    });

    it('another key or a reset ends the run', () => {
        for (const k of CODE.slice(0, 6)) key(k);
        key('.');
        for (const k of CODE.slice(6)) key(k);
        key('Enter');
        expect(onScan).not.toHaveBeenCalled();

        el.value = '';
        for (const k of CODE) key(k);
        burst.reset();
        key('Enter');
        expect(onScan).not.toHaveBeenCalled();
        expect(el.value).toBe(CODE);
    });
});
