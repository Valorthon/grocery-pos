<template>
    <div v-if="wide" class="flex flex-wrap items-center gap-2">
        <button
            v-for="action in actions"
            :key="action.id"
            type="button"
            class="min-h-11 min-w-11 px-3 py-2 rounded-control border text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors focus-ring disabled:opacity-40"
            :class="BUTTON_TONES[action.tone]"
            :title="action.title"
            :aria-label="action.iconOnly ? action.label : undefined"
            :disabled="action.disabled"
            :aria-keyshortcuts="action.shortcut"
            :data-testid="action.id"
            @click="action.run()"
        >
            <component
                :is="action.icon"
                v-if="action.icon"
                :class="action.iconOnly ? 'w-4 h-4' : 'w-3.5 h-3.5'"
                aria-hidden="true"
            />
            <span v-if="!action.iconOnly">{{ action.label }}</span>
            <span v-if="action.shortcut" class="hidden sm:inline-flex"
                ><KeyHint>{{ action.shortcut }}</KeyHint></span
            >
        </button>
    </div>
    <BaseDropdown
        v-else
        v-model="open"
        align="right"
        width-class="w-56"
        floating
        class="shrink-0"
    >
        <template #trigger="{ trigger }">
            <button
                ref="triggerRef"
                v-bind="trigger"
                class="min-h-11 px-3 py-2 rounded-control bg-surface hover:bg-paper border border-line-strong text-ink text-xs font-bold inline-flex items-center gap-1.5 focus-ring"
                data-testid="register-actions"
            >
                Actions
                <ChevronDown class="w-3.5 h-3.5" aria-hidden="true" />
            </button>
        </template>
        <template #menu>
            <button
                v-for="action in menuActions"
                :key="action.id"
                type="button"
                role="menuitem"
                class="w-full min-h-11 px-3 py-1 rounded-lg flex items-center gap-2 text-left text-sm font-semibold transition-colors focus-ring disabled:opacity-50 disabled:cursor-not-allowed"
                :class="ITEM_TONES[action.tone]"
                :disabled="action.disabled"
                :aria-keyshortcuts="action.shortcut"
                :data-testid="action.id"
                data-register-action
                @click="choose(action)"
            >
                <component
                    :is="action.icon"
                    v-if="action.icon"
                    class="w-4 h-4"
                    aria-hidden="true"
                />
                <span>{{ action.label }}</span>
            </button>
        </template>
    </BaseDropdown>
</template>

<script setup lang="ts">
/**
 * The register's occasional actions: buttons from `sm`, one "Actions" menu
 * below it, where the buttons took the ticket's room (#702). Picking an
 * item puts the focus on the trigger before the action runs, so a dialog
 * it opens has somewhere to give the focus back to.
 */
import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue';
import { ChevronDown } from '@lucide/vue';
import BaseDropdown from '@/components/ui/BaseDropdown.vue';
import KeyHint from '@/components/ui/KeyHint.vue';
import { SM_QUERY } from '@/components/ui/filter-bar';
import { anyModalOpen } from '@/components/ui/modal-stack';
import { useMediaQuery } from '@/composables/useMediaQuery';
import type { RegisterAction } from './register-actions';

const props = defineProps<{ actions: readonly RegisterAction[] }>();
const menuActions = computed(() => props.actions.filter((a) => !a.iconOnly));

const BUTTON_TONES: Record<RegisterAction['tone'], string> = {
    plain: 'bg-surface hover:bg-paper border-line-strong text-ink',
    success:
        'bg-success-bg hover:bg-leaf-100 border-success-border text-success-fg',
    warning:
        'bg-warning-bg hover:bg-citrus-100 border-warning-border text-warning-fg',
    danger: 'bg-danger-bg hover:bg-surface border-danger-border text-danger-fg',
};
const ITEM_TONES: Record<RegisterAction['tone'], string> = {
    plain: 'text-ink hover:bg-paper',
    success: 'text-success-fg hover:bg-success-bg',
    warning: 'text-warning-fg hover:bg-warning-bg',
    danger: 'text-danger-fg hover:bg-danger-bg',
};

const wide = useMediaQuery(SM_QUERY, true);
const open = ref(false);
const triggerRef = useTemplateRef<HTMLButtonElement>('triggerRef');

// Never left open under a dialog an Alt key opened, nor when the window
// grows past `sm` and back.
watch([anyModalOpen, wide], () => (open.value = false));

/*
 * The menu closes itself when the focus leaves it, but the focus can be on
 * neither: a tap on a disabled item or the panel's edge drops it to
 * <body>, and Safari gives a tapped button none. So the trigger takes the
 * focus on opening, and while it is open any focus elsewhere (a scan going
 * to the scan box) closes it, and Escape closes it from anywhere.
 */
function inMenu(node: EventTarget | null): boolean {
    const trigger = triggerRef.value;
    if (!trigger || !(node instanceof Node)) return false;
    const panel = document.getElementById(
        trigger.getAttribute('aria-controls') ?? '',
    );
    return trigger.contains(node) || !!panel?.contains(node);
}

function onFocusIn(event: FocusEvent) {
    if (!inMenu(event.target)) open.value = false;
}

/** On capture, so Escape does nothing else (e.g. clear the scan box). */
function onEscape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    open.value = false;
    triggerRef.value?.focus();
}

function listen(on: boolean) {
    const change = on ? 'addEventListener' : 'removeEventListener';
    document[change]('focusin', onFocusIn as EventListener);
    document[change]('keydown', onEscape as EventListener, true);
}

watch(
    open,
    (isOpen) => {
        listen(isOpen);
        if (isOpen && !inMenu(document.activeElement))
            triggerRef.value?.focus();
    },
    { flush: 'post' },
);
onBeforeUnmount(() => listen(false));

function choose(action: RegisterAction) {
    open.value = false;
    triggerRef.value?.focus();
    action.run();
}
</script>
