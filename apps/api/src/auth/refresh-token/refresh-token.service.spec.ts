import { Types } from 'mongoose';
import { RefreshTokenService } from './refresh-token.service';
import { RefreshTokenSchema } from './refresh-token.schema';
import {
    FakeRefreshTokenModel,
    TokenOwner,
} from './testing/fake-refresh-token-model';
import { Role } from '../types';
import { AppError, ErrorCode } from '../../common/errors';
import { TypedConfigService } from '../../common/typed-config/typed-config.service';
import type { ClientSession, Connection, Model } from 'mongoose';
import type { User } from '../../user/user.schema';
import {
    FakeUserModel,
    fakeConnection,
} from '../../user/testing/fake-user-model';
import { RefreshToken } from './refresh-token.schema';
import type { StepUp } from '../step-up/step-up.schema';
import { FakeStepUpModel } from '../step-up/testing/fake-step-up-model';

/** The transaction of the account change that revokes. */
const session = {} as ClientSession;
const inSession = { session };

const config = {
    get: (key: string) => (key === 'REFRESH_EXPIRY_S' ? 86_400 : undefined),
} as unknown as TypedConfigService;

async function rejection(promise: Promise<unknown>) {
    try {
        await promise;
    } catch (err) {
        return err as AppError;
    }
    throw new Error('expected a rejection');
}

