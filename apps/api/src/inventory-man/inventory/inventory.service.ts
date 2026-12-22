import {
    StockMovementService,
    type MovementContext,
} from '../../stock-movement/stock-movement.service';
import {
    reorderLevelExpression,
    reorderMatchStage,
    stockScaleExpression,
} from './reorder-query';
import { InventoryBatchService } from '../batch/batch.service';
import { UnitOfMeasure } from '@grocery-pos/contracts';
import type {
    BatchAllocation,
    InsufficientStockLine,
} from '@grocery-pos/contracts';
import { forwardRef, Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Inventory, type InventoryRowDoc } from './inventory.schema';
import type { Paginated } from '@grocery-pos/contracts';
import { ClientSession, Model, PipelineStage, Types } from 'mongoose';
import { RestockDto } from '../restock/types';
import { AdjustDto } from '../adjustment/types';
import { SellDto } from '../../sales/types';
import { ProductService } from '../../product/product.service';
import { productSearchFilter } from '../../product/product-search';
import { AuthUser } from '../../auth/types';
import { GetAllDto } from './types';
import {
    ErrorCode,
    InternalError,
    NotFoundError,
    ValidationError,
} from '../../common/errors';

/**
 * The aggregation behind `GET /inventories` (see InventoryService.getAll).
 * Exported so specs can pin its shape; its behaviour needs a real MongoDB.
 */
export function inventoryListPipeline(dto: GetAllDto): PipelineStage[] {
    const { page, limit, maxStock, name, EAN } = dto;
    const productFilter = productSearchFilter({ name, EAN }, 'product.');

    return [
        ...(maxStock === 0 ? [{ $match: { stock: { $lte: 0 } } }] : []),
        {
            $lookup: {
                from: 'products',
                pipeline: [
                    {
                        $project: {
                            saleVersion: 0,
                            priceHistory: 0,
                            lastCost: 0,
                            costUpdatedAt: 0,
                        },
                    },
                ],
                localField: 'product',
                foreignField: '_id',
                as: 'product',
            },
        },
        // No preserveNullAndEmptyArrays: an orphan row (its product gone)
        // is dropped here, before both the count and the page.
        { $unwind: '$product' },
        // Archived products are hidden unless asked for (#445).
        ...(dto.status === 'all'
            ? []
            : [
                  {
                      $match: {
                          'product.isActive':
                              dto.status === 'archived'
                                  ? false
                                  : { $ne: false },
                      },
                  },
              ]),
        // The Catalogue's category filter (#581), on the joined product.
        ...(dto.category
            ? [
                  {
                      $match: {
                          'product.category': new Types.ObjectId(dto.category),
                      },
                  },
              ]
            : []),
        ...(dto.outOfStock
            ? [
                  {
                      $match: {
                          'product.isActive': { $ne: false },
                          stock: { $lte: 0 },
                      },
                  },
              ]
            : []),
        ...(dto.lowStock ? [reorderMatchStage()] : []),
        ...(dto.lowStock || dto.outOfStock
            ? [
                  {
                      $addFields: {
                          __reorderSeverity: {
                              $divide: [
                                  {
                                      $subtract: [
                                          {
                                              $toDecimal:
                                                  reorderLevelExpression(),
                                          },
                                          { $toDecimal: '$stock' },
                                      ],
                                  },
                                  stockScaleExpression(),
                              ],
                          },
                      },
                  },
              ]
            : []),
        ...(maxStock !== undefined && maxStock !== null && maxStock !== 0
            ? [
                  {
                      $match: {
                          $expr: {
                              $lte: [
                                  '$stock',
                                  {
                                      $multiply: [
                                          maxStock,
                                          {
                                              $cond: [
                                                  {
                                                      $in: [
                                                          '$product.unit',
                                                          ['KG', 'L'],
                                                      ],
                                                  },
                                                  1000,
                                                  1,
                                              ],
                                          },
                                      ],
                                  },
                              ],
                          },
                      },
                  },
              ]
            : []),
        ...(Object.keys(productFilter).length > 0
            ? [{ $match: productFilter }]
            : []),
        {
            $facet: {
                metadata: [{ $count: 'total' }],
                data: [
                    {
                        $sort:
                            dto.lowStock || dto.outOfStock
                                ? {
                                      __reorderSeverity: -1,
                                      'product.name': 1,
                                      _id: 1,
                                  }
                                : { 'product.name': 1, _id: 1 },
                    },
                    { $project: { offlineShortfall: 0, __reorderSeverity: 0 } },
                    { $skip: (page - 1) * limit },
                    { $limit: limit },
                ],
            },
        },
    ];
}

