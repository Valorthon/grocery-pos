<template>
    <BaseModal
        :model-value="true"
        :title="product.name"
        max-width="72rem"
        scrollable
        initial-focus="dialog"
        :closable="!saving"
        @update:model-value="
            (value) => {
                if (!value) void requestClose();
            }
        "
    >
        <div class="px-5 pt-4 space-y-3">
            <div
                class="flex flex-wrap items-center gap-2"
                data-testid="product-header"
            >
                <span
                    class="font-mono text-sm text-muted"
                    data-testid="product-ean"
                    >{{ product.EAN }}</span
                >
                <Badge
                    data-testid="unit-badge"
                    :title="`Unit ${unitLabel(product.unit)} cannot be changed`"
                    >{{ unitLabel(product.unit)
                    }}<span class="sr-only"
                        >, unit cannot be changed</span
                    ></Badge
                >
                <StatusBadge
                    :status="product.isActive === false ? 'archived' : 'active'"
                    :map="PRODUCT_STATUS"
                    data-testid="product-status"
                />
            </div>
            <div
                role="tablist"
                aria-label="Product"
                class="flex gap-1 overflow-x-auto border-b border-line"
                @keydown="onTabKey"
            >
                <button
                    v-for="item in tabs"
                    :id="`${uid}-tab-${item.key}`"
                    :key="item.key"
                    type="button"
                    role="tab"
                    class="min-h-11 shrink-0 border-b-2 px-3 text-sm font-semibold focus-ring"
                    :class="
                        tab === item.key
                            ? 'border-leaf-600 text-ink'
                            : 'border-transparent text-muted hover:text-ink'
                    "
                    :aria-selected="tab === item.key"
                    :aria-controls="`${uid}-panel-${item.key}`"
                    :tabindex="tab === item.key ? 0 : -1"
                    :data-testid="`tab-${item.key}`"
                    @click="select(item.key)"
                >
                    {{ item.label }}
                </button>
            </div>
        </div>
        <!-- Details stays mounted so switching tabs keeps unsaved edits. -->
        <div
            v-show="tab === 'details'"
            :id="`${uid}-panel-details`"
            role="tabpanel"
            :aria-labelledby="`${uid}-tab-details`"
            data-testid="panel-details"
        >
            <EditProductDialog
                ref="details"
                embedded
                :readonly="!editable"
                :product="product"
                :model-value="true"
                @update:model-value="
                    (value) => {
                        if (!value) void requestClose();
                    }
                "
                @saved="onSaved"
            />
        </div>
        <div
            v-if="visited.has('history')"
            v-show="tab === 'history'"
            :id="`${uid}-panel-history`"
            role="tabpanel"
            :aria-labelledby="`${uid}-tab-history`"
            data-testid="panel-history"
        >
            <StockHistory
                embedded
                :product="product"
                :ean="product.EAN"
                :reorder-level="
                    formatQuantity(reorderLevelOf(product), product.unit)
                "
                @close="emit('close')"
            />
        </div>
        <div
            v-if="hasBatches && visited.has('batches')"
            v-show="tab === 'batches'"
            :id="`${uid}-panel-batches`"
            role="tabpanel"
            :aria-labelledby="`${uid}-tab-batches`"
            data-testid="panel-batches"
        >
            <ProductBatches :product="product" :before-leave="mayLeave" />
        </div>
        <ConfirmDialog :request="request" @answer="answer" />
    </BaseModal>
</template>
<script setup lang="ts">
/**
 * One product panel (#582): Details (the Edit Product form, read-only
 * without edit rights), Stock history and, for expiry-tracked products,
 * Batches. Details stays mounted, so its edits survive tab switches;
 * closing with unsaved edits asks first.
 */
import { computed, reactive, ref, useId } from 'vue';
import {
    formatQuantity,
    reorderLevelOf,
    unitLabel,
    type ProductView,
} from '@grocery-pos/contracts';
import BaseModal from '@/components/ui/BaseModal.vue';
import Badge from '@/components/ui/Badge.vue';
import StatusBadge from '@/components/ui/StatusBadge.vue';
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue';
import { useConfirm } from '@/composables/useConfirm';
import { PRODUCT_STATUS } from '@/views/User/list-help';
import EditProductDialog from './EditProductDialog.vue';
import StockHistory from '@/components/User/Inventory/StockHistory.vue';
import ProductBatches from '@/components/User/Inventory/ProductBatches.vue';
import type { ProductPanelTab } from './product-panel';

const props = defineProps<{
    product: ProductView;
    /** RESTOCKER/ADMIN: Details is editable. */
    editable: boolean;
    initialTab?: ProductPanelTab;
}>();
const emit = defineEmits<{ close: []; saved: [] }>();
const uid = useId();
const details = ref<{ dirty: boolean; saving: boolean } | null>(null);
const saving = computed(() => details.value?.saving ?? false);
const hasBatches = computed(() => props.product.tracksExpiry === true);
const tabs = computed(() => [
    { key: 'details' as const, label: 'Details' },
    { key: 'history' as const, label: 'Stock history' },
    ...(hasBatches.value
        ? [{ key: 'batches' as const, label: 'Batches' }]
        : []),
]);
const start: ProductPanelTab =
    props.initialTab === 'batches' && !hasBatches.value
        ? 'details'
        : (props.initialTab ?? (props.editable ? 'details' : 'history'));
const tab = ref<ProductPanelTab>(start);
const visited = reactive(new Set<ProductPanelTab>([start]));
function select(key: ProductPanelTab) {
    tab.value = key;
    visited.add(key);
}
/** ←/→ (and Home/End) move between the tabs, no wrap. */
function onTabKey(event: KeyboardEvent) {
    const keys = tabs.value.map((item) => item.key);
    const at = keys.indexOf(tab.value);
    const next =
        event.key === 'ArrowRight'
            ? Math.min(at + 1, keys.length - 1)
            : event.key === 'ArrowLeft'
              ? Math.max(at - 1, 0)
              : event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? keys.length - 1
                  : -1;
    if (next < 0) return;
    event.preventDefault();
    select(keys[next]);
    document.getElementById(`${uid}-tab-${keys[next]}`)?.focus();
}
const { request, confirm, answer } = useConfirm();
let saved = false;
let asking = false;
/**
 * True when nothing unsaved would be lost, or the user chose Discard;
 * Keep editing returns to Details. Closing and leaving the page (a batch
 * Write off) both ask through it.
 */
async function mayLeave(): Promise<boolean> {
    if (saved || !details.value?.dirty) return true;
    asking = true;
    const discard = await confirm({
        title: 'Discard changes?',
        message: `Your changes to ${props.product.name} are not saved.`,
        confirmLabel: 'Discard',
        cancelLabel: 'Keep editing',
        danger: true,
    }).finally(() => (asking = false));
    if (!discard) select('details');
    return discard;
}
async function requestClose() {
    if (saved || saving.value || asking) return;
    if (!(await mayLeave())) return;
    emit('close');
}
/** A successful save closes the panel; nothing is left to discard. */
function onSaved() {
    saved = true;
    emit('saved');
    emit('close');
}
</script>
