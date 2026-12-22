/**
 * Cross-site login, refresh and logout (#375) against the real app behind
 * main.ts's middleware (`configureHttpApp`), with the production cookie and
 * CORS settings: a foreign page can neither replace nor end a session.
 * scripts/cross-site-login.mjs shows the same in a real browser.
 *
 * The env is switched to prod before the app is imported (setup-env.ts set
 * `test`), as in single-pc.db-spec.ts.
 */
import * as argon from 'argon2';
import { getStorageToken, ThrottlerStorageService } from '@nestjs/throttler';
import { ErrorCode, Role } from '@grocery-pos/contracts';
import type { DbApp } from './db-app';

const APP = 'https://app.pos.example.com';

Object.assign(process.env, {
    APP_ENV: 'prod',
    FRONTEND_URL: APP,
    DOMAIN: 'app.pos.example.com',
    COOKIE_SECRET: 'Q8wN2eR5tY1uI4oP7aS0dF3gH6jK9lZ2xC5vB8nM1qW4eR7tY0uI3oP6',
    JWT_SECRET: 'k3Jf9Qv2Lx8Zr1Tn6Wb4Yh7Pc0Md5Ea2Gs9Uq3Io8Rl1Vx6Nz4Ky7Bt0Hw5',
});

const PASSWORD = 'password123';
const FORM = 'application/x-www-form-urlencoded';

/** What browsers send from pages that are not the app. */
const FOREIGN: [string, Record<string, string>][] = [
    [
        'a foreign site',
        { origin: 'https://attacker.example', 'sec-fetch-site': 'cross-site' },
    ],
    [
        'a sibling subdomain',
        {
            origin: 'https://other.pos.example.com',
            'sec-fetch-site': 'same-site',
        },
    ],
    ['an opaque origin', { origin: 'null', 'sec-fetch-site': 'cross-site' }],
    ['a browser hiding its Origin', { 'sec-fetch-site': 'cross-site' }],
];

let db: DbApp;
let base: string;

beforeAll(async () => {
    // Loaded only now, after the env switch above (a static import would be
    // hoisted above it).
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { bootDbApp } = require('./db-app') as typeof import('./db-app');
    db = await bootDbApp({ realSessions: true });
    base = `${(await db.app.getUrl()).replace('[::1]', '127.0.0.1')}/v1`;
    const passwordHash = await argon.hash(PASSWORD);
    for (const name of ['victim', 'attacker'])
        await db
            .model('User')
            .create({ name, roles: [Role.Seller], passwordHash });
    await db
        .model('User')
        .create({ name: 'owner', roles: [Role.Admin], passwordHash });
});
afterAll(async () => {
    await db?.close();
});
beforeEach(async () => {
    db.app.get<ThrottlerStorageService>(getStorageToken()).storage.clear();
    await db.model('RefreshToken').collection.deleteMany({});
    await db.model('AuditLog').collection.deleteMany({});
});

const post = (
    path: string,
    headers: Record<string, string>,
    body?: string,
): Promise<Response> =>
    fetch(`${base}${path}`, { method: 'POST', headers, body });

const json = (username: string, password = PASSWORD) =>
    JSON.stringify({ username, password });
const form = (username: string) =>
    new URLSearchParams({ username, password: PASSWORD }).toString();

const appHeaders = { origin: APP, 'content-type': 'application/json' };

/** The live cookies of a response, as the browser sends them back. */
const cookiesOf = (res: Response): string =>
    res.headers
        .getSetCookie()
        .filter((line) => !/Expires=Thu, 01 Jan 1970/i.test(line))
        .map((line) => line.split(';')[0])
        .join('; ');

async function signIn(username = 'victim'): Promise<string> {
    const res = await post('/auth/login', appHeaders, json(username));
    expect(res.status).toBe(201);
    return cookiesOf(res);
}

async function whoIs(cookie: string): Promise<unknown> {
    const res = await fetch(`${base}/users/profile`, { headers: { cookie } });
    return res.status === 200
        ? ((await res.json()) as { username: string }).username
        : res.status;
}

/** 403, the normal error body, and no cookie set or cleared. */
async function expectRefused(res: Response): Promise<void> {
    expect(res.status).toBe(403);
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(await res.json()).toMatchObject({
        statusCode: 403,
        error: ErrorCode.FORBIDDEN,
        requestId: res.headers.get('x-request-id'),
    });
}

describe.each(FOREIGN)('%s', (_label, headers) => {
    it.each([
        ['a form', FORM, form('attacker')],
        ['a JSON body', 'application/json', json('attacker')],
        ['JSON in a text/plain form', 'text/plain', json('attacker')],
    ])('cannot log in with %s', async (_kind, type, body) => {
        await expectRefused(
            await post(
                '/auth/login',
                { ...headers, 'content-type': type },
                body,
            ),
        );
        expect(await db.model('RefreshToken').countDocuments()).toBe(0);
        expect(await db.model('AuditLog').countDocuments()).toBe(0);
    });

    it('cannot end or rotate a session, with or without its cookies', async () => {
        const cookie = await signIn();
        const before = await db.model('RefreshToken').find().lean();
        for (const path of ['/auth/logout', '/auth/refresh']) {
            await expectRefused(await post(path, headers));
            await expectRefused(await post(path, { ...headers, cookie }));
        }
        expect(await db.model('RefreshToken').find().lean()).toEqual(before);
        expect(await whoIs(cookie)).toBe('victim');
    });

    it('cannot use another cookie-authenticated write', async () => {
        const cookie = await signIn();
        await expectRefused(
            await post(
                '/auth/reauth',
                { ...headers, cookie, 'content-type': 'application/json' },
                JSON.stringify({ password: PASSWORD }),
            ),
        );
        expect(await db.model('StepUp').countDocuments()).toBe(0);
    });
});

