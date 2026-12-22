import { AuditService } from '../audit/audit.service';
import { AuditAction } from '@grocery-pos/contracts';
import { Injectable, OnModuleInit } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { User, type UserViewDoc } from './user.schema';
import type { Paginated } from '@grocery-pos/contracts';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import * as argon from 'argon2';
import { Role } from '../auth/types/auth.types';
import {
    ChangePasswordDto,
    CreateBulkDto,
    GetUsersDto,
    UpdateBulkDto,
} from './types';
import { holdsRole } from '@grocery-pos/contracts';
import { StepUpService } from '../auth/step-up/step-up.service';
import { runInTransaction } from '../common/utils/db';
import { prefixRegex } from '../common/utils/regex';
import type { AuthUser } from '../auth/types';
import {
    ErrorCode,
    ForbiddenError,
    NotFoundError,
    ValidationError,
} from '../common/errors';
import {
    assertCanGrant,
    assertCanUpdate,
    PolicyUser,
    removesActiveAdmin,
    sameRoles,
} from './user.policy';

/** The one argon2 check behind login and the self-service password change. */
function verifyPassword(hash: string, password: string): Promise<boolean> {
    return argon.verify(hash, password);
}

function toPolicyUser(doc: {
    _id: Types.ObjectId;
    roles: Role[];
    isActive: boolean;
    name?: string;
}): PolicyUser & { name?: string } {
    return {
        id: doc._id.toString(),
        roles: doc.roles,
        isActive: doc.isActive,
        name: doc.name,
    };
}

/**
 * An argon2 hash of a random secret nobody knows, verified against when the
 * username does not exist, so login takes as long for an unknown user as for
 * a wrong password (issue #12). Same default argon2 parameters as real
 * hashes, so the verify costs the same.
 */
function makeDummyHash(): Promise<string> {
    return argon.hash(randomBytes(32).toString('base64'));
}

/**
 * Whether an update entry is a step-up-guarded change (#310): a password,
 * an actual role change, or an actual deactivation or reactivation (#521).
 */
function isGuarded(
    target: PolicyUser,
    update: { password?: string; roles?: Role[]; isActive?: boolean },
): boolean {
    return (
        update.password !== undefined ||
        (update.roles !== undefined &&
            !sameRoles(update.roles, target.roles)) ||
        (update.isActive !== undefined && update.isActive !== target.isActive)
    );
}

class UserInfo {
    name!: string;
    roles!: Role[];
    _id!: Types.ObjectId;
    isActive!: boolean;
    /** Only on the bootstrap ADMIN until the temporary password is changed (#361). */
    mustChangePassword?: true;
}

/** A user whose password was just verified, with the hash it matched. */
export class VerifiedUser extends UserInfo {
    passwordHash!: string;
}

function toUserInfo(user: {
    _id: Types.ObjectId;
    name: string;
    roles: Role[];
    isActive: boolean;
    mustChangePassword?: boolean;
}): UserInfo {
    return {
        name: user.name,
        roles: user.roles,
        _id: user._id,
        isActive: user.isActive,
        ...(user.mustChangePassword
            ? { mustChangePassword: true as const }
            : {}),
    };
}

@Injectable()
export class UserService implements OnModuleInit {
    private dummyHash?: Promise<string>;

    constructor(
        @InjectConnection() private connection: Connection,
        @InjectModel(User.name) private model: Model<User>,
        private audit: AuditService,
        private stepUp: StepUpService,
    ) {}

    /** Hashes the dummy up front, so the first unknown-user login is not slower. */
    onModuleInit(): void {
        void this.getDummyHash();
    }

    private getDummyHash(): Promise<string> {
        this.dummyHash ??= makeDummyHash();
        return this.dummyHash;
    }

    async getAll(dto: GetUsersDto): Promise<Paginated<UserViewDoc>> {
        const { page, limit, name } = dto;

        const skip = (page - 1) * limit;

        const query: Record<string, unknown> = {};
        if (name) {
            query.name = prefixRegex(name);
        }

        const [data, totalItems] = await Promise.all([
            this.model
                .find(query)
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .select('-passwordHash -__v')
                .lean<UserViewDoc[]>(),

            // Exact: the total is shown to the user (issue #16).
            this.model.countDocuments(query),
        ]);

        return {
            data,
            totalItems,
        };
    }

