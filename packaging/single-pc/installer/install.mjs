// Single-PC installer, repair and uninstall (#362). Run by Install.ps1 with
// the bundle's own node.exe, elevated:
//
//   node install.mjs install   --bundle <dir> --admin-username <name>
//                              [--store-timezone <IANA>] [--backup-time HH:MM]
//                              [--lan-ip <IPv4>|none]
//   node install.mjs repair    --bundle <dir> [--backup-time HH:MM]
//                              [--lan-ip <IPv4>|none]
//   node install.mjs uninstall [--remove-ca-trust]
//   node install.mjs handover-done
//
// Exit codes: 0 done, 1 failed (the printed command resumes: repair once an
// install has registered services), 2 usage, 3 refused (nothing changed).
// Every run writes state\installer-<UTC time>.log in the data root (#412). Every stage is idempotent and journaled in the data
// root's state\installer.json; replaceable binaries live under
// %ProgramFiles%, everything persistent under %ProgramData% (README.md).
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { X509Certificate } from 'node:crypto';
import {
    cp,
    mkdir,
    readFile,
    readdir,
    rmdir,
    stat,
    statfs,
    writeFile,
} from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import { connect as netConnect } from 'node:net';
import { release as osRelease } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tailFile } from '../diagnostics/diagnose.mjs';
import {
    AVX_PROBE_COMMAND,
    boundedWait,
    parseAvxProbe,
} from '../proof/policy.mjs';
import {
    acquireLock,
    provision,
    releaseLock,
    removeLockLeftovers,
} from '../runtime/provision.mjs';
import { renameBusy, retryBusy, rmBusy } from '../runtime/retry.mjs';
import {
    APP_DATABASE,
    LAN_SERVICE,
    LOOPBACK,
    PORTS,
    SERVICES,
    lanOrigin,
    layout,
    parseLanIp,
    releaseLayout,
    serviceDefinitions,
} from '../runtime/layout.mjs';
import {
    connectRoot,
    mongoDriver,
    readRootPassword,
} from '../backup/backup.mjs';
import {
    assertAdminOnly,
    assertOnly,
    preparedFolders,
    secureFolder,
    secureHandover,
    secureParentOrWarn,
} from '../backup/acl.mjs';
import { sha256, verifyTree } from './bundle.mjs';
import { readStoredLanIp } from './terminal.mjs';
import {
    blockingLeases,
    leaseRefusal,
    leaseTerminalCount,
} from '../backup/restore.mjs';
import {
    DEFAULT_BACKUP_TIME,
    HANDOVER_FILE,
    HANDOVER_NOTE,
    INSTALLER_STATE_SCHEMA,
    PRODUCT,
    TASKS,
    aclSteps,
    backupTaskXml,
    caddyRootCertificate,
    evaluatePreflight,
    firewallSteps,
    timeServerSteps,
    locations,
    parseTime,
    reminderTaskXml,
    logRotationTaskXml,
    checkShortcutSpec,
    terminalPackageShortcutSpec,
    helpShortcutSpec,
    installerLogName,
    resumeCommand,
    allShortcuts,
    serviceSteps,
    backupShortcutSpec,
    releasesToPrune,
    shortcutSpec,
    stopOrder,
    trustSteps,
    uninstallSteps,
    untrustReplacedSteps,
    renewCaShortcutSpec,
    untrustSteps,
} from './plan.mjs';
import {
    REJOIN_NOTICE,
    ensureConstrainedRoot,
    replacedThumbprints,
} from './root-ca.mjs';

export const EXIT = { OK: 0, FAILED: 1, USAGE: 2, REFUSED: 3 };
export const MODES = Object.freeze([
    'install',
    'repair',
    'uninstall',
    'handover-done',
]);

export class RefusedError extends Error {
    constructor(message) {
        super(message);
        this.name = 'RefusedError';
    }
}

export function parseArgs(argv) {
    const [mode, ...args] = argv;
    if (!MODES.includes(mode)) {
        throw new Error(`The first argument is one of: ${MODES.join(', ')}.`);
    }
    const allowed = {
        install: [
            'bundle',
            'manifest',
            'manifest-sha256',
            'admin-username',
            'store-timezone',
            'backup-time',
            'lan-ip',
        ],
        repair: [
            'bundle',
            'manifest',
            'manifest-sha256',
            'backup-time',
            'lan-ip',
        ],
        uninstall: ['remove-ca-trust'],
        'handover-done': [],
    }[mode];
    const flags = new Set(['remove-ca-trust']);
    const out = { mode };
    for (let i = 0; i < args.length; i++) {
        const name = args[i].startsWith('--') ? args[i].slice(2) : '';
        if (!allowed.includes(name)) {
            throw new Error(`Unknown option ${args[i]} for ${mode}.`);
        }
        const key = name.replace(/-(\w)/g, (_, c) => c.toUpperCase());
        if (Object.hasOwn(out, key)) throw new Error(`--${name} given twice.`);
        if (flags.has(name)) {
            out[key] = true;
            continue;
        }
        const value = args[++i];
        if (value === undefined || value.startsWith('--')) {
            throw new Error(`--${name} needs a value.`);
        }
        out[key] = value;
    }
    if (mode === 'install' || mode === 'repair') {
        for (const name of ['bundle', 'manifest', 'manifestSha256']) {
            if (!out[name])
                throw new Error(
                    `--${name.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())} is required.`,
                );
        }
        if (!/^[0-9a-f]{64}$/i.test(out.manifestSha256)) {
            throw new Error('--manifest-sha256 must be a SHA-256 hash.');
        }
    }

    if (out.backupTime !== undefined)
        out.backupTime = parseTime(out.backupTime);
    // `none` turns LAN terminals off; absent keeps the current setting.
    if (out.lanIp !== undefined) out.lanIp = parseLanIp(out.lanIp);
    if (
        out.adminUsername !== undefined &&
        !/^\S{1,64}$/.test(out.adminUsername)
    ) {
        throw new Error('--admin-username must be one word.');
    }
    return out;
}

// ------------------------------------------------------------ bundle

/** Reads the bundle manifest and verifies every release file. */
/**
 * The manifest is never read from the (possibly user-writable) bundle
 * folder: Install.ps1 passes its own copy in the admin-only run folder and
 * the SHA-256 the vendor recorded, and this re-checks that pin. Every
 * release file is then verified against it here and again at the
 * destination after copying (`placeRelease`).
 */
