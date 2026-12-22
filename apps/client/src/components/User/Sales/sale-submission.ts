import { newUuid } from '@/utils/uuid';
import { ref } from 'vue';
import { shortStockText } from './stock-warning';
import { isAxiosError } from 'axios';
import {
    type AppErrorResponse,
    ErrorCode,
    type PaymentRequest,
    type Receipt,
    type SaleRequest,
    type SaleTicketRequest,
    SaleStatus,
} from '@grocery-pos/contracts';
import { apiErrorBody, apiErrorCode } from '@/utils/api-error';

/**
 * The idempotency key of the ticket being checked out.
 *
 * One key per checkout attempt of a ticket: every retry of the same ticket
 * reuses it, so a sale the server already recorded is replayed rather than
 * charged again. A new key is made once the sale succeeds, when the
 * ticket (lines, quantities, discount) changes, or after a key that was new
 * in that submit was refused without being recorded (#420, see
 * `nothingRecorded`). Changing only the payment
 * keeps the key: if the first try did commit, the server refuses the
 * different payment with a 409 instead of recording a second sale; if it
 * did not, the key is still unused and the new payment goes through.
 */
export function createCheckoutAttempt(
    generate = newUuid,
    store: AttemptStore = memoryAttemptStore(),
) {
    /**
     * The last claim whose key the server is known to have only ever refused
     * (#709). A later send, another tab's too, writes another claim, and a
     * reload forgets it: both are unknown again.
     */
    const refused = ref<string | null>(null);
    /**
     * An attempt that may be recorded was replaced by a new key, because the
     * ticket was edited (#709). Whatever becomes of the new key, the customer
     * may have paid for the first; only a recorded sale, a void or another
     * cashier ends that.
     */
    const unresolved = ref(false);
    const mayExist = (current: CheckoutAttempt | null) =>
        !!current && current.claim !== refused.value;
    return {
        /**
         * The key for this ticket, with a new claim written into the stored
         * attempt on every send, so a later send of the same key (another
         * tab too) can be told apart. `fresh` is true when the key is new,
         * `unrecorded` when no earlier send of it can have been recorded.
         */
        claim(ticket: SaleTicketRequest): {
            key: string;
            claim: string;
            fresh: boolean;
            unrecorded: boolean;
        } {
            const signature = JSON.stringify(ticket);
            const current = store.get();
            const reuse = current?.ticketSignature === signature;
            const idempotencyKey =
                reuse && current ? current.idempotencyKey : generate();
            const claim = newUuid();
            const unrecorded = !reuse || !mayExist(current);
            const abandoned = !reuse && mayExist(current);
            store.set({ idempotencyKey, ticketSignature: signature, claim });
            if (abandoned) unresolved.value = true;
            return { key: idempotencyKey, claim, fresh: !reuse, unrecorded };
        },
        /**
         * This send recorded nothing, nor did an earlier one of its key (an
         * abandoned key is `unresolved`'s). Ignored, as in `release`, when
         * another tab has sent the key since: that send may be recorded.
         */
        refuse(claim: string) {
            const latest = (store.latest ?? store.get)();
            if (latest?.claim === claim) refused.value = claim;
        },
        /**
         * A send for this ticket is in flight or its outcome is unknown, so
         * the sale may exist (#709). For the stored attempt this is stricter than "there is an attempt",
         * which also outlives some refusals (see `nothingRecorded`).
         */
        mayBeRecorded(): boolean {
            return unresolved.value || mayExist(store.get());
        },
        /**
         * Sending this very ticket again reuses the key of a send that may be
         * recorded, so the retry must stay possible: it replays that sale.
         */
        mayReplay(ticket: SaleTicketRequest): boolean {
            const current = store.get();
            return (
                mayExist(current) &&
                current?.ticketSignature === JSON.stringify(ticket)
            );
        },
        /** Another cashier's ticket: what this one left open is not theirs. */
        forget() {
            unresolved.value = false;
        },
        /** The sale went through (or was dropped): the next checkout gets a new key. */
        settle() {
            store.set(null);
            unresolved.value = false;
        },
        /**
         * Drops the key only while the stored attempt still carries this
         * send's claim: if another send (e.g. another tab) reused the key
         * since, that send may have been recorded, so the key stays.
         */
        release(claim: string) {
            const latest = (store.latest ?? store.get)();
            if (latest?.claim === claim) store.set(null);
        },
    };
}

