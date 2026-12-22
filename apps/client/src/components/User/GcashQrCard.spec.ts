import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, type App } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { AxiosError, type AxiosResponse } from 'axios';
import {
    ErrorCode,
    GCASH_QR_CHANGED,
    type GcashQrImage,
    type StoreGcashQr,
} from '@grocery-pos/contracts';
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
const prepare = vi.hoisted(() =>
    vi.fn<(file: File) => Promise<GcashQrImage>>(),
);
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
    prepare
        .mockReset()
        .mockResolvedValue({ mimeType: 'image/jpeg', data: 'bmV3' });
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
const preview = () =>
    document.querySelector('[data-testid="gcash-qr"] img')?.getAttribute('src');
const TITLE = "Use this as the store's GCash QR?";
const dialogImages = () =>
    [...document.querySelectorAll('[role="dialog"] img')].map((img) => [
        img.getAttribute('alt'),
        img.getAttribute('src'),
    ]);
/** The button named exactly `label`, the topmost dialog's first. */
const button = (label: string) =>
    [...document.querySelectorAll('button')]
        .reverse()
        .find((b) => b.textContent?.trim() === label)!;
/** Waits for a dialog's closing transition to end. */
const gone = (title: string) =>
    vi.waitFor(() => expect(text()).not.toContain(title));