export async function readBundle(
    bundleDir,
    { manifest: manifestPath, manifestSha256 },
) {
    const dir = resolve(bundleDir);
    const bytes = await readFile(manifestPath).catch(() => {
        throw new RefusedError('The verified bundle manifest is missing.');
    });
    if (sha256(bytes) !== String(manifestSha256).toLowerCase()) {
        throw new RefusedError(
            'The bundle manifest does not match the SHA-256 the vendor recorded.',
        );
    }
    const manifest = JSON.parse(bytes.toString('utf8'));
    if (!/^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/.test(manifest.version ?? '')) {
        throw new RefusedError('The bundle manifest has no valid version.');
    }
    const problems = await verifyTree(
        join(dir, 'release'),
        manifest.files,
        'release/',
    );
    if (problems.length) {
        throw new RefusedError(
            `The bundle is damaged or modified (${problems.slice(0, 5).join('; ')}). Rebuild or recopy it.`,
        );
    }
    const releaseBytes = Object.keys(manifest.files).length
        ? await sizeOf(join(dir, 'release'))
        : 0;
    return {
        dir,
        manifest,
        releaseBytes,
        manifestSha256: String(manifestSha256).toLowerCase(),
    };
}

async function sizeOf(dir) {
    let total = 0;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        total += entry.isDirectory()
            ? await sizeOf(full)
            : (await stat(full)).size;
    }
    return total;
}

/**
 * Puts the verified release at releases\<version>. A complete, unchanged
 * copy is kept; a damaged one is moved aside and replaced; a copy is made
 * beside it first and renamed, so an interruption never leaves a partial
 * release under the real name.
 */
export async function placeRelease(bundle, releasesDir, log, now = new Date()) {
    const target = join(releasesDir, bundle.manifest.version);
    const files = bundle.manifest.files;
    if (await exists(target)) {
        const problems = await verifyTree(target, files, 'release/');
        if (!problems.length) {
            log(`release: ${bundle.manifest.version} already in place`);
            return target;
        }
        // An installed release re-registered by a rollback (#364) has no
        // source to copy from: refuse and leave it exactly where it is.
        if (bundle.installed) {
            throw new RefusedError(
                `The installed release ${bundle.manifest.version} no longer matches its recorded manifest (${problems.slice(0, 3).join('; ')}); it was left in place.`,
            );
        }
        const aside = `${target}.damaged-${now.getTime()}`;
        log(
            `release: existing copy differs (${problems.length} files); moving it aside`,
        );
        await renameBusy(target, aside);
    }
    const partial = `${target}.partial`;
    await rmBusy(partial, { recursive: true, force: true });
    await mkdir(releasesDir, { recursive: true });
    await cp(join(bundle.dir, 'release'), partial, { recursive: true });
    const problems = await verifyTree(partial, files, 'release/');
    if (problems.length) {
        await rmBusy(partial, { recursive: true, force: true });
        throw new RefusedError(
            `The release changed while it was copied (${problems[0]}); nothing was installed.`,
        );
    }
    await renameBusy(partial, target);
    log(`release: ${bundle.manifest.version} installed`);
    return target;
}

async function exists(path) {
    return Boolean(await stat(path).catch(() => undefined));
}

// ------------------------------------------------------------ state

/** absent/empty → 'new'; our install.json → 'ours'; anything else 'foreign'. */
export async function classifyDataRoot(root) {
    const entries = await readdir(root).catch((error) => {
        if (error.code === 'ENOENT') return [];
        throw error;
    });
    if (entries.length === 0) return 'new';
    return (await exists(layout(root).install)) ? 'ours' : 'foreign';
}

function statePath(paths) {
    return join(paths.dirs.state, 'installer.json');
}

async function readState(paths) {
    return JSON.parse(
        await readFile(statePath(paths), 'utf8').catch(() => 'null'),
    );
}

async function writeState(paths, state) {
    const path = statePath(paths);
    await writeFile(`${path}.tmp`, JSON.stringify(state, null, 2) + '\n', {
        mode: 0o600,
    });
    await renameBusy(`${path}.tmp`, path);
}

/** state\releases\<version>.json: a placed release's verified manifest. */
export function releaseRecordPath(paths, version) {
    return join(paths.dirs.state, 'releases', `${version}.json`);
}

async function writeReleaseRecord(paths, bundle) {
    const path = releaseRecordPath(paths, bundle.manifest.version);
    await mkdir(dirname(path), { recursive: true });
    const record = {
        version: bundle.manifest.version,
        manifestSha256: bundle.manifestSha256 ?? null,
        data: bundle.manifest.data ?? null,
        files: Object.fromEntries(
            Object.entries(bundle.manifest.files).filter(([f]) =>
                f.startsWith('release/'),
            ),
        ),
    };
    await writeFile(`${path}.tmp`, JSON.stringify(record) + '\n', {
        mode: 0o600,
    });
    await renameBusy(`${path}.tmp`, path);
}

/** The recorded manifest of an installed release, or undefined. */
export async function readReleaseRecord(paths, version) {
    try {
        return JSON.parse(
            await readFile(releaseRecordPath(paths, version), 'utf8'),
        );
    } catch {
        return undefined;
    }
}

// ------------------------------------------------------------ steps

/** Runs plan steps through the context (exec/copy/write/remove/stop). */
export async function runSteps(steps, ctx) {
    for (const step of steps) {
        if (step.kind === 'exec') {
            const { code } = await ctx.exec(step.file, step.args);
            if (code !== 0 && !step.allowFailure) {
                throw new Error(
                    `${step.file} ${step.args[0] ?? ''} failed (exit ${code}).`,
                );
            }
        } else if (step.kind === 'copy') {
            // The program of a service that just stopped may still be open.
            await retryBusy(() => cp(step.from, step.to));
        } else if (step.kind === 'write') {
            await mkdir(dirname(step.path), { recursive: true });
            await writeFile(step.path, step.text);
        } else if (step.kind === 'remove') {
            await rmBusy(step.path, { force: true });
        } else if (step.kind === 'stop') {
            await ctx.stopService(step.name);
        } else if (step.kind === 'gone') {
            // `sc delete` only marks the service; re-registering before the
            // SCM removes it fails with 1072 (marked for deletion).
            await ctx.waitServiceGone(step.name);
        } else {
            throw new Error(`Unknown step ${step.kind}.`);
        }
    }
}

/** Task Scheduler XML must be UTF-16 (LE, with BOM) to match its header. */
export function utf16(text) {
    return Buffer.concat([
        Buffer.from([0xff, 0xfe]),
        Buffer.from(text, 'utf16le'),
    ]);
}

function handoverNote(username) {
    return [
        `${PRODUCT}: first administrator`,
        '',
        `Username: ${username}`,
        `Temporary password: in ${HANDOVER_FILE} in this folder.`,
        '',
        'Give both to the store owner in person. At the first login Grocery POS',
        'asks for a new password; the temporary one stops working after that.',
        'Only administrators of this PC can open this folder.',
        '',
        'After the owner has logged in and changed the password, delete this',
        'folder by running, as an administrator, from the installation bundle:',
        '    Install.ps1 -Mode handover-done',
        '',
    ].join('\r\n');
}

