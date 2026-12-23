// "Renew local certificate" (#607).
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LAN_SERVICE, SERVICES, layout } from '../runtime/layout.mjs';
import {
    ConfirmationNeededError,
    confirmQuestion,
    needsConfirmation,
    nextSteps,
    parseArgs,
    renewRoot,
    rootState,
} from './renew-ca.mjs';
import {
    ensureConstrainedRoot,
    loadX509,
    readRecord,
    rootFiles,
} from './root-ca.mjs';

const X509 = loadX509(
    fileURLToPath(new URL('../../../apps/api', import.meta.url)),
);
const DAY = 86400000;
const dirs = [];
after(async () => {
    for (const d of dirs) await rm(d, { recursive: true, force: true });
});

async function scratch({ lanIp = null } = {}) {
    const root = await mkdtemp(join(tmpdir(), 'gpos-renew-'));
    dirs.push(root);
    const paths = layout(root);
    await mkdir(paths.dirs.state, { recursive: true });
    await writeFile(
        join(paths.dirs.state, 'installer.json'),
        JSON.stringify({ lanIp }),
    );
    return { root, paths };
}

function fakeCtx({ blockers = [{}, {}], installed } = {}) {
    const log = [];
    let call = 0;
    return {
        log,
        exec: async (file, args) => {
            log.push(['exec', file, ...args]);
            return { code: 0 };
        },
        stopService: async (name) => log.push(['stop', name]),
        startService: async (name) => log.push(['start', name]),
        waitReady: async (name) => log.push(['ready', name]),
        installedServices: async () =>
            installed ?? [SERVICES.proxy, LAN_SERVICE],
        lanChangeBlockers: async (paths, release, unchanged) => {
            log.push(['blockers', release, unchanged]);
            return blockers[call++] ?? {};
        },
        rootCa: (paths, options) =>
            ensureConstrainedRoot(paths, { ...options, x509: X509 }),
    };
}

test('a valid root needs confirmation; declining changes nothing', async () => {
    const { root, paths } = await scratch();
    const first = await ensureConstrainedRoot(paths, { x509: X509 });
    const ctx = fakeCtx();
    await assert.rejects(
        renewRoot({ dataRoot: root, release: '/r' }, ctx),
        (error) =>
            error instanceof ConfirmationNeededError &&
            error.notAfter === first.notAfter,
    );
    assert.deepEqual(ctx.log, []);
    assert.equal((await rootState(paths)).thumbprint, first.thumbprint);
    assert.match(confirmQuestion(first.notAfter), /rejoin/);
    assert.match(
        confirmQuestion(first.notAfter),
        new RegExp(first.notAfter.slice(0, 10)),
    );
});

test('a confirmed renewal replaces, trusts, untrusts the old one and restarts the proxies', async () => {
    const { root, paths } = await scratch({ lanIp: '192.168.1.10' });
    const first = await ensureConstrainedRoot(paths, { x509: X509 });
    const ctx = fakeCtx();
    const result = await renewRoot(
        { dataRoot: root, release: '/r', confirm: true },
        ctx,
    );
    assert.notEqual(result.thumbprint, first.thumbprint);
    assert.equal(result.oldThumbprint, first.thumbprint);
    assert.deepEqual(
        (await readRecord(paths)).replaced.map((r) => [r.thumbprint, r.reason]),
        [[first.thumbprint, 'renewed']],
    );
    const kinds = ctx.log.map((e) => e.slice(0, 2).join(' '));
    assert.deepEqual(kinds, [
        'blockers /r',
        `stop ${LAN_SERVICE}`,
        `stop ${SERVICES.proxy}`,
        'blockers /r',
        'exec certutil.exe',
        'exec certutil.exe',
        `start ${SERVICES.proxy}`,
        `start ${LAN_SERVICE}`,
        `ready ${SERVICES.proxy}`,
        `ready ${LAN_SERVICE}`,
    ]);
    const certutil = ctx.log.filter((e) => e[1] === 'certutil.exe');
    assert.deepEqual(certutil[0].slice(2, 5), ['-addstore', '-f', 'Root']);
    // Removed by the old thumbprint only, never the new one.
    assert.deepEqual(certutil[1].slice(2), [
        '-delstore',
        'Root',
        first.thumbprint,
    ]);
    assert.ok(!certutil.some((e) => e.includes(result.thumbprint)));
    assert.match(result.nextSteps.join(' '), /Make terminal package/);
    assert.match(result.nextSteps.join(' '), /Rejoin Grocery POS/);
    assert.match(result.nextSteps.join(' '), /Local certificate authority/);
});

test('an expiring or missing root renews without the question', async () => {
    const { root, paths } = await scratch();
    const old = new Date(Date.now() - (3 * 365 - 30) * DAY);
    await ensureConstrainedRoot(paths, { x509: X509, now: old });
    assert.equal((await rootState(paths)).status, 'expiring');
    assert.equal(needsConfirmation(await rootState(paths)), false);
    const ctx = fakeCtx({ installed: [SERVICES.proxy] });
    const result = await renewRoot({ dataRoot: root, release: '/r' }, ctx);
    assert.ok(result.oldThumbprint);
    assert.ok(!ctx.log.some((e) => e[1] === LAN_SERVICE));
    // No LAN terminals: no rejoin step.
    assert.doesNotMatch(result.nextSteps.join(' '), /Rejoin/);

    const empty = await scratch();
    assert.equal((await rootState(empty.paths)).status, 'missing');
    const made = await renewRoot(
        { dataRoot: empty.root, release: '/r' },
        fakeCtx(),
    );
    assert.equal(made.oldThumbprint, undefined);
});

