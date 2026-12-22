import { describe, expect, it } from 'vitest';
import { GCASH_QR_LIMITS, gcashQrType } from './gcash-qr.js';

describe('store GCash QR (#705)', () => {
    it('reads the type from the content', () => {
        const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0];
        expect(gcashQrType(Uint8Array.from(png))).toBe('image/png');
        expect(gcashQrType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(
            'image/jpeg',
        );
        for (const text of ['<svg xmlns="x"/>', 'GIF89a', '', '\x89PN'])
            expect(
                gcashQrType(
                    Uint8Array.from([...text].map((c) => c.charCodeAt(0))),
                ),
            ).toBeNull();
        expect(gcashQrType(Uint8Array.from(png.slice(0, 7)))).toBeNull();
    });

    it('fits the largest image in the route body limit', () => {
        const encoded = Math.ceil(GCASH_QR_LIMITS.IMAGE_BYTES / 3) * 4;
        expect(GCASH_QR_LIMITS.BASE64_LENGTH).toBe(encoded);
        const envelope = JSON.stringify({
            version: Number.MAX_SAFE_INTEGER,
            image: '',
        }).length;
        expect(GCASH_QR_LIMITS.BODY_BYTES).toBeGreaterThan(encoded + envelope);
    });
});