/** What install/repair print after the LAN address changed (#621), with
 *  the certificate authority replaced in the same run too, as one notice. */
export function lanChangedNotice(origin, { caReplaced = false } = {}) {
    const what = caReplaced
        ? `The local certificate authority was replaced and the LAN address changed to ${origin}.`
        : `The LAN address changed to ${origin}.`;
    return `${what} Rejoin every terminal: make a new terminal package ("Make terminal package"), copy it over the old package folder on each terminal and double-click "Rejoin Grocery POS" there now ("Join Grocery POS.cmd" in the new package if it has no such shortcut); until then they cannot connect.`;
}

// ------------------------------------------------------------ modes

async function installOrRepair(options, ctx, log) {
    const loc = ctx.locations;
    // The upgrade tool (#364) hands over a bundle it verified itself, or the
    // previous release it re-verified for a rollback.
    const bundle =
        options.verifiedBundle ??
        (await readBundle(options.bundle, {
            manifest: options.manifest,
            manifestSha256: options.manifestSha256,
        }));
    // A new installation is never built on folders somebody else prepared
    // (#726): their owner would keep control of the store's secrets. Repair
    // and upgrade only warn, as the store must keep running.
    const vendorDir = dirname(loc.dataRoot);
    const refusePrepared = async (when) => {
        const problem = await preparedFolders(
            [vendorDir, loc.dataRoot, loc.handoverDir],
            ctx.folders,
            when,
        );
        if (problem)
            throw new RefusedError(
                `Grocery POS cannot be installed here: ${problem}`,
            );
    };
    if (options.mode === 'install') await refusePrepared();
    const dataState = await classifyDataRoot(loc.dataRoot);
    // LAN terminals (#396): the stored IP (installer state, else the runtime
    // manifest a restore brought) unless --lan-ip names another or `none`.
    const storedLanIp =
        dataState === 'ours'
            ? await readStoredLanIp(layout(loc.dataRoot))
            : null;
    const lanIp = options.lanIp !== undefined ? options.lanIp : storedLanIp;
    // #621: a change an earlier run started but did not finish (its new IP
    // may already be stored) still counts as a change from the old IP.
    const pending =
        dataState === 'ours'
            ? (await readState(layout(loc.dataRoot)))?.lanIpChange
            : undefined;
    const changeFrom = pending ? pending.from : storedLanIp;
    const lanIpChanged = lanIp !== storedLanIp || lanIp !== changeFrom;
    const facts = await ctx.facts({ loc, bundle, dataState, lanIp });
    const { refusals, warnings } = evaluatePreflight(
        {
            ...facts,
            lanIp,
            lanIpChanged,
            dataRoot: dataState,
            releaseBytes: bundle.releaseBytes,
        },
        options.mode,
    );
    for (const warning of warnings) log(`warning: ${warning}`);
    if (refusals.length) throw new RefusedError(refusals.join(' '));

    await mkdir(loc.programDir, { recursive: true });
    let token;
    try {
        token = await acquireLock(loc.lock);
    } catch (error) {
        throw lockRefusal(error);
    }
    try {
        const paths = layout(loc.dataRoot);
        const previous = dataState === 'ours' ? await readState(paths) : null;
        // Another version over an installation is an upgrade or a
        // rollback: data migrations and the pre-upgrade backup are the
        // upgrade tool's (#364), never a plain repair's.
        if (
            options.mode === 'repair' &&
            !options.verifiedBundle &&
            previous?.version &&
            previous.version !== bundle.manifest.version
        ) {
            throw new RefusedError(
                `This PC runs Grocery POS ${previous.version}; ${bundle.manifest.version} is installed with the upgrade tool (upgrade.mjs), not repair.`,
            );
        }
        const adminUsername = options.adminUsername ?? previous?.adminUsername;
        if (!adminUsername && options.mode === 'install') {
            throw new RefusedError(
                '--admin-username is required for a new installation.',
            );
        }

        // A new LAN IP is a new origin: each terminal's queued offline cash
        // and lease live in the old origin's browser storage, so the change
        // waits until no shift is open and no lease is active (#396, the
        // restore checks). Checked while the services still run, and again
        // once the proxy and API are stopped (mongod still up), so no shift
        // can open in between. Install over an existing data root cannot
        // check (its database is not running): it refuses the change.
        if (lanIpChanged && dataState === 'ours') {
            if (options.mode !== 'repair')
                throw new RefusedError(
                    `This installation is set up for LAN IP ${storedLanIp ?? 'none'}. Install with that setting (omit -LanIp), then change it with -Mode repair -LanIp, which first checks that no shift is open and no offline lease is active.`,
                );
            const check = async () => {
                const found = await ctx.lanChangeBlockers(
                    paths,
                    previous?.release,
                );
                const blockers = [];
                if (found.openShifts)
                    blockers.push(`${found.openShifts} shift(s) are open`);
                if (found.activeLeases)
                    blockers.push(
                        leaseRefusal(found.activeLeases, found.leaseTerminals),
                    );
                return blockers;
            };
            const refuse = (blockers) =>
                new RefusedError(
                    `The LAN IP cannot change now: ${blockers.join('; ')}. Close every shift and synchronize every terminal first.`,
                );
            let blockers = await check();
            if (blockers.length) throw refuse(blockers);
            const front = [LAN_SERVICE, SERVICES.proxy, SERVICES.api].filter(
                (name) => facts.servicesInstalled.includes(name),
            );
            for (const name of front) await ctx.stopService(name);
            blockers = await check();
            if (blockers.length) {
                // Put the store back as it was before refusing.
                for (const name of [...front].reverse())
                    await ctx.startService(name);
                throw refuse(blockers);
            }
        }

        // ProgramData\Valorthon (#726): created secured, or an older
        // installation's tightened. What isn't ours to change is only named.
        for (const warning of await secureParentOrWarn(
            vendorDir,
            ctx.folders,
        )) {
            warnings.push(warning);
            log(`warning: ${warning}`);
        }
        if (options.mode === 'install') {
            // Again, now that nobody else can add or replace anything.
            await refusePrepared({ closed: true });
            if (dataState === 'new') {
                // Made here, not by provisioning: this checks the folder
                // above once more after creating it.
                await secureFolder(loc.dataRoot, ctx.folders, { nested: true });
                await assertAdminOnly(loc.dataRoot, ctx.folders);
                await assertOnly(loc.dataRoot, []);
            }
        }

        // Replace binaries and re-register only with everything stopped.
        for (const name of stopOrder()) {
            if (facts.servicesInstalled.includes(name))
                await ctx.stopService(name);
        }

        const release = await placeRelease(bundle, loc.releasesDir, log);
        const bin = releaseLayout(release, { windows: ctx.windows });
        const stages = {};
        // Recorded before anything writes the new IP, cleared on completion.
        let extra = lanIpChanged ? { lanIpChange: { from: changeFrom } } : {};
        const lanNotice =
            changeFrom && lanIp && lanIp !== changeFrom
                ? (caReplaced) =>
                      lanChangedNotice(lanOrigin(lanIp), { caReplaced })
                : null;
        if (lanIpChanged && dataState === 'ours')
            await writeState(paths, { ...previous, ...extra });
        const done = async (stage, more) => {
            stages[stage] = new Date().toISOString();
            if (more) extra = { ...extra, ...more };
            await writeState(paths, {
                schema: INSTALLER_STATE_SCHEMA,
                version: bundle.manifest.version,
                release,
                adminUsername,
                lanIp,
                backupTime:
                    options.backupTime ??
                    previous?.backupTime ??
                    DEFAULT_BACKUP_TIME,
                stages,
                ...extra,
                complete: false,
            });
        };

        log('provision: database, secrets and configuration');
        await ctx.provision({
            dataRoot: loc.dataRoot,
            mongod: bin.mongod,
            api: bin.api,
            // A new database starts at this release's data version (#364).
            ...(bundle.manifest.data?.dataVersion
                ? { dataVersion: bundle.manifest.data.dataVersion }
                : {}),
            ...(options.storeTimezone
                ? { storeTimezone: options.storeTimezone }
                : {}),
            lanIp,
        });
        // The release's own verified manifest, kept for later rollbacks
        // (#364): an upgrade re-verifies the previous release against it.
        // After provisioning, so the data root is already ours.
        if (!bundle.installed) await writeReleaseRecord(paths, bundle);
        await done('release');
        await done('provision');

        // The proxies' name-constrained root (#605), before Caddy starts:
        // Caddy refuses to start without it and never makes its own. A
        // missing, unconstrained (pre-#605, or seeded by a restore),
        // differently constrained, expired or expiring root is replaced;
        // the old one's thumbprint is recorded first.
        log('ca: name-constrained local certificate authority');
        const ca = await (ctx.rootCa ?? ensureConstrainedRoot)(paths, {
            apiDir: bin.api,
            log: (l) => log(`  ${l}`),
        });
        if (ca.oldThumbprint) {
            const notice = lanNotice ? lanNotice(true) : REJOIN_NOTICE;
            warnings.push(notice);
            log(`warning: ${notice}`);
        }
        await done('ca');

        log('services: registering MongoDB, API and proxy');
        // From here a failed install resumes with repair (#412): the
        // services exist, so -Mode install would be refused.
        ctx.progress = { ...ctx.progress, servicesTouched: true };
        const removing = stopOrder().filter((name) =>
            facts.servicesInstalled.includes(name),
        );
        if (removing.length) {
            // Re-registration deletes every installed service first. If the
            // run stops here (a service stuck "marked for deletion"), the
            // journal and the log say which ones are gone (#412).
            log(`services: removing ${removing.join(', ')} to re-register`);
        }
        const removed = [];
        for (const name of removing) {
            await runSteps(
                [{ kind: 'exec', file: 'sc.exe', args: ['delete', name] }],
                ctx,
            );
            // Journaled after each delete: the list is what is really gone
            // (or marked for deletion) if the run stops here.
            removed.push(name);
            await done('services-removed', { servicesRemoved: [...removed] });
            await runSteps([{ kind: 'gone', name }], ctx);
        }
        // Without LAN terminals the LAN proxy's wrapper goes too (#396).
        if (!lanIp)
            for (const ext of ['exe', 'xml'])
                await rmBusy(
                    join(loc.programDir, 'services', `${LAN_SERVICE}.${ext}`),
                    { force: true },
                );
        await runSteps(
            serviceSteps(paths, release, join(loc.programDir, 'services'), {
                lanIp,
            }),
            ctx,
        );
        await runSteps(aclSteps(paths, release, { lanIp }), ctx);
        await runSteps(firewallSteps(release, lanIp), ctx);
        await runSteps(timeServerSteps(lanIp), ctx);
        for (const def of serviceDefinitions(paths, release, { lanIp })) {
            await ctx.startService(def.name);
            if (!def.optional) {
                await ctx.waitReady(def.name, paths);
                continue;
            }
            // The LAN proxy (#396) never holds up the installation: with the
            // LAN address absent it keeps retrying under SCM recovery and
            // only the terminals wait.
            try {
                if (!facts.lanIpPresent) throw new Error('address absent');
                await ctx.waitReady(def.name, paths, { lanIp });
            } catch {
                const note = `${def.name} is not answering on ${lanIp} yet; LAN terminals cannot connect until the address is back (it retries by itself).`;
                warnings.push(note);
                log(`warning: ${note}`);
            }
        }
        await done('services', { servicesRemoved: undefined });

        log('trust: local certificate authority for Chrome');
        await ctx.waitFile(caddyRootCertificate(paths));
        await runSteps(trustSteps(paths), ctx);
        // Replaced roots leave the Root store (#605), by thumbprint only.
        await runSteps(
            untrustReplacedSteps(await replacedThumbprints(paths)),
            ctx,
        );
        await ctx.waitReady(SERVICES.proxy, paths, { trusted: true });
        await done('trust');

        log('admin: first administrator');
        const handover = join(loc.handoverDir, HANDOVER_FILE);
        let unsafe;
        try {
            await secureHandover(loc.handoverDir, ctx.folders);
        } catch (error) {
            // Nothing is written there or read from there. That only matters
            // while the database has no user yet.
            if (error?.name !== 'RefusedError') throw error;
            unsafe = error.message;
            if (!(await ctx.hasUsers(paths, bin.api)))
                throw new Error(
                    `The first administrator was not created: ${unsafe}`,
                );
            warnings.push(unsafe);
            log(`warning: ${unsafe}`);
        }
        const createAdmin = async () => {
            const haveFile = await exists(handover);
            return ctx.exec(bin.node, [
                `--env-file=${paths.apiEnv}`,
                bin.initialAdmin,
                '--username',
                adminUsername,
                // An earlier interrupted run's file is reused, never replaced.
                haveFile ? '--password-file' : '--generate-password-file',
                handover,
            ]);
        };
        const { code } = unsafe ? { code: 3 } : await createAdmin();
        if (code === 0) {
            await writeFile(
                join(loc.handoverDir, HANDOVER_NOTE),
                handoverNote(adminUsername),
            );
            log(`admin: created; hand over the folder ${loc.handoverDir}`);
        } else if (code === 3) {
            log('admin: this database already has its first administrator');
        } else {
            throw new Error(
                `The first-administrator command failed (exit ${code}).`,
            );
        }
        await done('admin');

        log('tasks: daily backup and weekly export reminder');
        const taskDir = join(loc.programDir, 'tasks');
        await mkdir(taskDir, { recursive: true });
        const xmlPaths = {
            backup: join(taskDir, 'daily-backup.xml'),
            exportReminder: join(taskDir, 'weekly-export-reminder.xml'),
            logRotation: join(taskDir, 'nightly-log-rotation.xml'),
        };
        await writeFile(
            xmlPaths.backup,
            utf16(
                backupTaskXml(
                    paths,
                    release,
                    options.backupTime ??
                        previous?.backupTime ??
                        DEFAULT_BACKUP_TIME,
                ),
            ),
        );
        await writeFile(
            xmlPaths.exportReminder,
            utf16(reminderTaskXml(release)),
        );
        await writeFile(
            xmlPaths.logRotation,
            utf16(
                logRotationTaskXml(
                    paths,
                    release,
                    options.backupTime ??
                        previous?.backupTime ??
                        DEFAULT_BACKUP_TIME,
                ),
            ),
        );
        for (const [key, name] of Object.entries(TASKS)) {
            await runSteps(
                [
                    {
                        kind: 'exec',
                        file: 'schtasks.exe',
                        args: [
                            '/Create',
                            '/TN',
                            name,
                            '/XML',
                            xmlPaths[key],
                            '/F',
                        ],
                    },
                ],
                ctx,
            );
        }
        await done('tasks');

        log('shortcut: desktop and Start menu');
        await ctx.createShortcuts(loc.shortcuts, shortcutSpec(release));
        await ctx.createShortcuts(
            loc.backupShortcuts,
            backupShortcutSpec(paths, release),
        );
        await ctx.createShortcuts(
            loc.checkShortcuts,
            checkShortcutSpec(paths, release),
        );
        await ctx.createShortcuts(
            loc.terminalPackageShortcuts,
            terminalPackageShortcutSpec(paths, release),
        );
        await ctx.createShortcuts(
            loc.renewCaShortcuts,
            renewCaShortcutSpec(paths, release),
        );
        await ctx.createShortcuts(loc.helpShortcuts, helpShortcutSpec(release));
        // The owner guide shortcut of older releases (#614).
        for (const path of loc.obsoleteShortcuts)
            await rmBusy(path, { force: true });
        await done('shortcut');

        // Disk use stays bounded: keep this release and the newest other.
        const entries = [];
        for (const name of await readdir(loc.releasesDir)) {
            const info = await stat(join(loc.releasesDir, name));
            entries.push({ name, mtimeMs: info.mtimeMs });
        }
        for (const name of releasesToPrune(entries, bundle.manifest.version)) {
            await rmBusy(join(loc.releasesDir, name), {
                recursive: true,
                force: true,
            });
            await rmBusy(releaseRecordPath(layout(loc.dataRoot), name), {
                force: true,
            });
            log(`release: removed old ${name}`);
        }

        // #621: a changed LAN origin strands the terminals like a new root.
        if (lanNotice && !ca.oldThumbprint) {
            const notice = lanNotice(false);
            warnings.push(notice);
            log(`warning: ${notice}`);
        }

        const { lanIpChange: _done, ...state } = await readState(paths);
        await writeState(paths, { ...state, complete: true });
        return {
            mode: options.mode,
            version: bundle.manifest.version,
            release,
            dataRoot: loc.dataRoot,
            handover: (await exists(handover)) ? loc.handoverDir : null,
            lanOrigin: lanOrigin(lanIp),
            warnings,
        };
    } finally {
        await releaseLock(loc.lock, token);
    }
}

