import {
    CUSTOMER_DISPLAY_LINES_MAX,
    type CustomerDisplayLine,
    type CustomerDisplayState,
    quantityAmount,
    type Receipt,
    TenderType,
    unitOf,
} from '@grocery-pos/contracts';
import type { CartItem } from '@/stores/cart';

/*
 * What of the register's state a customer may see (#603). Every object here
 * is written out field by field, never spread from the cart or the receipt,
 * so a new field there can't reach the customer's screen by itself.
 */

function displayLine(item: CartItem): CustomerDisplayLine {
    return {
        name: item.name,
        quantity: item.quantity,
        unit: unitOf(item.unit),
        amount: quantityAmount(item.unitPrice, item.quantity, item.unit),
    };
}

/**
 * The ticket. `active` is the index of the newest or last changed line. A
 * discount the register itself refuses (over the subtotal, say) is not
 * applied, so the customer sees the undiscounted total until it is valid.
 */
export function basketState(
    items: readonly CartItem[],
    active: number | null,
    amounts: {
        subtotal: number;
        discountAmount: number;
        total: number;
        isChargeable: boolean;
    },
): CustomerDisplayState {
    // Only the newest lines of an impossibly long ticket.
    const skipped = Math.max(0, items.length - CUSTOMER_DISPLAY_LINES_MAX);
    return {
        screen: 'basket',
        lines: items.slice(skipped).map(displayLine),
        active: active !== null && active >= skipped ? active - skipped : null,
        discount: amounts.isChargeable ? amounts.discountAmount : 0,
        total: amounts.isChargeable ? amounts.total : amounts.subtotal,
    };
}

/** From the server's receipt, or an offline sale's durable one. */
export function paidState(
    receipt: Pick<Receipt, 'totalAmount' | 'tenders' | 'changeGiven'>,
): CustomerDisplayState {
    const tendered = (type: TenderType) => {
        const found = receipt.tenders.filter((t) => t.type === type);
        return found.length
            ? found.reduce((sum, t) => sum + t.amount, 0)
            : null;
    };
    return {
        screen: 'paid',
        total: receipt.totalAmount,
        cash: tendered(TenderType.CASH),
        gcash: tendered(TenderType.GCASH),
        change: receipt.changeGiven,
    };
}
