<template>
    <div ref="root" class="flex-1 overflow-y-auto bg-paper p-4 sm:p-6 lg:p-8">
        <PageFrame :description="`Welcome back, ${userName}!`">
            <section
                class="bg-surface rounded-card border border-line shadow-card p-5 sm:p-6"
                aria-labelledby="shift-hero-heading"
                data-testid="shift-hero"
                :aria-busy="!shiftStore.loaded && !shiftStore.loadError"
            >
                <div
                    v-if="!shiftStore.loaded && shiftStore.loadError"
                    class="flex flex-wrap items-center gap-3"
                    data-testid="shift-load-error"
                    role="alert"
                >
                    <h2
                        id="shift-hero-heading"
                        class="font-display text-lg font-bold text-danger-fg"
                    >
                        Could not check your shift.
                    </h2>
                    <BaseButton
                        variant="outline"
                        class="min-h-11 min-w-11"
                        data-testid="shift-retry"
                        :loading="retrying"
                        @click="retry"
                    >
                        Retry
                    </BaseButton>
                </div>
                <div
                    v-else-if="!shiftStore.loaded"
                    class="flex items-center gap-3 text-muted"
                    data-testid="shift-loading"
                    role="status"
                >
                    <Spinner size="sm" />
                    <h2
                        id="shift-hero-heading"
                        class="font-display text-lg font-bold text-ink"
                    >
                        Checking your shift…
                    </h2>
                </div>

                <template v-else>
                    <div class="flex flex-wrap items-start gap-4">
                        <div
                            class="w-11 h-11 rounded-control flex items-center justify-center shrink-0"
                            :class="
                                shift
                                    ? 'bg-leaf-50 text-leaf-700'
                                    : 'bg-paper text-muted'
                            "
                        >
                            <Clock class="w-5 h-5" />
                        </div>
                        <div class="min-w-0 flex-1">
                            <h2
                                id="shift-hero-heading"
                                class="font-display text-xl font-bold text-ink"
                                data-testid="shift-status"
                            >
                                {{ shift ? 'Shift open' : 'No open shift' }}
                            </h2>
                            <dl
                                v-if="shift"
                                class="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-3"
                            >
                                <div>
                                    <dt class="text-muted">Opened at</dt>
                                    <dd
                                        class="font-bold text-ink"
                                        data-testid="shift-opened-at"
                                    >
                                        {{
                                            formatStoreDateTime(shift.openedAt)
                                        }}
                                    </dd>
                                </div>
                                <div>
                                    <dt class="text-muted">Open for</dt>
                                    <dd
                                        class="font-bold text-ink"
                                        data-testid="shift-duration"
                                    >
                                        {{ openFor }}
                                    </dd>
                                </div>
                                <div>
                                    <dt class="text-muted">Terminal</dt>
                                    <dd class="font-bold text-ink">
                                        {{ terminalDisplay(shift.terminal) }}
                                    </dd>
                                </div>
                            </dl>
                            <p
                                v-if="shiftStore.otherTerminalNotice"
                                class="mt-3 rounded-control border border-warning-border bg-warning-bg px-3 py-2 text-sm font-bold text-warning-fg"
                                role="alert"
                                data-testid="shift-other-terminal"
                            >
                                {{ shiftStore.otherTerminalNotice }}
                            </p>
                            <p
                                v-else-if="!shift"
                                class="mt-1 text-sm text-muted"
                            >
                                Count your opening float to start selling.
                            </p>
                        </div>
                    </div>
                </template>

                <div class="mt-5 flex flex-wrap gap-3">
                    <template v-if="shiftStore.loaded">
                        <BaseButton
                            v-if="shift && !shiftStore.otherTerminalNotice"
                            variant="accent"
                            size="lg"
                            class="min-h-11 min-w-11"
                            data-testid="go-to-register"
                            :aria-keyshortcuts="REGISTER_KEYS.GO_TO_REGISTER"
                            @click="router.push({ name: 'Sell' })"
                        >
                            <template #icon>
                                <ShoppingCart class="w-5 h-5" />
                            </template>
                            Go to register
                            <span class="hidden sm:inline-flex"
                                ><KeyHint>{{
                                    REGISTER_KEYS.GO_TO_REGISTER
                                }}</KeyHint></span
                            >
                        </BaseButton>
                        <BaseButton
                            v-else-if="!shift"
                            variant="accent"
                            size="lg"
                            class="min-h-11 min-w-11"
                            data-testid="start-shift"
                            :aria-keyshortcuts="REGISTER_KEYS.GO_TO_REGISTER"
                            @click="shiftStore.shiftInOpen = true"
                        >
                            <template #icon>
                                <Banknote class="w-5 h-5" />
                            </template>
                            Start shift
                            <span class="hidden sm:inline-flex"
                                ><KeyHint>{{
                                    REGISTER_KEYS.GO_TO_REGISTER
                                }}</KeyHint></span
                            >
                        </BaseButton>
                        <BaseButton
                            v-if="shift && !shiftStore.otherTerminalNotice"
                            variant="outline"
                            size="lg"
                            class="min-h-11 min-w-11"
                            data-testid="end-shift"
                            @click="shiftStore.shiftOutOpen = true"
                        >
                            <template #icon>
                                <Calculator class="w-5 h-5" />
                            </template>
                            End shift
                        </BaseButton>
                    </template>
                    <BaseButton
                        variant="outline"
                        size="lg"
                        class="min-h-11 min-w-11"
                        data-testid="last-shift-report"
                        :aria-keyshortcuts="REGISTER_KEYS.LAST_ZREAD"
                        :loading="loadingReport"
                        @click="showLastReport"
                    >
                        <template #icon>
                            <FileText class="w-5 h-5" />
                        </template>
                        Last Z-read
                        <span class="hidden sm:inline-flex"
                            ><KeyHint>{{
                                REGISTER_KEYS.LAST_ZREAD
                            }}</KeyHint></span
                        >
                    </BaseButton>
                </div>
            </section>
        </PageFrame>
    </div>
