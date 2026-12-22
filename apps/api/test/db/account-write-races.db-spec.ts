/**
 * An account change racing the end of its own author's access (#374), and the
 * revocation that ends it, against the real app over HTTP with the
 * production SessionLivenessService. The barriers only control scheduling:
 * authorization, transactions, revocation and rotation are real.
 */
import * as argon from 'argon2';
import { getStorageToken, ThrottlerStorageService } from '@nestjs/throttler';
import { Types } from 'mongoose';
import { AuditAction, ErrorCode, Role } from '@grocery-pos/contracts';
import { bootDbApp, read, type DbApp } from './db-app';
import { AuditService } from '../../src/audit/audit.service';
import { RefreshTokenService } from '../../src/auth/refresh-token/refresh-token.service';
import { StepUpService } from '../../src/auth/step-up/step-up.service';
import { UserService } from '../../src/user/user.service';

// The real argon2, wrapped so a test can wait at, and count, a hash.
jest.mock('argon2', () => {
    const actual = jest.requireActual<typeof argon>('argon2');
    return { ...actual, hash: jest.fn(actual.hash) };
});
const hash = jest.mocked(argon.hash);
const realHash = jest.requireActual<typeof argon>('argon2').hash;

const PASSWORD = 'password-old-123';
const NEW_PASSWORD = 'password-new-123';

interface Account {
    id: string;
    name: string;
    /** The cookies of a real login, as a browser holds them. */
    cookie: string;
}

let db: DbApp;
let base: string;
let passwordHash: string;
/** Ends other people's access; no test ends theirs. */
let owner: Account;

beforeAll(async () => {
    db = await bootDbApp({ realSessions: true });
    base = `${(await db.app.getUrl()).replace('[::1]', '127.0.0.1')}/v1`;
    await Promise.all(
        ['User', 'StepUp', 'RefreshToken', 'AuditLog'].map((name) =>
            db.model(name).init(),
        ),
    );
    passwordHash = await realHash(PASSWORD);
    owner = await account(Role.Admin);
    await reauth(owner);
});
afterAll(async () => {
    await db?.close();
});
beforeEach(clearRateLimits);
afterEach(() => {
    jest.restoreAllMocks();
    hash.mockReset().mockImplementation(realHash);
});

function clearRateLimits() {
    db.app.get<ThrottlerStorageService>(getStorageToken()).storage.clear();
}

const send = (cookie: string, method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
        method,
        headers: { cookie, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });

const cookiesOf = (res: Response) =>
    res.headers
        .getSetCookie()
        .filter((line) => !/Expires=Thu, 01 Jan 1970/i.test(line))
        .map((line) => line.split(';')[0])
        .join('; ');

async function login(name: string): Promise<string> {
    const res = await send('', 'POST', '/auth/login', {
        username: name,
        password: PASSWORD,
    });
    expect(res.status).toBe(201);
    return cookiesOf(res);
}

let seq = 0;
/** Inserted raw, as a legacy row (no counters), then really logged in. */
async function account(...roles: Role[]): Promise<Account> {
    const _id = new Types.ObjectId();
    const name = `account-race-${++seq}`;
    const now = new Date('2026-01-01T00:00:00Z');
    await db.model('User').collection.insertOne({
        _id,
        name,
        roles,
        isActive: true,
        passwordHash,
        createdAt: now,
        updatedAt: now,
    });
    return { id: String(_id), name, cookie: await login(name) };
}

const reauth = (who: Account) =>
    send(who.cookie, 'POST', '/auth/reauth', { password: PASSWORD });

/** An account signed in and stepped up. */
async function steppedUp(...roles: Role[]): Promise<Account> {
    const who = await account(...roles);
    expect((await reauth(who)).status).toBe(204);
    return who;
}

interface UserRow {
    name: string;
    roles: Role[];
    isActive: boolean;
    passwordHash: string;
    overridePinHash?: string;
    updatedAt: Date;
}
const rowOf = async (who: Account) =>
    (await db
        .model<UserRow>('User')
        .findById(who.id)
        .select('+overridePinHash')
        .lean())!;
const countOf = (model: string, who: Account) =>
    db.model(model).countDocuments({ user: new Types.ObjectId(who.id) });
const named = (name: string) => db.model('User').countDocuments({ name });

const patch = (actor: Account, target: Account, update: object) =>
    send(actor.cookie, 'PATCH', '/users', {
        updates: [{ user: target.id, update }],
    });
const createAdmin = (actor: Account, name: string) =>
    send(actor.cookie, 'POST', '/users', {
        users: [{ name, password: NEW_PASSWORD, roles: [Role.Admin] }],
    });
