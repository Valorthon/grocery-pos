import { createHash } from 'node:crypto';
import {
    receiptStoreIdentity,
    shiftOtherTerminalMessage,
    type ShiftOtherTerminalDetails,
} from '@grocery-pos/contracts';
import { SettingsService } from '../settings/settings.service';
import { Inject as InjectSettings } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { AuditAction } from '@grocery-pos/contracts';
import { OfflineLease } from '../offline/offline-lease.schema';
import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import {
    ClientSession,
    Connection,
    Model,
    PipelineStage,
    Types,
} from 'mongoose';
import {
    saleNetCash,
    type BillCounts,
    billCountTotal,
    type CurrentShiftView,
    DEFAULT_TERMINAL,
    terminalDisplay,
    type DrawerMovementView,
    DrawerMovementType,
    type OfflinePendingDetails,
    type OfflinePendingTerminal,
    offlineTerminalSuffix,
    type Paginated,
    ReversalType,
    SHIFT_LIMITS,
    type ShiftListItem,
    TERMINALS_SEEN_LIMIT,
    type TerminalsSeenResponse,
    ShiftStatus,
    type ZReadReport,
} from '@grocery-pos/contracts';
import { AuthUser } from '../auth/types';
import {
    ConflictError,
    ErrorCode,
    NotFoundError,
    ValidationError,
} from '../common/errors';
import { runInTransaction } from '../common/utils/db';
import { dateRangeFilter } from '../common/utils/timezone';
import { requireTerminalId } from './terminal-id';
import { NUMERIC_LIMITS, STRING_LIMITS } from '../constants';
import { isDuplicateKey } from '../sales/idempotency';
import { Sales } from '../sales/sales.schema';
import { DrawerMovement, Shift } from './shift.schema';
import { DrawerMovementDto, ListShiftsDto } from './types';
import { computeZRead, ShiftSale } from './z-read';

type ShiftDoc = Shift & { _id: Types.ObjectId };

/** Why a cashier's own close is refused while offline leases are open (#143). */
export const OFFLINE_PENDING_MESSAGE =
    "Offline mode is still on for this shift on at least one terminal. Sync its pending cash sales and turn offline mode off there, then close. If that terminal's browser data is gone, ask an admin to force-close the shift.";

/** The stored Z-read: the report without the movements, which stay on the shift. */
type StoredZRead = Omit<ZReadReport, 'movements'>;

const CASHIER_MOVEMENTS: readonly DrawerMovementType[] = [
    DrawerMovementType.CASH_IN,
    DrawerMovementType.CASH_DROP,
];

/** The sale fields a Z-read needs. */
const SALE_FIELDS = {
    amount: 1,
    paymentType: 1,
    tenders: 1,
    changeGiven: 1,
    status: 1,
    discount: 1,
} as const;

function toMovementView(m: DrawerMovement): DrawerMovementView {
    return {
        type: m.type,
        amount: m.amount,
        reason: m.reason,
        at: new Date(m.at).toISOString(),
        byName: m.byName,
        ...(m.approvedByName ? { approvedByName: m.approvedByName } : {}),
        sale: m.sale ? String(m.sale) : null,
    };
}

/**
 * The cashier's view of their open shift: blind, so no expected cash, no
 * sales totals, and no payouts an ADMIN charged to it.
 */
export function toCurrentView(
    shift: ShiftDoc,
    terminalId: string | undefined,
): CurrentShiftView {
    return {
        _id: String(shift._id),
        status: shift.status,
        cashierName: shift.cashierName,
        ...(shift.terminal ? { terminal: shift.terminal } : {}),
        openedAt: new Date(shift.openedAt).toISOString(),
        openingFloat: shift.openingFloat,
        movements: (shift.movements ?? [])
            .filter((m) => CASHIER_MOVEMENTS.includes(m.type))
            .map(toMovementView),
        onThisTerminal: onTerminal(shift, terminalId),
    };
}

/**
 * Whether `terminalId` may sell and move cash on the shift (#509): the
 * shift is bound to it, or not bound yet (opened before #509).
 */
export function onTerminal(
    shift: { terminalId?: string },
    terminalId: string | undefined,
): boolean {
    return shift.terminalId === undefined || shift.terminalId === terminalId;
}

/**
 * The filter and update that write a shift only from its own terminal and
 * bind an unbound (pre-#509) shift to the first terminal that writes it.
 * In a transaction, a concurrent first use by two terminals write-conflicts
 * and the retry sees the winner's binding.
 */