@Injectable()
export class InventoryService {
    constructor(
        @InjectModel(Inventory.name) private model: Model<Inventory>,
        @Inject(forwardRef(() => ProductService))
        private productService: ProductService,
        private batches: InventoryBatchService,
        private ledger: StockMovementService,
    ) {}

    /**
     * The inventory list, one page sorted by product name (then row id),
     * with `totalItems` counted over exactly the rows that can appear.
     *
     * One pipeline over inventory rows joined to their product:
     * - `maxStock` (0 included: "out of stock") keeps rows at or below it;
     * - `name` matches anywhere in the name, `EAN` as a barcode prefix,
     *   the same search as the product list (`productSearchFilter`);
     * - the inner `$unwind` drops orphans (rows whose product is gone), and
     *   a product with no inventory row never appears, so the `$facet` count
     *   and the page agree (issue #14).
     */
    async recordMovements(
        entries: { product: string; quantity: number }[],
        context: MovementContext,
        session: ClientSession,
    ): Promise<void> {
        await this.ledger.record(entries, context, session);
    }

    async assertTrackingChange(
        product: string,
        session: ClientSession,
    ): Promise<void> {
        const inventory = await this.model
            .findOne({ product })
            .session(session)
            .lean();
        if (inventory && inventory.stock !== 0)
            throw new ValidationError(
                ErrorCode.VALIDATION_INVALID_INPUT,
                'Expiry tracking can change only when stock is zero',
            );
        await this.batches.assertCanChangeTracking(
            new Types.ObjectId(product),
            session,
        );
    }

    async getAll(dto: GetAllDto): Promise<Paginated<InventoryRowDoc>> {
        const [result] = await this.model.aggregate<{
            data: InventoryRowDoc[];
            metadata: { total: number }[];
        }>(inventoryListPipeline(dto));

        return {
            data: result?.data ?? [],
            totalItems: result?.metadata[0]?.total ?? 0,
        };
    }