const changeOwn = (cookie: string) =>
    send(cookie, 'PATCH', '/users/me/password', {
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD,
    });

function barrier() {
    let entered!: () => void;
    let resume!: () => void;
    const reached = new Promise<void>((resolve) => (entered = resolve));
    const released = new Promise<void>((resolve) => (resume = resolve));
    return { entered, resume, reached, released };
}
type Gate = ReturnType<typeof barrier>;

/** Pauses the change while it hashes a password, its first checks passed. */
function pauseWhileHashing(): Gate {
    const gate = barrier();
    hash.mockImplementationOnce(async (password: Buffer | string) => {
        gate.entered();
        await gate.released;
        return realHash(password);
    });
    return gate;
}

/** Pauses the change at its audit entry: everything checked, not committed. */
function pauseWhileWriting(): Gate {
    const gate = barrier();
    const audit = db.app.get(AuditService);
    const original = audit.record.bind(audit);
    jest.spyOn(audit, 'record').mockImplementationOnce(async (...args) => {
        gate.entered();
        await gate.released;
        return original(...args);
    });
    return gate;
}

/** Waits until `seen()`; the caller asserts what it waited for. */
async function until(seen: () => boolean): Promise<void> {
    const deadline = Date.now() + 5_000;
    while (!seen() && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 5));
}

/**
 * Starts `run` while a paused transaction holds a row it writes, and shows
 * that it is refused that write at least once and cannot finish.
 */
async function expectBlocked(
    writes: { mock: { calls: unknown[] }; mockClear(): unknown },
    run: () => Promise<Response>,
): Promise<{ pending: Promise<Response> }> {
    writes.mockClear();
    let answered = false;
    const pending = run().finally(() => (answered = true));
    // One write per attempt, so a second one means the first conflicted.
    await until(() => answered || writes.mock.calls.length > 1);
    expect(answered).toBe(false);
    expect(writes.mock.calls.length).toBeGreaterThan(1);
    // Wrapped: returned bare, `await` would wait for the answer.
    return { pending };
}

type End = [string, (actor: Account) => Promise<Response>, number, ErrorCode];
/** Every way an actor loses the access they are acting with. */
const ENDINGS: End[] = [
    [
        'a deactivation',
        (actor) => patch(owner, actor, { isActive: false }),
        403,
        ErrorCode.FORBIDDEN,
    ],
    [
        'a role change',
        (actor) => patch(owner, actor, { roles: [Role.Seller] }),
        403,
        ErrorCode.FORBIDDEN,
    ],
    [
        'a password reset',
        (actor) => patch(owner, actor, { password: NEW_PASSWORD }),
        401,
        ErrorCode.AUTH_INVALID_TOKEN,
    ],
    [
        'a logout',
        (actor) => send(actor.cookie, 'POST', '/auth/logout'),
        401,
        ErrorCode.AUTH_INVALID_TOKEN,
    ],
];