/** Only a held lock means another run; any other error is itself. */
function lockRefusal(error) {
    return error?.name === 'RefusedError'
        ? new RefusedError(`Another installer run is active (${error.message})`)
        : error;
}

async function uninstall(options, ctx, log) {
    const loc = ctx.locations;
    const facts = await ctx.facts({ loc, dataState: 'unknown' });
    const { refusals } = evaluatePreflight(facts, 'uninstall');
    if (refusals.length) throw new RefusedError(refusals.join(' '));
    await mkdir(loc.programDir, { recursive: true });
    const token = await acquireLock(loc.lock).catch((error) => {
        throw lockRefusal(error);
    });
    try {
        await runSteps(
            uninstallSteps({
                installedServices: facts.servicesInstalled,
                shortcuts: allShortcuts(loc),
            }),
            ctx,
        );
        if (options.removeCaTrust) {
            const cert = caddyRootCertificate(layout(loc.dataRoot));
            const pem = await readFile(cert).catch(() => undefined);
            if (pem) {
                const serial = new X509Certificate(pem).serialNumber;
                await runSteps(untrustSteps(serial), ctx);
                log('trust: local certificate authority removed');
            }
        }
        // Only our binaries: releases, service wrappers, task files.
        await rmBusy(loc.releasesDir, { recursive: true, force: true });
        await rmBusy(join(loc.programDir, 'tasks'), {
            recursive: true,
            force: true,
        });
        await rmBusy(join(loc.programDir, 'services'), {
            recursive: true,
            force: true,
        });
        // Only paths that exist (#412): a handover folder that was never
        // created (the admin stage never ran) is not "kept".
        const kept = [];
        for (const path of [loc.dataRoot, loc.handoverDir])
            if (await exists(path)) kept.push(path);
        for (const path of kept) log(`kept: ${path}`);
        return {
            mode: 'uninstall',
            removedServices: facts.servicesInstalled,
            kept,
        };
    } finally {
        // A crashed run's lock files would keep the folder (#679).
        await removeLockLeftovers(loc.lock).catch(() => {});
        await releaseLock(loc.lock, token);
        await rmdir(loc.programDir).catch(() => {});
    }
}

