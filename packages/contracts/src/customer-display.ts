import { UnitOfMeasure } from './enums.js';
import {
    GCASH_QR_LIMITS,
    GCASH_QR_TYPES,
    type GcashQrImage,
} from './gcash-qr.js';
import { STRING_LIMITS } from './limits.js';
import { SETTINGS_LIMITS } from './settings.js';

/*
 * The customer display (issue #603): a second window of the register's
 * browser that shows the customer the sale. The register sends it these
 * messages over a same-origin BroadcastChannel; nothing goes through the
 * API. A customer reads this screen, so a message holds only what is on it:
 * never a cost, token, PIN, idempotency key, request hash, reference number,
 * cashier, manager, discount reason, stock figure or record id.
 */

export const CUSTOMER_DISPLAY_CHANNEL = 'grocery_pos_customer_display';

/**
 * Bump on an incompatible change. An older message is ignored; a display
 * that hears a newer one reloads itself to get the new build.
 */
export const CUSTOMER_DISPLAY_VERSION = 1;

/** Far above any sale (`BATCH_LIMITS.SALE_LINES`), only to bound a message. */
export const CUSTOMER_DISPLAY_LINES_MAX = 1000;

/** One ticket line. */
export interface CustomerDisplayLine {
    name: string;
    /** Minor units; 0 while a weighed item waits for its weight. */
    quantity: number;
    unit: UnitOfMeasure;
    /** Centavos. */
    amount: number;
}

/** What the customer sees. Money is centavos. */
export type CustomerDisplayState =
    | { screen: 'idle' }
    | {
          screen: 'basket';
          lines: CustomerDisplayLine[];
          /** Index of the newest or last changed line, if any. */
          active: number | null;
          discount: number;
          total: number;
      }
    /**
     * GCash picked in Complete Payment; for a split, the GCash part. `qr` is
     * the `id` of the `qr` message with the image, null for the amount alone.
     */
    | { screen: 'gcash'; amount: number; qr: number | null }
    /** A recorded sale. `cash` and `gcash` are null when not used. */
    | {
          screen: 'paid';
          total: number;
          cash: number | null;
          gcash: number | null;
          change: number;
      };

interface Envelope {
    v: typeof CUSTOMER_DISPLAY_VERSION;
}

interface FromRegister extends Envelope {
    /** A random id of the register page that sent it, new on every load. */
    source: string;
}

/** Register page → display. */
export type CustomerDisplayRegisterMessage =
    | (FromRegister & {
          type: 'state';
          /** When this page was last the one in use (ms); the highest wins. */
          activeAt: number;
          storeName: string;
          state: CustomerDisplayState;
      })
    /**
     * The QR of one GCash pick, sent once before the states that name its
     * `id`: up to 550 KB, too much to repeat on every keystroke of a split.
     */
    | (FromRegister & { type: 'qr'; id: number; image: GcashQrImage })
    /** The answer to a `ping`: still here. */
    | (FromRegister & { type: 'alive'; activeAt: number })
    /** The register page closed or was left. */
    | (FromRegister & { type: 'gone' })
    /** Is a display open? It answers `hello`. */
    | (FromRegister & { type: 'find' });

/** Display → register pages. */
export type CustomerDisplayScreenMessage =
    /** Send your state. */
    | (Envelope & { type: 'hello' })
    /** Are you still there? */
    | (Envelope & { type: 'ping' })
    /** The display closed. */
    | (Envelope & { type: 'bye' });

export type CustomerDisplayMessage =
    CustomerDisplayRegisterMessage | CustomerDisplayScreenMessage;

type Raw = Record<string, unknown>;

const isObject = (value: unknown): value is Raw =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/** A whole, non-negative number: centavos, minor units, a time, a count. */
const isCount = (value: unknown): value is number =>
    Number.isSafeInteger(value) && (value as number) >= 0;

const isText = (value: unknown, max: number): value is string =>
    typeof value === 'string' && value.length <= max;

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function parseQr(raw: unknown): GcashQrImage | null {
    if (!isObject(raw)) return null;
    const mimeType = GCASH_QR_TYPES.find((type) => type === raw.mimeType);
    if (
        !mimeType ||
        !isText(raw.data, GCASH_QR_LIMITS.BASE64_LENGTH) ||
        !BASE64.test(raw.data)
    )
        return null;
    return { mimeType, data: raw.data };
}

function parseLine(raw: unknown): CustomerDisplayLine | null {
    if (!isObject(raw)) return null;
    const unit = Object.values(UnitOfMeasure).find((u) => u === raw.unit);
    if (
        !unit ||
        !isText(raw.name, STRING_LIMITS.PRODUCT_NAME) ||
        !isCount(raw.quantity) ||
        !isCount(raw.amount)
    )
        return null;
    return {
        name: raw.name,
        quantity: raw.quantity,
        unit,
        amount: raw.amount,
    };
}

function parseState(raw: unknown): CustomerDisplayState | null {
    if (!isObject(raw)) return null;
    switch (raw.screen) {
        case 'idle':
            return { screen: 'idle' };
        case 'basket': {
            const { lines: rows, active, discount, total } = raw;
            if (
                !Array.isArray(rows) ||
                rows.length > CUSTOMER_DISPLAY_LINES_MAX ||
                !isCount(discount) ||
                !isCount(total) ||
                !(active === null || (isCount(active) && active < rows.length))
            )
                return null;
            const lines: CustomerDisplayLine[] = [];
            for (const row of rows) {
                const line = parseLine(row);
                if (!line) return null;
                lines.push(line);
            }
            return { screen: 'basket', lines, active, discount, total };
        }
        case 'gcash': {
            const { amount, qr } = raw;
            if (!isCount(amount) || !(qr === null || isCount(qr))) return null;
            return { screen: 'gcash', amount, qr };
        }
        case 'paid': {
            const { total, cash, gcash, change } = raw;
            if (
                !isCount(total) ||
                !isCount(change) ||
                !(cash === null || isCount(cash)) ||
                !(gcash === null || isCount(gcash))
            )
                return null;
            return { screen: 'paid', total, cash, gcash, change };
        }
        default:
            return null;
    }
}

/**
 * A message of this version, rebuilt field by field so nothing unexpected
 * passes; null for anything else.
 */
export function parseCustomerDisplayMessage(
    raw: unknown,
): CustomerDisplayMessage | null {
    if (!isObject(raw) || raw.v !== CUSTOMER_DISPLAY_VERSION) return null;
    const v = CUSTOMER_DISPLAY_VERSION;
    const { type } = raw;
    if (type === 'hello' || type === 'ping' || type === 'bye')
        return { v, type };

    const { source, activeAt, storeName } = raw;
    if (!isText(source, 100) || !source) return null;
    if (type === 'gone' || type === 'find') return { v, type, source };
    if (type === 'qr') {
        const image = parseQr(raw.image);
        return image && isCount(raw.id)
            ? { v, type, source, id: raw.id, image }
            : null;
    }
    if (!isCount(activeAt)) return null;
    if (type === 'alive') return { v, type, source, activeAt };
    if (type !== 'state' || !isText(storeName, SETTINGS_LIMITS.STORE_NAME))
        return null;
    const state = parseState(raw.state);
    return state && { v, type, source, activeAt, storeName, state };
}

/** Whether `raw` comes from a newer build than this one. */
export function isNewerCustomerDisplayMessage(raw: unknown): boolean {
    return isObject(raw) && isCount(raw.v) && raw.v > CUSTOMER_DISPLAY_VERSION;
}
