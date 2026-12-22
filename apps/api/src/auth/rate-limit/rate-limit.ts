import {
    applyDecorators,
    ExecutionContext,
    Injectable,
    Module,
    UseGuards,
} from '@nestjs/common';
import {
    InjectThrottlerStorage,
    normalizeIp,
    SkipThrottle,
    Throttle,
    ThrottlerGuard,
    ThrottlerModule,
} from '@nestjs/throttler';
import type { ThrottlerLimitDetail, ThrottlerStorage } from '@nestjs/throttler';
import type { Response } from 'express';
import { RateLimitError } from '../../common/errors';
import { canonicalClientIp } from '../../common/http-topology';

/**
 * Brute-force protection for the credential-bearing routes (issue #12).
 *
 * Two named throttlers, each counted per route:
 * - `ip`: every request from one client IP. The outer bound, sized so a
 *   shop's POS terminals sharing one public IP never trip it in normal use.
 * - `account`: one account's attempts. On the password change it is the
 *   signed-in user (a guard). On login it is IP + username, counted by
 *   `LoginAttemptLimiter` inside the handler, i.e. AFTER LoginDto has
 *   normalised the username (trim + lowercase) in the global
 *   ValidationPipe: guards run before pipes and see the raw body, where
 *   ` ADMIN ` and `Admin` would each get a fresh bucket yet all sign in as
 *   `admin`. It is counted before the account is looked up, so it cannot
 *   leak whether the name exists.
 *
 * Counters live in process memory (the throttler's default storage). That is
 * right for the single API instance deployed today; running several
 * replicas would need a shared store (e.g. Redis) or each gets its own
 * budget.
 *
 * The client IP is `req.ip`, which is only the real client when Express's
 * `trust proxy` matches the deployment (`http-topology.ts`): prod/stage
 * trust one cloud hop, single-pc trusts loopback Caddy (#395), so each LAN
 * terminal has its own buckets. IPv6 loopback counts as 127.0.0.1.
 */
export const THROTTLER_IP = 'ip';
export const THROTTLER_ACCOUNT = 'account';

const MINUTE_MS = 60_000;

export const RATE_LIMITS = {
    login: {
        ip: { limit: 20, ttl: MINUTE_MS },
        account: { limit: 5, ttl: MINUTE_MS },
    },
    refresh: {
        // Every open tab refreshes when its access token expires; this only
        // stops a client hammering the endpoint. Revoking sessions relies on
        // it too (#374): each rotation makes a concurrent revocation retry,
        // so don't raise or remove it casually.
        ip: { limit: 60, ttl: MINUTE_MS },
    },
    password: {
        ip: { limit: 20, ttl: MINUTE_MS },
        account: { limit: 5, ttl: 15 * MINUTE_MS },
    },
    cspReport: {
        // Unauthenticated. A page load that trips the CSP sends one legacy
        // report per violation (plus batched Reporting API posts), and a
        // cloud shop's terminals may share one public IP; beyond this,
        // reports are dropped.
        // Every POST counts, refused ones too (`CspReportLimiter`, #108).
        ip: { limit: 60, ttl: MINUTE_MS },
    },
} as const;

interface RequestLike {
    ip?: string;
    body?: unknown;
    user?: { userId?: string };
}

export function clientIp(req: RequestLike): string {
    return req.ip ? normalizeIp(canonicalClientIp(req.ip)) : 'unknown';
}

/** Authenticated attempts are counted per user, whatever IP they come from. */
export function userTracker(req: RequestLike): string {
    return req.user?.userId ? `user:${req.user.userId}` : clientIp(req);
}

/**
 * The throttler guard, answering with the app's own 429 `AppError` so the
 * body has the same shape as every other error (via GlobalFilter), plus a
 * standard `Retry-After` header next to the throttler's `Retry-After-<name>`.
 */
@Injectable()
export class RateLimitGuard extends ThrottlerGuard {
    /** The default tracker, with IPv6 loopback as 127.0.0.1 (#395). */
    protected getTracker(req: Record<string, unknown>): Promise<string> {
        return Promise.resolve(clientIp(req as RequestLike));
    }

    protected throwThrottlingException(
        context: ExecutionContext,
        detail: ThrottlerLimitDetail,
    ): Promise<void> {
        throw rateLimited(
            context.switchToHttp().getResponse<Response>(),
            detail.timeToBlockExpire,
        );
    }
}

/**
 * The 429 for a blocked request. The throttler only sets
 * `Retry-After-<name>`; this adds the standard `Retry-After` header (seconds)
 * that clients and proxies understand.
 */