async function handoverDone(ctx, log) {
    const dir = ctx.locations.handoverDir;
    const entries = await readdir(dir).catch(() => undefined);
    if (entries === undefined) {
        log('handover: nothing to delete');
        return { mode: 'handover-done', deleted: false };
    }
    const unexpected = entries.filter(
        (e) => e !== HANDOVER_FILE && e !== HANDOVER_NOTE,
    );
    if (unexpected.length) {
        throw new RefusedError(
            `The handover folder holds other files (${unexpected.join(', ')}); nothing was deleted.`,
        );
    }
    await rmBusy(dir, { recursive: true });
    log('handover: temporary password file deleted');
    return { mode: 'handover-done', deleted: true };
}

export async function runInstaller(options, ctx, log = () => {}) {
    if (options.mode === 'uninstall') return uninstall(options, ctx, log);
    if (options.mode === 'handover-done') return handoverDone(ctx, log);
    return installOrRepair(options, ctx, log);
}

// ------------------------------------------------------------ LAN address

/**
 * `Get-NetIPAddress` output for the LAN IP (#396): one line per adapter
 * holding it in the Preferred state (a Duplicate or Tentative address, an
 * IP conflict, is not present), each with that adapter's NetworkCategory.
 * Public on any adapter wins, so the warning is never hidden.
 */
