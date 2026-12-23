// Portable backup policy tests (#363): no MongoDB needed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fsPromises, {
    mkdir,
    mkdtemp,
    readFile,
    readdir,
    rm,
    writeFile,
} from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { layout, releaseLayout } from '../runtime/layout.mjs';
import { classifyLinux, classifyWindows } from './removable.mjs';
import {
    ARCHIVE,
    BackupError,
    CA_ROOT_FILES,
    EXCLUDED,
    INCLUDED_FILES,
    RETENTION_DAYS,
    backupId,
    backupStatus,
    exportBackup,
    checkBackup,
    compatibility,
    emptyStatus,
    parseArgs,
    prune,
    requiredFreeBytes,
    selectForPruning,
    statusSummary,
    updateStatus,
} from './backup.mjs';
import {
    SESSION_COLLECTIONS,
    blockingLeases,
    describeLeaseTerminals,
    leaseTerminalCount,
    lossRefusals,
    parseArgs as parseRestoreArgs,
} from './restore.mjs';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-11-14T02:00:00Z');
const ago = (days) => new Date(now.getTime() - days * DAY).toISOString();

test('backup ids sort by time and name their kind', () => {
    const id = backupId('scheduled', now);
    assert.match(id, /^20261114T020000Z-scheduled-[0-9a-f]{6}$/);
    assert.ok(backupId('manual', new Date(now.getTime() + 1000)) > id);
    assert.throws(() => backupId('other'));
});

test('retention removes verified backups past 30 days but never the newest verified one', () => {
    const b = (id, days, verified = true) => ({
        backupId: id,
        createdAt: ago(days),
        verified,
    });
    assert.equal(RETENTION_DAYS, 30);
    assert.deepEqual(
        selectForPruning([b('a', 40), b('b', 31), b('c', 1)], now),
        ['a', 'b'],
    );
    // Only old backups: the newest verified one stays, however old.
    assert.deepEqual(selectForPruning([b('a', 90), b('b', 60)], now), ['a']);
    // An unverified newer backup does not count as the one to keep.
    assert.deepEqual(selectForPruning([b('a', 60), b('x', 1, false)], now), []);
    assert.deepEqual(selectForPruning([b('a', 29), b('b', 2)], now), []);
    assert.deepEqual(selectForPruning([], now), []);
});

test('free space needs the estimate plus a margin and the reserve', () => {
    assert.equal(requiredFreeBytes(0, 0), 0);
    assert.equal(requiredFreeBytes(1000, 1), 1100 + 1048576);
});

test('compatibility: same MongoDB major.minor, app no newer than the target', () => {
    // A backup made by the 7.0.48 releases restores on 7.0.50 (#717).
    const m = { schema: 1, versions: { mongodb: '7.0.48', app: '1.2.0' } };
    assert.deepEqual(compatibility(m, { mongodb: '7.0.50', app: '1.2.0' }), []);
    assert.deepEqual(compatibility(m, { mongodb: '7.0.50', app: '1.3.0' }), []);
    assert.match(
        compatibility(m, { mongodb: '8.0.1', app: '1.2.0' })[0],
        /MongoDB 7\.0\.48/,
    );
    assert.match(
        compatibility(m, { mongodb: '7.0.50', app: '1.1.9' })[0],
        /newer/,
    );
    assert.match(
        compatibility(
            { ...m, schema: 2 },
            { mongodb: '7.0.50', app: '1.2.0' },
        )[0],
        /format/,
    );
});

test('status summary flags an overdue backup and a due export reminder', () => {
    const s = emptyStatus();
    assert.deepEqual(
        [
            statusSummary(s, now).backupOverdue,
            statusSummary(s, now).exportReminderDue,
        ],
        [true, true],
    );
    const fresh = {
        ...s,
        lastVerifiedSuccess: { at: ago(1) },
        lastExport: { at: ago(6) },
    };
    assert.equal(statusSummary(fresh, now).backupOverdue, false);
    assert.equal(statusSummary(fresh, now).exportReminderDue, false);
    const stale = {
        ...s,
        lastVerifiedSuccess: { at: ago(2) },
        lastExport: { at: ago(7) },
    };
    assert.equal(statusSummary(stale, now).backupOverdue, true);
    assert.equal(statusSummary(stale, now).exportReminderDue, true);
});

test('backups carry the secrets a replacement PC needs and say what they leave out', () => {
    for (const file of [
        'mongo-keyfile',
        'mongo-root-password',
        'mongo-api-password',
        'jwt-secret',
    ])
        assert.ok(INCLUDED_FILES.includes(`secrets/${file}`), file);
    // Rotated on restore instead, so pre-restore sessions end.
    assert.ok(!INCLUDED_FILES.includes('secrets/cookie-secret'));
    assert.ok(INCLUDED_FILES.includes('state/install.json'));
    // #396: the Caddy root pair only, never the intermediate or site certs.
    assert.deepEqual(CA_ROOT_FILES, [
        'tls/data/caddy/pki/authorities/local/root.crt',
        'tls/data/caddy/pki/authorities/local/root.key',
    ]);
    const paths = layout('/pd');
    for (const rel of CA_ROOT_FILES)
        assert.ok(
            join('/pd', ...rel.split('/')).startsWith(paths.caddyRoot),
            rel,
        );
    for (const path of [
        'secrets/api.env',
        'secrets/cookie-secret',
        'tls/',
        'database/',
        'browser storage',
    ])
        assert.ok(
            EXCLUDED.some((e) => e.path === path && e.reason),
            path,
        );
    assert.deepEqual(SESSION_COLLECTIONS, [
        'refreshtokens',
        'stepups',
        'overridegrants',
    ]);
});

