import { computed, ref, watch } from 'vue';
import { type DiscountInput, DiscountType } from '@grocery-pos/contracts';
import { useCartStore } from '@/stores/cart';
import {
    centavosToPesoInput,
    formatCurrency,
    parsePesos,
} from '@/utils/currency';
import { appliedAmounts, fixedDiscountError, previewSale } from './checkout';

/** A typed peso amount in centavos; 0 means not typed (or not valid) yet. */
function typedCentavos(text: string): number {
    const centavos = parsePesos(text);
    return centavos !== null && centavos > 0 ? centavos : 0;
}

/**
 * The register's discount and the amounts it leads to. The discount is
 * kept with the cart, so it survives leaving the page and a refresh (#23);
 * a FIXED value is centavos, 0 meaning not typed yet.
 */
export function useRegisterDiscount() {
    const cart = useCartStore();

    /** The picked option: 0 (none), a percent, or FIXED. */
    const choice = computed<number | DiscountType.FIXED>(() => {
        const d = cart.discount;
        if (!d) return 0;
        return d.type === DiscountType.FIXED ? DiscountType.FIXED : d.value;
    });
    /** Whether the discount controls are unfolded. */
    const shown = ref(cart.discount !== null);
    /** The typed fixed amount, in pesos. */
    const fixedText = ref(
        cart.discount?.type === DiscountType.FIXED && cart.discount.value
            ? centavosToPesoInput(cart.discount.value)
            : '',
    );
    const fixedError = computed(() =>
        choice.value === DiscountType.FIXED
            ? fixedDiscountError(fixedText.value, cart.subtotal)
            : '',
    );
    /**
     * The amount's inline error. An empty amount says so too (owner decision
     * 2026-12-01): otherwise Tender & Charge is disabled with no reason shown.
     */
    const fixedErrorShown = computed(() =>
        fixedText.value.trim() || !fixedError.value
            ? fixedError.value
            : 'Enter the discount amount, or pick None',
    );

    watch(fixedText, (text) => {
        const d = cart.discount;
        if (d?.type !== DiscountType.FIXED) return;
        cart.setDiscount({ ...d, value: typedCentavos(text) });
    });

    // The discount changed outside this page (another tab, #23 review): show
    // it. Typing here round-trips through the store and changes nothing.
    watch(
        () => cart.discount,
        (d, before) => {
            if (d && !before) shown.value = true;
            if (d?.type !== DiscountType.FIXED) return;
            if (typedCentavos(fixedText.value) !== d.value) {
                fixedText.value = d.value ? centavosToPesoInput(d.value) : '';
            }
        },
        { deep: true },
    );

    const reason = computed({
        get: () => cart.discount?.reason ?? '',
        set: (text: string) => {
            const d = cart.discount;
            if (d) cart.setDiscount({ ...d, reason: text });
        },
    });

    /** The discount as the sale request carries it. */
    const request = computed<DiscountInput | null>(() => {
        const d = cart.discount;
        return d
            ? { type: d.type, value: d.value, reason: d.reason.trim() }
            : null;
    });
    const label = computed(() => {
        const d = cart.discount;
        if (!d || d.value <= 0) return '';
        return d.type === DiscountType.PERCENT
            ? `${d.value}%`
            : formatCurrency(d.value);
    });
    const needsReason = computed(
        () => request.value !== null && !request.value.reason,
    );
    /** For display and tendering only; the server computes the charge. */
    const preview = computed(() => previewSale(cart.subtotal, request.value));
    /** What every total on screen shows, the customer's included. */
    const amounts = computed(() => appliedAmounts(preview.value));

    /**
     * Why the discount can't be charged, for the open checkout dialog, where
     * the panel's own errors are behind it (#710). Null when it can.
     */
    const refusal = computed(() => {
        if (!cart.discount) return null;
        if (fixedErrorShown.value)
            return `Discount amount: ${fixedErrorShown.value}. Close this and change the discount.`;
        if (needsReason.value)
            return 'The discount needs a reason. Close this and type one.';
        if (!preview.value.isChargeable)
            return 'The discount no longer fits this ticket. Close this and change the discount.';
        return null;
    });

    /** Resets the discount's on-page state; the cart holds the discount. */
    function reset() {
        fixedText.value = '';
        shown.value = false;
    }

    /**
     * Applies a choice; 0 drops the discount. Returns the field the cashier
     * has to fill in next, if any.
     */
    function apply(
        next: number | DiscountType.FIXED,
    ): 'amount' | 'reason' | null {
        if (cart.locked) return null;
        if (next === 0) {
            cart.setDiscount(null);
            reset();
            return null;
        }
        const kept = cart.discount?.reason ?? '';
        if (next === DiscountType.FIXED) {
            cart.setDiscount({
                type: DiscountType.FIXED,
                value: typedCentavos(fixedText.value),
                reason: kept,
            });
            return 'amount';
        }
        cart.setDiscount({
            type: DiscountType.PERCENT,
            value: next,
            reason: kept,
        });
        // The reason is required: take the cashier straight to it.
        return kept.trim() ? null : 'reason';
    }

    return {
        choice,
        shown,
        fixedText,
        fixedError,
        fixedErrorShown,
        reason,
        needsReason,
        request,
        label,
        preview,
        amounts,
        refusal,
        apply,
        reset,
    };
}

export type RegisterDiscount = ReturnType<typeof useRegisterDiscount>;
