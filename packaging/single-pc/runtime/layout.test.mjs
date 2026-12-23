import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fsPromises, {
    mkdtemp,
    mkdir,
    readdir,
    rm,
    writeFile,
} from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
    DIRECTORIES,
    LAN_SERVICE,
    ORIGIN,
    PORTS,
    SECRET_FILES,
    SERVICES,
    apiEnv,
    databaseUrl,
    isPrivateIpv4,
    lanOrigin,
    parseLanIp,
    layout,
    mongodConfig,
    runtimeManifest,
    secretPattern,
    quoteArgument,
    serviceDefinitions,
    winswXml,
} from './layout.mjs';
import {
    RefusedError,
    acquireLock,
    parseArgs,
    provision,
    releaseLock,
    removeLockLeftovers,
} from './provision.mjs';
import { renameBusy, retryBusy, rmBusy } from './retry.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { open, readFile } from 'node:fs/promises';

const root = join(tmpdir(), 'gpos-data');
const paths = layout(root);
const secrets = {
    mongoApiPassword: 'a'.repeat(64),
    cookieSecret: 'c'.repeat(64),
    jwtSecret: 'j'.repeat(64),
};

test('layout keeps persistent state in separate directories under one root', () => {
    assert.deepEqual(Object.keys(paths.dirs).sort(), [
        'backups',
        'config',
        'database',
        'logs',
        'secrets',
        'state',
        'tls',
    ]);
    for (const path of Object.values(paths.secrets))
        assert.ok(path.startsWith(paths.dirs.secrets));
    assert.ok(paths.apiEnv.startsWith(paths.dirs.secrets));
    assert.ok(paths.caddyData.startsWith(paths.dirs.tls));
    for (const name of ['secrets', 'database', 'tls', 'state', 'backups'])
        assert.equal(DIRECTORIES[name].private, true);
});

test('mongod is an authenticated single-node replica set on IPv4 loopback only', () => {
    const config = mongodConfig(paths);
    assert.deepEqual(config.net, {
        bindIp: '127.0.0.1',
        port: PORTS.mongo,
        ipv6: false,
    });
    assert.equal(config.security.authorization, 'enabled');
    assert.equal(config.security.keyFile, paths.secrets.mongoKeyfile);
    assert.equal(config.replication.replSetName, 'gpos');
    assert.equal(config.storage.wiredTiger, undefined);
    assert.equal(
        mongodConfig(paths, { cacheSizeGB: 0.5 }).storage.wiredTiger
            .engineConfig.cacheSizeGB,
        0.5,
    );
});

test('API env is single-pc on loopback with the local origin and no domain', () => {
    const env = Object.fromEntries(
        apiEnv(paths, secrets)
            .split('\n')
            .filter((line) => line && !line.startsWith('#'))
            .map((line) => line.split(/=(.*)/s).slice(0, 2)),
    );
    assert.equal(env.APP_ENV, 'single-pc');
    assert.equal(env.HOST, '127.0.0.1');
    assert.equal(env.PORT, String(PORTS.api));
    assert.equal(env.FRONTEND_URL, ORIGIN);
    assert.equal(env.DOMAIN, '');
    assert.notEqual(env.JWT_SECRET, env.COOKIE_SECRET);
    assert.equal(env.HEALTH_DISK_PATH, root);
    assert.match(
        env.DATABASE_URL,
        /^mongodb:\/\/gpos_api:a{64}@127\.0\.0\.1:27018\/grocery\?authSource=admin&directConnection=true$/,
    );
    assert.throws(() =>
        apiEnv(paths, { ...secrets, jwtSecret: 'x\nAPP_ENV=dev' }),
    );
    assert.throws(() => databaseUrl('u', 'p@ss'));
});

