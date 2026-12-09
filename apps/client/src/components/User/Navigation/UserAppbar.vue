<template>
    <header
        class="w-full bg-surface border-b border-line h-16 shrink-0 z-30 flex items-center justify-between px-2 sm:px-4"
    >
        <div class="flex items-center gap-2 sm:gap-3">
            <!-- Below lg the sidebar is a drawer (#89): its menu button. -->
            <button
                type="button"
                class="lg:hidden min-h-11 min-w-11 flex items-center justify-center rounded-lg text-muted hover:text-ink hover:bg-leaf-50 transition-colors focus-ring"
                aria-label="Open navigation menu"
                aria-controls="admin-sidebar"
                :aria-expanded="drawerOpen"
                data-testid="admin-menu"
                @click="emit('open-drawer')"
            >
                <Menu class="w-6 h-6" aria-hidden="true" />
            </button>

            <!-- From lg the sidebar shows the logo: one logo at every width (#193). -->
            <button
                type="button"
                class="lg:hidden max-[340px]:hidden flex items-center gap-2.5 min-h-11 min-w-11 focus-ring"
                aria-label="GroceryPOS dashboard"
                data-testid="admin-appbar-logo"
                @click="router.push({ name: 'Dashboard' })"
            >
                <div
                    class="w-8 h-8 rounded-lg bg-leaf-600/10 text-leaf-600 flex items-center justify-center border border-leaf-600/20"
                >
                    <Store class="w-5 h-5" />
                </div>
                <span
                    class="text-xl font-extrabold tracking-tight text-leaf-600 hidden sm:inline"
                >
                    GroceryPOS
                </span>
            </button>
        </div>

        <div class="flex items-center gap-1 sm:gap-2">
            <button
                v-if="canAddProduct"
                type="button"
                class="min-h-11 min-w-11 flex items-center justify-center gap-2 rounded-lg lg:px-3 text-sm font-semibold text-muted hover:text-ink hover:bg-leaf-50 transition-colors focus-ring"
                title="Add Product"
                aria-label="Add Product"
                @click="router.push({ name: 'Products/Add' })"
            >
                <TagPlus class="w-5 h-5 shrink-0" aria-hidden="true" />
                <span class="hidden lg:inline whitespace-nowrap"
                    >Add Product</span
                >
            </button>

            <button
                v-if="canRestock"
                type="button"
                class="min-h-11 min-w-11 flex items-center justify-center gap-2 rounded-lg lg:px-3 text-sm font-semibold text-muted hover:text-ink hover:bg-leaf-50 transition-colors focus-ring"
                title="Restock Inventory"
                aria-label="Restock Inventory"
                @click="router.push({ name: 'Restocks/Add' })"
            >
                <PackagePlus class="w-5 h-5 shrink-0" aria-hidden="true" />
                <span class="hidden lg:inline whitespace-nowrap">Restock</span>
            </button>

            <button
                v-if="canAdjust"
                type="button"
                class="min-h-11 min-w-11 flex items-center justify-center gap-2 rounded-lg lg:px-3 text-sm font-semibold text-muted hover:text-ink hover:bg-leaf-50 transition-colors focus-ring"
                title="Adjust Stock"
                aria-label="Adjust Stock"
                @click="router.push({ name: 'Adjustments/Add' })"
            >
                <SlidersHorizontal
                    class="w-5 h-5 shrink-0"
                    aria-hidden="true"
                />
                <span class="hidden lg:inline whitespace-nowrap"
                    >Adjust Stock</span
                >
            </button>

            <UserProfileMenu variant="bar" />
        </div>
    </header>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import {
    Menu,
    PackagePlus,
    SlidersHorizontal,
    Store,
    TagPlus,
} from '@lucide/vue';
import { useAuthStore, Role } from '@/stores/auth';
import UserProfileMenu from '@/components/User/Sales/UserProfileMenu.vue';

defineProps<{ drawerOpen: boolean }>();
const emit = defineEmits<{ (e: 'open-drawer'): void }>();

const router = useRouter();
const authStore = useAuthStore();

const canAddProduct = computed(
    () => authStore.hasRole(Role.Restocker) || authStore.isAdmin,
);
const canRestock = computed(
    () => authStore.hasRole(Role.Restocker) || authStore.isAdmin,
);
const canAdjust = computed(
    () => authStore.hasRole(Role.Adjuster) || authStore.isAdmin,
);
</script>
