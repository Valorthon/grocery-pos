// The name-constrained local root CA (#605).
import assert from 'node:assert/strict';
import { X509Certificate, createPrivateKey, webcrypto } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import fsPromises, {
    mkdir,
    mkdtemp,
    readFile,
    rm,
    stat,
    writeFile,
} from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { connect, createServer } from 'node:tls';
import { layout } from '../runtime/layout.mjs';
import {
    NAME_CONSTRAINTS,
    NAME_CONSTRAINTS_HEX,
    ROOT_CA_WARN_DAYS,
    ROOT_CA_YEARS,
    ensureConstrainedRoot,
    generateRoot,
    inspectRoot,
    loadX509,
    nameConstraintsOf,
    readRecord,
    replacedThumbprints,
} from './root-ca.mjs';

const X509 = loadX509(
    fileURLToPath(new URL('../../../apps/api', import.meta.url)),
);
const ALG = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
const DAY = 86400000;
const dirs = [];
after(async () => {
    for (const d of dirs) await rm(d, { recursive: true, force: true });
});

async function scratch() {
    const dir = await mkdtemp(join(tmpdir(), 'gpos-ca-'));
    dirs.push(dir);
    return layout(dir);
}

async function selfSigned(extensions, { notAfter } = {}) {
    const keys = await webcrypto.subtle.generateKey(ALG, true, [
        'sign',
        'verify',
    ]);
    const cert = await X509.X509CertificateGenerator.createSelfSigned({
        serialNumber: '01',
        name: 'CN=Other Root',
        notBefore: new Date(Date.now() - DAY),
        notAfter: notAfter ?? new Date(Date.now() + 1000 * DAY),
        signingAlgorithm: ALG,
        keys,
        extensions,
    });
    return cert.toString('pem');
}

const caExt = () => new X509.BasicConstraintsExtension(true, 1, true);

test('the canonical blob permits exactly localhost, loopback and RFC 1918, as dNSName/iPAddress', () => {
    assert.equal(
        NAME_CONSTRAINTS_HEX,
        '3063a061' +
            '300b82096c6f63616c686f7374' +
            '300a87087f000001ffffffff' +
            '3022872000000000000000000000000000000001ffffffffffffffffffffffffffffffff' +
            '300a87080a000000ff000000' +
            '300a8708ac100000fff00000' +
            '300a8708c0a80000ffff0000',
    );
});

test('a generated root is a P-256 CA, critically constrained, valid for the owner-decided 3 years', async () => {
    const now = new Date('2026-12-06T00:00:00Z');
    const made = await generateRoot(X509, now);
    const cert = new X509Certificate(made.cert);
    assert.equal(cert.ca, true);
    assert.equal(cert.publicKey.asymmetricKeyDetails.namedCurve, 'prime256v1');
    assert.equal(ROOT_CA_YEARS, 3);
    assert.equal(
        new Date(cert.validTo).toISOString(),
        '2029-12-06T00:00:00.000Z',
    );
    const nc = nameConstraintsOf(cert.raw);
    assert.equal(nc.critical, true);
    assert.ok(nc.value.equals(NAME_CONSTRAINTS));
    assert.match(made.key, /^-----BEGIN EC PRIVATE KEY-----/);
    assert.ok(createPrivateKey(made.key));
    assert.equal(inspectRoot(made.cert, now).status, 'ok');
});

test('inspectRoot: missing, unreadable, not a CA, unconstrained, other or non-critical constraints, expiring, expired', async () => {
    assert.equal(inspectRoot(null).status, 'missing');
    assert.equal(inspectRoot('garbage').status, 'unreadable');
    assert.equal(
        inspectRoot(
            await selfSigned([new X509.BasicConstraintsExtension(false)]),
        ).status,
        'not-ca',
    );
    assert.equal(
        inspectRoot(await selfSigned([caExt()])).status,
        'unconstrained',
    );
    assert.equal(
        inspectRoot(
            await selfSigned([
                caExt(),
                new X509.Extension('2.5.29.30', false, NAME_CONSTRAINTS),
            ]),
        ).status,
        'other-constraints',
    );
    const wider = Buffer.from(NAME_CONSTRAINTS);
    wider[wider.length - 3] = 0x00; // 192.168.0.0/8
    assert.equal(
        inspectRoot(
            await selfSigned([
                caExt(),
                new X509.Extension('2.5.29.30', true, wider),
            ]),
        ).status,
        'other-constraints',
    );
    const now = new Date('2026-12-06T00:00:00Z');
    const made = await generateRoot(X509, now);
    const late = new Date(
        Date.parse('2029-12-06T00:00:00Z') - (ROOT_CA_WARN_DAYS - 1) * DAY,
    );
    assert.equal(inspectRoot(made.cert, late).status, 'expiring');
    assert.equal(
        inspectRoot(made.cert, new Date('2029-12-07T00:00:00Z')).status,
        'expired',
    );
});

