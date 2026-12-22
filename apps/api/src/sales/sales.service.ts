import {
    offlineSaleNumber,
    PaymentType,
    receiptStoreIdentity,
    type ReceiptStoreIdentity,
    TenderType,
    type UnitOfMeasure,
    terminalDisplay,
} from '@grocery-pos/contracts';
import { SettingsService } from '../settings/settings.service';
import { Inject as InjectSettings } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { AuditAction } from '@grocery-pos/contracts';
import { StockMovementType, StockMovementSource } from '@grocery-pos/contracts';
import { receiptCost } from '../supplier/cost';
import { quantityAmount, maxQuantityForAmount } from '@grocery-pos/contracts';
import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import {
    INTERNAL_SALE_FIELDS,
    SaleDoc,
    SaleRowDoc,
    Sales,
} from './sales.schema';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { SaleLineDoc, SalesDetails } from './sales-details.schema';
import {
    DiscountType,
    GetAllDto,
    GetDetailsDto,
    ReceiptDiscount,
    ReceiptDto,
    ReceiptFields,
    ReversalType,
    ReverseSaleInput,
    SaleStatus,
    SellDto,
} from './types';
import {
    discountAmount,
    type Paginated,
    REVERSAL_STATUS,
    saleNetCash,
    OverrideAction,
} from '@grocery-pos/contracts';
import type { NameRef } from '../common/wire';
import {
    DISCOUNT_LIMITS,
    NUMERIC_LIMITS,
    REVERSED_SALE_STATUSES,
} from '../constants';
import { ProductService } from '../product/product.service';
import { runInTransaction } from '../common/utils/db';
import { InventoryService } from '../inventory-man/inventory/inventory.service';
import { AuthUser, Role } from '../auth/types';
import {
    ConflictError,
    ErrorCode,
    NotFoundError,
    ValidationError,
    ForbiddenError,
} from '../common/errors';
import { Settlement, settleTenders } from './tender';
import { isDuplicateKey, saleRequestHash } from './idempotency';
import { ShiftService } from '../shift/shift.service';
import { dateRangeFilter } from '../common/utils/timezone';
import { occurredSinceFilter, sellerReversalCutoff } from './reversal-window';
import { ManagerOverrideService } from '../auth/override/override.service';

/**
 * Sale fields a non-admin never reads: which shift paid a reversal back and
 * how much, and which manager approved the discount or reversal. The
 * cashier is blind to drawer figures until their own Z-read (issue #2), a
 * payout may have come out of another cashier's drawer, and approvers are
 * an ADMIN-only detail of Sale Details (#218).
 */
export const CASHIER_HIDDEN_SALE_FIELDS = {
    'reversal.payoutShift': 0,
    'reversal.payoutAmount': 0,
    'reversal.approvedBy': 0,
    'discount.approvedBy': 0,
} as const;

/** A copy of a discount or reversal without its approver (#218). */
export function withoutApprover<T extends { approvedBy?: unknown }>(
    part: T,
): Omit<T, 'approvedBy'> {
    const copy: Partial<T> = { ...part };
    delete copy.approvedBy;
    return copy as Omit<T, 'approvedBy'>;
}

/** A sale row's approver ids, as stored or as read back. */
type ApproverIds = {
    discount?: { approvedBy?: unknown } | null;
    reversal?: { approvedBy?: unknown } | null;
};

/** A sales filter, or null when the caller may read no sale at all. */
export type SaleScope = { cashier?: Types.ObjectId; shift?: Types.ObjectId };

/**
 * The sales a user may read (issue #13, narrowed by #2): an ADMIN reads every
 * sale; anyone else, including a manager who also sells, reads only the
 * sales they rang up in their current open shift (`openShift`). With no open
 * shift they read none (null).
 */
export function saleScope(
    user: AuthUser,
    openShift: Types.ObjectId | null,
): SaleScope | null {
    if (user.roles.includes(Role.Admin)) return {};
    if (!openShift) return null;
    return { cashier: new Types.ObjectId(user.userId), shift: openShift };
}

/**
 * The `GET /sales` filter: the caller's `scope` narrowed by the query's
 * `cashier` and `dateFrom`/`dateTo` (inclusive store-timezone days, the same
 * convention as restocks, adjustments and the dashboard).
 *
 * A filter can only narrow: a scope that already names a cashier (a
 * non-admin's own) combined with a different `cashier` matches nothing, so
 * this returns null and the caller lists no sales.
 */