describe('the actor’s access ends while their change is in flight', () => {
    describe.each(ENDINGS)('%s', (_, end, status, code) => {
        it('refuses the creation of a replacement ADMIN', async () => {
            const actor = await steppedUp(Role.Admin);
            const name = `replacement-${++seq}`;
            const gate = pauseWhileHashing();
            const pending = createAdmin(actor, name);
            await gate.reached;
            try {
                expect((await end(actor)).ok).toBe(true);
                expect(await countOf('RefreshToken', actor)).toBe(0);
                expect(await countOf('StepUp', actor)).toBe(0);
            } finally {
                gate.resume();
            }
            const res = await read(await pending);
            expect(res.status).toBe(status);
            expect(res.body.error).toBe(code);
            expect(await named(name)).toBe(0);
        });

        it('refuses a password reset of someone else', async () => {
            const actor = await steppedUp(Role.Admin);
            const target = await account(Role.Seller);
            const gate = pauseWhileHashing();
            const pending = patch(actor, target, { password: NEW_PASSWORD });
            await gate.reached;
            try {
                // `end` may hash too: only the first hash waits.
                expect((await end(actor)).ok).toBe(true);
            } finally {
                gate.resume();
            }
            const res = await read(await pending);
            expect(res.status).toBe(status);
            expect(res.body.error).toBe(code);
            expect((await rowOf(target)).passwordHash).toBe(passwordHash);
            expect(await countOf('RefreshToken', target)).toBe(1);
        });
    });

    // A rename needs no step-up, so the session itself is what refuses it.
    it.each(ENDINGS)('%s refuses a rename', async (_, end, status, code) => {
        const actor = await account(Role.Admin);
        const target = await account(Role.Seller);
        const gate = barrier();
        const users = db.app.get(UserService);
        const original = users.update.bind(users);
        // Past the per-request session check, before the transaction.
        jest.spyOn(users, 'update').mockImplementationOnce(async (...args) => {
            gate.entered();
            await gate.released;
            return original(...args);
        });
        const pending = patch(actor, target, { name: `late-${++seq}` });
        await gate.reached;
        try {
            expect((await end(actor)).ok).toBe(true);
        } finally {
            gate.resume();
        }
        const res = await read(await pending);
        expect(res.status).toBe(status);
        expect(res.body.error).toBe(code);
        expect((await rowOf(target)).name).toBe(target.name);
    });

    it('a password change from another session of the actor refuses it too', async () => {
        const actor = await steppedUp(Role.Admin);
        const other = await login(actor.name);
        const name = `replacement-${++seq}`;
        const gate = pauseWhileHashing();
        const pending = createAdmin(actor, name);
        await gate.reached;
        try {
            expect((await changeOwn(other)).status).toBe(200);
        } finally {
            gate.resume();
        }
        expect((await pending).status).toBe(401);
        expect(await named(name)).toBe(0);
    });

    it.each(ENDINGS)(
        '%s also refuses the actor’s own password change',
        async (what, end) => {
            const actor = await account(Role.Admin);
            const gate = pauseWhileHashing();
            const pending = changeOwn(actor.cookie);
            await gate.reached;
            try {
                expect((await end(actor)).ok).toBe(true);
            } finally {
                gate.resume();
            }
            const { status } = await read(await pending);
            // A reset replaced the password this change was checked against.
            expect(status).toBe(what === 'a password reset' ? 403 : 401);
            const row = await rowOf(actor);
            await expect(
                argon.verify(row.passwordHash, NEW_PASSWORD),
            ).resolves.toBe(what === 'a password reset');
        },
    );

    it.each(ENDINGS)('%s refuses a manager PIN reset', async (_, end) => {
        const actor = await steppedUp(Role.Admin);
        const gate = barrier();
        const stepUp = db.app.get(StepUpService);
        const original = stepUp.assertLive.bind(stepUp);
        // Its snapshot is open and the step-up checked, nothing written yet.
        jest.spyOn(stepUp, 'assertLive').mockImplementationOnce(
            async (...args) => {
                await original(...args);
                gate.entered();
                await gate.released;
            },
        );
        const pending = send(
            actor.cookie,
            'PATCH',
            `/users/${owner.id}/override-pin`,
            { pin: '123456' },
        );
        await gate.reached;
        try {
            expect((await end(actor)).ok).toBe(true);
        } finally {
            gate.resume();
        }
        expect((await pending).status).toBe(403);
        expect((await rowOf(owner)).overridePinHash).toBeUndefined();
    });
});

describe('the actor’s access ends while their change is committing', () => {
    const CHANGES: [
        string,
        (actor: Account, target: Account, name: string) => Promise<Response>,
        (target: Account, name: string) => Promise<unknown>,
    ][] = [
        [
            'a creation',
            (actor, _target, name) => createAdmin(actor, name),
            (_target, name) => named(name),
        ],
        [
            'a role change',
            (actor, target) => patch(actor, target, { roles: [Role.Adjuster] }),
            async (target) =>
                Number((await rowOf(target)).roles[0] === Role.Adjuster),
        ],
        [
            // Needs no step-up, so only the actor's row orders it.
            'a rename',
            (actor, target, name) => patch(actor, target, { name }),
            (_target, name) => named(name),
        ],
    ];

    describe.each(CHANGES)('%s', (_, change, applied) => {
        it.each(ENDINGS)(
            'commits before %s, which waits',
            async (what, end) => {
                const actor = await steppedUp(Role.Admin);
                const target = await account(Role.Seller);
                const name = `committed-${++seq}`;
                const gate = pauseWhileWriting();
                const pending = change(actor, target, name);
                await gate.reached;
                // An ending's first write on the actor's row: removing an admin
                // locks them all, anything else writes the one row.
                const users = db.model('User');
                const writes = jest.spyOn(
                    users,
                    what === 'a deactivation' || what === 'a role change'
                        ? 'updateMany'
                        : 'updateOne',
                );
                let ending: Promise<Response>;
                try {
                    ({ pending: ending } = await expectBlocked(writes, () =>
                        end(actor),
                    ));
                } finally {
                    gate.resume();
                }
                expect((await pending).ok).toBe(true);
                expect((await ending).ok).toBe(true);
                expect(await applied(target, name)).toBe(1);
                expect(await countOf('RefreshToken', actor)).toBe(0);
            },
        );
    });
});

