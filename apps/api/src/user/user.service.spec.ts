import { AuditService } from '../audit/audit.service';
import { Test } from '@nestjs/testing';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import mongoose from 'mongoose';
import * as argon from 'argon2';

// argon2's exports cannot be spied on in place. Real argon2, with hash and
// verify wrapped so the tests can see how they are called, and hashes made
// with cheap parameters so the suite stays fast under load (#109).
jest.mock('argon2', () =>
    jest
        .requireActual<typeof import('./testing/cheap-argon2')>(
            './testing/cheap-argon2',
        )
        .cheapArgon2(),
);
import { UserService } from './user.service';
import { StepUpService } from '../auth/step-up/step-up.service';
import { RefreshTokenService } from '../auth/refresh-token/refresh-token.service';
import { SessionLivenessService } from '../auth/session-liveness.service';
import { User, UserSchema } from './user.schema';
import { Role } from '../auth/types';
import type { AuthUser } from '../auth/types';
import { AppError, ErrorCode, ForbiddenError } from '../common/errors';
import { UpdateBulkDto } from './types';
import {
    FakeUserModel,
    FakeUserRow,
    fakeConnection,
} from './testing/fake-user-model';

const stepUp = { assertLive: jest.fn().mockResolvedValue(undefined) };
const refreshTokens = {
    revokeAllForUser: jest.fn().mockResolvedValue(undefined),
    revokeAllForUsers: jest.fn().mockResolvedValue(undefined),
};
/** Whether the actor's session still stands inside the transaction (#374). */
const liveness = { isLive: jest.fn().mockResolvedValue(true) };
beforeEach(() => {
    stepUp.assertLive.mockClear();
    refreshTokens.revokeAllForUser.mockClear();
    refreshTokens.revokeAllForUsers.mockClear();
    liveness.isLive.mockClear();
});

const as = (row: FakeUserRow, roles = row.roles): AuthUser => ({
    userId: row._id.toString(),
    username: row.name,
    roles,
});

async function rejection(promise: Promise<unknown>) {
    try {
        await promise;
    } catch (err) {
        const e = err as AppError;
        return { status: e.statusCode, code: e.code };
    }
    throw new Error('expected a rejection');
}

