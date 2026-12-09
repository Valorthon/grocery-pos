<template>
    <div class="mx-auto w-full max-w-7xl" data-testid="section-page">
        <header class="mb-4 flex flex-wrap items-end justify-between gap-3">
            <h1
                class="font-display text-2xl font-extrabold text-ink leading-tight"
            >
                {{ section?.title }}
            </h1>
            <div
                v-if="actions.length"
                class="flex flex-wrap items-center gap-2"
                data-testid="section-actions"
            >
                <RouterLink
                    v-for="(action, i) in actions"
                    :key="action.testid"
                    :to="action.to"
                    :class="[
                        buttonClass(i === 0 ? 'primary' : 'outline', 'md'),
                        'min-h-11',
                    ]"
                    :data-testid="action.testid"
                    >{{ action.label }}</RouterLink
                >
            </div>
        </header>
        <!--
            Navigation, not a tablist (#580): real links, the current one
            `aria-current="page"`. A section with one visible tab shows its
            title only. overflow-y-hidden: overflow-x-auto alone makes y
            auto, and the links' -mb-px made a 1px vertical scroll (#634);
            the focus outline is inset so the strip never clips it.
        -->
        <nav
            v-if="tabs.length > 1"
            :aria-label="`${section?.title} pages`"
            class="mb-5 -mx-1 overflow-x-auto overflow-y-hidden border-b border-line [scrollbar-width:none]"
            data-testid="section-tabs"
        >
            <ul class="flex min-w-max gap-1 px-1">
                <li v-for="tab in tabs" :key="tab.name">
                    <RouterLink
                        :to="{ name: tab.name }"
                        class="-mb-px flex min-h-11 items-center whitespace-nowrap border-b-2 px-3 text-sm font-semibold transition-colors focus-ring focus-visible:-outline-offset-2!"
                        :class="
                            tab.name === currentTab
                                ? 'border-leaf-600 text-ink'
                                : 'border-transparent text-muted hover:text-ink'
                        "
                        :aria-current="
                            tab.name === currentTab ? 'page' : undefined
                        "
                        >{{ tab.label }}</RouterLink
                    >
                </li>
            </ul>
        </nav>
        <RouterLink
            v-if="backTab"
            :to="{ name: backTab.name }"
            class="mb-3 inline-flex min-h-11 items-center gap-1 rounded text-sm font-semibold text-muted hover:text-ink focus-ring"
            data-testid="section-back"
        >
            <ChevronLeft class="w-4 h-4" aria-hidden="true" />
            Back to {{ backTab.label }}
        </RouterLink>
        <router-view />
    </div>
</template>

<script setup lang="ts">
import { computed, provide } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { ChevronLeft } from '@lucide/vue';
import { useAuthStore } from '@/stores/auth';
import { canOpenRoute, type RouteAccessMeta } from '@/router/access';
import { sectionByKey } from '@/router/sections';
import { buttonClass } from '@/components/ui/button-class';
import { IN_SECTION } from '@/components/ui/page-primitives';

/**
 * An admin section (#580): its h1, its header actions, a bar of the tabs
 * the viewer can open, and the tab's page. The tab pages' PageFrames
 * show their summary under the bar (IN_SECTION).
 */
provide(IN_SECTION, true);

const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();

const section = computed(() => sectionByKey(route.meta.section));

function canOpen(name: string): boolean {
    return canOpenRoute(
        router.resolve({ name }).meta as RouteAccessMeta,
        authStore.user?.roles ?? [],
    );
}

const tabs = computed(() =>
    (section.value?.tabs ?? []).filter((t) => canOpen(t.name)),
);
/** An add page marks its parent tab as current. */
const currentTab = computed(() => String(route.meta.tab ?? route.name ?? ''));
const backTab = computed(() =>
    route.meta.tab
        ? section.value?.tabs.find((t) => t.name === route.meta.tab)
        : undefined,
);
/** The viewer's actions, less the add page this already is. */
const actions = computed(() =>
    (section.value?.actions ?? []).filter(
        (a) => canOpen(a.name) && !(route.meta.tab && a.name === route.name),
    ),
);
</script>
