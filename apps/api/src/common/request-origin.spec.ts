/**
 * The Origin check on writes (#375): the policy itself, then main.ts's own
 * middleware (`configureHttpApp`) over real HTTP. The session flows behind
 * it are in test/db/cross-site-session.db-spec.ts, the browser in
 * scripts/cross-site-login.mjs.
 */
import type { AddressInfo } from 'node:net';
import {
    Body,
    Controller,
    Get,
    Post,
    type INestApplication,
} from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import { ErrorCode } from './errors';
import { GlobalFilter } from './global/global.filter';
import { configureHttpApp } from './http-app';
import { RequestIdModule } from './request-id/request-id';
import {
    CROSS_SITE_MESSAGE,
    isForeignWrite,
    useRequestOrigin,
} from './request-origin';
import { TypedConfigService } from './typed-config/typed-config.service';

const FRONTEND = 'https://app.pos.example.com';

function req(
    headers: Record<string, string>,
    method = 'POST',
    originalUrl = '/v1/auth/login',
): Request {
    return { headers, method, originalUrl } as unknown as Request;
}

describe('isForeignWrite (#375)', () => {
    it.each([
        ['the app', { origin: FRONTEND, 'sec-fetch-site': 'same-site' }],
        ['a non-browser client', {}],
        ['a same-origin browser request', { 'sec-fetch-site': 'same-origin' }],
    ])('allows %s', (_label, headers) => {
        expect(isForeignWrite(req(headers), FRONTEND)).toBe(false);
    });

    it.each([
        'https://attacker.example',
        'https://other.pos.example.com',
        'https://api.pos.example.com',
        'https://pos.example.com',
        'https://app.pos.example.com.attacker.example',
        'https://app.pos.example.com:8443',
        'http://app.pos.example.com',
        'null',
        '',
    ])('refuses the Origin %j', (origin) => {
        expect(isForeignWrite(req({ origin }), FRONTEND)).toBe(true);
        // Whatever else the request claims.
        expect(
            isForeignWrite(
                req({ origin, 'sec-fetch-site': 'same-origin' }),
                FRONTEND,
            ),
        ).toBe(true);
    });

    it.each(['cross-site', 'same-site', 'none', 'anything'])(
        'refuses a browser request without an Origin from %s',
        (site) => {
            expect(
                isForeignWrite(req({ 'sec-fetch-site': site }), FRONTEND),
            ).toBe(true);
        },
    );

    it.each(['POST', 'PATCH', 'PUT', 'DELETE', 'PROPFIND'])(
        'checks %s',
        (method) => {
            expect(
                isForeignWrite(
                    req({ origin: 'https://attacker.example' }, method),
                    FRONTEND,
                ),
            ).toBe(true);
        },
    );

    it.each(['GET', 'HEAD', 'OPTIONS'])('leaves %s alone', (method) => {
        expect(
            isForeignWrite(
                req({ origin: 'https://attacker.example' }, method),
                FRONTEND,
            ),
        ).toBe(false);
    });

    it('exempts the CSP report route only', () => {
        const at = (url: string) =>
            isForeignWrite(req({ origin: 'null' }, 'POST', url), FRONTEND);
        expect(at('/v1/csp-report')).toBe(false);
        expect(at('/v1/csp-reports')).toBe(true);
        expect(at('/v1/auth/login?/v1/csp-report')).toBe(true);
    });
});

describe('useRequestOrigin', () => {
    function install(env: Record<string, string> | null) {
        const use = jest.fn();
        const get = () => {
            if (!env) throw new Error('no provider');
            return { get: (key: string) => env[key] };
        };
        useRequestOrigin({ use, get } as unknown as INestApplication);
        return use;
    }

    it.each(['prod', 'stage', 'dev', 'test'])('is installed in %s', (stage) => {
        expect(
            install({ APP_ENV: stage, FRONTEND_URL: FRONTEND }),
        ).toHaveBeenCalledTimes(1);
    });

    it('leaves single-pc to useLocalAccess', () => {
        expect(
            install({
                APP_ENV: 'single-pc',
                FRONTEND_URL: 'https://localhost:1443',
            }),
        ).not.toHaveBeenCalled();
    });

    it('installs nothing without a config service', () => {
        expect(install(null)).not.toHaveBeenCalled();
    });
});

@Controller('probe')
class ProbeController {
    static hits = 0;

    @Get()
    read() {
        return { ok: true };
    }

    @Post()
    write(@Body() body: unknown) {
        ProbeController.hits++;
        return { body: body ?? null };
    }
}

describe('configureHttpApp: writes over HTTP (#375)', () => {
    let app: NestExpressApplication;
    let url: string;

    beforeAll(async () => {
        const env: Record<string, string> = {
            APP_ENV: 'prod',
            FRONTEND_URL: FRONTEND,
            COOKIE_SECRET: 'request-origin-cookie-secret-0123456789',
        };
        const moduleRef = await Test.createTestingModule({
            imports: [RequestIdModule],
            controllers: [ProbeController],
            providers: [
                {
                    provide: TypedConfigService,
                    useValue: { get: (key: string) => env[key] },
                },
                { provide: APP_FILTER, useClass: GlobalFilter },
            ],
        }).compile();
        app = moduleRef.createNestApplication<NestExpressApplication>({
            logger: false,
            bodyParser: false,
        });
        configureHttpApp(app, app.get(TypedConfigService));
        await app.listen(0, '127.0.0.1');
        const { port } = app.getHttpServer().address() as AddressInfo;
        url = `http://127.0.0.1:${port}/v1/probe`;
    });
    afterAll(() => app.close());
    beforeEach(() => {
        ProbeController.hits = 0;
    });

    it('answers a foreign write with the usual 403 body, before its body is read', async () => {
        const res = await fetch(url, {
            method: 'POST',
            headers: {
                origin: 'https://attacker.example',
                'content-type': 'application/json',
            },
            body: '{"not json',
        });
        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({
            statusCode: 403,
            error: ErrorCode.FORBIDDEN,
            message: CROSS_SITE_MESSAGE,
            path: '/v1/probe',
            details: null,
            requestId: res.headers.get('x-request-id'),
        });
        expect(ProbeController.hits).toBe(0);
    });

    it('takes the app’s own JSON write and answers its preflight', async () => {
        const preflight = await fetch(url, {
            method: 'OPTIONS',
            headers: {
                origin: FRONTEND,
                'access-control-request-method': 'POST',
                'access-control-request-headers': 'content-type',
            },
        });
        expect(preflight.status).toBe(204);
        const res = await fetch(url, {
            method: 'POST',
            headers: { origin: FRONTEND, 'content-type': 'application/json' },
            body: '{"a":1}',
        });
        expect(res.status).toBe(201);
        expect(res.headers.get('access-control-allow-origin')).toBe(FRONTEND);
        expect(await res.json()).toEqual({ body: { a: 1 } });
    });

    it('leaves reads from anywhere alone', async () => {
        const res = await fetch(url, {
            headers: { origin: 'https://attacker.example' },
        });
        expect(res.status).toBe(200);
    });

    it.each([
        'application/x-www-form-urlencoded',
        'text/plain',
        'multipart/form-data; boundary=x',
    ])('never parses a %s body, whoever sends it', async (type) => {
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'content-type': type },
            body: 'username=a&password=b',
        });
        expect(await res.json()).toEqual({ body: null });
    });
});
