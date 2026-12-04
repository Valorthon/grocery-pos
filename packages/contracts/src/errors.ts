import type { WireShape } from './wire-shape.js';

export enum ErrorCode {
    AUTH_INVALID_CREDENTIALS = 'AUTH_001',
    AUTH_TOKEN_EXPIRED = 'AUTH_002',
    AUTH_MISSING_REFRESH_TOKEN = 'AUTH_003',
    AUTH_INVALID_TOKEN = 'AUTH_004',

    VALIDATION_INVALID_INPUT = 'VALIDATION_001',
    VALIDATION_EAN_INVALID = 'VALIDATION_002',

    NOT_FOUND = 'NOT_FOUND_001',
    PRODUCT_NOT_FOUND = 'PRODUCT_001',
    PRODUCT_DUPLICATE = 'PRODUCT_002',
    /**
     * `PATCH /products` changed a price without ADMIN. Price changes are
     * ADMIN-only (issue #13); the whole batch is refused, nothing is written.
     */
    PRODUCT_PRICE_CHANGE_FORBIDDEN = 'PRODUCT_003',

    /** A GCash reference number already used by another sale. */
    SALE_DUPLICATE_REFERENCE = 'SALE_001',
    /** The sale is already voided or refunded. */
    SALE_NOT_REVERSIBLE = 'SALE_002',
    /**
     * `POST /sales` reused an idempotency key that already recorded a
     * different sale (other lines, quantities, discount or payment).
     */
    SALE_IDEMPOTENCY_MISMATCH = 'SALE_003',
    /**
     * A sale with this idempotency key is being recorded by a concurrent
     * request and is not visible yet: retry with the same key.
     */
    SALE_IN_PROGRESS = 'SALE_004',

    /**
     * The caller has no open shift: `POST /sales` and the cashier's
     * drawer and close routes need one (issue #2). Also returned when an
     * ADMIN force-closed the shift in the meantime.
     */
    SHIFT_NOT_OPEN = 'SHIFT_001',
    /** The caller already has an open shift; resume it instead. */
    SHIFT_ALREADY_OPEN = 'SHIFT_002',
    /** The shift named in the request is already closed. */
    SHIFT_CLOSED = 'SHIFT_003',
    /**
     * A void or refund pays cash back, and the sale's own shift is closed
     * (or the sale predates shifts): the ADMIN must name an open shift to
     * pay it from (`payoutShiftId`). `details.openShifts` says how many
     * are open.
     */
    SHIFT_PAYOUT_REQUIRED = 'SHIFT_004',
    /**
     * A void or refund pays cash back but no shift is open to pay it from.
     * Nothing was reversed; open a shift first.
     */
    SHIFT_PAYOUT_NO_OPEN_SHIFT = 'SHIFT_005',
    /** A drawer retry reused its key for different movement details. */
    SHIFT_DRAWER_IDEMPOTENCY_MISMATCH = 'SHIFT_006',
    /**
     * The caller's open shift is bound to another terminal (#509): sales,
     * offline leases, drawer movements and the cashier's own close work
     * only from the browser that opened it. `details` is
     * `ShiftOtherTerminalDetails`.
     */
    SHIFT_OTHER_TERMINAL = 'SHIFT_007',
    /**
     * The request has no valid `TERMINAL_ID_HEADER` (#509), e.g. a tab
     * still running an older client: reload the page.
     */
    SHIFT_TERMINAL_REQUIRED = 'SHIFT_008',

    /** The caller is signed in but may not do this (generic 403). */
    FORBIDDEN = 'FORBIDDEN_001',
    OVERRIDE_REQUIRED = 'OVERRIDE_001',
    OVERRIDE_INVALID = 'OVERRIDE_002',
    OVERRIDE_CREDENTIALS_INVALID = 'OVERRIDE_003',
    /**
     * Generic 409 for a conflict with no more specific code (e.g. a Nest
     * `ConflictException`).
     */
    OFFLINE_INVALID = 'OFFLINE_001',
    OFFLINE_RECONCILIATION_REQUIRED = 'OFFLINE_002',
    /**
     * A cashier's own shift close is refused while terminals still hold an
     * active offline lease for the shift (their queued cash sales may not
     * be synced yet). 409; `details` is `OfflinePendingDetails` (#143).
     */
    OFFLINE_PENDING = 'OFFLINE_003',
    CONFLICT = 'CONFLICT_001',
    /**
     * Single-PC (#364): the request came from a browser tab still running a
     * previous release (`WIRE_VERSION_HEADER` differs). 409, refused before
     * the body is read; reload the page. Queued offline cash stays queued.
     */
    CLIENT_OUTDATED = 'CLIENT_001',
    /**
     * Any other 4xx the API refused with no more specific code (e.g. 405,
     * 413, 415). The response keeps the real HTTP status.
     */
    HTTP_ERROR = 'HTTP_001',

