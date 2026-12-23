// LAN terminal package and join plan (#397, ARCHITECTURE.md "LAN terminals
// (#402)"). On the main PC, "Make terminal package" runs (elevated):
//
//   node terminal.mjs package --data-root <dir> --to <folder>
//
// It writes GroceryPOS-terminal-<ip>\ with the public Caddy root
// (root.crt, never its key), terminal.json (server URL, the root's SHA-256
// and thumbprint), JoinTerminal.ps1, README.txt and the local help
// (#637). A Windows terminal has no Node: JoinTerminal.ps1 carries out `joinPlan` below, which is the
// tested specification of what it does.
//
// Exit codes: 0 done, 1 failed, 2 usage, 3 refused (nothing written).
import { X509Certificate, createHash } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PORTS, layout, lanOrigin, parseLanIp } from '../runtime/layout.mjs';
import { renameBusy, rmBusy } from '../runtime/retry.mjs';
import { PRODUCT, SHORTCUT_ICONS, caddyRootCertificate } from './plan.mjs';
import { HELP_FILES } from './help-build.mjs';
import { NAME_CONSTRAINTS_HEX, nameConstraintsOf } from './root-ca.mjs';

export const TERMINAL_SCHEMA = 1;
export const TERMINAL_MODES = Object.freeze(['join', 'rejoin', 'leave']);
export const PACKAGE_FILES = Object.freeze({
    root: 'root.crt',
    info: 'terminal.json',
    script: 'JoinTerminal.ps1',
    readme: 'README.txt',
    // #636: double-click to join or rejoin; it asks for administrator rights.
    launcher: 'Join Grocery POS.cmd',
    // Shortcut icons (#610): JoinTerminal.ps1 sets them as IconLocation.
    appIcon: SHORTCUT_ICONS.app,
    rejoinIcon: SHORTCUT_ICONS.rejoin,
    helpIcon: SHORTCUT_ICONS.help,
    // #637: the release's local help (help\), opened from disk on the terminal.
    helpDir: 'help',
});
/** Where a joined terminal records the root it trusted (for rejoin/leave). */
export const TERMINAL_STATE_DIR = 'Valorthon\\GroceryPOS-Terminal';
export const TERMINAL_SHORTCUT_NAME = `${PRODUCT}.lnk`;
/** The terminal's one-click rejoin (#605): runs JoinTerminal.ps1 -Mode
 *  join (#636: join replaces another root by itself), elevated, from the
 *  package folder it was made from. */
export const REJOIN_SHORTCUT_NAME = `Rejoin ${PRODUCT}.lnk`;
/** #637: the local help on the terminal, read from its own disk copy. */
export const HELP_SHORTCUT_NAME = `${PRODUCT} help.lnk`;
/** #636: the package's root is the one already trusted, but the main PC's
 *  certificate does not chain to it: a renewed root and an old package. */
export function stalePackageMessage(folder) {
    return `This package is out of date: the main PC's certificate was renewed. Copy the new terminal package over ${folder} and run Rejoin ${PRODUCT} again.`;
}

/**
 * What JoinTerminal.ps1 says on a TLS trust failure (#636). Only a server
 * chain not issued by the package's root (`issuedByPackageRoot` false:
 * no chain element is that root and none names its key as authority) is
 * an out-of-date package; otherwise (wrong clock, expired leaf) the
 * certificate could not be verified and this PC's date and time are shown.
 * `freshJoin`: the package's root was just installed by this run.
 */
export function trustFailureMessage({
    freshJoin,
    issuedByPackageRoot,
    folder,
    now,
}) {
    if (!issuedByPackageRoot)
        return freshJoin
            ? `The certificate from this package was installed, but the main PC now uses a newer one. Copy the new terminal package over ${folder} and run Rejoin ${PRODUCT}.`
            : stalePackageMessage(folder);
    return `The main PC's certificate could not be verified. This PC's date and time: ${now}. Check this PC's date and time, then run this again.`;
}
const NOT_CONSTRAINED =
    "The local root is not name-constrained (made before Grocery POS limited it to this shop's addresses). Run the installer in repair mode on the main PC first, then make a new terminal package.";

/**
 * The root's nameConstraints, as JoinTerminal.ps1 reads it (raw extension
 * bytes and the critical flag), must be the canonical blob (#605).
 */
export function constraintsMatch(constraints) {
    return (
        constraints?.critical === true &&
        String(constraints.hex ?? '').toLowerCase() === NAME_CONSTRAINTS_HEX
    );
}
const EXIT = { OK: 0, FAILED: 1, USAGE: 2, REFUSED: 3 };

