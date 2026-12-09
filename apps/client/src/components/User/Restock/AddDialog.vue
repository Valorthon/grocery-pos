<template>
    <BaseModal
        v-model="model"
        :title="isEditMode ? 'Edit item' : 'Add item'"
        subtitle="Search an existing product or add a new one"
        max-width="32rem"
        scrollable
    >
        <div class="space-y-4">
            <template v-if="formData.isNewProduct">
                <CategorySelect
                    v-model="formData.category"
                    :refresh-key="model"
                />
                <label class="block text-sm font-medium"
                    >Unit of measure
                    <select
                        v-model="formData.unit"
                        class="w-full min-h-11 px-3 py-2.5 rounded-control border border-line-strong bg-surface text-sm text-ink focus-ring focus-visible:border-leaf-600 transition-colors"
                    >
                        <option
                            v-for="unit in Object.values(UnitOfMeasure)"
                            :key="unit"
                            :value="unit"
                        >
                            {{ unit }}
                        </option>
                    </select>
                </label>
                <BaseInput
                    v-model="formData.EAN"
                    label="EAN"
                    inputmode="numeric"
                    autocomplete="off"
                    :maxlength="STRING_LIMITS.EAN"
                    :disabled="formData.autoGenerateEAN"
                    :error="errors.EAN"
                />
                <BaseCheckbox
                    v-model="formData.autoGenerateEAN"
                    label="Auto-generate EAN"
                />
            </template>
            <template v-else>
                <BaseCombobox
                    v-model="formData.EAN"
                    v-model:selected="selectedProduct"
                    :options="matchOptions"
                    label="Search product (barcode or name)"
                    placeholder="Start typing..."
                    :maxlength="STRING_LIMITS.PRODUCT_NAME"
                    :loading="isLoadingMatches"
                    :error="errors.EAN || searchError"
                    @search="onSearch"
                />
            </template>

            <BaseCheckbox
                v-if="formData.isNewProduct"
                v-model="formData.tracksExpiry"
                label="Track expiry and batches (online sales only)"
            />
            <div
                v-if="
                    picked?.tracksExpiry ||
                    (formData.isNewProduct && formData.tracksExpiry)
                "
                class="space-y-3"
            >
                <BaseInput
                    v-model="formData.expiryDate"
                    label="Expiry date (required)"
                    type="date"
                />
                <BaseInput
                    v-model="formData.batchNo"
                    label="Batch number (optional)"
                    :maxlength="EXPIRY_LIMITS.BATCH_NO"
                />
                <p
                    v-if="errors.expiryDate"
                    role="alert"
                    class="text-sm text-red-700"
                >
                    {{ errors.expiryDate }}
                </p>
            </div>
            <div class="grid grid-cols-2 gap-4">
                <BaseInput
                    v-model="formData.quantity"
                    :label="`Quantity (${unitLabel(picked?.unit ?? formData.unit)})`"
                    type="number"
                    :inputmode="
                        quantityScale(picked?.unit ?? formData.unit) === 1000
                            ? 'decimal'
                            : 'numeric'
                    "
                    :min="1 / quantityScale(picked?.unit ?? formData.unit)"
                    :step="1 / quantityScale(picked?.unit ?? formData.unit)"
                    :error="errors.quantity"
                />
                <BaseInput
                    v-model="formData.unitCost"
                    :label="`Unit cost (₱/${unitLabel(picked?.unit ?? formData.unit)})`"
                    inputmode="decimal"
                    autocomplete="off"
                    placeholder="0.00"
                    :help="RESTOCK_HELP.unitCost"
                    help-label="About unit cost"
                    :error="errors.unitCost"
                />
            </div>

            <BaseCheckbox
                :model-value="formData.isNewProduct"
                label="This is a new product"
                @update:model-value="setNewProduct"
            />

            <template v-if="formData.isNewProduct">
                <BaseInput
                    v-model="formData.name"
                    label="Product name"
                    :maxlength="STRING_LIMITS.PRODUCT_NAME"
                    :error="errors.name"
                    @update:model-value="clearError('name')"
                    @blur="onNameBlur"
                />
                <BaseInput
                    v-model="formData.price"
                    :label="`Selling Price (₱/${unitLabel(formData.unit)})`"
                    inputmode="decimal"
                    autocomplete="off"
                    placeholder="0.00"
                    :error="errors.price"
                />
            </template>
        </div>

        <template #footer>
            <BaseButton variant="outline" @click="model = false"
                >Cancel</BaseButton
            >
            <BaseButton @click="handleSubmit">
                <Save v-if="isEditMode" class="w-4 h-4" />
                <Plus v-else class="w-4 h-4" />
                {{ isEditMode ? 'Update item' : 'Add item' }}
            </BaseButton>
        </template>
    </BaseModal>
</template>

