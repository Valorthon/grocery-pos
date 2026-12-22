import {
    AuditAction,
    BATCH_LIMITS,
    type AuditValue,
} from '@grocery-pos/contracts';

/** PO draft fields; `lines` are `product:orderedQty:expectedCost` strings. */
const PO_DRAFT = [
    'reference',
    'supplier',
    'status',
    'version',
    'lineCount',
    'lines',
] as const;

const FIELDS: Record<AuditAction, readonly string[]> = {
    [AuditAction.SETTINGS_UPDATED]: [
        'storeName',
        'branchName',
        'address',
        'contactNumber',
        'tin',
        'receiptFooter',
        'timezone',
        'currency',
        'defaultReorderLevel',
        'expiryAlertDays',
        'version',
    ],
    /** A hash (null: no image), never the image. */
    [AuditAction.SETTINGS_GCASH_QR_CHANGED]: ['imageSha256', 'version'],
    [AuditAction.USER_CREATED]: ['name', 'roles', 'isActive'],
    [AuditAction.USER_UPDATED]: ['name', 'roles', 'isActive'],
    [AuditAction.USER_ROLE_CHANGED]: ['roles'],
    [AuditAction.USER_DEACTIVATED]: ['isActive'],
    [AuditAction.USER_REACTIVATED]: ['isActive'],
    [AuditAction.USER_PASSWORD_RESET]: ['passwordChanged'],
    [AuditAction.USER_PASSWORD_CHANGED]: ['passwordChanged'],
    [AuditAction.USER_PIN_CHANGED]: ['pinConfigured'],
    [AuditAction.PRODUCT_PRICE_CHANGED]: ['price', 'unit'],
    [AuditAction.SALE_DISCOUNTED]: [
        'subtotal',
        'amount',
        'total',
        'type',
        'value',
        'reason',
    ],
    [AuditAction.SALE_VOIDED]: ['status', 'amount', 'reason', 'payoutShift'],
    [AuditAction.SALE_REFUNDED]: ['status', 'amount', 'reason', 'payoutShift'],
    [AuditAction.SHIFT_OPENED]: ['status', 'float'],
    [AuditAction.SHIFT_CLOSED]: ['status', 'counted', 'expected', 'variance'],
    [AuditAction.SHIFT_FORCE_CLOSED]: [
        'status',
        'counted',
        'expected',
        'variance',
    ],
    [AuditAction.SHIFT_CASH_IN]: ['amount', 'reason'],
    [AuditAction.SHIFT_CASH_DROPPED]: ['amount', 'reason'],
    [AuditAction.AUTH_LOGIN]: ['name'],
    [AuditAction.AUTH_LOGIN_FAILED]: ['name'],
    [AuditAction.AUTH_REAUTH]: ['name'],
    [AuditAction.AUTH_REAUTH_FAILED]: ['name'],
    [AuditAction.PURCHASE_ORDER_CREATED]: PO_DRAFT,
    [AuditAction.PURCHASE_ORDER_UPDATED]: PO_DRAFT,
    [AuditAction.PURCHASE_ORDER_SENT]: [
        'reference',
        'supplier',
        'status',
        'version',
    ],
    [AuditAction.PURCHASE_ORDER_CANCELLED]: [
        'reference',
        'status',
        'version',
        'closedShort',
    ],
    /** `lines` are `product:quantity:unitCost` strings of this receipt. */
    [AuditAction.PURCHASE_ORDER_RECEIVED]: [
        'reference',
        'supplier',
        'status',
        'version',
        'restock',
        'invoiceNumber',
        'lineCount',
        'lines',
    ],
    [AuditAction.SYSTEM_INITIAL_ADMIN_CREATED]: [
        'name',
        'roles',
        'isActive',
        'mustChangePassword',
        'source',
    ],
    /** Backup identity and the loss overrides the operator accepted; never secrets or paths. */
    [AuditAction.SYSTEM_DATABASE_RESTORED]: [
        'backupId',
        'backupCreatedAt',
        'safetyBackupId',
        'replacementInstallation',
        'acceptOpenShifts',
        'acceptNewerSales',
        'acceptPendingOffline',
        'source',
    ],
};
/** Longest string list: PO lines are capped by the batch limit. */
const MAX_LIST = BATCH_LIMITS.RESTOCK_LINES;
/** Positive allowlist: never serialize a document, request, credential or nested object. */
export function auditFields(
    action: AuditAction,
    input: Record<string, unknown>,
): Record<string, AuditValue> {
    const result: Record<string, AuditValue> = {};
    for (const key of FIELDS[action]) {
        const value = input[key];
        if (value === null || typeof value === 'boolean') result[key] = value;
        else if (typeof value === 'string') result[key] = value.slice(0, 1024);
        else if (typeof value === 'number' && Number.isSafeInteger(value))
            result[key] = value;
        else if (
            Array.isArray(value) &&
            value.length <= MAX_LIST &&
            value.every((part: unknown) => typeof part === 'string')
        ) {
            result[key] = value.map((part: string) => part.slice(0, 128));
        }
    }
    return result;
}
