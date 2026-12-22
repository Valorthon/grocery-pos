import type { WireShape } from './wire-shape.js';

/*
 * The store's GCash QR (issue #705): one image for the whole store, for the
 * customer display (#603). It has its own routes and is never part of the
 * store settings, which are read often, or of any store-identity snapshot.
 */

const IMAGE_BYTES = 400 * 1024;
const BASE64_LENGTH = Math.ceil(IMAGE_BYTES / 3) * 4;

export const GCASH_QR_LIMITS = {
    /** Largest stored image, decoded. */
    IMAGE_BYTES,
    /** `IMAGE_BYTES` as base64 text. */
    BASE64_LENGTH,
    /** JSON body limit of the upload route: the image plus its envelope. */
    BODY_BYTES: BASE64_LENGTH + 1024,
    /** Smallest and largest side, in pixels. */
    DIMENSION_MIN: 100,
    DIMENSION_MAX: 1200,
} as const;

/** For an image over `IMAGE_BYTES`, from the API or the client. */
export const GCASH_QR_TOO_LARGE = `The image is too large. Use one of at most ${IMAGE_BYTES / 1024} KB.`;

/** The 409 for a change naming an older version. */
export const GCASH_QR_CHANGED =
    'The GCash QR has changed since you opened this page. Check the current one, then try again.';

export const GCASH_QR_TYPES = ['image/png', 'image/jpeg'] as const;
export type GcashQrType = (typeof GCASH_QR_TYPES)[number];

export interface GcashQrImage {
    mimeType: GcashQrType;
    /** The image as base64, without a `data:` prefix. */
    data: string;
}

/** `GET /settings/gcash-qr`, and the answer to a change. */
export interface StoreGcashQr {
    /** Null: none uploaded. */
    image: GcashQrImage | null;
    /** Goes up with every change; 0 when none was ever uploaded. */
    version: number;
}

/** `POST /settings/gcash-qr`: uploads or replaces the image. */
export interface SaveGcashQrRequest {
    /** The version being replaced; a stale one is a 409. */
    version: number;
    /** PNG or JPEG as base64; the server reads the type from the content. */
    image: string;
}

/** `POST /settings/gcash-qr/remove`. */
export interface RemoveGcashQrRequest {
    version: number;
}

export const STORE_GCASH_QR_SHAPE: WireShape<StoreGcashQr> = {
    image: 'required',
    version: 'required',
};
export const GCASH_QR_IMAGE_SHAPE: WireShape<GcashQrImage> = {
    mimeType: 'required',
    data: 'required',
};

const SIGNATURES: Record<GcashQrType, readonly number[]> = {
    'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    'image/jpeg': [0xff, 0xd8, 0xff],
};

/** The image type by its signature, never its name; null for anything else. */
export function gcashQrType(bytes: Uint8Array): GcashQrType | null {
    return (
        GCASH_QR_TYPES.find((type) =>
            SIGNATURES[type].every((byte, i) => bytes[i] === byte),
        ) ?? null
    );
}