test('a key that does not match counts as invalid (no question)', async () => {
    const { root, paths } = await scratch();
    await ensureConstrainedRoot(paths, { x509: X509 });
    await rm(rootFiles(paths.caddyRoot).key);
    assert.equal((await rootState(paths)).status, 'no-key');
    await renewRoot({ dataRoot: root, release: '/r' }, fakeCtx());
});

test('an open shift or active lease refuses with nothing changed', async () => {
    const { root, paths } = await scratch();
    await ensureConstrainedRoot(paths, { x509: X509 });
    const before = await readFile(rootFiles(paths.caddyRoot).cert, 'utf8');
    const ctx = fakeCtx({ blockers: [{ openShifts: 1 }] });
    await assert.rejects(
        renewRoot({ dataRoot: root, release: '/r', confirm: true }, ctx),
        (error) =>
            error.name === 'RefusedError' &&
            /1 shift\(s\) are open/.test(error.message) &&
            /not renewed/.test(error.message),
    );
    assert.ok(!ctx.log.some((e) => e[0] === 'stop'));
    assert.match(ctx.log[0][2], /not renewed/);

    // Found only once the proxies stopped: they start again, then refuse.
    const late = fakeCtx({ blockers: [{}, { activeLeases: 1 }] });
    await assert.rejects(
        renewRoot({ dataRoot: root, release: '/r', confirm: true }, late),
        { name: 'RefusedError' },
    );
    assert.deepEqual(
        late.log.filter((e) => e[0] === 'start').map((e) => e[1]),
        [SERVICES.proxy, LAN_SERVICE],
    );
    assert.ok(!late.log.some((e) => e[0] === 'exec'));
    assert.equal(
        await readFile(rootFiles(paths.caddyRoot).cert, 'utf8'),
        before,
    );
    assert.deepEqual((await readRecord(paths)).replaced, []);
});

test('a failure while replacing still restarts the proxies', async () => {
    const { root } = await scratch();
    const ctx = fakeCtx();
    ctx.rootCa = async () => {
        throw new Error('disk');
    };
    await assert.rejects(
        renewRoot({ dataRoot: root, release: '/r' }, ctx),
        /disk/,
    );
    assert.deepEqual(
        ctx.log.filter((e) => e[0] === 'start').map((e) => e[1]),
        [SERVICES.proxy, LAN_SERVICE],
    );
});

test('a failing second check or stop still restarts the proxies', async () => {
    const { root, paths } = await scratch();
    await ensureConstrainedRoot(paths, { x509: X509 });
    const ctx = fakeCtx();
    let call = 0;
    ctx.lanChangeBlockers = async () => {
        if (call++) {
            const e = new Error('database not running');
            e.name = 'RefusedError';
            throw e;
        }
        return {};
    };
    await assert.rejects(
        renewRoot({ dataRoot: root, release: '/r', confirm: true }, ctx),
        /database not running/,
    );
    assert.deepEqual(
        ctx.log.filter((e) => e[0] === 'start').map((e) => e[1]),
        [SERVICES.proxy, LAN_SERVICE],
    );

    const stopping = fakeCtx();
    stopping.stopService = async (name) => {
        stopping.log.push(['stop', name]);
        if (name === SERVICES.proxy) throw new Error('stop timeout');
    };
    await assert.rejects(
        renewRoot({ dataRoot: root, release: '/r', confirm: true }, stopping),
        /stop timeout/,
    );
    assert.deepEqual(
        stopping.log.filter((e) => e[0] === 'start').map((e) => e[1]),
        [SERVICES.proxy, LAN_SERVICE],
    );
    assert.ok(!stopping.log.some((e) => e[0] === 'exec'));
});

test('a proxy slow to answer after renewal is a warning, not a failure', async () => {
    const { root } = await scratch({ lanIp: '192.168.1.10' });
    const ctx = fakeCtx();
    ctx.waitReady = async () => {
        throw new Error('not ready');
    };
    const result = await renewRoot({ dataRoot: root, release: '/r' }, ctx);
    assert.ok(result.thumbprint);
    assert.match(result.warnings.join(' '), /Renewed, but/);
    assert.match(result.nextSteps.join(' '), /Rejoin Grocery POS/);
});

test('arguments and next steps', () => {
    assert.deepEqual(
        parseArgs(['renew', '--data-root', 'd', '--release', 'r']),
        { confirm: false, dataRoot: 'd', release: 'r' },
    );
    assert.equal(
        parseArgs(['renew', '--confirm', '--data-root', 'd', '--release', 'r'])
            .confirm,
        true,
    );
    assert.throws(() => parseArgs(['package']));
    assert.throws(() => parseArgs(['renew', '--data-root', 'd']));
    assert.throws(() =>
        parseArgs(['renew', '--confirm', '--confirm', '--data-root', 'd']),
    );
    assert.equal(nextSteps({ lanIp: null }).length, 1);
});

test('the shortcut script asks before renewing a valid root', async () => {
    const ps = await readFile(
        new URL('RenewCertificate.ps1', import.meta.url),
        'utf8',
    );
    assert.match(ps, /\$run\.Code -eq 4/);
    assert.match(ps, /YesNo/);
    assert.match(ps, /'--confirm'/);
    assert.match(ps, /Nothing was changed/);
});
