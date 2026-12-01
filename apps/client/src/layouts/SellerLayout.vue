<template>
    <div
        class="h-screen w-screen overflow-hidden flex flex-col bg-paper text-slate-900 antialiased"
    >
        <OfflineStatus />
        <div class="flex-1 flex flex-row min-h-0 w-full overflow-hidden">
            <CollapsibleSidebar v-model="drawer" />
            <div class="flex-1 flex flex-col min-h-0 min-w-0">
                <!--
                    One navigation on every seller page, the dashboard
                    included (#161). Below lg the sidebar is a drawer
                    (#26): its menu button.
                -->
                <header
                    class="lg:hidden h-14 shrink-0 flex items-center gap-2 px-2 bg-white border-b border-slate-200"
                >
                    <button
                        type="button"
                        class="min-h-11 min-w-11 px-2 flex items-center justify-center gap-1.5 rounded-lg text-slate-600 hover:bg-slate-100 transition-colors focus-ring"
                        aria-label="Open navigation menu"
                        aria-controls="seller-sidebar"
                        :aria-expanded="drawer"
                        :aria-keyshortcuts="REGISTER_KEYS.MENU"
                        data-testid="seller-menu"
                        @click="drawer = true"
                    >
                        <Menu class="w-6 h-6" aria-hidden="true" />
                        <span class="hidden sm:inline-flex"
                            ><KeyHint>{{ REGISTER_KEYS.MENU }}</KeyHint></span
                        >
                    </button>
                    <span
                        class="text-base font-extrabold tracking-tight text-slate-900"
                    >
                        GroceryPOS
                    </span>
                </header>
                <main
                    class="relative flex-1 flex flex-col min-h-0 overflow-hidden min-w-0"
                >
                    <!-- The not-found page renders itself here (#193). -->
                    <slot><router-view /></slot>
                </main>
            </div>
        </div>

        <ShiftInModal />
        <DrawerActionModal />
        <ShiftOutModal />
        <ZReadModal />
        <KeyboardShortcutsDialog />
    </div>
</template>

<script setup lang="ts">
import { useStoreSettings } from '@/composables/useStoreSettings';
useStoreSettings();
import { onBeforeUnmount, onMounted, ref, watch, watchEffect } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Menu } from '@lucide/vue';
import KeyHint from '@/components/ui/KeyHint.vue';
import { useIsLarge } from '@/composables/useMediaQuery';
import {
    REGISTER_KEYS,
    useRegisterShortcuts,
} from '@/composables/useRegisterShortcuts';
import CollapsibleSidebar from '@/components/User/Sales/CollapsibleSidebar.vue';
import ShiftInModal from '@/components/User/Sales/ShiftInModal.vue';
import DrawerActionModal from '@/components/User/Sales/DrawerActionModal.vue';
import ShiftOutModal from '@/components/User/Sales/ShiftOutModal.vue';
import ZReadModal from '@/components/User/Sales/ZReadModal.vue';
import KeyboardShortcutsDialog from '@/components/User/Sales/KeyboardShortcutsDialog.vue';
import { shortcutsListOpen } from '@/components/User/Sales/shortcuts-list';
import OfflineStatus from '@/components/User/Sales/OfflineStatus.vue';
import { useOfflineStore } from '@/stores/offline';
import { useAuthStore } from '@/stores/auth';
import { useShiftStore } from '@/stores/shift';
import { Color, useUIStore } from '@/stores/ui';

const route = useRoute();
const router = useRouter();
const shiftStore = useShiftStore();
const uiStore = useUIStore();

/** The sidebar drawer below lg (#26). */
const drawer = ref(false);
const isLarge = useIsLarge();

/**
 * Alt+M (#556) on every seller page: below lg it opens the drawer (the
 * modal stack keeps it off while a dialog or the drawer is on top); from
 * lg it moves the focus to the sidebar's current link. Alt+K (#557)
 * opens the keyboard shortcuts list.
 */
/** The register's own overlay (tender sheet, matches #572) closes first. */
async function closeRegisterOverlay() {
    const overlay = uiStore.registerOverlay;
    if (overlay?.isTop()) await overlay.close();
}

useRegisterShortcuts(
    {
        [REGISTER_KEYS.MENU]: async () => {
            await closeRegisterOverlay();
            if (!isLarge.value) {
                drawer.value = true;
                return;
            }
            const sidebar = document.getElementById('seller-sidebar');
            (
                sidebar?.querySelector<HTMLElement>('a[aria-current="page"]') ??
                sidebar?.querySelector<HTMLElement>('a, button')
            )?.focus();
        },
        // The keyboard shortcuts list (#557), on every seller page.
        [REGISTER_KEYS.SHORTCUTS]: async () => {
            await closeRegisterOverlay();
            shortcutsListOpen.value = true;
        },
    },
    { activeWhile: () => uiStore.registerOverlay?.isTop() ?? false },
);

// Toasts sit bottom-center here, clear of the register's scan box and
// ticket; on the register, above its sticky Tender footer (#85). The admin
// layout keeps them top-right.
watchEffect(() => {
    uiStore.toastPlacement =
        route.name === 'Sell' ? 'register' : 'bottom-center';
});
onBeforeUnmount(() => {
    uiStore.toastPlacement = 'top-right';
});

/**
 * The register needs an open shift, and the server is the judge (issue #2):
 * once it has answered and there is none, the cashier is sent to the
 * dashboard to open one. The server refuses a sale without one anyway.
 */
function requireShift() {
    if (route.name === 'Sell' && shiftStore.loaded && !shiftStore.activeShift) {
        shiftStore.shiftInOpen = true;
        void router.replace({ name: 'SellerDashboard' });
    } else if (route.name === 'Sell' && shiftStore.otherTerminalNotice) {
        // Open on another terminal (#509): the dashboard says where.
        void router.replace({ name: 'SellerDashboard' });
    }
}

// On every login and page load: resume the caller's open shift, if any.
onMounted(async () => {
    const auth = useAuthStore();
    const offline = useOfflineStore();
    if (auth.user?.userId)
        await offline.restore(auth.user.userId, auth.user.roles);
    try {
        await shiftStore.fetchCurrent();
        if (shiftStore.activeShift)
            void offline.prepare(shiftStore.activeShift);
    } catch {
        uiStore.queueMessage(
            Color.ERROR,
            'Could not check your shift. Reload to try again.',
        );
    }
    requireShift();
});

watch(() => route.name, requireShift);
// Bound to another terminal after load (#509): leave the register.
watch(() => shiftStore.otherTerminalNotice, requireShift);

watch(
    () => shiftStore.activeShift,
    (shift, previous) => {
        // `loaded` is cleared by a reset (logout): nothing to report then.
        if (shift && shift._id !== previous?._id) {
            void useOfflineStore().prepare(shift);
            requireShift();
        }
        if (shift || !previous || !shiftStore.loaded) return;
        // Closed by the cashier: the Z-read is on screen. Otherwise it was
        // closed elsewhere (an admin force-closed it).
        if (!shiftStore.zRead) {
            uiStore.queueMessage(
                Color.ERROR,
                'Your shift is no longer open. Open a new shift to keep selling.',
            );
            requireShift();
            return;
        }
        if (route.name === 'Sell') {
            void router.replace({ name: 'SellerDashboard' });
        }
    },
);
</script>