export function salesListFilter(
    scope: SaleScope,
    dto: Pick<
        GetAllDto,
        | 'cashier'
        | 'shift'
        | 'dateFrom'
        | 'dateTo'
        | 'paymentType'
        | 'saleNumber'
    >,
    timeZone: string,
): Record<string, unknown> | null {
    const filter: Record<string, unknown> = { ...scope };

    if (dto.cashier) {
        const cashier = new Types.ObjectId(dto.cashier);
        if (scope.cashier && !scope.cashier.equals(cashier)) return null;
        filter.cashier = cashier;
    }

    if (dto.shift) {
        const shift = new Types.ObjectId(dto.shift);
        if (scope.shift && !scope.shift.equals(shift)) return null;
        filter.shift = shift;
    }

    if (dto.paymentType) filter.paymentType = dto.paymentType;
    if (dto.saleNumber?.length === 24)
        filter._id = new Types.ObjectId(dto.saleNumber);
    const and: Record<string, unknown>[] = [];
    if (dto.saleNumber && dto.saleNumber.length !== 24)
        // The server number (id suffix) or an offline summary's number (#416).
        and.push({
            $or: [
                {
                    $expr: {
                        $regexMatch: {
                            input: { $toString: '$_id' },
                            regex: `${dto.saleNumber}$`,
                        },
                    },
                },
                { offlineNumber: dto.saleNumber.toUpperCase() },
            ],
        });
    const createdAt = dateRangeFilter(dto.dateFrom, dto.dateTo, timeZone);
    if (createdAt)
        and.push({
            $or: [
                { soldAt: createdAt },
                { soldAt: { $exists: false }, createdAt },
            ],
        });
    if (and.length === 1) Object.assign(filter, and[0]);
    else if (and.length) filter.$and = and;

    return filter;
}

/** A verified offline cash sale, ready to store (#37). */
export interface OfflineSaleRecord {
    /** The lease's snapshot, never the store's current identity. */
    storeIdentity?: ReceiptStoreIdentity;
    cashier: Types.ObjectId;
    shift: Types.ObjectId;
    /** Centavos, from the signed prices. */
    amount: number;
    /** Centavos of cash; already checked to cover `amount`. */
    amountTendered: number;
    idempotencyKey: string;
    requestHash: string;
    /** When the cash was collected; `createdAt` stays the upload time. */
    soldAt: Date;
    stockShortfall: boolean;
    /** Only for an ADMIN reconciliation. */
    reconciliation?: {
        reconciledBy: Types.ObjectId;
        reconciliationReason: string;
        /** The shift had already closed. */
        lateOffline: boolean;
    };
}

export interface OfflineSaleLine {
    product: Types.ObjectId;
    quantity: number;
    unitPrice: number;
    unit: UnitOfMeasure;
    /** The signed catalogue's cost evidence; absent when unknown. */
    unitCost?: number;
}

@Injectable()
export class SalesService {
    constructor(
        @InjectConnection() private connection: Connection,
        @InjectModel(Sales.name) private model: Model<Sales>,
        @InjectModel(SalesDetails.name)
        private modelDetails: Model<SalesDetails>,
        private productService: ProductService,
        private inventoryService: InventoryService,
        private shiftService: ShiftService,
        private overrides: ManagerOverrideService,
        private audit: AuditService,
        @InjectSettings(SettingsService)
        private settings: SettingsService,
    ) {}

    /** `saleScope` for the caller, looking up their open shift if needed. */
    private async scopeFor(user: AuthUser): Promise<SaleScope | null> {
        if (user.roles.includes(Role.Admin)) return {};
        return saleScope(
            user,
            await this.shiftService.openShiftIdOf(user.userId),
        );
    }

