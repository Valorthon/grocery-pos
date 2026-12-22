import type { AuditListQuery, RestockListQuery } from '@grocery-pos/contracts';
import type { AuditQueryDto } from '../audit/audit.dto';
import type { GetAllDto as RestockListDto } from '../inventory-man/restock/types';
import type {
    CreatePurchaseOrderRequest,
    PurchaseOrderLineInput,
    PurchaseOrderReceiptLineInput,
    PurchaseOrderVersionRequest,
    ReceivePurchaseOrderRequest,
    UpdatePurchaseOrderRequest,
} from '@grocery-pos/contracts';
import type {
    CreatePurchaseOrderDto,
    PurchaseOrderLineDto,
    PurchaseOrderReceiptLineDto,
    PurchaseOrderVersionDto,
    ReceivePurchaseOrderDto,
    UpdatePurchaseOrderDto,
} from '../purchase-order/purchase-order.dto';
import { UpdateSettingsDto } from '../settings/settings.dto';
import type {
    RemoveGcashQrRequest,
    SaveGcashQrRequest,
    UpdateStoreSettingsRequest,
} from '@grocery-pos/contracts';
import type {
    RemoveGcashQrDto,
    SaveGcashQrDto,
} from '../settings/gcash-qr.dto';
import type {
    CreateStockCountRequest,
    SaveStockCountRequest,
    StockCountLineInput,
    StockCountVersionRequest,
} from '@grocery-pos/contracts';
import type {
    CreateStockCountDto,
    SaveStockCountDto,
    StockCountLineDto,
    StockCountVersionDto,
} from '../stock-count/stock-count.dto';
import type {
    CreateSupplierRequest,
    UpdateSupplierRequest,
} from '@grocery-pos/contracts';
import type {
    SupplierFieldsDto,
    UpdateSupplierDto,
} from '../supplier/supplier.dto';
import type {
    CreateCategoryRequest,
    UpdateCategoryRequest,
} from '@grocery-pos/contracts';
import type {
    CreateCategoryDto,
    UpdateCategoryDto,
} from '../category/category.dto';
import type {
    ProductUpdateRequest,
    ProductUpdateLineRequest,
    UpdateProductsRequest,
} from '@grocery-pos/contracts';
import type {
    UpdateFields as ProductUpdateFields,
    UpdateBulkFields as ProductUpdateLine,
    UpdateBulkDto as ProductUpdatesDto,
} from '../product/types/product.dto';
import type {
    OfflineLeaseRequest,
    OfflineSaleRequest,
    OfflineSaleLine,
    ReconcileOfflineSaleRequest,
} from '@grocery-pos/contracts';
import type {
    OfflineLeaseDto,
    OfflineSaleDto,
    OfflineLineDto,
    ReconcileOfflineSaleDto,
} from '../offline/offline.dto';
import type {
    ManagerOverrideRequest,
    OverrideContextRequest,
    OverrideReversalRequest,
    SetOverridePinRequest,
} from '@grocery-pos/contracts';
import {
    ManagerOverrideDto,
    OverrideContextDto,
    OverrideReversalDto,
    SetOverridePinDto,
} from '../auth/override/override.dto';
import type {
    AdjustmentLineRequest,
    AdjustmentRequest,
    ChangePasswordRequest,
    CloseShiftRequest,
    CreateUserRequest,
    CreateUsersRequest,
    DiscountInput,
    DrawerMovementRequest,
    LoginRequest,
    ReauthRequest,
    NewProductRequest,
    NewProductsRequest,
    OpenShiftRequest,
    RestockLineFields,
    RestockRequest,
    ReverseSaleRequest,
    SaleLineRequest,
    SaleRequest,
    Tender,
    UpdateUsersRequest,
    UserUpdate,
    UserUpdateRequest,
} from '@grocery-pos/contracts';
import type { LoginDto, ReauthDto } from '../auth/types';
import type { AdjustDto } from '../inventory-man/adjustment/types/adjustment.dto';
import type { RestockDto } from '../inventory-man/restock/types/restock.dto';
import type { NewProductsDto } from '../product/types/product.dto';
import type { ReverseSaleDto, SellDto } from '../sales/types/sales.dto';
import type {
    CloseShiftDto,
    DrawerMovementDto,
    OpenShiftDto,
} from '../shift/types/shift.dto';
import type {
    ChangePasswordDto,
    CreateBulkDto,
    UpdateBulkDto,
} from '../user/types/user.dto';

