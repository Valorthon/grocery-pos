<template>
    <BaseModal
        v-model="model"
        :closable="!saving"
        title="Save receipt"
        max-width="28rem"
    >
        <p class="text-sm text-muted" data-testid="save-supplier">
            Supplier:
            <span class="font-medium text-ink">{{ supplierName }}</span>
        </p>
        <BaseInput
            v-model="formData.invoiceNumber"
            label="Supplier invoice / DR number (optional)"
            :maxlength="SUPPLIER_LIMITS.INVOICE"
        />
        <BaseInput
            v-model="formData.description"
            label="Description (optional)"
            :placeholder="restockDescription('', supplierName)"
            :maxlength="STRING_LIMITS.DESCRIPTION"
            :error="errors.description"
        />
        <template #footer>
            <BaseButton
                variant="outline"
                :disabled="saving"
                @click="model = false"
                >Cancel</BaseButton
            >
            <BaseButton :loading="saving" @click="handleSubmit">
                <Save class="w-4 h-4" />
                Save
            </BaseButton>
        </template>
    </BaseModal>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { Save } from '@lucide/vue';
import BaseModal from '@/components/ui/BaseModal.vue';
import BaseInput from '@/components/ui/BaseInput.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import { Color, useUIStore } from '@/stores/ui';
import { apiErrorMessages } from '@/utils/api-error';
import { STRING_LIMITS, SUPPLIER_LIMITS } from '@grocery-pos/contracts';
import { SaveForm } from './dto';
import { restockDescription, restockSaveErrors } from './validation';

const props = defineProps<{
    modelValue: boolean;
    /**
     * Saves the draft; resolves true once it is saved. The parent reports
     * its own failures (toasts) and resolves false. The dialog stays open,
     * busy, until this settles, and closes only on success (issue #18).
     */
    save: (payload: SaveForm) => Promise<boolean>;
    /**
     * The supplier picked on the page (#584); an empty description is
     * sent as "Delivery from <supplierName>".
     */
    supplierName: string;
}>();
const emit = defineEmits<{
    (e: 'update:modelValue', value: boolean): void;
}>();

const uiStore = useUIStore();
const saving = ref(false);

// Escape, the backdrop and Cancel cannot close it mid-save.
const model = computed({
    get: () => props.modelValue,
    set: (val) => {
        if (!val && saving.value) return;
        emit('update:modelValue', val);
    },
});

const formData = reactive<SaveForm>({ description: '', invoiceNumber: '' });
const errors = ref<Record<string, string>>({});

async function handleSubmit() {
    if (saving.value) return;
    errors.value = restockSaveErrors(formData);
    if (Object.keys(errors.value).length) return;

    saving.value = true;
    let saved = false;
    try {
        saved = await props.save({
            invoiceNumber: formData.invoiceNumber,
            description: restockDescription(
                formData.description,
                props.supplierName,
            ),
        });
    } catch (error) {
        // A save that threw instead of reporting: never fail silently.
        uiStore.queueMessage(
            Color.ERROR,
            apiErrorMessages(error, 'Error saving. Try again.'),
        );
    } finally {
        saving.value = false;
    }
    if (!saved) return;
    formData.description = '';
    formData.invoiceNumber = '';
    model.value = false;
}
</script>
