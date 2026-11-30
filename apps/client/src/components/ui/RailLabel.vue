<template>
    <!-- A manual popover in the top layer, so the sidebar's overflow never
         clips it. aria-hidden: the link's aria-label is its name. -->
    <span
        ref="tip"
        popover="manual"
        aria-hidden="true"
        data-testid="rail-label"
        :data-shown="shown ? 'true' : undefined"
        :style="position"
        :class="[
            'fixed m-0 rounded-control bg-leaf-950 px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap text-white shadow-card pointer-events-none',
            shown ? 'block' : 'hidden',
        ]"
        >{{ shown ? label : '' }}</span
    >
</template>

<script setup lang="ts">
/*
 * The label of a collapsed sidebar rail link on keyboard focus (#560): a
 * `title` tooltip shows on hover only. Mounted inside the link; it shows
 * while the link has keyboard (not pointer) focus, to the right of it, and
 * hides on scroll or resize (the link moves).
 */
import { onBeforeUnmount, onMounted, ref } from 'vue';

defineProps<{ label: string }>();

const GAP = 8;
const tip = ref<HTMLElement | null>(null),
    shown = ref(false),
    position = ref<Record<string, string>>({});
let anchor: HTMLElement | null = null;

/** A pointer press focuses the link too; only keyboard focus shows it. */
let pressed = false;
/* Cleared once the press ends: a browser that doesn't focus links on a
   click (Safari) never blurs, and the next Tab must still show it. */
function release() {
    window.removeEventListener('pointerup', release, true);
    window.removeEventListener('pointercancel', release, true);
    setTimeout(() => {
        pressed = false;
    });
}
function press() {
    pressed = true;
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
}
function popover(open: boolean) {
    const el = tip.value;
    if (!el || typeof el.showPopover !== 'function') return;
    try {
        if (open) el.showPopover();
        else el.hidePopover();
    } catch {
        // Already in that state.
    }
}
function listen(on: boolean) {
    if (on) {
        window.addEventListener('scroll', dismiss, true);
        window.addEventListener('resize', dismiss);
    } else {
        window.removeEventListener('scroll', dismiss, true);
        window.removeEventListener('resize', dismiss);
    }
}
function dismiss() {
    shown.value = false;
    popover(false);
    listen(false);
}
function show() {
    if (!anchor || pressed) return;
    const rect = anchor.getBoundingClientRect();
    position.value = {
        top: `${rect.top + rect.height / 2}px`,
        left: `${rect.right + GAP}px`,
        right: 'auto',
        bottom: 'auto',
        transform: 'translateY(-50%)',
    };
    shown.value = true;
    popover(true);
    listen(true);
}
function hide() {
    pressed = false;
    dismiss();
}
onMounted(() => {
    anchor = tip.value?.closest<HTMLElement>('a, button') ?? null;
    anchor?.addEventListener('focus', show);
    anchor?.addEventListener('blur', hide);
    anchor?.addEventListener('pointerdown', press);
    if (anchor && document.activeElement === anchor) show();
});
onBeforeUnmount(() => {
    anchor?.removeEventListener('focus', show);
    anchor?.removeEventListener('blur', hide);
    anchor?.removeEventListener('pointerdown', press);
    window.removeEventListener('pointerup', release, true);
    window.removeEventListener('pointercancel', release, true);
    hide();
});
</script>
