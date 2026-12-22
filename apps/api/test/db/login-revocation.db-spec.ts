/**
 * A login racing a change of the same account (#373), against the real app
 * over HTTP with the production SessionLivenessService. Whichever commits
 * first, once the change and its revocation have answered, no session of the
 * old credential works or refreshes. The barriers only control scheduling:
 * password verification, transactions, revocation and rotation are real.
 */
import * as argon from 'argon2';
import { getStorageToken, ThrottlerStorageService } from '@nestjs/throttler';
import { Types } from 'mongoose';
import { AuditAction, ErrorCode, Role } from '@grocery-pos/contracts';
import {
    bootDbApp,
    caller,
    grantStepUp,
    read,
    type Caller,
    type DbApp,
} from './db-app';
import { AuditService } from '../../src/audit/audit.service';
import { INVALID_CREDENTIALS_MESSAGE } from '../../src/auth/auth.service';
import { RefreshTokenService } from '../../src/auth/refresh-token/refresh-token.service';
import { UserService } from '../../src/user/user.service';

const PASSWORD = 'password-old-123';
const NEW_PASSWORD = 'password-new-123';

let db: DbApp;
let base: string;
let passwordHash: string;
const admin = caller('race-admin', Role.Admin);

beforeAll(async () => {
    db = await bootDbApp({ realSessions: true });
    base = `${(await db.app.getUrl()).replace('[::1]', '127.0.0.1')}/v1`;
    await Promise.all(
        ['User', 'StepUp', 'RefreshToken', 'AuditLog'].map((name) =>
            db.model(name).init(),
        ),
    );
    passwordHash = await argon.hash(PASSWORD);
    await addUser(admin);
    await grantStepUp(db, admin);
});
afterAll(async () => {
    await db?.close();
});
beforeEach(() => {
    // Every test starts with a full rate-limit budget.
    db.app.get<ThrottlerStorageService>(getStorageToken()).storage.clear();
});
afterEach(() => {
    jest.restoreAllMocks();
});

const idOf = (who: Caller) => new Types.ObjectId(who.userId);

/** Inserted raw, as a legacy row: no counters, no optional fields. */
async function addUser(who: Caller): Promise<void> {
    const now = new Date('2026-01-01T00:00:00Z');
    await db.model('User').collection.insertOne({
        _id: idOf(who),
        name: who.username,
        roles: who.roles,
        isActive: true,
        passwordHash,
        createdAt: now,
        updatedAt: now,
    });
}

let seq = 0;
async function newCashier(): Promise<Caller> {
    const who = caller(`race-cashier-${++seq}`, Role.Seller);
    await addUser(who);
    return who;
}