test('argument parsing is strict and paths are absolute', () => {
    const root = join(tmpdir(), 'x');
    assert.deepEqual(parseArgs(['status', '--data-root', root]), {
        command: 'status',
        dataRoot: root,
    });
    assert.throws(() => parseArgs(['status']), /--data-root is required/);
    assert.throws(
        () => parseArgs(['status', '--data-root', 'relative']),
        /absolute/,
    );
    assert.throws(() => parseArgs(['nope', '--data-root', root]), /Command/);
    assert.throws(() =>
        parseArgs(['status', '--data-root', root, '--data-root', root]),
    );
    assert.throws(() =>
        parseArgs(['prune', '--data-root', root, '--to', root]),
    );
    assert.throws(
        () =>
            parseArgs([
                'create',
                '--data-root',
                root,
                '--mongod',
                'm',
                '--tools',
                't',
                '--api',
                'a',
                '--kind',
                'pre-restore',
            ]),
        /kind/,
    );
    // No operator option bypasses the removable-only export rule.
    for (const flag of ['--test-allow-fixed-destination', '--allow-same-disk'])
        assert.throws(() =>
            parseArgs(['export', '--data-root', root, '--to', root, flag]),
        );
    assert.throws(
        () => parseRestoreArgs(['--data-root', root, '--from', root]),
        /--confirm is required/,
    );
});

test('restore refuses each kind of loss until it is accepted on its own', () => {
    const found = { openShifts: 1, activeLeases: 2, newerSales: 3 };
    assert.equal(lossRefusals(found, {}).length, 3);
    assert.equal(
        lossRefusals(found, { acceptOpenShifts: true, acceptNewerSales: true })
            .length,
        1,
    );
    assert.match(
        lossRefusals(found, {
            acceptOpenShifts: true,
            acceptNewerSales: true,
        })[0],
        /offline cash/,
    );
    assert.deepEqual(
        lossRefusals({ openShifts: 0, activeLeases: 0, newerSales: 0 }, {}),
        [],
    );
});

test('restore names the terminals whose leases block (#453)', () => {
    const [refusal] = lossRefusals(
        {
            openShifts: 0,
            activeLeases: 2,
            leaseTerminals: [
                { terminalId: 't-1', label: 'Till 1', cashier: 'ana' },
                { terminalId: 't-2', label: '', cashier: '' },
            ],
            newerSales: 0,
        },
        {},
    );
    assert.match(
        refusal,
        /^2 terminal\(s\) still hold offline cash leases: Till 1 \(terminal t-1, cashier ana\), terminal t-2;/,
    );
    // One PC with two cashiers' shifts is one terminal, listed twice.
    assert.equal(
        leaseTerminalCount([
            { terminalId: 'pc', label: 'Till 1', cashier: 'ana' },
            { terminalId: 'pc', label: 'Till 1', cashier: 'bo' },
        ]),
        1,
    );
    assert.equal(
        describeLeaseTerminals([{ terminalId: '', label: '', cashier: 'bo' }]),
        'terminal unknown, cashier bo',
    );
});

test('blockingLeases asks only for active, unexpired leases on OPEN shifts (#453)', async () => {
    let pipeline;
    const now = new Date('2026-11-23T00:00:00Z');
    const db = {
        collection: (name) => {
            assert.equal(name, 'offlineleases');
            return {
                aggregate: (p) => {
                    pipeline = p;
                    return {
                        toArray: async () => [
                            {
                                _id: { terminalId: 't-1', shift: 's' },
                                label: 'Till 1',
                                cashier: 'ana',
                            },
                        ],
                    };
                },
            };
        },
    };
    assert.deepEqual(await blockingLeases(db, now), [
        { terminalId: 't-1', label: 'Till 1', cashier: 'ana' },
    ]);
    assert.deepEqual(pipeline[0], {
        $match: { active: true, expiresAt: { $gt: now } },
    });
    // `$gt` skips a lease without expiresAt, and a plain $unwind (no
    // preserveNullAndEmptyArrays) drops one whose shift doc is missing.
    assert.deepEqual(pipeline[2], { $unwind: '$shiftDoc' });
    assert.deepEqual(pipeline[3], { $match: { 'shiftDoc.status': 'OPEN' } });
});

/** A fabricated (archive-only) verified backup for listing/pruning tests. */
async function fakeBackup(dir, id, createdAt, { verified = true } = {}) {
    const root = join(dir, id);
    await mkdir(root, { recursive: true });
    const archive = Buffer.from(`archive ${id}`);
    await writeFile(join(root, ARCHIVE), archive);
    const sha256 = createHash('sha256').update(archive).digest('hex');
    const manifest = {
        schema: 1,
        backupId: id,
        kind: id.split('-')[1],
        installationId: 'i',
        createdAt,
        files: [{ path: ARCHIVE, size: archive.length, sha256 }],
    };
    const text = JSON.stringify(manifest);
    await writeFile(join(root, 'manifest.json'), text);
    await writeFile(
        join(root, 'manifest.sha256'),
        createHash('sha256').update(text).digest('hex'),
    );
    if (verified)
        await writeFile(
            join(root, 'verification.json'),
            JSON.stringify({ ok: true, backupId: id, archiveSha256: sha256 }),
        );
    return root;
}