describe('actors who only compete with each other', () => {
    it('two admins deactivating each other: exactly one succeeds', async () => {
        const [a, b] = [
            await steppedUp(Role.Admin),
            await steppedUp(Role.Admin),
        ];
        const results = await Promise.all([
            patch(a, b, { isActive: false }),
            patch(b, a, { isActive: false }),
        ]);
        const codes = results.map((res) => res.status).sort();
        expect(codes[0]).toBe(200);
        // 403 from the change itself, 401 when it had not started yet.
        expect([401, 403]).toContain(codes[1]);
        const active = [await rowOf(a), await rowOf(b)].map((r) => r.isActive);
        expect(active.sort()).toEqual([false, true]);
    });

    it('one admin’s simultaneous changes all succeed, their own rename included', async () => {
        const actor = await steppedUp(Role.Admin);
        const targets = await Promise.all(
            Array.from({ length: 3 }, () => account(Role.Seller)),
        );
        const before = (await rowOf(actor)).updatedAt;
        const names = targets.map(() => `parallel-${++seq}`);
        const results = await Promise.all([
            ...targets.map((target) =>
                patch(actor, target, { roles: [Role.Restocker] }),
            ),
            ...names.map((name) => createAdmin(actor, name)),
        ]);
        expect(results.map((res) => res.ok)).toEqual(Array(6).fill(true));
        // Locking the actor is no visible edit of their account.
        expect((await rowOf(actor)).updatedAt).toEqual(before);

        const own = `renamed-${++seq}`;
        expect((await patch(actor, actor, { name: own })).status).toBe(200);
        expect((await rowOf(actor)).name).toBe(own);
    });

    it('a creation retried on a write conflict hashes once and inserts once', async () => {
        const actor = await steppedUp(Role.Admin);
        const name = `retried-${++seq}`;
        const gate = pauseWhileHashing();
        const pending = createAdmin(actor, name);
        await gate.reached;
        const locks = jest.spyOn(db.model('User'), 'findOneAndUpdate');
        // Another transaction (a sale, say) holds the actor's row.
        const session = await db.connection.startSession();
        try {
            session.startTransaction();
            await db
                .model('User')
                .collection.updateOne(
                    { _id: new Types.ObjectId(actor.id) },
                    { $inc: { overrideApprovalLock: 1 } },
                    { session },
                );
            gate.resume();
            await until(() => locks.mock.calls.length > 1);
            expect(locks.mock.calls.length).toBeGreaterThan(1);
            await session.commitTransaction();
        } finally {
            gate.resume();
            await session.endSession();
        }
        expect((await pending).status).toBe(201);
        expect(hash).toHaveBeenCalledTimes(1);
        expect(await named(name)).toBe(1);
    });
});