export class TerminalRefusedError extends Error {
    constructor(message) {
        super(message);
        this.name = 'TerminalRefusedError';
    }
}

function sha256(bytes) {
    return createHash('sha256').update(bytes).digest('hex');
}

/**
 * The package's terminal.json for the main PC's LAN IP and its Caddy root
 * (PEM bytes). The root must be a CA certificate; the thumbprint is its
 * SHA-1, which `certutil -delstore Root` takes.
 */
export function terminalInfo(lanIp, rootBytes) {
    const ip = parseLanIp(lanIp);
    if (!ip) {
        throw new TerminalRefusedError(
            'LAN terminals are off on this PC. Set a LAN IP first (Install.ps1 -Mode repair -LanIp <IP>).',
        );
    }
    let cert;
    try {
        cert = new X509Certificate(rootBytes);
    } catch {
        throw new TerminalRefusedError(
            'The Caddy root certificate could not be read. Run "Check Grocery POS".',
        );
    }
    if (!cert.ca) {
        throw new TerminalRefusedError(
            'The Caddy root file is not a CA certificate. Run "Check Grocery POS".',
        );
    }
    let constraints = null;
    try {
        constraints = nameConstraintsOf(cert.raw);
    } catch {
        // Reported as not constrained.
    }
    if (
        !constraintsMatch(
            constraints && {
                critical: constraints.critical,
                hex: constraints.value.toString('hex'),
            },
        )
    )
        throw new TerminalRefusedError(NOT_CONSTRAINED);
    if (Date.parse(cert.validTo) <= Date.now())
        throw new TerminalRefusedError(
            'The local root has expired. Run the installer in repair mode on the main PC first, then make a new terminal package.',
        );
    return {
        schema: TERMINAL_SCHEMA,
        product: PRODUCT,
        lanIp: ip,
        port: PORTS.proxy,
        serverUrl: lanOrigin(ip),
        rootSha256: sha256(rootBytes),
        rootThumbprint: cert.fingerprint.replace(/:/g, '').toUpperCase(),
        rootNotAfter: new Date(cert.validTo).toISOString(),
    };
}

/** Refuses a terminal.json that is not one this tool writes. */
export function checkInfo(info) {
    const ok =
        info &&
        info.schema === TERMINAL_SCHEMA &&
        typeof info.lanIp === 'string' &&
        info.port === PORTS.proxy &&
        info.serverUrl === lanOrigin(info.lanIp) &&
        /^[0-9a-f]{64}$/.test(info.rootSha256 ?? '') &&
        /^[0-9A-F]{40}$/.test(info.rootThumbprint ?? '');
    if (!ok) throw new TerminalRefusedError('terminal.json is not valid.');
    let ip = null;
    try {
        ip = parseLanIp(info.lanIp);
    } catch {
        // Reported below like any other invalid file.
    }
    if (!ip) throw new TerminalRefusedError('terminal.json is not valid.');
    return info;
}

/**
 * What JoinTerminal.ps1 does, in order. `actualRootSha256` is the hash of
 * the package's root.crt as found on the terminal and `actualRoot` what
 * loading it as a certificate shows (`{ thumbprint, ca }`); both must match
 * terminal.json before anything changes, and the recorded thumbprint is
 * the certificate's own. `recorded` is the
 * terminal's own record of a previous join (`{ thumbprint, serverUrl }`)
 * or null. `rootTrusted` says the package's root is in the machine Root
 * store and `complete` that the record and every shortcut exist too.
 * Refusals change nothing.
 *
 * - join (#636, one automatic step): trusts the root, points Windows time
 *   at the main PC, creates the "Grocery POS" Chrome shortcut and the
 *   "Rejoin Grocery POS" one, copies the package's help into the terminal's
 *   state folder and creates "Grocery POS help" opening it from disk in
 *   Chrome (#637; `complete` includes an identical help copy), records the thumbprint, then checks TLS with
 *   a plain GET of the site root (never /v1/health*, refused on the LAN
 *   site). A different recorded root is deleted first by its thumbprint
 *   (never by name: every Caddy root has a similar CN). With the same root
 *   already trusted it first checks the main PC (`check-current`): a TLS
 *   trust failure means a stale package (refused, nothing changed); when
 *   everything is in place it then changes nothing (`already-joined`).
 * - rejoin: an alias of join, for older docs and shortcuts.
 * - leave: deletes only the recorded root, the shortcuts and the help
 *   copy, and forgets the record. Windows time keeps its setting.
 */
