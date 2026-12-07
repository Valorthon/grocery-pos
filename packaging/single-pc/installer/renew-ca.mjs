// "Renew local certificate" (#607, owner decision 2026-12-07). On the main
// PC, the shortcut (RenewCertificate.ps1, elevated) runs:
//
//   node renew-ca.mjs renew --data-root <dir> --release <dir> [--confirm]
//
// It makes a new name-constrained local root (#605) every time it is run.
// A root that is still valid (constrained, unexpired, more than 90 days
// left) is renewed only with --confirm: without it the command changes
// nothing and exits 4, naming the expiry date, so the shortcut can ask.
// Expiring, expired, missing or invalid roots renew without the question.
//
// Refuses (nothing changed) while a shift is open or an offline lease is
// active, as a LAN IP change does (#396): a new root strands every
// terminal until it rejoins.
//
// Exit codes: 0 done, 1 failed, 2 usage, 3 refused, 4 needs confirmation.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LAN_SERVICE, SERVICES, layout } from '../runtime/layout.mjs';
import { leaseRefusal } from '../backup/restore.mjs';
import { trustSteps, untrustReplacedSteps } from './plan.mjs';
import {
    ensureConstrainedRoot,
    inspectRoot,
    keyMatches,
    replacedThumbprints,
    rootFiles,
} from './root-ca.mjs';
import { readStoredLanIp } from './terminal.mjs';

export const RENEW_EXIT = Object.freeze({
    OK: 0,
    FAILED: 1,
    USAGE: 2,
    REFUSED: 3,
    CONFIRM: 4,
});

export class RenewRefusedError extends Error {
    constructor(message) {
        super(message);
        this.name = 'RefusedError';
    }
}

export class ConfirmationNeededError extends Error {
    constructor(notAfter) {
        super(confirmQuestion(notAfter));
        this.name = 'ConfirmationNeededError';
        this.notAfter = notAfter;
    }
}

const UNCHANGED = 'The local certificate was not renewed.';

/** The current root as renewal sees it: inspectRoot's status, with a
 *  valid certificate whose key is missing or another counted as invalid. */
export async function rootState(paths, now = new Date()) {
    const files = rootFiles(paths.caddyRoot);
    const pem = await readFile(files.cert, 'utf8').catch(() => null);
    const found = inspectRoot(pem, now);
    if (found.status !== 'ok') return found;
    const key = await readFile(files.key, 'utf8').catch(() => null);
    if (!key) return { ...found, status: 'no-key' };
    if (!keyMatches(pem, key)) return { ...found, status: 'key-mismatch' };
    return found;
}

/** Only a root that is still fine needs the owner's yes. */
export function needsConfirmation(state) {
    return state?.status === 'ok';
}

/** The question the shortcut asks (owner decision 2026-12-07). */
export function confirmQuestion(notAfter) {
    return `The local certificate is still valid until ${String(notAfter).slice(0, 10)}. Renewing it now means every LAN terminal must rejoin right away (until then they cannot connect). Renew it anyway?`;
}

/** The plain next steps printed after a renewal. */
export function nextSteps({ lanIp }) {
    return [
        ...(lanIp
            ? [
                  'Make a new terminal package now ("Make terminal package").',
                  'On every terminal, copy it over the old package and double-click "Rejoin Grocery POS", right away: until then terminals cannot connect.',
              ]
            : []),
        'Run "Check Grocery POS": "Local certificate authority" should show OK.',
    ];
}

function blockerList(found) {
    const blockers = [];
    if (found.openShifts)
        blockers.push(`${found.openShifts} shift(s) are open`);
    if (found.activeLeases)
        blockers.push(leaseRefusal(found.activeLeases, found.leaseTerminals));
    return blockers;
}

function refuse(blockers) {
    return new RenewRefusedError(
        `The local certificate cannot be renewed now: ${blockers.join('; ')}. Close every shift and synchronize every terminal first. ${UNCHANGED}`,
    );
}

/**
 * Renews the root. `ctx` (see windowsContext in install.mjs):
 * exec, stopService, startService, waitReady, installedServices() and
 * lanChangeBlockers(paths, release, unchanged); `rootCa` replaces
 * ensureConstrainedRoot in tests.
 */