test('prune and status work from the files, never from directory names alone', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gpos-backup-'));
    try {
        const paths = layout(join(dir, 'root'));
        await mkdir(paths.dirs.state, { recursive: true });
        await mkdir(paths.dirs.backups, { recursive: true });
        await writeFile(
            paths.install,
            JSON.stringify({ schema: 1, installationId: 'i' }),
        );
        const old1 = '20250101T000000Z-scheduled-aaaaaa';
        const old2 = '20250102T000000Z-scheduled-bbbbbb';
        const recent = '20261113T000000Z-scheduled-cccccc';
        const unverified = '20261114T000000Z-manual-dddddd';
        await fakeBackup(paths.dirs.backups, old1, '2025-01-01T00:00:00Z');
        await fakeBackup(paths.dirs.backups, old2, '2025-01-02T00:00:00Z');
        await fakeBackup(paths.dirs.backups, recent, '2026-11-13T00:00:00Z');
        await fakeBackup(
            paths.dirs.backups,
            unverified,
            '2026-11-14T00:00:00Z',
            { verified: false },
        );
        // A directory merely named like a backup is not a verified one.
        await mkdir(join(paths.dirs.backups, '20261114T010000Z-manual-eeeeee'));
        await mkdir(
            join(
                paths.dirs.backups,
                '.incomplete-20261114T020000Z-manual-ffffff',
            ),
        );

        let status = await backupStatus({ dataRoot: paths.root });
        assert.deepEqual(
            status.backups.filter((b) => b.verified).map((b) => b.backupId),
            [old1, old2, recent],
        );
        assert.equal(
            status.lastVerifiedSuccess,
            null,
            'success comes from status.json only',
        );

        const removed = await prune({ dataRoot: paths.root });
        assert.deepEqual(removed, [old1, old2]);
        const left = await readdir(paths.dirs.backups);
        assert.ok(left.includes(recent) && left.includes(unverified));
        assert.ok(
            !left.some((n) => n.startsWith('.incomplete-')),
            'interrupted output cleaned',
        );

        // The only verified backup is kept even when it is past retention.
        await rm(join(paths.dirs.backups, recent), { recursive: true });
        await fakeBackup(paths.dirs.backups, old1, '2025-01-01T00:00:00Z');
        assert.deepEqual(await prune({ dataRoot: paths.root }), []);

        // Corruption is detected by checksum, not by presence.
        const dirOld = join(paths.dirs.backups, old1);
        await checkBackup(dirOld);
        await writeFile(join(dirOld, ARCHIVE), 'tampered!!!!!!!!!!!!!!!!!!!');
        await assert.rejects(
            checkBackup(dirOld),
            (e) => e instanceof BackupError && e.code === 'BACKUP_CORRUPT',
        );
        await writeFile(join(dirOld, 'extra'), 'x');
        await assert.rejects(
            checkBackup(dirOld),
            (e) => e.code === 'BACKUP_CORRUPT',
        );
        await assert.rejects(
            checkBackup(join(paths.dirs.backups, unverified)),
            (e) => e.code === 'BACKUP_UNVERIFIED',
        );
        status = await backupStatus({ dataRoot: paths.root });
        assert.equal(status.exportReminderDue, true);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the CLI refuses a root that is not an installation and exits with usage errors', () => {
    const cli = fileURLToPath(new URL('./backup.mjs', import.meta.url));
    let r = spawnSync(
        process.execPath,
        [cli, 'status', '--data-root', join(tmpdir(), 'gpos-none-363')],
        {
            encoding: 'utf8',
        },
    );
    assert.equal(r.status, 3);
    assert.match(r.stderr, /not a Grocery POS installation/);
    r = spawnSync(process.execPath, [cli], { encoding: 'utf8' });
    assert.equal(r.status, 2);
});

test('the release ships the pinned MongoDB Database Tools beside mongod', async () => {
    const components = JSON.parse(
        await readFile(new URL('../components.json', import.meta.url), 'utf8'),
    );
    assert.match(components.mongodbTools.version, /^100\.\d+\.\d+$/);
    assert.match(components.mongodbTools.sha256, /^[a-f0-9]{64}$/);
    assert.ok(
        components.mongodbTools.url.endsWith(
            `windows-x86_64-${components.mongodbTools.version}.zip`,
        ),
    );
    const release = releaseLayout('C:\\R');
    assert.ok(release.mongodump.endsWith('mongodump.exe'));
    assert.ok(release.mongorestore.endsWith('mongorestore.exe'));
    const ci = await readFile(
        new URL('../../../.github/workflows/ci.yml', import.meta.url),
        'utf8',
    );
    assert.match(ci, /pnpm test:single-pc-backup/);
    assert.match(ci, /\/usr\/bin\/mongodump/);
    // CI asserts the extracted tools are the pinned version.
    assert.match(ci, /mongodbTools\.version/);
});

test('exports go to removable media only, never the installation or system disk', () => {
    const usb = { driveType: 'Fixed', busType: 'USB', diskNumber: 1 };
    const root = { driveType: 'Fixed', busType: 'NVMe', diskNumber: 0 };
    // External USB disks often report a Fixed drive type; the bus decides.
    assert.deepEqual(classifyWindows(usb, root), {
        removable: true,
        reason: 'removable',
    });
    assert.equal(
        classifyWindows(
            { driveType: 'Removable', busType: 'SD', diskNumber: 2 },
            root,
        ).removable,
        true,
    );
    // A second internal disk, or a folder mount/subst onto one, is refused.
    assert.equal(
        classifyWindows(
            { driveType: 'Fixed', busType: 'SATA', diskNumber: 1 },
            root,
        ).reason,
        'fixed',
    );
    // subst/folder mounts resolve to the installation's own disk.
    assert.equal(
        classifyWindows({ ...usb, diskNumber: 0 }, root).reason,
        'same-disk',
    );
    assert.equal(
        classifyWindows({ ...usb, isBoot: true }, root).reason,
        'system-disk',
    );
    assert.equal(classifyWindows(undefined, root).reason, 'unknown');
    assert.equal(
        classifyLinux(
            { disk: '/sys/x/usb1/sdb', usb: true },
            { disk: '/sys/sda' },
        ).removable,
        true,
    );
    assert.equal(
        classifyLinux(
            { disk: '/sys/sdc', removableFlag: true },
            { disk: '/sys/sda' },
        ).removable,
        true,
    );
    assert.equal(
        classifyLinux({ disk: '/sys/sdb' }, { disk: '/sys/sda' }).reason,
        'fixed',
    );
    assert.equal(
        classifyLinux({ disk: '/sys/sda', usb: true }, { disk: '/sys/sda' })
            .reason,
        'same-disk',
    );
    assert.equal(classifyLinux(undefined, {}).reason, 'unknown');
});