describe('UserService', () => {
    let service: UserService;
    let model: FakeUserModel;
    let admin: FakeUserRow;
    let manager: FakeUserRow;
    let cashier: FakeUserRow;

    beforeEach(async () => {
        model = new FakeUserModel();
        admin = model.seed({ name: 'admin', roles: [Role.Admin] });
        manager = model.seed({ name: 'manager', roles: [Role.UserManager] });
        cashier = model.seed({ name: 'cashier', roles: [Role.Seller] });

        const moduleRef = await Test.createTestingModule({
            providers: [
                {
                    provide: AuditService,
                    useValue: {
                        record: jest.fn().mockResolvedValue(undefined),
                    },
                },
                UserService,
                { provide: StepUpService, useValue: stepUp },
                { provide: RefreshTokenService, useValue: refreshTokens },
                { provide: SessionLivenessService, useValue: liveness },
                {
                    provide: getConnectionToken(),
                    useValue: fakeConnection(model),
                },
                { provide: getModelToken(User.name), useValue: model },
            ],
        }).compile();

        service = moduleRef.get(UserService);
    });

    const update = (actor: AuthUser, updates: UpdateBulkDto['updates']) =>
        service.update(actor, { updates });

    describe('step-up (#310)', () => {
        const refuse = () =>
            stepUp.assertLive.mockRejectedValueOnce(
                new ForbiddenError(ErrorCode.USER_REAUTH_REQUIRED, 'x'),
            );

        it.each([
            ['a rename', { name: 'till1' }],
            ['unchanged roles', { roles: [Role.Seller] }],
            ['isActive: true on an active user', { isActive: true }],
        ])('%s needs no step-up', async (_, change) => {
            await update(as(admin), [
                { user: cashier._id.toString(), update: change },
            ]);
            expect(stepUp.assertLive).not.toHaveBeenCalled();
        });

        it('a reactivation is refused without a step-up (#521)', async () => {
            model.byId(cashier._id)!.isActive = false;
            refuse();
            const err = await rejection(
                update(as(admin), [
                    {
                        user: manager._id.toString(),
                        update: { name: 'm2' },
                    },
                    {
                        user: cashier._id.toString(),
                        update: { isActive: true },
                    },
                ]),
            );
            expect(err).toEqual({
                status: 403,
                code: ErrorCode.USER_REAUTH_REQUIRED,
            });
            expect(model.byId(cashier._id)?.isActive).toBe(false);
            expect(model.byId(manager._id)?.name).toBe('manager');
        });

        it('a reactivation with a live step-up succeeds (#521)', async () => {
            model.byId(cashier._id)!.isActive = false;
            await update(as(admin), [
                { user: cashier._id.toString(), update: { isActive: true } },
            ]);
            expect(stepUp.assertLive).toHaveBeenCalled();
            expect(model.byId(cashier._id)?.isActive).toBe(true);
        });

        it.each([
            ['a password reset', { password: 'new-secret' }],
            ['a role change', { roles: [Role.Seller, Role.Adjuster] }],
            ['a deactivation', { isActive: false }],
        ])(
            '%s is refused without a step-up and changes nothing',
            async (_, change) => {
                refuse();
                const before = JSON.stringify(model.byId(cashier._id));
                const err = await rejection(
                    update(as(admin), [
                        {
                            user: manager._id.toString(),
                            update: { name: 'm2' },
                        },
                        { user: cashier._id.toString(), update: change },
                    ]),
                );
                expect(err).toEqual({
                    status: 403,
                    code: ErrorCode.USER_REAUTH_REQUIRED,
                });
                expect(JSON.stringify(model.byId(cashier._id))).toBe(before);
                expect(model.byId(manager._id)?.name).toBe('manager');
            },
        );

        it('creating a user always needs a step-up', async () => {
            refuse();
            const err = await rejection(
                service.create(as(admin), {
                    users: [
                        {
                            name: 'new',
                            password: 'password1',
                            roles: [Role.Seller],
                        },
                    ],
                }),
            );
            expect(err.code).toBe(ErrorCode.USER_REAUTH_REQUIRED);
        });
    });

    describe('verifyOwnPassword', () => {
        it('returns the user with the verified hash on the right password, null otherwise', async () => {
            const id = cashier._id.toString();
            const hash = await argon.hash('right-pass');
            model.byId(cashier._id)!.passwordHash = hash;
            await expect(
                service.verifyOwnPassword(id, 'right-pass'),
            ).resolves.toEqual({
                _id: cashier._id,
                name: 'cashier',
                roles: [Role.Seller],
                isActive: true,
                passwordHash: hash,
            });
            await expect(
                service.verifyOwnPassword(id, 'wrong-pass'),
            ).resolves.toBeNull();
            model.byId(cashier._id)!.isActive = false;
            await expect(
                service.verifyOwnPassword(id, 'right-pass'),
            ).resolves.toBeNull();
            await expect(
                service.verifyOwnPassword('nope', 'right-pass'),
            ).resolves.toBeNull();
        });
    });

    describe('update', () => {
        it('applies each entry with updateOne + runValidators, never bulkWrite', async () => {
            await update(as(admin), [
                { user: cashier._id.toString(), update: { name: 'till1' } },
                {
                    user: manager._id.toString(),
                    update: { roles: [Role.UserManager, Role.Seller] },
                },
            ]);

            const updates = model.writes.filter((w) => w.op === 'updateOne');
            expect(updates).toHaveLength(2);
            for (const call of updates) {
                expect(call.options).toMatchObject({ runValidators: true });
                expect(call.options?.session).toBeDefined();
            }
            expect(model.byId(cashier._id)?.name).toBe('till1');
        });

        it('stores an argon2 hash, never the password', async () => {
            await update(as(admin), [
                {
                    user: cashier._id.toString(),
                    update: { password: 'new-secret' },
                },
            ]);

            const row = model.byId(cashier._id)!;
            expect(row).not.toHaveProperty('password');
            // #361 owner decision: a reset password must be changed at next login.
            expect(row).toMatchObject({ mustChangePassword: true });
            await expect(
                argon.verify(row.passwordHash, 'new-secret'),
            ).resolves.toBe(true);
        });

        it.each([
            [
                'an update',
                () =>
                    update(as(admin), [
                        { user: cashier._id.toString(), update: { name: 'x' } },
                    ]),
            ],
            [
                'a create',
                () =>
                    service.create(as(admin), {
                        users: [
                            { name: 'x', password: 'pw', roles: [Role.Seller] },
                        ],
                    }),
            ],
        ])(
            '%s whose session ended meanwhile is 401 and changes nothing (#374)',
            async (_, run) => {
                liveness.isLive.mockResolvedValueOnce(false);
                await expect(rejection(run())).resolves.toEqual({
                    status: 401,
                    code: ErrorCode.AUTH_INVALID_TOKEN,
                });
                expect(model.rows.some((row) => row.name === 'x')).toBe(false);
            },
        );

        it('rolls the change back when the revocation fails (#374)', async () => {
            refreshTokens.revokeAllForUsers.mockRejectedValueOnce(
                new Error('db down'),
            );
            const demote = () =>
                update(as(admin), [
                    {
                        user: cashier._id.toString(),
                        update: { roles: [Role.Restocker] },
                    },
                ]);

            await expect(rejection(demote())).resolves.toMatchObject({
                status: 500,
            });
            expect(model.byId(cashier._id)?.roles).toEqual([Role.Seller]);

            // The identical retry is a real change again, so it revokes.
            await demote();
            expect(refreshTokens.revokeAllForUsers).toHaveBeenLastCalledWith(
                [cashier._id.toString()],
                expect.anything(),
            );
        });

        it("authorizes with the actor's stored roles, not the JWT's", async () => {
            // A JWT minted before a demotion still says ADMIN.
            const stale = as(manager, [Role.Admin]);

            await expect(
                rejection(
                    update(stale, [
                        {
                            user: admin._id.toString(),
                            update: { password: 'x' },
                        },
                    ]),
                ),
            ).resolves.toEqual({
                status: 403,
                code: ErrorCode.USER_TARGET_FORBIDDEN,
            });
        });

        it('refuses a manager demoted since their JWT was issued', async () => {
            model.byId(manager._id)!.roles = [Role.Seller];
            const stale = as(manager, [Role.UserManager]);

            await expect(
                rejection(
                    update(stale, [
                        {
                            user: cashier._id.toString(),
                            update: { isActive: false },
                        },
                    ]),
                ),
            ).resolves.toEqual({ status: 403, code: ErrorCode.FORBIDDEN });
            await expect(
                rejection(
                    service.create(stale, {
                        users: [
                            { name: 'x', password: 'pw', roles: [Role.Seller] },
                        ],
                    }),
                ),
            ).resolves.toEqual({ status: 403, code: ErrorCode.FORBIDDEN });
            expect(model.byId(cashier._id)?.isActive).toBe(true);
        });

        it('refuses a deactivated or deleted actor', async () => {
            model.byId(manager._id)!.isActive = false;
            const body = [
                { user: manager._id.toString(), update: { name: 'x' } },
            ];

            await expect(rejection(update(as(manager), body))).resolves.toEqual(
                { status: 403, code: ErrorCode.FORBIDDEN },
            );

            model.rows = model.rows.filter((r) => r !== manager);
            await expect(rejection(update(as(manager), body))).resolves.toEqual(
                { status: 403, code: ErrorCode.FORBIDDEN },
            );
        });

        it('answers an unknown target with 404 and changes nothing', async () => {
            const ghost = new mongoose.Types.ObjectId().toString();

            await expect(
                rejection(
                    update(as(admin), [
                        { user: cashier._id.toString(), update: { name: 'y' } },
                        { user: ghost, update: { name: 'z' } },
                    ]),
                ),
            ).resolves.toEqual({ status: 404, code: ErrorCode.NOT_FOUND });
            expect(model.byId(cashier._id)?.name).toBe('cashier');
        });

        it('rolls back the whole batch when one entry is forbidden', async () => {
            await expect(
                rejection(
                    update(as(manager), [
                        {
                            user: cashier._id.toString(),
                            update: { isActive: false },
                        },
                        {
                            user: admin._id.toString(),
                            update: { isActive: false },
                        },
                    ]),
                ),
            ).resolves.toEqual({
                status: 403,
                code: ErrorCode.USER_TARGET_FORBIDDEN,
            });
            expect(model.byId(cashier._id)?.isActive).toBe(true);
            expect(model.writes.some((w) => w.op === 'updateOne')).toBe(false);
        });

        it('revokes the users whose roles or active flag changed, in the same transaction (#12, #374)', async () => {
            await update(as(admin), [
                { user: cashier._id.toString(), update: { isActive: false } },
                {
                    user: manager._id.toString(),
                    update: { roles: [Role.UserManager], name: 'mgr' },
                },
            ]);

            expect(refreshTokens.revokeAllForUsers.mock.calls).toEqual([
                [[cashier._id.toString()], expect.anything()],
            ]);
        });

        it('also revokes a user whose password an admin reset', async () => {
            await update(as(admin), [
                {
                    user: cashier._id.toString(),
                    update: { password: 'reset-password' },
                },
            ]);

            expect(refreshTokens.revokeAllForUsers.mock.calls).toEqual([
                [[cashier._id.toString()], expect.anything()],
            ]);
        });
    });

    describe('last active admin (rule 5)', () => {
        let admin2: FakeUserRow;

        beforeEach(() => {
            admin2 = model.seed({ name: 'admin2', roles: [Role.Admin] });
        });

        it('lets one of two admins demote the other', async () => {
            await update(as(admin), [
                {
                    user: admin2._id.toString(),
                    update: { roles: [Role.Seller] },
                },
            ]);

            expect(model.byId(admin2._id)?.roles).toEqual([Role.Seller]);
        });

        it('write-locks every active admin before a demotion', async () => {
            await update(as(admin), [
                { user: admin2._id.toString(), update: { isActive: false } },
            ]);

            // The first write is the actor's own lock (#374).
            const [actorLock, first, second] = model.writes;
            expect(actorLock).toMatchObject({
                op: 'findOneAndUpdate',
                filter: { _id: admin._id.toString() },
                options: { timestamps: false },
            });
            expect(first).toMatchObject({
                op: 'updateMany',
                filter: { roles: Role.Admin, isActive: true },
                update: { $inc: { adminLock: 1 } },
                options: { timestamps: false },
            });
            expect(first.options?.session).toBeDefined();
            expect(second).toMatchObject({ op: 'updateOne' });
        });

        it('does not lock admins for changes that keep every admin', async () => {
            await update(as(admin), [
                { user: cashier._id.toString(), update: { isActive: false } },
            ]);

            expect(model.writes.some((w) => w.op === 'updateMany')).toBe(false);
        });

        it('refuses a bulk update that together removes every admin', async () => {
            await expect(
                rejection(
                    update(as(admin), [
                        {
                            user: admin2._id.toString(),
                            update: { roles: [Role.UserManager] },
                        },
                        {
                            user: admin._id.toString(),
                            update: { isActive: false },
                        },
                    ]),
                ),
            ).resolves.toEqual({
                status: 403,
                code: ErrorCode.USER_LAST_ADMIN,
            });

            expect(model.byId(admin._id)?.isActive).toBe(true);
            expect(model.byId(admin2._id)?.roles).toEqual([Role.Admin]);
        });

        it('refuses the second of two concurrent cross-demotions', async () => {
            const results = await Promise.allSettled([
                update(as(admin), [
                    {
                        user: admin2._id.toString(),
                        update: { isActive: false },
                    },
                ]),
                update(as(admin2), [
                    {
                        user: admin._id.toString(),
                        update: { roles: [Role.Seller] },
                    },
                ]),
            ]);

            // Whichever runs second sees the first one's commit: its actor is
            // no longer an active admin, so it is refused (403) either way.
            const refused = results.filter((r) => r.status === 'rejected');
            expect(refused).toHaveLength(1);
            expect((refused[0] as PromiseRejectedResult).reason).toMatchObject({
                statusCode: 403,
            });
            expect(
                model.rows.filter(
                    (r) => r.isActive && r.roles.includes(Role.Admin),
                ),
            ).toHaveLength(1);
        });

        it('ignores inactive admins when counting', async () => {
            model.byId(admin2._id)!.isActive = false;

            await expect(
                rejection(
                    update(as(admin), [
                        {
                            user: admin._id.toString(),
                            update: { isActive: false },
                        },
                    ]),
                ),
            ).resolves.toEqual({
                status: 403,
                code: ErrorCode.USER_LAST_ADMIN,
            });
        });
    });

    describe('create', () => {
        it('refuses a manager creating an ADMIN, and inserts nothing', async () => {
            await expect(
                rejection(
                    service.create(as(manager), {
                        users: [
                            {
                                name: 'mole',
                                password: 'pw',
                                roles: [Role.Admin],
                            },
                        ],
                    }),
                ),
            ).resolves.toEqual({
                status: 403,
                code: ErrorCode.USER_ROLE_NOT_GRANTABLE,
            });
            expect(model.rows.some((r) => r.name === 'mole')).toBe(false);
        });

        it('refuses a manager creating another USER_MANAGER', async () => {
            await expect(
                rejection(
                    service.create(as(manager), {
                        users: [
                            {
                                name: 'm3',
                                password: 'pw',
                                roles: [Role.UserManager],
                            },
                        ],
                    }),
                ),
            ).resolves.toEqual({
                status: 403,
                code: ErrorCode.USER_ROLE_NOT_GRANTABLE,
            });
        });

        it('lets a manager create staff and an admin create anyone', async () => {
            await service.create(as(manager), {
                users: [
                    {
                        name: 'm3',
                        password: 'pw',
                        roles: [Role.Seller, Role.Adjuster, Role.Restocker],
                    },
                ],
            });
            await service.create(as(admin), {
                users: [
                    {
                        name: 'boss2',
                        password: 'pw',
                        roles: [Role.Admin, Role.Seller],
                    },
                ],
            });

            expect(model.rows.map((r) => r.name)).toEqual(
                expect.arrayContaining(['m3', 'boss2']),
            );
        });
    });

    describe('changeOwnPassword', () => {
        beforeEach(async () => {
            model.byId(cashier._id)!.passwordHash = await argon.hash('old-pw');
        });

        it('changes the password when the current one matches', async () => {
            await service.changeOwnPassword(as(cashier), {
                currentPassword: 'old-pw',
                newPassword: 'new-pw',
            });

            await expect(
                service.checkCredentials('cashier', 'new-pw'),
            ).resolves.toMatchObject({ name: 'cashier' });
            await expect(
                service.checkCredentials('cashier', 'old-pw'),
            ).resolves.toBeNull();
        });

        it('ends the other sessions in the same transaction, or changes nothing (#374)', async () => {
            const actor = { ...as(cashier), sid: 'mine' };
            const dto = { currentPassword: 'old-pw', newPassword: 'new-pw' };
            refreshTokens.revokeAllForUser.mockRejectedValueOnce(
                new Error('db down'),
            );
            await expect(
                rejection(service.changeOwnPassword(actor, dto)),
            ).resolves.toMatchObject({ status: 500 });

            // The current password still stands, so the retry works.
            await service.changeOwnPassword(actor, dto);
            expect(refreshTokens.revokeAllForUser).toHaveBeenLastCalledWith(
                actor.userId,
                expect.anything(),
                { keepSid: 'mine' },
            );
        });

        it('is refused with 401 when the session ended meanwhile (#374)', async () => {
            liveness.isLive.mockResolvedValueOnce(false);
            await expect(
                rejection(
                    service.changeOwnPassword(as(cashier), {
                        currentPassword: 'old-pw',
                        newPassword: 'new-pw',
                    }),
                ),
            ).resolves.toEqual({
                status: 401,
                code: ErrorCode.AUTH_INVALID_TOKEN,
            });
            await expect(
                argon.verify(model.byId(cashier._id)!.passwordHash, 'old-pw'),
            ).resolves.toBe(true);
        });

        it('refuses a wrong current password with 403', async () => {
            await expect(
                rejection(
                    service.changeOwnPassword(as(cashier), {
                        currentPassword: 'guess',
                        newPassword: 'new-pw',
                    }),
                ),
            ).resolves.toEqual({
                status: 403,
                code: ErrorCode.USER_WRONG_PASSWORD,
            });
            await expect(
                argon.verify(model.byId(cashier._id)!.passwordHash, 'old-pw'),
            ).resolves.toBe(true);
        });

        // #361: the bootstrap ADMIN's temporary password.
        describe('while a change is required', () => {
            beforeEach(() => {
                Object.assign(model.byId(cashier._id)!, {
                    mustChangePassword: true,
                });
            });

            it('reports the flag at login', async () => {
                await expect(
                    service.checkCredentials('cashier', 'old-pw'),
                ).resolves.toMatchObject({ mustChangePassword: true });
            });

            it('refuses reusing the temporary password with 400', async () => {
                await expect(
                    rejection(
                        service.changeOwnPassword(as(cashier), {
                            currentPassword: 'old-pw',
                            newPassword: 'old-pw',
                        }),
                    ),
                ).resolves.toEqual({
                    status: 400,
                    code: ErrorCode.USER_PASSWORD_UNCHANGED,
                });
            });

            it('clears the flag with the change', async () => {
                await service.changeOwnPassword(as(cashier), {
                    currentPassword: 'old-pw',
                    newPassword: 'new-pw',
                });
                const info = await service.checkCredentials(
                    'cashier',
                    'new-pw',
                );
                expect(info).not.toHaveProperty('mustChangePassword');
            });
        });
    });
});