    /**
     * A page of sales, newest first. An ADMIN sees every cashier's sales;
     * anyone else only the sales they rang up in their current open shift
     * (`saleScope`), and nothing without one. The `cashier` and date
     * filters narrow that scope (`salesListFilter`) and never widen it,
     * except a non-admin `saleNumber` lookup (#526): it searches every
     * cashier's sales in the reversal window, so `cashier` then names any
     * cashier.
     */
    async getAll(
        user: AuthUser,
        dto: GetAllDto,
    ): Promise<Paginated<SaleRowDoc>> {
        const { page, limit } = dto;

        const skip = (page - 1) * limit;
        const isAdmin = user.roles.includes(Role.Admin);
        // The `shift` filter is ADMIN only (#586, owner decision
        // 2026-12-02): from anyone else it returns nothing.
        if (!isAdmin && dto.shift) return { data: [], totalItems: 0 };
        const scope = await this.scopeFor(user);
        if (!scope) return { data: [], totalItems: 0 };

        const timeZone = await this.settings.timezone();
        // A cashier with an open shift may look up any cashier's sale by
        // its number to void or refund it (#526): only by number, only
        // within the reversal window, with the cashier projection.
        const lookup = !isAdmin && !!dto.saleNumber;
        const listed = salesListFilter(lookup ? {} : scope, dto, timeZone);
        if (!listed) return { data: [], totalItems: 0 };
        const filter = lookup
            ? {
                  $and: [
                      listed,
                      occurredSinceFilter(sellerReversalCutoff(timeZone)),
                  ],
              }
            : listed;

        const projection = isAdmin
            ? INTERNAL_SALE_FIELDS
            : { ...INTERNAL_SALE_FIELDS, ...CASHIER_HIDDEN_SALE_FIELDS };

        if (dto.category) {
            const [pageResult] = await this.model.aggregate<{
                data: SaleRowDoc[];
                total: { count: number }[];
            }>([
                { $match: filter },
                {
                    $lookup: {
                        from: 'salesdetails',
                        localField: '_id',
                        foreignField: 'sales',
                        as: 'categoryMatch',
                        pipeline: [
                            {
                                $lookup: {
                                    from: 'products',
                                    localField: 'product',
                                    foreignField: '_id',
                                    as: 'categoryProduct',
                                    pipeline: [
                                        {
                                            $match: {
                                                category: new Types.ObjectId(
                                                    dto.category,
                                                ),
                                            },
                                        },
                                        { $project: { _id: 1 } },
                                    ],
                                },
                            },
                            {
                                $match: {
                                    'categoryProduct.0': { $exists: true },
                                },
                            },
                            { $limit: 1 },
                            { $project: { _id: 1 } },
                        ],
                    },
                },
                { $match: { 'categoryMatch.0': { $exists: true } } },
                {
                    $facet: {
                        data: [
                            { $sort: { createdAt: -1, _id: -1 } },
                            { $skip: skip },
                            { $limit: limit },
                            {
                                $lookup: {
                                    from: 'users',
                                    localField: 'cashier',
                                    foreignField: '_id',
                                    as: 'cashier',
                                    pipeline: [{ $project: { name: 1 } }],
                                },
                            },
                            {
                                $set: {
                                    cashier: {
                                        $ifNull: [
                                            { $arrayElemAt: ['$cashier', 0] },
                                            null,
                                        ],
                                    },
                                },
                            },
                            { $project: { ...projection, categoryMatch: 0 } },
                        ],
                        total: [{ $count: 'count' }],
                    },
                },
            ]);
            const rows = pageResult?.data ?? [];
            if (isAdmin) await this.nameApprovers(rows);
            return {
                data: rows,
                totalItems: pageResult?.total[0]?.count ?? 0,
            };
        }

        const [data, totalItems] = await Promise.all([
            this.model
                .find(filter, projection)
                .sort({ createdAt: -1, _id: -1 })
                .skip(skip)
                .limit(limit)
                .populate<{ cashier: NameRef | null }>({
                    path: 'cashier',
                    select: 'name',
                })
                .lean<SaleRowDoc[]>(),

            // Exact, never estimatedDocumentCount: the total is shown to
            // the user and must match the pages (issue #16).
            this.model.countDocuments(filter),
        ]);
        if (isAdmin) await this.nameApprovers(data);

        return {
            data,
            totalItems,
        };
    }

    /**
     * Adds `approvedByName` beside each discount and reversal approver id,
     * for an ADMIN's Sale Details (#218): one read of the page's approvers.
     * A deleted approver keeps the id alone.
     */
    private async nameApprovers(rows: ApproverIds[]): Promise<void> {
        const refs = rows.flatMap((row) =>
            [row.discount, row.reversal].filter(
                (part): part is { approvedBy?: unknown } =>
                    !!part && part.approvedBy != null,
            ),
        );
        if (!refs.length) return;
        const ids = [...new Set(refs.map((ref) => String(ref.approvedBy)))];
        const users = await this.connection
            .collection<{ name?: string }>('users')
            .find(
                { _id: { $in: ids.map((id) => new Types.ObjectId(id)) } },
                { projection: { name: 1 } },
            )
            .toArray();
        const names = new Map(
            users.map((user) => [String(user._id), user.name]),
        );
        for (const ref of refs) {
            const name = names.get(String(ref.approvedBy));
            if (name) Object.assign(ref, { approvedByName: name });
        }
    }

    /**
     * The lines of one sale. A sale outside the caller's `saleScope`
     * (another cashier's, or their own from another shift, for a
     * non-admin) is a 404, exactly like a sale that does not exist, so its
     * existence is not leaked.
     */
    async getDetails(
        user: AuthUser,
        dto: GetDetailsDto,
    ): Promise<SaleLineDoc[]> {
        const { sales } = dto;

        const scope = await this.scopeFor(user);
        // A cashier with an open shift also reads any cashier's sale within
        // the reversal window, which a sale-number lookup finds (#526).
        const visible =
            scope &&
            ((await this.model.exists({ _id: sales, ...scope })) ||
                (!user.roles.includes(Role.Admin) &&
                    (await this.model.exists({
                        _id: sales,
                        ...occurredSinceFilter(
                            sellerReversalCutoff(
                                await this.settings.timezone(),
                            ),
                        ),
                    }))));
        if (!visible) {
            throw new NotFoundError(ErrorCode.NOT_FOUND, 'Sale not found', {
                sale: sales,
            });
        }

        return await this.modelDetails
            .find({ sales })
            .select(user.roles.includes(Role.Admin) ? '+unitCost' : '')
            .populate<{ product: NameRef | null }>({
                path: 'product',
                select: 'name',
            })
            .lean<SaleLineDoc[]>();
    }

