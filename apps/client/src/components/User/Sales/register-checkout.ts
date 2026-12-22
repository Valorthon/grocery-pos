import { ref, watch } from 'vue';
import {
    ErrorCode,
    OverrideAction,
    type PaymentRequest,
    type ProductView,
    type Receipt,
    type SaleRequest,
} from '@grocery-pos/contracts';
import api from '@/axios';
import { useManagerApproval } from '@/composables/useManagerApproval';
import { useCartStore } from '@/stores/cart';
import { useOfflineStore } from '@/stores/offline';
import { useShiftStore } from '@/stores/shift';
import { apiErrorCode } from '@/utils/api-error';
import { formatCurrency } from '@/utils/currency';
import { toSaleTicket } from '@/utils/payloads';
import { paymentLabel } from './checkout';
import type { RegisterDiscount } from './register-discount';
import {
    isRejectedSale,
    type SaleOutcome,
    SaleNotSentError,
    saleErrorMessage,
    useSaleCheckout,
} from './sale-submission';
import type { StockHints } from './stock-hints';

const PRICES_CHANGED_NOTICE =
    'Prices changed since scanning; the sale summary shows the charged amounts.';
const OFFLINE_RECEIPT_NOTICE =
    'Offline cash sale — pending server sync. Keep this terminal and its browser data until all pending sales are confirmed.';

/**
 * Records the register's ticket as a sale (online, offline or with a
 * manager's approval) and keeps the receipt it left on screen.
 * `useSaleCheckout` owns the idempotency key and the ticket lock.
 */