export function joinPlan({
    mode,
    info,
    actualRootSha256,
    actualRoot,
    recorded = null,
    rootTrusted = false,
    complete = false,
}) {
    if (!TERMINAL_MODES.includes(mode)) {
        throw new Error(`The mode is one of: ${TERMINAL_MODES.join(', ')}.`);
    }
    if (mode === 'leave') {
        if (!recorded?.thumbprint) {
            throw new TerminalRefusedError(
                'This terminal is not joined to a Grocery POS main PC.',
            );
        }
        return [
            { kind: 'untrust', thumbprint: recorded.thumbprint },
            { kind: 'remove-shortcut' },
            { kind: 'remove-rejoin-shortcut' },
            { kind: 'remove-help-shortcut' },
            { kind: 'remove-help' },
            { kind: 'forget' },
        ];
    }
    checkInfo(info);
    if (String(actualRootSha256 ?? '').toLowerCase() !== info.rootSha256) {
        throw new TerminalRefusedError(
            'root.crt does not match this package (SHA-256 differs). Make a new terminal package on the main PC.',
        );
    }
    const thumbprint = String(actualRoot?.thumbprint ?? '').toUpperCase();
    if (thumbprint !== info.rootThumbprint || actualRoot?.ca !== true) {
        throw new TerminalRefusedError(
            'root.crt is not the CA certificate this package names (thumbprint differs). Make a new terminal package on the main PC.',
        );
    }
    if (!constraintsMatch(actualRoot?.nameConstraints)) {
        throw new TerminalRefusedError(NOT_CONSTRAINED);
    }
    const replacing = Boolean(
        recorded?.thumbprint && recorded.thumbprint !== thumbprint,
    );
    const current =
        !replacing && Boolean(recorded?.thumbprint) && rootTrusted
            ? [{ kind: 'check-current', url: `${info.serverUrl}/` }]
            : [];
    if (current.length && complete)
        return [
            ...current,
            { kind: 'already-joined', serverUrl: info.serverUrl },
        ];
    return [
        ...current,
        ...(replacing
            ? [{ kind: 'untrust', thumbprint: recorded.thumbprint }]
            : []),
        { kind: 'trust', file: PACKAGE_FILES.root },
        {
            kind: 'record',
            thumbprint,
            serverUrl: info.serverUrl,
        },
        ...timeSteps(info.lanIp),
        { kind: 'shortcut', url: `${info.serverUrl}/` },
        { kind: 'rejoin-shortcut' },
        { kind: 'copy-help', dir: PACKAGE_FILES.helpDir },
        { kind: 'help-shortcut', page: 'index.html' },
        { kind: 'verify-tls', url: `${info.serverUrl}/` },
    ];
}

/**
 * The terminal takes its time from the main PC (owner decision
 * 2026-11-20; the main PC serves NTP since #398). w32time is trigger-start
 * on workgroup PCs, so it is set to start automatically and its triggers
 * (which stop it again) are removed. The resync may fail while the main PC
 * is off; that is a warning, not a failure.
 */
export function timeSteps(lanIp) {
    return [
        {
            kind: 'exec',
            file: 'sc.exe',
            args: ['config', 'w32time', 'start=', 'auto'],
        },
        {
            kind: 'exec',
            file: 'sc.exe',
            args: ['triggerinfo', 'w32time', 'delete'],
            warnOnly: true,
        },
        { kind: 'start-service', name: 'w32time' },
        {
            kind: 'exec',
            file: 'w32tm.exe',
            args: [
                '/config',
                `/manualpeerlist:${lanIp},0x8`,
                '/syncfromflags:manual',
                '/update',
            ],
        },
        {
            kind: 'exec',
            file: 'w32tm.exe',
            args: ['/resync', '/force'],
            warnOnly: true,
        },
    ];
}