</template>

<script setup lang="ts">
import {
    computed,
    nextTick,
    onBeforeUnmount,
    onMounted,
    ref,
    watch,
} from 'vue';
import { terminalDisplay } from '@grocery-pos/contracts';
import { useRouter } from 'vue-router';
import {
    Banknote,
    Calculator,
    Clock,
    FileText,
    ShoppingCart,
} from '@lucide/vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import PageFrame from '@/components/ui/PageFrame.vue';
import Spinner from '@/components/ui/Spinner.vue';
import KeyHint from '@/components/ui/KeyHint.vue';
import {
    REGISTER_KEYS,
    useRegisterShortcuts,
} from '@/composables/useRegisterShortcuts';
import { useAuthStore } from '@/stores/auth';
import { apiErrorMessage, useShiftStore } from '@/stores/shift';
import { Color, useUIStore } from '@/stores/ui';
import { formatStoreDateTime } from '@/utils/datetime';
import { formatShiftDuration } from './shift-duration';

// Blind until the count is submitted (issue #2): no drawer or sales figures.
const router = useRouter();
const authStore = useAuthStore();
const shiftStore = useShiftStore();
const uiStore = useUIStore();

const userName = computed(() => authStore.user?.username ?? 'seller');
const shift = computed(() => shiftStore.activeShift);
const loadingReport = ref(false);
const retrying = ref(false);

async function retry() {
    retrying.value = true;
    try {
        await shiftStore.fetchCurrent();
    } catch {
        // loadError stays set; the inline error keeps its Retry.
    } finally {
        retrying.value = false;
    }
}

const now = ref(Date.now());
let timer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
    timer = setInterval(() => (now.value = Date.now()), 30_000);
});
onBeforeUnmount(() => clearInterval(timer));

const openFor = computed(() =>
    shift.value ? formatShiftDuration(shift.value.openedAt, now.value) : '',
);

const root = ref<HTMLElement | null>(null);
const canGoToRegister = computed(
    () => shiftStore.loaded && !!shift.value && !shiftStore.otherTerminalNotice,
);
const canStartShift = computed(() => shiftStore.loaded && !shift.value);

/**
 * Initial focus (#642, owner decision 2026-12-08): the first time the
 * shift is known, Go to register or Start shift takes the focus, unless
 * the cashier already moved it (or a dialog is on top). Once only.
 */
let initialFocusDone = false;
function focusPrimary() {
    const active = document.activeElement;
    if (active && active !== document.body) return;
    root.value
        ?.querySelector<HTMLElement>(
            '[data-testid="go-to-register"], [data-testid="start-shift"]',
        )
        ?.focus();
}
watch(
    () => shiftStore.loaded,
    async (loaded) => {
        if (!loaded || initialFocusDone) return;
        initialFocusDone = true;
        await nextTick();
        focusPrimary();
    },
    { immediate: true },
);

// Alt+G and Alt+Z (#642): only where the button would work.
useRegisterShortcuts({
    [REGISTER_KEYS.GO_TO_REGISTER]: {
        when: () => canGoToRegister.value || canStartShift.value,
        run: () => {
            if (canGoToRegister.value) void router.push({ name: 'Sell' });
            else shiftStore.shiftInOpen = true;
        },
    },
    [REGISTER_KEYS.LAST_ZREAD]: {
        when: () => !loadingReport.value,
        run: showLastReport,
    },
});

async function showLastReport() {
    loadingReport.value = true;
    try {
        if (!(await shiftStore.showLastReport())) {
            uiStore.queueMessage(Color.INFO, 'No closed shift yet');
        }
    } catch (err) {
        uiStore.queueMessage(
            Color.ERROR,
            apiErrorMessage(err, 'Could not load the last shift report'),
        );
    } finally {
        loadingReport.value = false;
    }
}
</script>
