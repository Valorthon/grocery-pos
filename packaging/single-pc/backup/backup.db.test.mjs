// Real-MongoDB backup/restore checks (#363). Needs MongoDB 7 `mongod`
// (GPOS_TEST_MONGOD) and a directory holding `mongodump`/`mongorestore`
// (GPOS_TEST_MONGO_TOOLS), and free loopback ports 27018/13000; skipped
// otherwise. With a built API (apps/api/dist) it also logs in to the
// restored replacement installation.
//   GPOS_TEST_MONGOD=… GPOS_TEST_MONGO_TOOLS=… node --test packaging/single-pc/backup/backup.db.test.mjs
import { WIRE_VERSION } from '../../../packages/contracts/dist/esm/release.js';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import fsPromises, {
    cp,
    mkdir,
    mkdtemp,
    readFile,
    readdir,
    rename,
    rm,
    stat,
    symlink,
    writeFile,
} from 'node:fs/promises';
import { request } from 'node:http';
import { connect } from 'node:net';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, test } from 'node:test';
import {
    stopMongod,
    waitPortsFree,
    windowsGrants,
} from '../runtime/ports-helper.test.mjs';
import { boundedWait } from '../proof/policy.mjs';
import { rmBusy } from '../runtime/retry.mjs';
import {
    ADMIN_SIDS,
    aclProblems,
    aclQuery,
    realExec,
    secureFolder,
    secureFolderSteps,
    secureParentOrWarn,
} from './acl.mjs';
import { backupStatus, createBackup, prune } from './backup.mjs';
import { DB_USERS, ORIGIN, PORTS, layout } from '../runtime/layout.mjs';
import { DATA_VERSION } from '../upgrade/migrations.mjs';
import { generateRoot, loadX509 } from '../installer/root-ca.mjs';

const MONGOD = process.env.GPOS_TEST_MONGOD;
const TOOLS = process.env.GPOS_TEST_MONGO_TOOLS;
const repo = fileURLToPath(new URL('../../..', import.meta.url));
const apiDir = join(repo, 'apps', 'api');
const provisionCli = fileURLToPath(
    new URL('../runtime/provision.mjs', import.meta.url),
);
const backupCli = fileURLToPath(new URL('./backup.mjs', import.meta.url));
const restoreCli = fileURLToPath(new URL('./restore.mjs', import.meta.url));
const compiledApi = existsSync(join(apiDir, 'dist', 'main.js'));
const { MongoClient } = createRequire(join(apiDir, 'package.json'))(
    'mongoose',
).mongo;

function run(args, { input, env } = {}) {
    const child = spawn(process.execPath, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.stdin.end(input);
    return {
        child,
        done: once(child, 'exit').then(([code]) => ({ code, stdout, stderr })),
    };
}

const bin = (root) => [
    '--data-root',
    root,
    '--mongod',
    MONGOD,
    '--tools',
    TOOLS,
    '--api',
    apiDir,
];
const backup = (command, root, ...extra) =>
    run([
        backupCli,
        command,
        ...(['create', 'verify'].includes(command)
            ? bin(root)
            : ['--data-root', root]),
        ...extra,
    ]).done;
const restoreRun = (root, from, ...extra) =>
    run([restoreCli, ...bin(root), '--from', from, ...extra]).done;

function mongo(password) {
    return new MongoClient(
        `mongodb://127.0.0.1:${PORTS.mongo}/?directConnection=true`,
        {
            auth: { username: DB_USERS.api, password },
            authSource: 'admin',
            serverSelectionTimeoutMS: 5000,
        },
    );
}

async function apiClient(paths) {
    const password = (
        await readFile(paths.secrets.mongoApiPassword, 'utf8')
    ).trim();
    const client = mongo(password);
    await boundedWait(async () => {
        try {
            return (
                (await client.db('admin').command({ hello: 1 }))
                    .isWritablePrimary === true
            );
        } catch {
            return false;
        }
    });
    return client;
}

async function startService(paths) {
    const child = spawn(MONGOD, ['--config', paths.mongodConfig], {
        stdio: 'ignore',
    });
    const client = await apiClient(paths);
    await client.close();
    return { child, paths };
}

async function stopService(service) {
    if (!service) return;
    await stopMongod(service.child, service.paths);
    await waitPortsFree([PORTS.mongo]);
}

function http(path, { method = 'GET', body, cookie } = {}) {
    return new Promise((resolve, reject) => {
        const req = request(
            {
                host: '127.0.0.1',
                port: PORTS.api,
                path,
                method,
                headers: {
                    Host: 'localhost:1443',
                    Origin: ORIGIN,
                    // Every single-pc client names its wire version (#364).
                    'x-wire-version': String(WIRE_VERSION),
                    ...(body ? { 'Content-Type': 'application/json' } : {}),
                    ...(cookie ? { Cookie: cookie } : {}),
                },
                timeout: 5000,
            },
            (res) => {
                let text = '';
                res.on('data', (d) => (text += d));
                res.on('end', () =>
                    resolve({
                        status: res.statusCode,
                        text,
                        cookie: (res.headers['set-cookie'] ?? [])
                            .map((c) => c.split(';')[0])
                            .join('; '),
                    }),
                );
            },
        );
        req.on('error', reject);
        req.end(body ? JSON.stringify(body) : undefined);
    });
}

/**
 * The installer stamps a new database at the release's data version
 * (#364); the provision CLI these tests run passes none (absent = 1).
 * Stamp the version the API enforces when no marker exists yet.
 */
async function stampDataVersion(paths) {
    const client = new MongoClient(
        `mongodb://127.0.0.1:${PORTS.mongo}/?directConnection=true`,
        {
            auth: {
                username: DB_USERS.root,
                password: (
                    await readFile(paths.secrets.mongoRootPassword, 'utf8')
                ).trim(),
            },
            authSource: 'admin',
            serverSelectionTimeoutMS: 5000,
        },
    );
    try {
        await client
            .db('grocery')
            .collection('systemdataversion')
            .updateOne(
                { _id: 'data' },
                {
                    $setOnInsert: {
                        dataVersion: DATA_VERSION,
                        state: 'ready',
                    },
                },
                { upsert: true },
            );
    } finally {
        await client.close();
    }
}

async function withApi(paths, fn) {
    await stampDataVersion(paths);
    const cwd = await mkdtemp(join(tmpdir(), 'gpos-backup-api-'));
    const api = spawn(
        process.execPath,
        [`--env-file=${paths.apiEnv}`, join(apiDir, 'dist', 'main.js')],
        {
            cwd,
            stdio: ['ignore', 'pipe', 'pipe'],
        },
    );
    let logs = '';
    api.stdout.on('data', (d) => (logs += d));
    api.stderr.on('data', (d) => (logs += d));
    try {
        await boundedWait(
            async () => {
                assert.equal(api.exitCode, null, logs);
                try {
                    return (await http('/v1/health/ready')).status === 200;
                } catch {
                    return false;
                }
            },
            { timeoutMs: 60000 },
        );
        return await fn();
    } finally {
        // An API that already exited emits no further 'exit'.
        if (api.exitCode === null && api.signalCode === null) {
            const exited = once(api, 'exit');
            api.kill('SIGINT');
            await exited;
        }
        await rm(cwd, { recursive: true, force: true });
    }
}

/** The domain collections a restore must carry (#363 acceptance list). */
const DOMAIN = [
    'users',
    'sales',
    'salesdetails',
    'shifts',
    'inventories',
    'inventorybatches',
    'stockmovements',
    'auditlogs',
    'settings',
    'offlinecosts',
    'offlineleases',
];

async function digest(client) {
    const db = client.db('grocery');
    const out = {};
    for (const name of DOMAIN) {
        const docs = await db
            .collection(name)
            // Restore and login events are written after a restore, on
            // purpose; compare the store data itself.
            .find(
                name === 'auditlogs'
                    ? {
                          action: {
                              $nin: ['SYSTEM.DATABASE_RESTORED', 'AUTH.LOGIN'],
                          },
                      }
                    : {},
            )
            .sort({ _id: 1 })
            .toArray();
        out[name] = createHash('sha256')
            .update(JSON.stringify(docs))
            .digest('hex');
    }
    return out;
}

function listening(port) {
    return new Promise((done) => {
        const socket = connect({ host: '127.0.0.1', port });
        socket.once('connect', () => {
            socket.destroy();
            done(true);
        });
        socket.once('error', () => done(false));
    });
}

async function rewriteManifest(dir, change) {
    const manifest = JSON.parse(
        await readFile(join(dir, 'manifest.json'), 'utf8'),
    );
    change(manifest);
    const text = JSON.stringify(manifest, null, 2) + '\n';
    await writeFile(join(dir, 'manifest.json'), text);
    await writeFile(
        join(dir, 'manifest.sha256'),
        createHash('sha256').update(text).digest('hex') + '\n',
    );
}

// The writer creates then fills this file while the interruption test polls it.
const readScratchPort = (path) =>
    readFile(path, 'utf8')
        .then((text) => JSON.parse(text).port)
        .catch(() => 0);

test('scratch port polling waits through absent, empty and partially written metadata', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'gpos-scratch-port-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'port');
    assert.equal(await readScratchPort(path), 0);
    await writeFile(path, '');
    assert.equal(await readScratchPort(path), 0);
    await writeFile(path, '{"port":27019,');
    assert.equal(await readScratchPort(path), 0);
    await writeFile(
        path,
        JSON.stringify({ port: 27019, credential: 'test-only' }),
    );
    assert.equal(await readScratchPort(path), 27019);
});

