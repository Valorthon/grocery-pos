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
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { layout } from '../runtime/layout.mjs';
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
} from './terminal.mjs';

const here = dirname(fileURLToPath(import.meta.url));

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
            '/dev/null',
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
        new URL('../../../apps/api', import.meta.url).pathname,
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

test('join with another recorded root is refused; rejoin replaces it by thumbprint', () => {
    const old = terminalInfo('192.168.1.10', rootA);
    const info = terminalInfo('192.168.1.20', rootB);
    const recorded = {
        thumbprint: old.rootThumbprint,
        serverUrl: old.serverUrl,
    };
    assert.throws(
        () =>
            joinPlan({
                mode: 'join',
                info,
                ...facts(info),
                recorded,
            }),
        /Use rejoin/,
    );
    const steps = joinPlan({
        mode: 'rejoin',
        info,
        ...facts(info),
        recorded,
    });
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
                mode: 'rejoin',
                info,
                actualRootSha256: old.rootSha256,
                recorded,
            }),
        /SHA-256 differs/,
    );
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
    });
    assert.equal(dir, join(to, 'GroceryPOS-terminal-192.168.1.10'));
    assert.deepEqual((await readdir(dir)).sort(), [
        'JoinTerminal.ps1',
        'README.txt',
        'grocery-pos.ico',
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
                ['grocery-pos.ico', 'rejoin-grocery-pos.ico'].map(async (f) => [
                    f,
                    sha(await readFile(join(dir, f))),
                ]),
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
    assert.ok(
        ps.indexOf('Use -Mode rejoin') <
            ps.lastIndexOf('Remove-Root $recorded'),
    );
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
    // The rejoin shortcut: this script, -Mode rejoin, elevated; leave removes it.
    assert.match(ps, /Rejoin Grocery POS\.lnk/);
    assert.match(ps, /-Mode rejoin -Pause/);
    assert.match(ps, /\$bytes\[0x15\] = \$bytes\[0x15\] -bor 0x20/);
    assert.match(
        ps,
        /foreach \(\$link in \(\$shortcuts \+ \$rejoinShortcuts\)\)/,
    );
});