const login = (who: Caller, password = PASSWORD) =>
    fetch(`${base}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: who.username, password }),
    });

const cookiesOf = (res: Response) =>
    res.headers
        .getSetCookie()
        .filter((line) => !/Expires=Thu, 01 Jan 1970/i.test(line))
        .map((line) => line.split(';')[0])
        .join('; ');

const profile = (cookie: string) =>
    fetch(`${base}/users/profile`, { headers: { cookie } });
const refresh = (cookie: string) =>
    fetch(`${base}/auth/refresh`, { method: 'POST', headers: { cookie } });

const tokensOf = (who: Caller) =>
    db.model('RefreshToken').countDocuments({ user: idOf(who) });

const loginAudits = async (who: Caller) => ({
    ok: await db.model('AuditLog').countDocuments({
        action: AuditAction.AUTH_LOGIN,
        targetId: idOf(who),
    }),
    failed: await db.model('AuditLog').countDocuments({
        action: AuditAction.AUTH_LOGIN_FAILED,
        'after.name': who.username,
    }),
});

function barrier() {
    let entered!: () => void;
    let resume!: () => void;
    const reached = new Promise<void>((resolve) => (entered = resolve));
    const released = new Promise<void>((resolve) => (resume = resolve));
    return { entered, resume, reached, released };
}

/** Pauses the login after its argon2 verify, before anything is issued. */
function pauseAfterVerify() {
    const gate = barrier();
    const users = db.app.get(UserService);
    const original = users.checkCredentials.bind(users);
    jest.spyOn(users, 'checkCredentials').mockImplementationOnce(
        async (...args) => {
            const verified = await original(...args);
            gate.entered();
            await gate.released;
            return verified;
        },
    );
    return gate;
}

/** Pauses the login where it stores its session, the user row locked. */
function pauseWhileIssuing() {
    const gate = barrier();
    const tokens = db.app.get(RefreshTokenService);
    const original = tokens.create.bind(tokens);
    jest.spyOn(tokens, 'create').mockImplementationOnce(async (...args) => {
        gate.entered();
        await gate.released;
        return original(...args);
    });
    return gate;
}

const patch = (who: Caller, update: Record<string, unknown>) =>
    db.call(admin, 'PATCH', '/users', {
        updates: [{ user: who.userId, update }],
    });

/** A session the cashier already had, from which they change the password. */
async function otherSession(who: Caller): Promise<string> {
    const res = await login(who);
    expect(res.status).toBe(201);
    return cookiesOf(res);
}

const changeOwn = (cookie: string) =>
    fetch(`${base}/users/me/password`, {
        method: 'PATCH',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
            currentPassword: PASSWORD,
            newPassword: NEW_PASSWORD,
        }),
    });

async function expectGeneric401(res: Response): Promise<void> {
    expect(res.headers.getSetCookie()).toEqual([]);
    const { status, body } = await read(res);
    expect(status).toBe(401);
    expect(body).toMatchObject({
        error: ErrorCode.AUTH_INVALID_CREDENTIALS,
        message: INVALID_CREDENTIALS_MESSAGE,
    });
}

async function expectDead(cookie: string): Promise<void> {
    expect((await profile(cookie)).status).toBe(401);
    expect((await refresh(cookie)).status).toBe(401);
}

describe('the change commits while a verified login is still in flight', () => {
    it.each([
        ['an admin password reset', { password: NEW_PASSWORD }],
        ['a deactivation', { isActive: false }],
    ])('%s: the login is the generic 401', async (_, update) => {
        const who = await newCashier();
        const gate = pauseAfterVerify();
        const pending = login(who);
        await gate.reached;
        try {
            expect((await patch(who, update)).status).toBe(200);
            expect(await tokensOf(who)).toBe(0);
        } finally {
            gate.resume();
        }
        await expectGeneric401(await pending);
        expect(await tokensOf(who)).toBe(0);
        expect(await loginAudits(who)).toEqual({ ok: 0, failed: 1 });
    });

    it('a self password change: the login is refused, only the caller’s session stays', async () => {
        const who = await newCashier();
        const own = await otherSession(who);
        const gate = pauseAfterVerify();
        const pending = login(who);
        await gate.reached;
        try {
            expect((await changeOwn(own)).status).toBe(200);
        } finally {
            gate.resume();
        }
        await expectGeneric401(await pending);
        expect(await tokensOf(who)).toBe(1);
        expect((await profile(own)).status).toBe(200);
        expect((await refresh(own)).status).toBe(201);
        expect((await login(who, NEW_PASSWORD)).status).toBe(201);
    });

    it('a role change: the session carries the new roles, never the old ones', async () => {
        const who = await newCashier();
        const gate = pauseAfterVerify();
        const pending = login(who);
        await gate.reached;
        try {
            expect((await patch(who, { roles: [Role.Restocker] })).status).toBe(
                200,
            );
        } finally {
            gate.resume();
        }
        const res = await pending;
        expect(res.status).toBe(201);
        const me = await read(await profile(cookiesOf(res)));
        expect(me.body.roles).toEqual([Role.Restocker]);
        expect(await loginAudits(who)).toEqual({ ok: 1, failed: 0 });
    });
});

describe('the change arrives while the login is storing its session', () => {
    const cases: [
        string,
        (who: Caller) => Promise<() => Promise<Response>>,
        number,
    ][] = [
        [
            'an admin password reset',
            (who) =>
                Promise.resolve(() => patch(who, { password: NEW_PASSWORD })),
            0,
        ],
        [
            'a deactivation',
            (who) => Promise.resolve(() => patch(who, { isActive: false })),
            0,
        ],
        [
            'a role change',
            (who) =>
                Promise.resolve(() => patch(who, { roles: [Role.Restocker] })),
            0,
        ],
        [
            'a self password change',
            async (who) => {
                const own = await otherSession(who);
                return () => changeOwn(own);
            },
            1,
        ],
    ];

    it.each(cases)(
        '%s waits for the login, then revokes its session',
        async (_, prepare, kept) => {
            const who = await newCashier();
            const change = await prepare(who);
            const gate = pauseWhileIssuing();
            const pending = login(who);
            await gate.reached;
            // The change writes the user row once per attempt, so a second
            // write means the first one conflicted with the login.
            const writes = jest.spyOn(db.model('User'), 'updateOne');
            let answered = false;
            const changing = change().finally(() => (answered = true));
            try {
                const deadline = Date.now() + 4_000;
                while (
                    !answered &&
                    writes.mock.calls.length < 2 &&
                    Date.now() < deadline
                )
                    await new Promise((resolve) => setTimeout(resolve, 10));
                expect(answered).toBe(false);
                expect(writes.mock.calls.length).toBeGreaterThan(1);
            } finally {
                gate.resume();
            }
            const res = await pending;
            expect(res.status).toBe(201);
            expect((await changing).status).toBe(200);

            await expectDead(cookiesOf(res));
            expect(await tokensOf(who)).toBe(kept);
        },
    );
});

describe('logins that race only each other', () => {
    it('all succeed, each with its own session and one audit entry', async () => {
        const who = await newCashier();
        const results = await Promise.all(
            Array.from({ length: 5 }, () => login(who)),
        );
        expect(results.map((res) => res.status)).toEqual(Array(5).fill(201));
        for (const res of results)
            expect((await profile(cookiesOf(res))).status).toBe(200);
        expect(await tokensOf(who)).toBe(5);
        expect(await loginAudits(who)).toEqual({ ok: 5, failed: 0 });
    });

    it('a login retried on a write conflict verifies once and leaves one session and one entry', async () => {
        const who = await newCashier();
        const verify = jest.spyOn(db.app.get(UserService), 'checkCredentials');
        const lock = jest.spyOn(db.app.get(UserService), 'lockVerifiedUser');
        // Another transaction (a sale, say) holds the user row.
        const session = await db.connection.startSession();
        try {
            session.startTransaction();
            await db
                .model('User')
                .updateOne(
                    { _id: idOf(who) },
                    { $inc: { overrideApprovalLock: 1 } },
                    { session, timestamps: false },
                );
            const pending = login(who);
            const deadline = Date.now() + 4_000;
            while (lock.mock.calls.length < 2 && Date.now() < deadline)
                await new Promise((resolve) => setTimeout(resolve, 10));
            await session.commitTransaction();
            expect((await pending).status).toBe(201);
        } finally {
            await session.endSession();
        }
        expect(lock.mock.calls.length).toBeGreaterThan(1);
        expect(verify).toHaveBeenCalledTimes(1);
        expect(await tokensOf(who)).toBe(1);
        expect(await loginAudits(who)).toEqual({ ok: 1, failed: 0 });
    });

    it('stores no session when the audit entry fails, and leaves updatedAt alone', async () => {
        const who = await newCashier();
        const updatedAt = async () =>
            (
                await db
                    .model<{ updatedAt: Date }>('User')
                    .findById(who.userId)
                    .lean()
            )?.updatedAt;
        const before = await updatedAt();
        jest.spyOn(db.app.get(AuditService), 'record').mockRejectedValueOnce(
            new Error('audit down'),
        );
        expect((await login(who)).status).toBe(500);
        expect(await tokensOf(who)).toBe(0);

        expect((await login(who)).status).toBe(201);
        expect(await updatedAt()).toEqual(before);
    });
});