    /**
     * `PATCH /users`. Every entry is authorized against the actor's and the
     * target's stored state inside one transaction, then applied with
     * `updateOne` + `runValidators` (bulkWrite would skip the schema's role
     * enum), then the last-active-ADMIN invariant is re-checked before the
     * transaction commits.
     *
     * Returns the ids whose roles changed, who were deactivated or whose
     * password was reset: the users whose existing sessions must end (the
     * controller revokes them, issue #12).
     */
    async update(
        actor: AuthUser,
        dto: UpdateBulkDto,
        session?: ClientSession,
    ): Promise<string[]> {
        // Kept across retries: a target logging in at the same time
        // conflicts with this transaction (#373), and a retry must not hash
        // again.
        const hashes = new Map<string, string>();

        return await runInTransaction(
            async (session) => {
                const actorInfo = await this.loadActor(actor, session);

                const ids = dto.updates.map(({ user }) => user);
                const targets = new Map(
                    (
                        await this.model
                            .find({ _id: { $in: ids } })
                            .select('name roles isActive')
                            .session(session)
                            .lean()
                    ).map((doc) => [doc._id.toString(), toPolicyUser(doc)]),
                );

                const missing = ids.filter((id) => !targets.has(id));
                if (missing.length > 0) {
                    throw new NotFoundError(
                        ErrorCode.NOT_FOUND,
                        'User not found',
                        { users: missing },
                    );
                }

                const planned = dto.updates.map(({ user, update }) => ({
                    target: targets.get(user)!,
                    update,
                }));

                for (const { target, update } of planned) {
                    assertCanUpdate(actorInfo, target, update);
                }

                // Step-up (#310): a password reset, an actual role change or
                // an actual deactivation or reactivation (#521) needs a live re-auth of this session.
                if (
                    planned.some(({ target, update }) =>
                        isGuarded(target, update),
                    )
                )
                    await this.stepUp.assertLive(actor, session);

                // Only once authorized: a refused request costs no argon2.
                for (const { target, update } of planned)
                    if (update.password !== undefined && !hashes.has(target.id))
                        hashes.set(
                            target.id,
                            await argon.hash(update.password),
                        );

                const demotesAdmin = planned.some(({ target, update }) =>
                    removesActiveAdmin(target, update),
                );
                if (demotesAdmin) await this.lockActiveAdmins(session);

                // Sequential: operations sharing a transaction session must
                // not run concurrently.
                for (const { target, update } of planned) {
                    const { password, ...fields } = update;
                    const set: Record<string, unknown> = { ...fields };
                    if (password !== undefined) {
                        set.passwordHash = hashes.get(target.id);
                        // Owner decision (#361): a reset password is
                        // temporary; the user must change it at next login.
                        // (Resetting your own is refused by the policy.)
                        set.mustChangePassword = true;
                    }
                    const invalidatesApproval =
                        password !== undefined ||
                        update.roles !== undefined ||
                        update.isActive !== undefined;
                    if (invalidatesApproval)
                        set.overridePinVersion = randomUUID();
                    const removePin =
                        update.roles !== undefined &&
                        !update.roles.some(
                            (role) =>
                                role === Role.Admin || role === Role.Supervisor,
                        );
                    await this.model.updateOne(
                        { _id: target.id },
                        {
                            $set: set,
                            ...(removePin && {
                                $unset: { overridePinHash: 1 },
                            }),
                        },
                        { session, runValidators: true },
                    );
                }

                for (const { target, update } of planned) {
                    const changes: [
                        AuditAction,
                        Record<string, unknown>,
                        Record<string, unknown>,
                    ][] = [];
                    if (
                        update.name !== undefined &&
                        update.name !== target.name
                    )
                        changes.push([
                            AuditAction.USER_UPDATED,
                            { name: target.name },
                            { name: update.name },
                        ]);
                    if (
                        update.roles !== undefined &&
                        !sameRoles(update.roles, target.roles)
                    )
                        changes.push([
                            AuditAction.USER_ROLE_CHANGED,
                            { roles: target.roles },
                            { roles: update.roles },
                        ]);
                    if (
                        update.isActive !== undefined &&
                        update.isActive !== target.isActive
                    )
                        changes.push([
                            update.isActive
                                ? AuditAction.USER_REACTIVATED
                                : AuditAction.USER_DEACTIVATED,
                            { isActive: target.isActive },
                            { isActive: update.isActive },
                        ]);
                    if (update.password !== undefined)
                        changes.push([
                            AuditAction.USER_PASSWORD_RESET,
                            {},
                            { passwordChanged: true },
                        ]);
                    for (const [action, before, after] of changes)
                        await this.audit.record(
                            {
                                actor,
                                action,
                                targetModel: 'User',
                                targetId: target.id,
                                before,
                                after,
                            },
                            session,
                        );
                }

                if (demotesAdmin) {
                    const remaining = await this.model
                        .countDocuments({ roles: Role.Admin, isActive: true })
                        .session(session);
                    if (remaining === 0) {
                        throw new ForbiddenError(
                            ErrorCode.USER_LAST_ADMIN,
                            'This would leave no active admin',
                        );
                    }
                }

                return planned
                    .filter(
                        ({ target, update }) =>
                            update.isActive === false ||
                            update.password !== undefined ||
                            (update.roles !== undefined &&
                                !sameRoles(update.roles, target.roles)),
                    )
                    .map(({ target }) => target.id);
            },
            this.connection,
            session,
        );
    }

