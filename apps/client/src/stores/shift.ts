import { newUuid } from '@/utils/uuid';
import { savedTerminalLabel } from '@/settings/presentation';
import { computed, ref, watch } from 'vue';
import { isAxiosError } from 'axios';
import { defineStore } from 'pinia';
import api from '@/axios';
import { useOfflineStore } from './offline';
import { useCartStore } from './cart';
import { Color, useUIStore } from './ui';
import { apiErrorBody, apiErrorCode, apiErrorText } from '@/utils/api-error';
import {
    type BillCounts,
    type CashierDrawerMovement,
    type CloseShiftRequest,
    type CurrentShiftResponse,
    type CurrentShiftView,
    type DrawerMovementRequest,
    ErrorCode,
    shiftOtherTerminalMessage,
    type ShiftOtherTerminalDetails,
    type LastClosedResponse,
    type OpenShiftRequest,
    ShiftStatus,
    type ZReadReport,
} from '@grocery-pos/contracts';

/**
 * Where older builds kept the whole shift in the browser (issue #2). The
 * shift now lives on the server; these are removed once, on load, so a
 * stale local shift can never be read again.
 */
export const LEGACY_SHIFT_STORAGE_KEYS = [
    'grocery_pos_active_shift',
    'grocery_pos_active_shift_v2',
];

function clearLegacyShiftStorage(): void {
    try {
        for (const key of LEGACY_SHIFT_STORAGE_KEYS) {
            localStorage.removeItem(key);
        }
    } catch {
        // Storage unavailable: nothing to clean up.
    }
}

/**
 * A response that arrived after the store was reset (logout): it belongs
 * to the previous user and was dropped.
 */
export class StaleResponseError extends Error {
    constructor() {
        super('Logged out before the server answered');
        this.name = 'StaleResponseError';
    }
}

/**
 * The API's message on a failed request as one line (its detail list
 * when it sent one, a network error without a response), or `fallback`.
 * Same rules as `apiErrorMessages` (issue #18).
 */
export function apiErrorMessage(error: unknown, fallback: string): string {
    return apiErrorText(error, fallback);
}

/** `details.terminal` of a SHIFT_OTHER_TERMINAL refusal, if present. */
function otherTerminalLabel(error: unknown): string | undefined {
    const details = apiErrorBody(error)?.details as
        Partial<ShiftOtherTerminalDetails> | null | undefined;
    return typeof details?.terminal === 'string' ? details.terminal : undefined;
}

/**
 * The cashier's shift, as the server holds it (issue #2). Nothing here is
 * computed or stored locally: every figure comes from an API response.
 * While the shift is open the server is blind to the cashier (no expected
 * cash or variance); the Z-read arrives only after the count is submitted.
 */
