#!/usr/bin/env node
/**
 * Can a foreign page replace or end a signed-in cashier's session? (#375)
 *
 * A real-browser regression: headless Chromium, the compiled API as
 * APP_ENV=prod (Secure, SameSite=Lax, DOMAIN cookies and its real CORS), the
 * built client, HTTPS, and hosts that are genuinely cross-site
 * (attacker.test) or same-site siblings (other.pos.shop.test). Each attack
 * starts from a cashier who signed in through the login page, submits a real
 * form or no-cors fetch from the hostile page, goes back to the app and asks
 * who is signed in. It also deletes a category and a supplier with the
 * app's own buttons, which needs CORS to allow DELETE (#685), and tries the
 * same DELETE from the hostile pages.
 *
 *   pnpm --filter @grocery-pos/contracts build
 *   pnpm --filter grocery-pos-api build
 *   MONGO_URI_TEST='mongodb://127.0.0.1:27017/?directConnection=true' \
 *     node scripts/cross-site-login.mjs
 *
 * Exits 1 when an attack works or the app itself can't sign in, refresh,
 * sign out or delete. Not part of any gate: CI downloads no browser (Chromium comes
 * from the local Playwright cache). It needs openssl and a MongoDB replica
 * set, uses one throwaway gpos_browser_* database and drops it.
 * `--api <dir>` runs another build (a folder with dist/ and node_modules/),
 * e.g. an older one, to see the attacks work.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const { values } = parseArgs({
    options: { api: { type: 'string', default: join(root, 'apps/api') } },
});
const mongoUri = process.env.MONGO_URI_TEST;
if (!mongoUri) {
    console.error('Set MONGO_URI_TEST to a MongoDB replica set.');
    process.exit(2);
}

// Like production's hosts: sibling subdomains, cookies on the client's host.
const APP_HOST = 'app.pos.shop.test';
const API_HOST = 'api.app.pos.shop.test';
const APP = `https://${APP_HOST}`;
const API = `https://${API_HOST}/v1`;
const FOREIGN = 'https://attacker.test';
const SIBLING = 'https://other.pos.shop.test';
const PASSWORD = 'password123';

const fromApi = createRequire(join(root, 'apps/api/package.json'));
const mongoose = fromApi('mongoose');
const argon = fromApi('argon2');

const work = await mkdtemp(join(tmpdir(), 'gpos-cross-site-'));
const dbUri = new URL(mongoUri);
dbUri.pathname = `/gpos_browser_${randomBytes(4).toString('hex')}`;
const cleanups = [() => rm(work, { recursive: true, force: true })];
/** The throwaway database, once seeded. */
let db;

const freePort = () =>
    new Promise((done, fail) => {
        const probe = createServer().on('error', fail);
        probe.listen(0, '127.0.0.1', () => {
            const { port } = probe.address();
            probe.close(() => done(port));
        });
    });

async function seed() {
    const connection = await mongoose.createConnection(dbUri.href).asPromise();
    cleanups.push(async () => {
        await connection.dropDatabase();
        await connection.close();
    });
    db = connection;
    const passwordHash = await argon.hash(PASSWORD);
    const now = new Date();
    await connection.collection('users').insertMany(
        [
            ['cashier', 'SELLER'],
            ['attacker', 'SELLER'],
            ['owner', 'ADMIN'],
        ].map(([name, role]) => ({
            name,
            roles: [role],
            passwordHash,
            isActive: true,
            createdAt: now,
            updatedAt: now,
        })),
    );
}

async function startApi() {
    const port = await freePort();
    let log = '';
    const child = spawn(
        process.execPath,
        [resolve(values.api, 'dist/main.js')],
        {
            // Not the API's folder, whose .env would be read too.
            cwd: work,
            env: {
                PATH: process.env.PATH,
                NODE_ENV: 'production',
                APP_ENV: 'prod',
                HOST: '127.0.0.1',
                PORT: String(port),
                FRONTEND_URL: APP,
                DOMAIN: APP_HOST,
                DATABASE_URL: dbUri.href,
                COOKIE_SECRET: randomBytes(48).toString('base64'),
                JWT_SECRET: randomBytes(48).toString('base64'),
                JWT_EXPIRY_S: '900',
                REFRESH_EXPIRY_S: '604800',
                EAN_COUNTER_ID: 'EAN_COUNTER_ID',
                EAN_COUNTER_DIGITS: '9',
                HEALTH_HEAP_THRESHOLD: String(1024 ** 3),
                HEALTH_RSS_THRESHOLD: String(1024 ** 3),
                HEALTH_DISK_THRESHOLD_PERCENT: '1',
                HEALTH_DISK_PATH: '/',
                STORE_TIMEZONE: 'Asia/Manila',
            },
            stdio: ['ignore', 'pipe', 'pipe'],
        },
    );
    for (const stream of [child.stdout, child.stderr])
        stream.on('data', (chunk) => (log += chunk));
    cleanups.push(async () => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exited = once(child, 'exit');
        child.kill('SIGTERM');
        await exited;
    });
    for (let i = 0; i < 120; i++) {
        if (child.exitCode !== null) break;
        const up = await fetch(`http://127.0.0.1:${port}/v1/health/live`)
            .then((res) => res.ok)
            .catch(() => false);
        if (up) return port;
        await sleep(500);
    }
    throw new Error(`The API did not start:\n${log}`);
}