    /**
     * Applies a restock's stock increments. Each line names an existing
     * `product` or a `newProduct` to create (exactly one; RestockFields).
     * An existing product that does not exist is a 404 PRODUCT_NOT_FOUND
     * before anything is written, so a bogus or deleted id can never
     * upsert an orphan inventory row. Must run inside the restock's
     * transaction: the check reads through `session`.
     */
    async restock(user: AuthUser, dto: RestockDto, session: ClientSession) {
        const { restockDetails } = dto;
        const updatedBy = new Types.ObjectId(user.userId);

        const existingIds = restockDetails.flatMap((details) =>
            details.product ? [details.product] : [],
        );
        const found = await this.productService.getMany(existingIds, session);
        const unknown = restockDetails
            .map((details, index) => ({ index, product: details.product }))
            .filter(
                (line): line is { index: number; product: string } =>
                    !!line.product &&
                    // getMany keys by the canonical (lowercase) hex id.
                    !found.has(new Types.ObjectId(line.product).toString()),
            );
        if (unknown.length > 0) {
            throw new NotFoundError(
                ErrorCode.PRODUCT_NOT_FOUND,
                'One or more products do not exist',
                unknown,
            );
        }

        const newProducts = restockDetails.flatMap((details) =>
            details.newProduct ? [details.newProduct] : [],
        );
        // Ids come back in the order given; createMany never writes the
        // generated EANs into the DTO, so ids are matched by position.
        const newIds = await this.productService.createMany(
            newProducts,
            session,
        );
        if (newIds.length !== newProducts.length) {
            throw new InternalError('Restock did not create every product', {
                expected: newProducts.length,
                created: newIds.length,
            });
        }

        let nextNew = 0;
        const updatedRestockDetails = restockDetails.map((details) => {
            const product = details.newProduct
                ? newIds[nextNew++]
                : new Types.ObjectId(details.product);
            // MongoDB accepts either hex case, but getMany keys by the
            // canonical ObjectId. A missing lookup must not price a measured
            // product as legacy PIECE stock.
            const existing = details.newProduct
                ? undefined
                : found.get(product.toString());
            if (!details.newProduct && !existing) {
                throw new InternalError('Restock product lookup was lost');
            }
            const unit = details.newProduct?.unit ?? existing?.unit;
            return {
                product,
                quantity: details.quantity,
                updatedBy,
                unitCost: details.unitCost,
                ...(unit && { unit }),
            };
        });

        const updates = updatedRestockDetails.map(({ product, quantity }) => ({
            updateOne: {
                filter: {
                    product,
                    stock: { $lte: Number.MAX_SAFE_INTEGER - quantity },
                },
                update: {
                    $inc: { stock: quantity },
                    $set: { updatedBy },
                    $setOnInsert: { product },
                },
                upsert: true,
            },
        }));

        const result = await this.model.bulkWrite(updates, { session });

        // Every op upserts, so each one either matches an existing row or
        // inserts a new one. Anything short of that means a write was lost.
        if (result.matchedCount + result.upsertedCount !== updates.length) {
            throw new InternalError(
                'Restock was not applied to every product',
                {
                    expected: updates.length,
                    matched: result.matchedCount,
                    upserted: result.upsertedCount,
                },
            );
        }

        return updatedRestockDetails;
    }

    /**
     * Applies an adjustment. Rejects with 404 if any product has no inventory
     * row and with 400 if any product's net change would drive stock negative.
     * Must run inside a transaction: on a 400, ops before the failing one have
     * already applied and are undone only when the transaction aborts.
     */
    async adjust(
        userId: string,
        dto: AdjustDto,
        session: ClientSession,
        movement?: MovementContext,
    ): Promise<void> {
        await this.productService.getMany(
            dto.adjustDetails.map((line) => line.product),
            session,
        );
        await this.applyChanges(
            dto.adjustDetails.map(({ product, change }) => [product, change]),
            userId,
            session,
        );
        await this.batches.adjust(dto.adjustDetails, session);
        if (movement)
            await this.recordMovements(
                dto.adjustDetails.map((line) => ({
                    product: line.product,
                    quantity: line.change,
                })),
                movement,
                session,
            );
    }

    /**
     * Puts sold stock back, e.g. when a sale is voided or refunded: one
     * positive increment per product, through the same path as adjust().
     * Rejects with 404 if a product no longer has an inventory row.
     * `userId` is whoever reversed the sale: the row's `updatedBy`.
     */
    async returnStock(
        userId: string,
        lines: {
            product: { toString(): string };
            quantity: number;
            batchAllocations?: BatchAllocation[];
        }[],
        session: ClientSession,
        movement?: MovementContext,
    ): Promise<void> {
        await this.applyChanges(
            lines.map(({ product, quantity }) => [product, quantity]),
            userId,
            session,
        );
        for (const line of lines)
            await this.batches.restore(
                new Types.ObjectId(line.product.toString()),
                line.quantity,
                line.batchAllocations,
                session,
            );
        for (const product of new Set(
            lines.map((line) => line.product.toString()),
        )) {
            const found = await this.productService.getMany([product], session);
            if (found.get(product)?.tracksExpiry)
                await this.batches.assertInvariant(
                    new Types.ObjectId(product),
                    session,
                );
        }
        if (movement)
            await this.recordMovements(
                lines.map((line) => ({
                    product: line.product.toString(),
                    quantity: line.quantity,
                })),
                movement,
                session,
            );
    }