/*
 * Request contracts (issue #90). Each body DTO `implements` its contracts
 * type, so the compiler refuses a DTO that lacks a required contract field
 * or declares a field whose type the contract's does not accept.
 * `implements` still lets a class skip an optional field, add fields of
 * its own, and make required what the contract leaves optional (the client
 * would omit it and get a 400, as in #33). `keysMatch` closes those gaps:
 * the two sides must have the same keys and the same required keys, or
 * `tsc` (`pnpm typecheck`) fails naming the key. Field types are checked
 * only one way (by `implements`), and validation rules not at all.
 */
type RequiredKeys<T> = {
    [K in keyof T]-?: object extends Pick<T, K> ? never : K;
}[keyof T];

type Drift<Dto, Contract> = {
    onlyInDto: Exclude<keyof Dto, keyof Contract>;
    onlyInContract: Exclude<keyof Contract, keyof Dto>;
    requiredOnlyInDto: Exclude<RequiredKeys<Dto>, RequiredKeys<Contract>>;
    requiredOnlyInContract: Exclude<RequiredKeys<Contract>, RequiredKeys<Dto>>;
};

type KeysMatch<Dto, Contract> = Drift<Dto, Contract>[keyof Drift<
    Dto,
    Contract
>] extends never
    ? true
    : // Spelled out, so the error names the keys.
      { [K in keyof Drift<Dto, Contract>]: Drift<Dto, Contract>[K] };

function keysMatch<Dto, Contract>(ok: KeysMatch<Dto, Contract>) {
    return ok;
}

type Line<T extends readonly unknown[]> = T[number];

const checks = {
    SupplierFieldsDto: keysMatch<SupplierFieldsDto, CreateSupplierRequest>(
        true,
    ),
    UpdateSupplierDto: keysMatch<UpdateSupplierDto, UpdateSupplierRequest>(
        true,
    ),
    ProductUpdatesDto: keysMatch<ProductUpdatesDto, UpdateProductsRequest>(
        true,
    ),
    ProductUpdateLine: keysMatch<ProductUpdateLine, ProductUpdateLineRequest>(
        true,
    ),
    ProductUpdateFields: keysMatch<ProductUpdateFields, ProductUpdateRequest>(
        true,
    ),
    OfflineLeaseDto: keysMatch<OfflineLeaseDto, OfflineLeaseRequest>(true),
    OfflineSaleDto: keysMatch<OfflineSaleDto, OfflineSaleRequest>(true),
    OfflineLineDto: keysMatch<OfflineLineDto, OfflineSaleLine>(true),
    ReconcileOfflineSaleDto: keysMatch<
        ReconcileOfflineSaleDto,
        ReconcileOfflineSaleRequest
    >(true),
    ManagerOverrideDto: keysMatch<ManagerOverrideDto, ManagerOverrideRequest>(
        true,
    ),
    OverrideContextDto: keysMatch<OverrideContextDto, OverrideContextRequest>(
        true,
    ),
    OverrideReversalDto: keysMatch<
        OverrideReversalDto,
        OverrideReversalRequest
    >(true),
    SetOverridePinDto: keysMatch<SetOverridePinDto, SetOverridePinRequest>(
        true,
    ),
    LoginDto: keysMatch<LoginDto, LoginRequest>(true),
    ReauthDto: keysMatch<ReauthDto, ReauthRequest>(true),
    CreateBulkDto: keysMatch<CreateBulkDto, CreateUsersRequest>(true),
    CreateFields: keysMatch<Line<CreateBulkDto['users']>, CreateUserRequest>(
        true,
    ),
    UpdateBulkDto: keysMatch<UpdateBulkDto, UpdateUsersRequest>(true),
    UpdateBulkFields: keysMatch<
        Line<UpdateBulkDto['updates']>,
        UserUpdateRequest
    >(true),
    UpdateFields: keysMatch<
        Line<UpdateBulkDto['updates']>['update'],
        UserUpdate
    >(true),
    ChangePasswordDto: keysMatch<ChangePasswordDto, ChangePasswordRequest>(
        true,
    ),
    SellDto: keysMatch<SellDto, SaleRequest>(true),
    SellDetailsFields: keysMatch<Line<SellDto['sellDetails']>, SaleLineRequest>(
        true,
    ),
    TenderFields: keysMatch<Line<SellDto['tenders']>, Tender>(true),
    DiscountFields: keysMatch<NonNullable<SellDto['discount']>, DiscountInput>(
        true,
    ),
    ReverseSaleDto: keysMatch<ReverseSaleDto, ReverseSaleRequest>(true),
    OpenShiftDto: keysMatch<OpenShiftDto, OpenShiftRequest>(true),
    UpdateSettingsDto: keysMatch<UpdateSettingsDto, UpdateStoreSettingsRequest>(
        true,
    ),
    SaveGcashQrDto: keysMatch<SaveGcashQrDto, SaveGcashQrRequest>(true),
    RemoveGcashQrDto: keysMatch<RemoveGcashQrDto, RemoveGcashQrRequest>(true),
    CloseShiftDto: keysMatch<CloseShiftDto, CloseShiftRequest>(true),
    DrawerMovementDto: keysMatch<DrawerMovementDto, DrawerMovementRequest>(
        true,
    ),
    NewProductsDto: keysMatch<NewProductsDto, NewProductsRequest>(true),
    NewProductFields: keysMatch<
        Line<NewProductsDto['newProducts']>,
        NewProductRequest
    >(true),
    RestockDto: keysMatch<RestockDto, RestockRequest>(true),
    RestockFields: keysMatch<
        Line<RestockDto['restockDetails']>,
        RestockLineFields
    >(true),
    AdjustDto: keysMatch<AdjustDto, AdjustmentRequest>(true),
    AdjustFields: keysMatch<
        Line<AdjustDto['adjustDetails']>,
        AdjustmentLineRequest
    >(true),
};

