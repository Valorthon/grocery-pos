<template>
    <!--
        Below lg the sidebar is a modal drawer (#89, as the seller one in
        #26): the app bar's menu button opens it; the backdrop, its X,
        Escape and any navigation close it. It then lives under <body> (the
        teleport) as an entry on the modal stack, so the page behind it is
        inert. From lg up it is a rail in the page that can be collapsed.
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
                    data-testid="admin-sidebar-backdrop"
                    class="fixed inset-0 z-40 bg-black/40 backdrop-blur-sm lg:hidden"
                    @click="closeDrawer"
                />
            </Transition>

            <aside
                id="admin-sidebar"
                ref="aside"
                data-testid="admin-sidebar"
                class="bg-leaf-900 border-r border-leaf-800 flex flex-col shrink-0 transition-[width,translate] duration-300 select-none fixed inset-y-0 left-0 z-50 w-64 h-full lg:static lg:z-30 lg:translate-x-0"
                :class="[
                    rail ? 'lg:w-20' : 'lg:w-64',
                    drawerOpen ? 'translate-x-0' : '-translate-x-full',
                ]"
                :inert="hiddenDrawer || undefined"
                :aria-hidden="hiddenDrawer ? 'true' : undefined"
                :role="drawerOpen ? 'dialog' : undefined"
                :aria-modal="drawerOpen ? 'true' : undefined"
                :aria-label="drawerOpen ? 'Navigation menu' : undefined"
            >
                <div class="flex-1 overflow-y-auto">
                    <div
                        class="h-16 flex items-center border-b border-leaf-800 px-4"
                        :class="rail ? 'justify-center' : 'justify-between'"
                    >
                        <div
                            v-if="!rail"
                            class="flex items-center justify-between w-full"
                        >
                            <div class="flex items-center gap-2.5 min-w-0">
                                <div
                                    class="w-9 h-9 rounded-xl bg-leaf-800 text-leaf-100 flex items-center justify-center border border-leaf-700 shrink-0"
                                >
                                    <Store class="w-5 h-5" />
                                </div>
                                <span
                                    class="text-base font-extrabold tracking-tight text-white truncate"
                                >
                                    GroceryPOS
                                </span>
                            </div>
                            <button
                                v-if="isLarge"
                                type="button"
                                class="min-h-11 min-w-11 flex items-center justify-center rounded-lg text-leaf-200 hover:text-white hover:bg-leaf-800 transition-colors shrink-0 focus-ring-inverse"
                                aria-label="Collapse sidebar"
                                data-testid="admin-sidebar-collapse"
                                @click="collapsed = true"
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
                                data-testid="admin-sidebar-close"
                                @click="closeDrawer"
                            >
                                <X class="w-5 h-5" aria-hidden="true" />
                            </button>
                        </div>

                        <button
                            v-else
                            type="button"
                            class="w-11 h-11 rounded-xl bg-leaf-800 text-leaf-100 hover:bg-leaf-700 hover:text-white flex items-center justify-center border border-leaf-700 transition-all focus-ring-inverse"
                            aria-label="Expand sidebar"
                            data-testid="admin-sidebar-expand"
                            @click="collapsed = false"
                        >
                            <Store class="w-5 h-5" aria-hidden="true" />
                        </button>
                    </div>

                    <!-- Six entries, no group headings (#580). -->
                    <nav class="px-3 py-3 space-y-0.5">
                        <!--
                            Real links (#143): a modified or middle click
                            opens a new tab; a plain one goes through the
                            router, and its guards.
                        -->
                        <RouterLink
                            v-for="item in items"
                            v-slot="{ href, navigate }"
                            :key="item.key"
                            :to="item.to"
                            custom
                        >
                            <a
                                v-show="item.visible"
                                :href="href"
                                class="w-full flex items-center rounded-xl transition-all group relative focus-ring-inverse"
                                :class="[
                                    rail
                                        ? 'justify-center p-3'
                                        : 'justify-between min-h-11 px-3.5 py-2.5',
                                    isActive(item.key)
                                        ? 'bg-leaf-700 text-white font-bold'
                                        : 'text-leaf-100 hover:bg-leaf-800 hover:text-white font-semibold',
                                ]"
                                :title="rail ? item.title : undefined"
                                :aria-label="rail ? item.title : undefined"
                                :aria-current="
                                    isActive(item.key) ? 'page' : undefined
                                "
                                :data-testid="`nav-${item.key}`"
                                @click="follow($event, navigate)"
                            >
                                <div class="flex items-center gap-3 min-w-0">
                                    <component
                                        :is="item.icon"
                                        class="w-5 h-5 shrink-0"
                                        :class="
                                            isActive(item.key)
                                                ? 'text-white'
                                                : 'text-leaf-300 group-hover:text-white'
                                        "
                                    />
                                    <RailLabel
                                        v-if="rail"
                                        :label="item.title"
                                    />
                                    <span
                                        v-if="!rail"
                                        class="text-sm block truncate"
                                        >{{ item.title }}</span
                                    >
                                    <span
                                        v-if="item.key === 'products' && !rail"
                                        class="rounded-full bg-danger-bg px-2 py-0.5 text-xs font-bold text-danger-fg num"
                                        aria-label="Low stock count"
                                        >{{ stockAlerts.count ?? '?' }}</span
                                    >
                                </div>
                            </a>
                        </RouterLink>
                    </nav>
                    <div
                        v-if="canViewInventory && stockAlerts.error && !rail"
                        role="alert"
                        class="px-3 text-xs text-danger-border"
                    >
                        Stock alert count unavailable.
                        <button
                            type="button"
                            class="min-h-11 underline focus-ring-inverse"
                            @click="stockAlerts.refresh"
                        >
                            Retry
                        </button>
                    </div>
                </div>

                <div class="p-3 border-t border-leaf-800">
                    <UserProfileMenu
                        :variant="rail ? 'icon' : 'box'"
                        tone="dark"
                    />
                </div>
            </aside>
        </div>
    </Teleport>
</template>

<script setup lang="ts">
import { type Component, computed, ref, useTemplateRef, watch } from 'vue';
import {
    RouterLink,
    type RouteLocationRaw,
    useRoute,
    useRouter,
} from 'vue-router';
import {
    LayoutDashboard,
    PanelLeftClose,
    Receipt,
    Shield,
    SlidersHorizontal,
    Store,
    Tag,
    Truck,
    X,
} from '@lucide/vue';
import { useStockAlertsStore } from '@/stores/stockAlerts';
import { useAuthStore, Role } from '@/stores/auth';
import {
    canOpenRoute,
    canViewDashboard,
    type RouteAccessMeta,
} from '@/router/access';
import { ADMIN_SECTIONS, type SectionKey } from '@/router/sections';
import UserProfileMenu from '@/components/User/Sales/UserProfileMenu.vue';
import RailLabel from '@/components/ui/RailLabel.vue';
import { useIsLarge } from '@/composables/useMediaQuery';
import { useModalDrawer } from '@/composables/useModalDrawer';
import { isPlainClick } from '@/utils/nav-click';

/** `modelValue`: whether the drawer is open (below lg only). */
const props = defineProps<{ modelValue: boolean }>();
const emit = defineEmits<{ (e: 'update:modelValue', value: boolean): void }>();

const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();

const aside = useTemplateRef<HTMLElement>('aside');
const drawerRoot = useTemplateRef<HTMLElement>('drawerRoot');

const isLarge = useIsLarge();
/** The rail's collapse, from lg up; the drawer always shows its labels. */
const collapsed = ref(false);
const rail = computed(() => isLarge.value && collapsed.value);
const drawerOpen = computed(() => !isLarge.value && props.modelValue);
/** Below lg and closed: off screen, and out of the tab order. */
const hiddenDrawer = computed(() => !isLarge.value && !props.modelValue);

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
    id: 'admin-sidebar',
});
watch(isLarge, (large) => {
    if (large) closeDrawer();
});