<script setup lang="ts">
import { RESTOCK_HELP } from './restock-help';
import {
    EXPIRY_LIMITS,
    isExpiryDate,
    normalizeProductName,
    UnitOfMeasure,
    unitOf,
    quantityInput,
    parseQuantity,
    quantityScale,
    unitLabel,
} from '@grocery-pos/contracts';
import { onBeforeUnmount, computed, reactive, ref, watch } from 'vue';
import { Plus, Save } from '@lucide/vue';
import api from '@/axios';
import BaseModal from '@/components/ui/BaseModal.vue';
import CategorySelect from '@/components/User/Product/CategorySelect.vue';
import BaseInput from '@/components/ui/BaseInput.vue';
import BaseCheckbox from '@/components/ui/BaseCheckbox.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import BaseCombobox from '@/components/ui/BaseCombobox.vue';
import type { ComboboxOption } from '@/components/ui/types';
import { AddForm, AddFormInput } from './dto';
import { restockLineErrors } from './validation';
import { Color, useUIStore } from '@/stores/ui';
import { STRING_LIMITS, type ProductCostView } from '@grocery-pos/contracts';
import { centavosToPesoInput, pesosToCentavos } from '@/utils/currency';
import { apiErrorMessages } from '@/utils/api-error';
import { productNameCharactersError } from '@/utils/rules';
import { toEnsureValidQuery } from '@/utils/payloads';
import { useProductMatches } from '@/composables/useProductMatches';
import type { ScannedLine } from '@/composables/useBarcodeCapture';

const props = defineProps<{
    modelValue: boolean;
    item?: AddForm;
    /** A page-wide scan (#214): its product, or an unknown code's EAN. */
    scanned?: ScannedLine;
}>();

const emit = defineEmits<{
    (e: 'update:modelValue', value: boolean): void;
    (e: 'add', payload: AddForm): void;
    (e: 'update', payload: AddForm): void;
}>();

const model = computed({
    get: () => props.modelValue,
    set: (val) => emit('update:modelValue', val),
});

const uiStore = useUIStore();
const formData = reactive<AddFormInput>({
    unit: UnitOfMeasure.PIECE,
    autoGenerateEAN: false,
    EAN: '',
    quantity: '',
    unitCost: '',
    isNewProduct: false,
    name: '',
    price: '',
    product: '',
});

const errors = ref<Record<string, string>>({});
const isEditMode = computed(
    () => !!props.item && Object.keys(props.item).length > 0,
);

const {
    matches,
    options: matchOptions,
    loading: isLoadingMatches,
    error: searchError,
    debouncedSearch,
    reset: resetMatches,
} = useProductMatches();

/** The existing product picked from the matches, as it was when picked. */
interface PickedProduct {
    tracksExpiry?: boolean;
    unit?: UnitOfMeasure;
    product: string;
    name: string;
    EAN: string;
}

/**
 * Only a pick sets this, and only the pick's own snapshot is shown or sent:
 * editable fields (the search text, a new product's name or EAN) never
 * keep a product id attached (issue #17).
 */
const picked = ref<PickedProduct | null>(null);
let costGeneration = 0;
onBeforeUnmount(() => {
    costGeneration++;
});

const selectedProduct = computed<ComboboxOption | null>({
    get: () =>
        picked.value
            ? {
                  value: picked.value.product,
                  label: picked.value.name,
                  subtitle: `EAN: ${picked.value.EAN}`,
              }
            : null,
    set: (opt) => {
        const generation = ++costGeneration;
        if (opt?.value !== picked.value?.product) {
            formData.expiryDate = undefined;
            formData.batchNo = undefined;
        }
        const match = opt
            ? matches.value.find((m) => m.product === opt.value)
            : undefined;
        picked.value = opt
            ? {
                  tracksExpiry: match?.tracksExpiry,
                  product: opt.value,
                  name: opt.label,
                  EAN: match?.EAN ?? opt.display ?? '',
                  unit: unitOf(match?.unit),
              }
            : null;
        if (picked.value && !props.item) loadCostDefault(generation);
        clearError('EAN');
    },
});

/** Prefills the unit cost from the picked product's latest receipt. */
function loadCostDefault(generation: number) {
    if (!picked.value) return;
    const product = picked.value.product;
    const previousCost = formData.unitCost;
    void api
        .get<ProductCostView[]>('/suppliers/costs', {
            params: { products: product },
        })
        .then((response) => {
            if (
                generation !== costGeneration ||
                !props.modelValue ||
                picked.value?.product !== product ||
                formData.unitCost !== previousCost
            )
                return;
            const cost = response.data[0]?.lastCost;
            if (cost !== undefined)
                formData.unitCost = centavosToPesoInput(cost);
        })
        .catch((cause) =>
            uiStore.queueMessage(
                Color.ERROR,
                apiErrorMessages(
                    cause,
                    'Cost default unavailable; enter the actual unit cost.',
                ),
            ),
        );
}

/** Leaving a new product's name checks its characters (#507). */
function onNameBlur() {
    if (!props.modelValue) return;
    const message = productNameCharactersError(formData.name);
    if (message) errors.value = { ...errors.value, name: message };
}