    /**
     * Bumps a dedicated counter on every active ADMIN document, so two transactions that could
     * each remove a different admin write-conflict instead of both passing
     * the "someone else is still admin" check on their own snapshot (write
     * skew). The loser is retried by `withTransaction` and then sees the
     * winner's change, so the final count check refuses it.
     */
    private async lockActiveAdmins(session: ClientSession): Promise<void> {
        await this.model.updateMany(
            { roles: Role.Admin, isActive: true },
            { $inc: { adminLock: 1 } },
            // Not a user-visible edit: leave updatedAt alone.
            { session, timestamps: false },
        );
    }

    /**
     * The actor's stored state. RoleGuard only saw the JWT's roles, so a
     * user deleted, deactivated or stripped of USER_MANAGER since the token
     * was issued is refused here (ADMIN implies USER_MANAGER).
     */
    private async loadActor(
        actor: AuthUser,
        session: ClientSession,
    ): Promise<PolicyUser> {
        const doc = await this.model
            .findById(actor.userId)
            .select('name roles isActive')
            .session(session)
            .lean();

        if (!doc || !doc.isActive || !holdsRole(doc.roles, Role.UserManager)) {
            throw new ForbiddenError(
                ErrorCode.FORBIDDEN,
                'Your account can no longer manage users',
            );
        }

        return toPolicyUser(doc);
    }

    /** `POST /users`: the actor may only give out roles they hold. */
    async create(
        actor: AuthUser,
        dto: CreateBulkDto,
        session?: ClientSession,
    ): Promise<void> {
        await runInTransaction(
            async (session) => {
                const actorInfo = await this.loadActor(actor, session);
                for (const user of dto.users) {
                    assertCanGrant(actorInfo.roles, user.roles);
                }
                // Creating any user always needs a step-up (#310).
                await this.stepUp.assertLive(actor, session);

                const inserts = await Promise.all(
                    dto.users.map(async (user) => ({
                        name: user.name,
                        passwordHash: await argon.hash(user.password),
                        roles: user.roles,
                    })),
                );

                const rows = await this.model.insertMany(inserts, { session });
                for (const row of rows)
                    await this.audit.record(
                        {
                            actor,
                            action: AuditAction.USER_CREATED,
                            targetModel: 'User',
                            targetId: String(row._id),
                            after: {
                                name: row.name,
                                roles: row.roles,
                                isActive: row.isActive,
                            },
                        },
                        session,
                    );
            },
            this.connection,
            session,
        );
    }