describe('UserService.checkCredentials (no enumeration, #12)', () => {
    let service: UserService;
    let model: FakeUserModel;
    const verify = jest.mocked(argon.verify);

    beforeEach(async () => {
        model = new FakeUserModel();
        model.seed({
            name: 'cashier',
            passwordHash: await argon.hash('right-password'),
        });
        const moduleRef = await Test.createTestingModule({
            providers: [
                {
                    provide: AuditService,
                    useValue: {
                        record: jest.fn().mockResolvedValue(undefined),
                    },
                },
                UserService,
                { provide: StepUpService, useValue: stepUp },
                { provide: RefreshTokenService, useValue: refreshTokens },
                { provide: SessionLivenessService, useValue: liveness },
                {
                    provide: getConnectionToken(),
                    useValue: fakeConnection(model),
                },
                { provide: getModelToken(User.name), useValue: model },
            ],
        }).compile();
        await moduleRef.init();
        service = moduleRef.get(UserService);
        verify.mockClear();
    });

    it('runs one argon2 verify for an unknown user, against a real argon2 hash', async () => {
        await expect(
            service.checkCredentials('nobody', 'right-password'),
        ).resolves.toBeNull();

        expect(verify).toHaveBeenCalledTimes(1);
        const [hash, password] = verify.mock.calls[0] as [string, string];
        expect(hash).toMatch(/^\$argon2id\$/);
        expect(password).toBe('right-password');
    });

    it('uses the same dummy hash every time', async () => {
        await service.checkCredentials('nobody', 'a');
        await service.checkCredentials('someone-else', 'b');

        const [first, second] = verify.mock.calls.map(([hash]) => hash);
        expect(first).toBe(second);
    });

    it('runs one verify for a wrong password too', async () => {
        await expect(
            service.checkCredentials('cashier', 'wrong-password'),
        ).resolves.toBeNull();

        expect(verify).toHaveBeenCalledTimes(1);
    });

    it('returns the user (active or not) on the right password', async () => {
        await expect(
            service.checkCredentials('cashier', 'right-password'),
        ).resolves.toMatchObject({ name: 'cashier', isActive: true });
    });
});