    private async applyChanges(
        entries: [product: { toString(): string }, change: number][],
        userId: string,
        session: ClientSession,
    ): Promise<void> {
        const updatedBy = new Types.ObjectId(userId);
        const netByProduct = sumByProduct(entries);

        // Read before writing: bulkWrite is ordered, so a read afterwards
        // would see stock already changed by earlier ops in this request.
        const stockByProduct = await this.getStockByProduct(
            [...netByProduct.keys()],
            session,
        );

        const missing = [...netByProduct.keys()].filter(
            (product) => !stockByProduct.has(product),
        );
        if (missing.length > 0) {
            throw new NotFoundError(
                ErrorCode.PRODUCT_NOT_FOUND,
                'One or more products have no inventory record',
                missing.map((product) => ({ product })),
            );
        }

        if (
            [...netByProduct].some(
                ([product, change]) =>
                    !Number.isSafeInteger(
                        stockByProduct.get(product)!.stock + change,
                    ),
            )
        )
            throw new ValidationError(
                ErrorCode.VALIDATION_INVALID_INPUT,
                'Quantity is too large',
            );

        // One op per product with a non-zero net change. Lines that cancel
        // out (e.g. +3 and -3) leave stock unchanged and need no write.
        const updates = [...netByProduct]
            .filter(([, change]) => change !== 0)
            .map(([product, change]) => ({
                updateOne: {
                    // Same guard as sell(): Mongoose's `min` validator does not
                    // run on update operators, so a negative $inc must be
                    // guarded in the filter or it will drive stock below zero.
                    filter:
                        change < 0
                            ? { product, stock: { $gte: -change } }
                            : {
                                  product,
                                  stock: {
                                      $lte: Number.MAX_SAFE_INTEGER - change,
                                  },
                              },
                    update: { $inc: { stock: change }, $set: { updatedBy } },
                },
            }));

        if (updates.length === 0) return;

        const result = await this.model.bulkWrite(updates, { session });

        if (result.matchedCount !== updates.length) {
            const shortfalls = [...netByProduct]
                .map(([product, change]) => {
                    const current = stockByProduct.get(product);
                    return {
                        product,
                        name: current?.name,
                        change,
                        available: current?.stock ?? 0,
                    };
                })
                .filter((item) => item.available + item.change < 0);

            throw new ValidationError(
                ErrorCode.VALIDATION_INVALID_INPUT,
                'Adjustment would make stock negative for one or more products',
                shortfalls,
            );
        }
    }

    /**
     * The stock a register can sell of one product (#422): unexpired lots
     * for an expiry-tracked product, else the aggregate. Undefined without
     * an inventory row. A hint for the cashier; `sell` stays the check.
     */
    async sellableStock(
        product: Types.ObjectId,
        tracksExpiry: boolean,
    ): Promise<number | undefined> {
        const row = await this.model
            .findOne({ product }, { stock: 1 })
            .lean<{ stock: number }>();
        if (!row) return undefined;
        // Undated reconciliation lots can leave the aggregate below the
        // unexpired lots; checkout's aggregate guard applies either way.
        if (!tracksExpiry) return row.stock;
        return Math.min(await this.batches.sellableQty(product), row.stock);
    }