    /**
     * Records a sale into the cashier's open shift, idempotently on
     * `dto.idempotencyKey`. With no open shift it is a 409 SHIFT_NOT_OPEN
     * and nothing is written (`ShiftService.chargeSale`).
     *
     * - A key that already recorded a sale returns that sale's receipt, built
     *   from what was stored, and changes nothing: no second sale, no second
     *   stock decrement. This is checked first, so replaying a GCash sale
     *   does not trip over its own reference number.
     * - A key that recorded a different request (see `saleRequestHash`) is
     *   a 409 SALE_IDEMPOTENCY_MISMATCH.
     * - Of concurrent requests with one key, the unique index lets exactly
     *   one sale commit. A loser (duplicate key, write conflict, or a stock
     *   or reference failure caused by the winner) looks the key up again and
     *   returns the winner's receipt; if the winner is not visible yet it
     *   gets a 409 SALE_IN_PROGRESS and should retry with the same key.
     * - A replay needs no open shift: it records nothing, so a retry that
     *   arrives after the shift closed still gets its receipt.
     */
    async sell(
        user: AuthUser,
        dto: SellDto,
        session?: ClientSession,
        approvalToken?: string,
        terminalId?: string,
    ): Promise<ReceiptDto> {
        const requestHash = saleRequestHash(user.userId, dto);

        const replay = await this.findReplay(
            user,
            dto.idempotencyKey,
            requestHash,
            session,
        );
        if (replay) return replay;

        try {
            return await this.recordSale(
                user,
                dto,
                requestHash,
                session,
                approvalToken,
                terminalId,
            );
        } catch (err) {
            // Inside a caller's transaction the committed state cannot be
            // read past it; the caller owns the retry.
            if (session) throw err;

            const committed = await this.findReplay(
                user,
                dto.idempotencyKey,
                requestHash,
            );
            if (committed) return committed;
            throw err;
        }
    }

    /**
     * The receipt of the sale already recorded under `idempotencyKey`, or
     * null if there is none. The request hash covers the cashier, so a
     * matching sale is always the requesting user's own.
     *
     * A key that recorded a different request is a 409 SALE_003:
     * - From the same cashier (the usual case: the response was lost and the
     *   cashier re-tendered differently), the details carry the stored
     *   sale's receipt, so the client can show it and credit the drawer from
     *   its original tenders instead of dead-ending or ringing it again.
     * - From another cashier, the details are empty: a key is a random UUID
     *   the client made, so this is misuse, and another cashier's receipt is
     *   not handed out.
     */
    private async findReplay(
        user: AuthUser,
        idempotencyKey: string,
        requestHash: string,
        session?: ClientSession,
    ): Promise<ReceiptDto | null> {
        const sale = await this.findByKey(idempotencyKey, session);

        if (!sale) return null;

        if (sale.requestHash !== requestHash) {
            // Unpopulated, so the cashier is the stored ObjectId.
            const ownSale =
                (sale.cashier as Types.ObjectId).toString() === user.userId;
            throw new ConflictError(
                ErrorCode.SALE_IDEMPOTENCY_MISMATCH,
                'This checkout was already recorded with a different payment',
                ownSale
                    ? {
                          sale: String(sale._id),
                          receipt: await this.receiptOf(sale, user, session),
                      }
                    : null,
            );
        }

        return this.receiptOf(sale, user, session);
    }

    /** The sale recorded under an idempotency key, online or offline. */
    async findByKey(idempotencyKey: string, session?: ClientSession) {
        return this.model
            .findOne({ idempotencyKey })
            .session(session ?? null)
            .lean();
    }

    async findRecorded(sale: Types.ObjectId) {
        return this.model.findById(sale).lean();
    }

