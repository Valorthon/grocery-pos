<template>
    <PageCard heading="GCash QR">
        <div class="p-5 space-y-4" data-testid="gcash-qr">
            <p class="text-sm text-slate-600">
                One QR for the whole store, for customers paying by GCash. It
                does not confirm that a payment arrived.
            </p>
            <div v-if="error" class="space-y-2">
                <p role="alert" class="text-sm text-red-700">{{ error }}</p>
                <BaseButton variant="outline" @click="load">Retry</BaseButton>
            </div>
            <template v-else>
                <p v-if="!qr" class="text-sm text-slate-600">Loading…</p>
                <template v-else-if="src">
                    <img
                        :src="src"
                        alt="The store's GCash QR"
                        class="block w-64 max-w-full h-auto rounded-control border border-slate-200 bg-white p-2"
                    />
                    <p class="text-xs text-slate-600">
                        Scan it with a phone to check that it opens your store's
                        GCash account.
                    </p>
                </template>
                <p v-else class="text-sm text-slate-600">
                    No GCash QR uploaded.
                </p>
                <p v-if="fileError" role="alert" class="text-sm text-red-700">
                    {{ fileError }}
                </p>
                <div class="flex flex-wrap gap-2">
                    <BaseButton
                        class="min-h-11"
                        :loading="saving === 'image'"
                        :disabled="!qr || !!saving"
                        @click="picker?.click()"
                        >{{ src ? 'Replace QR' : 'Upload QR' }}</BaseButton
                    >
                    <BaseButton
                        v-if="src"
                        class="min-h-11"
                        variant="danger"
                        :loading="saving === 'removal'"
                        :disabled="!!saving"
                        @click="remove"
                        >Remove QR</BaseButton
                    >
                </div>
                <p class="text-xs text-slate-600">
                    PNG or JPEG. Changing it asks for your password.
                </p>
                <input
                    ref="picker"
                    type="file"
                    accept="image/png,image/jpeg"
                    class="hidden"
                    aria-label="GCash QR image"
                    @change="upload"
                />
            </template>
        </div>
        <ConfirmDialog :request="request" @answer="answer" />
        <ReauthDialog
            :model-value="isReauthOpen"
            @confirmed="completeReauth"
            @cancel="cancelReauth"
        />
    </PageCard>
</template>

<script setup lang="ts">
import { onMounted, ref, useTemplateRef } from 'vue';
import {
    ErrorCode,
    type RemoveGcashQrRequest,
    type SaveGcashQrRequest,
    type StoreGcashQr,
} from '@grocery-pos/contracts';
import api from '@/axios';
import BaseButton from '@/components/ui/BaseButton.vue';
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue';
import PageCard from '@/components/ui/PageCard.vue';
import ReauthDialog from '@/components/User/Account/ReauthDialog.vue';
import { useConfirm } from '@/composables/useConfirm';
import { useGcashQr } from '@/composables/useGcashQr';
import { isReauthCancelled, useReauth } from '@/composables/useReauth';
import { Color, useUIStore } from '@/stores/ui';
import { apiErrorCode, apiErrorMessages } from '@/utils/api-error';
import { GcashQrFileError, prepareGcashQrImage } from '@/utils/gcash-qr-image';

/**
 * Store settings' "GCash QR" (#705): ADMIN uploads, replaces or removes the
 * one store-wide image, each after a password re-entry (#310). Problems
 * with the picked file are inline, server failures are toasts.
 */
const ui = useUIStore();
const { qr, src, error, load } = useGcashQr();
const { request, confirm, answer } = useConfirm();
const { isReauthOpen, withReauth, completeReauth, cancelReauth } = useReauth();
const picker = useTemplateRef('picker');
const fileError = ref('');
const saving = ref<'image' | 'removal' | null>(null);

onMounted(load);

async function send(
    kind: 'image' | 'removal',
    prepare: () => Promise<StoreGcashQr>,
    done: string,
) {
    saving.value = kind;
    try {
        qr.value = await prepare();
        ui.queueMessage(Color.SUCCESS, done);
    } catch (cause) {
        if (isReauthCancelled(cause)) return;
        if (cause instanceof GcashQrFileError) {
            fileError.value = cause.message;
            return;
        }
        ui.queueMessage(
            Color.ERROR,
            apiErrorMessages(cause, 'Could not change the GCash QR.'),
        );
        // Someone else changed it: show theirs before another try.
        if (apiErrorCode(cause) === ErrorCode.CONFLICT) await load();
    } finally {
        saving.value = null;
    }
}

async function upload(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    // So picking the same file again is a change too.
    input.value = '';
    if (!file || !qr.value || saving.value) return;
    fileError.value = '';
    const { version, image } = qr.value;
    await send(
        'image',
        async () => {
            const body = {
                version,
                image: await prepareGcashQrImage(file),
            } satisfies SaveGcashQrRequest;
            const { data } = await withReauth(() =>
                api.post<StoreGcashQr>('/settings/gcash-qr', body),
            );
            return data;
        },
        image ? 'GCash QR replaced.' : 'GCash QR uploaded.',
    );
}

async function remove() {
    if (!qr.value || saving.value) return;
    fileError.value = '';
    const body = { version: qr.value.version } satisfies RemoveGcashQrRequest;
    if (
        !(await confirm({
            title: 'Remove the GCash QR?',
            message:
                'Customers will no longer see it until another one is uploaded.',
            confirmLabel: 'Remove',
            danger: true,
        }))
    )
        return;
    await send(
        'removal',
        async () =>
            (
                await withReauth(() =>
                    api.post<StoreGcashQr>('/settings/gcash-qr/remove', body),
                )
            ).data,
        'GCash QR removed.',
    );
}
</script>
