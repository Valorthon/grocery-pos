// LAN terminal package and join plan (#397).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import {
    mkdir,
    mkdtemp,
    readFile,
    readdir,
    rm,
    writeFile,
} from 'node:fs/promises';
import { devNull, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { layout } from '../runtime/layout.mjs';
import { HELP_FILES } from './help-build.mjs';
import { caddyRootCertificate } from './plan.mjs';
import { NAME_CONSTRAINTS_HEX, generateRoot, loadX509 } from './root-ca.mjs';
import {
    TerminalRefusedError,
    checkInfo,
    joinPlan,
    parseArgs,
    readStoredLanIp,
    terminalInfo,
    timeSteps,
    writePackage,
    stalePackageMessage,
    launcherText,
    trustFailureMessage,
} from './terminal.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/** A stand-in release help\ (#637): one small file per HELP_FILES name. */
async function writeHelp(dir) {
    await mkdir(dir, { recursive: true });
    for (const file of HELP_FILES)
        await writeFile(join(dir, file), `help page ${file}\n`);
    return dir;
}

function makeCert(ca) {
    return execFileSync(
        'openssl',
        [
            'req',
            '-x509',
            '-newkey',
            'ec',
            '-pkeyopt',
            'ec_paramgen_curve:P-256',
            '-nodes',
            '-keyout',
            devNull,
            '-subj',
            '/CN=Caddy Local Authority',
            '-days',
            '30',
            '-addext',
            `basicConstraints=critical,CA:${ca ? 'TRUE' : 'FALSE'}`,
        ],
        { stdio: ['ignore', 'pipe', 'ignore'] },
    );
}

let rootA;
let rootB;
let tmp;
before(async () => {
    const x509 = loadX509(
        fileURLToPath(new URL('../../../apps/api', import.meta.url)),
    );
    rootA = Buffer.from((await generateRoot(x509)).cert);
    rootB = Buffer.from((await generateRoot(x509)).cert);
    tmp = await mkdtemp(join(tmpdir(), 'gpos-terminal-'));
});
after(() => rm(tmp, { recursive: true, force: true }));

const facts = (info) => ({
    actualRootSha256: info.rootSha256,
    actualRoot: {
        thumbprint: info.rootThumbprint,
        ca: true,
        nameConstraints: { critical: true, hex: NAME_CONSTRAINTS_HEX },
    },
});
const sha = (b) => createHash('sha256').update(b).digest('hex');

test('the package info pins the root by SHA-256 and SHA-1 thumbprint', () => {
    const info = terminalInfo('192.168.1.10', rootA);
    assert.equal(info.serverUrl, 'https://192.168.1.10:1443');
    assert.equal(info.rootSha256, sha(rootA));
    const thumb = new X509Certificate(rootA).fingerprint.replace(/:/g, '');
    assert.equal(info.rootThumbprint, thumb);
    assert.equal(checkInfo(info), info);
    assert.doesNotMatch(JSON.stringify(info), /PRIVATE KEY/);
});

test('no package without a LAN IP or a CA root', () => {
    assert.throws(() => terminalInfo(null, rootA), TerminalRefusedError);
    assert.throws(() => terminalInfo('none', rootA), /LAN terminals are off/);
    assert.throws(() => terminalInfo('8.8.8.8', rootA), /private IPv4/);
    assert.throws(
        () => terminalInfo('192.168.1.10', makeCert(false)),
        /not a CA/,
    );
    // #605: an unconstrained (Caddy's own, pre-#605) root makes no package.
    assert.throws(
        () => terminalInfo('192.168.1.10', makeCert(true)),
        /not name-constrained/,
    );
    assert.throws(
        () => terminalInfo('192.168.1.10', Buffer.from('x')),
        TerminalRefusedError,
    );
});

test('join refuses a root whose hash differs and changes nothing', () => {
    const info = terminalInfo('192.168.1.10', rootA);
    assert.throws(
        () => joinPlan({ mode: 'join', info, actualRootSha256: sha(rootB) }),
        /SHA-256 differs/,
    );
    assert.throws(
        () =>
            joinPlan({
                mode: 'join',
                info: { ...info, serverUrl: 'https://evil:1443' },
                ...facts(info),
            }),
        /not valid/,
    );
});

test('join trusts, records, sets time, makes the shortcut, then checks TLS without health', () => {
    const info = terminalInfo('192.168.1.10', rootA);
    const steps = joinPlan({
        mode: 'join',
        info,
        actualRootSha256: info.rootSha256.toUpperCase(),
        actualRoot: {
            thumbprint: info.rootThumbprint.toLowerCase(),
            ca: true,
            nameConstraints: {
                critical: true,
                hex: NAME_CONSTRAINTS_HEX.toUpperCase(),
            },
        },
    });
    assert.deepEqual(
        steps.map((s) => s.kind),
        [
            'trust',
            'record',
            'exec',
            'exec',
            'start-service',
            'exec',
            'exec',
            'shortcut',
            'rejoin-shortcut',
            'copy-help',
            'help-shortcut',
            'verify-tls',
        ],
    );
    assert.equal(
        steps.find((s) => s.kind === 'verify-tls').url,
        'https://192.168.1.10:1443/',
    );
    assert.doesNotMatch(JSON.stringify(steps), /health/);
    assert.ok(!steps.some((s) => s.kind === 'untrust'));
    // Joining again with the same root is harmless and removes nothing.
    const again = joinPlan({
        mode: 'join',
        info,
        ...facts(info),
        recorded: { thumbprint: info.rootThumbprint },
    });
    assert.ok(!again.some((s) => s.kind === 'untrust'));
});

test('join replaces another recorded root by thumbprint; rejoin is an alias (#636)', () => {
    const old = terminalInfo('192.168.1.10', rootA);
    const info = terminalInfo('192.168.1.20', rootB);
    const recorded = {
        thumbprint: old.rootThumbprint,
        serverUrl: old.serverUrl,
    };
    const steps = joinPlan({
        mode: 'join',
        info,
        ...facts(info),
        recorded,
        rootTrusted: false,
    });
    assert.deepEqual(
        joinPlan({ mode: 'rejoin', info, ...facts(info), recorded }),
        steps,
    );
    assert.deepEqual(steps[0], {
        kind: 'untrust',
        thumbprint: old.rootThumbprint,
    });
    assert.equal(steps[1].kind, 'trust');
    assert.equal(
        steps.find((s) => s.kind === 'record').thumbprint,
        info.rootThumbprint,
    );
    // A rejoin also refuses a mismatched root before removing the old one.
    assert.throws(
        () =>
            joinPlan({
                mode: 'join',
                info,
                actualRootSha256: old.rootSha256,
                recorded,
            }),
        /SHA-256 differs/,
    );
});

test('same root already trusted: check the main PC first, then change nothing (#636)', () => {
    const info = terminalInfo('192.168.1.10', rootA);
    const recorded = { thumbprint: info.rootThumbprint };
    const current = joinPlan({
        mode: 'join',
        info,
        ...facts(info),
        recorded,
        rootTrusted: true,
        complete: true,
    });
    assert.deepEqual(current, [
        { kind: 'check-current', url: 'https://192.168.1.10:1443/' },
        { kind: 'already-joined', serverUrl: 'https://192.168.1.10:1443' },
    ]);
    // Shortcuts missing (joined before #605): checked, then repaired.
    const repair = joinPlan({
        mode: 'rejoin',
        info,
        ...facts(info),
        recorded,
        rootTrusted: true,
    });
    assert.equal(repair[0].kind, 'check-current');
    assert.ok(repair.some((s) => s.kind === 'rejoin-shortcut'));
    assert.ok(!repair.some((s) => s.kind === 'untrust'));
    // A fresh PC has nothing to check against.
    assert.ok(
        !joinPlan({ mode: 'join', info, ...facts(info) }).some(
            (s) => s.kind === 'check-current',
        ),
    );
    assert.match(
        stalePackageMessage('C:\\GroceryPOS-terminal'),
        /out of date.*renewed.*over C:\\GroceryPOS-terminal and run Rejoin Grocery POS again/,
    );
});

test('a TLS trust failure is called out of date only for another issuer (#636)', () => {
    const folder = 'C:\\GroceryPOS-terminal';
    assert.equal(
        trustFailureMessage({
            freshJoin: false,
            issuedByPackageRoot: false,
            folder,
        }),
        stalePackageMessage(folder),
    );
    assert.match(
        trustFailureMessage({
            freshJoin: true,
            issuedByPackageRoot: false,
            folder,
        }),
        /^The certificate from this package was installed, but the main PC now uses a newer one\. Copy the new terminal package over C:\\GroceryPOS-terminal and run Rejoin Grocery POS\.$/,
    );
    for (const freshJoin of [true, false]) {
        const text = trustFailureMessage({
            freshJoin,
            issuedByPackageRoot: true,
            folder,
            now: '2026-12-08 10:00',
        });
        assert.doesNotMatch(text, /out of date|newer one/);
        assert.match(
            text,
            /could not be verified.*2026-12-08 10:00.*Check this PC's date and time/,
        );
    }
});

test('a root.crt whose own thumbprint or CA flag differs is refused before trust', () => {
    const info = terminalInfo('192.168.1.10', rootA);
    const other = terminalInfo('192.168.1.10', rootB);
    assert.throws(
        () =>
            joinPlan({
                mode: 'join',
                info,
                actualRootSha256: info.rootSha256,
                actualRoot: { thumbprint: other.rootThumbprint, ca: true },
            }),
        /thumbprint differs/,
    );
    assert.throws(
        () =>
            joinPlan({
                mode: 'join',
                info,
                actualRootSha256: info.rootSha256,
                actualRoot: { thumbprint: info.rootThumbprint, ca: false },
            }),
        /thumbprint differs/,
    );
    assert.throws(
        () =>
            joinPlan({ mode: 'join', info, actualRootSha256: info.rootSha256 }),
        /thumbprint differs/,
    );
    assert.throws(
        () => checkInfo({ ...info, lanIp: 'none', serverUrl: null }),
        /not valid/,
    );
});

test('leave removes only the recorded root and the shortcut', () => {
    const steps = joinPlan({
        mode: 'leave',
        recorded: { thumbprint: 'AB'.repeat(20) },
    });
    assert.deepEqual(steps, [
        { kind: 'untrust', thumbprint: 'AB'.repeat(20) },
        { kind: 'remove-shortcut' },
        { kind: 'remove-rejoin-shortcut' },
        { kind: 'remove-help-shortcut' },
        { kind: 'remove-help' },
        { kind: 'forget' },
    ]);
    assert.throws(
        () => joinPlan({ mode: 'leave', recorded: null }),
        /not joined/,
    );
    assert.throws(() => joinPlan({ mode: 'other' }), /mode is one of/);
});

test('the terminal takes its time from the main PC', () => {
    const steps = timeSteps('192.168.1.10');
    assert.deepEqual(steps[0].args, ['config', 'w32time', 'start=', 'auto']);
    // Without its workgroup triggers w32time stays running (#398).
    assert.deepEqual(steps[1].args, ['triggerinfo', 'w32time', 'delete']);
    assert.equal(steps[2].kind, 'start-service');
    assert.deepEqual(steps[3].args, [
        '/config',
        '/manualpeerlist:192.168.1.10,0x8',
        '/syncfromflags:manual',
        '/update',
    ]);
    assert.equal(steps[4].warnOnly, true);
});

test('package writes the public root, info, script and readme from the stored LAN IP', async () => {
    const dataRoot = join(tmp, 'data');
    const paths = layout(dataRoot);
    await mkdir(dirname(caddyRootCertificate(paths)), { recursive: true });
    await writeFile(caddyRootCertificate(paths), rootA);
    assert.equal(await readStoredLanIp(paths), null);
    await mkdir(paths.dirs.state, { recursive: true });
    await writeFile(
        join(paths.dirs.state, 'installer.json'),
        JSON.stringify({ lanIp: '192.168.1.10' }),
    );
    const lanIp = await readStoredLanIp(paths);
    assert.equal(lanIp, '192.168.1.10');
    const to = join(tmp, 'usb');
    const { dir } = await writePackage({
        dataRoot,
        to,
        lanIp,
        scriptDir: here,
        helpDir: await writeHelp(join(tmp, 'release-help')),
    });
    assert.equal(dir, join(to, 'GroceryPOS-terminal-192.168.1.10'));
    assert.deepEqual((await readdir(dir)).sort(), [
        'Join Grocery POS.cmd',
        'JoinTerminal.ps1',
        'README.txt',
        'grocery-pos-help.ico',
        'grocery-pos.ico',
        'help',
        'rejoin-grocery-pos.ico',
        'root.crt',
        'terminal.json',
    ]);
    // #610: the shortcuts' icons travel with the package.
    assert.deepEqual(
        await readFile(join(dir, 'grocery-pos.ico')),
        await readFile(join(here, 'icons', 'grocery-pos.ico')),
    );
    assert.deepEqual(await readFile(join(dir, 'root.crt')), rootA);
    const info = JSON.parse(await readFile(join(dir, 'terminal.json'), 'utf8'));
    assert.equal(info.rootSha256, sha(rootA));
    const readme = await readFile(join(dir, 'README.txt'), 'utf8');
    assert.match(readme, /-Mode join/);
    // #636: one double-click step; the old-package claim is the real check.
    assert.match(readme, /Double-click "Join Grocery POS\.cmd"/);
    assert.match(readme, /out of date and changes nothing/);
    assert.match(readme, /First copy this folder .* to this PC/);
    assert.match(readme, /Do not run it from a network drive or USB stick/);
    assert.doesNotMatch(readme, /thumbprint differs/);
    assert.doesNotMatch(readme, /-Mode rejoin/);
    assert.equal(
        await readFile(join(dir, 'Join Grocery POS.cmd'), 'utf8'),
        launcherText(),
    );
    assert.match(launcherText(), /^@echo off\r\n/);
    assert.match(
        launcherText(),
        /-File "%~dp0JoinTerminal\.ps1" -Mode join -Pause -Elevate\r\n$/,
    );
    assert.ok(Date.parse(info.madeAt) > 0);
    // #510: one normal Chrome profile, never Guest/Incognito, keep site data.
    assert.match(readme, /normal Default profile/);
    // #509: a new terminal identity strands an open shift.
    assert.match(readme, /new terminal identity/);
    assert.match(readme, /Never use a Guest or Incognito\r\nwindow/);
    assert.match(
        readme,
        /the terminal label,\r\nparked tickets, the current basket and any offline cash sales not\r\nyet synced/,
    );
    assert.match(
        readme,
        /never clear the browsing or site data for\r\nhttps:\/\//,
    );
    assert.match(readme, /Ctrl\+Shift\+Delete/);
    // #608: an expired main-PC root shows on every terminal at once.
    assert.match(
        readme,
        /every terminal shows "Your connection is not private"/,
    );
    assert.match(readme, /"could not reach the server"/);
    assert.match(
        readme,
        /run "Check Grocery POS", then "Renew local certificate"/,
    );
    assert.match(
        readme,
        /ask the vendor for a repair\), make a new terminal package/,
    );
    const script = await readFile(join(here, 'JoinTerminal.ps1'), 'utf8');
    assert.match(
        script,
        /\$shortcut\.Arguments = '--profile-directory=Default --new-window ' \+ \$url/,
    );
    assert.doesNotMatch(script, /--guest|--incognito/i);
    // #610: both terminal shortcuts carry their icon from the package.
    assert.match(
        script,
        /\$appIcon = Join-Path \$stateDir 'grocery-pos\.ico'[\s\S]*Remove-Item -LiteralPath \$appIcon[\s\S]*Copy-Item -LiteralPath \$packageIcon -Destination \$appIcon[\s\S]*\$shortcut\.IconLocation = \$appIcon \+ ',0'/,
    );
    assert.match(script, /\$info\.iconSha256\.PSObject\.Properties/);
    assert.deepEqual(
        info.iconSha256,
        Object.fromEntries(
            await Promise.all(
                [
                    'grocery-pos.ico',
                    'rejoin-grocery-pos.ico',
                    'grocery-pos-help.ico',
                ].map(async (f) => [f, sha(await readFile(join(dir, f)))]),
            ),
        ),
    );
    assert.match(
        script,
        /\$shortcut\.IconLocation = \(Join-Path \$here 'rejoin-grocery-pos\.ico'\) \+ ',0'/,
    );
    assert.deepEqual(await readdir(to), ['GroceryPOS-terminal-192.168.1.10']);
    await assert.rejects(
        writePackage({ dataRoot, to, lanIp: null, scriptDir: here }),
        /LAN terminals are off/,
    );
    await assert.rejects(
        writePackage({
            dataRoot: join(tmp, 'empty'),
            to,
            lanIp,
            scriptDir: here,
        }),
        /root certificate is missing/,
    );
});

