<template>
    <!--
        Outside the app root, and exempt from the inert background while a
        modal is open (issue #22): a failed save's toast must stay readable
        and dismissable over the dialog that is still open.
        w-max (issue #714): a box anchored at the middle would otherwise
        shrink to the half of the screen beside its anchor; the max widths
        still cap it. On the plain page only the toasts take presses, as a
        short toast leaves empty room beside it in a wide stack. Over a
        modal the whole stack does: a near miss of a toast's × must not
        reach the backdrop, which would close the dialog.
    -->
    <Teleport to="body">
        <div
            data-inert-exempt
            :class="[
                'fixed z-[60] flex flex-col gap-2 w-max max-w-[calc(100vw-2rem)] sm:max-w-md overflow-y-auto',
                anyModalOpen ? 'pointer-events-auto' : 'pointer-events-none',
                placement.stack,
            ]"
            :style="placement.style"
            :data-placement="uiStore.toastPlacement"
            data-testid="toast-stack"
        >
            <!-- Errors: each one is an alert, announced as it appears. -->
            <TransitionGroup
                tag="div"
                :class="['flex flex-col gap-2', placement.items]"
                v-bind="transition"
            >
                <ToastItem
                    v-for="toast in errors"
                    :key="toast.id"
                    role="alert"
                    :toast="toast"
                    @dismiss="uiStore.dismiss(toast.id)"
                />
            </TransitionGroup>
            <!--
            Success and info: one live region that is always in the page,
            so a toast added to it is announced (politely).
        -->
            <TransitionGroup
                tag="div"
                :class="['flex flex-col gap-2', placement.items]"
                role="status"
                aria-live="polite"
                data-testid="toast-status"
                v-bind="transition"
            >
                <ToastItem
                    v-for="toast in notices"
                    :key="toast.id"
                    :toast="toast"
                    @dismiss="uiStore.dismiss(toast.id)"
                />
            </TransitionGroup>
        </div>
    </Teleport>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { Color, useUIStore } from '@/stores/ui';
import ToastItem from './ToastItem.vue';
import { toastPlacement, type Placement } from './toast-placement';
import { useMediaQuery } from '@/composables/useMediaQuery';
import { anyModalOpen } from './ui/modal-stack';

/**
 * Every queued message, stacked (issue #18), errors above the rest.
 * Errors stay until closed unless timed and are announced (`role="alert"`); success
 * and info close by themselves (the store times them) and are announced
 * politely. A long stack scrolls instead of covering the page.
 *
 * Where it sits is the layout's choice (`uiStore.toastPlacement`, #85):
 * in the admin layout top-right from `sm` and bottom-centre below it
 * (#631), top-centre when an error is shown;
 * bottom-center in the seller layout, so
 * it never covers the register's scan box or the top of the ticket. On
 * the register it also keeps clear of the tender sheet's Tender & Charge
 * and the Undo bar (`uiStore.registerToast`, see toast-placement.ts).
 *
 * While a modal is open the stack sits at the top (#423), clear of the
 * dialog's footer buttons.
 */
const uiStore = useUIStore();

const errors = computed(() =>
    uiStore.toasts.filter((t) => t.color === Color.ERROR),
);
const notices = computed(() =>
    uiStore.toasts.filter((t) => t.color !== Color.ERROR),
);

const placement = computed<Placement>(() => {
    if (uiStore.toastPlacement === 'top-right' && errors.value.length) {
        return {
            stack: 'top-4 left-1/2 -translate-x-1/2 items-center max-h-[calc(100dvh-2rem)]',
            items: 'items-center',
        };
    }
    return toastPlacement(
        uiStore.toastPlacement,
        uiStore.registerToast,
        anyModalOpen.value,
    );
});

/** The admin stack is at the bottom only below sm (#631). */
const isSmall = useMediaQuery('(max-width: 39.999rem)', false);
const slidesFromTop = computed(() => {
    const stack = placement.value.stack;
    if (stack.startsWith('top-')) return true;
    return stack.includes('sm:top-4') && !isSmall.value;
});

/** A toast slides in from the edge it sits at. */
const transition = computed(() => ({
    enterActiveClass: 'transition duration-200 ease-out',
    enterFromClass: slidesFromTop.value
        ? 'opacity-0 -translate-y-2'
        : 'opacity-0 translate-y-2',
    enterToClass: 'opacity-100 translate-y-0',
    leaveActiveClass: 'transition duration-200 ease-in',
    leaveFromClass: 'opacity-100',
    leaveToClass: 'opacity-0',
}));
</script>