const canViewProducts = computed(
    () =>
        authStore.hasRole(Role.Restocker) ||
        authStore.hasRole(Role.Adjuster) ||
        authStore.isAdmin,
);
const canViewInventory = canViewProducts;
const stockAlerts = useStockAlertsStore();
watch(
    () => [route.fullPath, authStore.user?.userId, canViewInventory.value],
    () => {
        stockAlerts.reset();
        if (canViewInventory.value) void stockAlerts.refresh();
    },
    { immediate: true },
);
const ICONS: Record<SectionKey, Component> = {
    sales: Receipt,
    products: Tag,
    purchasing: Truck,
    'stock-corrections': SlidersHorizontal,
    manage: Shield,
};

/**
 * Home and the five sections (#580). A section shows when the viewer can
 * open at least one of its tabs, by the router's own rule.
 */
const items = computed(() => {
    const roles = authStore.user?.roles ?? [];
    return [
        {
            key: 'home',
            title: 'Home',
            icon: LayoutDashboard,
            to: { name: 'Dashboard' } as RouteLocationRaw,
            visible: canViewDashboard(roles),
        },
        ...ADMIN_SECTIONS.map((section) => ({
            key: section.key,
            title: section.title,
            icon: ICONS[section.key],
            to: section.path,
            visible: section.tabs.some((tab) =>
                canOpenRoute(
                    router.resolve({ name: tab.name }).meta as RouteAccessMeta,
                    roles,
                ),
            ),
        })),
    ];
});

function isActive(key: string) {
    if (key === 'home') return route.name === 'Dashboard';
    return route.meta.section === key;
}

/** A plain click closes the drawer and navigates; others are the browser's. */
function follow(e: MouseEvent, navigate: (e: MouseEvent) => unknown) {
    if (!isPlainClick(e)) return;
    closeDrawer();
    void navigate(e);
}
</script>
