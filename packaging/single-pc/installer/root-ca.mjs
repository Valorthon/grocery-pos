// The local root CA for the proxies (#605). Caddy's own `local_certs` root
// is unconstrained, so a leaked root.key could impersonate any HTTPS site
// on every PC that trusts it. This module makes our own root instead:
// ECDSA P-256, a CA with a critical nameConstraints extension that permits
// only `localhost` and the loopback and RFC 1918 addresses, valid for
// ROOT_CA_YEARS (owner decision 2026-12-06). It is written over exactly
// Caddy's storage paths (tls\data\caddy\pki\authorities\local\root.{crt,key}),
// which app.caddy names as the `pki` root, so backups and restore keep
// carrying it and Caddy re-issues its intermediate and leaves under it.
//
// Reading and checking a root needs no library (a small DER walker); making
// one uses @peculiar/x509, loaded from the release's API node_modules
// (Node's crypto cannot issue certificates).
import {
    X509Certificate,
    createPrivateKey,
    createPublicKey,
    randomBytes,
    webcrypto,
} from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import { renameBusy, rmBusy } from '../runtime/retry.mjs';

/** Root lifetime (owner decision 2026-12-06). */
export const ROOT_CA_YEARS = 3;
/** Diagnostics warn, and repair/upgrade rotate, this close to expiry
 *  (owner decision 2026-12-06). */
export const ROOT_CA_WARN_DAYS = 90;
export const ROOT_CA_SUBJECT = 'CN=Grocery POS Local Root CA, O=Grocery POS';
const DAY_MS = 24 * 3600 * 1000;

// ------------------------------------------------------------ DER

function length(n) {
    if (n < 0x80) return Buffer.from([n]);
    const bytes = [];
    while (n > 0) {
        bytes.unshift(n & 0xff);
        n >>= 8;
    }
    return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag, content) {
    return Buffer.concat([Buffer.from([tag]), length(content.length), content]);
}

const ipv4 = (address, prefix) => {
    const bytes = address.split('.').map(Number);
    const mask = [0, 1, 2, 3].map((i) => {
        const bits = Math.max(0, Math.min(8, prefix - i * 8));
        return (0xff << (8 - bits)) & 0xff;
    });
    return Buffer.from([...bytes, ...mask]);
};

/** The permitted subtrees: dNSName and iPAddress only (CryptoAPI rejects
 *  other forms). `-LanIp` may be any RFC 1918 address, so a LAN IP change
 *  needs no new root. */
export const PERMITTED = Object.freeze([
    { dns: 'localhost' },
    { ip: '127.0.0.1/32' },
    { ip: '::1/128' },
    { ip: '10.0.0.0/8' },
    { ip: '172.16.0.0/12' },
    { ip: '192.168.0.0/16' },
]);

function subtree(entry) {
    if (entry.dns) return tlv(0x30, tlv(0x82, Buffer.from(entry.dns, 'ascii')));
    const [address, bits] = entry.ip.split('/');
    const prefix = Number(bits);
    const value =
        address === '::1'
            ? Buffer.concat([
                  Buffer.from('00000000000000000000000000000001', 'hex'),
                  Buffer.alloc(16, 0xff),
              ])
            : ipv4(address, prefix);
    return tlv(0x30, tlv(0x87, value));
}

/** The canonical nameConstraints extension value (DER), the blob that
 *  JoinTerminal.ps1 and `terminal.mjs package` compare byte for byte. */
export const NAME_CONSTRAINTS = tlv(
    0x30,
    tlv(0xa0, Buffer.concat(PERMITTED.map(subtree))),
);
export const NAME_CONSTRAINTS_HEX = NAME_CONSTRAINTS.toString('hex');
const NAME_CONSTRAINTS_OID = Buffer.from('551d1e', 'hex'); // 2.5.29.30

function read(buf, off) {
    const tag = buf[off];
    let len = buf[off + 1];
    let start = off + 2;
    if (len & 0x80) {
        const n = len & 0x7f;
        if (n < 1 || n > 4) throw new Error('bad DER length');
        len = 0;
        for (let i = 0; i < n; i++) len = len * 256 + buf[start + i];
        start += n;
    }
    const end = start + len;
    if (tag === undefined || end > buf.length) throw new Error('bad DER');
    return { tag, start, end };
}

function children(buf, node) {
    const out = [];
    for (let off = node.start; off < node.end;) {
        const child = read(buf, off);
        out.push(child);
        off = child.end;
    }
    return out;
}

/**
 * The certificate's nameConstraints extension: `{ critical, value }` (value
 * the DER inside the extension's OCTET STRING), or null without one.
 */
export function nameConstraintsOf(der) {
    const cert = read(der, 0);
    const tbs = children(der, cert)[0];
    const wrapper = children(der, tbs).find((c) => c.tag === 0xa3);
    if (!wrapper) return null;
    const [list] = children(der, wrapper);
    for (const ext of children(der, list)) {
        const parts = children(der, ext);
        const oid = der.subarray(parts[0].start, parts[0].end);
        if (!oid.equals(NAME_CONSTRAINTS_OID)) continue;
        const critical =
            parts.length === 3 &&
            parts[1].tag === 0x01 &&
            der[parts[1].start] !== 0;
        const octets = parts.at(-1);
        return {
            critical,
            value: Buffer.from(der.subarray(octets.start, octets.end)),
        };
    }
    return null;
}