test('package arguments', () => {
    assert.deepEqual(
        parseArgs(['package', '--data-root', 'D', '--to', 'E:\\']),
        {
            dataRoot: 'D',
            to: 'E:\\',
        },
    );
    assert.throws(() => parseArgs(['join']), /package/);
    assert.throws(() => parseArgs(['package', '--to', 'E:\\']), /required/);
    assert.throws(() => parseArgs(['package', '--x', '1']), /Unknown/);
});

test('JoinTerminal.ps1 follows the plan', async () => {
    const ps = await readFile(
        new URL('JoinTerminal.ps1', import.meta.url),
        'utf8',
    );
    assert.match(ps, /\[ValidateSet\('join', 'rejoin', 'leave'\)\]/);
    assert.match(ps, /Get-FileHash -Algorithm SHA256/);
    assert.match(ps, /certutil\.exe -addstore -f Root \$rootFile/);
    // Deleted by thumbprint only, never by name.
    assert.match(ps, /certutil\.exe -delstore Root \$Thumbprint/);
    assert.doesNotMatch(ps, /-delstore Root ['"]?Caddy/);
    assert.match(ps, /\/manualpeerlist:' \+ \$info\.lanIp \+ ',0x8'/);
    assert.match(ps, /Tls12/);
    assert.doesNotMatch(ps.replace(/<#[\s\S]*?#>/, ''), /health/);
    // The hash check comes before any change.
    assert.ok(ps.indexOf('Get-FileHash') < ps.indexOf('-addstore'));
    // #636: no refusal of another root; the stale check comes before any
    // change, names the folder, and a trust failure is told apart.
    assert.doesNotMatch(ps, /Use -Mode rejoin/);
    assert.match(ps, /WebExceptionStatus\]::TrustFailure/);
    assert.match(
        ps,
        /This package is out of date: .* over \$here and run Rejoin Grocery POS again/,
    );
    assert.match(
        ps,
        /Already joined to \$\(\$info\.serverUrl\); nothing changed\./,
    );
    assert.ok(
        ps.indexOf('Get-TrustFailureText $false) Nothing was changed') <
            ps.indexOf('-addstore'),
    );
    // The presented chain decides "out of date"; validation stays strict.
    assert.match(ps, /ServerCertificateValidationCallback/);
    assert.match(
        ps,
        /return \$errors -eq \[Net\.Security\.SslPolicyErrors\]::None/,
    );
    assert.match(ps, /'2\.5\.29\.35'/);
    assert.match(ps, /check this PC's date and time/i);
    assert.match(ps, /\$\(Get-Date\)/);
    assert.match(ps, /now uses a newer one/);
    assert.match(
        ps,
        /\[DateTimeOffset\]::Parse\(\$madeAt, \[Globalization\.CultureInfo\]::InvariantCulture\)/,
    );
    assert.ok(
        ps.indexOf('Already joined') < ps.lastIndexOf('Remove-Root $recorded'),
    );
    // The package folder is named before the administrator check (UAC).
    assert.ok(
        ps.indexOf('Using the terminal package in $here') <
            ps.indexOf('IsInRole'),
    );
    assert.match(ps, /-Verb RunAs -ArgumentList \$arguments/);
    const make = await readFile(
        new URL('MakeTerminalPackage.ps1', import.meta.url),
        'utf8',
    );
    assert.match(make, /-Verb RunAs/);
    assert.match(make, /'package', '--data-root'/);
    assert.match(make, /Certificate thumbprint: \$fingerprint/);
    assert.match(make, /compare/i);
    assert.match(ps, /X509Certificate2/);
    assert.match(ps, /compare/i);
    assert.ok(ps.indexOf('X509Certificate2') < ps.indexOf('-addstore'));
    assert.ok(
        ps.indexOf('Write-Host "Certificate thumbprint') <
            ps.indexOf('-addstore'),
    );
});

test('join refuses a root without exactly the critical canonical constraints (#605)', () => {
    const info = terminalInfo('192.168.1.10', rootA);
    const base = facts(info);
    for (const nameConstraints of [
        undefined,
        { critical: false, hex: NAME_CONSTRAINTS_HEX },
        { critical: true, hex: NAME_CONSTRAINTS_HEX.slice(0, -2) + 'ff' },
    ])
        assert.throws(
            () =>
                joinPlan({
                    mode: 'join',
                    info,
                    ...base,
                    actualRoot: { ...base.actualRoot, nameConstraints },
                }),
            /not name-constrained/,
        );
});

test('join and rejoin make the "Rejoin Grocery POS" shortcut; leave removes it (#605)', () => {
    const info = terminalInfo('192.168.1.10', rootA);
    for (const mode of ['join', 'rejoin'])
        assert.ok(
            joinPlan({ mode, info, ...facts(info) }).some(
                (s) => s.kind === 'rejoin-shortcut',
            ),
        );
    assert.ok(
        joinPlan({
            mode: 'leave',
            recorded: { thumbprint: info.rootThumbprint },
        }).some((s) => s.kind === 'remove-rejoin-shortcut'),
    );
});

test('JoinTerminal.ps1 ships the canonical constraints and checks them before any change (#605)', async () => {
    const ps = await readFile(
        new URL('JoinTerminal.ps1', import.meta.url),
        'utf8',
    );
    assert.ok(
        ps.includes(`$ExpectedNameConstraints = '${NAME_CONSTRAINTS_HEX}'`),
    );
    assert.match(ps, /\$_\.Oid\.Value -eq '2\.5\.29\.30'/);
    assert.match(ps, /\$nc\[0\]\.Critical/);
    assert.ok(
        ps.indexOf('Stop-Refused "root.crt is not name-constrained') <
            ps.indexOf('-addstore'),
    );
    // The rejoin shortcut: this script, -Mode join (#636), elevated; leave removes it.
    assert.match(ps, /Rejoin Grocery POS\.lnk/);
    assert.match(ps, /-Mode join -Pause/);
    assert.match(ps, /\$bytes\[0x15\] = \$bytes\[0x15\] -bor 0x20/);
    assert.match(
        ps,
        /foreach \(\$link in \(\$shortcuts \+ \$rejoinShortcuts\)\)/,
    );
});

test('the package carries the help; join copies it and makes "Grocery POS help" (#637)', async () => {
    const dataRoot = join(tmp, 'data-help');
    const paths = layout(dataRoot);
    await mkdir(dirname(caddyRootCertificate(paths)), { recursive: true });
    await writeFile(caddyRootCertificate(paths), rootA);
    const helpDir = await writeHelp(join(tmp, 'help-src'));
    const to = join(tmp, 'usb-help');
    const { dir, info } = await writePackage({
        dataRoot,
        to,
        lanIp: '192.168.1.10',
        scriptDir: here,
        helpDir,
    });
    assert.deepEqual(
        (await readdir(join(dir, 'help'))).sort(),
        [...HELP_FILES].sort(),
    );
    for (const file of HELP_FILES) {
        const bytes = await readFile(join(dir, 'help', file));
        assert.deepEqual(bytes, await readFile(join(helpDir, file)));
        assert.equal(info.helpSha256[file], sha(bytes));
    }
    const written = JSON.parse(
        await readFile(join(dir, 'terminal.json'), 'utf8'),
    );
    assert.deepEqual(written.helpSha256, info.helpSha256);
    const readme = await readFile(join(dir, 'README.txt'), 'utf8');
    assert.match(readme, /Full guide: "Grocery POS help" on this PC/);
    assert.match(readme, /works while the main PC is off/);

    // A release without its help is refused, nothing written.
    await rm(join(helpDir, 'RECOVERY.html'));
    await assert.rejects(
        writePackage({
            dataRoot,
            to: join(tmp, 'usb-nohelp'),
            lanIp: '192.168.1.10',
            scriptDir: here,
            helpDir,
        }),
        (error) =>
            error instanceof TerminalRefusedError &&
            /help file RECOVERY\.html is missing/.test(error.message),
    );
    await assert.rejects(readdir(join(tmp, 'usb-nohelp')));

    // JoinTerminal.ps1: checks each listed file, copies it to the state
    // folder, opens it from disk in Chrome (never the main PC's URL), and
    // leave removes the copy and the shortcuts.
    const script = await readFile(join(here, 'JoinTerminal.ps1'), 'utf8');
    assert.match(script, /\$info\.helpSha256\.PSObject\.Properties/);
    assert.match(script, /' does not match this package \(SHA-256 differs\)/);
    assert.match(script, /\$helpDir = Join-Path \$stateDir 'help'/);
    assert.match(script, /Desktop\\Grocery POS help\.lnk/);
    assert.match(script, /Start Menu\\Programs\\Grocery POS help\.lnk/);
    assert.match(
        script,
        /\$helpUri = \(\[System\.Uri\]\(Join-Path \$helpDir 'index\.html'\)\)\.AbsoluteUri/,
    );
    assert.match(
        script,
        /\$shortcut\.Arguments = '--profile-directory=Default --new-window "' \+ \$helpUri \+ '"'/,
    );
    assert.match(script, /\$shortcut\.IconLocation = \$helpIcon \+ ',0'/);
    assert.match(
        script,
        /\$shortcuts \+ \$rejoinShortcuts \+ \$helpShortcuts\)\) \{ Remove-Item[\s\S]*Remove-Item -LiteralPath \$helpDir -Recurse/,
    );
    // The help is checked before the first change and copied before TLS.
    const checkAt = script.indexOf('$info.helpSha256.PSObject.Properties');
    assert.ok(checkAt > 0);
    assert.ok(checkAt < script.indexOf('& certutil.exe -addstore'));
    assert.ok(checkAt < script.indexOf('if ($replacing) { Remove-Root'));
    const copyAt = script.indexOf('Rename-Item -LiteralPath $helpPartial');
    assert.ok(copyAt > 0);
    assert.ok(copyAt < script.lastIndexOf('Invoke-WebRequest'));
    assert.match(script, /Could not replace the old help/);
    // The rename waits out a scanner, a few times (#719).
    assert.match(
        script,
        /Rename-Item -LiteralPath \$helpPartial -NewName 'help' -ErrorAction Stop\s+break[\s\S]{0,120}-ge 10[\s\S]{0,160}Start-Sleep -Milliseconds 500/,
    );
    assert.match(
        script,
        /if \(-not \(Test-Path -LiteralPath \$helpIcon\)\) \{ \$complete = \$false \}/,
    );
    // A newer package's help makes an already-joined terminal incomplete.
    assert.match(
        script,
        /a newer package's help \(or a missing copy\) is not complete/,
    );
});