export async function renewRoot(
    { dataRoot, release, confirm = false, now = new Date() },
    ctx,
    log = () => {},
) {
    const paths = layout(dataRoot);
    const state = await rootState(paths, now);
    if (needsConfirmation(state) && !confirm)
        throw new ConfirmationNeededError(state.notAfter);
    const lanIp = await readStoredLanIp(paths);

    // Checked while the services run, then again with the proxies stopped
    // (nobody can open a shift in between), as a LAN IP change does.
    let blockers = blockerList(
        await ctx.lanChangeBlockers(paths, release, UNCHANGED),
    );
    if (blockers.length) throw refuse(blockers);
    const installed = await ctx.installedServices();
    const proxies = [LAN_SERVICE, SERVICES.proxy].filter((name) =>
        installed.includes(name),
    );
    // From the first stop on, the proxies always start again, whatever
    // fails (a stop timeout, the database unreachable, the replacement).
    // Starting a running service is a no-op.
    const restart = async () => {
        let failed;
        for (const name of [...proxies].reverse())
            await ctx.startService(name).catch((error) => {
                failed ??= error;
            });
        return failed;
    };
    let ca;
    let ok = false;
    try {
        for (const name of proxies) await ctx.stopService(name);
        blockers = blockerList(
            await ctx.lanChangeBlockers(paths, release, UNCHANGED),
        );
        if (blockers.length) throw refuse(blockers);
        log('ca: making a new name-constrained local certificate authority');
        ca = await (ctx.rootCa ?? ensureConstrainedRoot)(paths, {
            apiDir: join(release, 'api'),
            force: true,
            now,
            log,
        });
        log('trust: the new root in the machine Root store');
        await runExec(trustSteps(paths), ctx);
        // Replaced roots leave the store by thumbprint only, never the
        // current one (replacedThumbprints filters it out).
        await runExec(
            untrustReplacedSteps(await replacedThumbprints(paths)),
            ctx,
        );
        ok = true;
    } finally {
        const failed = await restart();
        if (ok && failed) throw failed;
    }
    const warnings = [];
    // Renewed from here on: a slow proxy is a warning, never "not renewed".
    if (proxies.includes(SERVICES.proxy)) {
        try {
            await ctx.waitReady(SERVICES.proxy, paths, { trusted: true });
        } catch {
            warnings.push(
                `Renewed, but ${SERVICES.proxy} is not answering yet. Wait a minute, then run "Check Grocery POS"; restart the PC if it stays down.`,
            );
        }
    }
    if (proxies.includes(LAN_SERVICE) && lanIp) {
        try {
            await ctx.waitReady(LAN_SERVICE, paths, { lanIp });
        } catch {
            warnings.push(
                `${LAN_SERVICE} is not answering on ${lanIp} yet; LAN terminals cannot connect until it does (it retries by itself).`,
            );
        }
    }
    return {
        thumbprint: ca.thumbprint,
        notAfter: ca.notAfter,
        oldThumbprint: ca.oldThumbprint,
        lanIp,
        warnings,
        nextSteps: nextSteps({ lanIp }),
    };
}

async function runExec(steps, ctx) {
    for (const step of steps) {
        const { code } = await ctx.exec(step.file, step.args);
        if (code !== 0 && !step.allowFailure)
            throw new Error(
                `${step.file} ${step.args[0] ?? ''} failed (exit ${code}).`,
            );
    }
}

export function parseArgs(argv) {
    const [command, ...args] = argv;
    if (command !== 'renew') throw new Error('The command is: renew.');
    const out = { confirm: false };
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--confirm' && !out.confirm) {
            out.confirm = true;
            continue;
        }
        const name = { '--data-root': 'dataRoot', '--release': 'release' }[
            args[i]
        ];
        if (!name || out[name] !== undefined || !args[i + 1])
            throw new Error(`Unknown or repeated option ${args[i]}.`);
        out[name] = args[++i];
    }
    if (!out.dataRoot || !out.release)
        throw new Error('--data-root and --release are required.');
    return out;
}

async function main(argv) {
    let options;
    try {
        options = parseArgs(argv);
    } catch (error) {
        console.error(`Usage: ${error.message}`);
        return RENEW_EXIT.USAGE;
    }
    if (process.platform !== 'win32') {
        console.error('Refused: this runs on the Windows main PC only.');
        return RENEW_EXIT.REFUSED;
    }
    const { windowsContext, execCapture } = await import('./install.mjs');
    const win = windowsContext(process.env);
    const ctx = {
        ...win,
        async installedServices() {
            const found = [];
            for (const name of [SERVICES.proxy, LAN_SERVICE]) {
                const { code } = await execCapture('sc.exe', ['query', name]);
                if (code !== 1060) found.push(name);
            }
            return found;
        },
    };
    try {
        const result = await renewRoot(options, ctx, (l) => console.log(l));
        for (const w of result.warnings) console.log(`Warning: ${w}`);
        console.log(
            `Done: new local certificate valid until ${result.notAfter.slice(0, 10)}`,
        );
        console.log(`Root thumbprint: ${result.thumbprint}`);
        for (const step of result.nextSteps) console.log(`Next: ${step}`);
        return RENEW_EXIT.OK;
    } catch (error) {
        if (error instanceof ConfirmationNeededError) {
            console.log(`Confirm: ${error.notAfter.slice(0, 10)}`);
            return RENEW_EXIT.CONFIRM;
        }
        if (error?.name === 'RefusedError') {
            console.error(`Refused: ${error.message}`);
            return RENEW_EXIT.REFUSED;
        }
        const safe =
            error instanceof Error &&
            !/mongodb(\+srv)?:\/\//.test(error.message);
        console.error(`Failed: ${safe ? error.message : 'unexpected error'}`);
        return RENEW_EXIT.FAILED;
    }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    process.exitCode = await main(process.argv.slice(2));
}
