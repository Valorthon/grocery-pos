import type { DiscountInput } from '../discount.js';
import type { PaymentType } from '../enums.js';
import type { Role } from '../roles.js';
import type { Tender } from '../sales.js';
import type { BillCounts, CashierDrawerMovement } from '../shift.js';

/*
 * Request bodies (issue #90): each body the client sends, as JSON. The
 * API's DTO classes `implements` these, and the client's payload mappers
 * return them, so a field added on one side only fails `tsc`. The DTOs
 * hold the validation rules; these types hold only the fields. Ids are
 * strings and money integer centavos. An optional DTO field is optional
 * here.
 */

// --- Auth and users ---

/** `POST /auth/login`. */
export interface LoginRequest {
    username: string;
    password: string;
}

/** `POST /auth/reauth`: the caller's own password (step-up, #310). */
export interface ReauthRequest {
    password: string;
}

/** One new account in `POST /users`. */
export interface CreateUserRequest {
    name: string;
    password: string;
    roles: Role[];
}

/** `POST /users`. */
export interface CreateUsersRequest {
    users: CreateUserRequest[];
}

/**
 * The changes to one account in `PATCH /users`: at least one field. A
 * `password` here is an admin reset.
 */
export interface UserUpdate {
    name?: string;
    password?: string;
    roles?: Role[];
    isActive?: boolean;
}

/** One entry of `PATCH /users`. */
export interface UserUpdateRequest {
    user: string;
    update: UserUpdate;
}

/** `PATCH /users`. */
export interface UpdateUsersRequest {
    updates: UserUpdateRequest[];
}

/** `PATCH /users/me/password`: both passwords as typed, never trimmed. */
export interface ChangePasswordRequest {
    currentPassword: string;
    newPassword: string;
}

// --- Sales ---

/** One ticket line of `POST /sales`: the server prices it. */
/** Quantities are integer minor units: pieces, grams (KG/G), millilitres (L). */
export interface SaleLineRequest {
    product: string;
    quantity: number;
}

/** The ticket part of `POST /sales`: what is sold, not how it is paid. */
export interface SaleTicketRequest {
    sellDetails: SaleLineRequest[];
    discount?: DiscountInput;
}

/** The payment part of `POST /sales`. */
export interface PaymentRequest {
    paymentType: PaymentType;
    tenders: Tender[];
    /** GCash reference, digits only; sent for GCASH and SPLIT, never CASH. */
    referenceNumber?: string;
}

/** `POST /sales`. */
export interface SaleRequest extends SaleTicketRequest, PaymentRequest {
    /** One UUID per checkout attempt, reused on every retry of it. */
    idempotencyKey: string;
}

/** `POST /sales/:id/void` and `POST /sales/:id/refund`. */
export interface ReverseSaleRequest {
    reason: string;
    /** The open shift that pays the cash back when the sale's own is closed. */
    payoutShiftId?: string;
}

// --- Shifts ---

/** `POST /shifts`: the counted opening float. */
export interface OpenShiftRequest {
    terminal?: string;
    counts: BillCounts;
}

/** `POST /shifts/current/close` and `POST /shifts/:id/close`. */
export interface CloseShiftRequest {
    counts: BillCounts;
}

/** `POST /shifts/current/drawer`: a cash in or cash drop, in centavos. */
export interface DrawerMovementRequest {
    /** Bind the physical movement to its original drawer, including retries. */
    shiftId: string;
    /** UUID. Same shift/key/body replays; a changed body is a 409. */
    idempotencyKey: string;
    type: CashierDrawerMovement;
    amount: number;
    reason: string;
}

// --- Catalog and stock ---

/**
 * One new product: a line of `POST /products/bulk` and a restock line's
 * `newProduct`. Without an `EAN` the server generates one.
 */
export interface NewProductRequest {
    tracksExpiry?: boolean;
    /** Integer minor units; absent defaults to ten displayed units. */
    reorderLevel?: number;
    reorderQuantity?: number;
    unit?: import('../enums.js').UnitOfMeasure;
    EAN?: string;
    name: string;
    category?: string;
    /** Centavos. */
    price: number;
}

/** `POST /products/bulk`. */
export interface NewProductsRequest {
    newProducts: NewProductRequest[];
}

/**
 * The fields of a restock line, as the API's DTO declares them: both
 * `newProduct` and `product` optional, with exactly one checked at
 * runtime. The client builds each line as a `RestockLineRequest`, which
 * says so in the type.
 */
export interface RestockLineFields {
    expiryDate?: string;
    batchNo?: string;
    newProduct?: NewProductRequest;
    product?: string;
    quantity: number;
    /** Centavos; may be 0. */
    unitCost: number;
}

/** One `restockDetails` line: an existing `product` or a `newProduct`. */
export type RestockLineRequest = Omit<
    RestockLineFields,
    'newProduct' | 'product'
> &
    (
        | { newProduct: NewProductRequest; product?: never }
        | { product: string; newProduct?: never }
    );

/** `POST /restocks`. */
export interface RestockRequest {
    supplier: string;
    invoiceNumber?: string;
    restockDetails: RestockLineFields[];
    description: string;
}

/** One `adjustDetails` line: a signed, non-zero stock change. */
export interface AdjustmentLineRequest {
    batch?: string;
    product: string;
    change: number;
    reason: string;
}

/** `POST /adjustments`. */
export interface AdjustmentRequest {
    adjustDetails: AdjustmentLineRequest[];
    description: string;
}

/** Sets or removes a manager PIN; only an ADMIN may call this endpoint. */
export interface SetOverridePinRequest {
    pin: string | null;
}

export interface OverrideReversalRequest extends ReverseSaleRequest {
    saleId: string;
}

export interface OverrideContextRequest {
    stockCount?: { countId: string; version: number };
    sale?: SaleRequest;
    reversal?: OverrideReversalRequest;
    /** What the manager sees. The API compares it to current server prices. */
    expectedSubtotal?: number;
}

export interface ManagerOverrideRequest {
    username: string;
    pin: string;
    action: import('../override.js').OverrideAction;
    context: OverrideContextRequest;
}

/** Product editing never changes its immutable unit. */
export interface ProductUpdateRequest {
    tracksExpiry?: boolean;
    /** Integer minor units; absent defaults to ten displayed units. */
    reorderLevel?: number;
    reorderQuantity?: number;
    name?: string;
    price?: number;
    category?: string | null;
    isActive?: boolean;
}
export interface ProductUpdateLineRequest {
    product: string;
    update: ProductUpdateRequest;
}
export interface UpdateProductsRequest {
    updates: ProductUpdateLineRequest[];
}

/** `GET /restocks` query (#123 adds the purchase-order filter). */
export interface RestockListQuery {
    source?: string;
    purchaseOrder?: string;
    /** Only receipts from this supplier (#584). */
    supplier?: string;
    restockedBy?: string;
    dateFrom?: string;
    dateTo?: string;
    page: number;
    limit: number;
}

/**
 * `GET /audit` query. `username` is the actor's current username (#143);
 * it matches entries recorded under that user's earlier names too.
 */
export interface AuditListQuery {
    page: number;
    limit: number;
    username?: string;
    action?: import('../audit.js').AuditAction;
    from?: string;
    to?: string;
}