describe('UserService create and update password hashing (#373, #374)', () => {
    const hash = jest.mocked(argon.hash);
    let model: FakeUserModel;
    let admin: FakeUserRow;
    let manager: FakeUserRow;
    let cashier: FakeUserRow;
    /** How often each transaction runs its callback, as driver retries do. */
    let attempts: number;
    let service: UserService;

    beforeEach(async () => {
        attempts = 1;
        model = new FakeUserModel();
        admin = model.seed({ name: 'admin', roles: [Role.Admin] });
        manager = model.seed({ name: 'manager', roles: [Role.UserManager] });
        cashier = model.seed({ name: 'cashier', roles: [Role.Seller] });
        const connection = {
            startSession: () =>
                Promise.resolve({
                    withTransaction: async (
                        fn: (s: mongoose.ClientSession) => Promise<unknown>,
                    ) => {
                        for (let i = 0; i < attempts; i++)
                            await fn({} as mongoose.ClientSession);
                    },
                    endSession: () => Promise.resolve(),
                }),
        };
        const moduleRef = await Test.createTestingModule({
            providers: [
                { provide: AuditService, useValue: { record: jest.fn() } },
                UserService,
                { provide: StepUpService, useValue: stepUp },
                { provide: RefreshTokenService, useValue: refreshTokens },
                { provide: SessionLivenessService, useValue: liveness },
                { provide: getConnectionToken(), useValue: connection },
                { provide: getModelToken(User.name), useValue: model },
            ],
        }).compile();
        service = moduleRef.get(UserService);
        hash.mockClear();
    });

    const reset = (actor: FakeUserRow, ...ids: string[]) =>
        service.update(as(actor), {
            updates: ids.map((user) => ({
                user,
                update: { password: `new-pw-${user}` },
            })),
        });

    it('hashes nothing for a reset the policy refuses', async () => {
        // Only an ADMIN may reset another user's password.
        await expect(
            rejection(reset(manager, cashier._id.toString())),
        ).resolves.toMatchObject({ status: 403 });
        expect(hash).not.toHaveBeenCalled();
    });

    it('hashes nothing when a target does not exist', async () => {
        await expect(
            rejection(
                reset(
                    admin,
                    cashier._id.toString(),
                    new mongoose.Types.ObjectId().toString(),
                ),
            ),
        ).resolves.toMatchObject({ status: 404 });
        expect(hash).not.toHaveBeenCalled();
    });

    it('hashes nothing without a step-up', async () => {
        stepUp.assertLive.mockRejectedValueOnce(
            new ForbiddenError(ErrorCode.USER_REAUTH_REQUIRED, 'x'),
        );
        await expect(
            rejection(reset(admin, cashier._id.toString())),
        ).resolves.toMatchObject({ code: ErrorCode.USER_REAUTH_REQUIRED });
        expect(hash).not.toHaveBeenCalled();
    });

    const create = (actor: FakeUserRow, role = Role.Seller) =>
        service.create(as(actor), {
            users: ['a', 'b'].map((name) => ({
                name,
                password: `pw-${name}`,
                roles: [role],
            })),
        });

    it('hashes nothing for a refused create (#374)', async () => {
        await expect(
            rejection(create(manager, Role.Admin)),
        ).resolves.toMatchObject({ code: ErrorCode.USER_ROLE_NOT_GRANTABLE });
        stepUp.assertLive.mockRejectedValueOnce(
            new ForbiddenError(ErrorCode.USER_REAUTH_REQUIRED, 'x'),
        );
        await expect(rejection(create(admin))).resolves.toMatchObject({
            code: ErrorCode.USER_REAUTH_REQUIRED,
        });
        expect(hash).not.toHaveBeenCalled();
    });

    it('a create hashes each password once however often it retries (#374)', async () => {
        attempts = 3;
        await create(admin);
        expect(hash.mock.calls).toEqual([['pw-a'], ['pw-b']]);
    });

    it('hashes each password once however often the transaction retries', async () => {
        attempts = 3;
        const ids = [cashier, manager].map((row) => row._id.toString());
        await reset(admin, ...ids);

        expect(hash.mock.calls).toEqual(ids.map((id) => [`new-pw-${id}`]));
        for (const id of ids)
            await expect(
                argon.verify(model.byId(id)!.passwordHash, `new-pw-${id}`),
            ).resolves.toBe(true);
    });
});