export function terminalBinding(terminalId: string) {
    return {
        filter: {
            $or: [{ terminalId }, { terminalId: { $exists: false } }],
        },
        set: { terminalId },
    };
}

/** Grouping key of `terminalsSeen` (#502). */
const SEEN_KEY = 'seenLabel';

/** 409 SHIFT_OTHER_TERMINAL naming the shift's terminal label (#509). */
export function otherTerminal(terminal?: string): ConflictError {
    const details: ShiftOtherTerminalDetails = terminal ? { terminal } : {};
    return new ConflictError(
        ErrorCode.SHIFT_OTHER_TERMINAL,
        shiftOtherTerminalMessage(terminal),
        details,
    );
}

/** The stored Z-read of a closed shift, with its movements. */
export function toReport(shift: ShiftDoc): ZReadReport | null {
    if (shift.status !== ShiftStatus.CLOSED || !shift.zRead) return null;
    return {
        ...(shift.zRead as unknown as StoredZRead),
        movements: (shift.movements ?? []).map(toMovementView),
    };
}

function toListItem(shift: ShiftDoc): ShiftListItem {
    return {
        _id: String(shift._id),
        status: shift.status,
        cashierName: shift.cashierName,
        ...(shift.terminal ? { terminal: shift.terminal } : {}),
        openedAt: new Date(shift.openedAt).toISOString(),
        closedAt: shift.closedAt
            ? new Date(shift.closedAt).toISOString()
            : null,
        openingFloat: shift.openingFloat,
        report: toReport(shift),
    };
}

/** Adds up a count, refusing a total the ledger would not accept. */
function countedTotal(counts: BillCounts): number {
    const total = billCountTotal(counts);
    if (total > NUMERIC_LIMITS.AMOUNT_MAX) {
        throw new ValidationError(
            ErrorCode.VALIDATION_INVALID_INPUT,
            'The counted cash is more than any drawer can hold',
            { total },
        );
    }
    return total;
}

/**
 * Server-side cash shifts (issue #2).
 *
 * - A cashier has at most one OPEN shift (a unique partial index), opened
 *   with a positive counted float. It survives logout; the same cashier
 *   resumes it, nobody else inherits it.
 * - Every sale is written into the cashier's open shift in the sale's own
 *   transaction (`chargeSale`), and closing flips the status in a
 *   transaction with a `status: OPEN` filter, so a sale and a close of the
 *   same shift conflict instead of one missing the other.
 * - Closing is a blind count: the server computes expected cash and the
 *   Z-read, and stores it on the shift.
 */
@Injectable()
export class ShiftService {
    constructor(
        @InjectConnection() private connection: Connection,
        @InjectModel(Shift.name) private model: Model<Shift>,
        @InjectModel(Sales.name) private salesModel: Model<Sales>,
        @InjectModel(OfflineLease.name)
        private offlineLeases: Model<OfflineLease>,
        private audit: AuditService,
        @InjectSettings(SettingsService)
        private settings: SettingsService,
    ) {}

    private openFilter(cashier: string) {
        return {
            cashier: new Types.ObjectId(cashier),
            status: ShiftStatus.OPEN,
        };
    }

    /** Opens a shift for the caller with the counted float. */
    async open(
        user: AuthUser,
        counts: BillCounts,
        terminal?: string,
        terminalId?: string,
    ): Promise<CurrentShiftView> {
        const openingFloat = countedTotal(counts);
        if (openingFloat < SHIFT_LIMITS.OPENING_FLOAT_MIN) {
            throw new ValidationError(
                ErrorCode.VALIDATION_INVALID_INPUT,
                'Count the opening float: a shift opens with cash in the drawer',
                { openingFloat },
            );
        }

        const existing = await this.model
            .findOne(this.openFilter(user.userId), { _id: 1 })
            .lean();
        if (existing) throw this.alreadyOpen();

        try {
            return await runInTransaction(async (session) => {
                const store = await this.settings.lockContext(session);
                const [created] = await this.model
                    .create(
                        [
                            {
                                cashier: new Types.ObjectId(user.userId),
                                cashierName: user.username,
                                ...(terminal ? { terminal } : {}),
                                ...(terminalId ? { terminalId } : {}),
                                storeSettings: store,
                                status: ShiftStatus.OPEN,
                                openedAt: new Date(),
                                openingFloat,
                                openingCounts: counts,
                                movements: [],
                                saleCount: 0,
                            },
                        ],
                        { session },
                    )
                    .catch((err: unknown) => {
                        if (isDuplicateKey(err, 'cashier'))
                            throw this.alreadyOpen();
                        throw err;
                    });
                await this.audit.record(
                    {
                        actor: user,
                        action: AuditAction.SHIFT_OPENED,
                        targetModel: 'Shift',
                        targetId: String(created._id),
                        after: {
                            status: ShiftStatus.OPEN,
                            float: openingFloat,
                        },
                    },
                    session,
                );
                return toCurrentView(created.toObject(), terminalId);
            }, this.connection);
        } catch (err) {
            // A concurrent open by the same cashier won the unique index.
            if (isDuplicateKey(err, 'cashier')) throw this.alreadyOpen();
            throw err;
        }
    }