export function useRegisterCheckout(deps: {
    discount: Pick<RegisterDiscount, 'request' | 'preview'>;
    stock: Pick<StockHints, 'applyRefusal'>;
    /** The ticket is sold and cleared; the receipt shows right after. */
    onSold: () => void;
}) {
    const { discount, stock, onSold } = deps;
    const cart = useCartStore();
    const shiftStore = useShiftStore();
    const offline = useOfflineStore();

    // The server's response: the receipt and drawer read its totals, never
    // the preview.
    const receipt = ref<Receipt | null>(null);
    /** Shown on the receipt when the sale had already been recorded earlier. */
    const receiptNotice = ref<string | null>(null);
    const isReceiptOpen = ref(false);

    const { requestApproval, ...approval } = useManagerApproval();

    /**
     * Whether the last send queued the sale offline. The connection may
     * change while a send is in flight, so its state afterwards says nothing
     * about where the sale went (#688).
     */
    let sentToQueue = false;

    /** Online, a discount the server wants approved is retried with a token. */
    async function post(body: SaleRequest): Promise<Receipt> {
        sentToQueue = offline.offline;
        if (sentToQueue) return offline.queue(body, cart.items);
        try {
            return (await api.post<Receipt>('/sales', body)).data;
        } catch (error) {
            if (apiErrorCode(error) !== ErrorCode.OVERRIDE_REQUIRED)
                throw error;
        }
        const token = await requestApproval(
            {
                action: OverrideAction.DISCOUNT,
                context: {
                    sale: body,
                    expectedSubtotal: cart.subtotal,
                },
            },
            `Approve discount of ${formatCurrency(discount.preview.value.discountAmount)} on subtotal ${formatCurrency(cart.subtotal)}. Reason: ${body.discount?.reason ?? ''}`,
        );
        if (!token)
            throw new SaleNotSentError(
                'Manager approval cancelled. Nothing was charged.',
            );
        return (
            await api.post<Receipt>('/sales', body, {
                headers: { 'X-Manager-Approval': token },
            })
        ).data;
    }

    const checkout = useSaleCheckout({
        cart,
        ticket: () => toSaleTicket(cart.items, discount.request.value),
        post,
        // Saved with the basket (#23 review): a retry after a refresh or crash
        // mid-sale reuses the key, so the server replays the recorded sale.
        attemptStore: {
            get: () => cart.attempt,
            set: (attempt) => cart.setAttempt(attempt),
            latest: () => cart.storedAttempt(),
        },
    });

    // A logout or another cashier empties the cart without settling the key.
    watch(() => cart.owner, checkout.forgetUnresolved, { flush: 'sync' });

    /**
     * Called by the checkout modal, which stays open until this settles. A
     * rejection carries the message the modal shows inline.
     */
    async function submitSale(payment: PaymentRequest) {
        // What the cashier tendered against, priced when the items were scanned.
        const previewTotal = discount.preview.value.total;
        if (
            offline.offline &&
            cart.attempt &&
            !(await offline.hasQueued(cart.attempt.idempotencyKey))
        )
            throw new Error(
                'This ticket may already be recorded online. Reconnect and retry it before using offline cash.',
            );
        const outcome = await checkout.submit(payment).catch(explainFailure);
        receipt.value = outcome.receipt;
        receiptNotice.value = noticeFor(outcome, previewTotal);
        onSold();
        isReceiptOpen.value = true;
    }

    /** What the summary says about how the sale was recorded, if anything. */
    function noticeFor(
        { receipt: sold, alreadyRecorded }: SaleOutcome,
        previewTotal: number,
    ): string | null {
        // It may have synced already, before the summary opened.
        if (sentToQueue)
            return isQueued(sold._id) ? OFFLINE_RECEIPT_NOTICE : null;
        if (alreadyRecorded)
            return `This sale was already recorded with its original payment (${paymentLabel(sold.paymentType)}). Settle change from this sale summary, not the amount just entered.`;
        return sold.totalAmount !== previewTotal ? PRICES_CHANGED_NOTICE : null;
    }

    /** `offline.queue` always lists the sale as pending before it answers. */
    function isQueued(receiptId: string): boolean {
        return offline.pending.some((p) => p.receipt._id === receiptId);
    }

    /** Rejects with the cashier-facing reason a sale failed. */
    async function explainFailure(error: unknown): Promise<never> {
        let message = saleErrorMessage(error);
        // No open shift on the server (e.g. an admin force-closed it): nothing
        // was recorded. Drop the local shift; the layout then sends the
        // cashier to open a new one, with the ticket kept in the cart.
        // Open on another terminal (#509): nothing was recorded either. The
        // layout moves the cashier to the dashboard notice; the ticket is kept.
        if (
            apiErrorCode(error) === ErrorCode.SHIFT_NOT_OPEN ||
            apiErrorCode(error) === ErrorCode.SHIFT_OTHER_TERMINAL
        ) {
            shiftStore.onShiftRefusal(error);
            throw new Error(message);
        }
        // A 400 means nothing was recorded. The usual cause is a price that
        // changed since the item was scanned, so the preview total the tenders
        // were built from is stale: refresh it for the retry.
        if (isRejectedSale(error)) {
            stock.applyRefusal(error);
            if (await refreshCartPrices())
                message += ' Prices have changed and the total is updated.';
        }
        throw new Error(message);
    }

    /** Re-reads each cart line's price; true if any changed. */
    async function refreshCartPrices(): Promise<boolean> {
        try {
            const products = await Promise.all(
                cart.items.map(
                    async (item) =>
                        (
                            await api.get<ProductView>(
                                `/products/${encodeURIComponent(item.EAN)}`,
                            )
                        ).data,
                ),
            );
            const changed = products.some(
                (p) =>
                    cart.items.find((item) => item.product === p._id)
                        ?.unitPrice !== p.price,
            );
            cart.setUnitPrices(new Map(products.map((p) => [p._id, p.price])));
            return changed;
        } catch {
            return false;
        }
    }

    // The offline notice goes once this sale is no longer queued: it
    // synced (#641).
    watch(
        () =>
            receiptNotice.value === OFFLINE_RECEIPT_NOTICE &&
            !!receipt.value &&
            !isQueued(receipt.value._id),
        (synced) => {
            if (synced) receiptNotice.value = null;
        },
    );

    function closeReceipt() {
        isReceiptOpen.value = false;
        receipt.value = null;
        receiptNotice.value = null;
    }

    return {
        submitSale,
        /** Drops the ticket's key, e.g. when the ticket is voided. */
        discardKey: checkout.discardKey,
        /** This ticket's sale may exist on the server without its answer here. */
        mayBeRecorded: checkout.mayBeRecorded,
        /** Retry would replay a sale that may be recorded already. */
        mayReplay: checkout.mayReplay,
        receipt,
        receiptNotice,
        isReceiptOpen,
        closeReceipt,
        /** The manager dialog a discount may ask for (`ManagerOverrideDialog`). */
        approval,
    };
}