export const useShiftStore = defineStore('shift', () => {
    clearLegacyShiftStorage();

    /** The caller's open shift, or null. */
    const activeShift = ref<CurrentShiftView | null>(null);
    /** True once the server has answered whether a shift is open. */
    const loaded = ref(false);
    /** True when the last shift check failed and nothing is known (#167). */
    const loadError = ref(false);

    /**
     * The open shift's refusal on this browser (#509): it is bound to the
     * terminal that opened it, so here nothing may be sold, moved or
     * closed. Null when the shift may be used here (or there is none).
     */
    const otherTerminalNotice = computed(() =>
        activeShift.value && activeShift.value.onThisTerminal === false
            ? shiftOtherTerminalMessage(activeShift.value.terminal)
            : null,
    );

    const shiftInOpen = ref(false);
    const drawerAction = ref<CashierDrawerMovement | null>(null);
    const shiftOutOpen = ref(false);
    /** The Z-read on screen. Closing the modal only hides it. */
    const zRead = ref<ZReadReport | null>(null);

    // Bumped by reset(): a response to a request made before logout must
    // not repopulate the store for the next user. Every request captures it
    // and drops its result if it changed.
    let generation = 0;
    let drawerAttempt: {
        signature: string;
        request: DrawerMovementRequest;
    } | null = null;
    watch(
        drawerAction,
        () => {
            drawerAttempt = null;
        },
        { flush: 'sync' },
    );

    function setShift(shift: CurrentShiftView | null) {
        activeShift.value = shift;
        loaded.value = true;
        loadError.value = false;
    }

    /** Reads the caller's open shift from the server. */
    async function fetchCurrent(): Promise<CurrentShiftView | null> {
        const gen = generation;
        try {
            const res = await api.get<CurrentShiftResponse>('/shifts/current');
            if (gen === generation) setShift(res.data.shift);
        } catch (cause) {
            const offline = useOfflineStore();
            if (gen === generation && offline.ready && offline.state?.lease) {
                offline.setConnection(false);
                setShift(offline.state.lease.shift);
            } else {
                if (gen === generation) loadError.value = true;
                throw cause;
            }
        }
        return activeShift.value;
    }

    /**
     * The shift was closed elsewhere (an ADMIN force-closed it) or never
     * opened: drop it, so the register asks for a new one.
     */
    function shiftClosedElsewhere() {
        setShift(null);
        drawerAction.value = null;
        shiftOutOpen.value = false;
    }

    /**
     * The server says the shift is open on another terminal (#509), e.g.
     * bound there after this page loaded: mark it so, close the drawer and
     * close dialogs, and re-read it. The layout then shows the notice.
     */
    function shiftOnOtherTerminal(terminal?: string) {
        if (activeShift.value)
            activeShift.value = {
                ...activeShift.value,
                ...(terminal ? { terminal } : {}),
                onThisTerminal: false,
            };
        drawerAction.value = null;
        shiftOutOpen.value = false;
        void fetchCurrent().catch(() => undefined);
    }

    /** Handles a refusal that means this page's shift is not usable here. */
    function onShiftRefusal(error: unknown) {
        const code = apiErrorCode(error);
        if (code === ErrorCode.SHIFT_NOT_OPEN) shiftClosedElsewhere();
        else if (code === ErrorCode.SHIFT_OTHER_TERMINAL)
            shiftOnOtherTerminal(otherTerminalLabel(error));
    }

    /** Opens a shift with the counted float. The server adds it up. */
    async function openShift(counts: BillCounts): Promise<CurrentShiftView> {
        const gen = generation;
        try {
            const res = await api.post<CurrentShiftView>('/shifts', {
                counts,
                // No label saved: send none, the server stores none.
                ...(savedTerminalLabel.value
                    ? { terminal: savedTerminalLabel.value }
                    : {}),
            } satisfies OpenShiftRequest);
            if (gen !== generation) throw new StaleResponseError();
            setShift(res.data);
        } catch (error) {
            if (gen !== generation) throw new StaleResponseError();
            // Already open (another tab, or a lost response): resume it.
            if (apiErrorCode(error) !== ErrorCode.SHIFT_ALREADY_OPEN) {
                throw error;
            }
            if (!(await fetchCurrent())) throw error;
        }
        shiftInOpen.value = false;
        return activeShift.value!;
    }

    /** Records a cash in or cash drop. Drops are not checked here. */
    async function recordDrawer(
        type: CashierDrawerMovement,
        amount: number,
        reason: string,
    ): Promise<void> {
        const gen = generation;
        const shiftId = activeShift.value?._id;
        if (!shiftId)
            throw new Error('Open a shift before recording a drawer movement');
        const signature = JSON.stringify([shiftId, type, amount, reason]);
        if (drawerAttempt?.signature !== signature) {
            drawerAttempt = {
                signature,
                request: {
                    shiftId,
                    type,
                    amount,
                    reason,
                    idempotencyKey: newUuid(),
                },
            };
        }
        const attempt = drawerAttempt;
        try {
            const res = await api.post<CurrentShiftView>(
                '/shifts/current/drawer',
                attempt.request,
            );
            if (gen !== generation) throw new StaleResponseError();
            if (drawerAttempt === attempt) drawerAttempt = null;
            // A successful replay may belong to a shift closed after the
            // original movement. Never restore that shift as an open drawer.
            if (res.data.status === ShiftStatus.OPEN) setShift(res.data);
            else {
                await fetchCurrent();
                if (gen !== generation) throw new StaleResponseError();
            }
        } catch (error) {
            if (gen !== generation) throw new StaleResponseError();
            // Network failures and 5xx may have lost a committed answer.
            // A definite 4xx refusal, or changed normalized body, starts anew.
            if (
                isAxiosError(error) &&
                error.response &&
                error.response.status < 500 &&
                drawerAttempt === attempt
            )
                drawerAttempt = null;
            onShiftRefusal(error);
            throw error;
        }
    }

    /**
     * Submits the blind closing count. The server computes expected cash
     * and returns the Z-read it stored, which is then shown.
     */
    async function closeShift(
        counts: BillCounts,
        parkedChoice?: 'carry' | 'discard',
    ): Promise<ZReadReport> {
        const closeGeneration = generation;
        const offline = useOfflineStore();
        if (offline.state?.lease || offline.pending.length)
            await offline.beforeClose();
        if (closeGeneration !== generation) throw new StaleResponseError();
        const cart = useCartStore();
        if (cart.parked.length && !parkedChoice)
            throw new Error(
                'Choose whether to discard parked tickets or move them to the next shift.',
            );
        if (cart.parked.length && (cart.locked || cart.attempt))
            throw new Error(
                'Finish the current checkout before closing a shift with parked tickets.',
            );
        const managingParked = cart.parked.length > 0;
        if (managingParked) cart.lock();
        const gen = generation;
        let report: ZReadReport;
        try {
            report = (
                await api.post<ZReadReport>('/shifts/current/close', {
                    counts,
                } satisfies CloseShiftRequest)
            ).data;
        } catch (error) {
            if (gen !== generation) throw new StaleResponseError();
            onShiftRefusal(error);
            throw error;
        } finally {
            if (gen === generation && managingParked) cart.unlock();
        }
        // Logged out meanwhile: this report is not for whoever is here now.
        if (gen !== generation) throw new StaleResponseError();
        setShift(null);
        shiftOutOpen.value = false;
        zRead.value = report;
        if (managingParked && parkedChoice) {
            try {
                cart.finishParkedShift(parkedChoice);
            } catch {
                // Closing the server shift succeeded. Never imply it failed or discard unsaved drafts.
                useUIStore().queueMessage(
                    Color.ERROR,
                    'Shift closed, but parked tickets could not be updated. They are kept; review them before your next shift.',
                );
            }
        }
        return report;
    }

    /**
     * Shows the caller's most recently closed shift's Z-read. False when
     * there is none yet.
     */
    async function showLastReport(): Promise<boolean> {
        const gen = generation;
        const res = await api.get<LastClosedResponse>('/shifts/last-closed');
        // Logged out meanwhile: never show one cashier's report to the next.
        if (gen !== generation) return false;
        zRead.value = res.data.report;
        return res.data.report !== null;
    }

    /** Forgets everything, e.g. on logout. The server shift stays open. */
    function reset() {
        generation++;
        drawerAttempt = null;
        activeShift.value = null;
        loaded.value = false;
        loadError.value = false;
        shiftInOpen.value = false;
        drawerAction.value = null;
        shiftOutOpen.value = false;
        zRead.value = null;
    }

    async function goToRegister() {
        if (activeShift.value) {
            const { default: router } = await import('@/router');
            void router.push({ name: 'Sell' });
            return;
        }
        shiftInOpen.value = true;
    }

    return {
        activeShift,
        otherTerminalNotice,
        loaded,
        loadError,
        shiftInOpen,
        drawerAction,
        shiftOutOpen,
        zRead,
        fetchCurrent,
        openShift,
        recordDrawer,
        closeShift,
        showLastReport,
        shiftClosedElsewhere,
        shiftOnOtherTerminal,
        onShiftRefusal,
        reset,
        goToRegister,
    };
});
