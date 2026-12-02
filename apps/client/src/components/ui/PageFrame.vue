<template>
    <div
        class="w-full"
        :class="
            inSection
                ? narrow && 'max-w-3xl'
                : ['mx-auto', narrow ? 'max-w-3xl' : 'max-w-7xl']
        "
        data-testid="page-frame"
    >
        <PageHeader
            v-if="!inSection || hasHeader"
            :title="shownTitle"
            :level="inSection ? 2 : 1"
            :description="shownDescription"
            :breadcrumbs="breadcrumbs"
        >
            <template v-if="$slots.badge" #badge>
                <slot name="badge" />
            </template>
            <template v-if="$slots.actions" #actions>
                <slot name="actions" />
            </template>
        </PageHeader>
        <div v-if="$slots.chips" class="-mt-4 mb-4 flex flex-wrap gap-2">
            <slot name="chips" />
        </div>
        <div class="space-y-5">
            <slot />
        </div>
    </div>
</template>

<script setup lang="ts">
import { computed, inject, useSlots } from 'vue';
import { useRoute } from 'vue-router';
import { routeDescription, routeTitle } from '@/router/page-title';
import PageHeader from './PageHeader.vue';
import { IN_SECTION, type Breadcrumb } from './page-primitives';

/**
 * The admin page frame (#159): the page's one h1 (PageHeader, titled from
 * the route's `meta.title`, as the browser tab is), its actions, and a
 * content column about 80rem wide (`narrow` for forms such as Settings).
 */
const props = defineProps<{
    /** Overrides the route title (tests, or a page outside the router). */
    title?: string;
    /** Overrides the route's summary (#262), e.g. the dashboards' greeting. */
    description?: string;
    breadcrumbs?: Breadcrumb[];
    narrow?: boolean;
}>();

const route = useRoute();
/** In a section (#580) the section owns the h1; a tab shows its own
 * title only when it passes one (the PO editor's reference). */
const inSection = inject(IN_SECTION, false);
const slots = useSlots();
const shownTitle = computed(() =>
    inSection
        ? (props.title ?? '')
        : (props.title ?? (route ? routeTitle(route) : undefined) ?? ''),
);
const shownDescription = computed(
    () => props.description ?? (route ? routeDescription(route) : undefined),
);
const hasHeader = computed(
    () =>
        !!shownTitle.value ||
        !!shownDescription.value ||
        !!props.breadcrumbs?.length ||
        !!slots.actions ||
        !!slots.badge,
);
</script>