    /**
     * Stores an offline cash sale in the caller's transaction and returns
     * its id. Unlike `createSale`, a key clash is not translated here: the
     * offline sync looks the key up again and answers with the winner.
     */
    async createOfflineSale(
        {
            storeIdentity,
            cashier,
            shift,
            amount,
            amountTendered,
            idempotencyKey,
            requestHash,
            soldAt,
            stockShortfall,
            reconciliation,
        }: OfflineSaleRecord,
        session: ClientSession,
    ): Promise<Types.ObjectId> {
        const paymentType = PaymentType.CASH;
        const [sale] = await this.model.create(
            [
                {
                    ...(storeIdentity ? { storeIdentity } : {}),
                    cashier,
                    shift,
                    amount,
                    paymentType,
                    ...settleTenders(
                        paymentType,
                        [{ type: TenderType.CASH, amount: amountTendered }],
                        amount,
                    ),
                    status: SaleStatus.COMPLETED,
                    idempotencyKey,
                    requestHash,
                    soldAt,
                    offline: true,
                    offlineNumber: offlineSaleNumber(idempotencyKey),
                    stockShortfall,
                    ...reconciliation,
                },
            ],
            { session },
        );
        return sale._id;
    }

    /** Stores an offline sale's lines, in the order they were rung. */
    async addOfflineLines(
        sale: Types.ObjectId,
        lines: OfflineSaleLine[],
        session: ClientSession,
    ): Promise<void> {
        await this.modelDetails.insertMany(
            lines.map(({ unitCost, product, quantity, unitPrice, unit }) => ({
                ...(unitCost !== undefined && { unitCost }),
                sales: sale,
                product,
                quantity,
                unitPrice,
                unit,
            })),
            { session },
        );
    }

    /** Rebuilds a stored sale's receipt, the same shape `POST /sales` returns. */
    async receiptOf(
        sale: Sales & { _id: Types.ObjectId },
        user: AuthUser,
        session?: ClientSession,
    ): Promise<ReceiptDto> {
        const lines = await this.modelDetails
            .find({ sales: sale._id })
            .populate<{ product: { name?: string } | null }>({
                path: 'product',
                select: 'name',
            })
            .sort({ _id: 1 })
            .session(session ?? null)
            .lean();

        const items = lines.map(({ product, quantity, unitPrice, unit }) => ({
            productName: product?.name ?? '',
            quantity,
            amount: quantityAmount(unitPrice, quantity, unit),
            ...(unit && { unit, unitPrice }),
        }));

        const discount: ReceiptDiscount | null = sale.discount
            ? {
                  type: sale.discount.type,
                  value: sale.discount.value,
                  reason: sale.discount.reason,
                  amount: sale.discount.amount,
              }
            : null;

        return this.makeReceipt({
            saleId: String(sale._id),
            storeIdentity: sale.storeIdentity,
            createdAt: sale.soldAt ?? sale.createdAt,
            status: sale.status ?? SaleStatus.COMPLETED,
            paymentType: sale.paymentType,
            referenceNumber: sale.referenceNumber ?? null,
            settlement: {
                tenders: (sale.tenders ?? []).map(({ type, amount }) => ({
                    type,
                    amount,
                })),
                amountTendered: sale.amountTendered ?? sale.amount,
                changeGiven: sale.changeGiven ?? 0,
            },
            itemsInfo: items,
            cashierName: user.username,
            subtotal: items.reduce((sum, item) => sum + item.amount, 0),
            discount,
            totalAmount: sale.amount,
        });
    }

