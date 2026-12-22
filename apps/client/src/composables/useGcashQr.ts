import { computed, shallowRef } from 'vue';
import type { StoreGcashQr } from '@grocery-pos/contracts';
import api from '@/axios';
import { useListFetch } from './useListFetch';

/**
 * The store's GCash QR (#705), readable by SELLER and ADMIN. `src` is a
 * data URL for an `<img>`, or null while unread or when none is uploaded.
 * The caller decides when to `load`; a failed load keeps the last one read.
 */
export function useGcashQr() {
    const qr = shallowRef<StoreGcashQr | null>(null);
    const src = computed(() => {
        const image = qr.value?.image;
        return image ? `data:${image.mimeType};base64,${image.data}` : null;
    });
    const { loading, error, load } = useListFetch(
        async () => (await api.get<StoreGcashQr>('/settings/gcash-qr')).data,
        (data) => {
            qr.value = data;
        },
        'Could not load the GCash QR.',
    );
    return { qr, src, loading, error, load };
}
