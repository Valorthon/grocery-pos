import type { GcashQrImage } from '@grocery-pos/contracts';

/** `image` as a data URL for an `<img>` (`img-src data:` in the CSP). */
export function gcashQrSrc(image: GcashQrImage): string {
    return `data:${image.mimeType};base64,${image.data}`;
}
