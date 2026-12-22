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

/**
 * How long a refresh may be repeated after it rotated its token (#708). The
 * browser drops the answer when the page is reloaded or the connection
 * breaks, and then still holds the old cookie. Counted from the rotation, so
 * it has to fit what is left of a lost request (the client gives up on one
 * after its API timeout, 10 s as deployed) plus loading the page again on a
 * slow connection. No longer than that: until it ends, the old cookie is
 * worth as much as the new one. Two holders of one cookie who each refresh
 * within this time of the other's rotation share the session without either
 * seeing a 401, until a logout, a revocation or the session's end.
 */
export const REFRESH_REPEAT_GRACE_S = 30;

const OWNER = {
    path: 'user',
    select: 'name roles isActive mustChangePassword',
};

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
     * rotation passes the old token's family and expiry on, and its id as
     * `previous`, repeatable for `REFRESH_REPEAT_GRACE_S` within the session.
     */
    async create(
        userId: string,
        opts: {
            expiry?: Date;
            family?: string;
            previous?: Types.ObjectId;
            session?: ClientSession;
        } = {},
    ): Promise<CreatedRefresh> {
        const expiry =
            opts.expiry ??
            new Date(
                Date.now() +
                    this.config.get('REFRESH_EXPIRY_S') * MS_PER_SECOND,
            );
        const family = opts.family ?? new Types.ObjectId().toString();

        const [created] = await this.model.create(
            [
                {
                    user: userId,
                    expiry,
                    family,
                    ...(opts.previous && {
                        previous: opts.previous,
                        previousUntil: new Date(
                            Math.min(
                                Date.now() +
                                    REFRESH_REPEAT_GRACE_S * MS_PER_SECOND,
                                expiry.getTime(),
                            ),
                        ),
                    }),
                },
            ],
            opts.session ? { session: opts.session } : {},
        );

        return { refreshId: created._id.toString(), sid: family, expiry };
    }

    /**
     * Swaps a refresh token for a new one and the access token payload.
     *
     * Every way the token or its owner is no longer good is a 401: unknown
     * (revoked, logged out, or rotated and past repeating), expired, or belonging to a
     * user who has since been deactivated or deleted.
     *
     * One transaction (#374): a database failure part-way leaves the old
     * token working, and there is never a moment with both tokens or none.
     * Deleting the old token is what orders it against everything else:
     * another rotation, a logout or a revocation of this session deletes the
     * same row, so the two conflict. Committed first, they leave nothing to
     * rotate (401); committed after, they see and delete the new token.
     *
     * A token rotated moments ago gets its successor again (#708): the same
     * token, session and end, so repeating it changes nothing. That branch
     * only reads. A revocation or logout that commits meanwhile has deleted
     * the successor, so the cookies it answers with are already dead.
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
        const current = await this.model
            .findById(refreshId)
            .populate(OWNER)
            .session(session)
            .lean<FoundRefresh>();
        const found =
            current ??
            (await this.model
                .findOne({
                    previous: refreshId,
                    previousUntil: { $gt: new Date() },
                })
                .populate(OWNER)
                .session(session)
                .lean<FoundRefresh>());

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

        const next = current
            ? await this.replace(current, user._id, session)
            : {
                  refreshId: found._id.toString(),
                  // Always set: rotation gave it one.
                  sid: String(found.family),
                  expiry: found.expiry,
              };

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

    private async replace(
        old: FoundRefresh,
        userId: Types.ObjectId,
        session: ClientSession,
    ): Promise<CreatedRefresh> {
        await this.model.deleteOne({ _id: old._id }, { session });
        return this.create(userId.toString(), {
            expiry: old.expiry,
            // Rows from before sessions had ids start one here.
            family: old.family?.toString(),
            previous: old._id,
            session,
        });
    }

    /**
     * Logout: ends the session of one refresh token, with its step-up
     * (#310). By session rather than by token, so a rotation that commits
     * just before it leaves nothing behind. It writes the user row too, so
     * an account change this session still has in flight either commits
     * before the logout or is refused (#374).
     *
     * The token just replaced ends the session as well (#708): a browser
     * that never got the answer still holds that one. No grace limit here,
     * since it can only end the session.
     */
    async invalidate(_id: string): Promise<void> {
        type Row = { user: Types.ObjectId; family?: Types.ObjectId };
        const found =
            (await this.model.findById(_id).lean<Row>()) ??
            (await this.model.findOne({ previous: _id }).lean<Row>());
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
     * the session `keepSid` when given (the caller's own; the token it last
     * replaced can no longer be repeated, #708). Their access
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
        const kept =
            opts.keepSid && Types.ObjectId.isValid(opts.keepSid)
                ? new Types.ObjectId(opts.keepSid)
                : null;
        await this.model.deleteMany(
            { user: userId, ...(kept && { family: { $ne: kept } }) },
            { session },
        );
        if (kept)
            await this.model.updateMany(
                { user: userId, family: kept },
                { $unset: { previousUntil: 1 } },
                { session },
            );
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