/** SHA-1 thumbprint, upper-case hex, as certutil and Cert:\ name it. */
export function thumbprintOf(cert) {
    return cert.fingerprint.replace(/:/g, '').toUpperCase();
}

/**
 * Checks a root certificate (PEM text, or null when absent):
 *   ok | expiring (within ROOT_CA_WARN_DAYS) | expired | missing |
 *   unreadable | not-ca | unconstrained | other-constraints
 * with its thumbprint and expiry when readable.
 */
export function inspectRoot(pem, now = new Date()) {
    if (pem === null || pem === undefined) return { status: 'missing' };
    let cert;
    try {
        cert = new X509Certificate(pem);
    } catch {
        return { status: 'unreadable' };
    }
    const notAfter = new Date(cert.validTo);
    const info = {
        thumbprint: thumbprintOf(cert),
        notAfter: notAfter.toISOString(),
        daysLeft: Math.floor((notAfter.getTime() - now.getTime()) / DAY_MS),
    };
    if (!cert.ca) return { status: 'not-ca', ...info };
    let constraints;
    try {
        constraints = nameConstraintsOf(cert.raw);
    } catch {
        return { status: 'unreadable', ...info };
    }
    if (!constraints) return { status: 'unconstrained', ...info };
    if (!constraints.critical || !constraints.value.equals(NAME_CONSTRAINTS))
        return { status: 'other-constraints', ...info };
    if (notAfter.getTime() <= now.getTime())
        return { status: 'expired', ...info };
    if (info.daysLeft < ROOT_CA_WARN_DAYS)
        return { status: 'expiring', ...info };
    return { status: 'ok', ...info };
}

// ------------------------------------------------------------ generation

/** @peculiar/x509 from an API directory's node_modules (the release's, or
 *  apps/api in the repository). */
export function loadX509(apiDir) {
    const load = createRequire(join(apiDir, 'package.json'));
    load('reflect-metadata');
    const x509 = load('@peculiar/x509');
    x509.cryptoProvider.set(webcrypto);
    return x509;
}

function addYears(date, years) {
    const next = new Date(date);
    next.setUTCFullYear(next.getUTCFullYear() + years);
    return next;
}

/** A new constrained root: `{ cert, key }` PEM (key as SEC1 "EC PRIVATE
 *  KEY", like Caddy's own). */
export async function generateRoot(x509, now = new Date()) {
    const alg = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
    const keys = await webcrypto.subtle.generateKey(alg, true, [
        'sign',
        'verify',
    ]);
    const serial = randomBytes(16);
    serial[0] &= 0x7f;
    serial[0] |= 0x10;
    const cert = await x509.X509CertificateGenerator.createSelfSigned({
        serialNumber: serial.toString('hex'),
        name: ROOT_CA_SUBJECT,
        // An hour back: a terminal clock slightly behind still accepts it.
        notBefore: new Date(now.getTime() - 3600 * 1000),
        notAfter: addYears(now, ROOT_CA_YEARS),
        signingAlgorithm: alg,
        keys,
        extensions: [
            new x509.BasicConstraintsExtension(true, 1, true),
            new x509.KeyUsagesExtension(
                x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign,
                true,
            ),
            await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
            new x509.Extension('2.5.29.30', true, NAME_CONSTRAINTS),
        ],
    });
    const pkcs8 = Buffer.from(
        await webcrypto.subtle.exportKey('pkcs8', keys.privateKey),
    );
    const key = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' })
        .export({ type: 'sec1', format: 'pem' })
        .toString();
    return { cert: cert.toString('pem') + '\n', key };
}

export function keyMatches(certPem, keyPem) {
    try {
        const fromKey = createPublicKey(createPrivateKey(keyPem)).export({
            type: 'spki',
            format: 'der',
        });
        const fromCert = new X509Certificate(certPem).publicKey.export({
            type: 'spki',
            format: 'der',
        });
        return fromKey.equals(fromCert);
    } catch {
        return false;
    }
}

/** root.crt/root.key under Caddy's storage, and what Caddy derives. */
export function rootFiles(caddyRoot) {
    return {
        cert: join(caddyRoot, 'root.crt'),
        key: join(caddyRoot, 'root.key'),
        intermediate: [
            join(caddyRoot, 'intermediate.crt'),
            join(caddyRoot, 'intermediate.key'),
        ],
    };
}

/** Leaf certificates Caddy issued from the local CA (chained to the old
 *  intermediate): deleted with it, so none is served after a new root. */
export function leafDirectory(caddyData) {
    return join(caddyData, 'caddy', 'certificates', 'local');
}

