import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GCASH_QR_LIMITS, GCASH_QR_TOO_LARGE } from '@grocery-pos/contracts';
import { GcashQrFileError, prepareGcashQrImage } from './gcash-qr-image';

// jsdom neither decodes images nor draws: both are stood in for here, and
// the real browser run is in the PR's Verification.
const { BASE64_LENGTH, DIMENSION_MAX: MAX } = GCASH_QR_LIMITS;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4];
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4];

let natural = { width: 600, height: 600 };
let decodes = true;
/** The declared type of each decoded file. */
let decoded: string[] = [];
/** Encoded length by type and canvas width. */
let encodedLength: (type: string, width: number) => number;
let draws: { width: number; height: number; smoothing: boolean }[] = [];

beforeEach(() => {
    natural = { width: 600, height: 600 };
    decodes = true;
    decoded = [];
    draws = [];
    encodedLength = () => 100;
    vi.stubGlobal('createImageBitmap', (blob: Blob) => {
        decoded.push(blob.type);
        return decodes
            ? Promise.resolve(natural)
            : Promise.reject(new DOMException('bad', 'InvalidStateError'));
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
        () =>
            ({
                imageSmoothingEnabled: true,
                fillRect() {},
                drawImage(
                    this: { imageSmoothingEnabled: boolean },
                    _image: unknown,
                    _x: number,
                    _y: number,
                    width: number,
                    height: number,
                ) {
                    draws.push({
                        width,
                        height,
                        smoothing: this.imageSmoothingEnabled,
                    });
                },
            }) as never,
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(
        function (this: HTMLCanvasElement, type = 'image/png') {
            const mark = type === 'image/png' ? 'P' : 'J';
            return `data:${type};base64,${mark.repeat(encodedLength(type, this.width))}`;
        },
    );
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const file = (content: number[] | string, type = 'image/png') =>
    new File(
        [typeof content === 'string' ? content : Uint8Array.from(content)],
        'qr',
        { type },
    );

describe('prepareGcashQrImage (#705)', () => {
    it('copies an image within the limits pixel for pixel as PNG', async () => {
        expect(await prepareGcashQrImage(file(PNG))).toBe('P'.repeat(100));
        expect(draws).toEqual([{ width: 600, height: 600, smoothing: false }]);
    });

    it('goes by the content, not the declared type', async () => {
        await prepareGcashQrImage(file(JPEG, 'image/svg+xml'));
        expect(decoded).toEqual(['image/jpeg']);
    });

    it('shrinks a larger image to the longest side, smoothed', async () => {
        natural = { width: 1500, height: 3000 };
        await prepareGcashQrImage(file(JPEG));
        expect(draws).toEqual([
            { width: MAX / 2, height: MAX, smoothing: true },
        ]);
    });

    it('falls back to JPEG, then to a smaller size, when it is too heavy', async () => {
        encodedLength = (type) =>
            type === 'image/png' ? BASE64_LENGTH + 1 : 50;
        expect(await prepareGcashQrImage(file(PNG))).toBe('J'.repeat(50));

        draws = [];
        encodedLength = (_type, width) => (width > 450 ? BASE64_LENGTH + 1 : 7);
        expect(await prepareGcashQrImage(file(PNG))).toBe('P'.repeat(7));
        expect(draws.map((d) => d.width)).toEqual([600, 450]);
    });

    it.each([
        ['an SVG', '<svg xmlns="http://www.w3.org/2000/svg"/>'],
        ['a renamed text file', 'hello'],
        ['an empty file', ''],
    ])('refuses %s', async (_label, content) => {
        await expect(prepareGcashQrImage(file(content))).rejects.toThrow(
            'Choose a PNG or JPEG image.',
        );
        expect(decoded).toEqual([]);
    });

    it('explains an unreadable, tiny, narrow, huge or incompressible image', async () => {
        const refusal = async (picked = file(PNG)) => {
            const cause: unknown = await prepareGcashQrImage(picked).catch(
                (e: unknown) => e,
            );
            expect(cause).toBeInstanceOf(GcashQrFileError);
            return (cause as Error).message;
        };
        decodes = false;
        expect(await refusal()).toContain('could not be read');
        decodes = true;

        natural = { width: 99, height: 99 };
        expect(await refusal()).toContain('too small');
        natural = { width: 5000, height: 200 };
        expect(await refusal()).toContain('too narrow');

        natural = { width: 600, height: 600 };
        encodedLength = () => BASE64_LENGTH + 1;
        expect(await refusal()).toBe(GCASH_QR_TOO_LARGE);
        natural = { width: 120, height: 120 };
        expect(await refusal()).toBe(GCASH_QR_TOO_LARGE);

        const huge = file(PNG);
        Object.defineProperty(huge, 'size', { value: 21 * 1024 * 1024 });
        expect(await refusal(huge)).toContain('file is too large');
    });

    it('explains a canvas the browser refuses', async () => {
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValueOnce(
            null,
        );
        await expect(prepareGcashQrImage(file(PNG))).rejects.toThrow(
            'could not be read',
        );
    });
});