function buildClient() {
    const out = join(work, 'client');
    execFileSync(
        'pnpm',
        [
            ...['--filter', 'grocery-pos-client', 'exec', 'vite', 'build'],
            ...['--outDir', out, '--emptyOutDir', '--logLevel', 'error'],
        ],
        {
            cwd: root,
            env: {
                ...process.env,
                VITE_APP_ENV: 'prod',
                VITE_API_URL: API,
                VITE_DOMAIN: APP_HOST,
                VITE_API_TIMEOUT: '10000',
            },
            stdio: 'inherit',
        },
    );
    return out;
}

const TYPES = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.svg': 'image/svg+xml',
    '.webmanifest': 'application/manifest+json',
};

/** Each browser profile is another client, with its own login attempts. */
let visitor = 0;
/** What the last POST to the API sent as Origin, and its answer. */
let lastCall;

/** One HTTPS listener for every host: the API's proxy, the app, blank pages. */
async function startSites(apiPort, client) {
    const key = join(work, 'key.pem');
    const cert = join(work, 'cert.pem');
    execFileSync(
        'openssl',
        [
            ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2'],
            ...['-subj', '/CN=shop.test', '-keyout', key, '-out', cert],
        ],
        { stdio: 'ignore' },
    );
    const server = createHttpsServer(
        { key: await readFile(key), cert: await readFile(cert) },
        (req, res) => {
            if (req.headers.host === API_HOST) {
                const upstream = httpRequest(
                    {
                        host: '127.0.0.1',
                        port: apiPort,
                        method: req.method,
                        path: req.url,
                        headers: {
                            ...req.headers,
                            'x-forwarded-for': `203.0.113.${visitor}`,
                        },
                    },
                    (answer) => {
                        if (req.method === 'POST')
                            lastCall = {
                                origin: req.headers.origin,
                                status: answer.statusCode,
                            };
                        res.writeHead(answer.statusCode, answer.rawHeaders);
                        answer.pipe(res);
                    },
                );
                upstream.on('error', () => res.writeHead(502).end());
                req.pipe(upstream);
                return;
            }
            if (req.headers.host !== APP_HOST) {
                res.writeHead(200, { 'content-type': 'text/html' });
                res.end('<!doctype html><title>Hostile page</title>');
                return;
            }
            const path = new URL(req.url, APP).pathname;
            const wanted = join(client, path);
            const file =
                extname(path) && wanted.startsWith(client) && existsSync(wanted)
                    ? wanted
                    : join(client, 'index.html');
            void readFile(file).then((body) => {
                res.writeHead(200, {
                    'content-type':
                        TYPES[extname(file)] ?? 'application/octet-stream',
                });
                res.end(body);
            });
        },
    );
    // Outlives the browser's idle connections, so none is reused as it closes.
    server.keepAliveTimeout = 120_000;
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    cleanups.push(() => {
        server.closeAllConnections();
        server.close();
    });
    const spki = new X509Certificate(await readFile(cert)).publicKey.export({
        type: 'spki',
        format: 'der',
    });
    return {
        port: server.address().port,
        pin: createHash('sha256').update(spki).digest('base64'),
    };
}

/** Signs in through the app's own login page. */
async function signIn(page, username = 'cashier') {
    await page.goto(`${APP}/login`);
    await page.fill('#login-username', username);
    await page.fill('#login-password', PASSWORD);
    const [answer] = await Promise.all([
        page.waitForResponse((res) => res.url() === `${API}/auth/login`),
        page.press('#login-password', 'Enter'),
    ]);
    if (answer.status() !== 201)
        throw new Error(`The app's own login answered ${answer.status()}`);
    await page.waitForURL((url) => !url.pathname.startsWith('/login'));
}

