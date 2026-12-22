import { createHash } from 'node:crypto';
import {
    ErrorCode,
    GCASH_QR_LIMITS,
    GCASH_QR_TOO_LARGE,
    gcashQrType,
    type GcashQrType,
} from '@grocery-pos/contracts';
import { ValidationError } from '../common/errors';
import type { StoredGcashQrImage } from './gcash-qr.schema';

interface Size {
    width: number;
    height: number;
}

const invalid = (message: string) =>
    new ValidationError(ErrorCode.VALIDATION_INVALID_INPUT, message);

/**
 * The size in a PNG's IHDR, or null unless the chunks run from IHDR through
 * image data to an IEND that ends the file (so nothing is cut off or
 * appended).
 */
function pngSize(bytes: Buffer): Size | null {
    let at = 8;
    let size: Size | null = null;
    let hasData = false;
    // Each chunk: length, type, data, CRC.
    while (at + 12 <= bytes.length) {
        const length = bytes.readUInt32BE(at);
        const type = bytes.toString('latin1', at + 4, at + 8);
        const end = at + 12 + length;
        if (end > bytes.length) return null;
        if (size === null) {
            if (type !== 'IHDR' || length !== 13) return null;
            size = {
                width: bytes.readUInt32BE(at + 8),
                height: bytes.readUInt32BE(at + 12),
            };
        } else if (type === 'IDAT') hasData = true;
        else if (type === 'IEND')
            return hasData && end === bytes.length ? size : null;
        at = end;
    }
    return null;
}

/** Baseline, extended and progressive: the frames browsers show. */
const JPEG_FRAMES = new Set([0xc0, 0xc1, 0xc2]);

/**
 * The size in a JPEG's frame header, or null unless image data follows it
 * and the file ends with the end-of-image marker. It does not look for
 * the first such marker, so data before the last one passes: browsers
 * ignore it, and the client's redraw never sends any.
 */
function jpegSize(bytes: Buffer): Size | null {
    if (bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return null;
    let at = 2;
    let size: Size | null = null;
    // Each segment: 0xFF, marker, length (itself included), data.
    while (at + 9 <= bytes.length && bytes[at] === 0xff) {
        const marker = bytes[at + 1];
        // Start of scan: the image data follows.
        if (marker === 0xda) return size;
        if (JPEG_FRAMES.has(marker))
            size = {
                width: bytes.readUInt16BE(at + 7),
                height: bytes.readUInt16BE(at + 5),
            };
        const length = bytes.readUInt16BE(at + 2);
        if (length < 2) return null;
        at += 2 + length;
    }
    return null;
}

const READERS: Record<GcashQrType, (bytes: Buffer) => Size | null> = {
    'image/png': pngSize,
    'image/jpeg': jpegSize,
};

/**
 * Checks an uploaded QR image (#705) by its content: strict base64 of a
 * PNG or JPEG, never another type (SVG included) whatever the caller calls
 * it, within the size limits. Anything else is a 400 with a plain message.
 */
export function readGcashQrImage(base64: string): StoredGcashQrImage {
    const bytes = Buffer.from(base64, 'base64');
    // Buffer skips what is not base64, so only canonical text round-trips.
    if (bytes.length === 0 || bytes.toString('base64') !== base64)
        throw invalid('The image could not be read. Choose it again.');
    if (bytes.length > GCASH_QR_LIMITS.IMAGE_BYTES)
        throw invalid(GCASH_QR_TOO_LARGE);
    const mimeType = gcashQrType(bytes);
    if (!mimeType) throw invalid('Choose a PNG or JPEG image.');
    const size = READERS[mimeType](bytes);
    if (!size)
        throw invalid(
            'The image is damaged or incomplete. Choose another one.',
        );
    const { DIMENSION_MIN: min, DIMENSION_MAX: max } = GCASH_QR_LIMITS;
    if (
        Math.min(size.width, size.height) < min ||
        Math.max(size.width, size.height) > max
    )
        throw invalid(
            `The image must be ${min} to ${max} pixels wide and tall.`,
        );
    return {
        mimeType,
        data: base64,
        sha256: createHash('sha256').update(bytes).digest('hex'),
    };
}