test('LAN terminals: LAN_ORIGIN, runtime manifest and the proxy LAN site (#396)', async () => {
    const env = (options) =>
        Object.fromEntries(
            apiEnv(paths, secrets, options)
                .split('\n')
                .filter((line) => line && !line.startsWith('#'))
                .map((line) => line.split(/=(.*)/s).slice(0, 2)),
        );
    assert.equal(env().LAN_ORIGIN, undefined);
    assert.equal(
        env({ lanIp: '192.168.1.10' }).LAN_ORIGIN,
        'https://192.168.1.10:1443',
    );
    assert.equal(env({ lanIp: '192.168.1.10' }).HOST, '127.0.0.1');
    assert.throws(() => apiEnv(paths, secrets, { lanIp: '8.8.8.8' }));
    assert.equal(lanOrigin(null), null);
    assert.deepEqual(
        [
            runtimeManifest(paths, { installationId: 'id' }).lanIp,
            runtimeManifest(
                paths,
                { installationId: 'id' },
                { lanIp: '10.1.2.3' },
            ).lanOrigin,
        ],
        [null, 'https://10.1.2.3:1443'],
    );
    for (const ok of [
        '10.0.0.1',
        '172.16.0.1',
        '172.31.255.254',
        '192.168.1.10',
    ])
        assert.ok(isPrivateIpv4(ok), ok);
    for (const bad of [
        '127.0.0.1',
        '169.254.1.1',
        '172.15.0.1',
        '100.64.0.1',
        '0.0.0.0',
        '1.2.3',
        '10.0.0.01',
    ])
        assert.ok(!isPrivateIpv4(bad), bad);
    assert.equal(parseLanIp(' none '), null);
    assert.equal(parseLanIp(''), null);

    // The LAN proxy is its own service, only with a LAN IP (#396).
    assert.deepEqual(
        serviceDefinitions(paths, '/r').map((d) => d.name),
        Object.values(SERVICES),
    );
    const defs = serviceDefinitions(paths, '/r', { lanIp: '192.168.1.10' });
    assert.deepEqual(
        defs.map((d) => d.name),
        [...Object.values(SERVICES), LAN_SERVICE],
    );
    const proxy = defs.find((d) => d.name === SERVICES.proxy);
    const lan = defs.find((d) => d.name === LAN_SERVICE);
    assert.equal(proxy.env.GPOS_LAN_IP, undefined);
    assert.deepEqual(proxy.arguments.slice(0, 3), [
        'run',
        '--config',
        join('/r', 'caddy', 'Caddyfile'),
    ]);
    assert.deepEqual(lan.arguments.slice(0, 3), [
        'run',
        '--config',
        join('/r', 'caddy', 'Caddyfile.lan'),
    ]);
    assert.equal(lan.env.GPOS_LAN_IP, '192.168.1.10');
    // Same TLS storage: one root for both sites.
    assert.equal(lan.env.XDG_DATA_HOME, proxy.env.XDG_DATA_HOME);
    assert.deepEqual(lan.dependsOn, [SERVICES.proxy]);
    assert.equal(lan.optional, true);
    assert.equal(lan.logDirectory, paths.proxyLanLogs);
    assert.match(
        winswXml(lan),
        /<onfailure action="restart" delay="60 sec"\/>/,
    );
    assert.throws(() => serviceDefinitions(paths, '/r', { lanIp: '0.0.0.0' }));

    const read = async (name) =>
        (await readFile(new URL(`../caddy/${name}`, import.meta.url), 'utf8'))
            .split('\n')
            .filter((line) => !line.trim().startsWith('#'))
            .join('\n');
    const local = await read('Caddyfile');
    const lanFile = await read('Caddyfile.lan');
    const shared = await read('app.caddy');
    for (const text of [local, lanFile, shared])
        // Every bind is explicit; never a wildcard or a global default.
        assert.doesNotMatch(text, /default_bind|0\.0\.0\.0|\[::\]/);
    for (const text of [local, lanFile])
        assert.match(text, /^import app\.caddy$/m);
    assert.match(
        local,
        /^https:\/\/localhost:1443 \{\n\tbind 127\.0\.0\.1 \[::1\]\n\timport gpos_app\n\}$/m,
    );
    // The localhost proxy never serves or imports the LAN site.
    assert.doesNotMatch(local, /LAN_IP|Caddyfile\.lan|lan/i);
    assert.match(lanFile, /^https:\/\/\{\$GPOS_LAN_IP\}:1443 \{$/m);
    assert.match(lanFile, /^\tbind \{\$GPOS_LAN_IP\}$/m);
    assert.match(lanFile, /handle \/v1\/health\* \{\n\t\trespond 404/);
    assert.doesNotMatch(lanFile, /localhost|127\.0\.0\.1|::1/);
    // Same-origin per site: the report endpoint is relative.
    assert.match(
        shared,
        /Reporting-Endpoints "csp-endpoint=\\"\/v1\/csp-report\\""/,
    );
    assert.doesNotMatch(shared, /https:\/\/localhost:1443\/v1/);
    // #508: both sites are TCP only (no HTTP/3 on UDP 1443).
    assert.match(shared, /\n\tservers \{\n\t\tprotocols h1 h2\n\t\}\n/);
    for (const text of [local, lanFile, shared])
        assert.doesNotMatch(text, /\bh3\b|protocols[^\n]*h2c/);
});

test('generated secrets match their stored format, and a damaged one does not', () => {
    for (const spec of Object.values(SECRET_FILES)) {
        const pattern = secretPattern(spec);
        const sample = Buffer.alloc(spec.bytes, 7).toString(spec.encoding);
        assert.match(sample, pattern);
        assert.doesNotMatch(sample.slice(1), pattern);
    }
    // MongoDB accepts keyfiles of 6-1024 base64 characters.
    assert.ok(Math.ceil((SECRET_FILES.mongoKeyfile.bytes * 4) / 3) <= 1024);
});

test('services start DB, API, proxy in dependency order with unbounded backoff restarts', () => {
    const release = join(tmpdir(), 'release', '1.0.0');
    const [mongo, api, proxy] = serviceDefinitions(paths, release);
    assert.deepEqual(
        [mongo.name, api.name, proxy.name],
        [SERVICES.mongo, SERVICES.api, SERVICES.proxy],
    );
    assert.deepEqual(api.dependsOn, [SERVICES.mongo]);
    assert.deepEqual(proxy.dependsOn, [SERVICES.api]);
    assert.equal(api.arguments[0], `--env-file=${paths.apiEnv}`);
    assert.equal(proxy.env.XDG_DATA_HOME, paths.caddyData);
    assert.ok(proxy.env.GPOS_CLIENT_ROOT.startsWith(release));
    // Binaries in the release, state in the data root.
    for (const service of [mongo, api, proxy])
        assert.ok(service.executable.startsWith(release));
    const xml = winswXml(api);
    assert.match(xml, /<depend>GroceryPOS-MongoDB<\/depend>/);
    assert.doesNotMatch(xml, /<onfailure action="none"\/>/);
    assert.match(
        xml,
        /<onfailure action="restart" delay="60 sec"\/>\n  <resetfailure>/,
    );
    assert.match(xml, /<resetfailure>1 hour<\/resetfailure>/);
    assert.match(xml, /<stoptimeout>30 sec<\/stoptimeout>/);
    assert.doesNotMatch(xml, /SECRET|PASSWORD|mongodb:\/\//);
    assert.throws(() => winswXml(mongo));
    const manifest = JSON.stringify(
        runtimeManifest(paths, { installationId: 'id' }),
    );
    assert.doesNotMatch(manifest, /a{64}|c{64}|j{64}/);
});

test('CLI takes no credentials or DB URL and needs absolute paths', () => {
    const args = ['--data-root', root, '--mongod', 'mongod', '--api', 'api'];
    assert.equal(parseArgs(args).dataRoot, root);
    assert.equal(
        parseArgs([...args, '--cache-size-gb', '0.5']).cacheSizeGB,
        0.5,
    );
    for (const invalid of [
        args.slice(2),
        ['--data-root', 'relative', ...args.slice(2)],
        [...args, '--database-url', 'mongodb://x'],
        [...args, '--password', 'x'],
        [...args, '--api', 'other'],
        [...args, '--cache-size-gb', '0.1'],
        [...args, '--store-timezone', 'Not/AZone'],
        [...args, '--cache-size-gb'],
    ])
        assert.throws(() => parseArgs(invalid));
});

test('a foreign or incompatible data root is refused unchanged', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gpos-runtime-test-'));
    try {
        const options = { dataRoot: dir, mongod: 'none', api: 'none' };
        await writeFile(join(dir, 'customer.txt'), 'keep');
        await assert.rejects(provision(options), RefusedError);
        assert.deepEqual(await readdir(dir), ['customer.txt']);

        await rm(join(dir, 'customer.txt'));
        await mkdir(join(dir, 'state'));
        await writeFile(join(dir, 'state', 'install.json'), '{"schema":99}');
        await mkdir(join(dir, 'database'));
        await writeFile(join(dir, 'database', 'WiredTiger'), 'x');
        await assert.rejects(provision(options), /schema 99/);
        await writeFile(join(dir, 'state', 'install.json'), '{not json');
        await assert.rejects(provision(options), RefusedError);
        assert.deepEqual((await readdir(dir)).sort(), ['database', 'state']);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('concurrent runs on an empty root create exactly one installation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gpos-race-'));
    try {
        const logs = [];
        const runs = Array.from({ length: 6 }, () =>
            provision(
                {
                    dataRoot: join(dir, 'root'),
                    mongod: join(dir, 'missing-mongod'),
                    api: join(dir, 'missing-api'),
                },
                (line) => logs.push(line),
            ),
        );
        const results = await Promise.allSettled(runs);
        assert.ok(results.every((r) => r.status === 'rejected'));
        assert.equal(
            logs.filter((line) => line === 'layout: new installation').length,
            1,
        );
        assert.ok(
            results.some(
                (r) =>
                    r.reason instanceof RefusedError &&
                    /Another provisioning run is active/.test(r.reason.message),
            ),
        );
        const install = JSON.parse(
            await readFile(join(dir, 'root', 'state', 'install.json'), 'utf8'),
        );
        assert.match(install.installationId, /^[0-9a-f-]{36}$/);
        const state = await readdir(join(dir, 'root', 'state'));
        assert.ok(!state.some((name) => name.startsWith('provision.lock')));
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('a stale lock is taken over by exactly one of several racing runs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gpos-lock-'));
    try {
        const dead = spawnSync(process.execPath, ['-e', '']).pid;
        const lock = join(dir, 'provision.lock');
        await writeFile(lock, `${dead} stale`);
        const results = await Promise.allSettled(
            Array.from({ length: 8 }, () => acquireLock(lock)),
        );
        const won = results.filter((r) => r.status === 'fulfilled');
        assert.equal(won.length, 1);
        for (const r of results.filter((r) => r.status === 'rejected')) {
            assert.ok(r.reason instanceof RefusedError);
        }
        assert.equal(await readFile(lock, 'utf8'), won[0].value);
        await releaseLock(lock, 'someone else');
        assert.equal(await readFile(lock, 'utf8'), won[0].value);
        await releaseLock(lock, won[0].value);
        assert.deepEqual(await readdir(dir), []);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('a run that read a stale lock late never displaces the run that took it over (#679)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gpos-lock-'));
    const lock = join(dir, 'provision.lock');
    const { readFile: realRead, rename: realRename } = fsPromises;
    const attempt = () => acquireLock(lock).then((token) => runs.push(token));
    const refused = (error) => assert.ok(error instanceof RefusedError);
    const runs = [];
    let reads = 0;
    let moved = 0;
    try {
        const dead = spawnSync(process.execPath, ['-e', '']).pid;
        await writeFile(lock, `${dead} stale`);
        // The late run reads the stale lock, then a second run takes it
        // over completely before the late run goes on. Should the late run
        // move the live lock, a third run starts while it is away.
        fsPromises.readFile = async (path, ...rest) => {
            const text = await realRead(path, ...rest);
            if (path === lock && reads++ === 0) await attempt();
            return text;
        };
        fsPromises.rename = async (from, to) => {
            const live = from === lock && runs.length > 0;
            await realRename(from, to);
            if (live && moved++ === 0) await attempt().catch(refused);
        };
        syncBuiltinESMExports();
        await attempt().catch(refused);
        assert.equal(runs.length, 1);
        assert.equal(moved, 0);
        assert.equal(await realRead(lock, 'utf8'), runs[0]);
        assert.deepEqual(await readdir(dir), ['provision.lock']);
    } finally {
        fsPromises.readFile = realRead;
        fsPromises.rename = realRename;
        syncBuiltinESMExports();
        await rm(dir, { recursive: true, force: true });
    }
});

test('a takeover claim refuses while its run lives and is itself taken over after it died (#679)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gpos-lock-'));
    try {
        const dead = spawnSync(process.execPath, ['-e', '']).pid;
        const lock = join(dir, 'provision.lock');
        const stale = `${dead} stale`;
        const hash = createHash('sha256').update(stale).digest('hex');
        const claim = `${lock}.stale-${hash.slice(0, 32)}`;
        await writeFile(lock, stale);
        await writeFile(claim, `${process.pid} taking over`);
        await assert.rejects(acquireLock(lock), RefusedError);
        assert.equal(await readFile(lock, 'utf8'), stale);
        await writeFile(claim, `${dead} interrupted`);
        const token = await acquireLock(lock);
        assert.equal(await readFile(lock, 'utf8'), token);
        assert.deepEqual(await readdir(dir), ['provision.lock']);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

for (const [what, fails] of [
    ['its temporary file', (path) => path.includes('.lock.tmp-')],
    ['the moved stale lock', (path) => /\.stale-\d+-[0-9a-f-]{36}$/.test(path)],
    ['its claim', (path) => /\.stale-[0-9a-f]{32}$/.test(path)],
]) {
    test(`a taken lock is kept when removing ${what} fails (#679)`, async () => {
        const dir = await mkdtemp(join(tmpdir(), 'gpos-lock-'));
        const lock = join(dir, 'provision.lock');
        const { unlink: realUnlink, rm: realRm } = fsPromises;
        let refusals = 0;
        const held =
            (real) =>
            async (path, ...rest) => {
                if (!fails(String(path))) return real(path, ...rest);
                refusals++;
                throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
            };
        try {
            const dead = spawnSync(process.execPath, ['-e', '']).pid;
            await writeFile(lock, `${dead} stale`);
            fsPromises.unlink = held(realUnlink);
            fsPromises.rm = held(realRm);
            syncBuiltinESMExports();
            const token = await acquireLock(lock);
            assert.ok(refusals > 0);
            assert.equal(await readFile(lock, 'utf8'), token);
            await releaseLock(lock, token);
            assert.ok(!(await readdir(dir)).includes('provision.lock'));
        } finally {
            fsPromises.unlink = realUnlink;
            fsPromises.rm = realRm;
            syncBuiltinESMExports();
            await rm(dir, { recursive: true, force: true });
        }
    });
}

test('a file held open for a moment on Windows is retried, a lasting refusal is not hidden (#719)', async () => {
    const fails = (code, times) => {
        let calls = 0;
        return async () => {
            if (calls++ < times) throw Object.assign(new Error(code), { code });
            return calls;
        };
    };
    const fast = { platform: 'win32', intervalMs: 1 };
    for (const code of ['EPERM', 'EACCES', 'EBUSY'])
        assert.equal(await retryBusy(fails(code, 3), fast), 4);
    await assert.rejects(retryBusy(fails('ENOENT', 1), fast), /ENOENT/);
    await assert.rejects(
        retryBusy(fails('EPERM', Infinity), { ...fast, timeoutMs: 20 }),
        /EPERM/,
    );
    await assert.rejects(
        retryBusy(fails('EPERM', 1), { platform: 'linux' }),
        /EPERM/,
    );

    // The real thing: a reader keeps the target of a rename open.
    const dir = await mkdtemp(join(tmpdir(), 'gpos-busy-'));
    let reader;
    try {
        const path = join(dir, 'status.json');
        await writeFile(path, 'old');
        await writeFile(`${path}.tmp`, 'new');
        reader = await open(path, 'r');
        const closed = new Promise((done) => setTimeout(done, 300)).then(() =>
            reader.close(),
        );
        await renameBusy(`${path}.tmp`, path);
        await closed;
        assert.equal(await readFile(path, 'utf8'), 'new');
    } finally {
        await reader?.close().catch(() => {});
        await rm(dir, { recursive: true, force: true });
    }
});

test('a folder a process still uses is deleted once it ends, any other failure counts (#719)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gpos-busy-'));
    let child;
    try {
        const folder = join(dir, 'release');
        await mkdir(join(folder, 'bin'), { recursive: true });
        await writeFile(join(folder, 'bin', 'file'), 'x');
        // Windows refuses to delete a running process's working folder.
        child = spawn(
            process.execPath,
            ['-e', "console.log('up'); setTimeout(() => {}, 400)"],
            { cwd: join(folder, 'bin'), stdio: ['ignore', 'pipe', 'inherit'] },
        );
        await once(child.stdout, 'data');
        await rmBusy(folder, { recursive: true });
        assert.deepEqual(await readdir(dir), []);
        await assert.rejects(rmBusy(folder, { recursive: true }), {
            code: 'ENOENT',
        });
    } finally {
        child?.kill();
        await rmBusy(dir, { recursive: true, force: true });
    }
});

