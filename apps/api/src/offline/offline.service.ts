import { SettingsService } from '../settings/settings.service';
import { Inject as InjectSettings } from '@nestjs/common';
import { StockMovementService } from '../stock-movement/stock-movement.service';
import {
    StockMovementType,
    StockMovementSource,
    terminalDisplay,
} from '@grocery-pos/contracts';
import { receiptCost } from '../supplier/cost';
import { OfflineCost } from './offline-cost.schema';
import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { createHash } from 'node:crypto';
import {
    ErrorCode,
    NUMERIC_LIMITS,
    Role,
    ShiftStatus,
    UnitOfMeasure,
    receiptStoreIdentity,
    maxQuantityForAmount,
    quantityAmount,
    type AuthUser,
    type OfflineCatalogPage,
    type OfflineLeaseView,
    type OfflineProduct,
    type OfflineSaleRequest,
} from '@grocery-pos/contracts';
import { OfflineLease } from './offline-lease.schema';
import { Product, type ProductDoc } from '../product/product.schema';
import { ProductService } from '../product/product.service';
import { User } from '../user/user.schema';
import { Shift } from '../shift/shift.schema';
import { InventoryService } from '../inventory-man/inventory/inventory.service';
import { RefreshToken } from '../auth/refresh-token/refresh-token.schema';
import type { ReceiptDto } from '../sales/types/sales.dto';
import { SalesService } from '../sales/sales.service';
import {
    otherTerminal,
    ShiftService,
    terminalBinding,
    toCurrentView,
} from '../shift/shift.service';
import { requireTerminalId } from '../shift/terminal-id';
import {
    ConflictError,
    ForbiddenError,
    InternalError,
    ValidationError,
} from '../common/errors';
import { runInTransaction } from '../common/utils/db';
import { TypedConfigService } from '../common/typed-config/typed-config.service';
import {
    OfflineCatalogDto,
    OfflineLeaseDto,
    OfflineSaleDto,
    ReconcileOfflineSaleDto,
} from './offline.dto';

const AUDIENCE = 'grocery-pos-offline-price-v1';
type LeaseDoc = OfflineLease & { _id: Types.ObjectId };
interface PriceProof {
    purpose: 'offline-price-v1';
    costRef?: string;
    lease: string;
    cashier: string;
    shift: string;
    product: string;
    EAN: string;
    price: number;
    unit: UnitOfMeasure;
    iat: number;
    exp: number;
}
interface AttestedLine {
    product: string;
    quantity: number;
    attested: PriceProof;
}
/** An upload whose lease, signed prices and tender have been checked. */
interface VerifiedUpload {
    actor: AuthUser;
    dto: OfflineSaleDto | ReconcileOfflineSaleDto;
    /** An ADMIN reconciliation, not the cashier's own upload. */
    admin: boolean;
    lease: LeaseDoc;
    requestHash: string;
    soldAt: Date;
    lines: AttestedLine[];
    /** Centavos, from the signed prices. */
    subtotal: number;
}
const invalid = () =>
    new ConflictError(
        ErrorCode.OFFLINE_INVALID,
        'Offline price or shift authorization is invalid. Keep the pending sale and ask an admin to review it.',
    );
const reconcile = () =>
    new ConflictError(
        ErrorCode.OFFLINE_RECONCILIATION_REQUIRED,
        'This collected cash sale needs admin reconciliation because its shift, session or cashier authorization changed. It remains saved on this terminal.',
    );
const canonicalId = (id: string) => new Types.ObjectId(id).toString();
export function offlineRequestHash(
    cashier: string,
    dto: OfflineSaleRequest,
): string {
    return createHash('sha256')
        .update(
            JSON.stringify({
                kind: 'offline-v1',
                cashier,
                lease: canonicalId(dto.lease),
                soldAt: new Date(dto.soldAt).toISOString(),
                amountTendered: dto.amountTendered,
                lines: dto.lines
                    .map((l) => ({
                        product: canonicalId(l.product),
                        quantity: l.quantity,
                        proof: l.proof,
                    }))
                    .sort((a, b) => a.product.localeCompare(b.product)),
            }),
        )
        .digest('hex');
}
@Injectable()
export class OfflineService {
    constructor(
        @InjectConnection() private connection: Connection,
        @InjectModel(OfflineLease.name) private leases: Model<OfflineLease>,
        @InjectModel(Product.name) private products: Model<Product>,
        @InjectModel(User.name) private users: Model<User>,
        @InjectModel(Shift.name) private shifts: Model<Shift>,
        @InjectModel(RefreshToken.name) private sessions: Model<RefreshToken>,
        private sales: SalesService,
        private shiftService: ShiftService,
        private productService: ProductService,
        private inventory: InventoryService,
        private jwt: JwtService,
        private config: TypedConfigService,
        @InjectModel(OfflineCost.name) private costQuotes: Model<OfflineCost>,
        private ledger: StockMovementService,
        @InjectSettings(SettingsService)
        private settings: SettingsService,
    ) {}