describe('RefreshTokenService', () => {
    let model: FakeRefreshTokenModel;
    let stepUps: FakeStepUpModel;
    let users: FakeUserModel;
    let service: RefreshTokenService;
    let cashier: TokenOwner;

    beforeEach(() => {
        model = new FakeRefreshTokenModel();
        stepUps = new FakeStepUpModel();
        users = new FakeUserModel();
        service = new RefreshTokenService(
            model as unknown as Model<RefreshToken>,
            config,
            stepUps as unknown as Model<StepUp>,
            users as unknown as Model<User>,
            fakeConnection(model, stepUps) as unknown as Connection,
        );
        cashier = model.addUser({
            _id: new Types.ObjectId(),
            name: 'cashier',
            roles: [Role.Seller],
            isActive: true,
        });
    });

    describe('create', () => {
        it('starts a new session (family) per login', async () => {
            const a = await service.create(cashier._id.toString());
            const b = await service.create(cashier._id.toString());

            expect(a.sid).not.toBe(b.sid);
            expect(model.rows.get(a.refreshId)?.family?.toString()).toBe(a.sid);
        });

        it('ends the session REFRESH_EXPIRY_S after login and returns that expiry', async () => {
            jest.useFakeTimers({ now: new Date('2026-09-01T08:00:00Z') });
            try {
                const created = await service.create(cashier._id.toString());

                expect(created.expiry).toEqual(
                    new Date('2026-09-02T08:00:00Z'),
                );
                expect(model.rows.get(created.refreshId)?.expiry).toEqual(
                    created.expiry,
                );
            } finally {
                jest.useRealTimers();
            }
        });
    });

    describe('rotate', () => {
        it('replaces the token, keeping its expiry and session', async () => {
            const family = new Types.ObjectId();
            const expiry = new Date(Date.now() + 60_000);
            const oldId = model.seed(cashier, { expiry, family });

            const { refreshId, jwtPayload } = await service.rotate(oldId);

            expect(model.rows.has(oldId)).toBe(false);
            expect(model.rows.get(refreshId)).toMatchObject({
                expiry,
                family,
            });
            expect(jwtPayload).toEqual({
                userId: cashier._id.toString(),
                username: 'cashier',
                roles: [Role.Seller],
                sid: family.toString(),
            });
        });

        it('does not extend the session: a later rotation returns the login expiry (#21)', async () => {
            jest.useFakeTimers({ now: new Date('2026-09-01T08:00:00Z') });
            try {
                const login = await service.create(cashier._id.toString());

                jest.setSystemTime(new Date('2026-09-01T20:00:00Z'));
                const rotated = await service.rotate(login.refreshId);

                expect(rotated.expiry).toEqual(login.expiry);
                expect(model.rows.get(rotated.refreshId)?.expiry).toEqual(
                    login.expiry,
                );
            } finally {
                jest.useRealTimers();
            }
        });

        it('gives a token from before session ids a session', async () => {
            const oldId = model.seed(cashier, { family: null });

            const { refreshId, jwtPayload } = await service.rotate(oldId);

            expect(jwtPayload.sid).toBeDefined();
            expect(model.rows.get(refreshId)?.family?.toString()).toBe(
                jwtPayload.sid,
            );
        });

        it('refuses a deactivated user with 401 and ends all their sessions', async () => {
            const oldId = model.seed(cashier);
            model.seed(cashier);
            cashier.isActive = false;

            const err = await rejection(service.rotate(oldId));

            expect(err.statusCode).toBe(401);
            expect(err.code).toBe(ErrorCode.AUTH_INVALID_TOKEN);
            expect(model.tokensOf(cashier)).toEqual([]);
            expect(model.create).not.toHaveBeenCalled();
        });

        it('refuses a deleted user with 401, not a TypeError 500', async () => {
            const ghost = new Types.ObjectId();
            const oldId = model.seed(ghost);

            const err = await rejection(service.rotate(oldId));

            expect(err).toBeInstanceOf(AppError);
            expect(err.statusCode).toBe(401);
            expect(err.code).toBe(ErrorCode.AUTH_INVALID_TOKEN);
            expect(model.rows.has(oldId)).toBe(false);
        });

        it('refuses an expired token with 401 AUTH_TOKEN_EXPIRED', async () => {
            const oldId = model.seed(cashier, {
                expiry: new Date(Date.now() - 1000),
            });

            const err = await rejection(service.rotate(oldId));

            expect(err.code).toBe(ErrorCode.AUTH_TOKEN_EXPIRED);
            expect(model.rows.has(oldId)).toBe(false);
        });

        it('still answers 401 when cleaning up after a refusal fails', async () => {
            const oldId = model.seed(new Types.ObjectId());
            model.failNext = 'deleteMany';

            const err = await rejection(service.rotate(oldId));

            expect(err.statusCode).toBe(401);
        });

        it('keeps the old token when creating the new one fails', async () => {
            const oldId = model.seed(cashier);
            model.failNext = 'create';

            await expect(service.rotate(oldId)).rejects.toMatchObject({
                statusCode: 500,
            });

            expect(model.rows.has(oldId)).toBe(true);
            // The cookie the client still holds works on the next try.
            await expect(service.rotate(oldId)).resolves.toBeDefined();
        });

        it('keeps only the old token when the delete fails', async () => {
            const oldId = model.seed(cashier);
            model.failNext = 'deleteOne';

            await expect(service.rotate(oldId)).rejects.toMatchObject({
                statusCode: 500,
            });

            expect(
                model.tokensOf(cashier).map((t) => t._id.toString()),
            ).toEqual([oldId]);
        });

        it('lets only one of two concurrent rotations of a token win', async () => {
            const oldId = model.seed(cashier);

            const results = await Promise.allSettled([
                service.rotate(oldId),
                service.rotate(oldId),
            ]);

            expect(results.map((r) => r.status).sort()).toEqual([
                'fulfilled',
                'rejected',
            ]);
            const loser = results.find((r) => r.status === 'rejected');
            expect((loser as PromiseRejectedResult).reason).toMatchObject({
                statusCode: 401,
            });
            // Only the winner's new token is left.
            expect(model.tokensOf(cashier)).toHaveLength(1);
        });
    });

    describe('transactions (#374)', () => {
        it('rotates in one: both writes carry its session', async () => {
            await service.rotate(model.seed(cashier));

            expect(model.deleteOne).toHaveBeenCalledWith(
                expect.anything(),
                inSession,
            );
            expect(model.create).toHaveBeenCalledWith(
                expect.anything(),
                inSession,
            );
        });

        it('logout writes the user row in the transaction that ends the session', async () => {
            const row = users.seed({ name: 'cashier', _id: cashier._id });
            await service.invalidate(
                model.seed(cashier, { family: new Types.ObjectId() }),
            );

            expect(users.writes).toEqual([
                {
                    op: 'updateOne',
                    filter: { _id: row._id },
                    update: { $inc: { overrideApprovalLock: 1 } },
                    options: { session, timestamps: false },
                },
            ]);
            expect(model.deleteMany).toHaveBeenCalledWith(
                expect.anything(),
                inSession,
            );
            expect(stepUps.deleteMany).toHaveBeenCalledWith(
                expect.anything(),
                inSession,
            );
        });

        it('a logout that cannot drop the step-up keeps the session whole', async () => {
            const token = model.seed(cashier);
            stepUps.deleteMany.mockRejectedValueOnce(new Error('db down'));

            await expect(service.invalidate(token)).rejects.toMatchObject({
                statusCode: 500,
            });
            expect(model.rows.has(token)).toBe(true);
        });

        it('revokes tokens and step-ups in the given session', async () => {
            const id = cashier._id.toString();
            await service.revokeAllForUser(id, session);
            await service.revokeAllForUsers([id], session);

            for (const { mock } of [model.deleteMany, stepUps.deleteMany])
                expect(
                    (mock.calls as unknown[][]).map(([, options]) => options),
                ).toEqual([inSession, inSession]);
        });
    });

    describe('invalidate (logout)', () => {
        it('deletes exactly that token, so it can no longer be rotated', async () => {
            const mine = model.seed(cashier);
            const other = model.seed(cashier);

            await service.invalidate(mine);

            expect(model.rows.has(mine)).toBe(false);
            expect(model.rows.has(other)).toBe(true);
            const err = await rejection(service.rotate(mine));
            expect(err.statusCode).toBe(401);
        });
    });

    describe('revoking', () => {
        it('revokeAllForUser ends every session of that user only', async () => {
            const other = model.addUser({
                _id: new Types.ObjectId(),
                name: 'other',
                roles: [Role.Seller],
                isActive: true,
            });
            model.seed(cashier);
            model.seed(cashier);
            model.seed(other);

            await service.revokeAllForUser(cashier._id.toString(), session);

            expect(model.tokensOf(cashier)).toEqual([]);
            expect(model.tokensOf(other)).toHaveLength(1);
        });

        it('revokeAllForUser can keep the caller’s own session', async () => {
            const mine = new Types.ObjectId();
            const keep = model.seed(cashier, { family: mine });
            model.seed(cashier);
            model.seed(cashier, { family: null });

            await service.revokeAllForUser(cashier._id.toString(), session, {
                keepSid: mine.toString(),
            });

            expect(
                model.tokensOf(cashier).map((t) => t._id.toString()),
            ).toEqual([keep]);
        });

        it('revokeAllForUsers ends the sessions of each user', async () => {
            const ids = [new Types.ObjectId(), new Types.ObjectId()];
            ids.forEach((id) => model.seed(id));
            model.seed(cashier);

            await service.revokeAllForUsers(ids.map(String), session);

            expect(ids.flatMap((id) => model.tokensOf(id))).toEqual([]);
            expect(model.tokensOf(cashier)).toHaveLength(1);
        });

        it('revokeAllForUsers with no ids touches nothing', async () => {
            await service.revokeAllForUsers([], session);

            expect(model.deleteMany).not.toHaveBeenCalled();
        });

        it('logout drops the step-up of that session only (#310)', async () => {
            const mine = new Types.ObjectId();
            const other = new Types.ObjectId();
            const token = model.seed(cashier, { family: mine });
            const later = new Date(Date.now() + 60_000);
            stepUps.seed(cashier._id, mine.toString(), later);
            stepUps.seed(cashier._id, other.toString(), later);

            await service.invalidate(token);

            expect(stepUps.rows.map((r) => r.sid)).toEqual([other.toString()]);
        });

        it('revokeAllForUser drops every step-up of the user, the kept session too (#310)', async () => {
            const mine = new Types.ObjectId();
            model.seed(cashier, { family: mine });
            const later = new Date(Date.now() + 60_000);
            stepUps.seed(cashier._id, mine.toString(), later);
            const someone = new Types.ObjectId();
            stepUps.seed(someone, 'x', later);

            await service.revokeAllForUser(cashier._id.toString(), session, {
                keepSid: mine.toString(),
            });

            expect(stepUps.rows.map((r) => r.user.toString())).toEqual([
                someone.toString(),
            ]);
        });

        it('revokeAllForUsers drops those users’ step-ups (#310)', async () => {
            const later = new Date(Date.now() + 60_000);
            stepUps.seed(cashier._id, 's', later);

            await service.revokeAllForUsers([cashier._id.toString()], session);

            expect(stepUps.rows).toEqual([]);
        });
    });
});

describe('RefreshToken schema', () => {
    it('has no isValid flag: a revoked token is deleted, not flagged (#21)', () => {
        expect(RefreshTokenSchema.path('isValid')).toBeUndefined();
    });

    it('has a TTL index on expiry, so expired sessions are deleted', () => {
        expect(RefreshTokenSchema.indexes()).toContainEqual([
            { expiry: 1 },
            expect.objectContaining({ expireAfterSeconds: 0 }),
        ]);
    });
});