    private async recordSale(
        user: AuthUser,
        dto: SellDto,
        requestHash: string,
        session?: ClientSession,
        approvalToken?: string,
        terminalId?: string,
    ): Promise<ReceiptDto> {
        const { paymentType, referenceNumber, idempotencyKey } = dto;

        const {
            fullSellDetails,
            subtotal,
            discount,
            totalAmount,
            settlement,
            saleId,
            createdAt,
            storeIdentity,
        } = await runInTransaction(
            async (session) => {
                // A deactivated cashier is refused even with a still
                // unexpired access token (#480).
                await this.overrides.assertActiveRequester(user, session);
                // First, so a cashier with no open shift is refused before
                // anything else is read or written.
                const shift = await this.shiftService.chargeSale(
                    user.userId,
                    terminalId,
                    session,
                );

                const storeIdentity = receiptStoreIdentity(
                    await this.settings.read(session),
                    terminalDisplay(
                        await this.shiftService.terminalOf(shift, session),
                    ),
                );
                const { subtotal, fullSellDetails } = await this.prepareSell(
                    dto,
                    session,
                );
                const { discount, totalAmount } = this.applyDiscount(
                    subtotal,
                    dto,
                );

                const approvedBy =
                    discount &&
                    this.overrides.requiresDiscountApproval(discount.amount)
                        ? await this.overrides.consume(
                              approvalToken,
                              user,
                              OverrideAction.DISCOUNT,
                              this.overrides.discountContext(
                                  user,
                                  dto,
                                  fullSellDetails.map((line) => ({
                                      product: String(line.product),
                                      quantity: line.quantity,
                                      unitPrice: line.unitPrice,
                                      unit: line.unit,
                                  })),
                              ),
                              session,
                          )
                        : user.userId;

                const settlement = settleTenders(
                    paymentType,
                    dto.tenders,
                    totalAmount,
                );

                const [created] = await this.createSale(
                    {
                        amount: totalAmount,
                        ...(storeIdentity && { storeIdentity }),
                        cashier: user.userId,
                        shift,
                        paymentType,
                        referenceNumber,
                        tenders: settlement.tenders,
                        amountTendered: settlement.amountTendered,
                        changeGiven: settlement.changeGiven,
                        status: SaleStatus.COMPLETED,
                        idempotencyKey,
                        requestHash,
                        // Every nonzero discount requires ADMIN approval (#34).
                        ...(discount && {
                            discount: {
                                ...discount,
                                approvedBy,
                            },
                        }),
                    },
                    session,
                );

                const allocations = await this.inventoryService.sell(
                    user.userId,
                    dto,
                    session,
                    {
                        type: StockMovementType.SALE,
                        refModel: StockMovementSource.SALE,
                        refId: String(created._id),
                        user: user.userId,
                        occurredAt: created.createdAt,
                    },
                );
                const inserts = fullSellDetails.map(
                    (
                        { product, quantity, unitPrice, unit, unitCost },
                        index,
                    ) => ({
                        insertOne: {
                            document: {
                                product,
                                quantity,
                                ...(allocations?.[index]?.length && {
                                    batchAllocations: allocations[index],
                                }),
                                unitPrice,
                                ...(unitCost !== undefined && { unitCost }),
                                ...(unit && { unit }),
                                sales: created._id,
                            },
                        },
                    }),
                );

                await this.modelDetails.bulkWrite(inserts, { session });
                if (discount)
                    await this.audit.record(
                        {
                            actor: user,
                            action: AuditAction.SALE_DISCOUNTED,
                            targetModel: 'Sales',
                            targetId: String(created._id),
                            approvedBy,
                            after: {
                                subtotal,
                                amount: discount.amount,
                                total: totalAmount,
                                type: discount.type,
                                value: discount.value,
                                reason: discount.reason,
                            },
                        },
                        session,
                    );

                return {
                    fullSellDetails,
                    subtotal,
                    discount,
                    totalAmount,
                    settlement,
                    saleId: String(created._id),
                    createdAt: created.createdAt,
                    storeIdentity,
                };
            },
            this.connection,
            session,
        );

        return this.makeReceipt({
            saleId,
            createdAt,
            storeIdentity,
            status: SaleStatus.COMPLETED,
            paymentType,
            referenceNumber: referenceNumber ?? null,
            settlement,
            itemsInfo: fullSellDetails,
            cashierName: user.username,
            subtotal,
            discount,
            totalAmount,
        });
    }

    /**
     * Inserts the sale, turning a unique-index clash into a 409. It has to
     * be caught here: inside the transaction the raw Mongo error would
     * otherwise surface as an opaque 500. `keyPattern` tells the two apart.
     *
     * A clash on the idempotency key means a concurrent request with the
     * same key committed first; `sell` then returns that sale instead.
     */
    private async createSale(
        doc: Record<string, unknown>,
        session: ClientSession,
    ) {
        try {
            return await this.model.create([doc], { session });
        } catch (err) {
            if (isDuplicateKey(err, 'idempotencyKey')) {
                throw new ConflictError(
                    ErrorCode.SALE_IN_PROGRESS,
                    'This sale is already being recorded. Retry in a moment.',
                    { idempotencyKey: doc.idempotencyKey },
                );
            }
            if (isDuplicateKey(err, 'referenceNumber')) {
                throw new ConflictError(
                    ErrorCode.SALE_DUPLICATE_REFERENCE,
                    'This GCash reference number was already used for another sale',
                    { referenceNumber: doc.referenceNumber },
                );
            }
            throw err;
        }
    }