export function parseLanAddress(stdout) {
    const categories = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith('present|'))
        .map((line) => line.slice('present|'.length));
    return {
        lanIpPresent: categories.length > 0,
        lanIpMultiple: categories.length > 1,
        lanProfile: categories.includes('Public')
            ? 'Public'
            : (categories.find(Boolean) ?? undefined),
    };
}

export async function lanAddressFacts(lanIp) {
    const { stdout } = await powershell(
        'Get-NetIPAddress -AddressFamily IPv4 -IPAddress $env:GPOS_IP -AddressState Preferred -ErrorAction SilentlyContinue |' +
            ' ForEach-Object { $p = Get-NetConnectionProfile -InterfaceIndex $_.InterfaceIndex -ErrorAction SilentlyContinue;' +
            " 'present|' + [string]$p.NetworkCategory }",
        { GPOS_IP: lanIp },
    );
    return parseLanAddress(stdout);
}

// ------------------------------------------------------------ Windows context

export function execCapture(file, args, options = {}) {
    return new Promise((done) => {
        execFile(
            file,
            args,
            { windowsHide: true, maxBuffer: 4 * 1024 * 1024, ...options },
            (error, stdout, stderr) => {
                done({
                    code: error
                        ? typeof error.code === 'number'
                            ? error.code
                            : 1
                        : 0,
                    stdout: String(stdout),
                    stderr: String(stderr),
                });
            },
        );
    });
}

/** Whether the CPU has AVX (#489): true, false or null when unreadable. */
export async function readAvx({ timeoutMs = AVX_TIMEOUT_MS } = {}) {
    return parseAvxProbe(
        await powershell(AVX_PROBE_COMMAND, {}, { timeout: timeoutMs }),
    );
}

/** A hung probe ends as unreadable (a warning), never a stuck install. */
export const AVX_TIMEOUT_MS = 15_000;

function powershell(command, env = {}, options = {}) {
    return execCapture(
        'powershell.exe',
        [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-Command',
            command,
        ],
        { env: { ...process.env, ...env }, ...options },
    );
}

function portBusy(host, port) {
    return new Promise((done) => {
        const socket = netConnect({ host, port });
        socket.setTimeout(1000);
        socket.once('connect', () => (socket.destroy(), done(true)));
        socket.once('timeout', () => (socket.destroy(), done(false)));
        socket.once('error', () => done(false));
    });
}

async function freeBytes(path) {
    let current = path;
    for (;;) {
        const info = await statfs(current).catch(() => undefined);
        if (info) return info.bavail * info.bsize;
        const parent = dirname(current);
        if (parent === current) return undefined;
        current = parent;
    }
}

/**
 * One HTTPS readiness probe: `{ ok, error }`, where `error` is the TLS or
 * socket code (e.g. UNABLE_TO_GET_ISSUER_CERT_LOCALLY) or `HTTP <status>`.
 */
export function httpsReady(url, ca) {
    return new Promise((done) => {
        const req = httpsRequest(
            url,
            { ...(ca ? { ca } : {}), timeout: 5000 },
            (res) => {
                res.resume();
                done(
                    res.statusCode === 200
                        ? { ok: true }
                        : { ok: false, error: `HTTP ${res.statusCode}` },
                );
            },
        );
        req.once('error', (e) =>
            done({ ok: false, error: e?.code ?? e?.message ?? 'error' }),
        );
        req.once(
            'timeout',
            () => (req.destroy(), done({ ok: false, error: 'timeout' })),
        );
        req.end();
    });
}

// Runs in a child `node --use-system-ca` (#414): Node's bundled CA list
// never includes the Windows Root store, so only a process started with
// that flag proves the trust Chrome relies on. No `ca` is given.
const SYSTEM_TRUST_PROBE = `
const url = process.argv[1];
const req = require('node:https').request(url, { timeout: 5000 }, (res) => {
    res.resume();
    console.log(JSON.stringify(res.statusCode === 200 ? { ok: true } : { ok: false, error: 'HTTP ' + res.statusCode }));
});
req.once('error', (e) => console.log(JSON.stringify({ ok: false, error: (e && (e.code || e.message)) || 'error' })));
req.once('timeout', () => { req.destroy(); console.log(JSON.stringify({ ok: false, error: 'timeout' })); });
req.end();
`;

/** The child arguments of the system-trust probe (#414). */
export function systemTrustProbeArgs(url) {
    return ['--use-system-ca', '-e', SYSTEM_TRUST_PROBE, url];
}

/**
 * The proxy's readiness check (#414). Untrusted: verified against the
 * Caddy root itself. Trusted: a child node with `--use-system-ca`, so it
 * passes only once the OS trust store holds the root.
 */
export async function proxyReady({ url, trusted, ca, exec, node }) {
    if (!trusted) return httpsReady(url, ca);
    const { code, stdout, stderr } = await exec(
        node,
        systemTrustProbeArgs(url),
    );
    const last = String(stdout).trim().split(/\r?\n/).pop();
    try {
        const result = JSON.parse(last);
        if (typeof result?.ok === 'boolean') return result;
    } catch {
        // fall through
    }
    return {
        ok: false,
        error: `probe exit ${code}: ${String(stderr).trim().split(/\r?\n/).pop() ?? ''}`.trim(),
    };
}

