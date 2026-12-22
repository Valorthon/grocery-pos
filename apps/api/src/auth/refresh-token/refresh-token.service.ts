import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { RefreshToken } from './refresh-token.schema';
import { StepUp } from '../step-up/step-up.schema';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { User } from '../../user/user.schema';
import { runInTransaction } from '../../common/utils/db';
import { TypedConfigService } from '../../common/typed-config/typed-config.service';
import { JWTPayload, Role } from '../types';
import { AuthError, ErrorCode } from '../../common/errors';
import { MS_PER_SECOND } from '../../constants';

/** A stored token with its user populated (`null` once the user is deleted). */
type FoundRefresh = Omit<RefreshToken, 'user'> & {
    _id: Types.ObjectId;
    user: {
        _id: Types.ObjectId;
        name: string;
        roles: Role[];
        isActive: boolean;
        mustChangePassword?: boolean;
    } | null;
};

export interface CreatedRefresh {
    refreshId: string;
    /** The session (token family) id, carried in the access token as `sid`. */
    sid: string;
    /**
     * When the session ends: `REFRESH_EXPIRY_S` after login, carried over
     * unchanged by every rotation. Cookies are set to expire at this moment
     * too, so the browser and the server agree (#21).
     */
    expiry: Date;
}

interface Rotated {
    refreshId: string;
    jwtPayload: JWTPayload;
    expiry: Date;
}

/** Why a token cannot be rotated, and which rows are no use any more. */
interface RefusedRotation {
    refused: ErrorCode;
    cleanup?: { _id: Types.ObjectId } | { user: Types.ObjectId };
}

const loginAgain = (code: ErrorCode) =>
    new AuthError(code, 'Please log in again');

@Injectable()
export class RefreshTokenService {
    private readonly logger = new Logger(RefreshTokenService.name);

    constructor(
        @InjectModel(RefreshToken.name) private model: Model<RefreshToken>,
        private config: TypedConfigService,
        @InjectModel(StepUp.name) private stepUps: Model<StepUp>,
        @InjectModel(User.name) private users: Model<User>,
        @InjectConnection() private connection: Connection,
    ) {}

    /**
     * Stores a new refresh token. Without `family` it starts a new session
     * (login, in the transaction that locks the verified user row, #373);
     * rotation passes the old token's family and expiry on.
     */
    async create(
        userId: string,
        opts: { expiry?: Date; family?: string; session?: ClientSession } = {},
    ): Promise<CreatedRefresh> {
        const expiry =
            opts.expiry ??
            new Date(
                Date.now() +
                    this.config.get('REFRESH_EXPIRY_S') * MS_PER_SECOND,
            );
        const family = opts.family ?? new Types.ObjectId().toString();

        const [created] = await this.model.create(
            [{ user: userId, expiry, family }],
            opts.session ? { session: opts.session } : {},
        );

        return { refreshId: created._id.toString(), sid: family, expiry };
    }

    /**
     * Swaps a refresh token for a new one and the access token payload.
     *
     * Every way the token or its owner is no longer good is a 401: unknown
     * (revoked, logged out or already rotated), expired, or belonging to a
     * user who has since been deactivated or deleted.
     *
     * One transaction (#374): a database failure part-way leaves the old
     * token working, and there is never a moment with both tokens or none.
     * Deleting the old token is what orders it against everything else:
     * another rotation, a logout or a revocation of this session deletes the
     * same row, so the two conflict. Committed first, they leave nothing to
     * rotate (401); committed after, they see and delete the new token.
     */
    async rotate(refreshId: string): Promise<Rotated> {
        const result = await runInTransaction(
            (session) => this.swap(refreshId, session),
            this.connection,
        );
        if ('refused' in result) {
            // Outside the transaction, which must not fail over a cleanup.
            if (result.cleanup)
                await this.bestEffort(this.model.deleteMany(result.cleanup));
            throw loginAgain(result.refused);
        }
        return result;
    }