describe('UserService.lockVerifiedUser (#373)', () => {
    let service: UserService;
    let model: FakeUserModel;
    let cashier: FakeUserRow;
    const session = {} as mongoose.ClientSession;

    beforeEach(async () => {
        model = new FakeUserModel();
        cashier = model.seed({
            name: 'cashier',
            roles: [Role.Seller],
            passwordHash: 'verified-hash',
        });
        const moduleRef = await Test.createTestingModule({
            providers: [
                { provide: AuditService, useValue: { record: jest.fn() } },
                UserService,
                { provide: StepUpService, useValue: stepUp },
                { provide: RefreshTokenService, useValue: refreshTokens },
                { provide: SessionLivenessService, useValue: liveness },
                {
                    provide: getConnectionToken(),
                    useValue: fakeConnection(model),
                },
                { provide: getModelToken(User.name), useValue: model },
            ],
        }).compile();
        service = moduleRef.get(UserService);
    });

    const lock = () =>
        service.lockVerifiedUser(
            { _id: cashier._id, passwordHash: 'verified-hash' },
            session,
        );

    it('writes the row in the session and returns its current state, not the verified one', async () => {
        const row = model.byId(cashier._id)!;
        row.roles = [Role.Restocker];
        Object.assign(row, { mustChangePassword: true });

        await expect(lock()).resolves.toEqual({
            _id: cashier._id,
            name: 'cashier',
            roles: [Role.Restocker],
            isActive: true,
            mustChangePassword: true,
        });
        expect(model.writes).toEqual([
            expect.objectContaining({
                op: 'findOneAndUpdate',
                options: { session, timestamps: false },
            }),
        ]);
    });

    it.each([
        ['the password was replaced', { passwordHash: 'new-hash' }],
        ['the account was deactivated', { isActive: false }],
    ])('refuses once %s', async (_, change) => {
        Object.assign(model.byId(cashier._id)!, change);
        await expect(lock()).resolves.toBeNull();
    });
});