/** The real Windows context. The Linux tests use a recording one. */
export function windowsContext(env = process.env, out) {
    const loc = locations(env);
    const serviceState = async (name) => {
        const { code, stdout } = await execCapture('sc.exe', ['query', name]);
        if (code === 1060) return 'absent';
        const match = /STATE\s+:\s+\d+\s+(\w+)/.exec(stdout);
        return match ? match[1] : 'UNKNOWN';
    };
    return {
        windows: true,
        locations: loc,
        exec: (file, args) => execCapture(file, args),
        async facts({ loc: where = loc, lanIp = null } = {}) {
            const arch = await powershell(
                '[System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture',
            );
            const type = await execCapture('reg.exe', [
                'query',
                'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion',
                '/v',
                'InstallationType',
            ]);
            const dotnet = await execCapture('reg.exe', [
                'query',
                'HKLM\\SOFTWARE\\Microsoft\\NET Framework Setup\\NDP\\v4\\Full',
                '/v',
                'Release',
            ]);
            const admin = await execCapture('net.exe', ['session']);
            const chrome = await execCapture('reg.exe', [
                'query',
                'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe',
            ]);
            const servicesInstalled = [];
            for (const name of [...Object.values(SERVICES), LAN_SERVICE]) {
                if ((await serviceState(name)) !== 'absent')
                    servicesInstalled.push(name);
            }
            const portsBusy = [];
            for (const port of Object.values(PORTS)) {
                if (
                    (await portBusy('127.0.0.1', port)) ||
                    (await portBusy('::1', port))
                ) {
                    portsBusy.push(port);
                }
            }
            // LAN terminals (#396): the IP must be on a local adapter; its
            // network profile decides whether the Private-only rule applies.
            const lan = lanIp
                ? await lanAddressFacts(lanIp)
                : { lanIpPresent: false };
            const { lanIpPresent, lanProfile, lanIpMultiple } = lan;
            const lanPortBusy =
                Boolean(lanIp) &&
                lanIpPresent &&
                (await portBusy(lanIp, PORTS.proxy));
            const checkOwners = [...portsBusy];
            if (lanPortBusy && !checkOwners.includes(PORTS.proxy))
                checkOwners.push(PORTS.proxy);
            // A busy port counts as ours only if every listener's image is
            // under our releases folder.
            const portsForeign = [];
            for (const port of checkOwners) {
                const { stdout } = await powershell(
                    'Get-NetTCPConnection -State Listen -LocalPort $env:GPOS_PORT -ErrorAction SilentlyContinue |' +
                        ' ForEach-Object { (Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).Path }',
                    { GPOS_PORT: String(port) },
                );
                const owners = stdout.split(/\r?\n/).filter((l) => l.trim());
                const ours = (path) =>
                    path
                        .toLowerCase()
                        .startsWith(`${where.releasesDir.toLowerCase()}\\`);
                if (!owners.length || !owners.every(ours))
                    portsForeign.push(port);
            }
            return {
                platform: process.platform,
                osBuild: Number(osRelease().split('.')[2]),
                osArchitecture: arch.stdout.trim(),
                serverEdition: /Server/i.test(type.stdout),
                isAdmin: admin.code === 0,
                dotNetRelease: Number.parseInt(
                    /Release\s+REG_DWORD\s+(0x[0-9a-f]+)/i.exec(
                        dotnet.stdout,
                    )?.[1] ?? '0',
                    16,
                ),
                chrome: chrome.code === 0,
                avx: await readAvx(),
                servicesInstalled,
                portsBusy,
                portsForeign,
                lanIpPresent,
                lanProfile,
                lanIpMultiple,
                lanPortForeign:
                    lanPortBusy && portsForeign.includes(PORTS.proxy),
                freeBytes: {
                    program: await freeBytes(where.programDir),
                    data: await freeBytes(where.dataRoot),
                },
            };
        },
        // Open shifts and active offline leases block a LAN IP change (#396).
        // Also before renewing the local root (#607), with its own wording.
        /** Whether the running database already has a user (#726). */
        async hasUsers(paths, api) {
            const root = await connectRoot(
                mongoDriver(api),
                await readRootPassword(paths),
            );
            try {
                const db = root.db(APP_DATABASE);
                return (await db.collection('users').countDocuments()) > 0;
            } finally {
                await root.close().catch(() => {});
            }
        },
        async lanChangeBlockers(
            paths,
            release,
            unchanged = 'The LAN IP was not changed.',
        ) {
            if (!release)
                throw new RefusedError(
                    `The installed release is unknown, so open shifts and offline leases cannot be checked. ${unchanged}`,
                );
            let root;
            try {
                root = await connectRoot(
                    mongoDriver(join(release, 'api')),
                    await readRootPassword(paths),
                );
                const db = root.db(APP_DATABASE);
                const leaseTerminals = await blockingLeases(db);
                return {
                    openShifts: await db
                        .collection('shifts')
                        .countDocuments({ status: 'OPEN' }),
                    activeLeases: leaseTerminalCount(leaseTerminals),
                    leaseTerminals,
                };
            } catch (error) {
                if (error?.name === 'RefusedError') throw error;
                throw new RefusedError(
                    `The database is not running, so open shifts and offline leases cannot be checked; start Grocery POS and retry. ${unchanged}`,
                );
            } finally {
                await root?.close().catch(() => {});
            }
        },
        provision: (options) =>
            provision(options, (line) => (out ?? stdoutLine)(`  ${line}`)),
        async startService(name) {
            if ((await serviceState(name)) === 'RUNNING') return;
            const { code } = await execCapture('sc.exe', ['start', name]);
            if (code !== 0 && code !== 1056) {
                throw new Error(`Could not start ${name} (exit ${code}).`);
            }
        },
        async waitServiceGone(name) {
            await boundedWait(
                async () => (await serviceState(name)) === 'absent',
                {
                    timeoutMs: 60_000,
                    intervalMs: 1000,
                },
            ).catch((error) => {
                if (error?.message !== 'Proof readiness deadline exceeded.')
                    throw error;
                throw new Error(
                    `${name} is marked for deletion but Windows has not removed it yet (an open Services, Event Viewer or Task Manager window keeps it). Close those windows, or restart the PC, then resume`,
                    { cause: error },
                );
            });
        },
        async stopService(name) {
            const state = await serviceState(name);
            if (state === 'absent' || state === 'STOPPED') return;
            await execCapture('sc.exe', ['stop', name]);
            // mongod's own service shuts down cleanly on SCM stop; WinSW sends
            // Ctrl+C then waits its stop timeout. Never TerminateProcess.
            await boundedWait(
                async () => (await serviceState(name)) === 'STOPPED',
                {
                    timeoutMs: 120_000,
                    intervalMs: 1000,
                },
            );
        },
        async waitReady(name, paths, { trusted = false, lanIp } = {}) {
            const url = `https://localhost:${PORTS.proxy}/v1/health/ready`;
            const bool = (ok, error) => ({ ok, error: ok ? undefined : error });
            const probe =
                name === LAN_SERVICE
                    ? async () =>
                          bool(
                              await portBusy(lanIp, PORTS.proxy),
                              `nothing listening on ${lanIp}:${PORTS.proxy}`,
                          )
                    : name === SERVICES.mongo
                      ? async () =>
                            bool(
                                await portBusy(LOOPBACK, PORTS.mongo),
                                `nothing listening on ${LOOPBACK}:${PORTS.mongo}`,
                            )
                      : name === SERVICES.api
                        ? async () => {
                              const res = await fetch(
                                  `http://${LOOPBACK}:${PORTS.api}/v1/health/ready`,
                              ).catch((e) => ({
                                  failed: e?.cause?.code ?? e?.message,
                              }));
                              return res.failed !== undefined
                                  ? { ok: false, error: res.failed }
                                  : bool(res.ok === true, `HTTP ${res.status}`);
                          }
                        : async () =>
                              proxyReady({
                                  url,
                                  trusted,
                                  ca: trusted
                                      ? undefined
                                      : await readFile(
                                            caddyRootCertificate(paths),
                                        ).catch(() => undefined),
                                  exec: execCapture,
                                  node: process.execPath,
                              });
            let lastError;
            const check = async () => {
                const result = await probe();
                if (!result.ok) lastError = result.error;
                return result.ok;
            };
            try {
                await boundedWait(check, {
                    timeoutMs: 180_000,
                    intervalMs: 1000,
                });
            } catch {
                throw new Error(
                    await readinessFailure(
                        name,
                        paths,
                        (file) => tailFile(file, 64 * 1024),
                        20,
                        lastError &&
                            (trusted
                                ? `${lastError} (checked with the Windows trust store)`
                                : lastError),
                    ),
                );
            }
        },
        async waitFile(path) {
            await boundedWait(() => exists(path), {
                timeoutMs: 60_000,
                intervalMs: 500,
            });
        },
        async createShortcuts(targets, spec) {
            for (const path of targets) {
                await mkdir(dirname(path), { recursive: true });
                // Values pass as environment variables, never spliced into code.
                const { code } = await powershell(
                    '$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:GPOS_LNK);' +
                        '$s.TargetPath = $env:GPOS_TARGET; $s.Arguments = $env:GPOS_ARGS;' +
                        '$s.WorkingDirectory = $env:GPOS_WD; $s.Description = $env:GPOS_DESC;' +
                        '$s.IconLocation = $env:GPOS_ICON; $s.WindowStyle = 7; $s.Save()',
                    {
                        GPOS_LNK: path,
                        GPOS_TARGET: spec.target,
                        GPOS_ARGS: spec.arguments,
                        GPOS_WD: spec.workingDirectory,
                        GPOS_DESC: spec.description,
                        GPOS_ICON: spec.icon,
                    },
                );
                if (code !== 0)
                    throw new Error(`Could not create the shortcut ${path}.`);
            }
        },
    };
}

