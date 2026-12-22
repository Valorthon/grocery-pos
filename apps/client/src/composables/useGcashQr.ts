import { computed, shallowRef } from 'vue';
import type { GcashQrImage, StoreGcashQr } from '@grocery-pos/contracts';
import api from '@/axios';
import { useListFetch } from './useListFetch';

/**
 * For every request carrying the image (up to about 550 KB): the default
 * timeout would need a steady 440 kbit/s.
 */
export const GCASH_QR_TIMEOUT_MS = 60_000;

/** `image` as a data URL for an `<img>`. */
export function gcashQrSrc(image: GcashQrImage): string {
    return `data:${image.mimeType};base64,${image.data}`;
}

/**
 * The store's GCash QR (#705), readable by SELLER and ADMIN. `src` is a
 * data URL for an `<img>`, or null while unread or when none is uploaded.
 * The caller decides when to `load`; a failed load keeps the last one read.
 *
 * Only the latest load writes, and never a lower version than the one held:
 * that answer left the server before a change. A restored database may
 * really have a lower one; it shows after a page reload, which starts empty.
 */
export function useGcashQr() {
    const qr = shallowRef<StoreGcashQr | null>(null);
    const src = computed(() =>
        qr.value?.image ? gcashQrSrc(qr.value.image) : null,
    );
    const { loading, error, load } = useListFetch(
        async () =>
            (
                await api.get<StoreGcashQr>('/settings/gcash-qr', {
                    timeout: GCASH_QR_TIMEOUT_MS,
                })
            ).data,
        (data) => {
            if (!qr.value || data.version >= qr.value.version) qr.value = data;
        },
        'Could not load the GCash QR.',
    );
    return { qr, src, loading, error, load };
}