describe('UserService argon2 parameters (#109)', () => {
    const hash = jest.mocked(argon.hash);

    it("hashes every password with argon2's defaults: only the specs make them cheap", async () => {
        const model = new FakeUserModel();
        const admin = model.seed({ name: 'admin', roles: [Role.Admin] });
        const cashier = model.seed({
            name: 'cashier',
            roles: [Role.Seller],
            passwordHash: await argon.hash('old-pw'),
        });
        const moduleRef = await Test.createTestingModule({
            providers: [
                {
                    provide: AuditService,
                    useValue: {
                        record: jest.fn().mockResolvedValue(undefined),
                    },
                },
                UserService,
                { provide: StepUpService, useValue: stepUp },
                { provide: RefreshTokenService, useValue: refreshTokens },
                { provide: SessionLivenessService, useValue: liveness },
                {
                    provide: getConnectionToken(),
                    useValue: fakeConnection(model),
                },
                { provide: getModelToken(User.name), useValue: model },
            ],
        }).compile();
        const service = moduleRef.get(UserService);
        hash.mockClear();

        await service.create(as(admin), {
            users: [
                { name: 'till2', password: 'create-pw', roles: [Role.Seller] },
            ],
        });
        await service.update(as(admin), {
            updates: [
                {
                    user: cashier._id.toString(),
                    update: { password: 'reset-pw' },
                },
            ],
        });
        await service.changeOwnPassword(as(cashier), {
            currentPassword: 'reset-pw',
            newPassword: 'own-pw',
        });
        await service.checkCredentials('nobody', 'x'); // the dummy hash

        // No options: production gets the library defaults (64 MiB, t=3, p=4).
        expect(hash.mock.calls).toStrictEqual([
            ['create-pw'],
            ['reset-pw'],
            ['own-pw'],
            [expect.any(String)],
        ]);
    });
});