it('refusals spend none of the visitor’s login attempts and test no password', async () => {
    for (let i = 0; i < 30; i++)
        await expectRefused(
            await post(
                '/auth/login',
                { ...FOREIGN[0][1], 'content-type': 'application/json' },
                json('victim', i % 2 ? PASSWORD : 'wrong-password'),
            ),
        );
    await signIn();
});

it('the app itself logs in, refreshes and logs out', async () => {
    const res = await post(
        '/auth/login',
        { ...appHeaders, 'sec-fetch-site': 'same-site' },
        json('victim'),
    );
    expect(res.status).toBe(201);
    expect(res.headers.get('access-control-allow-origin')).toBe(APP);
    for (const line of res.headers.getSetCookie()) {
        expect(line).toMatch(/;\s*Secure/i);
        expect(line).toMatch(/;\s*SameSite=Lax/i);
        expect(line).toMatch(/;\s*Domain=app\.pos\.example\.com/i);
    }
    const refreshed = await post(
        '/auth/refresh',
        { ...appHeaders, cookie: cookiesOf(res) },
        '{}',
    );
    expect(refreshed.status).toBe(201);
    const cookie = cookiesOf(refreshed);
    expect(await whoIs(cookie)).toBe('victim');
    // axios sends logout without a body or a Content-Type.
    const out = await post('/auth/logout', { origin: APP, cookie });
    expect(out.status).toBe(201);
    expect(await whoIs(cookie)).toBe(401);
});

describe('DELETE from a browser (#685)', () => {
    /** The preflight Chromium sends before the app's credentialed DELETE. */
    const preflight = (path: string, origin: string) =>
        fetch(`${base}${path}`, {
            method: 'OPTIONS',
            headers: {
                origin,
                'access-control-request-method': 'DELETE',
                'access-control-request-headers': 'content-type,x-terminal-id',
            },
        });

    it.each([
        ['/categories', 'Category'],
        ['/suppliers', 'Supplier'],
    ])('an unused %s row is deleted by the app only', async (path, model) => {
        const rows = db.model(model);
        const cookie = await signIn('owner');
        const created = await post(
            path,
            { ...appHeaders, cookie },
            JSON.stringify({ name: 'Unused' }),
        );
        expect(created.status).toBe(201);
        const { _id } = (await created.json()) as { _id: string };
        const url = `${path}/${_id}`;
        const remove = (headers: Record<string, string>) =>
            fetch(`${base}${url}`, {
                method: 'DELETE',
                headers: { ...headers, cookie },
            });

        for (const [, headers] of FOREIGN) {
            // CORS names the app's origin alone, whoever asks.
            if (headers.origin) {
                const answer = await preflight(url, headers.origin);
                expect(answer.headers.get('access-control-allow-origin')).toBe(
                    APP,
                );
            }
            await expectRefused(await remove(headers));
        }
        expect(await rows.countDocuments({ _id })).toBe(1);

        const allowed = await preflight(url, APP);
        expect(allowed.status).toBe(204);
        expect(allowed.headers.get('access-control-allow-origin')).toBe(APP);
        expect(allowed.headers.get('access-control-allow-credentials')).toBe(
            'true',
        );
        expect(
            allowed.headers.get('access-control-allow-methods')?.split(','),
        ).toContain('DELETE');
        const res = await remove({
            origin: APP,
            'sec-fetch-site': 'same-site',
        });
        expect(res.status).toBe(200);
        expect(res.headers.get('access-control-allow-origin')).toBe(APP);
        expect(await rows.countDocuments({ _id })).toBe(0);
    });
});

it('a non-browser client (no Origin, no Fetch Metadata) logs in with JSON, never a form', async () => {
    const ok = await post(
        '/auth/login',
        { 'content-type': 'application/json' },
        json('victim'),
    );
    expect(ok.status).toBe(201);
    // Also what an old browser without either header could be made to send.
    for (const [type, body] of [
        [FORM, form('attacker')],
        ['text/plain', json('attacker')],
    ]) {
        const res = await post('/auth/login', { 'content-type': type }, body);
        expect(res.status).toBe(400);
        expect(res.headers.getSetCookie()).toEqual([]);
    }
});

it('health probes and opaque-origin CSP reports still answer', async () => {
    const live = await fetch(`${base}/health/live`);
    expect([200, 503]).toContain(live.status);
    const report = await post(
        '/csp-report',
        { origin: 'null', 'content-type': 'application/csp-report' },
        JSON.stringify({
            'csp-report': {
                'document-uri': `${APP}/sell`,
                'violated-directive': 'script-src',
                'blocked-uri': 'inline',
            },
        }),
    );
    expect(report.status).toBe(204);
});
