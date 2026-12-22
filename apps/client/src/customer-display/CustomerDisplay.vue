<template>
    <!--
        The customer's screen (#603): read only, no controls and no
        scrollbars. Sizes are in vmin, so the same page suits a small POS
        LCD and a large monitor, upright too.
    -->
    <main
        class="h-dvh w-screen overflow-hidden cursor-none select-none bg-paper text-ink"
        :data-screen="state.screen"
    >
        <p role="status" class="sr-only">{{ announcement }}</p>

        <!-- Idle -->
        <div
            v-if="state.screen === 'idle'"
            class="h-full flex flex-col items-center justify-center gap-[4vmin] p-[6vmin] text-center bg-leaf-800 text-white"
        >
            <h1
                v-if="storeName"
                class="font-display font-[800] text-[clamp(1.75rem,9vmin,8rem)] leading-tight tracking-tight line-clamp-3 wrap-anywhere"
                data-testid="store-name"
            >
                {{ storeName }}
            </h1>
            <p
                class="font-display font-bold text-[clamp(1.5rem,7vmin,6rem)] text-citrus-400"
            >
                Welcome!
            </p>
        </div>

        <!-- Ringing up -->
        <div v-else-if="state.screen === 'basket'" class="h-full flex flex-col">
            <ol
                ref="list"
                class="relative flex-1 min-h-0 overflow-hidden px-[2vmin] py-[1.5vmin]"
                data-testid="lines"
            >
                <li
                    v-for="(line, i) in state.lines"
                    :key="i"
                    class="grid grid-cols-[minmax(0,1fr)_auto_auto] portrait:grid-cols-[minmax(0,1fr)_auto] items-center gap-x-[4vmin] px-[2.5vmin] py-[1.6vmin] border-b border-line text-[clamp(1.25rem,5vmin,3.5rem)] leading-tight transition-colors"
                    :class="
                        i === state.active
                            ? 'bg-citrus-100 rounded-card font-bold'
                            : ''
                    "
                    :data-active="i === state.active ? '' : undefined"
                >
                    <span
                        class="line-clamp-2 portrait:line-clamp-3 wrap-anywhere"
                        >{{ line.name }}</span
                    >
                    <span
                        class="num text-right text-muted whitespace-nowrap portrait:row-start-2 portrait:col-start-1 portrait:text-left"
                        >{{ quantityText(line) }}</span
                    >
                    <span
                        class="num text-right whitespace-nowrap min-w-[26vmin] portrait:row-span-2 portrait:col-start-2 portrait:row-start-1"
                        >{{
                            line.quantity ? formatCurrency(line.amount) : ''
                        }}</span
                    >
                </li>
            </ol>
            <div
                class="shrink-0 bg-leaf-800 text-white px-[4.5vmin] py-[2.5vmin]"
            >
                <p
                    v-if="state.discount"
                    class="flex items-baseline justify-between gap-[4vmin] text-[clamp(1.25rem,5vmin,3.5rem)] font-bold text-citrus-400"
                    data-testid="discount"
                >
                    <span>Discount</span>
                    <span class="num whitespace-nowrap">{{
                        formatCurrency(-state.discount)
                    }}</span>
                </p>
                <p
                    class="flex flex-wrap items-baseline justify-between gap-x-[4vmin]"
                    data-testid="total"
                >
                    <span class="text-[clamp(1.5rem,7vmin,5rem)] font-bold"
                        >Total</span
                    >
                    <span
                        class="ml-auto font-display num font-[800] text-[clamp(2.25rem,12vmin,8.5rem)] leading-none tracking-tight whitespace-nowrap"
                        >{{ formatCurrency(state.total) }}</span
                    >
                </p>
            </div>
        </div>

        <!-- Paying by GCash -->
        <div
            v-else-if="state.screen === 'gcash'"
            class="h-full flex portrait:flex-col items-center justify-center bg-white text-center [--qr:min(82vmin,49vw)] portrait:[--qr:min(82vw,60vh)]"
        >
            <!--
                A QR needs 4 modules of white all round, and the picture may
                be cropped to its very edge: 11% of its side is 4 modules of
                any QR from 37 across, smaller than a GCash payload makes.
            -->
            <img
                v-if="qr"
                :src="gcashQrSrc(qr)"
                alt="GCash QR code"
                class="shrink-0 size-(--qr) m-[calc(var(--qr)*0.11)] object-contain"
                data-testid="gcash-qr"
            />
            <p class="min-w-0 flex-1 portrait:flex-none" data-testid="gcash">
                <span
                    class="block text-[clamp(1.5rem,7vmin,5rem)] font-bold text-muted"
                    >Pay</span
                >
                <span
                    class="block font-display num font-[800] tracking-tight whitespace-nowrap"
                    :class="
                        qr
                            ? 'text-[min(8vmin,5.4vw)] portrait:text-[11vmin]'
                            : 'text-[12vmin]'
                    "
                    >{{ formatCurrency(state.amount) }}</span
                >
                <span class="block text-[clamp(1.5rem,7vmin,5rem)] font-bold"
                    >via GCash</span
                >
            </p>
        </div>

        <!-- Paid -->
        <div
            v-else
            class="h-full flex flex-col justify-center gap-[3vmin] px-[6vmin] py-[4vmin] landscape:px-[10vw]"
        >
            <h1
                class="font-display font-[800] text-center text-[clamp(1.75rem,8vmin,6rem)] leading-tight text-success-fg"
            >
                Thank you!
            </h1>
            <dl class="text-[clamp(1.25rem,7vmin,5rem)]" data-testid="paid">
                <div
                    v-for="row in paidRows"
                    :key="row.label"
                    class="flex flex-wrap items-baseline justify-between gap-x-[4vmin] py-[1.2vmin] border-b border-line"
                    :class="
                        row.strong
                            ? 'font-[800] font-display text-[clamp(1.75rem,11vmin,8rem)] leading-tight'
                            : ''
                    "
                >
                    <dt>{{ row.label }}</dt>
                    <dd class="ml-auto num whitespace-nowrap">
                        {{ formatCurrency(row.amount) }}
                    </dd>
                </div>
            </dl>
            <p class="text-center text-muted text-[clamp(1rem,3.6vmin,2.5rem)]">
                This is not an official receipt.
            </p>
        </div>
    </main>