    /**
     * `PATCH /users/me/password`: any signed-in user changes their own
     * password after proving the current one.
     */
    async changeOwnPassword(
        actor: AuthUser,
        dto: ChangePasswordDto,
    ): Promise<void> {
        const user = await this.model
            .findById(actor.userId)
            .select('passwordHash isActive mustChangePassword')
            .lean();

        if (!user || !user.isActive) {
            throw new ForbiddenError(
                ErrorCode.FORBIDDEN,
                'Your account cannot change its password',
            );
        }

        if (!(await verifyPassword(user.passwordHash, dto.currentPassword))) {
            throw new ForbiddenError(
                ErrorCode.USER_WRONG_PASSWORD,
                'Current password is incorrect',
            );
        }

        // A required change (#361) must actually replace the temporary
        // password.
        if (user.mustChangePassword && dto.newPassword === dto.currentPassword)
            throw new ValidationError(
                ErrorCode.USER_PASSWORD_UNCHANGED,
                'Choose a new password, not the temporary one',
            );

        // Outside the transaction: logins lock the user row too (#373), so
        // it may retry, and a retry must not hash again.
        const passwordHash = await argon.hash(dto.newPassword);

        // Matching on the old hash makes a concurrent change of the same
        // password lose instead of silently overwriting the winner.
        await runInTransaction(async (session) => {
            const result = await this.model.updateOne(
                { _id: user._id, passwordHash: user.passwordHash },
                {
                    $set: {
                        passwordHash,
                        overridePinVersion: randomUUID(),
                    },
                    $unset: { mustChangePassword: 1 },
                },
                { runValidators: true, session },
            );

            if (result.matchedCount === 0) {
                throw new ForbiddenError(
                    ErrorCode.USER_WRONG_PASSWORD,
                    'Current password is incorrect',
                );
            }
            await this.audit.record(
                {
                    actor,
                    action: AuditAction.USER_PASSWORD_CHANGED,
                    targetModel: 'User',
                    targetId: actor.userId,
                    after: { passwordChanged: true },
                },
                session,
            );
        }, this.connection);
    }

    /**
     * `POST /auth/reauth`: the signed-in user's name when `password` is
     * their own and the account is active, else `null`. Always one argon2
     * verify, like `checkCredentials`.
     */
    async verifyOwnPassword(
        userId: string,
        password: string,
    ): Promise<{ name: string } | null> {
        const user = Types.ObjectId.isValid(userId)
            ? await this.model
                  .findById(userId)
                  .select('name passwordHash isActive')
                  .lean()
            : null;
        const matches = await verifyPassword(
            user?.passwordHash ?? (await this.getDummyHash()),
            password,
        );
        return user && user.isActive && matches ? { name: user.name } : null;
    }

    /**
     * The user when `password` matches, else `null`. Always runs exactly one
     * argon2 verify -- against a dummy hash when the username is unknown --
     * so the response time does not reveal whether the account exists.
     * `isActive` is left to the caller, which must answer an inactive
     * account exactly like a wrong password.
     */
    async checkCredentials(
        username: string,
        password: string,
    ): Promise<VerifiedUser | null> {
        const user = await this.model.findOne({ name: username }).lean();

        const matches = await verifyPassword(
            user?.passwordHash ?? (await this.getDummyHash()),
            password,
        );

        if (!user || !matches) {
            return null;
        }

        return { ...toUserInfo(user), passwordHash: user.passwordHash };
    }

    /**
     * The current account of `verified` while it is active and its password
     * is still the one that was verified, else `null` (#373). It writes the
     * row in `session` (a counter, like sales and approvals), so a concurrent
     * change of the account conflicts instead of slipping past a plain read.
     * Roles, name and the required-change flag come from this read, not from
     * the earlier one.
     */
    async lockVerifiedUser(
        verified: Pick<VerifiedUser, '_id' | 'passwordHash'>,
        session: ClientSession,
    ): Promise<UserInfo | null> {
        const user = await this.model
            .findOneAndUpdate(
                {
                    _id: verified._id,
                    passwordHash: verified.passwordHash,
                    isActive: true,
                },
                { $inc: { overrideApprovalLock: 1 } },
                // Not a user-visible edit: leave updatedAt alone.
                { session, timestamps: false },
            )
            .select('name roles isActive mustChangePassword')
            .lean();
        return user && toUserInfo(user);
    }
}