/** state\root-ca.json: old roots replaced here, kept so a resumed or later
 *  run can still remove their trust and diagnostics can look for them. */
export function recordPath(paths) {
    return join(paths.dirs.state, 'root-ca.json');
}

export async function readRecord(paths) {
    try {
        const parsed = JSON.parse(await readFile(recordPath(paths), 'utf8'));
        return {
            replaced: Array.isArray(parsed?.replaced) ? parsed.replaced : [],
        };
    } catch {
        return { replaced: [] };
    }
}

async function writeAtomic(path, text, mode = 0o600) {
    await writeFile(`${path}.tmp`, text, { mode });
    await renameBusy(`${path}.tmp`, path);
}

async function remember(paths, entry) {
    const record = await readRecord(paths);
    if (record.replaced.some((r) => r.thumbprint === entry.thumbprint)) return;
    record.replaced.push(entry);
    await mkdir(paths.dirs.state, { recursive: true });
    await writeAtomic(
        recordPath(paths),
        JSON.stringify(record, null, 2) + '\n',
    );
}

/** Thumbprints of replaced roots, oldest first, never the current root's
 *  (a restore may bring a recorded root back: it must stay trusted). */
export async function replacedThumbprints(paths) {
    const pem = await readFile(rootFiles(paths.caddyRoot).cert, 'utf8').catch(
        () => null,
    );
    const current = inspectRoot(pem).thumbprint;
    return (await readRecord(paths)).replaced
        .map((r) => r.thumbprint)
        .filter((t) => t !== current);
}

/** Drops a thumbprint from the record (the root is in use again). */
async function forget(paths, thumbprint) {
    const record = await readRecord(paths);
    const kept = record.replaced.filter((r) => r.thumbprint !== thumbprint);
    if (kept.length === record.replaced.length) return;
    await writeAtomic(
        recordPath(paths),
        JSON.stringify({ replaced: kept }, null, 2) + '\n',
    );
}

/**
 * Keeps a valid constrained root (status ok, its key present and matching),
 * else makes a new one over Caddy's paths. The old root's thumbprint is
 * recorded (state\root-ca.json) before anything is overwritten, so an
 * interrupted run still knows which trust to remove. Idempotent: a resumed
 * run finds the new root valid and keeps it.
 *
 * What the old root signed goes before the new one is written (#719): a
 * run that fails there leaves the old root, which Caddy completes again or
 * the next run replaces, never a new root with an old intermediate that
 * the next run would keep.
 *
 * `force` (#607, "Renew local certificate") replaces a valid root too,
 * with reason `renewed`.
 *
 * Returns `{ replaced, reason, oldThumbprint?, thumbprint, notAfter }`.
 */
export async function ensureConstrainedRoot(
    paths,
    { apiDir, x509, now = new Date(), log = () => {}, force = false } = {},
) {
    const files = rootFiles(paths.caddyRoot);
    const pem = await readFile(files.cert, 'utf8').catch(() => null);
    const keyPem = await readFile(files.key, 'utf8').catch(() => null);
    const found = inspectRoot(pem, now);
    const valid = found.status === 'ok' && keyPem && keyMatches(pem, keyPem);
    if (valid && !force) {
        await forget(paths, found.thumbprint);
        return {
            replaced: false,
            reason: 'ok',
            thumbprint: found.thumbprint,
            notAfter: found.notAfter,
        };
    }
    const reason = valid
        ? 'renewed'
        : found.status === 'ok'
          ? keyPem
              ? 'key-mismatch'
              : 'no-key'
          : found.status;
    if (found.thumbprint)
        await remember(paths, {
            thumbprint: found.thumbprint,
            reason,
            replacedAt: now.toISOString(),
        });
    const made = await generateRoot(x509 ?? loadX509(apiDir), now);
    await mkdir(paths.caddyRoot, { recursive: true, mode: 0o700 });
    // The intermediate's certificate before its key: Caddy makes a new pair
    // when the certificate is missing, but fails on a certificate alone.
    await rmBusy(leafDirectory(paths.caddyData), {
        recursive: true,
        force: true,
    });
    for (const file of files.intermediate) await rmBusy(file, { force: true });
    // The key first: root.crt is the marker a resumed run checks.
    await writeAtomic(files.key, made.key);
    await writeAtomic(files.cert, made.cert, 0o644);
    const fresh = inspectRoot(made.cert, now);
    log(
        `local CA: new name-constrained root ${fresh.thumbprint} (valid to ${fresh.notAfter.slice(0, 10)}; replaced: ${reason})`,
    );
    return {
        replaced: true,
        reason,
        ...(found.thumbprint ? { oldThumbprint: found.thumbprint } : {}),
        thumbprint: fresh.thumbprint,
        notAfter: fresh.notAfter,
    };
}

/** What the installer, upgrade and restore print after replacing a root
 *  that terminals may have trusted. */
export const REJOIN_NOTICE =
    'The local certificate authority was replaced. Rejoin every terminal: make a new terminal package ("Make terminal package") and run "Rejoin Grocery POS" on each terminal now; until then they cannot connect.';