</template>

<script setup lang="ts">
import {
    computed,
    nextTick,
    onBeforeUnmount,
    onMounted,
    useTemplateRef,
    watch,
} from 'vue';
import {
    type CustomerDisplayLine,
    formatQuantity,
    UnitOfMeasure,
} from '@grocery-pos/contracts';
import { gcashQrSrc } from '@/utils/gcash-qr-src';
import { formatCurrency } from '@/utils/currency';
import { GO_FULL_SCREEN } from './open-window';
import { useDisplayFeed } from './useDisplayFeed';

const { state, storeName, qr } = useDisplayFeed();
const list = useTemplateRef<HTMLElement>('list');

/** A weighed item waits for its weight with no figures (#547). */
function quantityText({ quantity, unit }: CustomerDisplayLine): string {
    if (quantity) return formatQuantity(quantity, unit);
    return unit === UnitOfMeasure.L ? 'Measuring…' : 'Weighing…';
}

const paidRows = computed(() => {
    const s = state.value;
    if (s.screen !== 'paid') return [];
    const rows: { label: string; amount: number; strong?: boolean }[] = [
        { label: 'Total', amount: s.total },
    ];
    if (s.cash !== null) rows.push({ label: 'Cash received', amount: s.cash });
    if (s.gcash !== null)
        rows.push({ label: 'Paid by GCash', amount: s.gcash });
    // Change comes out of cash; without any there is none to give.
    if (s.cash !== null)
        rows.push({ label: 'Change', amount: s.change, strong: true });
    return rows;
});

/** One short sentence per change, for a screen reader. */
const announcement = computed(() => {
    const s = state.value;
    switch (s.screen) {
        case 'idle':
            return 'Welcome!';
        case 'basket': {
            const line = s.active === null ? undefined : s.lines[s.active];
            const item = line ? `${line.name}, ${quantityText(line)}. ` : '';
            return `${item}Total ${formatCurrency(s.total)}`;
        }
        case 'gcash':
            return `Pay ${formatCurrency(s.amount)} via GCash`;
        default:
            return paidRows.value
                .map((r) => `${r.label} ${formatCurrency(r.amount)}`)
                .join('. ');
    }
});

/** The highlighted line stays in view; with none, the newest (the last). */
async function reveal() {
    await nextTick();
    const el = list.value;
    if (!el) return;
    const line =
        el.querySelector<HTMLElement>('[data-active]') ??
        (el.lastElementChild as HTMLElement | null);
    if (!line) return;
    const bottom = line.offsetTop + line.offsetHeight;
    if (bottom > el.scrollTop + el.clientHeight)
        el.scrollTop = bottom - el.clientHeight;
    else if (line.offsetTop < el.scrollTop)
        el.scrollTop = line.previousElementSibling ? line.offsetTop : 0;
}
watch(state, reveal, { flush: 'post' });

/** Full screen, on a click here or one lent by the register. */
async function goFullScreen() {
    try {
        if (!document.fullscreenElement)
            await document.documentElement.requestFullscreen();
    } catch {
        // It stays a window.
    }
}
/**
 * A key typed here was meant for the register: a scanner types wherever the
 * focus is, and opening or touching this screen takes it. Chrome lets a page
 * bring its opener forward only by naming it in `window.open` after a key or
 * a click (`opener.focus()` does nothing), and leaves full screen then, so
 * this is never done for a click.
 */
function focusRegister(event: KeyboardEvent) {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key.length !== 1 && event.key !== 'Enter') return;
    try {
        const register = window.opener as Window | null;
        if (register && !register.closed && register.name)
            window.open('', register.name);
    } catch {
        // Opened by hand, or the register went elsewhere.
    }
}

const onClick = () => void goFullScreen();
/** The register's button lends its click to this window (`open-window.ts`). */
function onMessage({ origin, source, data }: MessageEvent<unknown>) {
    if (
        origin === window.location.origin &&
        source !== null &&
        source === window.opener &&
        data === GO_FULL_SCREEN
    )
        void goFullScreen();
}
const onResize = () => void reveal();
onMounted(() => {
    window.addEventListener('click', onClick);
    window.addEventListener('message', onMessage);
    window.addEventListener('keydown', focusRegister);
    window.addEventListener('resize', onResize);
});
onBeforeUnmount(() => {
    window.removeEventListener('click', onClick);
    window.removeEventListener('message', onMessage);
    window.removeEventListener('keydown', focusRegister);
    window.removeEventListener('resize', onResize);
});
</script>