    /**
     * `sellableStock` for several products with one inventory read (#482):
     * ids without a row are left out; tracked ones are capped by their lots.
     */
    async sellableStocks(
        products: ReadonlyArray<{
            _id: Types.ObjectId;
            tracksExpiry?: boolean;
        }>,
    ): Promise<Map<string, number>> {
        const result = new Map<string, number>();
        if (products.length === 0) return result;
        const rows = await this.model
            .find(
                { product: { $in: products.map((p) => p._id) } },
                { product: 1, stock: 1 },
            )
            .lean<Array<{ product: Types.ObjectId; stock: number }>>();
        const stockOf = new Map(
            rows.map((r) => [r.product.toString(), r.stock]),
        );
        await Promise.all(
            products.map(async ({ _id, tracksExpiry }) => {
                const stock = stockOf.get(_id.toString());
                if (stock === undefined) return;
                result.set(
                    _id.toString(),
                    tracksExpiry === true
                        ? Math.min(await this.batches.sellableQty(_id), stock)
                        : stock,
                );
            }),
        );
        return result;
    }

    /**
     * Sells stock. Quantities are summed per product so each product gets a
     * single guarded decrement, and shortfalls are reported against stock
     * read before the write (see adjust() for why). `userId` is the
     * cashier: the row's `updatedBy`.
     */
    async sell(
        userId: string,
        dto: SellDto,
        session: ClientSession,
        movement?: MovementContext,
    ): Promise<BatchAllocation[][]> {
        const updatedBy = new Types.ObjectId(userId);
        const quantityByProduct = sumByProduct(
            dto.sellDetails.map(({ product, quantity }) => [product, quantity]),
        );

        const stockByProduct = await this.getStockByProduct(
            [...quantityByProduct.keys()],
            session,
        );

        const updates = [...quantityByProduct].map(([product, quantity]) => ({
            updateOne: {
                // The $gte guard belongs in the filter: Mongoose's `min` validator
                // does not run on update operators, so an unguarded $inc will
                // happily drive stock negative when a sale oversells.
                filter: { product, stock: { $gte: quantity } },
                update: { $inc: { stock: -quantity }, $set: { updatedBy } },
            },
        }));

        const result = await this.model.bulkWrite(updates, { session });

        if (result.matchedCount !== updates.length) {
            const shortfalls = [...quantityByProduct]
                .map(([product, quantity]) => {
                    const current = stockByProduct.get(product);
                    const line: InsufficientStockLine = {
                        product,
                        name: current?.name,
                        unit: current?.unit,
                        requested: quantity,
                        available: current?.stock ?? 0,
                    };
                    return line;
                })
                .filter((item) => item.available < item.requested);

            throw new ValidationError(
                ErrorCode.VALIDATION_INVALID_INPUT,
                'Insufficient stock for one or more products',
                shortfalls,
            );
        }
        // After the aggregate guard, so a plain shortfall is named above.
        // Tracked products short of unexpired lots are all named here, with
        // the netted request and the sellable figure before any lot is
        // taken (#422).
        const lotShort: InsufficientStockLine[] = [];
        for (const [product, quantity] of quantityByProduct) {
            const sellable = await this.batches.trackedSellable(
                new Types.ObjectId(product),
                session,
            );
            if (sellable === undefined || sellable >= quantity) continue;
            const current = stockByProduct.get(product);
            lotShort.push({
                product,
                name: current?.name,
                unit: current?.unit,
                requested: quantity,
                available: sellable,
            });
        }
        if (lotShort.length)
            throw new ValidationError(
                ErrorCode.VALIDATION_INVALID_INPUT,
                'Insufficient unexpired stock; expired batches cannot be sold',
                lotShort,
            );
        const allocations: BatchAllocation[][] = [];
        for (const line of dto.sellDetails)
            allocations.push(
                await this.batches.consume(
                    new Types.ObjectId(line.product),
                    line.quantity,
                    session,
                ),
            );
        {
            const products = await this.productService.getMany(
                [...quantityByProduct.keys()],
                session,
            );
            for (const [product, value] of products)
                if (value.tracksExpiry)
                    await this.batches.assertInvariant(
                        new Types.ObjectId(product),
                        session,
                    );
        }
        if (movement)
            await this.recordMovements(
                dto.sellDetails.map((line) => ({
                    product: line.product,
                    quantity: -line.quantity,
                })),
                movement,
                session,
            );
        return allocations;
    }