    /**
     * Voids or refunds a whole sale: marks it, records who reversed it and
     * why, pays its net cash back out of a drawer, and puts every sold unit
     * back into inventory, all in one transaction. Void and refund differ
     * only in meaning (a mis-ring vs a customer return). Partial / per-line
     * refunds are not supported.
     *
     * The cash (cash tender less change) is paid out of the sale's own
     * shift while it is open, otherwise out of the open shift the ADMIN
     * names in `payoutShiftId` (see `ShiftService.payOutReversal`). A
     * refusal there rolls the whole reversal back: no status change, no
     * stock returned.
     */
    async reverse(
        user: AuthUser,
        saleId: string,
        { type, reason, payoutShiftId }: ReverseSaleInput,
        session?: ClientSession,
        approvalToken?: string,
        terminalId?: string,
    ) {
        return runInTransaction(
            async (session) => {
                const visibleSale = await this.overrides.visibleReversalSale(
                    user,
                    saleId,
                    session,
                );
                if (!user.roles.includes(Role.Admin) && payoutShiftId) {
                    throw new ForbiddenError(
                        ErrorCode.FORBIDDEN,
                        'A cashier pays only from their own open shift',
                    );
                }
                const action =
                    type === ReversalType.VOID
                        ? OverrideAction.VOID
                        : OverrideAction.REFUND;
                const { approvedBy, approvedByName } =
                    await this.overrides.consumeApproval(
                        approvalToken,
                        user,
                        action,
                        this.overrides.reversalContext(
                            action,
                            visibleSale,
                            reason,
                            payoutShiftId,
                        ),
                        session,
                    );
                // The status filter makes the reversal a single atomic claim:
                // of two concurrent voids, only one can match.
                const sale = await this.model
                    .findOneAndUpdate(
                        {
                            _id: saleId,
                            status: { $nin: [...REVERSED_SALE_STATUSES] },
                        },
                        {
                            $set: {
                                status: REVERSAL_STATUS[type],
                                reversal: {
                                    type,
                                    reason,
                                    approvedBy: new Types.ObjectId(approvedBy),
                                    at: new Date(),
                                },
                            },
                        },
                        {
                            session,
                            returnDocument: 'after',
                            runValidators: true,
                            // The response is the sale, less its internals.
                            projection: INTERNAL_SALE_FIELDS,
                        },
                    )
                    .lean<SaleDoc>();

                if (!sale) {
                    const existing = await this.model
                        .findById(saleId, { status: 1 })
                        .session(session)
                        .lean();

                    if (!existing) {
                        throw new NotFoundError(
                            ErrorCode.NOT_FOUND,
                            'Sale not found',
                            { sale: saleId },
                        );
                    }

                    throw new ConflictError(
                        ErrorCode.SALE_NOT_REVERSIBLE,
                        'Only a completed sale can be voided or refunded',
                        { sale: saleId, status: existing.status },
                    );
                }

                const payoutAmount = saleNetCash(sale);
                const payoutShift = await this.shiftService.payOutReversal(
                    {
                        saleId: String(sale._id),
                        saleShift: sale.shift ?? null,
                        amount: payoutAmount,
                        payoutShiftId,
                        type,
                        reason,
                        admin: user,
                        approvedBy,
                        approvedByName,
                        ...(user.roles.includes(Role.Admin)
                            ? {}
                            : { cashierTerminal: { id: terminalId } }),
                    },
                    session,
                );

                if (payoutShift) {
                    await this.model.updateOne(
                        { _id: sale._id },
                        {
                            $set: {
                                'reversal.payoutShift': payoutShift,
                                'reversal.payoutAmount': payoutAmount,
                            },
                        },
                        { session },
                    );
                }

                const lines = await this.modelDetails
                    .find(
                        { sales: saleId },
                        { product: 1, quantity: 1, batchAllocations: 1 },
                    )
                    .session(session)
                    .lean();

                await this.inventoryService.returnStock(
                    user.userId,
                    lines.map(({ product, quantity, batchAllocations }) => ({
                        product: product as Types.ObjectId,
                        quantity,
                        batchAllocations,
                    })),
                    session,
                    {
                        type:
                            type === ReversalType.VOID
                                ? StockMovementType.VOID
                                : StockMovementType.REFUND,
                        refModel: StockMovementSource.SALE,
                        refId: saleId,
                        user: user.userId,
                        occurredAt: sale.reversal?.at,
                    },
                );

                await this.audit.record(
                    {
                        actor: user,
                        action:
                            type === ReversalType.VOID
                                ? AuditAction.SALE_VOIDED
                                : AuditAction.SALE_REFUNDED,
                        targetModel: 'Sales',
                        targetId: saleId,
                        approvedBy,
                        before: { status: visibleSale.status },
                        after: {
                            status: sale.status,
                            amount: sale.amount,
                            reason,
                            payoutShift: payoutShift
                                ? String(payoutShift)
                                : null,
                        },
                    },
                    session,
                );
                if (!user.roles.includes(Role.Admin)) {
                    // Approvers are ADMIN-only (#218), as are payouts.
                    return {
                        ...sale,
                        reversal: withoutApprover(sale.reversal!),
                        ...(sale.discount && {
                            discount: withoutApprover(sale.discount),
                        }),
                    };
                }
                return {
                    ...sale,
                    reversal: {
                        ...sale.reversal!,
                        ...(payoutShift && { payoutShift, payoutAmount }),
                    },
                };
            },
            this.connection,
            session,
        );
    }