    private async currentSession(actor: AuthUser, session?: ClientSession) {
        if (!actor.sid || !Types.ObjectId.isValid(actor.sid)) return null;
        return this.sessions
            .findOne({
                user: actor.userId,
                family: actor.sid,
                expiry: { $gt: new Date() },
            })
            .session(session ?? null)
            .lean();
    }
    private async seller(actor: AuthUser, session?: ClientSession) {
        const user = await this.users
            .findOne({ _id: actor.userId, isActive: true, roles: Role.Seller })
            .select('+overridePinVersion')
            .session(session ?? null)
            .lean();
        if (!user) throw reconcile();
        return user;
    }
    async lease(
        actor: AuthUser,
        dto: OfflineLeaseDto,
        terminalId?: string,
    ): Promise<OfflineLeaseView> {
        const terminal = terminalBinding(requireTerminalId(terminalId));
        return runInTransaction(async (session) => {
            const store = await this.settings.lockContext(session);
            const user = await this.seller(actor, session);
            const auth = await this.currentSession(actor, session);
            if (!auth) throw reconcile();
            // A write serializes issuance against normal and forced close.
            const shift = await this.shifts
                .findOneAndUpdate(
                    {
                        cashier: actor.userId,
                        status: ShiftStatus.OPEN,
                        ...terminal.filter,
                    },
                    {
                        $inc: { offlineLeaseLock: 1 },
                        $set: terminal.set,
                    },
                    { returnDocument: 'after', session },
                )
                .lean();
            if (!shift) {
                // New offline cash only from the shift's own terminal (#509).
                const open = await this.shifts
                    .findOne(
                        { cashier: actor.userId, status: ShiftStatus.OPEN },
                        { terminal: 1 },
                    )
                    .session(session)
                    .lean();
                if (open) throw otherTerminal(open.terminal);
                throw reconcile();
            }
            const filter = {
                cashier: user._id,
                shift: shift._id,
                sid: actor.sid!,
                terminalId: dto.terminalId,
                active: true,
            };
            await this.leases.updateMany(
                {
                    cashier: user._id,
                    shift: shift._id,
                    terminalId: dto.terminalId,
                    sid: { $ne: actor.sid },
                    active: true,
                },
                { $set: { active: false } },
                { session },
            );
            const existing = await this.leases
                .findOne(filter)
                .session(session)
                .lean<LeaseDoc>();
            const terminalLabel = dto.terminalLabel;
            // A request without a label clears a stored one, so a label
            // removed on the device is no longer shown (#454).
            if (existing && existing.terminalLabel !== terminalLabel)
                await this.leases.updateOne(
                    { _id: existing._id },
                    terminalLabel
                        ? { $set: { terminalLabel } }
                        : { $unset: { terminalLabel: 1 } },
                    { session },
                );
            const doc =
                existing ??
                (
                    await this.leases.create(
                        [
                            {
                                ...filter,
                                ...(terminalLabel ? { terminalLabel } : {}),
                                issuedAt: new Date(),
                                expiresAt: auth.expiry,
                                securityVersion: user.overridePinVersion,
                                storeIdentity: receiptStoreIdentity(
                                    store,
                                    terminalDisplay(shift.terminal),
                                ),
                            },
                        ],
                        { session },
                    )
                )[0];
            if (doc.expiresAt.getTime() <= Date.now()) throw reconcile();
            return {
                ...(doc.storeIdentity
                    ? { storeIdentity: doc.storeIdentity }
                    : {}),
                _id: String(doc._id),
                cashier: actor.userId,
                cashierName: user.name,
                issuedAt: doc.issuedAt.toISOString(),
                expiresAt: doc.expiresAt.toISOString(),
                shift: toCurrentView(shift, terminalId),
                serverTime: Date.now(),
            };
        }, this.connection);
    }
    async catalog(
        actor: AuthUser,
        dto: OfflineCatalogDto,
    ): Promise<OfflineCatalogPage> {
        const user = await this.seller(actor);
        const lease = await this.leases
            .findOne({
                _id: dto.lease,
                cashier: actor.userId,
                sid: actor.sid,
                active: true,
                expiresAt: { $gt: new Date() },
            })
            .lean<LeaseDoc>();
        if (
            !lease ||
            lease.securityVersion !== user.overridePinVersion ||
            !(await this.currentSession(actor))
        )
            throw reconcile();
        const shift = await this.shifts.exists({
            _id: lease.shift,
            status: ShiftStatus.OPEN,
        });
        if (!shift) throw reconcile();
        let cursor: { at: Date; id: Types.ObjectId } | undefined;
        if (dto.after) {
            const [at, id] = dto.after.split('|');
            if (
                !at ||
                !id ||
                !Number.isFinite(Date.parse(at)) ||
                !Types.ObjectId.isValid(id)
            )
                throw invalid();
            cursor = { at: new Date(at), id: new Types.ObjectId(id) };
        }
        const limit = dto.limit ?? 100;
        const rows = await this.products
            .find(
                cursor
                    ? {
                          $or: [
                              { updatedAt: { $gt: cursor.at } },
                              { updatedAt: cursor.at, _id: { $gt: cursor.id } },
                          ],
                      }
                    : {},
            )
            .select('+lastCost')
            .sort({ updatedAt: 1, _id: 1 })
            .limit(limit)
            .lean<ProductDoc[]>();
        const products: OfflineProduct[] = [];
        for (const product of rows) {
            if (
                !Number.isSafeInteger(product.price) ||
                product.price < 1 ||
                product.price > NUMERIC_LIMITS.AMOUNT_MAX
            )
                throw new InternalError('Invalid cached product price');
            const unit = product.unit ?? UnitOfMeasure.PIECE;
            const costBasis = receiptCost(product.lastCost);
            // Store the confidential procurement basis only on the server.
            const costQuote =
                product.isActive === false || product.tracksExpiry === true
                    ? undefined
                    : await this.costQuotes.create({
                          lease: lease._id,
                          product: product._id,
                          unit,
                          ...(costBasis !== undefined && {
                              unitCost: costBasis,
                          }),
                      });
            const proof =
                product.isActive === false || product.tracksExpiry === true
                    ? ''
                    : this.jwt.sign(
                          {
                              purpose: 'offline-price-v1',
                              costRef: String(costQuote!._id),
                              lease: String(lease._id),
                              cashier: actor.userId,
                              shift: String(lease.shift),
                              product: String(product._id),
                              EAN: product.EAN,
                              price: product.price,
                              unit,
                              // JWT NumericDate has whole-second precision. Round
                              // the absolute deadline up; sync still enforces the
                              // exact, exclusive millisecond lease deadline.
                              exp: Math.ceil(lease.expiresAt.getTime() / 1000),
                          },
                          {
                              secret: this.config.get('JWT_SECRET'),
                              audience: AUDIENCE,
                          },
                      );
            products.push({
                ...((product.isActive === false ||
                    product.tracksExpiry === true) && { isActive: false }),
                _id: String(product._id),
                EAN: product.EAN,
                name: product.name,
                price: product.price,
                unit,
                updatedAt: product.updatedAt.toISOString(),
                proof,
            });
        }
        const last = rows[rows.length - 1];
        return {
            products,
            next:
                rows.length === limit && last
                    ? `${last.updatedAt.toISOString()}|${String(last._id)}`
                    : null,
            serverTime: Date.now(),
        };
    }
    async release(
        actor: AuthUser,
        id: string,
        dto: OfflineLeaseDto,
    ): Promise<void> {
        await runInTransaction(async (session) => {
            await this.seller(actor, session);
            if (!(await this.currentSession(actor, session))) throw reconcile();
            const lease = await this.leases
                .findOne({
                    _id: id,
                    cashier: actor.userId,
                    terminalId: dto.terminalId,
                })
                .session(session)
                .lean();
            if (!lease) throw invalid();
            // This write conflicts with a simultaneous sync/issue/close.
            await this.shifts.updateOne(
                { _id: lease.shift },
                { $inc: { offlineLeaseLock: 1 } },
                { session },
            );
            await this.leases.updateOne(
                { _id: id },
                { $set: { active: false }, $inc: { syncLock: 1 } },
                { session },
            );
        }, this.connection);
    }
    private proof(
        token: string,
        lease: LeaseDoc,
        product: string,
        soldAt: Date,
    ): PriceProof {
        let p: PriceProof;
        try {
            p = this.jwt.verify<PriceProof>(token, {
                secret: this.config.get('JWT_SECRET'),
                audience: AUDIENCE,
                algorithms: ['HS256'],
                ignoreExpiration: true,
            });
        } catch {
            throw invalid();
        }
        // An immutable historical proof may expire early because its issuer
        // used floor(iat) + max(1, floor(remaining lifetime)). Reconstruct the
        // earliest result within that signed iat second. A signing pause may
        // increase exp, so retain the historical upper cap (lease + 1000ms).
        // A shorter-lived proof is still valid before its own signed expiry;
        // only expired proofs need this compatibility check. New proofs use
        // the absolute ceiling. Every proof keeps the exact lease deadline.
        const deadline = lease.expiresAt.getTime();
        const issuedSecond = p.iat * 1000;
        const lastPossibleIssue = Math.min(issuedSecond + 999, deadline - 1);
        const legacyMin =
            p.iat +
            Math.max(1, Math.floor((deadline - lastPossibleIssue) / 1000));
        const legacyMax = Math.floor(deadline / 1000) + 1;
        const matchesExpiry =
            p.exp <= legacyMax &&
            (soldAt.getTime() <= p.exp * 1000 ||
                (issuedSecond < deadline && p.exp >= legacyMin));
        if (
            p.purpose !== 'offline-price-v1' ||
            p.lease !== String(lease._id) ||
            p.cashier !== String(lease.cashier) ||
            p.shift !== String(lease.shift) ||
            p.product !== canonicalId(product) ||
            !Object.values(UnitOfMeasure).includes(p.unit) ||
            !Number.isSafeInteger(p.price) ||
            p.price < 1 ||
            p.price > NUMERIC_LIMITS.AMOUNT_MAX ||
            !Number.isSafeInteger(p.iat) ||
            !Number.isSafeInteger(p.exp) ||
            soldAt.getTime() < p.iat * 1000 ||
            !matchesExpiry
        )
            throw invalid();
        return p;
    }
    /**
     * Records cash a terminal already collected offline (#37), exactly once
     * per `idempotencyKey`. This service decides what is accepted (lease,
     * signed prices, session, reconciliation); the owning services store it,
     * all in one transaction. `POST /sales` differs on purpose: server
     * prices, no oversell, and never a closed shift.
     */
    async sync(
        actor: AuthUser,
        dto: OfflineSaleDto | ReconcileOfflineSaleDto,
        admin = false,
    ): Promise<ReceiptDto> {
        const lease = await this.leases.findById(dto.lease).lean<LeaseDoc>();
        if (!lease || (!admin && String(lease.cashier) !== actor.userId))
            throw invalid();
        const requestHash = offlineRequestHash(String(lease.cashier), dto);
        const replay = () =>
            this.replay(actor, lease, dto.idempotencyKey, requestHash);
        const recorded = await replay();
        if (recorded) return recorded;
        const verified = this.verify(dto, lease);
        try {
            const saleId = await runInTransaction(
                (session) =>
                    this.record(
                        { actor, dto, admin, lease, requestHash, ...verified },
                        session,
                    ),
                this.connection,
            );
            const sale = await this.sales.findRecorded(saleId);
            if (!sale)
                throw new InternalError('Recorded offline sale not found');
            const seller = await this.sellerOf(actor, lease);
            return this.sales.receiptOf(sale, seller);
        } catch (error) {
            const committed = await replay();
            if (committed) return committed;
            throw error;
        }
    }
    /** The receipt already recorded under this key, or null. */
    private async replay(
        actor: AuthUser,
        lease: LeaseDoc,
        idempotencyKey: string,
        requestHash: string,
    ): Promise<ReceiptDto | null> {
        const found = await this.sales.findByKey(idempotencyKey);
        if (!found) return null;
        if (
            found.requestHash !== requestHash ||
            !(found.cashier instanceof Types.ObjectId) ||
            !found.cashier.equals(lease.cashier)
        )
            throw new ConflictError(
                ErrorCode.SALE_IDEMPOTENCY_MISMATCH,
                'This offline receipt key already belongs to another sale. Keep the pending entry for admin review.',
            );
        return this.sales.receiptOf(found, await this.sellerOf(actor, lease));
    }
    /** Whom the receipt names: the cashier who sold, whoever uploads. */
    private async sellerOf(
        actor: AuthUser,
        lease: LeaseDoc,
    ): Promise<AuthUser> {
        const cashier = await this.users.findById(lease.cashier).lean();
        return {
            ...actor,
            userId: String(lease.cashier),
            username: cashier?.name ?? 'Former cashier',
        };
    }
    /** Checks the upload against its lease and signed prices, without writes. */
    private verify(
        dto: OfflineSaleRequest,
        lease: LeaseDoc,
    ): Pick<VerifiedUpload, 'soldAt' | 'lines' | 'subtotal'> {
        const soldAt = new Date(dto.soldAt);
        if (
            !Number.isFinite(soldAt.getTime()) ||
            soldAt.getTime() < lease.issuedAt.getTime() - 1000 ||
            soldAt.getTime() >= lease.expiresAt.getTime() ||
            soldAt.getTime() > Date.now() + 120000
        )
            throw invalid();
        const lines = dto.lines.map((line) => ({
            product: canonicalId(line.product),
            quantity: line.quantity,
            attested: this.proof(line.proof, lease, line.product, soldAt),
        }));
        // A product may be on several lines: weighed items ring one line per
        // piece (#547). Stock is written line by line and the ledger nets.
        let subtotal = 0;
        for (const line of lines) {
            if (
                !Number.isSafeInteger(line.quantity) ||
                line.quantity < 1 ||
                line.quantity >
                    maxQuantityForAmount(
                        NUMERIC_LIMITS.AMOUNT_MAX - subtotal,
                        line.attested.price,
                        line.attested.unit,
                    )
            )
                throw invalid();
            subtotal += quantityAmount(
                line.attested.price,
                line.quantity,
                line.attested.unit,
            );
        }
        if (
            subtotal < 1 ||
            dto.amountTendered < subtotal ||
            dto.amountTendered > NUMERIC_LIMITS.AMOUNT_MAX
        )
            throw new ValidationError(
                ErrorCode.VALIDATION_INVALID_INPUT,
                'Offline cash tender does not cover the verified total',
            );
        return { soldAt, lines, subtotal };
    }
    /**
     * Writes one verified upload. The order matters: the user, lease and
     * shift writes come first, so a concurrent revocation, release or close
     * conflicts before any stock moves.
     */
    private async record(
        upload: VerifiedUpload,
        session: ClientSession,
    ): Promise<Types.ObjectId> {
        const { actor, dto, admin, lease, lines, soldAt } = upload;
        const { cashier, shift } = await this.authorize(upload, session);
        const open = shift.status === ShiftStatus.OPEN;
        // Locks an open shift against close. Closed shifts get no modified Z-read.
        if (open) {
            if (
                !(await this.shiftService.chargeOfflineSale(shift._id, session))
            )
                throw reconcile();
        } else if (admin)
            await this.shiftService.countLateOfflineSale(shift._id, session);
        const stockShortfall = await this.takeStock(
            lines,
            cashier._id,
            admin,
            session,
        );
        const sale = await this.sales.createOfflineSale(
            {
                storeIdentity: lease.storeIdentity,
                cashier: cashier._id,
                shift: shift._id,
                amount: upload.subtotal,
                amountTendered: dto.amountTendered,
                idempotencyKey: dto.idempotencyKey,
                requestHash: upload.requestHash,
                soldAt,
                stockShortfall,
                ...(admin && {
                    reconciliation: {
                        reconciledBy: new Types.ObjectId(actor.userId),
                        reconciliationReason: (dto as ReconcileOfflineSaleDto)
                            .reason,
                        lateOffline: !open,
                    },
                }),
            },
            session,
        );
        const costs = await this.attestedCosts(lines, lease, session);
        await this.sales.addOfflineLines(
            sale,
            lines.map(({ product, quantity, attested }, index) => ({
                product: new Types.ObjectId(product),
                quantity,
                unitPrice: attested.price,
                unit: attested.unit,
                unitCost: costs[index],
            })),
            session,
        );
        await this.ledger.record(
            lines.map((line) => ({
                product: line.product,
                quantity: -line.quantity,
            })),
            {
                type: StockMovementType.SALE,
                refModel: StockMovementSource.SALE,
                refId: String(sale),
                user: actor.userId,
                occurredAt: soldAt,
            },
            session,
        );
        return sale;
    }
    /**
     * Checks who may record this upload and locks the user and lease rows.
     * The cashier uploads only with everything the lease was issued for
     * still valid; otherwise an active ADMIN reconciles it with a reason.
     * The cashier's row is locked even when inactive, so checkout's
     * `assertActiveRequester` (which refuses such a cashier) doesn't fit.
     */
    private async authorize(
        { actor, dto, admin, lease }: VerifiedUpload,
        session: ClientSession,
    ) {
        const cashier = await this.users
            .findById(lease.cashier)
            .select('+overridePinVersion')
            .session(session)
            .lean();
        const shift = await this.shifts
            .findById(lease.shift)
            .session(session)
            .lean();
        if (
            !cashier ||
            !shift ||
            String(shift.cashier) !== String(lease.cashier)
        )
            throw invalid();
        if (admin) {
            const approver = await this.users
                .findOne({
                    _id: actor.userId,
                    isActive: true,
                    roles: Role.Admin,
                })
                .session(session)
                .lean();
            if (!approver || !('reason' in dto) || !dto.reason.trim())
                throw new ForbiddenError(
                    ErrorCode.FORBIDDEN,
                    'An active admin and a reconciliation reason are required',
                );
            await this.users.updateOne(
                { _id: actor.userId },
                { $inc: { overrideApprovalLock: 1 } },
                { session },
            );
        } else if (
            !cashier.isActive ||
            !cashier.roles.includes(Role.Seller) ||
            actor.sid !== lease.sid ||
            cashier.overridePinVersion !== lease.securityVersion ||
            shift.status !== ShiftStatus.OPEN ||
            !lease.active ||
            lease.expiresAt.getTime() <= Date.now() ||
            !(await this.currentSession(actor, session))
        )
            throw reconcile();
        await this.users.updateOne(
            { _id: cashier._id },
            { $inc: { overrideApprovalLock: 1 } },
            { session },
        );
        const currentLease = await this.leases.updateOne(
            { _id: lease._id, ...(admin ? {} : { active: true }) },
            { $inc: { syncLock: 1 } },
            { session },
        );
        if (currentLease.matchedCount !== 1) throw reconcile();
        return { cashier, shift };
    }
    /**
     * Takes each line out of stock in order, once its product still matches
     * the signed price. Returns whether any line found stock short.
     */
    private async takeStock(
        lines: AttestedLine[],
        cashier: Types.ObjectId,
        admin: boolean,
        session: ClientSession,
    ): Promise<boolean> {
        let shortfall = false;
        for (const { product: id, quantity, attested } of lines) {
            const product = await this.productService.lockForOfflineLine(
                id,
                session,
            );
            if (
                !product ||
                (product.unit ?? UnitOfMeasure.PIECE) !== attested.unit ||
                (!admin && product.EAN !== attested.EAN)
            )
                throw invalid();
            const tracksExpiry = Boolean(product.tracksExpiry);
            if (tracksExpiry && !admin) throw reconcile();
            const short = await this.inventory.takeOfflineLine(
                { product: id, quantity, tracksExpiry },
                cashier,
                session,
            );
            shortfall ||= short;
        }
        return shortfall;
    }
    /**
     * Each line's cost as it was when its price was signed, by line; never a
     * later receipt's. Undefined is unknown.
     */
    private async attestedCosts(
        lines: AttestedLine[],
        lease: LeaseDoc,
        session: ClientSession,
    ): Promise<(number | undefined)[]> {
        const costs: (number | undefined)[] = [];
        for (const { product, attested } of lines) {
            const ref = attested.costRef;
            // Existing queued receipts signed before cost tracking remain unknown.
            if (ref === undefined) {
                costs.push(undefined);
                continue;
            }
            if (!Types.ObjectId.isValid(ref)) throw invalid();
            const quote = await this.costQuotes
                .findOne({
                    _id: ref,
                    lease: lease._id,
                    product,
                    unit: attested.unit,
                })
                .session(session)
                .lean();
            if (!quote) throw invalid();
            costs.push(receiptCost(quote.unitCost));
        }
        return costs;
    }
}