describe('request contracts (#90)', () => {
    it('every body DTO has exactly the keys of its contracts type', () => {
        // The real check is the compiler's, above; this keeps the table used.
        expect(Object.values(checks).every((ok) => ok === true)).toBe(true);
    });
});

it('category request contracts match DTOs', () => {
    expect(keysMatch<CreateCategoryDto, CreateCategoryRequest>(true)).toBe(
        true,
    );
    expect(keysMatch<UpdateCategoryDto, UpdateCategoryRequest>(true)).toBe(
        true,
    );
});

it('stock count request contracts match their bounded DTOs', () => {
    expect(keysMatch<CreateStockCountDto, CreateStockCountRequest>(true)).toBe(
        true,
    );
    expect(keysMatch<SaveStockCountDto, SaveStockCountRequest>(true)).toBe(
        true,
    );
    expect(keysMatch<StockCountLineDto, StockCountLineInput>(true)).toBe(true);
    expect(
        keysMatch<StockCountVersionDto, StockCountVersionRequest>(true),
    ).toBe(true);
});

it('purchase order request contracts match their DTOs (#123)', () => {
    expect(
        keysMatch<CreatePurchaseOrderDto, CreatePurchaseOrderRequest>(true),
    ).toBe(true);
    expect(
        keysMatch<UpdatePurchaseOrderDto, UpdatePurchaseOrderRequest>(true),
    ).toBe(true);
    expect(keysMatch<PurchaseOrderLineDto, PurchaseOrderLineInput>(true)).toBe(
        true,
    );
    expect(
        keysMatch<PurchaseOrderVersionDto, PurchaseOrderVersionRequest>(true),
    ).toBe(true);
    expect(
        keysMatch<ReceivePurchaseOrderDto, ReceivePurchaseOrderRequest>(true),
    ).toBe(true);
    expect(
        keysMatch<PurchaseOrderReceiptLineDto, PurchaseOrderReceiptLineInput>(
            true,
        ),
    ).toBe(true);
});

it('the restock list query matches its DTO (#123)', () => {
    expect(keysMatch<RestockListDto, RestockListQuery>(true)).toBe(true);
});

it('the audit list query matches its DTO (#143)', () => {
    expect(keysMatch<AuditQueryDto, AuditListQuery>(true)).toBe(true);
});