    async terminalOf(
        shift: Types.ObjectId,
        session?: ClientSession,
    ): Promise<string | undefined> {
        return (
            await this.model
                .findById(shift)
                .select('terminal')
                .session(session ?? null)
                .lean()
        )?.terminal;
    }

    private alreadyOpen() {
        return new ConflictError(
            ErrorCode.SHIFT_ALREADY_OPEN,
            'You already have an open shift',
        );
    }

    private notOpen() {
        return new ConflictError(
            ErrorCode.SHIFT_NOT_OPEN,
            'You have no open shift. Open a shift first.',
        );
    }

    /** The caller's open shift, blind, or null. */
    async current(
        user: AuthUser,
        terminalId?: string,
    ): Promise<CurrentShiftView | null> {
        const shift = await this.model
            .findOne(this.openFilter(user.userId))
            .lean<ShiftDoc>();
        return shift ? toCurrentView(shift, terminalId) : null;
    }

    /**
     * Why a terminal-bound write on `cashier`'s open shift matched nothing:
     * the shift is open on another terminal (409 SHIFT_OTHER_TERMINAL), or
     * there is none (409 SHIFT_NOT_OPEN).
     */
    private async refusal(
        cashier: string,
        session: ClientSession,
    ): Promise<ConflictError> {
        const open = await this.model
            .findOne(this.openFilter(cashier), { terminal: 1 })
            .session(session)
            .lean<{ terminal?: string }>();
        return open ? otherTerminal(open.terminal) : this.notOpen();
    }

    /** The id of `cashier`'s open shift, or null. */
    async openShiftIdOf(cashier: string): Promise<Types.ObjectId | null> {
        const shift = await this.model
            .findOne(this.openFilter(cashier), { _id: 1 })
            .lean<{ _id: Types.ObjectId }>();
        return shift?._id ?? null;
    }

    /**
     * Records a cash in or cash drop on the caller's open shift. A drop is
     * never checked against expected cash: a shortfall shows up as
     * variance at close.
     */
    async recordDrawer(
        user: AuthUser,
        dto: DrawerMovementDto,
        terminalId?: string,
    ): Promise<CurrentShiftView> {
        const requestHash = createHash('sha256')
            .update(
                JSON.stringify([
                    user.userId,
                    dto.shiftId,
                    dto.type,
                    dto.amount,
                    dto.reason,
                ]),
            )
            .digest('hex');
        const movement: DrawerMovement = {
            idempotencyKey: dto.idempotencyKey,
            requestHash,
            type: dto.type,
            amount: dto.amount,
            reason: dto.reason,
            at: new Date(),
            by: new Types.ObjectId(user.userId),
            byName: user.username,
        };

        return runInTransaction(async (session) => {
            const filter = {
                _id: new Types.ObjectId(dto.shiftId),
                cashier: new Types.ObjectId(user.userId),
            };
            const original = await this.model
                .findOne(filter)
                .session(session)
                .lean<ShiftDoc>();
            if (!original) throw this.notOpen();
            const recorded = original.movements.find(
                (m) => m.idempotencyKey === dto.idempotencyKey,
            );
            if (recorded) {
                if (recorded.requestHash !== requestHash) {
                    throw new ConflictError(
                        ErrorCode.SHIFT_DRAWER_IDEMPOTENCY_MISMATCH,
                        'This drawer retry key was already used for different movement details',
                    );
                }
                return toCurrentView(original, terminalId);
            }
            const terminal = terminalBinding(requireTerminalId(terminalId));
            // The write conflicts with other drawer writes and close. Driver
            // transaction retries reread the committed movement before appending.
            const shift = await this.model
                .findOneAndUpdate(
                    { ...filter, status: ShiftStatus.OPEN, ...terminal.filter },
                    { $push: { movements: movement }, $set: terminal.set },
                    { returnDocument: 'after', runValidators: true, session },
                )
                .lean<ShiftDoc>();

            if (!shift) {
                // Only this shift: another open shift of the caller's
                // is not the one named.
                if (original.status === ShiftStatus.OPEN)
                    throw otherTerminal(original.terminal);
                throw this.notOpen();
            }
            await this.audit.record(
                {
                    actor: user,
                    action:
                        dto.type === DrawerMovementType.CASH_IN
                            ? AuditAction.SHIFT_CASH_IN
                            : AuditAction.SHIFT_CASH_DROPPED,
                    targetModel: 'Shift',
                    targetId: String(shift._id),
                    after: { amount: dto.amount, reason: dto.reason },
                },
                session,
            );
            return toCurrentView(shift, terminalId);
        }, this.connection);
    }

