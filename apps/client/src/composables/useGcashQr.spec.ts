import { beforeEach, expect, it, vi } from 'vitest';
import type { StoreGcashQr } from '@grocery-pos/contracts';
import type { ApiSend } from '@/testing/api-mock';
import { useGcashQr } from './useGcashQr';

const api = vi.hoisted(() => ({ get: vi.fn<ApiSend>() }));
vi.mock('@/axios', () => ({ default: api }));
beforeEach(() => api.get.mockReset());

const at = (version: number): StoreGcashQr => ({
    image: { mimeType: 'image/png', data: `v${version}` },
    version,
});
function pending() {
    let answer!: (value: { data: StoreGcashQr }) => void;
    api.get.mockReturnValueOnce(new Promise((done) => (answer = done)));
    return (qr: StoreGcashQr) => answer({ data: qr });
}

it('lets only the latest load write (#705)', async () => {
    const { qr, load } = useGcashQr();
    const [older, newer] = [pending(), pending()];
    const loads = [load(), load()];
    newer(at(5));
    older(at(6));
    await Promise.all(loads);
    expect(qr.value).toEqual(at(5));
});

it('ignores an answer older than the QR it holds', async () => {
    const { qr, src, load, loading, error } = useGcashQr();
    const answer = pending();
    const loading1 = load();
    expect(loading.value).toBe(true);
    // A change was answered while the read was on its way.
    qr.value = at(4);
    answer(at(3));
    await loading1;
    expect(qr.value).toEqual(at(4));
    expect(src.value).toBe('data:image/png;base64,v4');
    expect([loading.value, error.value]).toEqual([false, '']);
});

it('shows a restored database with a lower version after a page reload', async () => {
    api.get.mockResolvedValue({ data: at(2) });
    const { qr, load } = useGcashQr();
    await load();
    expect(qr.value).toEqual(at(2));
});