describe('a change and its revocation stand or fall together', () => {
    const failOnce = (model: string) =>
        jest.spyOn(db.model(model), 'deleteMany').mockImplementationOnce(() => {
            throw new Error('forced revocation outage');
        });

    it.each(['RefreshToken', 'StepUp'])(
        'a role change whose %s revocation fails is undone, and its retry revokes',
        async (model) => {
            const who = await steppedUp(Role.Seller);
            const outage = failOnce(model);
            const failed = await patch(owner, who, { roles: [Role.Adjuster] });
            outage.mockRestore();
            expect(failed.status).toBe(500);
            expect((await rowOf(who)).roles).toEqual([Role.Seller]);
            expect(await countOf('RefreshToken', who)).toBe(1);
            expect(
                (await send(who.cookie, 'GET', '/users/profile')).status,
            ).toBe(200);

            const retry = await patch(owner, who, { roles: [Role.Adjuster] });
            expect(retry.status).toBe(200);
            expect(await countOf('RefreshToken', who)).toBe(0);
            expect(await countOf('StepUp', who)).toBe(0);
            expect(
                (await send(who.cookie, 'GET', '/users/profile')).status,
            ).toBe(401);
        },
    );

    it('an own password change whose revocation fails can be retried', async () => {
        const who = await account(Role.Seller);
        const other = await login(who.name);
        const outage = failOnce('RefreshToken');
        expect((await changeOwn(who.cookie)).status).toBe(500);
        outage.mockRestore();
        expect((await rowOf(who)).passwordHash).toBe(passwordHash);

        expect((await changeOwn(who.cookie)).status).toBe(200);
        expect((await send(other, 'POST', '/auth/refresh')).status).toBe(401);
        expect((await send(who.cookie, 'GET', '/users/profile')).status).toBe(
            200,
        );
    });

    it.each(ENDINGS)(
        '%s waits for a refresh in flight, then ends the session it made',
        async (_, end) => {
            const who = await account(Role.Admin);
            const gate = barrier();
            const tokens = db.app.get(RefreshTokenService);
            const original = tokens.create.bind(tokens);
            // The old token is deleted, the new one not stored yet.
            jest.spyOn(tokens, 'create').mockImplementationOnce(
                async (...args) => {
                    gate.entered();
                    await gate.released;
                    return original(...args);
                },
            );
            const refreshing = send(who.cookie, 'POST', '/auth/refresh');
            await gate.reached;
            const deletes = jest.spyOn(db.model('RefreshToken'), 'deleteMany');
            let ending: Promise<Response>;
            try {
                ({ pending: ending } = await expectBlocked(deletes, () =>
                    end(who),
                ));
            } finally {
                gate.resume();
            }
            const refreshed = await refreshing;
            expect(refreshed.status).toBe(201);
            expect((await ending).ok).toBe(true);
            const cookie = cookiesOf(refreshed);
            expect((await send(cookie, 'POST', '/auth/refresh')).status).toBe(
                401,
            );
            expect(await countOf('RefreshToken', who)).toBe(0);
        },
    );

    it('a refresh that arrives while access is being revoked gets nothing', async () => {
        const who = await account(Role.Seller);
        const gate = barrier();
        const tokens = db.app.get(RefreshTokenService);
        const original = tokens.revokeAllForUsers.bind(tokens);
        jest.spyOn(tokens, 'revokeAllForUsers').mockImplementationOnce(
            async (...args) => {
                await original(...args);
                gate.entered();
                await gate.released;
            },
        );
        const revoking = patch(owner, who, { roles: [Role.Adjuster] });
        await gate.reached;
        const writes = jest.spyOn(db.model('RefreshToken'), 'deleteOne');
        let refreshing: Promise<Response>;
        try {
            ({ pending: refreshing } = await expectBlocked(writes, () =>
                send(who.cookie, 'POST', '/auth/refresh'),
            ));
        } finally {
            gate.resume();
        }
        expect((await revoking).status).toBe(200);
        expect((await refreshing).status).toBe(401);
        expect(await countOf('RefreshToken', who)).toBe(0);
    });

    it('two refreshes of one token: one wins, one session is left', async () => {
        const who = await account(Role.Seller);
        const results = await Promise.all([
            send(who.cookie, 'POST', '/auth/refresh'),
            send(who.cookie, 'POST', '/auth/refresh'),
        ]);
        expect(results.map((res) => res.status).sort()).toEqual([201, 401]);
        expect(await countOf('RefreshToken', who)).toBe(1);
    });
});

describe('POST /auth/reauth whose password is replaced meanwhile', () => {
    const cases: [string, (who: Account) => Promise<Response>, ErrorCode][] = [
        [
            // Keeps this very session, so only the password check can refuse.
            'by this session’s own password change',
            (who) => changeOwn(who.cookie),
            ErrorCode.USER_WRONG_PASSWORD,
        ],
        [
            'by an admin reset',
            (who) => patch(owner, who, { password: NEW_PASSWORD }),
            ErrorCode.USER_WRONG_PASSWORD,
        ],
        [
            'or whose session is logged out',
            (who) => send(who.cookie, 'POST', '/auth/logout'),
            ErrorCode.FORBIDDEN,
        ],
    ];
    it.each(cases)('%s grants nothing', async (_, change, code) => {
        const who = await account(Role.Admin);
        const gate = barrier();
        const users = db.app.get(UserService);
        const original = users.verifyOwnPassword.bind(users);
        jest.spyOn(users, 'verifyOwnPassword').mockImplementationOnce(
            async (...args) => {
                const verified = await original(...args);
                gate.entered();
                await gate.released;
                return verified;
            },
        );
        const pending = reauth(who);
        await gate.reached;
        try {
            expect((await change(who)).ok).toBe(true);
        } finally {
            gate.resume();
        }
        const res = await read(await pending);
        expect(res.status).toBe(403);
        expect(res.body.error).toBe(code);
        expect(await countOf('StepUp', who)).toBe(0);
        expect(
            await db.model('AuditLog').countDocuments({
                action: AuditAction.AUTH_REAUTH,
                targetId: new Types.ObjectId(who.id),
            }),
        ).toBe(0);
    });
});