    /**
     * Records a sale into `cashier`'s open shift, inside the sale's
     * transaction, and returns the shift's id for `Sales.shift`.
     *
     * The write is filtered on `status: OPEN`: no open shift is a 409
     * SHIFT_NOT_OPEN, and a shift that closes concurrently write-conflicts
     * with this update, so the sale either lands before the close (and is
     * in its Z-read) or retries and is refused.
     */
    async chargeSale(
        cashier: string,
        terminalId: string | undefined,
        session: ClientSession,
    ): Promise<Types.ObjectId> {
        const terminal = terminalBinding(requireTerminalId(terminalId));
        const shift = await this.model
            .findOneAndUpdate(
                { ...this.openFilter(cashier), ...terminal.filter },
                { $inc: { saleCount: 1 }, $set: terminal.set },
                { session, returnDocument: 'after', projection: { _id: 1 } },
            )
            .lean<{ _id: Types.ObjectId }>();

        if (!shift) throw await this.refusal(cashier, session);
        return shift._id;
    }

    /**
     * Counts an uploaded offline cash sale into the shift that collected it
     * (#37), so a concurrent close conflicts, as `chargeSale` does. The
     * signed lease already names the shift, so it is matched by id and not
     * by cashier and terminal. False when it is no longer open: the caller
     * decides what that means for cash already collected.
     */
    async chargeOfflineSale(
        shift: Types.ObjectId,
        session: ClientSession,
    ): Promise<boolean> {
        const charged = await this.model.updateOne(
            { _id: shift, status: ShiftStatus.OPEN },
            { $inc: { saleCount: 1 } },
            { session },
        );
        return charged.matchedCount === 1;
    }

    /**
     * Marks a closed shift as having a late offline sale, reported as an
     * addendum (`withOfflineAddendum`). Its stored Z-read never changes.
     */
    async countLateOfflineSale(
        shift: Types.ObjectId,
        session: ClientSession,
    ): Promise<void> {
        await this.model.updateOne(
            { _id: shift },
            { $inc: { lateOfflineCount: 1 } },
            { session },
        );
    }