test('processes contending for one lock only ever hold it alone or are refused (#719)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gpos-lock-'));
    const lock = join(dir, 'provision.lock');
    const held = join(dir, 'held');
    const script = `
        import { open, rm } from 'node:fs/promises';
        import { acquireLock, releaseLock } from ${JSON.stringify(new URL('./provision.mjs', import.meta.url).href)};
        let won = 0;
        for (let i = 0; i < 150; i++) {
            let token;
            try {
                token = await acquireLock(${JSON.stringify(lock)});
            } catch (error) {
                if (error.name !== 'RefusedError') throw error;
                await new Promise((done) => setTimeout(done, 2));
                continue;
            }
            won++;
            await (await open(${JSON.stringify(held)}, 'wx')).close(); // fails if held twice
            await rm(${JSON.stringify(held)}, { maxRetries: 20 });
            await releaseLock(${JSON.stringify(lock)}, token);
        }
        console.log(won);
    `;
    try {
        const runs = await Promise.all(
            Array.from({ length: 5 }, async () => {
                const child = spawn(
                    process.execPath,
                    ['--input-type=module', '-e', script],
                    { stdio: ['ignore', 'pipe', 'pipe'] },
                );
                let out = '';
                let err = '';
                child.stdout.on('data', (d) => (out += d));
                child.stderr.on('data', (d) => (err += d));
                const [code] = await once(child, 'close');
                return { code, err, won: Number(out) };
            }),
        );
        for (const { code, err } of runs) assert.equal(code, 0, err);
        assert.ok(runs.some((r) => r.won > 0));
        assert.deepEqual(await readdir(dir), []);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('lock leftovers are removed by exact name, never those of a live run (#679)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gpos-lock-'));
    try {
        const dead = spawnSync(process.execPath, ['-e', '']).pid;
        const live = process.ppid;
        const uuid = '00000000-0000-4000-8000-000000000000';
        const [a, b] = ['a'.repeat(32), 'b'.repeat(32)];
        const leftovers = {
            [`x.lock.tmp-${dead}-${uuid}`]: '',
            [`x.lock.tmp-${process.pid}-${uuid}`]: '',
            [`x.lock.stale-${dead}-${uuid}`]: 'any',
            [`x.lock.stale-${a}`]: `${dead} token`,
            [`x.lock.stale-${a}.stale-${b}`]: `${dead} token`,
            [`x.lock.stale-${a}.tmp-${dead}-${uuid}`]: '',
        };
        const kept = {
            'x.lock': `${process.pid} token`,
            [`x.lock.tmp-${live}-${uuid}`]: '',
            [`x.lock.stale-${b}`]: `${live} token`,
            [`x.lock.stale-${'c'.repeat(32)}`]: 'unreadable',
            'x.lock.bak': `${dead} token`,
            [`y.lock.tmp-${dead}-${uuid}`]: '',
        };
        for (const [name, text] of Object.entries({ ...leftovers, ...kept }))
            await writeFile(join(dir, name), text);
        await removeLockLeftovers(join(dir, 'x.lock'));
        assert.deepEqual((await readdir(dir)).sort(), Object.keys(kept).sort());
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('Windows argument quoting survives spaces, quotes and trailing backslashes', () => {
    assert.equal(quoteArgument('plain'), 'plain');
    assert.equal(quoteArgument(''), '""');
    assert.equal(
        quoteArgument('C:\\Program Files\\x\\'),
        '"C:\\Program Files\\x\\\\"',
    );
    assert.equal(quoteArgument('a "b"'), '"a \\"b\\""');
    assert.equal(quoteArgument('a\\"b c'), '"a\\\\\\"b c"');
});

test('CI proves the runtime against the MongoDB version the installer ships', async () => {
    const here = new URL('.', import.meta.url);
    const components = JSON.parse(
        await readFile(new URL('../components.json', here), 'utf8'),
    );
    const ci = await readFile(
        new URL('../../../.github/workflows/ci.yml', here),
        'utf8',
    );
    const tags = [...ci.matchAll(/docker create mongo:([\w.]+)\)/g)].map(
        (m) => m[1],
    );
    assert.deepEqual(tags, [components.mongodb.version]);
});