// ------------------------------------------------------------ run log

function stdoutLine(line) {
    process.stdout.write(`${line}\n`);
}

/** Where a service writes the errors readiness waits on (#412). */
export function serviceErrorLog(name, paths) {
    if (name === SERVICES.mongo) return paths.mongodLog;
    const dir =
        name === SERVICES.api
            ? paths.apiLogs
            : name === LAN_SERVICE
              ? paths.proxyLanLogs
              : paths.proxyLogs;
    // WinSW 2 names its logs <id>.out.log / <id>.err.log in <logpath>.
    return join(dir, `${name}.err.log`);
}

/**
 * The readiness-timeout message (#412): the service's last ~20 error-log
 * lines, redacted as the diagnostics redact a support file.
 */
export async function readinessFailure(
    name,
    paths,
    tail,
    lines = 20,
    lastError,
) {
    const file = serviceErrorLog(name, paths);
    const text = (await tail(file))?.text ?? '';
    // Only secret-shaped values are removed (#414): the support-file
    // redaction blanked every quoted value of Caddy's JSON log.
    const last = text
        .split(/\r?\n/)
        .filter((l) => l.trim())
        .slice(-lines)
        .map((l) => {
            const line = scrubSecrets(l);
            return `    ${line.length > 400 ? `${line.slice(0, 400)}…` : line}`;
        });
    const head = lastError
        ? `${name} did not become ready in time (last check: ${scrubSecrets(lastError)})`
        : `${name} did not become ready in time`;
    return last.length
        ? `${head}; last lines of ${file}:\n${last.join('\n')}\n  (end of log)`
        : `${head} (${file} is empty or missing)`;
}

/** Secrets never reach the installer log, even if a message quoted one. */
export function scrubSecrets(text) {
    return String(text)
        .replace(/(mongodb(?:\+srv)?:\/\/)[^@\s/]+@/gi, '$1[redacted]@')
        .replace(
            /([A-Za-z_-]*(?:password|passwd|secret|token|database[-_]?url)["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi,
            '$1[redacted]',
        );
}

/**
 * One run's log (#412): `state\installer-<UTC time>.log` under the data
 * root. Lines are buffered until the state folder exists (a new install
 * creates it while provisioning), then flushed and appended as they come.
 */
export function createRunLog(dataRoot, now = new Date()) {
    const dir = join(dataRoot, 'state');
    const path = join(dir, installerLogName(now));
    const pending = [];
    let open = false;
    const flush = () => {
        if (open) return true;
        if (!existsSync(dir)) return false;
        try {
            writeFileSync(path, pending.join(''));
            open = true;
            pending.length = 0;
        } catch {
            // The console still has it all.
        }
        return open;
    };
    return {
        path,
        write(text) {
            const line = `${new Date().toISOString()} ${scrubSecrets(text)}\n`;
            if (open) {
                try {
                    appendFileSync(path, line);
                } catch {
                    // Never fail the run over its log.
                }
                return;
            }
            pending.push(line);
            flush();
        },
        /** Writes what is buffered; false when there is no data root yet. */
        flush,
    };
}

async function main() {
    let options;
    try {
        options = parseArgs(process.argv.slice(2));
    } catch (error) {
        process.stderr.write(`${error.message}\n`);
        return EXIT.USAGE;
    }
    if (process.platform !== 'win32') {
        process.stderr.write(
            'Refused: the installer runs on Windows 10 or Windows 11 only.\n',
        );
        return EXIT.REFUSED;
    }
    const ctx = windowsContext(process.env, (line) => say(line));
    const runLog = createRunLog(ctx.locations.dataRoot);
    const say = (line, stream = process.stdout) => {
        stream.write(`${line}\n`);
        runLog.write(line);
    };
    say(`${options.mode}: ${new Date().toISOString()}`);
    let code;
    try {
        const result = await runInstaller(options, ctx, (line) => say(line));
        say(JSON.stringify(result));
        code = EXIT.OK;
    } catch (error) {
        if (error?.name === 'RefusedError') {
            say(`Refused: ${error.message}`, process.stderr);
            code = EXIT.REFUSED;
        } else {
            // Fixed text plus our own message: never a driver/OS message
            // that could quote a connection string.
            const safe =
                error instanceof Error &&
                !/mongodb(\+srv)?:\/\//.test(error.message);
            say(
                `Failed: ${safe ? error.message : 'unexpected error'}. Data, secrets and backups were kept. To resume, run: ${resumeCommand(options.mode, options.manifestSha256, ctx.progress, options)}`,
                process.stderr,
            );
            // The stack goes to the log only (it never quotes secrets:
            // scrubbed like every line).
            if (safe && error.stack) runLog.write(error.stack);
            code = EXIT.FAILED;
        }
    }
    process.stdout.write(
        runLog.flush()
            ? `Installer log: ${runLog.path}\n`
            : 'Installer log: none (the data folder was never created).\n',
    );
    return code;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    process.exit(await main());
}
