<template>
    <Teleport to="body">
        <Transition
            enter-active-class="transition duration-150 ease-out"
            enter-from-class="opacity-0"
            enter-to-class="opacity-100"
            leave-active-class="transition duration-150 ease-in"
            leave-from-class="opacity-100"
            leave-to-class="opacity-0"
        >
            <div
                v-if="modelValue"
                ref="backdrop"
                :class="[
                    'fixed inset-0 z-50 bg-ink/40 backdrop-blur-sm',
                    area
                        ? 'grid grid-cols-1 content-start justify-items-center px-3 sm:px-4'
                        : 'flex items-center justify-center p-3 sm:p-4',
                ]"
                :style="area ? visibleAreaRows(area) : undefined"
                @mousedown.self="dismiss"
            >
                <Transition
                    enter-active-class="transition duration-200 ease-out"
                    enter-from-class="opacity-0 scale-95"
                    enter-to-class="opacity-100 scale-100"
                    leave-active-class="transition duration-150 ease-in"
                    leave-from-class="opacity-100 scale-100"
                    leave-to-class="opacity-0 scale-95"
                >
                    <div
                        v-if="modelValue"
                        ref="panel"
                        role="dialog"
                        aria-modal="true"
                        :aria-labelledby="labelledBy()"
                        :aria-describedby="
                            subtitle && !$slots.header ? subtitleId : undefined
                        "
                        :aria-label="
                            labelledBy() ? undefined : ariaLabel || undefined
                        "
                        tabindex="-1"
                        :class="[
                            'bg-surface rounded-card w-full shadow-overlay border border-line flex flex-col focus:outline-none',
                            // Over a keyboard (#721): inside the visible
                            // part, 8px clear of its edges.
                            area
                                ? 'row-start-2 self-center max-h-[calc(100%-1rem)] overflow-y-auto overscroll-contain'
                                : 'overflow-hidden',
                            scrollable && !area
                                ? 'max-h-[92vh] supports-[height:100dvh]:max-h-[92dvh]'
                                : '',
                        ]"
                        :style="{ maxWidth }"
                    >
                        <div
                            v-if="
                                title || subtitle || closable || $slots.header
                            "
                            class="flex shrink-0 items-center justify-between px-5 py-3.5 border-b border-line bg-paper"
                        >
                            <div v-if="$slots.header" :id="titleId">
                                <slot name="header" />
                            </div>
                            <div v-else>
                                <h2
                                    v-if="title"
                                    :id="titleId"
                                    class="font-display text-base sm:text-lg font-bold text-ink"
                                >
                                    {{ title }}
                                </h2>
                                <p
                                    v-if="subtitle"
                                    :id="subtitleId"
                                    class="text-xs text-muted mt-0.5"
                                >
                                    {{ subtitle }}
                                </p>
                            </div>
                            <!--
                                A 44px target (#89); the negative margins
                                keep the header as tall as its title.
                            -->
                            <button
                                v-if="closable"
                                type="button"
                                aria-label="Close"
                                data-modal-close
                                class="w-11 h-11 -my-2 -mr-2 ml-2 rounded-control flex items-center justify-center text-muted hover:text-ink hover:bg-line transition-colors shrink-0 focus-ring"
                                @click="dismiss"
                            >
                                <X :size="16" aria-hidden="true" />
                            </button>
                        </div>

                        <div
                            data-modal-body
                            :class="[
                                'p-4 sm:p-5',
                                // min-h-0 lets the body shrink inside the capped
                                // panel and scroll, keeping header and footer
                                // in view (#217). Over a keyboard every
                                // dialog does (#721); with very little room
                                // the whole panel scrolls instead.
                                bodyScroll,
                            ]"
                        >
                            <slot />
                        </div>

                        <div
                            v-if="$slots.footer || error"
                            data-modal-footer
                            class="shrink-0 px-4 sm:px-5 py-3.5 border-t border-line bg-paper flex flex-col gap-3"
                        >
                            <!--
                                A submit or server error, pinned above the
                                buttons so it shows without scrolling (#321).
                                Capped so a phone's body still scrolls.
                            -->
                            <div
                                v-if="error"
                                role="alert"
                                data-modal-error
                                :data-testid="errorTestid || undefined"
                                class="max-h-24 overflow-y-auto p-3 rounded-control border border-danger-border bg-danger-bg text-xs font-semibold text-danger-fg flex items-start gap-2 break-words"
                            >
                                <AlertCircle
                                    class="w-4 h-4 shrink-0 mt-px"
                                    aria-hidden="true"
                                />
                                <span class="min-w-0">{{ error }}</span>
                            </div>
                            <div
                                v-if="$slots.footer"
                                class="flex justify-end gap-2.5 items-center"
                            >
                                <slot name="footer" />
                            </div>
                        </div>
                    </div>
                </Transition>
            </div>
        </Transition>
    </Teleport>
</template>

<script setup lang="ts">
import {
    computed,
    nextTick,
    onBeforeUnmount,
    onMounted,
    useId,
    useSlots,
    useTemplateRef,
    watch,
} from 'vue';
import { AlertCircle, X } from '@lucide/vue';
import {
    focusables,
    isTopmost,
    type ModalEntry,
    pushModal,
    removeModal,
} from './modal-stack';
import {
    COMPACT_HEIGHT,
    useVisibleArea,
    visibleAreaRows,
} from '@/composables/useVisibleArea';

/**
 * A dialog over the page (issues #19, #22): `role="dialog"`, labelled by
 * its title (or header slot) and described by its subtitle. While open, the
 * focus is trapped inside it, the rest of the page is inert, and only the
 * topmost modal answers Escape (see ./modal-stack.ts).
 *
 * - Initial focus: the first element marked `data-autofocus`, else the
 *   first focusable element (the header's close button last), else the
 *   dialog itself. `initialFocus="dialog"` always focuses the dialog, so
 *   a stray Enter presses nothing (the receipt); Tab still moves inside.
 * - On close, the focus goes back to what had it when the modal opened
 *   (see ./modal-stack.ts for when that is gone).
 * - `closable: false` (busy, e.g. a save in flight) hides the close button
 *   and makes Escape and the backdrop do nothing.
 * - While an on-screen keyboard covers the page, the dialog is placed in
 *   the part still visible, its header and footer in view (#721). The
 *   backdrop always covers the whole page.
 */
const props = withDefaults(
    defineProps<{
        modelValue: boolean;
        title?: string;
        subtitle?: string;
        maxWidth?: string;
        closable?: boolean;
        scrollable?: boolean;
        /** The accessible name when there is no title or header slot. */
        ariaLabel?: string;
        /** `dialog`: focus the dialog itself on open, not a control. */
        initialFocus?: 'auto' | 'dialog';
        /**
         * A submit or server error, shown in the footer above the buttons
         * (`role="alert"`, #321). Field errors stay under their fields.
         */
        error?: string | null;
        /** The error row's `data-testid`. */
        errorTestid?: string;
    }>(),
    {
        title: '',
        subtitle: '',
        maxWidth: '32rem',
        closable: true,
        scrollable: false,
        ariaLabel: '',
        initialFocus: 'auto',
        error: null,
        errorTestid: '',
    },
);

const emit = defineEmits<{ (e: 'update:modelValue', value: boolean): void }>();

const slots = useSlots();
const backdrop = useTemplateRef<HTMLElement>('backdrop');
const panel = useTemplateRef<HTMLElement>('panel');
const area = useVisibleArea(
    () => props.modelValue,
    () => backdrop.value,
    () => panel.value,
);
const bodyScroll = computed(() => {
    if (!area.value) {
        return props.scrollable ? 'min-h-0 flex-1 overflow-y-auto' : '';
    }
    return area.value.height < COMPACT_HEIGHT
        ? ''
        : 'min-h-20 flex-1 overflow-y-auto';
});
const titleId = useId();
const subtitleId = useId();

/** A function, not a computed: slots are not reactive. */
function labelledBy(): string | undefined {
    return slots.header || props.title ? titleId : undefined;
}

function close() {
    emit('update:modelValue', false);
}

/** Escape, the backdrop and the close button: ignored while busy. */
function dismiss() {
    if (props.closable) close();
}

const entry: ModalEntry = {
    root: () => backdrop.value,
    panel: () => panel.value,
    closable: () => props.closable,
    close,
    opener: null,
};

function firstFocusTarget(el: HTMLElement): HTMLElement {
    const items = focusables(el);
    return (
        items.find((i) => i.hasAttribute('data-autofocus')) ??
        items.find((i) => !i.hasAttribute('data-modal-close')) ??
        items[0] ??
        el
    );
}

async function open() {
    const active = document.activeElement;
    entry.opener =
        active instanceof HTMLElement && active !== document.body
            ? active
            : null;
    pushModal(entry);
    await nextTick();
    const el = panel.value;
    // A child may already have taken the focus while rendering.
    if (!el || !props.modelValue || el.contains(document.activeElement)) {
        return;
    }
    (props.initialFocus === 'dialog' ? el : firstFocusTarget(el)).focus();
}

watch(
    () => props.modelValue,
    (isOpen) => {
        if (isOpen) void open();
        else removeModal(entry);
    },
    { flush: 'post' },
);

onMounted(() => {
    if (props.modelValue) void open();
});

onBeforeUnmount(() => removeModal(entry));

/** Whether this modal is open and on top of the stack (#572). */
defineExpose({ isTopmost: () => isTopmost(entry) });
</script>