export function readmeText(info) {
    return [
        `${PRODUCT}: join a Windows terminal`,
        '',
        `Main PC: ${info.serverUrl}`,
        `Root certificate thumbprint: ${info.rootThumbprint}`,
        `Root certificate SHA-256: ${info.rootSha256}`,
        '',
        'On the terminal (Windows with Google Chrome, on the same shop network):',
        `1. First copy this folder (GroceryPOS-terminal-${info.lanIp}) to this PC, for example to C:\\GroceryPOS-terminal.`,
        '   Do not run it from a network drive or USB stick. Keep it there:',
        '   rejoining uses it.',
        `2. Double-click "${PACKAGE_FILES.launcher}" in it and answer Yes.`,
        '   The same step joins a new terminal, rejoins one after a new',
        '   certificate, and changes nothing on a terminal already up to date.',
        '3. The script shows the certificate thumbprint before trusting it.',
        '   Compare it with the thumbprint the main PC showed (and above).',
        `4. Open "${PRODUCT}" on the desktop.`,
        '',
        `Full guide: "${PRODUCT} help" on this PC (desktop and Start menu).`,
        "It opens from this PC's disk, so it works while the main PC is off",
        'or this terminal cannot connect (see "LAN terminals" in it).',
        '',
        'Without the launcher, in an administrator PowerShell window:',
        '   cd C:\\GroceryPOS-terminal',
        '   powershell -ExecutionPolicy Bypass -File .\\JoinTerminal.ps1 -Mode join',
        '',
        `Chrome: always open it with the "${PRODUCT}" shortcut, which uses`,
        "Chrome's normal Default profile. Never use a Guest or Incognito",
        'window: when it closes, this terminal loses the terminal label,',
        'parked tickets, the current basket and any offline cash sales not',
        'yet synced, and gets a new terminal identity: a shift still open on',
        'it can then be closed only by an admin (force-close). For the same',
        'reason never clear the browsing or site data for',
        `${info.serverUrl}: not with Ctrl+Shift+Delete, not with a`,
        '"delete site data when Chrome closes" setting, not with cleaner tools.',
        '',
        'Time: the script sets this terminal to take its time from the main PC.',
        'Windows then checks it by itself (about every 17 minutes to 9',
        'hours). A clock more than 15 hours off (MaxPosPhaseCorrection and',
        'MaxNegPhaseCorrection, 54000 s) is not corrected: set the date',
        'and time by hand first, then run the script again. If the main PC is',
        'off, the script warns that the clock could not sync yet.',
        '',
        'Rejoin: joining also makes a "Rejoin Grocery POS" shortcut, which runs',
        'the script in the folder this terminal joined from (it asks for',
        'administrator rights; its first line names that folder). A terminal',
        `without that shortcut uses "${PACKAGE_FILES.launcher}" in the new`,
        'package instead. After the main PC was upgraded, repaired with a new',
        'certificate, restored from an older backup or replaced, the order is:',
        '  1. upgrade or repair the main PC,',
        '  2. make a new terminal package there,',
        '  3. copy it over this folder (same place) on every terminal and',
        '     double-click "Rejoin Grocery POS" on each, right away.',
        'Terminals cannot connect between steps 1 and 3. If the package is',
        "older than the main PC's certificate, the script says the package is",
        'out of date and changes nothing: copy the new package over the folder',
        'it names. To stop using this terminal, run the script with -Mode leave.',
        '',
        'If every terminal shows "Your connection is not private" at the same',
        "time, the main PC's certificate has probably expired. On the main PC,",
        `run "Check ${PRODUCT}", then "Renew local certificate" (Start menu;`,
        'or ask the vendor for a repair), make a new terminal package and',
        'rejoin every terminal as above.',
        '',
        'A terminal that opened Grocery POS before may show no warning at all:',
        'Chrome keeps the app, and it says it "could not reach the server" or',
        '"Can\'t reach the main PC" although the main PC is on. If the',
        'certificate was renewed, rejoin that terminal (a Guest or Incognito',
        'window shows "Your connection is not private").',
        '',
        'The certificate only vouches for this shop: localhost and private',
        'network addresses. The script refuses a certificate without that limit.',
        '',
        'root.crt is public (no key). Keep the package anyway: it names the',
        'certificate this terminal will trust.',
        '',
    ].join('\r\n');
}

/** #636: the package's double-click launcher (CRLF, as cmd.exe reads it).
 *  JoinTerminal.ps1 -Elevate asks for administrator rights itself, after
 *  naming the package folder, and keeps the elevated window open. */
export function launcherText() {
    return [
        '@echo off',
        `rem ${PRODUCT}: join or rejoin this terminal (#636). Double-click it.`,
        'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0JoinTerminal.ps1" -Mode join -Pause -Elevate',
        '',
    ].join('\r\n');
}

