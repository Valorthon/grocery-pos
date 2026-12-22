/**
 * The GCash QR routes (#705) over real HTTP: who may call them, what a bad
 * body answers, and that only the upload gets the larger body limit.
 */
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import {
    ErrorCode,
    GCASH_QR_LIMITS,
    GCASH_QR_TOO_LARGE,
    type AppErrorResponse,
} from '@grocery-pos/contracts';
import {
    AccessHarness,
    ALL_ROLES,
    bootAccessHarness,
    caller,
} from '../common/testing/access-harness';
import { Role } from '../auth/types';
import { GcashQrController } from './gcash-qr.controller';
import { GcashQrService } from './gcash-qr.service';
import { png } from './testing/images';

const PATH = '/settings/gcash-qr';
const NONE = { image: null, version: 0 };
const qr = {
    read: jest.fn(() => Promise.resolve(NONE)),
    save: jest.fn(() => Promise.resolve(NONE)),
    remove: jest.fn(() => Promise.resolve(NONE)),
};
const admin = caller(Role.Admin);
const image = png().toString('base64');

describe('GCash QR routes (e2e, #705)', () => {
    let harness: AccessHarness;
    beforeAll(async () => {
        harness = await bootAccessHarness(
            [GcashQrController],
            [{ provide: GcashQrService, useValue: qr }],
        );
    });
    afterAll(() => harness.close());
    beforeEach(() => jest.clearAllMocks());

    const error = async (res: Response) =>
        (await res.json()) as AppErrorResponse;

    it.each(ALL_ROLES)('as %s', async (role) => {
        const who = caller(role);
        const reads = role === Role.Admin || role === Role.Seller;
        const writes = role === Role.Admin;
        const read = await harness.call(who, 'GET', PATH);
        expect(read.status).toBe(reads ? 200 : 403);
        if (reads) expect(await read.json()).toEqual(NONE);
        for (const [path, body] of [
            [PATH, { version: 0, image }],
            [`${PATH}/remove`, { version: 0 }],
        ] as const)
            expect((await harness.call(who, 'POST', path, body)).status).toBe(
                writes ? 200 : 403,
            );
        expect(qr.save).toHaveBeenCalledTimes(writes ? 1 : 0);
        expect(qr.remove).toHaveBeenCalledTimes(writes ? 1 : 0);
    });

    it('is 401 without a session', async () => {
        const url = `${await harness.app.getUrl()}/v1${PATH}`;
        expect((await fetch(url)).status).toBe(401);
    });

    it.each([
        ['no version', { image }],
        ['a negative version', { version: -1, image }],
        ['no image', { version: 0 }],
        ['a claimed type', { version: 0, image, mimeType: 'image/svg+xml' }],
    ])('refuses %s', async (_label, body) => {
        const res = await harness.call(admin, 'POST', PATH, body);
        expect(res.status).toBe(400);
        expect(qr.save).not.toHaveBeenCalled();
    });

    it('takes an image up to the limit and refuses a longer one plainly', async () => {
        const { BASE64_LENGTH, BODY_BYTES } = GCASH_QR_LIMITS;
        const send = (length: number) =>
            harness.call(admin, 'POST', PATH, {
                version: 0,
                image: 'A'.repeat(length),
            });
        expect((await send(BASE64_LENGTH)).status).toBe(200);

        // Over the field limit, still under the body limit.
        const long = await send(BASE64_LENGTH + 1);
        expect(long.status).toBe(400);
        expect((await error(long)).message).toBe(GCASH_QR_TOO_LARGE);

        const huge = await send(BODY_BYTES + 1);
        expect(huge.status).toBe(413);
        expect(await error(huge)).toMatchObject({
            statusCode: 413,
            error: ErrorCode.HTTP_ERROR,
            message: GCASH_QR_TOO_LARGE,
            path: `/v1${PATH}`,
        });
    });

    it('still answers malformed JSON with the usual message', async () => {
        const res = await fetch(`${await harness.app.getUrl()}/v1${PATH}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{"version":',
        });
        expect(res.status).toBe(400);
        expect((await error(res)).message).toBe('Malformed request body');
    });

    it('keeps 100kb on every other route and method', async () => {
        const body = { version: 0, image: 'A'.repeat(110 * 1024) };
        for (const [method, path] of [
            ['POST', `${PATH}/remove`],
            ['PATCH', PATH],
            ['PATCH', '/settings'],
            ['POST', `${PATH}-other`],
        ] as const) {
            const res = await harness.call(admin, method, path, body);
            expect(res.status).toBe(413);
            expect((await error(res)).message).toBe('request entity too large');
        }
    });

    it('refuses a foreign Origin before the body is sent', async () => {
        const { port } = (
            harness.app.getHttpServer() as Server
        ).address() as AddressInfo;
        // Declares an oversized body and never sends it: only a check that
        // runs before the parser can answer this at all with a 403.
        const status = await new Promise<number | undefined>(
            (resolve, reject) => {
                const req = request(
                    {
                        port,
                        host: '127.0.0.1',
                        method: 'POST',
                        path: `/v1${PATH}`,
                        headers: {
                            origin: 'https://elsewhere.example',
                            'content-type': 'application/json',
                            'content-length': GCASH_QR_LIMITS.BODY_BYTES * 2,
                        },
                    },
                    (res) => {
                        resolve(res.statusCode);
                        req.destroy();
                    },
                );
                req.on('error', reject);
                req.flushHeaders();
            },
        );
        expect(status).toBe(403);
    });
});