    /**
     * Takes a void or refund's cash out of a drawer, inside the reversal's
     * transaction. Returns the shift charged, or null when there was no cash
     * to pay back (GCash only), in which case no drawer is touched.
     *
     * A cashier's reversal (`cashierTerminal` set, #526) is always paid by
     * the requester's own open shift on this terminal, whichever cashier
     * rang the sale; without one it is SHIFT_NOT_OPEN or
     * SHIFT_OTHER_TERMINAL, GCash-only included.
     *
     * For an ADMIN, the sale's own shift pays while it is open. Once it is closed (or for
     * a sale from before shifts), the ADMIN names an open shift with
     * `payoutShiftId`; without one this refuses with SHIFT_PAYOUT_REQUIRED,
     * or SHIFT_PAYOUT_NO_OPEN_SHIFT when none is open. Refusing throws, so
     * the reversal's transaction rolls back and nothing changes.
     */
    async payOutReversal(
        {
            saleId,
            saleShift,
            amount,
            payoutShiftId,
            type,
            reason,
            admin,
            approvedBy,
            approvedByName,
            cashierTerminal,
        }: {
            saleId: string;
            saleShift: Types.ObjectId | null;
            /** Centavos: the sale's net cash. */
            amount: number;
            payoutShiftId?: string;
            type: ReversalType;
            reason: string;
            admin: AuthUser;
            /**
             * The manager who approved the reversal (#458). Every void and
             * refund is approved, so this is always given.
             */
            approvedBy: string;
            approvedByName: string;
            /**
             * Set for a cashier's reversal (#509, #526): the requester's
             * own open shift pays, only from the terminal it is bound to.
             * ADMIN reversals leave it unset.
             */
            cashierTerminal?: { id: string | undefined };
        },
        session: ClientSession,
    ): Promise<Types.ObjectId | null> {
        const movement: DrawerMovement = {
            type: DrawerMovementType.REVERSAL_PAYOUT,
            amount,
            reason: `${type}: ${reason}`.slice(0, STRING_LIMITS.REASON),
            at: new Date(),
            by: new Types.ObjectId(admin.userId),
            byName: admin.username,
            approvedBy: new Types.ObjectId(approvedBy),
            // The same person is decided by id, not name: `byName` is the
            // token's username, which may be stale after a rename.
            ...(approvedBy === admin.userId ? {} : { approvedByName }),
            sale: new Types.ObjectId(saleId),
        };

        if (cashierTerminal) {
            // A cashier's reversal of any cashier's sale (#526): the cash
            // leaves the requester's own open shift, from the terminal it
            // is bound to. A GCash-only reversal still needs that shift
            // (the write proves it is open here) but pays nothing.
            const terminal = terminalBinding(
                requireTerminalId(cashierTerminal.id),
            );
            const own = await this.model
                .findOneAndUpdate(
                    { ...this.openFilter(admin.userId), ...terminal.filter },
                    amount > 0
                        ? { $push: { movements: movement }, $set: terminal.set }
                        : { $set: terminal.set },
                    {
                        session,
                        returnDocument: 'after',
                        runValidators: true,
                        projection: { _id: 1 },
                    },
                )
                .lean<{ _id: Types.ObjectId }>();
            if (!own) throw await this.refusal(admin.userId, session);
            if (saleShift && (amount <= 0 || !saleShift.equals(own._id)))
                await this.touchIfOpen(saleShift, session);
            return amount > 0 ? own._id : null;
        }

        if (amount <= 0) {
            if (saleShift) await this.touchIfOpen(saleShift, session);
            return null;
        }

        if (
            saleShift &&
            (await this.pushIfOpen(saleShift, movement, session))
        ) {
            if (payoutShiftId && payoutShiftId !== String(saleShift)) {
                throw new ValidationError(
                    ErrorCode.VALIDATION_INVALID_INPUT,
                    "The sale's own shift is still open and pays the cash back",
                    { shift: String(saleShift), payoutShiftId },
                );
            }
            return saleShift;
        }

        if (!payoutShiftId) {
            const openShifts = await this.model
                .countDocuments({ status: ShiftStatus.OPEN })
                .session(session);
            if (openShifts === 0) {
                throw new ConflictError(
                    ErrorCode.SHIFT_PAYOUT_NO_OPEN_SHIFT,
                    'No shift is open to pay the cash back from. Open a shift first.',
                    { amount },
                );
            }
            throw new ConflictError(
                ErrorCode.SHIFT_PAYOUT_REQUIRED,
                saleShift
                    ? "The sale's shift is closed: choose an open shift to pay the cash back from"
                    : 'The sale has no shift: choose an open shift to pay the cash back from',
                {
                    amount,
                    openShifts,
                    shift: saleShift ? String(saleShift) : null,
                },
            );
        }

        const payoutShift = new Types.ObjectId(payoutShiftId);
        if (await this.pushIfOpen(payoutShift, movement, session)) {
            return payoutShift;
        }

        const exists = await this.model
            .exists({ _id: payoutShift })
            .session(session);
        if (!exists) {
            throw new NotFoundError(ErrorCode.NOT_FOUND, 'Shift not found', {
                shift: payoutShiftId,
            });
        }
        throw new ConflictError(
            ErrorCode.SHIFT_CLOSED,
            'That shift is closed: choose an open shift',
            { shift: payoutShiftId },
        );
    }