async function press(label: string) {
    button(label).click();
    await flush();
}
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
        expect(text()).toContain(TITLE);
        expect(dialogImages()).toEqual([
            ['New GCash QR', 'data:image/jpeg;base64,bmV3'],
        ]);
        expect(api.post).not.toHaveBeenCalled();

        await press('Upload');
        expect(api.post).toHaveBeenCalledWith(
            PATH,
            { version: 0, image: 'bmV3' },
            { timeout: 60_000 },
        );
        await gone(TITLE);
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
        await press('Replace');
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
        await press('Replace');
        expect(text()).toContain("Confirm it's you");
        await press('Cancel');
        await gone("Confirm it's you");
        // Nothing was saved, so the picked image is still on offer.
        expect(text()).toContain(TITLE);
        expect(button('Replace').disabled).toBe(false);
        await press('Cancel');
        await gone(TITLE);
        expect(preview()).toBe('data:image/png;base64,b2xk');
        expect(toasts()).toEqual([]);
        expect(buttons()).toContain('Replace QR');
    });

    it('shows the new image beside the current one, and Cancel or Escape changes nothing', async () => {
        await mount(withImage('b2xk', 3));
        for (const leave of [
            () => press('Cancel'),
            async () => {
                document.dispatchEvent(
                    new KeyboardEvent('keydown', {
                        key: 'Escape',
                        bubbles: true,
                    }),
                );
                await flush();
            },
        ]) {
            await pick();
            expect(dialogImages()).toEqual([
                ['Current GCash QR', 'data:image/png;base64,b2xk'],
                ['New GCash QR', 'data:image/jpeg;base64,bmV3'],
            ]);
            expect(document.activeElement).toBe(button('Cancel'));
            await leave();
            await gone(TITLE);
        }
        expect(api.post).not.toHaveBeenCalled();
        expect(preview()).toBe('data:image/png;base64,b2xk');
    });

    it('previews only the last of two quick picks', async () => {
        await mount();
        let first!: (image: GcashQrImage) => void;
        prepare.mockReturnValueOnce(new Promise((done) => (first = done)));
        await pick();
        await pick();
        first({ mimeType: 'image/png', data: 'Zmlyc3Q=' });
        await flush();
        expect(dialogImages()).toEqual([
            ['New GCash QR', 'data:image/jpeg;base64,bmV3'],
        ]);
    });

    describe('after an unconfirmed change', () => {
        const lost = () => new AxiosError('timeout', 'ECONNABORTED');
        const crash = () => refusal(500, ErrorCode.INTERNAL_ERROR, 'Oops.');
        async function replaceWith(error: AxiosError, now: StoreGcashQr) {
            await mount(withImage('b2xk', 3));
            await pick();
            api.post.mockRejectedValue(error);
            api.get.mockResolvedValue({ data: now });
            await press('Replace');
            await gone(TITLE);
        }

        it.each([
            ['a lost answer', lost],
            ['a 5xx', crash],
        ])('%s: says it went through when it did', async (_label, error) => {
            await replaceWith(error(), withImage('bmV3', 4));
            expect(toasts()).toEqual([[Color.SUCCESS, 'GCash QR replaced.']]);
            expect(preview()).toBe('data:image/png;base64,bmV3');
        });

        it('reports the failure when nothing changed', async () => {
            await replaceWith(lost(), withImage('b2xk', 3));
            expect(toasts()).toEqual([
                [
                    Color.ERROR,
                    expect.stringContaining('Could not reach the server'),
                ],
            ]);
            expect(buttons()).toContain('Replace QR');
        });

        it('shows what someone else saved', async () => {
            await replaceWith(lost(), withImage('dGhlaXJz', 5));
            expect(toasts()).toEqual([[Color.ERROR, GCASH_QR_CHANGED]]);
            expect(preview()).toBe('data:image/png;base64,dGhlaXJz');
        });

        it('replaces the old preview by Retry when the reload fails too', async () => {
            await mount(withImage('b2xk', 3));
            await pick();
            api.post.mockRejectedValue(lost());
            api.get.mockRejectedValue(lost());
            await press('Replace');
            expect(toasts()).toEqual([
                [Color.ERROR, expect.stringContaining("didn't confirm")],
            ]);
            await gone(TITLE);
            expect(preview()).toBeUndefined();
            expect(buttons()).toContain('Retry');
            expect(buttons()).not.toContain('Replace QR');
        });

        it('knows a removal went through', async () => {
            await mount(withImage('b2xk', 3));
            api.post.mockRejectedValue(lost());
            api.get.mockResolvedValue({ data: { image: null, version: 4 } });
            await click('Remove QR');
            await press('Remove');
            expect(toasts()).toEqual([[Color.SUCCESS, 'GCash QR removed.']]);
            expect(text()).toContain('No GCash QR uploaded.');
        });
    });

    it('keeps the dialog open after a plain refusal', async () => {
        await mount();
        await pick();
        api.post.mockRejectedValue(
            refusal(400, ErrorCode.VALIDATION_INVALID_INPUT, 'Damaged.'),
        );
        await press('Upload');
        expect(toasts()).toEqual([[Color.ERROR, 'Damaged.']]);
        expect(text()).toContain(TITLE);
        expect(api.get).toHaveBeenCalledOnce();
    });

    it('explains an unexpected failure to prepare the file', async () => {
        await mount();
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        prepare.mockRejectedValueOnce(new Error('bug'));
        await pick();
        expect(alert()).toContain('could not be used');
        log.mockRestore();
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
        await press('Remove');
        expect(api.post).toHaveBeenCalledWith(
            `${PATH}/remove`,
            { version: 3 },
            { timeout: 60_000 },
        );
        expect(text()).toContain('No GCash QR uploaded.');
        expect(toasts()).toEqual([[Color.SUCCESS, 'GCash QR removed.']]);
    });

    it("shows the other admin's image after a conflict", async () => {
        await mount(withImage('b2xk', 3));
        api.post.mockRejectedValue(
            refusal(409, ErrorCode.CONFLICT, GCASH_QR_CHANGED),
        );
        api.get.mockResolvedValue({ data: withImage('dGhlaXJz', 4) });
        await pick();
        await press('Replace');
        expect(toasts()).toEqual([[Color.ERROR, GCASH_QR_CHANGED]]);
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
        let answer!: (value: { data: StoreGcashQr }) => void;
        api.get.mockReturnValueOnce(new Promise((done) => (answer = done)));
        await click('Retry');
        expect(text()).toContain('Loading…');
        expect(button('Upload QR').disabled).toBe(true);
        answer({ data: withImage('b2xk', 3) });
        await flush();
        expect(button('Replace QR').disabled).toBe(false);
        expect(preview()).toBe('data:image/png;base64,b2xk');
    });
});