/**
 * The checkout attempt in progress: the key a ticket was (or is being)
 * sent with, and that ticket's signature.
 */
export interface CheckoutAttempt {
    idempotencyKey: string;
    ticketSignature: string;
    /** Set on every send of the key (#420): who last sent it. */
    claim?: string;
}

/**
 * Where the attempt is kept. The register keeps it in the cart store, which
 * saves it with the basket (#23 review): after a refresh or crash mid-sale
 * the same ticket is retried with the same key, so the server replays the
 * sale it already recorded instead of charging it again.
 */
export interface AttemptStore {
    get(): CheckoutAttempt | null;
    set(attempt: CheckoutAttempt | null): void;
    /** The attempt as last saved by any tab; `get` when absent. */
    latest?(): CheckoutAttempt | null;
}

function memoryAttemptStore(): AttemptStore {
    let attempt: CheckoutAttempt | null = null;
    return {
        get: () => attempt,
        set: (next) => {
            attempt = next;
        },
    };
}

interface CartLike {
    lock(): void;
    unlock(): void;
    clear(): void;
}

/**
 * Sends `POST /sales` for the current ticket.
 *
 * While the request is in flight the cart is locked, so the ticket that is
 * charged is the ticket that is cleared. On success the receipt is shown
 * from the server's response only (the server also credits the shift's
 * drawer, issue #2); on failure the cart is left as it was and the error is
 * rethrown for the checkout modal to show, with Retry reusing the same key.
 *
 * Two answers settle the ticket without being a fresh sale:
 * - 409 SALE_003 with a stored receipt: the first try did commit (its
 *   response was lost) and the retry was tendered differently. The stored
 *   sale stands, with its original payment; it is returned as
 *   `alreadyRecorded` so change is settled from its tenders, not the ones
 *   just typed.
 * - A replayed sale that is no longer COMPLETED (voided or refunded since):
 *   the ticket is not cleared. The key is dropped,
 *   so confirming again rings the ticket up as a new sale, and a
 *   `SaleNotCompletedError` explains why.
 */
export function useSaleCheckout(deps: {
    cart: CartLike;
    ticket: () => SaleTicketRequest;
    post: (body: SaleRequest) => Promise<Receipt>;
    generateKey?: () => string;
    /** Keeps the attempt across reloads; in memory when absent. */
    attemptStore?: AttemptStore;
}) {
    const attempt = createCheckoutAttempt(deps.generateKey, deps.attemptStore);
    const inFlight = ref(false);

    async function submit(payment: PaymentRequest): Promise<SaleOutcome> {
        if (inFlight.value) {
            throw new Error('This sale is already being recorded');
        }

        const ticket = deps.ticket();
        const sent = attempt.claim(ticket);
        const body: SaleRequest = {
            ...payment,
            ...ticket,
            idempotencyKey: sent.key,
        };

        inFlight.value = true;
        deps.cart.lock();
        let receipt: Receipt;
        let alreadyRecorded = false;
        try {
            receipt = await deps.post(body);
        } catch (error) {
            const stored = recordedReceipt(error);
            if (!stored) {
                // Drop it so the ticket can be parked or edited freely (#420).
                // A new key that the server only ever refused was never
                // recorded, unless another send has reused it since.
                if (sent.fresh && nothingRecorded(error))
                    attempt.release(sent.claim);
                if (
                    sent.unrecorded &&
                    (isRefusal(error) || nothingRecorded(error))
                )
                    attempt.refuse(sent.claim);
                throw error;
            }
            receipt = stored;
            alreadyRecorded = true;
        } finally {
            deps.cart.unlock();
            inFlight.value = false;
        }

        attempt.settle();

        if (receipt.status !== SaleStatus.COMPLETED) {
            throw new SaleNotCompletedError(receipt);
        }

        deps.cart.clear();
        return { receipt, alreadyRecorded };
    }

    return {
        submit,
        inFlight,
        /** Drops the ticket's key, e.g. when the ticket is voided. */
        discardKey: () => attempt.settle(),
        mayBeRecorded: () => attempt.mayBeRecorded(),
        mayReplay: () => attempt.mayReplay(deps.ticket()),
        forgetUnresolved: () => attempt.forget(),
    };
}