    /**
     * The reversal changes the sale's status, which its shift's Z-read
     * reports. Write that shift (only while OPEN) so a concurrent close
     * conflicts with the reversal instead of storing a Z-read that misses it.
     */
    private async touchIfOpen(
        shift: Types.ObjectId,
        session: ClientSession,
    ): Promise<void> {
        await this.model.updateOne(
            { _id: shift, status: ShiftStatus.OPEN },
            { $inc: { reversalCount: 1 } },
            { session },
        );
    }

    /** Pushes `movement` onto the shift only while it is OPEN. */
    private async pushIfOpen(
        shift: Types.ObjectId,
        movement: DrawerMovement,
        session: ClientSession,
    ): Promise<boolean> {
        const res = await this.model.updateOne(
            { _id: shift, status: ShiftStatus.OPEN },
            { $push: { movements: movement } },
            { session, runValidators: true },
        );
        return res.matchedCount > 0;
    }

    /** The caller closes their own open shift with a blind count. */
    async closeOwn(
        user: AuthUser,
        counts: BillCounts,
        terminalId: string | undefined,
        session?: ClientSession,
    ): Promise<ZReadReport> {
        const countedCash = countedTotal(counts);
        const id = requireTerminalId(terminalId);
        return runInTransaction(
            async (session) => {
                const shift = await this.model
                    .findOne(this.openFilter(user.userId))
                    .session(session)
                    .lean<ShiftDoc>();
                if (!shift) throw this.notOpen();
                // An unbound (pre-#509) shift closes from any terminal; the
                // close's own write conflicts with a concurrent first bind.
                if (!onTerminal(shift, id)) throw otherTerminal(shift.terminal);
                // One terminal may hold several leases (one per login
                // session): one entry per terminal, with its latest lease
                // and the label it last sent (#454).
                const leases = await this.offlineLeases
                    .find({ shift: shift._id, active: true })
                    .sort({ issuedAt: 1 })
                    .session(session)
                    .lean<
                        {
                            terminalId: string;
                            terminalLabel?: string;
                            issuedAt: Date;
                        }[]
                    >();
                const byTerminal = new Map<string, OfflinePendingTerminal>();
                for (const lease of leases) {
                    const label =
                        lease.terminalLabel ??
                        byTerminal.get(lease.terminalId)?.label;
                    byTerminal.set(lease.terminalId, {
                        terminal: offlineTerminalSuffix(lease.terminalId),
                        ...(label ? { label } : {}),
                        leasedAt: new Date(lease.issuedAt).toISOString(),
                    });
                }
                const terminalIds = [...byTerminal.keys()];
                if (terminalIds.length > 0) {
                    const details: OfflinePendingDetails = {
                        terminals: terminalIds.length,
                        blocking: [...byTerminal.values()].sort((a, b) =>
                            b.leasedAt.localeCompare(a.leasedAt),
                        ),
                    };
                    throw new ConflictError(
                        ErrorCode.OFFLINE_PENDING,
                        OFFLINE_PENDING_MESSAGE,
                        details,
                    );
                }
                return this.close(shift, user, counts, countedCash, session);
            },
            this.connection,
            session,
        );
    }

    /**
     * An ADMIN closes any open shift (usually one a cashier abandoned) with
     * the count they made. The Z-read records who closed it.
     */
    async closeById(
        admin: AuthUser,
        id: string,
        counts: BillCounts,
        session?: ClientSession,
    ): Promise<ZReadReport> {
        const countedCash = countedTotal(counts);
        return runInTransaction(
            async (session) => {
                const shift = await this.model
                    .findById(id)
                    .session(session)
                    .lean<ShiftDoc>();
                if (!shift) {
                    throw new NotFoundError(
                        ErrorCode.NOT_FOUND,
                        'Shift not found',
                        { shift: id },
                    );
                }
                if (shift.status !== ShiftStatus.OPEN) throw this.closed(id);
                const report = await this.close(
                    shift,
                    admin,
                    counts,
                    countedCash,
                    session,
                    true,
                );
                // A force-close ends the shift's offline leases (#453), so no
                // terminal keeps a lease on a closed shift. Queued cash on
                // those terminals still needs ADMIN reconciliation (#37).
                await this.offlineLeases.updateMany(
                    { shift: shift._id, active: true },
                    // As releaseLease does: bumps syncLock so an upload
                    // racing the close write-conflicts.
                    { $set: { active: false }, $inc: { syncLock: 1 } },
                    { session },
                );
                return report;
            },
            this.connection,
            session,
        );
    }