    /** Granting a role the actor does not hold (e.g. ADMIN as USER_MANAGER). */
    USER_ROLE_NOT_GRANTABLE = 'USER_001',
    /** Nobody may change their own roles, not even an ADMIN. */
    USER_SELF_ROLE_CHANGE = 'USER_002',
    /** The target holds a role the actor does not hold (e.g. an ADMIN). */
    USER_TARGET_FORBIDDEN = 'USER_003',
    /**
     * Resetting another user's password is ADMIN-only; your own password is
     * changed through `PATCH /users/me/password`.
     */
    USER_PASSWORD_RESET_FORBIDDEN = 'USER_004',
    /** The change would leave no active ADMIN. */
    USER_LAST_ADMIN = 'USER_005',
    /** `currentPassword` did not match on a self-service password change. */
    USER_WRONG_PASSWORD = 'USER_006',
    /**
     * A USER_MANAGER (without ADMIN) may rename themselves but not set their
     * own `isActive` to false (issue #61).
     */
    USER_SELF_DEACTIVATE = 'USER_007',
    /**
     * A sensitive account change (creating a user, resetting another
     * user's password, a role change, a deactivation or reactivation
     * (#521) or a manager PIN change) needs a recent step-up: `POST /auth/reauth` with the caller's
     * own password, valid `STEP_UP_TTL_S` for this session (#310). A 403,
     * never a 401, so the client does not refresh and replay.
     */
    USER_REAUTH_REQUIRED = 'USER_008',
    /**
     * The account must change its temporary password first (#361): every
     * route but the profile and `PATCH /users/me/password` is refused. A
     * 403, never a 401.
     */
    USER_PASSWORD_CHANGE_REQUIRED = 'USER_009',
    /** A required password change reused the temporary password (#361). */
    USER_PASSWORD_UNCHANGED = 'USER_010',

    /**
     * Too many attempts on a rate-limited route (login, refresh, password
     * change). Answered with 429, a `Retry-After` header (seconds) and
     * `details.retryAfterS`.
     */
    RATE_LIMITED = 'RATE_001',

    /**
     * A write clashed with a unique index (e.g. a product name that already
     * exists). 400; `details` lists the clashing fields as
     * `{ msg, property, index? }` (`index`: position in a bulk insert).
     */
    DB_DUPLICATE_KEY = 'DB_002',
    /**
     * The database or Mongoose schema rejected a document (validation or
     * cast failure). 400; `details` lists `{ field, message }`.
     */
    DB_VALIDATION_ERROR = 'DB_003',

    INTERNAL_ERROR = 'INTERNAL_001',
}

/**
 * Correlation id header. The API accepts a sane incoming value or generates
 * one, echoes it on every response and puts it in every error body
 * (`AppErrorResponse.requestId`) so users can quote it (issue #8).
 */
export const REQUEST_ID_HEADER = 'X-Request-Id';

/**
 * The browser's stable terminal id (#509), sent by the client on
 * `/shifts`, `/sales` and `/offline` requests only. An open shift is bound
 * to the terminal that opened it (or, for a shift opened before #509, the
 * first terminal that sells, leases offline or moves cash on it; closing
 * checks but never binds). Never the editable terminal label.
 */
export const TERMINAL_ID_HEADER = 'x-terminal-id';
/** What a terminal id looks like: a UUID or another opaque token. */
export const TERMINAL_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

/** `details` of a SHIFT_OTHER_TERMINAL error. */
export interface ShiftOtherTerminalDetails {
    /** The label of the terminal the shift is open on, if it has one. */
    terminal?: string;
}

/** The owner-approved message for SHIFT_OTHER_TERMINAL (#509). */
export function shiftOtherTerminalMessage(terminal?: string): string {
    const where = terminal
        ? terminal
        : 'another terminal (terminal label not set)';
    return `Your shift is open on ${where}. Close it there, or ask an admin to force-close.`;
}

/** Body returned by the API's GlobalFilter for every error response. */
export interface AppErrorResponse {
    statusCode: number;
    /** What went wrong, for the client to branch on. */
    error: ErrorCode;
    message: string;
    timestamp: string;
    path: string;
    /**
     * Extra, intentional context for 4xx errors. Always `null` on a 5xx:
     * internals stay in the server log, found by `requestId`.
     */
    details: unknown;
    /** The request's correlation id (also the `X-Request-Id` header). */
    requestId: string;
}

export const APP_ERROR_RESPONSE_SHAPE: WireShape<AppErrorResponse> = {
    statusCode: 'required',
    error: 'required',
    message: 'required',
    timestamp: 'required',
    path: 'required',
    details: 'required',
    requestId: 'required',
};

/** One terminal that still holds an offline lease on the shift (#454). */
export interface OfflinePendingTerminal {
    /** Short terminal id: the last 8 characters of its id, upper case. */
    terminal: string;
    /** The terminal label an ADMIN saved on that device, when it sent one. */
    label?: string;
    /** When that terminal last took its lease (ISO). */
    leasedAt: string;
}

export const OFFLINE_PENDING_TERMINAL_SHAPE: WireShape<OfflinePendingTerminal> =
    {
        terminal: 'required',
        label: 'optional',
        leasedAt: 'required',
    };

/** How a terminal id is shown in an OFFLINE_PENDING refusal (#454). */
export function offlineTerminalSuffix(terminalId: string): string {
    return terminalId.slice(-8).toUpperCase();
}

/**
 * `details` of an OFFLINE_PENDING close refusal (#143): how many terminals
 * (distinct terminal ids with an active offline lease on the shift) still
 * block the close, and which (#454): each one's short id, saved label and
 * latest lease time, newest first. Never the full terminal id.
 */
export interface OfflinePendingDetails {
    terminals: number;
    blocking: OfflinePendingTerminal[];
}

export const OFFLINE_PENDING_DETAILS_SHAPE: WireShape<OfflinePendingDetails> = {
    terminals: 'required',
    blocking: 'required',
};

/** Shape of every paginated list endpoint. */
export interface Paginated<T> {
    /** One page of rows. */
    data: T[];
    /** Rows matching the filters across every page (`countDocuments`). */
    totalItems: number;
}

export const PAGINATED_SHAPE: WireShape<Paginated<unknown>> = {
    data: 'required',
    totalItems: 'required',
};
