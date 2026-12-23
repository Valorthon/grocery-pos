// Test-only helper for the real-MongoDB single-PC suites (#366): each
// suite waits until the installation ports are free before it starts and
// after it stops its services, so a slow mongod/API shutdown from one suite
// or test can never be mistaken for the next one's service. Named
// *.test.mjs so the bundle never ships it; it defines no tests.
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { connect } from 'node:net';
import { aclProblems, aclQuery, realExec } from '../backup/acl.mjs';
import { DB_USERS, PORTS, LOOPBACK } from './layout.mjs';

const { MongoClient } = createRequire(
    new URL('../../../apps/api/package.json', import.meta.url),
)('mongoose').mongo;

function listening(port) {
    return new Promise((done) => {
        const socket = connect({ host: LOOPBACK, port });
        socket.setTimeout(1000);
        socket.once('connect', () => {
            socket.destroy();
            done(true);
        });
        socket.once('timeout', () => {
            socket.destroy();
            done(true);
        });
        socket.once('error', () => done(false));
    });
}

/** Resolves once nothing listens on the MongoDB and API ports. */
export async function waitPortsFree(
    ports = [PORTS.mongo, PORTS.api],
    { timeoutMs = 60000 } = {},
) {
    const end = Date.now() + timeoutMs;
    for (;;) {
        const busy = [];
        for (const port of ports) if (await listening(port)) busy.push(port);
        if (!busy.length) return;
        if (Date.now() > end)
            throw new Error(
                `Ports still in use after ${timeoutMs} ms: ${busy.join(', ')}.`,
            );
        await new Promise((r) => setTimeout(r, 250));
    }
}

/** `shutdown` as root, as the Windows service manager's stop ends mongod. */
export async function shutdownMongod(paths) {
    const client = new MongoClient(
        `mongodb://${LOOPBACK}:${PORTS.mongo}/?directConnection=true`,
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
        await client.connect();
        // It drops the connection instead of answering.
        await client
            .db('admin')
            .command({ shutdown: 1 })
            .catch(() => {});
    } finally {
        await client.close().catch(() => {});
    }
}

/**
 * Stops an installation's mongod cleanly and waits for its exit. Windows has
 * no SIGTERM: `kill` there is TerminateProcess, a crash (#719).
 */
export async function stopMongod(child, paths) {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    if (process.platform === 'win32') await shutdownMongod(paths);
    else child.kill('SIGTERM');
    await exited;
}

/** The addresses a port listens on (Linux and Windows), sorted. */
export async function listeners(port) {
    if (process.platform === 'win32')
        return execFileSync(
            'powershell.exe',
            [
                '-NoProfile',
                '-NonInteractive',
                '-Command',
                `Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue | ForEach-Object { $_.LocalAddress }; exit 0`,
            ],
            { encoding: 'utf8', windowsHide: true },
        )
            .split(/\r?\n/)
            .filter(Boolean)
            .sort();
    const hex = port.toString(16).toUpperCase().padStart(4, '0');
    const found = [];
    for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
        const text = await readFile(file, 'utf8').catch(() => '');
        for (const line of text.split('\n').slice(1)) {
            const [, local, , st] = line.trim().split(/\s+/);
            if (st !== '0A' || !local?.endsWith(`:${hex}`)) continue;
            const address = local.split(':')[0];
            // IPv4 is little-endian hex; IPv6 is only ever compared.
            found.push(
                address.length === 8
                    ? address
                          .match(/../g)
                          .reverse()
                          .map((b) => parseInt(b, 16))
                          .join('.')
                    : address,
            );
        }
    }
    return found.sort();
}

/** Windows: who but SYSTEM and Administrators has any right on a path. */
export const windowsGrants = (path) =>
    aclProblems(JSON.parse(realExec(...aclQuery(path)))).filter((p) =>
        p.startsWith('grants '),
    );