function rateLimited(
    res: Response,
    timeToBlockExpireS: number,
): RateLimitError {
    const retryAfterS = Math.max(1, timeToBlockExpireS);
    res.setHeader('Retry-After', String(retryAfterS));
    return new RateLimitError(
        `Too many attempts. Try again in ${retryAfterS} seconds.`,
        { retryAfterS },
    );
}

/**
 * Login's per-account budget: IP + the username as validated (sanitised,
 * trimmed, lowercased), counted in the same throttler storage as the guards.
 * Call it from the handler, before the credentials are checked.
 */
@Injectable()
export class LoginAttemptLimiter {
    constructor(
        @InjectThrottlerStorage() private readonly storage: ThrottlerStorage,
    ) {}

    async hit(
        res: Response,
        ip: string,
        username: string,
        namespace = 'login',
    ): Promise<void> {
        const { limit, ttl } = RATE_LIMITS.login.account;
        const { isBlocked, timeToBlockExpire } = await this.storage.increment(
            `${namespace}-account|${ip}|${username}`,
            ttl,
            limit,
            ttl,
            THROTTLER_ACCOUNT,
        );
        if (isBlocked) {
            res.setHeader(
                `Retry-After-${THROTTLER_ACCOUNT}`,
                String(timeToBlockExpire),
            );
            throw rateLimited(res, timeToBlockExpire);
        }
    }
}

/**
 * `POST /v1/csp-report`'s per-IP budget (#94, #108), counted in the same
 * throttler storage as the guards. Not a guard: guards run after the body
 * parsers, so a report refused while parsing (413, a bad charset or
 * Content-Encoding, malformed JSON) would never be counted. `cspReportLimit`
 * (csp-report.throttle.ts) calls it before any parser reads the body, so
 * every request to the route counts once, accepted or refused, and a
 * blocked client's body is never read. Provided by CspReportModule.
 */
@Injectable()
export class CspReportLimiter {
    constructor(
        @InjectThrottlerStorage() private readonly storage: ThrottlerStorage,
    ) {}

    /** Counts one request; a 429 `RateLimitError` once the IP is over. */
    async hit(req: RequestLike, res: Response): Promise<void> {
        const { limit, ttl } = RATE_LIMITS.cspReport.ip;
        const { isBlocked, timeToBlockExpire } = await this.storage.increment(
            `csp-report-ip|${clientIp(req)}`,
            ttl,
            limit,
            ttl,
            THROTTLER_IP,
        );
        if (isBlocked) {
            res.setHeader(
                `Retry-After-${THROTTLER_IP}`,
                String(timeToBlockExpire),
            );
            throw rateLimited(res, timeToBlockExpire);
        }
    }
}

@Module({
    imports: [
        ThrottlerModule.forRoot({
            // Defaults only; every rate-limited route sets its own limits
            // through the decorators below.
            throttlers: [
                { name: THROTTLER_IP, ...RATE_LIMITS.login.ip },
                { name: THROTTLER_ACCOUNT, ...RATE_LIMITS.login.account },
            ],
        }),
    ],
    providers: [RateLimitGuard, LoginAttemptLimiter],
    exports: [RateLimitGuard, LoginAttemptLimiter],
})
export class RateLimitModule {}

/**
 * `POST /auth/login`: per IP here; per IP + username through
 * `LoginAttemptLimiter` in the handler (see the top of this file).
 */
export const LoginRateLimit = () =>
    applyDecorators(
        Throttle({ [THROTTLER_IP]: RATE_LIMITS.login.ip }),
        SkipThrottle({ [THROTTLER_ACCOUNT]: true }),
        UseGuards(RateLimitGuard),
    );

/** `POST /auth/refresh`: per IP only (the caller is identified by a cookie). */
export const RefreshRateLimit = () =>
    applyDecorators(
        Throttle({ [THROTTLER_IP]: RATE_LIMITS.refresh.ip }),
        SkipThrottle({ [THROTTLER_ACCOUNT]: true }),
        UseGuards(RateLimitGuard),
    );

/** `PATCH /users/me/password`: per IP, and per signed-in user. */
export const PasswordChangeRateLimit = () =>
    applyDecorators(
        Throttle({
            [THROTTLER_IP]: RATE_LIMITS.password.ip,
            [THROTTLER_ACCOUNT]: {
                ...RATE_LIMITS.password.account,
                getTracker: userTracker,
            },
        }),
        UseGuards(RateLimitGuard),
    );

/**
 * `POST /auth/reauth` (#310): the password change's budgets, per IP and per
 * signed-in user, counted on this route.
 */
export const ReauthRateLimit = PasswordChangeRateLimit;
