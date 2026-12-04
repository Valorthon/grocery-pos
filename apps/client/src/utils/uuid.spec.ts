import { describe, expect, it } from 'vitest';
import { newUuid } from './uuid';
const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
describe('newUuid', () => {
    it('is a v4 UUID, also without crypto.randomUUID (plain-HTTP LAN)', () => {
        expect(newUuid()).toMatch(UUID);

        const original = globalThis.crypto.randomUUID;
        Object.defineProperty(globalThis.crypto, 'randomUUID', {
            value: undefined,
            configurable: true,
        });
        try {
            const a = newUuid();
            const b = newUuid();
            expect(a).toMatch(UUID);
            expect(a).not.toBe(b);
        } finally {
            Object.defineProperty(globalThis.crypto, 'randomUUID', {
                value: original,
                configurable: true,
            });
        }
    });
});