async function leaf(root, rootKeyPem, san) {
    const keys = await webcrypto.subtle.generateKey(ALG, true, [
        'sign',
        'verify',
    ]);
    const signingKey = await webcrypto.subtle.importKey(
        'pkcs8',
        createPrivateKey(rootKeyPem).export({ type: 'pkcs8', format: 'der' }),
        ALG,
        false,
        ['sign'],
    );
    const cert = await X509.X509CertificateGenerator.create({
        serialNumber: '02',
        subject: 'CN=leaf',
        issuer: new X509.X509Certificate(root).subject,
        notBefore: new Date(Date.now() - DAY),
        notAfter: new Date(Date.now() + DAY),
        signingAlgorithm: ALG,
        publicKey: keys.publicKey,
        signingKey,
        extensions: [new X509.SubjectAlternativeNameExtension([san])],
    });
    const key = createPrivateKey({
        key: Buffer.from(
            await webcrypto.subtle.exportKey('pkcs8', keys.privateKey),
        ),
        format: 'der',
        type: 'pkcs8',
    }).export({ type: 'pkcs8', format: 'pem' });
    return { cert: cert.toString('pem'), key };
}

async function handshake(root, served, servername) {
    const server = createServer({ cert: served.cert, key: served.key }, (s) =>
        s.end(),
    ).listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
        const socket = connect({
            host: '127.0.0.1',
            port: server.address().port,
            ca: root,
            servername,
            checkServerIdentity: () => undefined,
        });
        try {
            await once(socket, 'secureConnect');
            return 'ok';
        } catch (error) {
            return `${error.code} ${error.message}`;
        } finally {
            socket.destroy();
        }
    } finally {
        server.close();
    }
}

test('the constraints are enforced: a localhost or private-IP leaf verifies, an example.com leaf is refused', async () => {
    const made = await generateRoot(X509);
    assert.equal(
        await handshake(
            made.cert,
            await leaf(made.cert, made.key, {
                type: 'dns',
                value: 'localhost',
            }),
            'localhost',
        ),
        'ok',
    );
    assert.equal(
        await handshake(
            made.cert,
            await leaf(made.cert, made.key, {
                type: 'ip',
                value: '192.168.1.20',
            }),
        ),
        'ok',
    );
    const refused = await handshake(
        made.cert,
        await leaf(made.cert, made.key, { type: 'dns', value: 'example.com' }),
        'example.com',
    );
    assert.match(String(refused), /SUBTREE|NAME_CONSTRAINT/i);
});

test('ensureConstrainedRoot makes, keeps, records and replaces; a crash between key and cert resumes', async () => {
    const paths = await scratch();
    const first = await ensureConstrainedRoot(paths, { x509: X509 });
    assert.equal(first.replaced, true);
    assert.equal(first.reason, 'missing');
    assert.equal(first.oldThumbprint, undefined);
    const again = await ensureConstrainedRoot(paths, { x509: X509 });
    assert.deepEqual(
        [again.replaced, again.thumbprint],
        [false, first.thumbprint],
    );
    assert.deepEqual((await readRecord(paths)).replaced, []);

    // Key lost (or written by a run that then crashed): a new pair.
    await rm(join(paths.caddyRoot, 'root.key'));
    const nokey = await ensureConstrainedRoot(paths, { x509: X509 });
    assert.equal(nokey.reason, 'no-key');
    assert.notEqual(nokey.thumbprint, first.thumbprint);

    // An unconstrained root: recorded before anything is overwritten.
    const old = await selfSigned([caExt()]);
    await writeFile(join(paths.caddyRoot, 'root.crt'), old);
    await mkdir(join(paths.caddyData, 'caddy', 'certificates', 'local'), {
        recursive: true,
    });
    const replaced = await ensureConstrainedRoot(paths, { x509: X509 });
    assert.equal(replaced.reason, 'unconstrained');
    assert.equal(replaced.oldThumbprint, inspectRoot(old).thumbprint);
    await assert.rejects(
        stat(join(paths.caddyData, 'caddy', 'certificates', 'local')),
    );
    assert.deepEqual(
        (await readRecord(paths)).replaced.map((r) => [r.thumbprint, r.reason]),
        [
            [first.thumbprint, 'no-key'],
            [inspectRoot(old).thumbprint, 'unconstrained'],
        ],
    );
    // The same old root seen again (a resumed run) is recorded once.
    await writeFile(join(paths.caddyRoot, 'root.crt'), old);
    await ensureConstrainedRoot(paths, { x509: X509 });
    const thumbs = (await readRecord(paths)).replaced.map((r) => r.thumbprint);
    assert.equal(
        thumbs.filter((t) => t === inspectRoot(old).thumbprint).length,
        1,
    );
    assert.equal(
        inspectRoot(await readFile(join(paths.caddyRoot, 'root.crt'), 'utf8'))
            .status,
        'ok',
    );
});