describe('User schema roles', () => {
    const UserModel = mongoose.model(User.name, UserSchema);

    const rolesError = (roles: string[]) =>
        new UserModel({ name: 'a', passwordHash: 'h', roles }).validateSync()
            ?.errors['roles.0']?.kind;

    it('stores assignable roles and rejects UNAUTHENTICATED', () => {
        expect(rolesError([Role.Admin])).toBeUndefined();
        expect(rolesError([Role.Unauthenticated])).toBe('enum');
    });
});

describe('UserService.getAll count (issue #16)', () => {
    it('counts exactly, never by the collection estimate, with no name filter', async () => {
        const chain = {
            sort: () => chain,
            skip: () => chain,
            limit: () => chain,
            select: () => chain,
            lean: () => Promise.resolve([]),
        };
        const model = {
            find: jest.fn(() => chain),
            countDocuments: jest.fn().mockResolvedValue(3),
            estimatedDocumentCount: jest.fn().mockResolvedValue(99),
        };
        const moduleRef = await Test.createTestingModule({
            providers: [
                {
                    provide: AuditService,
                    useValue: {
                        record: jest.fn().mockResolvedValue(undefined),
                    },
                },
                UserService,
                { provide: StepUpService, useValue: stepUp },
                { provide: RefreshTokenService, useValue: refreshTokens },
                { provide: SessionLivenessService, useValue: liveness },
                { provide: getConnectionToken(), useValue: {} },
                { provide: getModelToken(User.name), useValue: model },
            ],
        }).compile();
        const service = moduleRef.get(UserService);

        const result = await service.getAll({
            page: 1,
            limit: 5,
        } as Parameters<UserService['getAll']>[0]);

        expect(model.countDocuments).toHaveBeenCalledWith({});
        expect(model.estimatedDocumentCount).not.toHaveBeenCalled();
        expect(result.totalItems).toBe(3);
    });
});