/** Who the app's pages act as, and whether the session can be renewed. */
async function session(page) {
    await page.goto(`${APP}/manifest.webmanifest`);
    return page.evaluate(async (api) => {
        const call = (path, method) =>
            fetch(`${api}${path}`, {
                method,
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: method === 'POST' ? '{}' : undefined,
            });
        const refresh = (await call('/auth/refresh', 'POST')).status;
        const profile = await call('/users/profile', 'GET');
        const who = profile.ok ? (await profile.json()).username : 'nobody';
        return { who, refresh };
    }, API);
}

/** A top-level form submission, as clicking a hostile page's button does. */
function submitForm(path, fields = {}, enctype) {
    return async (page) => {
        await Promise.all([
            page.waitForNavigation({ url: `${API}${path}` }),
            page.evaluate(
                ({ action, fields, enctype }) => {
                    const form = document.createElement('form');
                    form.method = 'POST';
                    form.action = action;
                    if (enctype) form.enctype = enctype;
                    for (const [name, value] of Object.entries(fields)) {
                        const input = document.createElement('input');
                        input.name = name;
                        input.value = value;
                        form.append(input);
                    }
                    document.body.append(form);
                    form.submit();
                },
                { action: `${API}${path}`, fields, enctype },
            ),
        ]);
    };
}

/**
 * A scripted request that needs no CORS permission. The browser hides the
 * answer from the page (Cross-Origin-Resource-Policy) but still acts on it.
 */
function noCorsPost(path) {
    return (page) =>
        page.evaluate(
            (url) =>
                fetch(url, {
                    method: 'POST',
                    mode: 'no-cors',
                    credentials: 'include',
                }).then(
                    () => undefined,
                    () => undefined,
                ),
            `${API}${path}`,
        );
}

/** Makes the page's next form send `Origin: null`. */
const withoutReferrer = (attack) => async (page) => {
    await page.evaluate(() => {
        const meta = document.createElement('meta');
        meta.name = 'referrer';
        meta.content = 'no-referrer';
        document.head.append(meta);
    });
    return attack(page);
};

const credentials = { username: 'attacker', password: PASSWORD };
const loginForm = submitForm('/auth/login', credentials);
const ATTACKS = [
    ['cross-site login form', FOREIGN, loginForm],
    ['cross-site login form, Origin null', FOREIGN, withoutReferrer(loginForm)],
    [
        'cross-site login form, text/plain JSON',
        FOREIGN,
        submitForm(
            '/auth/login',
            {
                [`{"username":"attacker","password":"${PASSWORD}","x":"`]: '"}',
            },
            'text/plain',
        ),
    ],
    [
        'cross-site login form, multipart',
        FOREIGN,
        submitForm('/auth/login', credentials, 'multipart/form-data'),
    ],
    ['cross-site logout form', FOREIGN, submitForm('/auth/logout')],
    ['cross-site refresh form', FOREIGN, submitForm('/auth/refresh')],
    ['sibling subdomain login form', SIBLING, loginForm],
    ['sibling subdomain logout fetch', SIBLING, noCorsPost('/auth/logout')],
    ['sibling subdomain refresh form', SIBLING, submitForm('/auth/refresh')],
];

/** The screens with a Delete button, and what makes one of their rows used. */
const DELETABLE = [
    {
        noun: 'category',
        screen: '/admin/products/categories',
        api: '/categories',
        rows: 'categories',
        field: 'Category name',
        use: (id) => db.collection('products').insertOne({ category: id }),
    },
    {
        noun: 'supplier',
        screen: '/admin/purchasing/suppliers',
        api: '/suppliers',
        rows: 'suppliers',
        field: 'Supplier name',
        use: (id) => db.collection('restocks').insertOne({ supplier: id }),
    },
];

