<template>
    <!--
        Below lg the sidebar is a modal drawer (issue #26): a menu button
        opens it; the backdrop, its X, Escape and any navigation close it.
        It then lives under <body> (the teleport) as an entry on the modal
        stack, so the register behind it is inert and its keys pause. From
        lg up it is a rail in the page that the cashier collapses or
        expands; the choice is remembered per user on this device.
    -->
    <Teleport to="body" :disabled="isLarge">
        <div ref="drawerRoot" :class="isLarge ? 'contents' : undefined">
            <Transition
                enter-active-class="transition-opacity duration-200"
                enter-from-class="opacity-0"
                enter-to-class="opacity-100"
                leave-active-class="transition-opacity duration-200"
                leave-from-class="opacity-100"
                leave-to-class="opacity-0"
            >
                <div
                    v-if="drawerOpen"
                    data-testid="sidebar-backdrop"
                    class="fixed inset-0 z-40 bg-black/40 backdrop-blur-sm lg:hidden"
                    @click="closeDrawer"
                />
            </Transition>

            <aside
                id="seller-sidebar"
                ref="aside"
                data-testid="seller-sidebar"
                class="bg-leaf-900 border-r border-leaf-800 flex flex-col justify-between shrink-0 transition-[width,translate] duration-300 select-none fixed inset-y-0 left-0 z-50 w-64 h-full lg:static lg:z-30 lg:translate-x-0"
                :class="[
                    isCollapsed ? 'lg:w-20' : 'lg:w-64',
                    drawerOpen ? 'translate-x-0' : '-translate-x-full',
                ]"
                :inert="hiddenDrawer || undefined"
                :aria-hidden="hiddenDrawer ? 'true' : undefined"
                :role="drawerOpen ? 'dialog' : undefined"
                :aria-modal="drawerOpen ? 'true' : undefined"
                :aria-label="drawerOpen ? 'Navigation menu' : undefined"
            >
                <div class="overflow-hidden">
                    <!-- Brand + collapse toggle -->
                    <div
                        class="h-16 flex items-center border-b border-leaf-800 px-4"
                        :class="
                            isCollapsed ? 'justify-center' : 'justify-between'
                        "
                    >
                        <div
                            v-if="!isCollapsed"
                            class="flex items-center justify-between w-full"
                        >
                            <div class="shrink-0 whitespace-nowrap">
                                <span
                                    class="text-base font-extrabold tracking-tight text-white leading-tight block"
                                >
                                    GroceryPOS
                                </span>
                                <span
                                    data-testid="sidebar-terminal"
                                    class="text-xs text-leaf-200 font-bold uppercase tracking-wider block"
                                >
                                    {{ terminal }}
                                </span>
                            </div>

                            <button
                                v-if="isLarge"
                                type="button"
                                class="min-h-11 min-w-11 flex items-center justify-center rounded-lg text-leaf-200 hover:text-white hover:bg-leaf-800 transition-colors shrink-0 focus-ring-inverse"
                                aria-label="Collapse sidebar"
                                data-testid="sidebar-collapse"
                                @click="toggle"
                            >
                                <PanelLeftClose
                                    class="w-4 h-4"
                                    aria-hidden="true"
                                />
                            </button>
                            <button
                                v-else
                                type="button"
                                class="min-h-11 min-w-11 flex items-center justify-center rounded-lg text-leaf-200 hover:text-white hover:bg-leaf-800 transition-colors shrink-0 focus-ring-inverse"
                                aria-label="Close navigation menu"
                                data-testid="sidebar-close"
                                @click="closeDrawer"
                            >
                                <X class="w-5 h-5" aria-hidden="true" />
                            </button>
                        </div>

                        <button
                            v-else
                            type="button"
                            class="w-11 h-11 rounded-xl bg-leaf-800 text-leaf-100 hover:bg-leaf-700 hover:text-white flex items-center justify-center border border-leaf-700 transition-all duration-200 group relative focus-ring-inverse"
                            aria-label="Expand sidebar"
                            data-testid="sidebar-expand"
                            @click="toggle"
                        >
                            <Store
                                class="w-5 h-5 group-hover:hidden group-focus-visible:hidden"
                                aria-hidden="true"
                            />
                            <PanelLeft
                                class="w-5 h-5 hidden group-hover:block group-focus-visible:block"
                                aria-hidden="true"
                            />
                        </button>
                    </div>

                    <!-- Nav items -->
                    <nav class="p-3 space-y-1.5">
                        <!--
                            Real links (#143): a modified or middle click
                            opens a new tab; a plain one goes through the
                            router (the register through the shift check).
                        -->
                        <RouterLink
                            v-for="item in navItems"
                            v-slot="{ href, navigate }"
                            :key="item.id"
                            :to="{ name: item.route }"
                            custom
                        >
                            <a
                                :href="href"
                                class="w-full flex items-center rounded-xl transition-all group relative focus-ring-inverse"
                                :class="[
                                    isCollapsed
                                        ? 'justify-center p-3'
                                        : 'justify-between min-h-11 px-3.5 py-3',
                                    isActive(item.id)
                                        ? 'bg-leaf-700 text-white font-bold'
                                        : 'text-leaf-100 hover:bg-leaf-800 hover:text-white font-semibold',
                                ]"
                                :title="isCollapsed ? item.label : undefined"
                                :aria-label="
                                    isCollapsed ? item.label : undefined
                                "
                                :aria-current="
                                    isActive(item.id) ? 'page' : undefined
                                "
                                @click="follow($event, item, navigate)"
                            >
                                <div class="flex items-center gap-3 shrink-0">
                                    <component
                                        :is="item.icon"
                                        class="w-5 h-5 shrink-0"
                                        :class="
                                            isActive(item.id)
                                                ? 'text-white'
                                                : 'text-leaf-300 group-hover:text-white'
                                        "
                                    />
                                    <RailLabel
                                        v-if="isCollapsed"
                                        :label="item.label"
                                    />
                                    <span
                                        v-if="!isCollapsed"
                                        class="text-xs sm:text-sm block whitespace-nowrap"
                                    >
                                        {{ item.label }}
                                    </span>
                                </div>

                                <span
                                    v-if="
                                        item.id === 'register' && cartCount > 0
                                    "
                                    class="text-xs font-black px-2 py-0.5 rounded-full"
                                    :class="
                                        isActive(item.id)
                                            ? 'bg-white text-leaf-800'
                                            : 'bg-leaf-600 text-white'
                                    "
                                >
                                    {{ cartCount }}
                                </span>
                            </a>
                        </RouterLink>
                    </nav>
                </div>

                <div class="p-3 border-t border-leaf-800">
                    <UserProfileMenu
                        :variant="isCollapsed ? 'icon' : 'box'"
                        tone="dark"
                        shortcuts
                    />
                </div>
            </aside>
        </div>
    </Teleport>
