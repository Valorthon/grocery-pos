import { describe, expect, it } from 'vitest';
import { REGISTER_KEYS } from '@/composables/useRegisterShortcuts';
import { METHOD_KEYS } from './checkout';
import { SHORTCUT_GROUPS } from './shortcuts-list';

const listed = SHORTCUT_GROUPS.flatMap((g) => g.rows.map((r) => r.keys));

describe('keyboard shortcuts list (#557)', () => {
    it('has the owner’s groups, in order', () => {
        expect(SHORTCUT_GROUPS.map((g) => g.title)).toEqual([
            'Register',
            'Ticket line / quantity',
            'Matches',
            'Payment',
            'Transaction complete',
            'Parked tickets',
            'Seller dashboard',
            'Other',
        ]);
    });

    it.each(Object.entries(REGISTER_KEYS))(
        'lists the register key %s (%s)',
        (_name, key) => {
            expect(listed).toContain(key);
        },
    );

    it.each(Object.entries(METHOD_KEYS))(
        'lists the payment key for %s (%s)',
        (_type, key) => {
            expect(listed).toContain(key);
        },
    );

    it('lists each register key once, with a label', () => {
        // The parked tickets dialog reuses keys in its own context (#643).
        const register = SHORTCUT_GROUPS.filter(
            (g) => g.title !== 'Parked tickets',
        ).flatMap((g) => g.rows.map((r) => r.keys));
        for (const key of Object.values(REGISTER_KEYS)) {
            expect(register.filter((k) => k === key)).toHaveLength(1);
        }
        for (const row of SHORTCUT_GROUPS.flatMap((g) => g.rows)) {
            expect(row.label.trim()).not.toBe('');
        }
    });

    it('lists the button-less keys', () => {
        const rows = SHORTCUT_GROUPS.flatMap((g) => g.rows);
        const has = (keys: string, label: RegExp) =>
            rows.some((r) => r.keys === keys && label.test(r.label));
        expect(has('↓', /into the matches/)).toBe(true);
        expect(has('↓ / ↑', /quick amount/)).toBe(true);
        expect(has('Enter', /back to the scan box/)).toBe(true);
        expect(has('Escape', /typed quantity/)).toBe(true);
        expect(has('Escape', /^Clear the scan box$/)).toBe(true);
        expect(has('Enter', /^Next sale$/)).toBe(true);
        expect(has('Enter', /Resume the chosen ticket/)).toBe(true);
        expect(has('Delete', /Discard the chosen ticket/)).toBe(true);
        expect(has('↑ ↓', /Choose a ticket/)).toBe(true);
        expect(has('↑ ↓ PgUp PgDn Home End', /sale summary/)).toBe(true);
    });
});