    /**
     * Applies the requested whole-sale discount to the server-priced
     * subtotal. The client never sends an amount: it sends the type, value
     * and reason, and the server derives the centavos taken off.
     */
    private applyDiscount(
        subtotal: number,
        dto: SellDto,
    ): { discount: ReceiptDiscount | null; totalAmount: number } {
        const requested = dto.discount;

        if (!requested) {
            return { discount: null, totalAmount: subtotal };
        }

        if (
            requested.type === DiscountType.FIXED &&
            requested.value > subtotal
        ) {
            throw new ValidationError(
                ErrorCode.VALIDATION_INVALID_INPUT,
                'Discount exceeds the sale subtotal',
                { subtotal, discount: requested.value },
            );
        }

        const amount = discountAmount(subtotal, requested);
        const totalAmount = subtotal - amount;

        if (amount < DISCOUNT_LIMITS.AMOUNT_MIN) {
            throw new ValidationError(
                ErrorCode.VALIDATION_INVALID_INPUT,
                'Discount rounds to nothing',
                { subtotal, discount: amount },
            );
        }

        // Also catches a malformed discount that slipped past validation and
        // produced NaN, so it is a 400 here rather than a schema 500.
        if (
            !Number.isInteger(totalAmount) ||
            totalAmount < NUMERIC_LIMITS.AMOUNT_MIN
        ) {
            throw new ValidationError(
                ErrorCode.VALIDATION_INVALID_INPUT,
                'Discount leaves nothing to charge',
                { subtotal, discount: amount },
            );
        }

        return {
            discount: {
                type: requested.type,
                value: requested.value,
                reason: requested.reason,
                amount,
            },
            totalAmount,
        };
    }

    private makeReceipt({
        storeIdentity,
        saleId,
        createdAt,
        status,
        paymentType,
        referenceNumber,
        settlement,
        itemsInfo,
        cashierName,
        subtotal,
        discount,
        totalAmount,
    }: {
        storeIdentity?: ReceiptStoreIdentity;
        saleId: string;
        createdAt: Date;
        status: SaleStatus;
        paymentType: ReceiptDto['paymentType'];
        referenceNumber: string | null;
        settlement: Settlement;
        itemsInfo: ReceiptFields[];
        cashierName: string;
        subtotal: number;
        discount: ReceiptDiscount | null;
        totalAmount: number;
    }): ReceiptDto {
        const items: ReceiptFields[] = itemsInfo.map(
            ({ productName, quantity, amount, unit, unitPrice }) => ({
                productName,
                quantity,
                amount,
                ...(unit && { unit, unitPrice }),
            }),
        );

        return {
            _id: saleId,
            ...(storeIdentity && { storeIdentity }),
            createdAt,
            status,
            paymentType,
            referenceNumber,
            tenders: settlement.tenders,
            amountTendered: settlement.amountTendered,
            changeGiven: settlement.changeGiven,
            cashierName,
            items,
            subtotal,
            discount,
            totalAmount,
        };
    }

    private async prepareSell(dto: SellDto, session?: ClientSession) {
        const { sellDetails } = dto;

        const productsMap = await this.productService.getMany(
            sellDetails.map((detail) => detail.product),
            session,
        );
        let subtotal = 0;

        const unknownProducts: string[] = [];

        const fullSellDetails = [];

        for (const { product, quantity } of sellDetails) {
            const productDetails = productsMap.get(product.toString());

            if (!productDetails) {
                unknownProducts.push(product.toString());
                continue;
            }

            if (productDetails.isActive === false)
                throw new ValidationError(
                    ErrorCode.VALIDATION_INVALID_INPUT,
                    'Product discontinued',
                );
            // Integer centavos throughout, so the subtotal is exact.
            const unitPrice = productDetails.price;
            const productName = productDetails.name;

            const unit = productDetails.unit;
            if (
                quantity >
                maxQuantityForAmount(
                    NUMERIC_LIMITS.AMOUNT_MAX - subtotal,
                    unitPrice,
                    unit,
                )
            )
                throw new ValidationError(
                    ErrorCode.VALIDATION_INVALID_INPUT,
                    'Sale exceeds the maximum amount',
                );
            const lineAmount = quantityAmount(unitPrice, quantity, unit);
            subtotal += lineAmount;

            const costBasis = receiptCost(productDetails.lastCost);
            fullSellDetails.push({
                product,
                productName,
                amount: lineAmount,
                ...(unit && { unit }),
                quantity,
                unitPrice,
                ...(costBasis !== undefined && {
                    unitCost: costBasis,
                }),
            });
        }

        if (unknownProducts.length > 0) {
            throw new ValidationError(
                ErrorCode.VALIDATION_INVALID_INPUT,
                'Unknown products',
                unknownProducts,
            );
        }

        return { subtotal, fullSellDetails };
    }
}
