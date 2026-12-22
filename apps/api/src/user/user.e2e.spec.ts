import { AuditService } from '../audit/audit.service';
/**
 * `/v1/users` over real HTTP (issue #3), in the style of auth.e2e.spec.ts.
 *
 * Boots a Nest app with the real UserController, UserService, JWTStrategy,
 * global JWTAuthGuard + RoleGuard, GlobalFilter and main.ts's
 * ValidationPipe options, so each rule is checked the way a browser hits it.
 * The persistence edge is faked: an in-memory User model and a connection
 * whose transactions are serialized and roll back on a throw.
 */
// Real argon2 with cheap hash parameters, so the password tests stay fast
// under load (#109); user.service.spec.ts pins production's defaults.
jest.mock('argon2', () =>
    jest
        .requireActual<typeof import('./testing/cheap-argon2')>(
            './testing/cheap-argon2',
        )
        .cheapArgon2(),
);
import { createHmac } from 'node:crypto';
import { AddressInfo } from 'node:net';
import { INestApplication, VersioningType } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import * as argon from 'argon2';
import { Types } from 'mongoose';
import { UserController } from './user.controller';
import { UserService } from './user.service';
import { User } from './user.schema';
import { JWTAuthGuard } from '../auth/guards/jwt.guard';
import { RoleGuard } from '../auth/guards/role.guard';
import { JWTStrategy } from '../auth/jwt.strategy';
import { SessionLivenessService } from '../auth/session-liveness.service';
import { Role } from '../auth/types';
import { TypedConfigService } from '../common/typed-config/typed-config.service';
import { GlobalFilter } from '../common/global/global.filter';
import { createValidationPipe } from '../common/pipes/validation.pipe';
import { ErrorCode } from '../common/errors';
import {
    FakeUserModel,
    FakeUserRow,
    fakeConnection,
} from './testing/fake-user-model';
import { RefreshToken } from '../auth/refresh-token/refresh-token.schema';
import { RefreshTokenService } from '../auth/refresh-token/refresh-token.service';
import { FakeRefreshTokenModel } from '../auth/refresh-token/testing/fake-refresh-token-model';
import { StepUpService } from '../auth/step-up/step-up.service';
import { StepUp } from '../auth/step-up/step-up.schema';
import { FakeStepUpModel } from '../auth/step-up/testing/fake-step-up-model';
import { RATE_LIMITS, RateLimitModule } from '../auth/rate-limit/rate-limit';
import { getStorageToken, ThrottlerStorageService } from '@nestjs/throttler';
import { STRING_LIMITS } from '../constants';

const COOKIE_SECRET = 'cookie-secret';
const JWT_SECRET = 'jwt-secret';

/** cookie-parser's signed format: `s:<value>.<base64 HMAC-SHA256>`. */
function signCookie(value: string): string {
    const mac = createHmac('sha256', COOKIE_SECRET)
        .update(value)
        .digest('base64')
        .replace(/=+$/, '');
    return encodeURIComponent(`s:${value}.${mac}`);
}

