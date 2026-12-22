import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, type App } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { AxiosError, type AxiosResponse } from 'axios';
import { ErrorCode, type StoreGcashQr } from '@grocery-pos/contracts';
import { click, flush, type } from '@/testing/form-dom';
import type { ApiSend } from '@/testing/api-mock';
import { Color, useUIStore } from '@/stores/ui';
import { GcashQrFileError } from '@/utils/gcash-qr-image';
import GcashQrCard from './GcashQrCard.vue';

const api = vi.hoisted(() => ({
    get: vi.fn<ApiSend>(),
    post: vi.fn<ApiSend>(),
}));
vi.mock('@/axios', () => ({ default: api }));
const prepare = vi.hoisted(() => vi.fn<(file: File) => Promise<string>>());
vi.mock('@/utils/gcash-qr-image', async (original) => ({
    ...(await original<object>()),
    prepareGcashQrImage: prepare,
}));

const PATH = '/settings/gcash-qr';
const NONE: StoreGcashQr = { image: null, version: 0 };
const withImage = (data: string, version: number): StoreGcashQr => ({
    image: { mimeType: 'image/png', data },
    version,
});
let app: App | undefined;

beforeEach(() => {
    setActivePinia(createPinia());
    api.get.mockReset().mockResolvedValue({ data: NONE });
    api.post.mockReset();
    prepare.mockReset().mockResolvedValue('bmV3');
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = '';
});

async function mount(qr: StoreGcashQr = NONE) {
    api.get.mockResolvedValue({ data: qr });
    const host = document.createElement('div');
    document.body.append(host);
    app = createApp(GcashQrCard);
    app.mount(host);
    await flush();
}
const preview = () => document.querySelector('img')?.getAttribute('src');
const text = () => document.body.textContent ?? '';
const alert = () =>
    document
        .querySelector('[data-testid="gcash-qr"] [role="alert"]')
        ?.textContent?.trim();
const toasts = () =>
    useUIStore().toasts.map((t) => [t.color, t.lines.join('; ')]);
const buttons = () =>
    [...document.querySelectorAll('button')].map((b) => b.textContent?.trim());

async function pick(picked: File | null = new File(['x'], 'qr.png')) {
    const input =
        document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', {
        configurable: true,
        value: picked ? [picked] : [],
    });
    input.dispatchEvent(new Event('change'));
    await flush();
}
function refusal(status: number, error: ErrorCode, message = 'Refused.') {
    return new AxiosError('failed', 'ERR_BAD_REQUEST', undefined, null, {
        status,
        data: { statusCode: status, error, message },
    } as AxiosResponse);
}

describe('GCash QR card (#705)', () => {
    it('says none is uploaded and offers only an upload', async () => {
        await mount();
        expect(text()).toContain('No GCash QR uploaded.');
        expect(preview()).toBeUndefined();
        expect(buttons()).toContain('Upload QR');
        expect(buttons()).not.toContain('Remove QR');
    });

    it('opens the file picker from the button', async () => {
        await mount();
        const opened = vi
            .spyOn(HTMLInputElement.prototype, 'click')
            .mockImplementation(() => {});
        await click('Upload QR');
        expect(opened).toHaveBeenCalledOnce();
        opened.mockRestore();
    });

    it('uploads the prepared image and shows what the server stored', async () => {
        await mount();
        api.post.mockResolvedValue({ data: withImage('c3RvcmVk', 1) });
        const file = new File(['x'], 'qr.png');
        await pick(file);
        expect(prepare).toHaveBeenCalledWith(file);
        expect(api.post).toHaveBeenCalledWith(PATH, {
            version: 0,
            image: 'bmV3',
        });
        expect(preview()).toBe('data:image/png;base64,c3RvcmVk');
        expect(toasts()).toEqual([[Color.SUCCESS, 'GCash QR uploaded.']]);
    });

    it('asks for the password, then retries the same change once', async () => {
        await mount(withImage('b2xk', 3));
        api.post
            .mockRejectedValueOnce(refusal(403, ErrorCode.USER_REAUTH_REQUIRED))
            .mockResolvedValueOnce({ data: undefined })
            .mockResolvedValueOnce({ data: withImage('bmV3', 4) });
        await pick();
        expect(text()).toContain("Confirm it's you");
        await type('Your password', 'secret-password');
        await click('Confirm');
        expect(api.post.mock.calls.map(([url]) => url)).toEqual([
            PATH,
            '/auth/reauth',
            PATH,
        ]);
        expect(api.post.mock.calls[2][1]).toEqual(api.post.mock.calls[0][1]);
        expect(toasts()).toEqual([[Color.SUCCESS, 'GCash QR replaced.']]);
    });

    it('keeps the current image when the password is cancelled', async () => {
        await mount(withImage('b2xk', 3));
        api.post.mockRejectedValue(
            refusal(403, ErrorCode.USER_REAUTH_REQUIRED),
        );
        await pick();
        await click('Cancel');
        expect(preview()).toBe('data:image/png;base64,b2xk');
        expect(toasts()).toEqual([]);
        expect(buttons()).toContain('Replace QR');
    });

    it('shows a problem with the file inline, until the next pick', async () => {
        await mount();
        prepare.mockRejectedValueOnce(
            new GcashQrFileError('Choose a PNG or JPEG image.'),
        );
        await pick();
        expect(alert()).toBe('Choose a PNG or JPEG image.');
        expect(api.post).not.toHaveBeenCalled();
        expect(toasts()).toEqual([]);

        await pick(null);
        expect(prepare).toHaveBeenCalledOnce();
        api.post.mockResolvedValue({ data: withImage('bmV3', 1) });
        await pick();
        expect(alert()).toBeUndefined();
    });

    it('removes only after asking', async () => {
        await mount(withImage('b2xk', 3));
        await click('Remove QR');
        expect(text()).toContain('Remove the GCash QR?');
        await click('Cancel');
        expect(api.post).not.toHaveBeenCalled();

        api.post.mockResolvedValue({ data: { image: null, version: 4 } });
        await click('Remove QR');
        const [confirm] = [...document.querySelectorAll('button')].filter(
            (b) => b.textContent?.trim() === 'Remove',
        );
        confirm.click();
        await flush();
        expect(api.post).toHaveBeenCalledWith(`${PATH}/remove`, {
            version: 3,
        });
        expect(text()).toContain('No GCash QR uploaded.');
        expect(toasts()).toEqual([[Color.SUCCESS, 'GCash QR removed.']]);
    });

    it("shows the other admin's image after a conflict", async () => {
        await mount(withImage('b2xk', 3));
        api.post.mockRejectedValue(
            refusal(409, ErrorCode.CONFLICT, 'Changed by someone else.'),
        );
        api.get.mockResolvedValue({ data: withImage('dGhlaXJz', 4) });
        await pick();
        expect(toasts()).toEqual([[Color.ERROR, 'Changed by someone else.']]);
        expect(preview()).toBe('data:image/png;base64,dGhlaXJz');
    });

    it('offers Retry when it cannot load, and no upload over the unknown', async () => {
        api.get.mockRejectedValue(new AxiosError('down', 'ERR_NETWORK'));
        const host = document.createElement('div');
        document.body.append(host);
        app = createApp(GcashQrCard);
        app.mount(host);
        await flush();
        expect(alert()).toContain('Could not reach the server');
        expect(buttons()).not.toContain('Upload QR');
        api.get.mockResolvedValue({ data: withImage('b2xk', 3) });
        await click('Retry');
        expect(preview()).toBe('data:image/png;base64,b2xk');
    });
});