    private closed(id: string) {
        return new ConflictError(
            ErrorCode.SHIFT_CLOSED,
            'This shift is already closed',
            { shift: id },
        );
    }

    /**
     * Computes the Z-read from the shift's movements and every sale rung
     * into it, read in the closing transaction, and flips the shift to
     * CLOSED with a `status: OPEN` filter. A sale, movement or close
     * committed after this transaction read the shift makes the final
     * update write-conflict, and the transaction is retried from the top.
     */
    private async close(
        shift: ShiftDoc,
        closer: AuthUser,
        counts: BillCounts,
        countedCash: number,
        session: ClientSession,
        forced = false,
    ): Promise<ZReadReport> {
        const sales = await this.salesModel
            .find({ shift: shift._id }, SALE_FIELDS)
            .session(session)
            .lean<ShiftSale[]>();

        const closedAt = new Date();
        const store = await this.settings.read(session);
        const zRead: StoredZRead = {
            storeIdentity: receiptStoreIdentity(
                store,
                terminalDisplay(shift.terminal),
            ),
            shiftId: String(shift._id),
            cashierName: shift.cashierName,
            ...(shift.terminal ? { terminal: shift.terminal } : {}),
            openedAt: new Date(shift.openedAt).toISOString(),
            closedAt: closedAt.toISOString(),
            closedByName: closer.username,
            closedByAdmin: String(shift.cashier) !== closer.userId,
            ...computeZRead(shift, sales, countedCash),
        };

        const closed = await this.model
            .findOneAndUpdate(
                { _id: shift._id, status: ShiftStatus.OPEN },
                {
                    $set: {
                        status: ShiftStatus.CLOSED,
                        closedAt,
                        closedBy: new Types.ObjectId(closer.userId),
                        closingCounts: counts,
                        zRead,
                    },
                },
                { session, returnDocument: 'after' },
            )
            .lean<ShiftDoc>();

        if (!closed) {
            throw String(shift.cashier) === closer.userId
                ? this.notOpen()
                : this.closed(String(shift._id));
        }
        await this.audit.record(
            {
                actor: closer,
                action: forced
                    ? AuditAction.SHIFT_FORCE_CLOSED
                    : AuditAction.SHIFT_CLOSED,
                targetModel: 'Shift',
                targetId: String(shift._id),
                before: { status: ShiftStatus.OPEN },
                after: {
                    status: ShiftStatus.CLOSED,
                    counted: countedCash,
                    expected: zRead.drawer.expectedCash,
                    variance: zRead.drawer.overShort,
                },
            },
            session,
        );
        return toReport(closed)!;
    }

    /** The caller's most recently closed shift's Z-read, or null. */
    async lastClosed(user: AuthUser): Promise<ZReadReport | null> {
        const shift = await this.model
            .findOne({
                cashier: new Types.ObjectId(user.userId),
                status: ShiftStatus.CLOSED,
            })
            .sort({ closedAt: -1 })
            .lean<ShiftDoc>();
        return shift ? this.withOfflineAddendum(toReport(shift), shift) : null;
    }