describe(
    'single-pc backup and restore on real MongoDB',
    { skip: !MONGOD || !TOOLS },
    () => {
        let dir;
        let paths;
        let service;
        let sourceRoot;
        let exportDir;
        let exported;
        let ownerPassword;

        before(async () => {
            await waitPortsFree();
            dir = await mkdtemp(join(tmpdir(), 'gpos-backup-db-'));
            // As ProgramData\Valorthon: a restore onto a new data root
            // refuses a parent that others can write to.
            if (process.platform === 'win32')
                for (const [file, args] of secureFolderSteps(dir))
                    execFileSync(file, args, { stdio: 'ignore' });
            paths = layout(join(dir, 'source'));
            exportDir = join(dir, 'usb');
            await mkdir(exportDir);
            const result = await run([
                provisionCli,
                '--data-root',
                paths.root,
                '--mongod',
                MONGOD,
                '--api',
                apiDir,
                '--lan-ip',
                '192.168.1.10',
            ]).done;
            assert.equal(result.code, 0, result.stderr);
            // Caddy's state (#396): only the root pair is ever backed up.
            const ca = paths.caddyRoot;
            await mkdir(ca, { recursive: true });
            // The source PC's name-constrained root (#605), kept by restores.
            sourceRoot = await generateRoot(loadX509(apiDir));
            await writeFile(join(ca, 'root.crt'), sourceRoot.cert);
            await writeFile(join(ca, 'root.key'), sourceRoot.key);
            await writeFile(
                join(ca, 'intermediate.crt'),
                'intermediate.crt of the source PC',
            );
            await mkdir(join(paths.caddyData, 'caddy', 'certificates'), {
                recursive: true,
            });
            await writeFile(
                join(paths.caddyData, 'caddy', 'certificates', 'site.crt'),
                'site',
            );
            service = await startService(paths);
            if (compiledApi) {
                ownerPassword = randomBytes(18).toString('base64url');
                await withApi(paths, async () => {
                    const r = await run(
                        [
                            `--env-file=${paths.apiEnv}`,
                            join(
                                apiDir,
                                'dist',
                                'bootstrap',
                                'initial-admin.cli.js',
                            ),
                            '--username',
                            'owner',
                            '--password-stdin',
                        ],
                        { input: `${ownerPassword}\n` },
                    ).done;
                    assert.equal(r.code, 0, r.stderr);
                });
            }
            // Seed every domain collection the acceptance list names.
            const client = await apiClient(paths);
            try {
                const db = client.db('grocery');
                for (const name of DOMAIN)
                    await db.collection(name).insertOne({
                        seeded: name,
                        at: new Date('2026-11-01T00:00:00Z'),
                    });
                await db
                    .collection('refreshtokens')
                    .insertOne({ seeded: true });
            } finally {
                await client.close();
            }
        });

        after(async () => {
            await stopService(service);
            await rm(dir, { recursive: true, force: true });
        });
        // Registered after the cleanup above, so it runs once services stopped.
        after(() => waitPortsFree());

        test('a backup taken under concurrent transactional writes restores one consistent point in time', async () => {
            const client = await apiClient(paths);
            const db = client.db('grocery');
            let seq = 0;
            let stop = false;
            const writer = (async () => {
                while (!stop) {
                    const n = ++seq;
                    const session = client.startSession();
                    try {
                        await session.withTransaction(async () => {
                            await db
                                .collection('probe_sales')
                                .insertOne({ _id: n }, { session });
                            await db
                                .collection('probe_ledger')
                                .insertOne({ _id: n }, { session });
                        });
                    } finally {
                        await session.endSession();
                    }
                }
            })();
            try {
                await boundedWait(async () => seq > 200);
                const result = await backup('create', paths.root);
                assert.equal(result.code, 0, result.stderr);
                assert.ok(seq > 300, 'writes continued during the backup');
            } finally {
                stop = true;
                await writer;
                await client.close();
            }
            const status = JSON.parse(
                (await backup('status', paths.root)).stdout,
            );
            assert.equal(status.backups.length, 1);
            const [only] = status.backups;
            assert.equal(only.verified, true);
            assert.equal(status.lastVerifiedSuccess.backupId, only.backupId);
            assert.equal(status.consecutiveFailures, 0);
            const verification = JSON.parse(
                await readFile(
                    join(
                        paths.dirs.backups,
                        only.backupId,
                        'verification.json',
                    ),
                    'utf8',
                ),
            );
            const { probe_sales: a, probe_ledger: b } =
                verification.collections;
            assert.ok(a > 0, 'the snapshot holds probe writes');
            assert.equal(a, b, 'no half-applied transaction in the snapshot');
            for (const name of DOMAIN)
                assert.ok(verification.collections[name] >= 1, name);
            const manifest = JSON.parse(
                await readFile(
                    join(paths.dirs.backups, only.backupId, 'manifest.json'),
                    'utf8',
                ),
            );
            assert.equal(
                manifest.versions.mongodb.split('.').slice(0, 2).join('.'),
                '7.0',
            );
            assert.ok(
                manifest.contents.included.includes('files/secrets/jwt-secret'),
            );
            if (process.platform !== 'win32') {
                for (const f of manifest.files)
                    assert.equal(
                        (
                            await stat(
                                join(
                                    paths.dirs.backups,
                                    only.backupId,
                                    ...f.path.split('/'),
                                ),
                            )
                        ).mode & 0o077,
                        0,
                        f.path,
                    );
            } else {
                for (const f of manifest.files)
                    assert.deepEqual(
                        windowsGrants(
                            join(
                                paths.dirs.backups,
                                only.backupId,
                                ...f.path.split('/'),
                            ),
                        ),
                        [],
                        f.path,
                    );
            }
            // No secret leaks into the manifest or status.
            const secret = (
                await readFile(paths.secrets.mongoRootPassword, 'utf8')
            ).trim();
            assert.ok(!JSON.stringify(manifest).includes(secret));
            assert.ok(!JSON.stringify(status).includes(secret));
        });

        test('export copies a verified backup to another destination and refuses unavailable ones', async () => {
            let result = await backup(
                'export',
                paths.root,
                '--to',
                join(dir, 'missing-drive'),
            );
            assert.equal(result.code, 1);
            assert.match(result.stderr, /DESTINATION_UNAVAILABLE/);
            result = await backup('export', paths.root, '--to', exportDir);
            assert.equal(result.code, 1);
            assert.match(result.stderr, /DESTINATION_SAME_DISK/);
            let status = JSON.parse(
                (await backup('status', paths.root)).stdout,
            );
            assert.equal(status.lastFailure.code, 'DESTINATION_SAME_DISK');
            assert.equal(status.exportReminderDue, true);

            // Test-only: CI's temp folder is not removable media.
            result = await run(
                [
                    backupCli,
                    'export',
                    '--data-root',
                    paths.root,
                    '--to',
                    exportDir,
                ],
                { env: { GPOS_TEST_ALLOW_FIXED_DESTINATION: '1' } },
            ).done;
            assert.equal(result.code, 0, result.stderr);
            exported = JSON.parse(
                result.stdout.slice(result.stdout.indexOf('{')),
            ).destination;
            status = JSON.parse((await backup('status', paths.root)).stdout);
            assert.equal(status.lastExport.destination, exported);
            assert.equal(status.exportReminderDue, false);
            assert.equal(status.consecutiveFailures, 0);
            assert.deepEqual(
                (await readdir(exportDir)).filter((n) => n.startsWith('.')),
                [],
                'no partial export left',
            );
            result = await backup('verify', paths.root, '--from', exported);
            assert.equal(result.code, 0, result.stderr);
        });

        test('corrupt, partial and incompatible backups are refused and change nothing', async () => {
            const probe = await apiClient(paths);
            const before = await digest(probe);
            await probe.close();
            const copy = async (name) => {
                const target = join(dir, name);
                await cp(exported, target, { recursive: true });
                return target;
            };
            const flipped = await copy('flipped');
            const archive = join(flipped, 'database.archive.gz');
            const bytes = await readFile(archive);
            bytes[Math.floor(bytes.length / 2)] ^= 0xff;
            await writeFile(archive, bytes);
            const id = JSON.parse(
                await readFile(join(exported, 'manifest.json'), 'utf8'),
            ).backupId;
            let result = await backup('verify', paths.root, '--from', flipped);
            assert.equal(result.code, 1);
            assert.match(result.stderr, /BACKUP_CORRUPT/);
            result = await restoreRun(paths.root, flipped, '--confirm', id);
            assert.equal(result.code, 1);
            assert.match(result.stderr, /BACKUP_CORRUPT/);

            const partial = await copy('partial');
            const full = await readFile(join(partial, 'database.archive.gz'));
            await writeFile(
                join(partial, 'database.archive.gz'),
                full.subarray(0, full.length >> 1),
            );
            result = await restoreRun(paths.root, partial, '--confirm', id);
            assert.equal(result.code, 1);
            assert.match(result.stderr, /BACKUP_CORRUPT/);

            const noManifest = await copy('no-manifest');
            await rm(join(noManifest, 'manifest.sha256'));
            result = await restoreRun(paths.root, noManifest, '--confirm', id);
            assert.equal(result.code, 1);
            assert.match(result.stderr, /BACKUP_CORRUPT/);

            const missingKey = await copy('missing-key');
            await rm(join(missingKey, 'files', 'secrets', 'jwt-secret'));
            result = await restoreRun(paths.root, missingKey, '--confirm', id);
            assert.equal(result.code, 1);
            assert.match(result.stderr, /missing files\/secrets\/jwt-secret/);

            const incompatible = await copy('incompatible');
            await rewriteManifest(
                incompatible,
                (m) => (m.versions.mongodb = '8.0.4'),
            );
            result = await restoreRun(
                paths.root,
                incompatible,
                '--confirm',
                id,
            );
            assert.equal(result.code, 3);
            assert.match(
                result.stderr,
                /Incompatible backup: backup is from MongoDB 8\.0\.4/,
            );
            const newerApp = await copy('newer-app');
            await rewriteManifest(newerApp, (m) => (m.versions.app = '99.0.0'));
            result = await restoreRun(paths.root, newerApp, '--confirm', id);
            assert.equal(result.code, 3);
            assert.match(result.stderr, /newer than this installation/);

            // Without the exact confirmation nothing happens.
            result = await restoreRun(paths.root, exported, '--confirm', 'yes');
            assert.equal(result.code, 3);
            result = await restoreRun(
                paths.root,
                exported,
                '--confirm',
                id.replace(/[0-9a-f]{6}$/, '000000'),
            );
            assert.equal(result.code, 3);
            assert.match(result.stderr, /--confirm/);

            const client = await apiClient(paths);
            try {
                assert.deepEqual(await digest(client), before);
            } finally {
                await client.close();
            }
        });

        test('low disk and an interrupted backup are failures, never successes, and recover', async () => {
            const status0 = JSON.parse(
                (await backup('status', paths.root)).stdout,
            );
            let result = await backup(
                'create',
                paths.root,
                '--reserve-mb',
                String(1024 * 1024),
            );
            assert.equal(result.code, 1);
            assert.match(result.stderr, /LOW_DISK/);
            let status = JSON.parse(
                (await backup('status', paths.root)).stdout,
            );
            assert.equal(status.lastFailure.code, 'LOW_DISK');
            assert.equal(
                status.consecutiveFailures,
                status0.consecutiveFailures + 1,
            );
            assert.deepEqual(
                status.lastVerifiedSuccess,
                status0.lastVerifiedSuccess,
            );

            // Kill one run while it dumps and another while its test restore runs.
            const scratchPort = async () => {
                for (const n of await readdir(paths.dirs.backups)) {
                    if (!n.startsWith('.verify-')) continue;
                    // {port, credential}: the instance requires auth.
                    const port = await readScratchPort(
                        join(paths.dirs.backups, n, 'port'),
                    );
                    if (port && (await listening(port))) return port;
                }
                return 0;
            };
            let orphanPort = 0;
            // A run that finishes before the kill lands (a fast machine) is
            // a legitimate success: it moves the baseline and the phase is
            // tried again, at most three times (#366 flake hardening).
            let baseline = status0.lastVerifiedSuccess;
            let verifiedCount = 1;
            for (const phase of ['dump', 'verify']) {
                let landed = false;
                for (let attempt = 0; attempt < 3 && !landed; attempt++) {
                    const killed = run([
                        backupCli,
                        'create',
                        ...bin(paths.root),
                    ]);
                    let finished = false;
                    killed.done.then(() => (finished = true));
                    await boundedWait(
                        async () =>
                            finished ||
                            (phase === 'dump'
                                ? (await readdir(paths.dirs.backups)).some(
                                      (n) => n.startsWith('.incomplete-'),
                                  )
                                : (orphanPort = await scratchPort()) > 0),
                        { intervalMs: 5, timeoutMs: 120000 },
                    );
                    if (!finished) killed.child.kill('SIGKILL');
                    const end = await killed.done;
                    status = JSON.parse(
                        (await backup('status', paths.root)).stdout,
                    );
                    if (end.code === 0) {
                        baseline = status.lastVerifiedSuccess;
                        verifiedCount = status.backups.filter(
                            (b) => b.verified,
                        ).length;
                        continue;
                    }
                    landed = true;
                    assert.deepEqual(
                        status.lastVerifiedSuccess,
                        baseline,
                        `killed in ${phase}: not a success`,
                    );
                    assert.equal(
                        status.backups.filter((b) => b.verified).length,
                        verifiedCount,
                    );
                }
                assert.ok(landed, `could not kill a run during ${phase}`);
            }
            // Windows ends a killed Node process's children with it (libuv's
            // job object); elsewhere they live on.
            if (process.platform === 'win32')
                await boundedWait(async () => !(await listening(orphanPort)));
            else
                assert.equal(
                    await listening(orphanPort),
                    true,
                    'the killed run left its test mongod',
                );

            result = await backup('create', paths.root);
            assert.equal(result.code, 0, result.stderr);
            assert.match(result.stdout, /removed interrupted/);
            assert.equal(
                await listening(orphanPort),
                false,
                'the leftover test mongod was stopped',
            );
            status = JSON.parse((await backup('status', paths.root)).stdout);
            assert.equal(
                status.backups.filter((b) => b.verified).length,
                verifiedCount + 1,
            );
            assert.equal(status.consecutiveFailures, 0);
            const left = (await readdir(paths.dirs.backups)).filter((n) =>
                n.startsWith('.'),
            );
            assert.deepEqual(
                left,
                [],
                JSON.stringify({
                    out: result.stdout,
                    files: await Promise.all(
                        left.map((n) =>
                            readdir(join(paths.dirs.backups, n), {
                                recursive: true,
                            }),
                        ),
                    ),
                }),
            );
        });

        test('in-place restore refuses data loss unless accepted, then keeps a safety backup', async () => {
            const id = JSON.parse(
                await readFile(join(exported, 'manifest.json'), 'utf8'),
            ).backupId;
            const client = await apiClient(paths);
            try {
                const db = client.db('grocery');
                const { insertedId: lateShift } = await db
                    .collection('shifts')
                    .insertOne({ status: 'OPEN', late: true });
                await db.collection('offlineleases').insertOne({
                    active: true,
                    late: true,
                    shift: lateShift,
                    terminalId: 'late',
                    expiresAt: new Date(Date.now() + 3600 * 1000),
                });
                await db
                    .collection('sales')
                    .insertOne({ createdAt: new Date(), late: true });
            } finally {
                await client.close();
            }
            // A signed-in session from before the restore.
            let oldCookie;
            if (compiledApi)
                await withApi(paths, async () => {
                    const login = await http('/v1/auth/login', {
                        method: 'POST',
                        body: { username: 'owner', password: ownerPassword },
                    });
                    assert.ok([200, 201].includes(login.status), login.text);
                    oldCookie = login.cookie;
                    assert.equal(
                        (await http('/v1/users/profile', { cookie: oldCookie }))
                            .status,
                        200,
                    );
                });
            const jwtBefore = await readFile(paths.secrets.jwtSecret, 'utf8');
            const cookieBefore = await readFile(
                paths.secrets.cookieSecret,
                'utf8',
            );
            let result = await restoreRun(
                paths.root,
                exported,
                '--confirm',
                id,
            );
            assert.equal(result.code, 3);
            assert.match(result.stderr, /1 shift\(s\) are open/);
            assert.match(result.stderr, /offline cash leases/);
            assert.match(result.stderr, /recorded after this backup/);

            result = await restoreRun(
                paths.root,
                exported,
                '--confirm',
                id,
                '--accept-open-shifts',
                '--accept-newer-sales',
                '--accept-pending-offline',
            );
            assert.equal(result.code, 0, result.stderr);
            const summary = JSON.parse(
                result.stdout.slice(result.stdout.indexOf('{\n')),
            );
            assert.match(summary.safetyBackupId, /-pre-restore-/);
            const after = await apiClient(paths);
            try {
                const db = after.db('grocery');
                assert.equal(
                    await db.collection('sales').countDocuments({ late: true }),
                    0,
                );
                assert.equal(
                    await db
                        .collection('shifts')
                        .countDocuments({ late: true }),
                    0,
                );
                assert.equal(
                    await db.collection('refreshtokens').countDocuments({}),
                    0,
                    'sessions revoked',
                );
                // Leases are kept, but none has a live session family any
                // more: their queued cash needs ADMIN reconciliation (#37;
                // apps/api/test/db/offline.db-spec.ts proves the API side).
                assert.ok(
                    (await db.collection('offlineleases').countDocuments({})) >
                        0,
                );
                const [audit] = await db
                    .collection('auditlogs')
                    .find({ action: 'SYSTEM.DATABASE_RESTORED' })
                    .toArray();
                assert.equal(audit.actor, null);
                assert.equal(audit.targetModel, 'Database');
                // The API's own audit collection (the bootstrap entry is there).
                if (compiledApi)
                    assert.equal(
                        await db.collection('auditlogs').countDocuments({
                            action: 'SYSTEM.INITIAL_ADMIN_CREATED',
                        }),
                        1,
                    );
                assert.deepEqual(audit.after, {
                    backupId: id,
                    backupCreatedAt: JSON.parse(
                        await readFile(join(exported, 'manifest.json'), 'utf8'),
                    ).createdAt,
                    safetyBackupId: summary.safetyBackupId,
                    replacementInstallation: false,
                    acceptOpenShifts: true,
                    acceptNewerSales: true,
                    acceptPendingOffline: true,
                    source: 'restore.mjs',
                });
                const a = await db
                    .collection('probe_sales')
                    .find()
                    .sort({ _id: 1 })
                    .toArray();
                const b = await db
                    .collection('probe_ledger')
                    .find()
                    .sort({ _id: 1 })
                    .toArray();
                assert.deepEqual(a, b);
                assert.deepEqual(
                    a.map((d) => d._id),
                    a.map((_, i) => i + 1),
                    'a contiguous prefix of the committed writes',
                );
            } finally {
                await after.close();
            }
            // Sessions end: a new cookie secret, the offline JWT secret kept.
            assert.equal(
                await readFile(paths.secrets.jwtSecret, 'utf8'),
                jwtBefore,
            );
            const cookieAfter = (
                await readFile(paths.secrets.cookieSecret, 'utf8')
            ).trim();
            assert.notEqual(cookieAfter, cookieBefore.trim());
            assert.ok(
                (await readFile(paths.apiEnv, 'utf8')).includes(
                    `COOKIE_SECRET=${cookieAfter}\n`,
                ),
            );
            if (compiledApi)
                await withApi(paths, async () => {
                    assert.equal(
                        (await http('/v1/users/profile', { cookie: oldCookie }))
                            .status,
                        401,
                        'a pre-restore access token no longer works',
                    );
                    const login = await http('/v1/auth/login', {
                        method: 'POST',
                        body: { username: 'owner', password: ownerPassword },
                    });
                    assert.ok([200, 201].includes(login.status), login.text);
                });
            const status = JSON.parse(
                (await backup('status', paths.root)).stdout,
            );
            assert.equal(status.lastRestore.backupId, id);
            const safety = status.backups.find(
                (b) => b.backupId === summary.safetyBackupId,
            );
            assert.equal(
                safety?.verified,
                true,
                'the safety backup is verified',
            );
        });

        test('restoring a backup older than 30 days never prunes it', async () => {
            const oldId = '20250101T000000Z-manual-0a0b0c';
            const old = join(paths.dirs.backups, oldId);
            await cp(exported, old, { recursive: true });
            await rewriteManifest(old, (m) => {
                m.backupId = oldId;
                m.createdAt = '2025-01-01T00:00:00.000Z';
            });
            const verification = JSON.parse(
                await readFile(join(old, 'verification.json'), 'utf8'),
            );
            await writeFile(
                join(old, 'verification.json'),
                JSON.stringify({ ...verification, backupId: oldId }),
            );
            let status = JSON.parse(
                (await backup('status', paths.root)).stdout,
            );
            assert.ok(
                status.backups.filter((b) => b.verified).length > 1 &&
                    status.backups.find((b) => b.backupId === oldId)?.verified,
                'not the newest verified backup, so retention would choose it',
            );
            const result = await restoreRun(
                paths.root,
                old,
                '--confirm',
                oldId,
                '--accept-newer-sales',
                '--accept-open-shifts',
                '--accept-pending-offline',
            );
            assert.equal(result.code, 0, result.stderr);
            assert.ok(existsSync(join(old, 'database.archive.gz')));
            status = JSON.parse((await backup('status', paths.root)).stdout);
            assert.equal(
                status.backups.find((b) => b.backupId === oldId)?.verified,
                true,
            );
            // An ordinary create afterwards applies retention to it as usual.
            const create = await backup('create', paths.root);
            assert.equal(create.code, 0, create.stderr);
            assert.ok(!existsSync(old));
        });

        test('a leftover that cannot be deleted never fails a verified backup; the password file does (#719)', async () => {
            const options = {
                dataRoot: paths.root,
                mongod: MONGOD,
                tools: TOOLS,
                api: apiDir,
            };
            const status = () => backupStatus({ dataRoot: paths.root });
            const scratches = async () =>
                (await readdir(paths.dirs.backups)).filter(
                    (n) => !/^\d{8}T|^status\.json$/.test(n),
                );
            const realRm = fsPromises.rm;
            const withRm = async (refused, fn) => {
                fsPromises.rm = async (path, ...rest) => {
                    if (refused(String(path)))
                        throw Object.assign(new Error('EIO'), { code: 'EIO' });
                    return realRm(path, ...rest);
                };
                syncBuiltinESMExports();
                try {
                    return await fn();
                } finally {
                    fsPromises.rm = realRm;
                    syncBuiltinESMExports();
                }
            };
            const lines = [];
            const log = (line) => lines.push(line);

            // The test restore's folder stays: still a verified success.
            const kept = await withRm(
                (path) => path.includes('.verify-'),
                () => createBackup(options, log),
            );
            assert.ok(
                lines.some((l) => /could not be removed \(EIO\)/.test(l)),
                lines.join('\n'),
            );
            let now = await status();
            assert.equal(now.lastVerifiedSuccess.backupId, kept.backupId);
            assert.equal(now.consecutiveFailures, 0);
            assert.equal((await scratches()).length, 1);
            // prune has no driver to stop a leftover mongod: it leaves it.
            await prune({ dataRoot: paths.root });
            assert.equal((await scratches()).length, 1);
            // The next backup removes it.
            const next = await createBackup(options, log);
            assert.deepEqual(await scratches(), []);

            // The root password file is not best effort.
            await assert.rejects(
                withRm(
                    (path) => /tool-[^/\\]+\.yaml$/.test(path),
                    () => createBackup(options, log),
                ),
                /EIO/,
            );
            now = await status();
            assert.equal(now.lastVerifiedSuccess.backupId, next.backupId);
            assert.equal(now.consecutiveFailures, 1);
            assert.deepEqual(await scratches(), []);
        });

        test('a replacement PC restores onto an empty data root and the restored owner can log in', async () => {
            const id = JSON.parse(
                await readFile(join(exported, 'manifest.json'), 'utf8'),
            ).backupId;
            const source = await apiClient(paths);
            const expected = await digest(source);
            await source.close();
            await stopService(service);
            service = undefined;

            // #396: the export holds the CA root pair and no other TLS file.
            const exportedManifest = JSON.parse(
                await readFile(join(exported, 'manifest.json'), 'utf8'),
            );
            assert.deepEqual(
                exportedManifest.files
                    .map((f) => f.path)
                    .filter((p) => p.startsWith('files/tls/')),
                [
                    'files/tls/data/caddy/pki/authorities/local/root.crt',
                    'files/tls/data/caddy/pki/authorities/local/root.key',
                ],
            );
            const target = layout(join(dir, 'replacement'));
            // #366: the export is checked first on the fresh PC; that
            // creates neither the data root nor anything left beside it.
            const checked = await backup(
                'verify',
                target.root,
                '--from',
                exported,
            );
            assert.equal(checked.code, 0, checked.stderr);
            assert.ok(!existsSync(target.root));
            assert.ok(!existsSync(`${target.root}-Verify`));
            const result = await restoreRun(
                target.root,
                exported,
                '--confirm',
                id,
            );
            assert.equal(result.code, 0, result.stderr);
            assert.match(result.stdout, /"replacementInstallation": true/);
            // #396: the CA root pair and the LAN IP come back; Caddy
            // rebuilds the intermediate and site certificates.
            for (const file of ['cert', 'key'])
                assert.equal(
                    await readFile(
                        join(
                            target.caddyRoot,
                            `root.${file === 'cert' ? 'crt' : 'key'}`,
                        ),
                        'utf8',
                    ),
                    sourceRoot[file],
                );
            assert.doesNotMatch(result.stdout, /was replaced/);
            assert.ok(!existsSync(join(target.caddyRoot, 'intermediate.crt')));
            assert.ok(
                !existsSync(join(target.caddyData, 'caddy', 'certificates')),
            );
            assert.match(result.stdout, /local CA root restored/);
            assert.match(result.stdout, /https:\/\/192\.168\.1\.10:1443/);
            assert.equal(
                JSON.parse(await readFile(target.runtimeManifest, 'utf8'))
                    .lanIp,
                '192.168.1.10',
            );
            assert.match(
                await readFile(target.apiEnv, 'utf8'),
                /^LAN_ORIGIN=https:\/\/192\.168\.1\.10:1443$/m,
            );
            // The source's own TLS state was never touched by its restores.
            assert.ok(existsSync(join(paths.caddyRoot, 'intermediate.crt')));
            assert.equal(
                JSON.parse(await readFile(target.install, 'utf8'))
                    .installationId,
                JSON.parse(await readFile(paths.install, 'utf8'))
                    .installationId,
            );
            service = await startService(target);
            const client = await apiClient(target);
            try {
                assert.deepEqual(await digest(client), expected);
            } finally {
                await client.close();
            }
            if (compiledApi) {
                await withApi(target, async () => {
                    const login = await http('/v1/auth/login', {
                        method: 'POST',
                        body: { username: 'owner', password: ownerPassword },
                    });
                    assert.ok([200, 201].includes(login.status), login.text);
                });
            }
            // The replacement can back itself up straight away.
            const again = await backup('create', target.root);
            assert.equal(again.code, 0, again.stderr);
        });

        // Real NTFS permissions and Windows PowerShell; the decisions are in
        // backup.test.mjs for every system.
        describe(
            'a PC that had Grocery POS before (#726)',
            { skip: process.platform !== 'win32' && 'needs Windows' },
            () => {
                const ADMIN = '*S-1-5-32-544';
                const USERS = 'S-1-5-32-545';
                const icacls = (...args) =>
                    execFileSync('icacls', args, { stdio: 'ignore' });
                const aclOf = (path) => JSON.parse(realExec(...aclQuery(path)));
                /** Users' rights on a folder itself. */
                const usersRights = (path) =>
                    aclOf(path)
                        .Rules.filter((r) => r.Sid === USERS && !r.InheritOnly)
                        .reduce((all, r) => all | r.Rights, 0);
                const canCreate = (rights) => (rights & 0x6) !== 0;
                const canRead = (rights) => (rights & 0x1200a9) === 0x1200a9;

                let n = 0;
                /** A folder with ProgramData's own rights, holding a
                 *  Valorthon made as the installer used to: a plain mkdir. */
                async function programData() {
                    const base = join(dir, `ProgramData-${n++}`);
                    await mkdir(base);
                    icacls(base, '/setowner', ADMIN);
                    icacls(
                        base,
                        '/inheritance:r',
                        '/grant:r',
                        '*S-1-5-18:(OI)(CI)F',
                        `${ADMIN}:(OI)(CI)F`,
                        '*S-1-3-0:(OI)(CI)(IO)F',
                    );
                    icacls(base, '/grant', `*${USERS}:(OI)(CI)RX`);
                    icacls(base, '/grant', `*${USERS}:(CI)(WD,AD,WEA,WA)`);
                    const parent = join(base, 'Valorthon');
                    await mkdir(parent);
                    icacls(parent, '/setowner', ADMIN);
                    assert.ok(canCreate(usersRights(parent)));
                    return {
                        parent,
                        target: layout(join(parent, 'GroceryPOS')),
                    };
                }
                const exportedId = async () =>
                    JSON.parse(
                        await readFile(join(exported, 'manifest.json'), 'utf8'),
                    ).backupId;

                test('restore-verify and restore work after GroceryPOS is gone, and the parent is secured', async () => {
                    await stopService(service);
                    service = undefined;
                    const { parent, target } = await programData();
                    const earlier = await run([
                        provisionCli,
                        '--data-root',
                        target.root,
                        '--mongod',
                        MONGOD,
                        '--api',
                        apiDir,
                    ]).done;
                    assert.equal(earlier.code, 0, earlier.stderr);
                    await rmBusy(target.root, { recursive: true, force: true });
                    assert.ok(canCreate(usersRights(parent)));

                    // What else may be there: a protected folder and a LAN
                    // terminal's, whose help and icons standard users open.
                    const handover = join(parent, 'GroceryPOS-Handover');
                    await mkdir(handover);
                    for (const [file, args] of secureFolderSteps(handover))
                        execFileSync(file, args, { stdio: 'ignore' });
                    const kept = aclOf(handover);
                    const terminal = join(parent, 'GroceryPOS-Terminal');
                    const help = join(terminal, 'help');
                    await mkdir(help, { recursive: true });
                    await writeFile(join(help, 'index.html'), 'help');
                    for (const path of [terminal, help])
                        icacls(path, '/setowner', ADMIN);
                    // A link deeper down: its target must not be rewritten.
                    const outside = join(dir, 'outside');
                    await mkdir(join(outside, 'inner'), { recursive: true });
                    const outsideAcls = [
                        aclOf(outside),
                        aclOf(join(outside, 'inner')),
                    ];
                    await symlink(outside, join(terminal, 'link'), 'junction');

                    const checked = await backup(
                        'verify',
                        target.root,
                        '--from',
                        exported,
                    );
                    assert.equal(checked.code, 0, checked.stderr);
                    assert.deepEqual((await readdir(parent)).sort(), [
                        'GroceryPOS-Handover',
                        'GroceryPOS-Terminal',
                    ]);
                    const secured = aclOf(parent);
                    assert.equal(secured.Owner, 'S-1-5-32-544');
                    assert.deepEqual([...secured.Sids].sort(), [
                        'S-1-5-18',
                        'S-1-5-32-544',
                        USERS,
                    ]);

                    // Open again, as if no check had run first: the restore
                    // tightens it by itself.
                    icacls(parent, '/reset');
                    assert.ok(canCreate(usersRights(parent)));
                    const result = await restoreRun(
                        target.root,
                        exported,
                        '--confirm',
                        await exportedId(),
                    );
                    assert.equal(result.code, 0, result.stderr);
                    assert.match(
                        result.stdout,
                        /"replacementInstallation": true/,
                    );
                    assert.deepEqual(aclOf(parent), secured);
                    for (const path of [target.root, target.dirs.secrets])
                        assert.deepEqual(aclProblems(aclOf(path)), []);

                    assert.deepEqual(aclOf(handover), kept);
                    for (const path of [
                        parent,
                        terminal,
                        help,
                        join(help, 'index.html'),
                    ]) {
                        const rights = usersRights(path);
                        assert.ok(canRead(rights), `${path} readable`);
                        assert.ok(!canCreate(rights), `${path} not writable`);
                    }
                    assert.deepEqual(
                        [aclOf(outside), aclOf(join(outside, 'inner'))],
                        outsideAcls,
                    );
                });

                test('a junction, a foreign owner or a planted child is refused and left as it was', async () => {
                    const id = await exportedId();
                    const refused = async (target, message) => {
                        for (const result of [
                            await backup(
                                'verify',
                                target.root,
                                '--from',
                                exported,
                            ),
                            await restoreRun(
                                target.root,
                                exported,
                                '--confirm',
                                id,
                            ),
                        ]) {
                            assert.equal(result.code, 3, result.stderr);
                            assert.match(result.stderr, message);
                            assert.doesNotMatch(result.stderr, /is grants/);
                        }
                        assert.ok(!existsSync(target.dirs.secrets));
                        assert.ok(!existsSync(`${target.root}-Verify`));
                    };

                    // Owned by Users, as by any account but an administrator.
                    const foreign = await programData();
                    icacls(foreign.parent, '/setowner', `*${USERS}`);
                    let before = aclOf(foreign.parent);
                    await refused(
                        foreign.target,
                        /Valorthon already exists and is owned by Users \(S-1-5-32-545\)/,
                    );
                    assert.deepEqual(aclOf(foreign.parent), before);
                    const [warning] = await secureParentOrWarn(foreign.parent);
                    assert.match(warning, /owned by Users/);
                    assert.deepEqual(aclOf(foreign.parent), before);

                    // The parent itself a junction.
                    const linked = await programData();
                    const real = `${linked.parent}-real`;
                    await rename(linked.parent, real);
                    await symlink(real, linked.parent, 'junction');
                    before = aclOf(real);
                    await refused(
                        linked.target,
                        /Valorthon is a link or junction/,
                    );
                    assert.match(
                        (await secureParentOrWarn(linked.parent))[0],
                        /link or junction/,
                    );
                    assert.deepEqual(aclOf(real), before);
                    assert.deepEqual(await readdir(real), []);

                    // Children: an empty GroceryPOS a user made, one that
                    // poses as an installation, and a junction.
                    for (const [message, plant] of [
                        [
                            /GroceryPOS already exists and is owned by Users/,
                            (t) => mkdir(t.root),
                        ],
                        [
                            /owned by Users/,
                            async (t) => {
                                await mkdir(t.dirs.state, { recursive: true });
                                await writeFile(
                                    t.install,
                                    JSON.stringify({
                                        schema: 1,
                                        installationId: 'planted',
                                    }),
                                );
                            },
                        ],
                        [
                            /GroceryPOS is a link or junction/,
                            async (t) => {
                                await mkdir(`${t.root}-loot`);
                                icacls(`${t.root}-loot`, '/setowner', ADMIN);
                                await symlink(
                                    `${t.root}-loot`,
                                    t.root,
                                    'junction',
                                );
                            },
                        ],
                    ]) {
                        const { parent, target } = await programData();
                        await plant(target);
                        if (!/link/.test(message.source))
                            icacls(target.root, '/setowner', `*${USERS}`);
                        const was = aclOf(parent);
                        if (existsSync(target.install)) {
                            const checked = await backup(
                                'verify',
                                target.root,
                                '--from',
                                exported,
                            );
                            assert.equal(checked.code, 3, checked.stderr);
                            assert.match(checked.stderr, message);
                            assert.ok(!existsSync(target.dirs.backups));
                        } else await refused(target, message);
                        assert.deepEqual(aclOf(parent), was);
                        // The installer tightens the parent and names it.
                        const warnings = await secureParentOrWarn(parent);
                        assert.equal(warnings.length, 1, warnings.join());
                        assert.match(warnings[0], message);
                        assert.ok(!canCreate(usersRights(parent)));
                    }
                });

                test('an elevated administrator’s folders belong to SYSTEM or Administrators without setting an owner', async (t) => {
                    // What the owner rule rests on: the folders as the
                    // installer, provisioning and JoinTerminal.ps1 make them.
                    const base = join(dir, 'owners');
                    const byNode = join(base, 'node');
                    await mkdir(byNode, { recursive: true });
                    const byPowerShell = join(base, 'powershell');
                    realExec('powershell.exe', [
                        '-NoProfile',
                        '-NonInteractive',
                        '-Command',
                        `New-Item -ItemType Directory -Force -Path '${byPowerShell}' | Out-Null`,
                    ]);
                    const file = join(byNode, 'file');
                    await writeFile(file, '');
                    const found = [
                        base,
                        byNode,
                        byPowerShell,
                        file,
                        paths.root,
                    ].map((path) => [path, aclOf(path).Owner]);
                    for (const [path, owner] of found)
                        t.diagnostic(`owner of ${basename(path)}: ${owner}`);
                    for (const [path, owner] of found)
                        assert.ok(
                            ADMIN_SIDS.includes(owner),
                            `${path}: ${owner}`,
                        );
                });

                test('a planted child is seen whatever its name', async () => {
                    for (const name of [
                        'x\uff02,\uff02Owner\uff02\uff1a\uff02S-1-5-18\uff02',
                        'it\u2019s \u201cx\u201d',
                        '\u30ec\u30b8',
                    ]) {
                        const { parent, target } = await programData();
                        const child = join(parent, name);
                        await mkdir(child);
                        icacls(child, '/setowner', `*${USERS}`);
                        const was = aclOf(parent);
                        await assert.rejects(secureFolder(target.root), (e) => {
                            assert.equal(e.name, 'RefusedError');
                            assert.ok(
                                e.message.includes(`${child} already exists`),
                                e.message,
                            );
                            return true;
                        });
                        assert.deepEqual(aclOf(parent), was);
                        // And as part of the path itself.
                        assert.equal(aclOf(child).Owner, USERS);
                    }
                });

                test('another data root’s parent, a whole drive included, keeps its permissions', async () => {
                    const { parent } = await programData();
                    const shared = join(dirname(parent), 'Shared');
                    await rename(parent, shared);
                    const root = parse(dir).root;
                    // Reads only, whatever the code under test does.
                    const exec = (file, args) => {
                        assert.match(args.at(-1), /Get-Acl/);
                        return realExec(file, args);
                    };
                    for (const folder of [shared, root]) {
                        const was = aclOf(folder);
                        await assert.rejects(
                            secureFolder(join(folder, 'GroceryPOS-none'), {
                                exec,
                                mkdir: async (path, options) => {
                                    if (path === folder)
                                        throw Object.assign(new Error(), {
                                            code: 'EEXIST',
                                        });
                                    return mkdir(path, options);
                                },
                            }),
                            /can be changed by|is owned by/,
                        );
                        assert.deepEqual(aclOf(folder), was);
                        assert.ok(!existsSync(join(folder, 'GroceryPOS-none')));
                    }
                });

                test('a new installation creates the parent secured', async () => {
                    const { parent } = await programData();
                    await rm(parent, { recursive: true });
                    assert.deepEqual(await secureParentOrWarn(parent), []);
                    const made = aclOf(parent);
                    assert.equal(made.Owner, 'S-1-5-32-544');
                    assert.ok(canRead(usersRights(parent)));
                    assert.ok(!canCreate(usersRights(parent)));
                    assert.deepEqual(await secureParentOrWarn(parent), []);
                    assert.deepEqual(aclOf(parent), made);
                });
            },
        );
    },
);