export interface SaleOutcome {
    /** The recorded sale, as the server stored it. */
    receipt: Receipt;
    /**
     * True when this ticket had already been recorded by an earlier try
     * with a different payment: `receipt` holds the original payment.
     */
    alreadyRecorded: boolean;
}

/** A replayed sale that was voided or refunded after it was recorded. */
export class SaleNotCompletedError extends Error {
    constructor(readonly receipt: Receipt) {
        const what =
            receipt.status === SaleStatus.REFUNDED ? 'refunded' : 'voided';
        super(
            `This ticket was already recorded as a sale that has since been ${what}, so nothing was charged. Confirm again to ring it up as a new sale.`,
        );
        this.name = 'SaleNotCompletedError';
    }
}

/**
 * The stored receipt a 409 SALE_003 carries when this cashier's ticket was
 * already recorded with a different payment, or null for any other error.
 */
function recordedReceipt(error: unknown): Receipt | null {
    const body = apiErrorBody(error);
    if (body?.error !== ErrorCode.SALE_IDEMPOTENCY_MISMATCH) return null;
    const details = body.details as { receipt?: Receipt } | null;
    const receipt = details?.receipt;
    return receipt && typeof receipt._id === 'string' ? receipt : null;
}

/** Why a `POST /sales` failed, worded for the cashier. */
export function saleErrorMessage(error: unknown): string {
    if (!isAxiosError(error)) {
        return error instanceof Error ? error.message : 'Sale failed';
    }

    const res = error.response;
    if (!res) {
        return 'No response from the server. The sale may already be recorded: Retry is safe and will not charge twice.';
    }

    const data = res.data as Partial<AppErrorResponse> | undefined;
    const message =
        typeof data?.message === 'string' && data.message
            ? data.message.replace(/\.$/, '')
            : 'Sale failed';

    const code = apiErrorCode(error);
    if (code === ErrorCode.SALE_IN_PROGRESS) return `${message}.`;
    if (code === ErrorCode.SHIFT_NOT_OPEN) {
        return 'Your shift is no longer open, so nothing was charged. Open a shift to continue; the ticket is kept.';
    }
    if (code === ErrorCode.SALE_IDEMPOTENCY_MISMATCH) {
        return `${message}. Check Sales History before charging again.`;
    }
    if (res.status === 400) {
        const short = shortStockText(data);
        if (short)
            return `${message}: ${short}. Remove or reduce them, then retry.`;
        return `${message}. Review the ticket and the total, then retry.`;
    }
    if (res.status >= 500) {
        return `${message}. Retry is safe and will not charge twice.`;
    }
    return `${message}.`;
}

/**
 * Thrown by a `post` that stopped before sending a charge the server could
 * record, e.g. a discount whose manager approval was cancelled after the
 * server refused the unapproved request.
 */
export class SaleNotSentError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'SaleNotSentError';
    }
}

/**
 * True when this send cannot have recorded a sale: a 400 refusal, or
 * `SaleNotSentError`. A 403 `OVERRIDE_INVALID` on the approved retry is
 * not recorded either, but is kept on purpose (conservative and rare: an
 * expired token or a concurrent PIN reset), so parking stays blocked.
 */
function nothingRecorded(error: unknown): boolean {
    const code = apiErrorCode(error);
    return (
        error instanceof SaleNotSentError ||
        isRejectedSale(error) ||
        // Refused before anything is written (#509): the shift is closed or
        // open on another terminal, so the ticket may be parked.
        code === ErrorCode.SHIFT_NOT_OPEN ||
        code === ErrorCode.SHIFT_OTHER_TERMINAL
    );
}

/**
 * True when the API itself refused this send: any typed 4xx but the two that
 * say the key is, or may be, recorded.
 */
function isRefusal(error: unknown): boolean {
    const code = apiErrorCode(error);
    return (
        isAxiosError(error) &&
        !!error.response &&
        error.response.status < 500 &&
        code !== undefined &&
        code !== ErrorCode.SALE_IN_PROGRESS &&
        code !== ErrorCode.SALE_IDEMPOTENCY_MISMATCH
    );
}

/** True when the server refused the sale as invalid (nothing was recorded). */
export function isRejectedSale(error: unknown): boolean {
    return isAxiosError(error) && error.response?.status === 400;
}