test('an unreadable status file is kept aside and reported, never silently reset', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gpos-status-'));
    try {
        const paths = layout(join(dir, 'root'));
        await mkdir(paths.dirs.state, { recursive: true });
        await mkdir(paths.dirs.backups, { recursive: true });
        await writeFile(
            paths.install,
            JSON.stringify({ schema: 1, installationId: 'i' }),
        );
        await writeFile(paths.backupStatus, '{ not json');
        await assert.rejects(
            backupStatus({ dataRoot: paths.root }),
            /unreadable/,
        );
        // A command that records status keeps the damaged file beside.
        await assert.rejects(
            exportBackup({ dataRoot: paths.root, to: join(dir, 'none') }),
            (e) => e.code === 'NO_VERIFIED_BACKUP',
        );
        const names = await readdir(paths.dirs.backups);
        const kept = names.find((n) => n.startsWith('status.corrupt-'));
        assert.ok(kept, names.join());
        assert.equal(
            await readFile(join(paths.dirs.backups, kept), 'utf8'),
            '{ not json',
        );
        const status = await backupStatus({ dataRoot: paths.root });
        assert.ok(
            ['STATUS_CORRUPT', 'NO_VERIFIED_BACKUP'].includes(
                status.lastFailure.code,
            ),
        );
        assert.ok(status.consecutiveFailures >= 1);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

/** Runs `fn` with one node:fs/promises function replaced everywhere. */
async function withFs(name, fake, fn) {
    const real = fsPromises[name];
    fsPromises[name] = fake(real);
    syncBuiltinESMExports();
    try {
        return await fn();
    } finally {
        fsPromises[name] = real;
        syncBuiltinESMExports();
    }
}
const failure = (code) => Object.assign(new Error(code), { code });

async function emptyInstallation(dir) {
    const paths = layout(join(dir, 'root'));
    await mkdir(paths.dirs.state, { recursive: true });
    await mkdir(paths.dirs.backups, { recursive: true });
    await writeFile(
        paths.install,
        JSON.stringify({ schema: 1, installationId: 'i' }),
    );
    return paths;
}

test('a healthy status file that cannot be read now is kept, with its history (#719)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gpos-status-'));
    try {
        const paths = await emptyInstallation(dir);
        const healthy = JSON.stringify({
            ...emptyStatus(),
            lastVerifiedSuccess: { at: ago(0), backupId: 'b' },
            lastExport: { at: ago(3), backupId: 'a' },
        });
        await writeFile(paths.backupStatus, healthy);
        const attempt = (retry) =>
            updateStatus(paths, () => ({ lastAttempt: { at: ago(0) } }), retry);
        const refusing = (code, times) => (real) => {
            let left = times;
            return async (path, ...rest) => {
                if (path === paths.backupStatus && left-- > 0)
                    throw failure(code);
                return real(path, ...rest);
            };
        };
        for (const code of ['EPERM', 'EBUSY', 'EACCES', 'EIO']) {
            await withFs('readFile', refusing(code, Infinity), () =>
                assert.rejects(
                    attempt({ platform: 'win32', timeoutMs: 20 }),
                    new RegExp(`could not be read \\(${code}\\)`),
                ),
            );
            assert.deepEqual(await readdir(paths.dirs.backups), [
                basename(paths.backupStatus),
            ]);
            assert.equal(await readFile(paths.backupStatus, 'utf8'), healthy);
        }
        // Open elsewhere only for a moment: waited out.
        const next = await withFs('readFile', refusing('EBUSY', 3), () =>
            attempt({ platform: 'win32', intervalMs: 1 }),
        );
        assert.equal(next.lastVerifiedSuccess.backupId, 'b');
        assert.equal(next.lastExport.backupId, 'a');
        assert.equal(next.lastFailure, null);
        // Damaged content is still moved aside, also when it is valid JSON.
        await writeFile(paths.backupStatus, 'null');
        assert.equal((await attempt()).lastFailure.code, 'STATUS_CORRUPT');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('an old backup that cannot be deleted stays whole or becomes a leftover the next run removes (#719)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gpos-prune-'));
    try {
        const paths = await emptyInstallation(dir);
        const old1 = '20250101T000000Z-scheduled-aaaaaa';
        const old2 = '20250102T000000Z-scheduled-bbbbbb';
        const recent = '20261113T000000Z-scheduled-cccccc';
        await fakeBackup(paths.dirs.backups, old1, '2025-01-01T00:00:00Z');
        await fakeBackup(paths.dirs.backups, old2, '2025-01-02T00:00:00Z');
        await fakeBackup(paths.dirs.backups, recent, '2026-11-13T00:00:00Z');
        const lines = [];
        const run = () =>
            prune({ dataRoot: paths.root }, (line) => lines.push(line));

        // Not even moved: whole, reported, and the others still go.
        await withFs(
            'rename',
            (real) => async (from, to) => {
                if (from.endsWith(old1)) throw failure('EIO');
                return real(from, to);
            },
            () =>
                assert.rejects(
                    run(),
                    (e) =>
                        e.code === 'PRUNE_FAILED' && e.message.includes(old1),
                ),
        );
        await checkBackup(join(paths.dirs.backups, old1));
        assert.ok(!existsSync(join(paths.dirs.backups, old2)));

        // Moved but not deleted: no longer a backup, only a leftover.
        await withFs(
            'rm',
            (real) => async (path, options) => {
                if (String(path).includes('.incomplete-')) throw failure('EIO');
                return real(path, options);
            },
            async () => assert.deepEqual(await run(), [old1]),
        );
        assert.match(lines.at(-1), /could not be removed \(EIO\)/);
        const { backups } = await backupStatus({ dataRoot: paths.root });
        assert.deepEqual(
            backups.map((b) => b.backupId),
            [recent],
        );
        assert.ok(existsSync(join(paths.dirs.backups, `.incomplete-${old1}`)));

        assert.deepEqual(await run(), []);
        assert.deepEqual(await readdir(paths.dirs.backups), [recent]);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the export CLI refuses a fixed destination unless the test harness allows it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gpos-export-'));
    try {
        const paths = layout(join(dir, 'root'));
        await mkdir(paths.dirs.state, { recursive: true });
        await mkdir(paths.dirs.backups, { recursive: true });
        await writeFile(
            paths.install,
            JSON.stringify({ schema: 1, installationId: 'i' }),
        );
        await fakeBackup(
            paths.dirs.backups,
            '20261113T000000Z-scheduled-cccccc',
            '2026-11-13T00:00:00Z',
        );
        const to = join(dir, 'fixed');
        await mkdir(to);
        const cli = fileURLToPath(new URL('./backup.mjs', import.meta.url));
        const args = [cli, 'export', '--data-root', paths.root, '--to', to];
        const { GPOS_TEST_ALLOW_FIXED_DESTINATION: _, ...env } = process.env;
        let r = spawnSync(process.execPath, args, { encoding: 'utf8', env });
        assert.equal(r.status, 1);
        assert.match(
            r.stderr,
            /DESTINATION_(SAME_DISK|NOT_REMOVABLE|UNKNOWN_MEDIA)/,
        );
        assert.deepEqual(await readdir(to), []);
        r = spawnSync(
            process.execPath,
            [...args, '--test-allow-fixed-destination'],
            {
                encoding: 'utf8',
                env,
            },
        );
        assert.equal(r.status, 2, 'no bypass option');
        r = spawnSync(process.execPath, args, {
            encoding: 'utf8',
            env: { ...env, GPOS_TEST_ALLOW_FIXED_DESTINATION: '1' },
        });
        assert.equal(r.status, 0, r.stderr);
        assert.deepEqual(await readdir(to), [
            'GroceryPOS-backup-20261113T000000Z-scheduled-cccccc',
        ]);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('a fresh restore makes the root and secrets admin-only before copying secrets (#366)', async () => {
    const { secureFreshRoot, secureFolderSteps, aclProblems } =
        await import('./restore.mjs');
    const { symlink } = await import('node:fs/promises');
    const { writeFileSync } = await import('node:fs');
    assert.deepEqual(secureFolderSteps('C:\\r')[0], [
        'icacls',
        ['C:\\r', '/setowner', '*S-1-5-32-544'],
    ]);
    assert.ok(secureFolderSteps('C:\\r')[1][1].includes('/inheritance:r'));
    assert.deepEqual(
        aclProblems({ Owner: 'S-1-5-32-544', Sids: ['S-1-5-18'] }),
        [],
    );
    assert.deepEqual(
        aclProblems({ Owner: 'S-1-5-21-1-2-3-1001', Sids: ['S-1-1-0'] }),
        ['owned by S-1-5-21-1-2-3-1001', 'grants S-1-1-0'],
    );
    const ADMIN = { Owner: 'S-1-5-32-544', Sids: ['S-1-5-18', 'S-1-5-32-544'] };
    const USER = {
        Owner: 'S-1-5-21-1-2-3-1001',
        Sids: ['S-1-5-21-1-2-3-1001'],
    };
    const dir = await mkdtemp(join(tmpdir(), 'gpos-secure-'));
    let n = 0;
    // Recorded Windows answers: Get-Acl facts per path (default admin-only),
    // icacls succeeds; `onIcacls` lets a test act between the steps.
    // Replacing the parent's access list leaves `acl.tightened`, default SAFE.
    const SAFE = {
        ...ADMIN,
        Sids: [...ADMIN.Sids, 'S-1-5-32-545'],
        Rules: [
            {
                Sid: 'S-1-5-32-545',
                Allow: true,
                Rights: 0x1200a9,
                InheritOnly: false,
            },
        ],
    };
    const run = async ({
        prepare,
        acl = {},
        children = () => [],
        onIcacls,
    } = {}) => {
        const base = join(dir, `case-${n++}`);
        const parent = join(base, 'Valorthon');
        const paths = layout(join(parent, 'GroceryPOS'));
        await mkdir(base);
        await prepare?.({ base, parent, paths });
        const calls = [];
        const exec = (file, args) => {
            calls.push([file, ...args].join(' '));
            if (file === 'icacls') {
                onIcacls?.(args, paths);
                return '';
            }
            const command = args.at(-1);
            if (command.includes('SetAccessControl')) {
                acl = { ...acl, Valorthon: acl.tightened ?? SAFE };
                return '';
            }
            if (command.includes('Get-ChildItem'))
                return JSON.stringify({
                    Children: children(
                        calls.some((c) => c.includes('SetAccessControl')),
                    ).map(encoded),
                });
            const path = Object.keys(acl).find((k) =>
                args.at(-1).replaceAll('\\', '/').includes(`/${k}'`),
            );
            return JSON.stringify(path ? acl[path] : ADMIN);
        };
        try {
            await secureFreshRoot(paths, { platform: 'win32', exec });
            return { calls, paths, parent, ok: true };
        } catch (error) {
            return { calls, paths, parent, error };
        }
    };
    try {
        // Parent and root absent: both created; parent, root and secrets
        // each get owner + inheritance removed, then are checked.
        const good = await run();
        assert.ok(good.ok, good.error?.message);
        for (const path of [
            good.parent,
            good.paths.root,
            good.paths.dirs.secrets,
        ])
            assert.ok(
                good.calls.includes(`icacls ${path} /setowner *S-1-5-32-544`),
                path,
            );
        assert.equal(
            good.calls.filter((c) => c.includes('/inheritance:r')).length,
            2, // the root and secrets; the parent stays readable
        );
        const { parentAclStep } = await import('./acl.mjs');
        const tightened = parentAclStep(good.parent).flat().join(' ');
        assert.ok(good.calls.includes(tightened));
        assert.match(tightened, /D:P\(A;OICI;FA;;;SY\)\(A;OICI;FA;;;BA\)/);

        // An existing parent owned by a standard user: refused, nothing made.
        const ownedParent = await run({
            prepare: ({ parent }) => mkdir(parent),
            acl: {},
        });
        assert.ok(ownedParent.ok); // admin-owned parent is fine
        const hostileParent = await run({
            prepare: async ({ parent }) => {
                await mkdir(parent);
            },
            acl: { Valorthon: USER },
        });
        assert.match(
            hostileParent.error.message,
            /Valorthon already exists and is owned by S-1-5-21.*delete it if nothing in it is worth keeping/,
        );
        const changed = (r) =>
            r.calls.some(
                (c) => c.startsWith('icacls') || c.includes('SetAccessControl'),
            );
        assert.ok(!existsSync(hostileParent.paths.root));
        assert.ok(!changed(hostileParent));

        // An earlier installation's parent (#726): admin-owned, with
        // ProgramData's rights for Users. Tightened, never re-owned.
        const PROGRAM_DATA = {
            ...ADMIN,
            Rules: [
                {
                    Sid: 'S-1-5-32-545',
                    Allow: true,
                    Rights: 0x116,
                    InheritOnly: false,
                },
            ],
        };
        const earlier = await run({
            prepare: ({ parent }) => mkdir(parent),
            acl: { Valorthon: PROGRAM_DATA },
            children: () => [
                {
                    Name: 'GroceryPOS-Handover',
                    Link: false,
                    Owner: 'S-1-5-32-544',
                },
            ],
        });
        assert.ok(earlier.ok, earlier.error?.message);
        assert.ok(
            earlier.calls.includes(
                parentAclStep(earlier.parent).flat().join(' '),
            ),
        );
        assert.ok(
            !earlier.calls.some((c) =>
                c.startsWith(`icacls ${earlier.parent} `),
            ),
        );

        // What a user prepared in it while it was open: refused, unchanged.
        for (const [child, message] of [
            [
                { Name: 'GroceryPOS', Link: false, Owner: USER.Owner },
                /GroceryPOS already exists and is owned by S-1-5-21/,
            ],
            [
                { Name: 'x', Link: true, Owner: 'S-1-5-32-544' },
                /x is a link or junction/,
            ],
            [
                { Name: 'x', Link: false, Owner: null },
                /x already exists and is owned by unknown/,
            ],
        ]) {
            const planted = await run({
                prepare: ({ parent }) => mkdir(parent),
                acl: { Valorthon: PROGRAM_DATA },
                children: () => [child],
            });
            assert.match(planted.error.message, message);
            assert.ok(!existsSync(planted.paths.root));
            assert.ok(!changed(planted));
            // Planted between the check and the tightening: seen after it.
            const late = await run({
                prepare: ({ parent }) => mkdir(parent),
                acl: { Valorthon: PROGRAM_DATA },
                children: (after) => (after ? [child] : []),
            });
            assert.match(late.error.message, message);
            assert.ok(!existsSync(late.paths.root));
        }

        // A grant that survives tightening: refused, naming who and what.
        const unsafeParent = await run({
            prepare: ({ parent }) => mkdir(parent),
            acl: {
                Valorthon: {
                    ...ADMIN,
                    Rules: [
                        {
                            Sid: 'S-1-1-0',
                            Allow: true,
                            Rights: 0x40,
                            InheritOnly: false,
                        },
                    ],
                },
                get tightened() {
                    return this.Valorthon;
                },
            },
        });
        assert.match(
            unsafeParent.error.message,
            /Valorthon can be changed by Everyone \(S-1-1-0\), not only by administrators/,
        );
        assert.ok(!existsSync(unsafeParent.paths.root));
        const inheritedMutation = await run({
            prepare: ({ parent }) => mkdir(parent),
            acl: {
                Valorthon: {
                    ...ADMIN,
                    Rules: [
                        {
                            Sid: 'S-1-5-32-545',
                            Allow: true,
                            Rights: 0x1f01ff,
                            InheritOnly: true,
                        },
                    ],
                },
            },
        });
        assert.ok(inheritedMutation.ok, inheritedMutation.error?.message);
        assert.ok(changed(inheritedMutation));
        const creatorOwner = await run({
            prepare: ({ parent }) => mkdir(parent),
            acl: {
                Valorthon: {
                    ...ADMIN,
                    Rules: [
                        {
                            Sid: 'S-1-3-0',
                            Allow: true,
                            Rights: 0x1f01ff,
                            InheritOnly: true,
                        },
                    ],
                },
            },
        });
        assert.ok(creatorOwner.ok, creatorOwner.error?.message);
        const readableParent = await run({
            prepare: ({ parent }) => mkdir(parent),
            acl: {
                Valorthon: {
                    ...ADMIN,
                    Sids: [...ADMIN.Sids, 'S-1-5-32-545'],
                    Rules: [
                        {
                            Sid: 'S-1-5-32-545',
                            Allow: true,
                            Rights: 0x1200a9,
                            InheritOnly: false,
                        },
                    ],
                },
            },
        });
        assert.ok(readableParent.ok, readableParent.error?.message);
        assert.ok(
            !readableParent.calls.some((c) => c.includes('SetAccessControl')),
            'an already secured parent is left as it is',
        );

        // A pre-created root owned by a standard user: refused, untouched.
        const hostileRoot = await run({
            prepare: ({ paths }) => mkdir(paths.root, { recursive: true }),
            acl: { GroceryPOS: USER },
        });
        assert.match(
            hostileRoot.error.message,
            /already exists and is owned by/,
        );
        assert.ok(
            !hostileRoot.calls.some((c) =>
                c.startsWith(`icacls ${hostileRoot.paths.root} `),
            ),
        );

        // The root is a junction/link to another folder: refused.
        const junction = await run({
            prepare: async ({ base, parent, paths }) => {
                await mkdir(parent);
                await mkdir(join(base, 'elsewhere'));
                await symlink(join(base, 'elsewhere'), paths.root, 'junction');
            },
        });
        assert.match(junction.error.message, /link or junction/);
        assert.ok(
            !existsSync(join(dir, `case-${n - 1}`, 'elsewhere', 'secrets')),
        );

        // A secrets link planted inside an existing empty-looking root.
        const plantedSecrets = await run({
            prepare: async ({ base, paths }) => {
                await mkdir(paths.root, { recursive: true });
                await mkdir(join(base, 'loot'));
                await symlink(
                    join(base, 'loot'),
                    paths.dirs.secrets,
                    'junction',
                );
            },
        });
        assert.match(plantedSecrets.error.message, /link or junction/);

        // Something appears in the root while it is being secured.
        const raced = await run({
            onIcacls: (args, paths) => {
                if (args[0] === paths.dirs.secrets && args[1] === '/setowner')
                    writeFileSync(join(paths.root, 'planted'), 'x');
            },
        });
        assert.match(raced.error.message, /unexpected entries \(planted\)/);

        // A grant that survives restriction: refused before any secret.
        const leaky = await run({
            acl: { secrets: { Owner: 'S-1-5-32-544', Sids: ['S-1-5-32-545'] } },
        });
        assert.match(
            leaky.error.message,
            /not admin-only \(grants S-1-5-32-545\)/,
        );
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('export verification reserves one work folder and never removes another run (#366)', async () => {
    const { reserveVerifyWork } = await import('./backup.mjs');
    const dir = await mkdtemp(join(tmpdir(), 'gpos-verify-left-'));
    const work = join(dir, 'Valorthon', 'GroceryPOS-Verify');
    try {
        await reserveVerifyWork(work);
        // Even an empty live run is exclusive: a second run cannot remove it.
        await assert.rejects(reserveVerifyWork(work), /Restart the PC/);
        assert.ok(existsSync(work));
        // No scratch metadata is read and no mongod shutdown is attempted.
        const scratch = join(work, '.verify-live');
        await mkdir(scratch);
        await writeFile(join(scratch, 'port'), 'untrusted metadata');
        await assert.rejects(
            reserveVerifyWork(work),
            /Do not delete it while a check is running/,
        );
        assert.equal(
            await readFile(join(scratch, 'port'), 'utf8'),
            'untrusted metadata',
        );
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('a raced parent is inspected before any ACL operation (#366)', async () => {
    const { secureParent } = await import('./acl.mjs');
    const dir = await mkdtemp(join(tmpdir(), 'gpos-parent-race-'));
    const parent = join(dir, 'Valorthon');
    const calls = [];
    try {
        await assert.rejects(
            secureParent(parent, {
                platform: 'win32',
                mkdir: async (path) => {
                    await mkdir(path);
                    throw Object.assign(new Error('raced'), { code: 'EEXIST' });
                },
                exec: (file) => {
                    calls.push(file);
                    return JSON.stringify({
                        Owner: 'S-1-5-21-hostile',
                        Sids: [],
                    });
                },
            }),
            /owned by S-1-5-21-hostile/,
        );
        assert.deepEqual(calls, ['powershell.exe']);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

// As the children query prints them (#726).
const encoded = (child) => ({
    ...child,
    Name: Buffer.from(child.Name).toString('base64'),
});

test('only our own vendor folder is tightened: another open parent, a volume root included, is refused as it is (#726)', async () => {
    const { secureFolder } = await import('./acl.mjs');
    const dir = await mkdtemp(join(tmpdir(), 'gpos-parent-other-'));
    try {
        const shared = join(dir, 'Shared');
        await mkdir(shared);
        for (const parent of [shared, parse(dir).root]) {
            const calls = [];
            const made = [];
            const ctx = {
                platform: 'win32',
                mkdir: async (path) => {
                    if (path !== parent) made.push(path);
                    throw Object.assign(new Error('there'), { code: 'EEXIST' });
                },
                exec: (file, args) => {
                    calls.push([file, ...args].join(' '));
                    return JSON.stringify({
                        Owner: 'S-1-5-32-544',
                        Sids: ['S-1-5-11'],
                        Rules: [
                            {
                                Sid: 'S-1-5-11',
                                Allow: true,
                                Rights: 0x4,
                                InheritOnly: false,
                            },
                        ],
                    });
                },
            };
            await assert.rejects(
                secureFolder(join(parent, 'GroceryPOS'), ctx),
                /can be changed by Authenticated Users \(S-1-5-11\)/,
            );
            assert.deepEqual(made, []);
            assert.ok(calls.every((c) => c.includes('Get-Acl')));
            assert.ok(calls.every((c) => !c.includes('SetAccessControl')));
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('a parent swapped for a junction while the folder is created is refused before anything is written (#726)', async () => {
    const { secureFreshRoot } = await import('./restore.mjs');
    const { symlink, rename } = await import('node:fs/promises');
    const dir = await mkdtemp(join(tmpdir(), 'gpos-parent-swap-'));
    try {
        for (const existed of [true, false]) {
            const parent = join(dir, `case-${existed}`, 'Valorthon');
            await mkdir(existed ? parent : join(parent, '..'), {
                recursive: true,
            });
            const loot = join(dir, `loot-${existed}`);
            await mkdir(loot);
            const paths = layout(join(parent, 'GroceryPOS'));
            const calls = [];
            await assert.rejects(
                secureFreshRoot(paths, {
                    platform: 'win32',
                    mkdir: async (path, options) => {
                        // A handle opened earlier turns the still empty
                        // parent into a junction at the last moment.
                        if (path === paths.root) {
                            await rename(parent, `${parent}-was`);
                            await symlink(loot, parent, 'junction');
                        }
                        return mkdir(path, options);
                    },
                    exec: (file, args) => {
                        calls.push([file, ...args].join(' '));
                        return args.at(-1).includes('Get-ChildItem')
                            ? '{"Children":[]}'
                            : JSON.stringify({
                                  Owner: 'S-1-5-32-544',
                                  Sids: [],
                                  Rules: [],
                              });
                    },
                }),
                /Valorthon is a link or junction/,
            );
            // Only the empty folder: no secrets folder, no permissions set.
            assert.deepEqual(await readdir(loot), ['GroceryPOS']);
            assert.deepEqual(await readdir(join(loot, 'GroceryPOS')), []);
            assert.ok(
                !calls.some((c) => c.startsWith(`icacls ${paths.root} `)),
            );
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('a permission check that fails, times out or answers oddly refuses the restore and says what to do (#726)', async () => {
    const { secureParent } = await import('./acl.mjs');
    const dir = await mkdtemp(join(tmpdir(), 'gpos-probe-'));
    const parent = join(dir, 'Valorthon');
    const facts = JSON.stringify({
        Owner: 'S-1-5-32-544',
        Sids: ['S-1-5-32-545'],
    });
    const failing = (code) => () => {
        throw Object.assign(new Error('Command failed: secret'), { code });
    };
    try {
        await mkdir(parent);
        for (const [when, answer, reason] of [
            ['Get-ChildItem', failing('ETIMEDOUT'), 'read \\(ETIMEDOUT'],
            ['Get-ChildItem', () => '', 'read \\(SyntaxError'],
            ['Get-ChildItem', () => '{}', 'read \\(unexpected answer'],
            [
                'Get-ChildItem',
                () => '{"Children":{"Name":"eA==","Owner":"S-1-5-18"}}',
                'read \\(unexpected answer',
            ],
            ['$rules', () => '{"Owner":null}', 'read \\(unexpected answer'],
            ['SetAccessControl', failing(undefined), 'changed \\(Error'],
        ]) {
            await assert.rejects(
                secureParent(parent, {
                    platform: 'win32',
                    exec: (file, args) => {
                        const command = args.at(-1);
                        if (command.includes(when)) return answer();
                        return command.includes('Get-ChildItem')
                            ? '{"Children":[]}'
                            : facts;
                    },
                }),
                (error) => {
                    assert.equal(error.name, 'RefusedError');
                    assert.match(
                        error.message,
                        new RegExp(`Valorthon could not be ${reason}`),
                    );
                    assert.match(error.message, /run the same command again/);
                    assert.doesNotMatch(error.message, /secret/);
                    return true;
                },
            );
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the installer creates or tightens the parent, and only warns about the rest (#726)', async () => {
    const { secureParentOrWarn, parentAclStep } = await import('./acl.mjs');
    const { symlink } = await import('node:fs/promises');
    const dir = await mkdtemp(join(tmpdir(), 'gpos-parent-warn-'));
    const admin = 'S-1-5-32-544';
    const open = [
        {
            Sid: 'S-1-5-32-545',
            Allow: true,
            Rights: 0x116,
            InheritOnly: false,
        },
    ];
    let n = 0;
    const run = async ({
        prepare = (parent) => mkdir(parent),
        owner = admin,
        rules = open,
        children = [],
        fail,
    } = {}) => {
        const parent = join(dir, `case-${n++}`, 'Valorthon');
        await mkdir(join(parent, '..'));
        await prepare(parent);
        const calls = [];
        const exec = (file, args) => {
            const call = [file, ...args].join(' ');
            calls.push(call);
            if (fail?.(call)) throw new Error(`Command failed: ${call}`);
            if (call.includes('SetAccessControl')) rules = [];
            if (call.includes('Get-ChildItem'))
                return JSON.stringify({ Children: children.map(encoded) });
            return JSON.stringify({ Owner: owner, Sids: [], Rules: rules });
        };
        const warnings = await secureParentOrWarn(parent, {
            platform: 'win32',
            exec,
        });
        const step = parentAclStep(parent).flat().join(' ');
        return {
            parent,
            warnings,
            tightened: calls.includes(step),
            owned: calls.some((c) => c.includes('/setowner')),
        };
    };
    try {
        const made = await run({ prepare: () => {} });
        assert.ok(existsSync(made.parent));
        assert.deepEqual(
            [made.warnings, made.tightened, made.owned],
            [[], true, true],
        );
        const earlier = await run();
        assert.deepEqual(
            [earlier.warnings, earlier.tightened, earlier.owned],
            [[], true, false],
        );
        const again = await run({ rules: [] });
        assert.deepEqual([again.warnings, again.tightened], [[], false]);

        // Tightened all the same; what somebody else owns is named.
        const planted = await run({
            children: [
                { Name: 'x', Link: false, Owner: 'S-1-5-21-1' },
                { Name: 'GroceryPOS', Link: false, Owner: admin },
            ],
        });
        assert.ok(planted.tightened);
        assert.equal(planted.warnings.length, 1);
        assert.match(planted.warnings[0], /x already exists and is owned by/);
        assert.match(planted.warnings[0], /Delete nothing; ask your vendor/);

        // Left alone: another owner (TrustedInstaller and an administrator's
        // own SID included), a link, and a failing tool.
        for (const owner of [
            'S-1-5-21-1-2-3-1001',
            'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464',
        ]) {
            const foreign = await run({ owner });
            assert.ok(!foreign.tightened && !foreign.owned);
            assert.ok(foreign.warnings[0].includes(`owned by ${owner}`));
        }
        const link = await run({
            prepare: async (parent) => {
                await mkdir(`${parent}-target`);
                await symlink(`${parent}-target`, parent, 'junction');
            },
        });
        assert.ok(!link.tightened);
        assert.match(link.warnings[0], /is a link or junction/);
        const failing = await run({
            fail: (call) => call.includes('SetAccessControl'),
        });
        assert.equal(failing.warnings.length, 1);
        assert.match(
            failing.warnings[0],
            /was not secured: .* could not be changed \(Error\)/,
        );
        // Never "left as it is" once the permissions were replaced.
        let replaced = false;
        const late = await run({
            fail: (call) => {
                if (call.includes('SetAccessControl')) {
                    replaced = true;
                    return false;
                }
                return replaced && call.includes('Get-ChildItem');
            },
        });
        assert.match(
            late.warnings[0],
            /were replaced, but not everything could be checked/,
        );
        for (const { warnings } of [planted, link, failing, late])
            for (const w of warnings) {
                assert.doesNotMatch(w, /left as it is/);
                assert.match(w, /Delete nothing; ask your vendor\.$/);
            }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
