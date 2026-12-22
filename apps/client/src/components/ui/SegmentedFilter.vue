<template>
    <div
        role="group"
        :aria-label="label"
        data-segmented
        class="flex max-w-full flex-nowrap gap-px self-end overflow-x-auto rounded-control border border-line bg-line sm:flex-wrap sm:overflow-hidden"
    >
        <button
            v-for="option in options"
            :key="option.value"
            type="button"
            :aria-pressed="modelValue === option.value"
            :data-value="option.value"
            :disabled="option.disabled"
            :class="[
                'focus-ring min-h-11 shrink-0 px-3 sm:flex-1 sm:shrink text-sm font-semibold whitespace-nowrap',
                modelValue === option.value
                    ? 'bg-leaf-600 text-white'
                    : option.disabled
                      ? 'bg-surface text-muted cursor-not-allowed'
                      : 'bg-surface text-ink hover:bg-paper',
            ]"
            @click="select(option.value)"
        >
            {{ option.label }}
        </button>
    </div>
</template>

<script setup lang="ts" generic="V extends string">
/** 44px toggle buttons, one pressed (#232, #242). Re-picking emits nothing.
 * Dividers are the bg-line showing through gap-px, so wrapped rows (#261) get
 * a line between rows and no stray left border. Below sm the chips stay on
 * one row that scrolls sideways instead of wrapping unevenly (#631). */
const props = defineProps<{
    modelValue: V;
    options: readonly { value: V; label: string; disabled?: boolean }[];
    label: string;
}>();
const emit = defineEmits<{ (e: 'update:modelValue', value: V): void }>();
function select(value: V) {
    if (value !== props.modelValue) emit('update:modelValue', value);
}
</script>