</template>

<script setup lang="ts">
import {
    computed,
    onBeforeUnmount,
    onMounted,
    useTemplateRef,
    watch,
} from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import { isPlainClick } from '@/utils/nav-click';
import {
    LayoutDashboard,
    PanelLeft,
    PanelLeftClose,
    ReceiptText,
    ShoppingCart,
    Store,
    X,
} from '@lucide/vue';
import {
    refreshSavedTerminalLabel,
    savedTerminalLabel,
} from '@/settings/presentation';
import { useAuthStore } from '@/stores/auth';
import { useCartStore } from '@/stores/cart';
import { useShiftStore } from '@/stores/shift';
import { useIsLarge } from '@/composables/useMediaQuery';
import { useSidebarPreference } from '@/composables/useSidebarPreference';
import { useModalDrawer } from '@/composables/useModalDrawer';
import UserProfileMenu from './UserProfileMenu.vue';
import RailLabel from '@/components/ui/RailLabel.vue';

/** `modelValue`: whether the drawer is open (below lg only). */
const props = defineProps<{ modelValue: boolean }>();
const emit = defineEmits<{ (e: 'update:modelValue', value: boolean): void }>();

const router = useRouter();
const authStore = useAuthStore();
const cartStore = useCartStore();
const shiftStore = useShiftStore();
const aside = useTemplateRef<HTMLElement>('aside');
const drawerRoot = useTemplateRef<HTMLElement>('drawerRoot');

const isLarge = useIsLarge();
const { collapsed, toggle } = useSidebarPreference(
    () => authStore.user?.userId,
);
/** The rail: collapsed only applies from lg up; the drawer shows labels. */
const isCollapsed = computed(() => isLarge.value && collapsed.value);
const drawerOpen = computed(() => !isLarge.value && props.modelValue);
/** Below lg and closed: off screen, and out of the tab order. */
const hiddenDrawer = computed(() => !isLarge.value && !props.modelValue);

// This PC's own saved label, whoever is logged in and whatever the shift
// (#542); another tab may save it.
const terminal = computed(() =>
    savedTerminalLabel.value
        ? `${savedTerminalLabel.value} Terminal`
        : 'Terminal: Not set',
);
const onStorage = () => refreshSavedTerminalLabel();
onMounted(() => window.addEventListener('storage', onStorage));
onBeforeUnmount(() => window.removeEventListener('storage', onStorage));
const cartCount = computed(() => cartStore.totalUnits);

function closeDrawer() {
    if (props.modelValue) emit('update:modelValue', false);
}

// The open drawer on the shared modal stack: Escape, trap, inert page;
// any navigation closes it, and so does growing to lg.
useModalDrawer({
    open: drawerOpen,
    close: closeDrawer,
    root: () => drawerRoot.value,
    panel: () => aside.value,
    id: 'seller-sidebar',
});
watch(isLarge, (large) => {
    if (large) closeDrawer();
});

const navItems = [
    {
        id: 'dashboard',
        label: 'Dashboard',
        icon: LayoutDashboard,
        route: 'SellerDashboard',
    },
    {
        id: 'register',
        label: 'Register (Sale)',
        icon: ShoppingCart,
        route: 'Sell',
    },
    { id: 'orders', label: 'Sales History', icon: ReceiptText, route: 'Sales' },
];

function isActive(id: string) {
    switch (id) {
        case 'dashboard':
            return router.currentRoute.value.name === 'SellerDashboard';
        case 'register':
            return router.currentRoute.value.name === 'Sell';
        case 'orders':
            return router.currentRoute.value.name === 'Sales';
        default:
            return false;
    }
}

/**
 * A plain click closes the drawer and navigates in this tab; the register
 * first asks for a shift if there is none. Other clicks are the browser's.
 */
function follow(
    e: MouseEvent,
    item: { id: string },
    navigate: (e: MouseEvent) => unknown,
) {
    if (!isPlainClick(e)) return;
    closeDrawer();
    if (item.id === 'register') {
        e.preventDefault();
        void shiftStore.goToRegister();
        return;
    }
    void navigate(e);
}
</script>