describe('Users (e2e)', () => {
    let app: INestApplication;
    let base: string;
    let jwt: JwtService;
    const model = new FakeUserModel();
    const tokens = new FakeRefreshTokenModel();
    let throttles: ThrottlerStorageService;
    let seedHash: string;

    let admin: FakeUserRow;
    let manager: FakeUserRow;
    let cashier: FakeUserRow;

    const stepUps = new FakeStepUpModel();
    /** Each seeded user's default session: live, with a live step-up (#310). */
    const defaultSid = new Map<string, string>();

    /** A live session for `row`, optionally stepped up until `until`. */
    function openSession(row: FakeUserRow, until?: Date): string {
        const sid = new Types.ObjectId();
        tokens.seed(row._id, { family: sid });
        if (until) stepUps.seed(row._id, sid.toString(), until);
        return sid.toString();
    }

    function sessionOf(
        row: FakeUserRow,
        sid: string | undefined = defaultSid.get(row._id.toString()),
    ): string {
        return `jwt=${signCookie(
            jwt.sign(
                {
                    userId: row._id.toString(),
                    username: row.name,
                    roles: row.roles,
                    ...(sid ? { sid } : {}),
                },
                { secret: JWT_SECRET, expiresIn: 600 },
            ),
        )}`;
    }

    async function call(
        as: FakeUserRow,
        method: 'GET' | 'POST' | 'PATCH',
        path: string,
        body?: unknown,
        sid?: string,
    ): Promise<{
        status: number;
        body: Record<string, unknown>;
        headers: Headers;
    }> {
        const res = await fetch(`${base}${path}`, {
            method,
            headers: {
                cookie: sessionOf(as, sid),
                'content-type': 'application/json',
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await res.text();
        return {
            status: res.status,
            body: text ? JSON.parse(text) : {},
            headers: res.headers,
        };
    }

    const patchUsers = (
        as: FakeUserRow,
        updates: { user: string; update: Record<string, unknown> }[],
    ) => call(as, 'PATCH', '/users', { updates });

    const id = (row: FakeUserRow) => row._id.toString();

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({
            imports: [JwtModule.register({}), RateLimitModule],
            controllers: [UserController],
            providers: [
                {
                    provide: AuditService,
                    useValue: {
                        record: jest.fn().mockResolvedValue(undefined),
                    },
                },
                UserService,
                RefreshTokenService,
                { provide: getModelToken(RefreshToken.name), useValue: tokens },
                StepUpService,
                { provide: getModelToken(StepUp.name), useValue: stepUps },
                JWTStrategy,
                SessionLivenessService,
                { provide: getModelToken(User.name), useValue: model },
                {
                    provide: getConnectionToken(),
                    useValue: fakeConnection(model, tokens, stepUps),
                },
                {
                    provide: TypedConfigService,
                    useValue: {
                        get: (key: string) =>
                            key === 'JWT_SECRET' ? JWT_SECRET : undefined,
                    },
                },
                { provide: APP_GUARD, useClass: JWTAuthGuard },
                { provide: APP_GUARD, useClass: RoleGuard },
                { provide: APP_FILTER, useClass: GlobalFilter },
            ],
        }).compile();

        app = moduleRef.createNestApplication({ logger: false });
        app.use(cookieParser(COOKIE_SECRET));
        app.useGlobalPipes(createValidationPipe());
        app.enableVersioning({ defaultVersion: '1', type: VersioningType.URI });
        await app.listen(0, '127.0.0.1');

        const { port } = app.getHttpServer().address() as AddressInfo;
        base = `http://127.0.0.1:${port}/v1`;
        jwt = app.get(JwtService);
        throttles = app.get(getStorageToken());
        // Hash the seed password once, not before every test (#109).
        seedHash = await argon.hash('secret');
    });

    afterAll(async () => {
        await app.close();
    });

    beforeEach(() => {
        model.rows = [];
        model.writes.length = 0;
        tokens.rows.clear();
        throttles.storage.clear();
        admin = model.seed({
            name: 'admin',
            roles: [Role.Admin],
            passwordHash: seedHash,
        });
        manager = model.seed({
            name: 'manager',
            roles: [Role.UserManager],
            passwordHash: seedHash,
        });
        cashier = model.seed({
            name: 'cashier',
            roles: [Role.Seller],
            passwordHash: seedHash,
        });
        stepUps.rows = [];
        defaultSid.clear();
        const later = new Date(Date.now() + 60_000);
        for (const row of [admin, manager, cashier])
            defaultSid.set(row._id.toString(), openSession(row, later));
    });

    describe('Verification from the issue', () => {
        it('USER_MANAGER promoting themselves to ADMIN -> 403', async () => {
            const res = await patchUsers(manager, [
                { user: id(manager), update: { roles: [Role.Admin] } },
            ]);

            expect(res.status).toBe(403);
            expect(res.body).toMatchObject({
                statusCode: 403,
                error: ErrorCode.USER_SELF_ROLE_CHANGE,
            });
            expect(model.byId(manager._id)?.roles).toEqual([Role.UserManager]);
        });

        it("USER_MANAGER resetting the ADMIN's password -> 403", async () => {
            const before = model.byId(admin._id)?.passwordHash;

            const res = await patchUsers(manager, [
                { user: id(admin), update: { password: 'taken-over' } },
            ]);

            expect(res.status).toBe(403);
            expect(res.body).toMatchObject({
                error: ErrorCode.USER_TARGET_FORBIDDEN,
            });
            expect(model.byId(admin._id)?.passwordHash).toBe(before);
        });
    });

    it('USER_MANAGER creating an ADMIN -> 403, nothing inserted', async () => {
        const res = await call(manager, 'POST', '/users', {
            users: [
                { name: 'mole', password: 'password123', roles: [Role.Admin] },
            ],
        });

        expect(res.status).toBe(403);
        expect(res.body).toMatchObject({
            error: ErrorCode.USER_ROLE_NOT_GRANTABLE,
        });
        expect(model.rows.some((r) => r.name === 'mole')).toBe(false);
    });

    it('USER_MANAGER creating a USER_MANAGER -> 403', async () => {
        const res = await call(manager, 'POST', '/users', {
            users: [
                {
                    name: 'm2',
                    password: 'password123',
                    roles: [Role.UserManager],
                },
            ],
        });

        expect(res.status).toBe(403);
        expect(res.body).toMatchObject({
            error: ErrorCode.USER_ROLE_NOT_GRANTABLE,
        });
    });

    it('USER_MANAGER creating a cashier -> 201', async () => {
        const res = await call(manager, 'POST', '/users', {
            users: [
                {
                    name: 'till2',
                    password: 'password123',
                    roles: [Role.Seller],
                },
            ],
        });

        expect(res.status).toBe(201);
    });

    it('USER_MANAGER re-roling and deactivating a cashier -> 200', async () => {
        const res = await patchUsers(manager, [
            {
                user: id(cashier),
                update: { roles: [Role.Restocker], isActive: false },
            },
        ]);

        expect(res.status).toBe(200);
        expect(model.byId(cashier._id)).toMatchObject({
            roles: [Role.Restocker],
            isActive: false,
        });
    });

    it("a deactivated user's unexpired access token -> 401 on the next request (#480)", async () => {
        expect((await call(cashier, 'GET', '/users/profile')).status).toBe(200);
        const res = await patchUsers(admin, [
            { user: id(cashier), update: { isActive: false } },
        ]);
        expect(res.status).toBe(200);

        const after = await call(cashier, 'GET', '/users/profile');
        expect(after.status).toBe(401);
        expect(after.body).toMatchObject({
            error: ErrorCode.AUTH_INVALID_TOKEN,
        });
    });

    it('an access token whose session was revoked -> 401 (#480)', async () => {
        const res = await call(
            cashier,
            'GET',
            '/users/profile',
            undefined,
            new Types.ObjectId().toString(),
        );
        expect(res.status).toBe(401);
        expect(res.body).toMatchObject({
            error: ErrorCode.AUTH_INVALID_TOKEN,
        });
    });

    it('USER_MANAGER deactivating another manager -> 403', async () => {
        const other = model.seed({
            name: 'manager2',
            roles: [Role.UserManager],
        });

        const res = await patchUsers(manager, [
            { user: id(other), update: { isActive: false } },
        ]);

        expect(res.status).toBe(403);
        expect(res.body).toMatchObject({
            error: ErrorCode.USER_TARGET_FORBIDDEN,
        });
    });

    it('USER_MANAGER deactivating the ADMIN -> 403', async () => {
        const res = await patchUsers(manager, [
            { user: id(admin), update: { isActive: false } },
        ]);

        expect(res.status).toBe(403);
        expect(res.body).toMatchObject({
            error: ErrorCode.USER_TARGET_FORBIDDEN,
        });
        expect(model.byId(admin._id)?.isActive).toBe(true);
    });

    it("USER_MANAGER resetting a cashier's password -> 403", async () => {
        const res = await patchUsers(manager, [
            { user: id(cashier), update: { password: 'password123' } },
        ]);

        expect(res.status).toBe(403);
        expect(res.body).toMatchObject({
            error: ErrorCode.USER_PASSWORD_RESET_FORBIDDEN,
        });
    });

    it("ADMIN resetting a cashier's password -> 200", async () => {
        const res = await patchUsers(admin, [
            { user: id(cashier), update: { password: 'reset-pw' } },
        ]);

        expect(res.status).toBe(200);
        await expect(
            argon.verify(model.byId(cashier._id)!.passwordHash, 'reset-pw'),
        ).resolves.toBe(true);
    });

    it('ADMIN changing their own roles -> 403', async () => {
        const res = await patchUsers(admin, [
            { user: id(admin), update: { roles: [Role.Seller] } },
        ]);

        expect(res.status).toBe(403);
        expect(res.body).toMatchObject({
            error: ErrorCode.USER_SELF_ROLE_CHANGE,
        });
    });

    it('the edit form resending unchanged own roles -> 200', async () => {
        const res = await patchUsers(manager, [
            {
                user: id(manager),
                update: { roles: [Role.UserManager], isActive: true },
            },
        ]);

        expect(res.status).toBe(200);
    });

    describe('self-edits (issue #61)', () => {
        it('USER_MANAGER renaming themselves -> 200', async () => {
            const res = await patchUsers(manager, [
                {
                    user: id(manager),
                    update: {
                        name: 'boss',
                        roles: [Role.UserManager],
                        isActive: true,
                    },
                },
            ]);

            expect(res.status).toBe(200);
            expect(model.byId(manager._id)).toMatchObject({
                name: 'boss',
                isActive: true,
            });
        });

        it('USER_MANAGER deactivating themselves -> 403, nothing applied', async () => {
            const res = await patchUsers(manager, [
                {
                    user: id(manager),
                    update: { name: 'gone', isActive: false },
                },
            ]);

            expect(res.status).toBe(403);
            expect(res.body).toMatchObject({
                statusCode: 403,
                error: ErrorCode.USER_SELF_DEACTIVATE,
            });
            expect(model.byId(manager._id)).toMatchObject({
                name: 'manager',
                isActive: true,
            });
        });

        it('a bulk update that also deactivates the manager -> 403, nothing applied', async () => {
            const res = await patchUsers(manager, [
                { user: id(cashier), update: { isActive: false } },
                { user: id(manager), update: { isActive: false } },
            ]);

            expect(res.status).toBe(403);
            expect(res.body).toMatchObject({
                error: ErrorCode.USER_SELF_DEACTIVATE,
            });
            expect(model.byId(cashier._id)?.isActive).toBe(true);
            expect(model.byId(manager._id)?.isActive).toBe(true);
        });

        it('the only ADMIN deactivating themselves -> 403 last admin', async () => {
            const res = await patchUsers(admin, [
                { user: id(admin), update: { isActive: false } },
            ]);

            expect(res.status).toBe(403);
            expect(res.body).toMatchObject({
                error: ErrorCode.USER_LAST_ADMIN,
            });
            expect(model.byId(admin._id)?.isActive).toBe(true);
        });

        it('an ADMIN deactivating themselves with another admin left -> 200', async () => {
            model.seed({ name: 'admin2', roles: [Role.Admin] });

            const res = await patchUsers(admin, [
                { user: id(admin), update: { isActive: false } },
            ]);

            expect(res.status).toBe(200);
            expect(model.byId(admin._id)?.isActive).toBe(false);
        });
    });

    describe('last active ADMIN', () => {
        let admin2: FakeUserRow;

        beforeEach(() => {
            admin2 = model.seed({ name: 'admin2', roles: [Role.Admin] });
        });

        it('a bulk update removing every admin -> 403, nothing applied', async () => {
            const res = await patchUsers(admin, [
                { user: id(admin2), update: { roles: [Role.UserManager] } },
                { user: id(admin), update: { isActive: false } },
            ]);

            expect(res.status).toBe(403);
            expect(res.body).toMatchObject({
                error: ErrorCode.USER_LAST_ADMIN,
            });
            expect(model.byId(admin2._id)?.roles).toEqual([Role.Admin]);
            expect(model.byId(admin._id)?.isActive).toBe(true);
        });

        // The fake model serializes transactions, so this checks that the
        // second request sees the first one's commit and is refused, not
        // snapshot isolation. The admin write-lock that prevents write skew
        // on a real replica set is covered by user.service.spec.ts (lock
        // ordering) and was verified manually against mongo:7 (see PR #58).
        it('two concurrent cross-demotions -> one 200, one 403', async () => {
            const [a, b] = await Promise.all([
                patchUsers(admin, [
                    { user: id(admin2), update: { roles: [Role.Seller] } },
                ]),
                patchUsers(admin2, [
                    { user: id(admin), update: { roles: [Role.Seller] } },
                ]),
            ]);

            expect([a.status, b.status].sort()).toEqual([200, 403]);
            expect(
                model.rows.filter(
                    (r) => r.isActive && r.roles.includes(Role.Admin),
                ),
            ).toHaveLength(1);
        });
    });

    describe('validation -> 400', () => {
        // Its own query DTO, not the product list's (#16, #27): a name is
        // bounded like a username, and there is no barcode to search.
        it('GET with a name up to the username limit -> 200', async () => {
            const name = 'a'.repeat(STRING_LIMITS.USERNAME);
            const res = await call(
                admin,
                'GET',
                `/users?page=1&limit=5&name=${name}`,
            );

            expect(res.status).toBe(200);
            expect(res.body).toEqual({ data: [], totalItems: 0 });
        });

        it('GET with a name past the username limit -> 400', async () => {
            const name = 'a'.repeat(STRING_LIMITS.USERNAME + 1);
            const res = await call(
                admin,
                'GET',
                `/users?page=1&limit=5&name=${name}`,
            );

            expect(res.status).toBe(400);
            expect(res.body.error).toBe(ErrorCode.VALIDATION_INVALID_INPUT);
        });

        it('GET with an EAN param -> 400', async () => {
            const res = await call(
                admin,
                'GET',
                '/users?page=1&limit=5&EAN=480',
            );

            expect(res.status).toBe(400);
            expect(res.body.message).toContain('property EAN should not exist');
        });

        it.each([
            ['UNAUTHENTICATED', [Role.Unauthenticated]],
            ['an unknown role', ['GOD']],
            ['no roles', []],
            ['a duplicated role', [Role.Seller, Role.Seller]],
            ['a non-array', Role.Seller],
        ])('PATCH with %s', async (_label, roles) => {
            const res = await patchUsers(admin, [
                { user: id(cashier), update: { roles } },
            ]);

            expect(res.status).toBe(400);
            expect(model.byId(cashier._id)?.roles).toEqual([Role.Seller]);
        });

        it('POST with UNAUTHENTICATED', async () => {
            const res = await call(admin, 'POST', '/users', {
                users: [
                    {
                        name: 'ghost',
                        password: 'password123',
                        roles: [Role.Unauthenticated],
                    },
                ],
            });

            expect(res.status).toBe(400);
        });

        it('PATCH with a blank name', async () => {
            const res = await patchUsers(admin, [
                { user: id(cashier), update: { name: '   ' } },
            ]);

            expect(res.status).toBe(400);
        });

        it.each([
            ['a string', 'x'],
            ['an array', [{ name: 'x' }]],
        ])('PATCH with update as %s', async (_label, update) => {
            const res = await call(admin, 'PATCH', '/users', {
                updates: [{ user: id(cashier), update }],
            });

            expect(res.status).toBe(400);
        });

        it('PATCH naming the same user twice', async () => {
            const res = await patchUsers(admin, [
                { user: id(cashier), update: { isActive: false } },
                { user: id(cashier), update: { isActive: true } },
            ]);

            expect(res.status).toBe(400);
        });
    });

    describe('PATCH /users/me/password', () => {
        it('lets a cashier change their own password', async () => {
            const res = await call(cashier, 'PATCH', '/users/me/password', {
                currentPassword: 'secret',
                newPassword: 'fresh-secret',
            });

            expect(res.status).toBe(200);
            await expect(
                argon.verify(
                    model.byId(cashier._id)!.passwordHash,
                    'fresh-secret',
                ),
            ).resolves.toBe(true);
        });

        it('wrong current password -> 403 (not 401, which would end the session)', async () => {
            const res = await call(cashier, 'PATCH', '/users/me/password', {
                currentPassword: 'guess',
                newPassword: 'fresh-secret',
            });

            expect(res.status).toBe(403);
            expect(res.body).toMatchObject({
                error: ErrorCode.USER_WRONG_PASSWORD,
            });
        });

        it('missing current password -> 400', async () => {
            const res = await call(cashier, 'PATCH', '/users/me/password', {
                newPassword: 'fresh-secret',
            });

            expect(res.status).toBe(400);
        });

        it('a cashier still cannot reach PATCH /users', async () => {
            const res = await patchUsers(cashier, [
                { user: id(cashier), update: { roles: [Role.Admin] } },
            ]);

            expect(res.status).toBe(403);
            expect(model.byId(cashier._id)?.roles).toEqual([Role.Seller]);
        });
    });

    it('rejects a request with no session with 401', async () => {
        const res = await fetch(`${base}/users`, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                updates: [{ user: new Types.ObjectId(), update: {} }],
            }),
        });

        expect(res.status).toBe(401);
    });

    describe('sessions end when access changes (#12)', () => {
        /**
         * Two more signed-in sessions (refresh tokens) for each of `rows`,
         * on top of the default one every seeded user has (#310).
         */
        function signIn(...rows: FakeUserRow[]) {
            for (const row of rows) {
                tokens.seed(row._id);
                tokens.seed(row._id);
            }
        }

        it('deactivating a user revokes all their refresh tokens', async () => {
            signIn(cashier, manager);

            const res = await patchUsers(manager, [
                { user: id(cashier), update: { isActive: false } },
            ]);

            expect(res.status).toBe(200);
            expect(tokens.tokensOf(cashier._id)).toEqual([]);
            expect(tokens.tokensOf(manager._id)).toHaveLength(3);
        });

        it('changing a user’s roles revokes their refresh tokens', async () => {
            signIn(cashier);

            const res = await patchUsers(manager, [
                { user: id(cashier), update: { roles: [Role.Restocker] } },
            ]);

            expect(res.status).toBe(200);
            expect(tokens.tokensOf(cashier._id)).toEqual([]);
        });

        it('an admin password reset revokes the target’s refresh tokens', async () => {
            signIn(cashier);

            const res = await patchUsers(admin, [
                { user: id(cashier), update: { password: 'reset-password' } },
            ]);

            expect(res.status).toBe(200);
            expect(tokens.tokensOf(cashier._id)).toEqual([]);
        });

        it('an edit that changes no access keeps the sessions', async () => {
            signIn(cashier);

            const res = await patchUsers(manager, [
                {
                    user: id(cashier),
                    update: { roles: [Role.Seller], isActive: true },
                },
            ]);

            expect(res.status).toBe(200);
            expect(tokens.tokensOf(cashier._id)).toHaveLength(3);
        });

        it('a refused update revokes nothing', async () => {
            signIn(admin);

            const res = await patchUsers(manager, [
                { user: id(admin), update: { isActive: false } },
            ]);

            expect(res.status).toBe(403);
            expect(tokens.tokensOf(admin._id)).toHaveLength(3);
        });

        it('changing your own password ends your other sessions but keeps this one', async () => {
            const mine = new Types.ObjectId();
            const keep = tokens.seed(cashier._id, { family: mine });
            signIn(cashier, manager);

            const res = await call(
                cashier,
                'PATCH',
                '/users/me/password',
                { currentPassword: 'secret', newPassword: 'fresh-secret' },
                mine.toString(),
            );

            expect(res.status).toBe(200);
            expect(
                tokens.tokensOf(cashier._id).map((t) => t._id.toString()),
            ).toEqual([keep]);
            expect(tokens.tokensOf(manager._id)).toHaveLength(3);
        });

        it('without a session id in the token, a password change ends every session', async () => {
            tokens.seed(cashier._id);
            signIn(cashier);

            const res = await call(
                cashier,
                'PATCH',
                '/users/me/password',
                { currentPassword: 'secret', newPassword: 'fresh-secret' },
                '',
            );

            expect(res.status).toBe(200);
            expect(tokens.tokensOf(cashier._id)).toEqual([]);
        });

        it('a failed password change revokes nothing', async () => {
            signIn(cashier);

            const res = await call(cashier, 'PATCH', '/users/me/password', {
                currentPassword: 'guess',
                newPassword: 'fresh-secret',
            });

            expect(res.status).toBe(403);
            expect(tokens.tokensOf(cashier._id)).toHaveLength(3);
        });
    });

    describe('step-up re-auth (#310)', () => {
        const later = () => new Date(Date.now() + 60_000);
        let audit: { record: jest.Mock };
        beforeEach(() => {
            audit = app.get(AuditService);
            audit.record.mockClear();
        });

        /** `as` acting from a live session with no step-up. */
        const bare = (as: FakeUserRow) => openSession(as);

        const guarded: [string, () => Record<string, unknown>][] = [
            ['a password reset', () => ({ password: 'reset-password' })],
            ['a role change', () => ({ roles: [Role.Restocker] })],
            ['a deactivation', () => ({ isActive: false })],
        ];

        it.each(guarded)(
            '%s without a step-up -> 403 USER_REAUTH_REQUIRED, nothing changed or audited',
            async (_, change) => {
                const before = JSON.stringify(model.byId(cashier._id));
                const res = await call(
                    admin,
                    'PATCH',
                    '/users',
                    { updates: [{ user: id(cashier), update: change() }] },
                    bare(admin),
                );
                expect(res.status).toBe(403);
                expect(res.body.error).toBe(ErrorCode.USER_REAUTH_REQUIRED);
                expect(JSON.stringify(model.byId(cashier._id))).toBe(before);
                expect(audit.record).not.toHaveBeenCalled();
            },
        );

        it.each(guarded)('%s with a step-up succeeds', async (_, change) => {
            const res = await call(
                admin,
                'PATCH',
                '/users',
                { updates: [{ user: id(cashier), update: change() }] },
                openSession(admin, later()),
            );
            expect(res.status).toBe(200);
        });

        it.each([
            ['a rename', { name: 'till1' }],
            [
                'unchanged roles and isActive: true',
                {
                    roles: [Role.Seller],
                    isActive: true,
                },
            ],
        ])('%s needs no step-up', async (_, change) => {
            const res = await call(
                admin,
                'PATCH',
                '/users',
                { updates: [{ user: id(cashier), update: change }] },
                bare(admin),
            );
            expect(res.status).toBe(200);
        });

        describe('reactivation (#521)', () => {
            const reactivate = (session: ReturnType<typeof bare>) =>
                call(
                    admin,
                    'PATCH',
                    '/users',
                    {
                        updates: [
                            { user: id(manager), update: { name: 'boss' } },
                            { user: id(cashier), update: { isActive: true } },
                        ],
                    },
                    session,
                );
            beforeEach(() => {
                model.byId(cashier._id)!.isActive = false;
            });

            it('without a step-up -> 403, nothing changed or audited', async () => {
                const res = await reactivate(bare(admin));
                expect(res.status).toBe(403);
                expect(res.body.error).toBe(ErrorCode.USER_REAUTH_REQUIRED);
                expect(model.byId(cashier._id)?.isActive).toBe(false);
                expect(model.byId(manager._id)?.name).toBe('manager');
                expect(audit.record).not.toHaveBeenCalled();
            });

            it('with a step-up succeeds', async () => {
                const res = await reactivate(openSession(admin, later()));
                expect(res.status).toBe(200);
                expect(model.byId(cashier._id)?.isActive).toBe(true);
            });

            it('a USER_MANAGER reactivating a managed user needs one too', async () => {
                const body = {
                    updates: [
                        { user: id(cashier), update: { isActive: true } },
                    ],
                };
                const refused = await call(
                    manager,
                    'PATCH',
                    '/users',
                    body,
                    bare(manager),
                );
                expect(refused.status).toBe(403);
                expect(refused.body.error).toBe(ErrorCode.USER_REAUTH_REQUIRED);
                expect(model.byId(cashier._id)?.isActive).toBe(false);

                const ok = await call(
                    manager,
                    'PATCH',
                    '/users',
                    body,
                    openSession(manager, later()),
                );
                expect(ok.status).toBe(200);
                expect(model.byId(cashier._id)?.isActive).toBe(true);
            });
        });

        it('a bulk PATCH with one guarded entry needs one; the rename is rolled back', async () => {
            const res = await call(
                admin,
                'PATCH',
                '/users',
                {
                    updates: [
                        { user: id(manager), update: { name: 'boss' } },
                        { user: id(cashier), update: { isActive: false } },
                    ],
                },
                bare(admin),
            );
            expect(res.status).toBe(403);
            expect(model.byId(manager._id)?.name).toBe('manager');
        });

        it('POST /users always needs one', async () => {
            const body = {
                users: [
                    {
                        name: 'till7',
                        password: 'password1',
                        roles: [Role.Seller],
                    },
                ],
            };
            const refused = await call(
                admin,
                'POST',
                '/users',
                body,
                bare(admin),
            );
            expect(refused.status).toBe(403);
            expect(refused.body.error).toBe(ErrorCode.USER_REAUTH_REQUIRED);
            expect(model.rows.some((r) => r.name === 'till7')).toBe(false);

            const ok = await call(
                admin,
                'POST',
                '/users',
                body,
                openSession(admin, later()),
            );
            expect(ok.status).toBe(201);
        });

        it('an expired step-up (past 5 minutes) is refused', async () => {
            const sid = openSession(admin, new Date(Date.now() - 1));
            const res = await call(
                admin,
                'PATCH',
                '/users',
                {
                    updates: [
                        { user: id(cashier), update: { isActive: false } },
                    ],
                },
                sid,
            );
            expect(res.status).toBe(403);
            expect(res.body.error).toBe(ErrorCode.USER_REAUTH_REQUIRED);
        });

        it('a step-up of another session or another user does not count', async () => {
            const mine = bare(admin);
            const theirs = openSession(manager);
            stepUps.seed(manager._id, mine, later());
            stepUps.seed(admin._id, theirs, later());
            const res = await call(
                admin,
                'PATCH',
                '/users',
                {
                    updates: [
                        { user: id(cashier), update: { isActive: false } },
                    ],
                },
                mine,
            );
            expect(res.status).toBe(403);
            expect(res.body.error).toBe(ErrorCode.USER_REAUTH_REQUIRED);
        });

        it('a step-up whose session has ended does not count', async () => {
            const sid = openSession(admin, later());
            tokens.rows.clear();
            const res = await call(
                admin,
                'PATCH',
                '/users',
                {
                    updates: [
                        { user: id(cashier), update: { isActive: false } },
                    ],
                },
                sid,
            );
            // The ended session's access token is itself refused (#480).
            expect(res.status).toBe(401);
            expect(res.body.error).toBe(ErrorCode.AUTH_INVALID_TOKEN);
            expect(model.byId(cashier._id)?.isActive).toBe(true);
        });

        it('a legacy token without sid is refused', async () => {
            const res = await call(
                admin,
                'PATCH',
                '/users',
                {
                    updates: [
                        { user: id(cashier), update: { isActive: false } },
                    ],
                },
                '',
            );
            expect(res.status).toBe(403);
            expect(res.body.error).toBe(ErrorCode.USER_REAUTH_REQUIRED);
        });

        it('the own password change revokes the step-up', async () => {
            const sid = openSession(admin, later());
            const changed = await call(
                admin,
                'PATCH',
                '/users/me/password',
                { currentPassword: 'secret', newPassword: 'fresh-secret' },
                sid,
            );
            expect(changed.status).toBe(200);
            const res = await call(
                admin,
                'PATCH',
                '/users',
                {
                    updates: [
                        { user: id(cashier), update: { isActive: false } },
                    ],
                },
                sid,
            );
            expect(res.status).toBe(403);
            expect(res.body.error).toBe(ErrorCode.USER_REAUTH_REQUIRED);
        });
    });

    describe(`password policy: at least ${STRING_LIMITS.PASSWORD_MIN} characters (#12)`, () => {
        const short = 'x'.repeat(STRING_LIMITS.PASSWORD_MIN - 1);
        const enough = 'x'.repeat(STRING_LIMITS.PASSWORD_MIN);

        it('on create', async () => {
            const tooShort = await call(admin, 'POST', '/users', {
                users: [
                    { name: 'till9', password: short, roles: [Role.Seller] },
                ],
            });
            expect(tooShort.status).toBe(400);
            expect(String(tooShort.body.message)).toMatch(/password/);

            const ok = await call(admin, 'POST', '/users', {
                users: [
                    { name: 'till9', password: enough, roles: [Role.Seller] },
                ],
            });
            expect(ok.status).toBe(201);
        });

        it('on an admin reset', async () => {
            const tooShort = await patchUsers(admin, [
                { user: id(cashier), update: { password: short } },
            ]);
            expect(tooShort.status).toBe(400);

            const ok = await patchUsers(admin, [
                { user: id(cashier), update: { password: enough } },
            ]);
            expect(ok.status).toBe(200);
        });

        it('on the new password of /me/password, but not the current one', async () => {
            model.byId(cashier._id)!.passwordHash = await argon.hash('old');

            const tooShort = await call(
                cashier,
                'PATCH',
                '/users/me/password',
                {
                    currentPassword: 'old',
                    newPassword: short,
                },
            );
            expect(tooShort.status).toBe(400);

            // A legacy short current password is still accepted.
            const ok = await call(cashier, 'PATCH', '/users/me/password', {
                currentPassword: 'old',
                newPassword: enough,
            });
            expect(ok.status).toBe(200);
        });
    });

    it(`PATCH /users/me/password: ${RATE_LIMITS.password.account.limit} tries per user, then 429 (#12)`, async () => {
        const { limit, ttl } = RATE_LIMITS.password.account;
        const attempt = (as: FakeUserRow) =>
            call(as, 'PATCH', '/users/me/password', {
                currentPassword: 'guess',
                newPassword: 'fresh-secret',
            });
        // Every request that passes the JWT and role guards counts, however
        // it ends: the rate-limit guard runs after them but before the
        // ValidationPipe. An invalid body is a 400 without an argon2 verify,
        // so the budget is spent cheaply: a run of real argon2 verifies timed
        // out on a loaded runner (#109).
        const cheap = async (as: FakeUserRow) => {
            const res = await call(as, 'PATCH', '/users/me/password', {
                currentPassword: 'guess',
            });
            expect(res.status).toBe(400);
            expect(res.body.error).toBe(ErrorCode.VALIDATION_INVALID_INPUT);
        };

        // One real wrong guess (the attack being limited) counts too.
        expect((await attempt(cashier)).status).toBe(403);
        for (let i = 1; i < limit; i++) {
            await cheap(cashier);
        }

        const blocked = await attempt(cashier);
        expect(blocked.status).toBe(429);
        expect(blocked.body).toMatchObject({
            statusCode: 429,
            error: ErrorCode.RATE_LIMITED,
        });
        // The per-user throttler blocked it, with the production window,
        // not the (higher) per-IP one.
        expect(blocked.headers.get('retry-after-account')).toBe(
            String(ttl / 1000),
        );
        expect(blocked.headers.get('retry-after-ip')).toBeNull();

        // Another user on the same IP is unaffected (past the guard, so
        // validated).
        await cheap(manager);
    });
});