/** Writes the package folder; returns its path. Replaces an older copy. */
export async function writePackage({
    dataRoot,
    to,
    lanIp,
    scriptDir,
    // The release's help\ (#637): terminal.mjs runs from tools\installer.
    helpDir = join(scriptDir, '..', '..', 'help'),
}) {
    const rootBytes = await readFile(
        caddyRootCertificate(layout(dataRoot)),
    ).catch(() => {
        throw new TerminalRefusedError(
            'The Caddy root certificate is missing. Run "Check Grocery POS".',
        );
    });
    const info = terminalInfo(lanIp, rootBytes);
    // #636: shown on the terminal ("Using the terminal package in …, made …").
    info.madeAt = new Date().toISOString();
    // #610: JoinTerminal.ps1 checks the icons like root.crt.
    const icons = [
        PACKAGE_FILES.appIcon,
        PACKAGE_FILES.rejoinIcon,
        PACKAGE_FILES.helpIcon,
    ];
    const iconBytes = await Promise.all(
        icons.map((icon) => readFile(join(scriptDir, 'icons', icon))),
    );
    info.iconSha256 = Object.fromEntries(
        icons.map((icon, i) => [icon, sha256(iconBytes[i])]),
    );
    // #637: JoinTerminal.ps1 checks every help file like the icons.
    const helpBytes = await Promise.all(
        HELP_FILES.map((file) =>
            readFile(join(helpDir, file)).catch(() => {
                throw new TerminalRefusedError(
                    `The help file ${file} is missing. Run the installer in repair mode.`,
                );
            }),
        ),
    );
    info.helpSha256 = Object.fromEntries(
        HELP_FILES.map((file, i) => [file, sha256(helpBytes[i])]),
    );
    const dir = join(resolve(to), `GroceryPOS-terminal-${info.lanIp}`);
    const partial = `${dir}.partial`;
    await rmBusy(partial, { recursive: true, force: true });
    await mkdir(partial, { recursive: true });
    await writeFile(join(partial, PACKAGE_FILES.root), rootBytes);
    await writeFile(
        join(partial, PACKAGE_FILES.info),
        JSON.stringify(info, null, 2) + '\n',
    );
    await cp(
        join(scriptDir, PACKAGE_FILES.script),
        join(partial, PACKAGE_FILES.script),
    );
    for (const [i, icon] of icons.entries())
        await writeFile(join(partial, icon), iconBytes[i]);
    await mkdir(join(partial, PACKAGE_FILES.helpDir));
    for (const [i, file] of HELP_FILES.entries())
        await writeFile(
            join(partial, PACKAGE_FILES.helpDir, file),
            helpBytes[i],
        );
    await writeFile(join(partial, PACKAGE_FILES.readme), readmeText(info));
    await writeFile(join(partial, PACKAGE_FILES.launcher), launcherText());
    await rmBusy(dir, { recursive: true, force: true });
    await renameBusy(partial, dir);
    return { dir, info };
}

/** The LAN IP the installer recorded (state\installer.json, else
 *  config\runtime.json; #396), or null. install.mjs uses it too. */
export async function readStoredLanIp(paths) {
    const read = async (file) =>
        JSON.parse(await readFile(file, 'utf8').catch(() => 'null'));
    const state = await read(join(paths.dirs.state, 'installer.json'));
    if (state && Object.hasOwn(state, 'lanIp')) return state.lanIp ?? null;
    return (await read(paths.runtimeManifest))?.lanIp ?? null;
}

export function parseArgs(argv) {
    const [command, ...args] = argv;
    if (command !== 'package') throw new Error('The command is: package.');
    const out = {};
    for (let i = 0; i < args.length; i += 2) {
        const name = { '--data-root': 'dataRoot', '--to': 'to' }[args[i]];
        if (!name || out[name] !== undefined || !args[i + 1]) {
            throw new Error(`Unknown or repeated option ${args[i]}.`);
        }
        out[name] = args[i + 1];
    }
    if (!out.dataRoot || !out.to) {
        throw new Error('--data-root and --to are required.');
    }
    return out;
}

async function main(argv) {
    let options;
    try {
        options = parseArgs(argv);
    } catch (error) {
        console.error(`Usage: ${error.message}`);
        return EXIT.USAGE;
    }
    try {
        const { dir, info } = await writePackage({
            ...options,
            lanIp: await readStoredLanIp(layout(options.dataRoot)),
            scriptDir: dirname(fileURLToPath(import.meta.url)),
        });
        console.log(`Done: ${dir}`);
        console.log(`Root thumbprint: ${info.rootThumbprint}`);
        console.log(`Root SHA-256: ${info.rootSha256}`);
        return EXIT.OK;
    } catch (error) {
        if (error instanceof TerminalRefusedError) {
            console.error(`Refused: ${error.message}`);
            return EXIT.REFUSED;
        }
        console.error(`Failed: ${error.message}`);
        return EXIT.FAILED;
    }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    process.exitCode = await main(process.argv.slice(2));
}
