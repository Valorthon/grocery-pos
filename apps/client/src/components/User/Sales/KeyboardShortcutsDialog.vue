<template>
    <!-- Read-only list of every register key (#557). -->
    <BaseModal
        v-model="shortcutsListOpen"
        title="Keyboard shortcuts"
        max-width="40rem"
        scrollable
    >
        <div class="space-y-5" data-testid="shortcuts-list">
            <section v-for="group in SHORTCUT_GROUPS" :key="group.title">
                <h3
                    class="text-xs font-bold uppercase tracking-wide text-slate-500 mb-2"
                >
                    {{ group.title }}
                </h3>
                <dl class="divide-y divide-slate-100">
                    <div
                        v-for="row in group.rows"
                        :key="`${row.keys}-${row.label}`"
                        class="flex items-center justify-between gap-4 py-1.5"
                        data-testid="shortcut-row"
                    >
                        <dt class="text-sm text-slate-700">{{ row.label }}</dt>
                        <dd class="shrink-0">
                            <kbd
                                class="inline-flex items-center rounded-sm border border-line-strong bg-surface px-1.5 font-mono text-xs font-bold leading-5 text-muted"
                                data-testid="shortcut-keys"
                                >{{ row.keys }}</kbd
                            >
                        </dd>
                    </div>
                </dl>
            </section>
        </div>
        <template #footer>
            <BaseButton variant="outline" @click="shortcutsListOpen = false">
                Close
            </BaseButton>
        </template>
    </BaseModal>
</template>

<script setup lang="ts">
import BaseModal from '@/components/ui/BaseModal.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import { SHORTCUT_GROUPS, shortcutsListOpen } from './shortcuts-list';
</script>