    private async swap(
        refreshId: string,
        session: ClientSession,
    ): Promise<Rotated | RefusedRotation> {
        const found = await this.model
            .findById(refreshId)
            .populate({
                path: 'user',
                select: 'name roles isActive mustChangePassword',
            })
            .session(session)
            .lean<FoundRefresh>();

        if (!found) return { refused: ErrorCode.AUTH_INVALID_TOKEN };

        if (!this.checkValid(found))
            return {
                refused: ErrorCode.AUTH_TOKEN_EXPIRED,
                cleanup: { _id: found._id },
            };

        const user = found.user;
        if (!user || !user.isActive)
            return {
                refused: ErrorCode.AUTH_INVALID_TOKEN,
                cleanup: user ? { user: user._id } : { _id: found._id },
            };

        await this.model.deleteOne({ _id: found._id }, { session });
        const next = await this.create(user._id.toString(), {
            expiry: found.expiry,
            // Rows from before sessions had ids start one here.
            family: found.family?.toString(),
            session,
        });

        return {
            refreshId: next.refreshId,
            expiry: next.expiry,
            jwtPayload: {
                userId: user._id.toString(),
                username: user.name,
                roles: user.roles,
                sid: next.sid,
                ...(user.mustChangePassword
                    ? { mustChangePassword: true as const }
                    : {}),
            },
        };
    }

    /**
     * Logout: ends the session of one refresh token, with its step-up
     * (#310). By session rather than by token, so a rotation that commits
     * just before it leaves nothing behind. It writes the user row too, so
     * an account change this session still has in flight either commits
     * before the logout or is refused (#374).
     */
    async invalidate(_id: string): Promise<void> {
        const found = await this.model
            .findById(_id)
            .lean<{ user: Types.ObjectId; family?: Types.ObjectId }>();
        if (!found) return;
        const { user, family } = found;
        await runInTransaction(async (session) => {
            await this.users.updateOne(
                { _id: user },
                { $inc: { overrideApprovalLock: 1 } },
                // Not a user-visible edit: leave updatedAt alone.
                { session, timestamps: false },
            );
            await this.model.deleteMany(family ? { user, family } : { _id }, {
                session,
            });
            if (family)
                await this.stepUps.deleteMany(
                    { user, sid: family.toString() },
                    { session },
                );
        }, this.connection);
    }

    /**
     * Ends every session of `userId` by deleting its refresh tokens, except
     * the session `keepSid` when given (the caller's own). Their access
     * tokens stop working at the next request (SessionLivenessService, #480).
     *
     * `session` is the transaction that changes the account, which must also
     * write the user row: that orders the revocation against logins (#373)
     * and account changes (#374) of the same user.
     */
    async revokeAllForUser(
        userId: string,
        session: ClientSession,
        opts: { keepSid?: string } = {},
    ): Promise<void> {
        const keep =
            opts.keepSid && Types.ObjectId.isValid(opts.keepSid)
                ? { family: { $ne: new Types.ObjectId(opts.keepSid) } }
                : {};
        await this.model.deleteMany({ user: userId, ...keep }, { session });
        // Every step-up of the user, the kept session's too (#310).
        await this.stepUps.deleteMany(
            { user: new Types.ObjectId(userId) },
            { session },
        );
    }

    /** Ends every session of each of `userIds`; see `revokeAllForUser`. */
    async revokeAllForUsers(
        userIds: readonly string[],
        session: ClientSession,
    ): Promise<void> {
        if (userIds.length === 0) return;
        await this.model.deleteMany(
            { user: { $in: [...userIds] } },
            { session },
        );
        await this.stepUps.deleteMany(
            { user: { $in: userIds.map((id) => new Types.ObjectId(id)) } },
            { session },
        );
    }

    private checkValid(refreshToken: FoundRefresh): boolean {
        return refreshToken.expiry.getTime() > Date.now();
    }

    /** Cleanup that must not turn the real answer into a 500. */
    private async bestEffort(op: PromiseLike<unknown>): Promise<void> {
        try {
            await op;
        } catch (err) {
            this.logger.warn(`Refresh token cleanup failed: ${String(err)}`);
        }
    }
}