// Every write and delete of a replacement, in order.
const STEPS = [
    ['rename', 'root-ca.json'],
    ['rm', 'local'],
    ['rm', 'intermediate.crt'],
    ['rm', 'intermediate.key'],
    ['rename', 'root.key'],
    ['rename', 'root.crt'],
];
for (const force of [true, false]) {
    for (const [index, [name, file]] of STEPS.entries()) {
        test(`a run that fails at ${name} ${file} is completed by the next one (${force ? 'renewal' : 'replacement'}, #719)`, async () => {
            const paths = await scratch();
            const at = (f) => join(paths.caddyRoot, f);
            const leaves = join(
                paths.caddyData,
                'caddy',
                'certificates',
                'local',
            );
            // A renewal of a valid root, or an unconstrained one replaced.
            const old = force
                ? (await ensureConstrainedRoot(paths, { x509: X509 }))
                      .thumbprint
                : undefined;
            if (!force) {
                await mkdir(paths.caddyRoot, { recursive: true });
                await writeFile(at('root.crt'), await selfSigned([caExt()]));
                await writeFile(at('root.key'), 'old');
            }
            await mkdir(leaves, { recursive: true });
            await writeFile(at('intermediate.crt'), 'old');
            await writeFile(at('intermediate.key'), 'old');

            const real = { rename: fsPromises.rename, rm: fsPromises.rm };
            const seen = [];
            for (const op of ['rename', 'rm'])
                fsPromises[op] = async (path, ...rest) => {
                    const target = basename(op === 'rename' ? rest[0] : path);
                    seen.push([op, target]);
                    if (op === name && target === file)
                        throw Object.assign(new Error('EIO'), { code: 'EIO' });
                    return real[op](path, ...rest);
                };
            syncBuiltinESMExports();
            try {
                await assert.rejects(
                    ensureConstrainedRoot(paths, { x509: X509, force }),
                    /EIO/,
                );
            } finally {
                Object.assign(fsPromises, real);
                syncBuiltinESMExports();
            }
            assert.deepEqual(seen, STEPS.slice(0, index + 1));

            // The next ordinary run, as install, repair or upgrade does.
            const next = await ensureConstrainedRoot(paths, { x509: X509 });
            const now = inspectRoot(await readFile(at('root.crt'), 'utf8'));
            assert.equal(now.status, 'ok');
            assert.equal(now.thumbprint, next.thumbprint);
            if (next.replaced) {
                assert.ok(!existsSync(at('intermediate.crt')));
                assert.ok(!existsSync(at('intermediate.key')));
                assert.ok(!existsSync(leaves));
            } else {
                // Only the untouched old root may be kept, and never beside
                // an intermediate certificate without its key.
                assert.equal(next.thumbprint, old);
                assert.ok(
                    !existsSync(at('intermediate.crt')) ||
                        existsSync(at('intermediate.key')),
                );
            }
        });
    }
}

test('a recorded root that comes back valid (a restore) is kept trusted and dropped from the record', async () => {
    const paths = await scratch();
    const a = await ensureConstrainedRoot(paths, { x509: X509 });
    const crt = await readFile(join(paths.caddyRoot, 'root.crt'), 'utf8');
    const key = await readFile(join(paths.caddyRoot, 'root.key'), 'utf8');
    // A is replaced (its key went missing), then a restore brings A back.
    await rm(join(paths.caddyRoot, 'root.key'));
    await ensureConstrainedRoot(paths, { x509: X509 });
    assert.ok((await replacedThumbprints(paths)).includes(a.thumbprint));
    await writeFile(join(paths.caddyRoot, 'root.crt'), crt);
    await writeFile(join(paths.caddyRoot, 'root.key'), key);
    // Before any run, the current root is never offered for removal.
    assert.ok(!(await replacedThumbprints(paths)).includes(a.thumbprint));
    const kept = await ensureConstrainedRoot(paths, { x509: X509 });
    assert.deepEqual([kept.replaced, kept.thumbprint], [false, a.thumbprint]);
    assert.ok(
        !(await readRecord(paths)).replaced.some(
            (r) => r.thumbprint === a.thumbprint,
        ),
    );
});