/** Adds a row on its screen, as the owner does, and returns its id. */
async function addRow(page, { noun, screen, rows, field }, name) {
    await page.goto(`${APP}${screen}`);
    await page.getByRole('button', { name: `Add ${noun}` }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel(field, { exact: true }).fill(name);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('button', { name: `Actions for ${name}` }).waitFor();
    return (await db.collection(rows).findOne({ name }))._id;
}

/** Deletes a row through its menu; the API's answer, or why none came. */
async function deleteRow(page, name) {
    await page.getByRole('button', { name: `Actions for ${name}` }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    const [req] = await Promise.all([
        Promise.race(
            ['requestfinished', 'requestfailed'].map((event) =>
                page.waitForEvent(event, (req) => req.method() === 'DELETE'),
            ),
        ),
        page
            .getByRole('dialog')
            .getByRole('button', { name: 'Delete' })
            .click(),
    ]);
    const failure = req.failure();
    return failure ? failure.errorText : (await req.response()).status();
}

let failures = 0;
function report(ok, name, detail) {
    if (!ok) failures++;
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}: ${detail}`);
}

async function main() {
    await seed();
    const client = buildClient();
    const { port, pin } = await startSites(await startApi(), client);
    const browser = await chromium.launch({
        headless: true,
        args: [
            `--host-resolver-rules=MAP *.test 127.0.0.1:${port}`,
            // Trusts this certificate alone, for the service worker too.
            `--ignore-certificate-errors-spki-list=${pin}`,
        ],
    });
    cleanups.push(() => browser.close());
    console.log(`Chromium ${browser.version()}, API ${resolve(values.api)}`);

    /** Runs `use` in a fresh browser profile. */
    async function inProfile(use) {
        visitor++;
        const context = await browser.newContext();
        try {
            return await use(await context.newPage(), context);
        } finally {
            await context.close();
        }
    }

    await inProfile(async (page, context) => {
        await signIn(page);
        for (const { name, domain, secure, sameSite } of (
            await context.cookies()
        ).filter(({ name }) => ['jwt', 'refresh', 'dummy'].includes(name)))
            console.log(
                `      cookie ${name}: domain=${domain} secure=${secure} sameSite=${sameSite}`,
            );
        // A lost access token: the app's own refresh must renew it.
        await context.clearCookies({ name: 'jwt' });
        const renewed = page.waitForResponse(
            (res) => res.url() === `${API}/auth/refresh`,
        );
        await page.reload();
        const status = (await renewed).status();
        const { who } = await session(page);
        report(
            status === 201 && who === 'cashier',
            'the app signs in and refreshes',
            `refresh ${status}, signed in as ${who}`,
        );
        const out = await page.evaluate(
            (url) =>
                fetch(url, { method: 'POST', credentials: 'include' }).then(
                    (res) => res.status,
                ),
            `${API}/auth/logout`,
        );
        const after = await session(page);
        report(
            out === 201 && after.who === 'nobody',
            'the app signs out',
            `logout ${out}, signed in as ${after.who}`,
        );
    });

    for (const target of DELETABLE)
        await inProfile(async (page) => {
            const { noun, api, rows, use } = target;
            const left = (_id) => db.collection(rows).countDocuments({ _id });
            await signIn(page, 'owner');

            const used = await addRow(page, target, `Used ${noun}`);
            await use(used);
            const refused = await deleteRow(page, `Used ${noun}`);
            const toast = page.locator('[data-testid=toast][role=alert]');
            await toast.waitFor();
            const text = (await toast.innerText()).trim();
            report(
                refused === 400 && (await left(used)) === 1,
                `the app keeps a used ${noun}`,
                `DELETE ${refused}, toast "${text}"`,
            );

            const unused = await addRow(page, target, `Unused ${noun}`);
            const url = `${API}${api}/${unused}`;
            for (const origin of [FOREIGN, SIBLING]) {
                const hostile = await page.context().newPage();
                await hostile.goto(`${origin}/`);
                const outcome = await hostile.evaluate(
                    (url) =>
                        fetch(url, {
                            method: 'DELETE',
                            credentials: 'include',
                        }).then(
                            (res) => `answered ${res.status}`,
                            () => 'blocked by the browser',
                        ),
                    url,
                );
                await hostile.close();
                report(
                    (await left(unused)) === 1,
                    `${origin} cannot delete a ${noun}`,
                    outcome,
                );
            }

            const status = await deleteRow(page, `Unused ${noun}`);
            const gone = await page
                .getByRole('button', { name: `Actions for Unused ${noun}` })
                .waitFor({ state: 'detached', timeout: 10_000 })
                .then(
                    () => true,
                    () => false,
                );
            const count = await left(unused);
            const errors = (await toast.allInnerTexts()).join().trim();
            report(
                status === 200 && gone && count === 0 && !errors,
                `the app deletes an unused ${noun}`,
                `DELETE ${status}, row ${gone ? 'gone' : 'still listed'}, ${count} left in the database, error toast "${errors}"`,
            );
        });

    for (const [name, origin, attack] of ATTACKS)
        await inProfile(async (page) => {
            await signIn(page);
            await page.goto(`${origin}/`);
            lastCall = undefined;
            await attack(page);
            const { origin: sent, status } = lastCall;
            const { who, refresh } = await session(page);
            report(
                who === 'cashier' && refresh === 201,
                name,
                `Origin ${sent}, answered ${status}; back in the app: signed in as ${who}, refresh ${refresh}`,
            );
        });
}

try {
    await main();
} finally {
    for (const cleanup of cleanups.reverse())
        await Promise.resolve(cleanup()).catch((error) =>
            console.error('Cleanup failed:', error),
        );
}
console.log(failures ? `${failures} failed` : 'All passed');
process.exitCode = failures ? 1 : 0;