    /**
     * Takes one line of an uploaded offline sale out of stock (#37) and
     * returns whether stock was short. Unlike `sell`, the goods and the cash
     * have already changed hands, so there is no `$gte` guard: stock may go
     * negative (`offlineShortfall` marks the known deficit) and a missing
     * row is created. A tracked product's quantity goes to an undated
     * reconciliation batch instead of a guessed lot. `cashier` becomes the
     * row's `updatedBy`. The caller posts the ledger once the sale exists.
     */
    async takeOfflineLine(
        {
            product,
            quantity,
            tracksExpiry,
        }: { product: string; quantity: number; tracksExpiry: boolean },
        cashier: Types.ObjectId,
        session: ClientSession,
    ): Promise<boolean> {
        const current = await this.model
            .findOne({ product })
            .session(session)
            .lean();
        const stock = current?.stock ?? 0;
        if (
            !Number.isSafeInteger(stock) ||
            !Number.isSafeInteger(stock - quantity)
        )
            throw new InternalError('Invalid inventory quantity');
        const short = stock < quantity;
        await this.model.updateOne(
            { product },
            {
                $inc: { stock: -quantity },
                $set: {
                    updatedBy: cashier,
                    ...(short ? { offlineShortfall: true } : {}),
                },
            },
            { session, upsert: true },
        );
        if (tracksExpiry)
            await this.batches.reconcileOffline(
                new Types.ObjectId(product),
                quantity,
                session,
            );
        return short;
    }

    /**
     * Reads current stock for the given products inside the session, keyed
     * by product id. Rows whose product no longer exists are left out.
     */
    private async getStockByProduct(
        products: string[],
        session: ClientSession,
    ): Promise<
        Map<string, { name: string; unit?: UnitOfMeasure; stock: number }>
    > {
        const rows = await this.model
            .find(
                { product: { $in: products } },
                { stock: 1, product: 1, offlineShortfall: 1 },
            )
            .populate<{
                product: {
                    _id: Types.ObjectId;
                    name: string;
                    unit?: UnitOfMeasure;
                };
            }>({
                path: 'product',
                select: 'name unit',
            })
            .session(session)
            .lean();

        if (
            rows.some(
                (row) =>
                    !Number.isSafeInteger(row.stock) ||
                    (row.stock < 0 && !row.offlineShortfall),
            )
        )
            throw new InternalError('Invalid inventory stock');

        return new Map(
            rows
                .filter((row) => row.product?._id)
                .map((row) => [
                    row.product._id.toString(),
                    {
                        name: row.product.name,
                        unit: row.product.unit,
                        stock: row.stock,
                    },
                ]),
        );
    }

    async createMany(
        productIds: Types.ObjectId[],
        userId: Types.ObjectId,
        session?: ClientSession,
    ) {
        const commonFields = {
            stock: 0,
            updatedBy: userId,
        };

        const toInsert = productIds.map((id) => ({
            product: id,
            ...commonFields,
        }));

        await this.model.insertMany(toInsert, { session });
    }
}

/** Sums amounts per product id, preserving first-seen order. */
function sumByProduct(
    entries: [product: { toString(): string }, amount: number][],
): Map<string, number> {
    const totals = new Map<string, number>();
    for (const [product, amount] of entries) {
        const key = product.toString();
        const next = (totals.get(key) ?? 0) + amount;
        if (!Number.isSafeInteger(next))
            throw new ValidationError(
                ErrorCode.VALIDATION_INVALID_INPUT,
                'Quantity is too large',
            );
        totals.set(key, next);
    }
    return totals;
}
