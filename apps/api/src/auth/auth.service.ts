import { AuditService } from '../audit/audit.service';
import { AuditAction } from '@grocery-pos/contracts';
import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { runInTransaction } from '../common/utils/db';
import { LoginDto } from './types';
import { UserService, type VerifiedUser } from '../user/user.service';
import { JwtService } from '@nestjs/jwt';
import { JWTPayload } from './types/auth.types';
import { TypedConfigService } from '../common/typed-config/typed-config.service';
import { RefreshTokenService } from './refresh-token/refresh-token.service';
import { AuthError, ErrorCode, ForbiddenError } from '../common/errors';
import { StepUpService } from './step-up/step-up.service';
import type { AuthUser } from './types';
import { MS_PER_SECOND } from '../constants';

export const INVALID_CREDENTIALS_MESSAGE = 'Invalid username or password';

const sessionEnded = () =>
    new ForbiddenError(
        ErrorCode.FORBIDDEN,
        'Log in again to confirm it is you',
    );

@Injectable()
export class AuthService {
    constructor(
        private config: TypedConfigService,
        private userService: UserService,
        private jwtService: JwtService,
        private refreshTokenService: RefreshTokenService,
        private audit: AuditService,
        private stepUp: StepUpService,
        @InjectConnection() private connection: Connection,
    ) {}

    /**
     * `POST /auth/reauth` (#310): the caller re-enters their own password
     * and gets a step-up for this session, `STEP_UP_TTL_S` long. A wrong
     * password is 403 `USER_WRONG_PASSWORD` (never a 401, which the client
     * would refresh and replay). A token without `sid`, or a session that
     * has ended, cannot step up: log in again.
     */
    async reauth(actor: AuthUser, password: string): Promise<void> {
        const sid = actor.sid;
        if (!sid || !(await this.stepUp.sessionExists(actor.userId, sid)))
            throw sessionEnded();
        const verified = await this.userService.verifyOwnPassword(
            actor.userId,
            password,
        );
        const granted =
            verified !== null && (await this.grantStepUp(actor, sid, verified));
        if (!granted) {
            await this.audit.record({
                actor: { userId: actor.userId, username: actor.username },
                action: AuditAction.AUTH_REAUTH_FAILED,
                targetModel: 'User',
                targetId: actor.userId,
                after: { name: actor.username },
            });
            throw new ForbiddenError(
                ErrorCode.USER_WRONG_PASSWORD,
                'That password isn’t right',
            );
        }
    }

    /**
     * Grants the step-up of a password that was just verified, or returns
     * `false` when that password or account no longer stands (#374). As in
     * `issueSession`, the lock orders it against a concurrent password
     * change or logout, whose revocation then deletes this step-up.
     */
    private grantStepUp(
        actor: AuthUser,
        sid: string,
        verified: VerifiedUser,
    ): Promise<boolean> {
        return runInTransaction(async (session) => {
            const user = await this.userService.lockVerifiedUser(
                verified,
                session,
            );
            if (!user) return false;
            if (!(await this.stepUp.sessionExists(actor.userId, sid, session)))
                throw sessionEnded();
            await this.stepUp.grant(actor.userId, sid, session);
            await this.audit.record(
                {
                    actor: { userId: actor.userId, username: actor.username },
                    action: AuditAction.AUTH_REAUTH,
                    targetModel: 'User',
                    targetId: actor.userId,
                    after: { name: user.name },
                },
                session,
            );
            return true;
        }, this.connection);
    }

    async login(dto: LoginDto): Promise<{
        refreshPayload: string;
        jwtPayload: string;
        /** When the session ends; see `CreatedRefresh.expiry`. */
        sessionExpiry: Date;
        user: {
            username: string;
        };
    }> {
        const { username, password } = dto;

        const verified = await this.userService.checkCredentials(
            username,
            password,
        );
        // The password was checked against a row that may have changed
        // since, so the session is only issued against that same credential
        // (#373).
        const issued = verified?.isActive
            ? await this.issueSession(verified)
            : null;

        // One answer for an unknown user, a wrong password and a
        // deactivated account, so the response never confirms that a
        // username exists (issue #12). checkCredentials runs an argon2
        // verify in every case, so the timing does not tell them apart
        // either. A credential replaced or an account deactivated while
        // this login was in flight gets that same answer.
        if (!issued) {
            await this.audit.record({
                actor: null,
                action: AuditAction.AUTH_LOGIN_FAILED,
                targetModel: 'User',
                after: { name: username },
            });
            throw new AuthError(
                ErrorCode.AUTH_INVALID_CREDENTIALS,
                INVALID_CREDENTIALS_MESSAGE,
            );
        }

        const { user: userInfo, refreshId, sid, expiry } = issued;

        const jwtPayload = {
            userId: userInfo._id.toString(),
            username: userInfo.name,
            roles: userInfo.roles,
            sid,
            ...(userInfo.mustChangePassword
                ? { mustChangePassword: true as const }
                : {}),
        };

        return {
            refreshPayload: JSON.stringify({ refreshId }),
            jwtPayload: this.signJWT(jwtPayload, expiry),
            sessionExpiry: expiry,
            user: { username },
        };
    }

    /**
     * Starts the session of a login whose password was just verified, or
     * returns `null` when that credential no longer stands (#373). Locking
     * the user row, storing the refresh token and the audit entry commit
     * together, so a concurrent password change, deactivation or role change
     * is strictly ordered against the login: committed first, the login is
     * refused (or gets the new roles); committed after, its revocation sees
     * and deletes this session. Retries repeat no argon2 work.
     */
    private issueSession(verified: VerifiedUser) {
        return runInTransaction(async (session) => {
            const user = await this.userService.lockVerifiedUser(
                verified,
                session,
            );
            if (!user) return null;
            const userId = user._id.toString();
            const created = await this.refreshTokenService.create(userId, {
                session,
            });
            await this.audit.record(
                {
                    actor: { userId, username: user.name },
                    action: AuditAction.AUTH_LOGIN,
                    targetModel: 'User',
                    targetId: userId,
                    after: { name: user.name },
                },
                session,
            );
            return { user, ...created };
        }, this.connection);
    }

    async refresh(oldRefreshId: string) {
        const { refreshId, jwtPayload, expiry } =
            await this.refreshTokenService.rotate(oldRefreshId);
        return {
            refreshPayload: JSON.stringify({ refreshId }),
            jwtPayload: this.signJWT(jwtPayload, expiry),
            sessionExpiry: expiry,
        };
    }

    async logout(refreshTokenId: string): Promise<void> {
        await this.refreshTokenService.invalidate(refreshTokenId);
    }

    /**
     * Signs an access token that lives `JWT_EXPIRY_S`, but never past the
     * end of its session: sessions are a fixed length (#21), so the last
     * access token of one must not outlive it.
     */
    signJWT(payload: JWTPayload, sessionExpiry: Date): string {
        return this.jwtService.sign(payload, {
            expiresIn: this.accessTokenLifetimeS(sessionExpiry),
            secret: this.config.get('JWT_SECRET'),
        });
    }

    /** Seconds the access token lives: `JWT_EXPIRY_S`, capped at the session end. */
    accessTokenLifetimeS(sessionExpiry: Date): number {
        const remainingS = Math.ceil(
            (sessionExpiry.getTime() - Date.now()) / MS_PER_SECOND,
        );
        return Math.max(
            1,
            Math.min(this.config.get('JWT_EXPIRY_S'), remainingS),
        );
    }
}
