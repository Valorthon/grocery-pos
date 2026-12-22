import {
    GCASH_QR_LIMITS,
    GCASH_QR_TOO_LARGE,
    gcashQrType,
    type GcashQrImage,
} from '@grocery-pos/contracts';

/** Why a picked file can't be used; the message is shown inline. */
export class GcashQrFileError extends Error {}

const UNREADABLE = 'This image could not be read. Choose another one.';
/** A phone photo is a few MB; anything near this is not a QR image. */
const FILE_BYTES_MAX = 20 * 1024 * 1024;

/** `image` drawn at `scale` on white, so a transparent QR stays scannable. */
function draw(image: ImageBitmap, scale: number): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    const context = canvas.getContext('2d');
    if (!context) throw new GcashQrFileError(UNREADABLE);
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    // At full size every pixel is copied as is. Shrunk, averaging keeps the
    // modules' proportions; without it whole rows of them would be dropped.
    context.imageSmoothingEnabled = scale < 1;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
}

/**
 * Whether the picture is practically one colour, e.g. a QR with light
 * modules on a transparent background once it is on white. Lenient: the
 * brightness only has to vary by an eighth of the range, and anything
 * covering more than 0.1% of the picture counts.
 */
function isBlank(canvas: HTMLCanvasElement): boolean {
    const { width, height } = canvas;
    const pixels = canvas
        .getContext('2d')!
        .getImageData(0, 0, width, height).data;
    const counts = new Uint32Array(256);
    for (let i = 0; i < pixels.length; i += 4)
        counts[
            Math.round(
                0.299 * pixels[i] +
                    0.587 * pixels[i + 1] +
                    0.114 * pixels[i + 2],
            )
        ]++;
    const ignored = (width * height) / 1000;
    const edge = (levels: number[]) => {
        let seen = 0;
        return levels.find((level) => (seen += counts[level]) > ignored)!;
    };
    const levels = [...counts.keys()];
    return edge([...levels].reverse()) - edge(levels) < 32;
}

/** Lossless first; a photo too big for that becomes a high-quality JPEG. */
function encode(canvas: HTMLCanvasElement): GcashQrImage | null {
    for (const [type, quality] of [
        ['image/png', undefined],
        ['image/jpeg', 0.92],
    ] as const) {
        const url = canvas.toDataURL(type, quality);
        if (!url.startsWith(`data:${type};base64,`)) continue;
        const data = url.slice(url.indexOf(',') + 1);
        if (data.length <= GCASH_QR_LIMITS.BASE64_LENGTH)
            return { mimeType: type, data };
    }
    return null;
}

/**
 * The picked file as the exact image for `POST /settings/gcash-qr` (#705):
 * redrawn, which drops photo metadata, and shrunk to the limits. The type
 * comes from the content, so a renamed file or an SVG is refused.
 */
export async function prepareGcashQrImage(file: File): Promise<GcashQrImage> {
    if (file.size > FILE_BYTES_MAX)
        throw new GcashQrFileError(
            'This file is too large. Choose a smaller image.',
        );
    const type = gcashQrType(
        new Uint8Array(await file.slice(0, 16).arrayBuffer()),
    );
    if (!type) throw new GcashQrFileError('Choose a PNG or JPEG image.');
    // Not an `<img>`: that shows a cut-off file as a blank or half image
    // without an error. This refuses it, and needs no URL the CSP must allow.
    const image = await createImageBitmap(file.slice(0, file.size, type)).catch(
        () => {
            throw new GcashQrFileError(UNREADABLE);
        },
    );

    const { DIMENSION_MIN: min, DIMENSION_MAX: max } = GCASH_QR_LIMITS;
    const shortest = Math.min(image.width, image.height);
    const longest = Math.max(image.width, image.height);
    const fit = Math.min(1, max / longest);
    if (Math.round(shortest * fit) < min)
        throw new GcashQrFileError(
            `This image is too small or too narrow. Use one at least ${min} pixels wide and tall.`,
        );
    for (const step of [1, 0.75, 0.5]) {
        const scale = fit * step;
        if (Math.round(shortest * scale) < min) break;
        const canvas = draw(image, scale);
        if (step === 1 && isBlank(canvas))
            throw new GcashQrFileError(
                'This picture looks blank: its colors are too close together to scan. Choose another one.',
            );
        const encoded = encode(canvas);
        if (encoded) return encoded;
    }
    throw new GcashQrFileError(GCASH_QR_TOO_LARGE);
}