    /**
     * The terminal labels seen in shifts and offline leases (#502), newest
     * first, at most `TERMINALS_SEEN_LIMIT`. Read-only, for Store settings.
     *
     * Each source's newest `limit` labels hold the overall newest `limit`;
     * those candidates are then counted again over both sources with `$in`,
     * so a label cut from one source's top list keeps its full counts.
     */
    async terminalsSeen(): Promise<TerminalsSeenResponse> {
        type Group = { _id: string; lastSeenAt: Date; count: number };
        const limit = TERMINALS_SEEN_LIMIT;
        const pipeline = (
            field: string,
            at: string,
            labels?: string[],
            unlabelled?: boolean,
        ): PipelineStage[] => [
            // Shifts opened without a label (none stored) count in the same
            // "(no label)" bucket as the legacy made-up DEFAULT_TERMINAL, so
            // they never vanish from the list.
            ...(unlabelled
                ? [
                      {
                          $addFields: {
                              [SEEN_KEY]: {
                                  $cond: [
                                      {
                                          $and: [
                                              {
                                                  $eq: [
                                                      { $type: '$' + field },
                                                      'string',
                                                  ],
                                              },
                                              { $ne: ['$' + field, ''] },
                                          ],
                                      },
                                      '$' + field,
                                      DEFAULT_TERMINAL,
                                  ],
                              },
                          },
                      },
                  ]
                : [{ $addFields: { [SEEN_KEY]: '$' + field } }]),
            {
                $match: {
                    [SEEN_KEY]: labels
                        ? { $in: labels }
                        : { $type: 'string', $ne: '' },
                },
            },
            {
                $group: {
                    _id: '$' + SEEN_KEY,
                    lastSeenAt: { $max: '$' + at },
                    count: { $sum: 1 },
                },
            },
            { $sort: { lastSeenAt: -1, _id: 1 } },
            { $limit: limit * 2 },
        ];
        const read = (labels?: string[]) =>
            Promise.all([
                this.model.aggregate<Group>(
                    pipeline('terminal', 'openedAt', labels, true),
                ),
                this.offlineLeases.aggregate<Group>(
                    pipeline('terminalLabel', 'issuedAt', labels),
                ),
            ]);
        const [shiftTop, leaseTop] = await read();
        const candidates = [
            ...new Set(
                [...shiftTop.slice(0, limit), ...leaseTop.slice(0, limit)].map(
                    (row) => row._id,
                ),
            ),
        ];
        if (candidates.length === 0) return { terminals: [] };
        const [shifts, leases] = await read(candidates);
        const byLabel = new Map<
            string,
            { lastSeenAt: number; shifts: number; offlineLeases: number }
        >();
        const add = (rows: Group[], key: 'shifts' | 'offlineLeases') => {
            for (const row of rows) {
                const at = new Date(row.lastSeenAt).getTime();
                const entry = byLabel.get(row._id) ?? {
                    lastSeenAt: at,
                    shifts: 0,
                    offlineLeases: 0,
                };
                entry.lastSeenAt = Math.max(entry.lastSeenAt, at);
                entry[key] += row.count;
                byLabel.set(row._id, entry);
            }
        };
        add(shifts, 'shifts');
        add(leases, 'offlineLeases');
        const terminals = [...byLabel.entries()]
            .sort(
                ([a, x], [b, y]) =>
                    y.lastSeenAt - x.lastSeenAt || a.localeCompare(b),
            )
            .slice(0, limit)
            .map(([label, entry]) => ({
                label,
                lastSeenAt: new Date(entry.lastSeenAt).toISOString(),
                shifts: entry.shifts,
                offlineLeases: entry.offlineLeases,
            }));
        return { terminals };
    }

    /** Every shift, newest first; ADMIN only. */
    async list(dto: ListShiftsDto): Promise<Paginated<ShiftListItem>> {
        const { page, limit, status, cashier } = dto;
        const filter: Record<string, unknown> = {};
        if (status) filter.status = status;
        if (cashier) filter.cashier = new Types.ObjectId(cashier);
        const openedAt = dateRangeFilter(
            dto.dateFrom,
            dto.dateTo,
            await this.settings.timezone(),
        );
        if (openedAt) filter.openedAt = openedAt;

        const [rows, totalItems] = await Promise.all([
            this.model
                .find(filter)
                .sort({ openedAt: -1, _id: -1 })
                .skip((page - 1) * limit)
                .limit(limit)
                .lean<ShiftDoc[]>(),
            this.model.countDocuments(filter),
        ]);

        return {
            data: await Promise.all(
                rows.map(async (row) => ({
                    ...toListItem(row),
                    report: await this.withOfflineAddendum(toReport(row), row),
                })),
            ),
            totalItems,
        };
    }

    /** One shift with its Z-read if closed; ADMIN only. */
    async getById(id: string): Promise<ShiftListItem> {
        const shift = await this.model.findById(id).lean<ShiftDoc>();
        if (!shift) {
            throw new NotFoundError(ErrorCode.NOT_FOUND, 'Shift not found', {
                shift: id,
            });
        }
        return {
            ...toListItem(shift),
            report: await this.withOfflineAddendum(toReport(shift), shift),
        };
    }
    private async withOfflineAddendum(
        report: ZReadReport | null,
        shift: ShiftDoc,
    ): Promise<ZReadReport | null> {
        if (!report || !shift.lateOfflineCount) return report;
        const sales = await this.salesModel
            .find({ shift: shift._id, lateOffline: true })
            .lean();
        return {
            ...report,
            offlineAddendum: {
                count: sales.length,
                netCash: sales.reduce(
                    (sum, sale) => sum + saleNetCash(sale),
                    0,
                ),
            },
        };
    }
}