function clearError(...fields: string[]) {
    const next = { ...errors.value };
    for (const field of fields) delete next[field];
    errors.value = next;
}

function onSearch(query: string) {
    clearError('EAN');
    debouncedSearch(query);
}

/**
 * Switching between "existing" and "new product" starts that part of the
 * line over, so nothing picked or typed for one mode leaks into the other.
 */
function setNewProduct(isNew: boolean) {
    formData.isNewProduct = isNew;
    formData.tracksExpiry = false;
    formData.expiryDate = undefined;
    formData.batchNo = undefined;
    picked.value = null;
    formData.EAN = '';
    formData.name = '';
    formData.category = undefined;
    formData.price = '';
    formData.autoGenerateEAN = false;
    clearError('EAN', 'name', 'price');
    resetMatches();
}

watch(
    () => props.modelValue,
    (open) => {
        costGeneration++;
        if (!open) return;
        const item = props.item;
        const isNew = item?.isNewProduct ?? false;
        formData.isNewProduct = isNew;
        formData.tracksExpiry = item?.tracksExpiry ?? false;
        formData.expiryDate = item?.expiryDate;
        formData.batchNo = item?.batchNo;
        formData.category = isNew ? item?.category : undefined;
        formData.autoGenerateEAN = isNew
            ? (item?.autoGenerateEAN ?? false)
            : false;
        formData.EAN = item?.EAN ?? '';
        formData.unit = item?.unit ?? UnitOfMeasure.PIECE;
        formData.quantity = item ? quantityInput(item.quantity, item.unit) : '';
        formData.unitCost =
            item?.unitCost != null ? centavosToPesoInput(item.unitCost) : '';
        formData.product = '';
        formData.name = isNew ? (item?.name ?? '') : '';
        formData.price =
            isNew && item?.price ? centavosToPesoInput(item.price) : '';
        picked.value =
            !isNew && item?.product
                ? {
                      tracksExpiry: item.tracksExpiry,
                      product: item.product,
                      name: item.name,
                      EAN: item.EAN,
                      unit: unitOf(item.unit),
                  }
                : null;
        errors.value = {};
        resetMatches();
        const scanned = item ? undefined : props.scanned;
        if (scanned?.product) {
            const product = scanned.product;
            picked.value = {
                tracksExpiry: product.tracksExpiry,
                product: product._id,
                name: product.name,
                EAN: product.EAN,
                unit: unitOf(product.unit),
            };
            formData.EAN = product.EAN;
            loadCostDefault(costGeneration);
        } else if (scanned?.EAN) {
            formData.isNewProduct = true;
            formData.autoGenerateEAN = false;
            formData.EAN = scanned.EAN;
        }
    },
);

const handleSubmit = async () => {
    errors.value = restockLineErrors({
        ...formData,
        unit: picked.value?.unit ?? formData.unit,
        product: formData.isNewProduct ? '' : (picked.value?.product ?? ''),
    });
    const tracked = formData.isNewProduct
        ? formData.tracksExpiry
        : picked.value?.tracksExpiry;
    if (tracked && !isExpiryDate(formData.expiryDate))
        errors.value.expiryDate = 'Choose a valid expiry date.';
    if (Object.keys(errors.value).length) return;

    if (formData.isNewProduct) {
        try {
            await api.get('products/ensureValid', {
                params: toEnsureValidQuery(formData),
            });
        } catch (err) {
            uiStore.queueMessage(
                Color.ERROR,
                apiErrorMessages(err, 'Could not check the product'),
            );
            return;
        }
    }

    const amounts = {
        ...(tracked && {
            tracksExpiry: true,
            expiryDate: formData.expiryDate,
            ...(formData.batchNo?.trim() && {
                batchNo: formData.batchNo.trim(),
            }),
        }),
        quantity: parseQuantity(
            formData.quantity,
            picked.value?.unit ?? formData.unit,
        )!,
        ...((picked.value?.unit ?? formData.unit) && {
            unit: picked.value?.unit ?? formData.unit,
        }),
        unitCost: pesosToCentavos(formData.unitCost),
    };
    // A new product never carries a product id; an existing one never
    // carries new-product fields, and shows exactly what was picked.
    const payload: AddForm =
        formData.isNewProduct || !picked.value
            ? {
                  isNewProduct: true,
                  ...(formData.category && { category: formData.category }),
                  autoGenerateEAN: formData.autoGenerateEAN,
                  EAN: formData.EAN,
                  // Shown in the draft list as it will be stored (#443).
                  name: normalizeProductName(formData.name),
                  price: pesosToCentavos(formData.price),
                  ...amounts,
              }
            : {
                  isNewProduct: false,
                  autoGenerateEAN: false,
                  EAN: picked.value.EAN,
                  name: picked.value.name,
                  product: picked.value.product,
                  ...amounts,
              };
    if (isEditMode.value) emit('update', payload);
    else emit('add', payload);
    model.value = false;
};
</script>
