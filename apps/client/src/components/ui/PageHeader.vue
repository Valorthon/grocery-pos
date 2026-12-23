<template>
    <header :class="[HEADER_ROW, 'mb-6']">
        <div class="min-w-0">
            <nav
                v-if="breadcrumbs?.length"
                aria-label="Breadcrumb"
                class="mb-1"
            >
                <ol
                    class="flex flex-wrap items-center gap-1 text-xs text-muted"
                >
                    <li
                        v-for="(crumb, i) in breadcrumbs"
                        :key="i"
                        class="flex items-center gap-1"
                    >
                        <ChevronRight
                            v-if="i > 0"
                            :size="12"
                            aria-hidden="true"
                        />
                        <span
                            v-if="i === breadcrumbs.length - 1"
                            aria-current="page"
                            class="inline-flex min-h-6 items-center"
                            >{{ crumb.label }}</span
                        >
                        <RouterLink
                            v-else-if="crumb.to"
                            :to="crumb.to"
                            class="inline-flex min-h-6 items-center rounded px-0.5 hover:text-ink hover:underline focus-ring"
                        >
                            {{ crumb.label }}
                        </RouterLink>
                        <span v-else class="inline-flex min-h-6 items-center">{{
                            crumb.label
                        }}</span>
                    </li>
                </ol>
            </nav>
            <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
                <component
                    :is="level === 2 ? 'h2' : 'h1'"
                    v-if="title"
                    class="font-display font-extrabold text-ink leading-tight"
                    :class="level === 2 ? 'text-xl' : 'text-2xl'"
                >
                    {{ title }}
                </component>
                <slot name="badge" />
            </div>
            <p
                v-if="description"
                class="text-sm text-muted"
                :class="title ? 'mt-1' : undefined"
            >
                {{ description }}
            </p>
        </div>
        <div
            v-if="$slots.actions"
            :class="HEADER_ACTIONS"
            data-testid="page-actions"
        >
            <slot name="actions" />
        </div>
    </header>
</template>

<script setup lang="ts">
import { ChevronRight } from '@lucide/vue';
import { HEADER_ACTIONS, HEADER_ROW, type Breadcrumb } from './page-primitives';

defineProps<{
    /** The page's one h1 (an h2 at `level` 2, in a section, #580). */
    title: string;
    level?: 1 | 2;
    description?: string;
    breadcrumbs?: Breadcrumb[];
}>();
</script>
