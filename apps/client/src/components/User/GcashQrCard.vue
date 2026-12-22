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
                <p v-if="loading || !qr" class="text-sm text-slate-600">
                    Loading…
                </p>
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
                        :disabled="!qr || loading || !!saving"
                        @click="picker?.click()"
                        >{{ src ? 'Replace QR' : 'Upload QR' }}</BaseButton
                    >
                    <BaseButton
                        v-if="src"
                        class="min-h-11"
                        variant="danger"
                        :loading="saving === 'removal'"
                        :disabled="loading || !!saving"
                        @click="remove"
                        >Remove QR</BaseButton
                    >
                </div>
                <p class="text-xs text-slate-600">
                    PNG or JPEG. Changing it may ask for your password.
                </p>
                <input
                    ref="picker"
                    type="file"
                    accept="image/png,image/jpeg"
                    class="hidden"
                    aria-label="GCash QR image"
                    @change="pick"
                />
            </template>
        </div>
        <BaseModal
            :model-value="previewing"
            title="Use this as the store's GCash QR?"
            max-width="34rem"
            scrollable
            :closable="!saving"
            @update:model-value="previewing = false"
        >
            <div v-if="picked" class="space-y-4">
                <p class="text-sm text-slate-600">
                    Customers will pay the account this QR opens. Check that it
                    is your store's.
                </p>
                <div class="flex justify-center gap-4">
                    <figure v-if="src" class="min-w-0 flex-1 space-y-2">
                        <figcaption
                            class="text-sm font-semibold text-slate-600"
                        >
                            Current
                        </figcaption>
                        <img
                            :src="src"
                            alt="Current GCash QR"
                            :class="PREVIEW_IMAGE"
                        />
                    </figure>
                    <figure class="min-w-0 max-w-64 flex-1 space-y-2">
                        <figcaption class="text-sm font-semibold text-ink">
                            New
                        </figcaption>
                        <img
                            :src="gcashQrSrc(picked)"
                            alt="New GCash QR"
                            :class="PREVIEW_IMAGE"
                        />
                    </figure>
                </div>
            </div>
            <template #footer>
                <BaseButton
                    class="min-h-11"
                    data-autofocus
                    variant="outline"
                    :disabled="!!saving"
                    @click="previewing = false"
                    >Cancel</BaseButton
                >
                <BaseButton
                    class="min-h-11"
                    :loading="saving === 'image'"
                    @click="upload"
                    >{{ src ? 'Replace' : 'Upload' }}</BaseButton
                >
            </template>
        </BaseModal>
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
import { isAxiosError } from 'axios';
import {
    ErrorCode,
    GCASH_QR_CHANGED,
    type GcashQrImage,
    type RemoveGcashQrRequest,
    type SaveGcashQrRequest,
    type StoreGcashQr,
} from '@grocery-pos/contracts';
import api from '@/axios';
import BaseButton from '@/components/ui/BaseButton.vue';
import BaseModal from '@/components/ui/BaseModal.vue';
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue';
import PageCard from '@/components/ui/PageCard.vue';
import ReauthDialog from '@/components/User/Account/ReauthDialog.vue';
import { useConfirm } from '@/composables/useConfirm';
import {
    GCASH_QR_TIMEOUT_MS,
    gcashQrSrc,
    useGcashQr,
} from '@/composables/useGcashQr';
import { isReauthCancelled, useReauth } from '@/composables/useReauth';
import { Color, useUIStore } from '@/stores/ui';
import { apiErrorCode, apiErrorMessages } from '@/utils/api-error';
import { GcashQrFileError, prepareGcashQrImage } from '@/utils/gcash-qr-image';

/**
 * Store settings' "GCash QR" (#705): ADMIN uploads, replaces or removes the
 * one store-wide image, each behind the password step-up (#310). A replaced
 * image can't be recovered, so a pick is only previewed until confirmed.
 * Problems with the picked file are inline, server failures are toasts.
 */
const PREVIEW_IMAGE =
    'mx-auto max-h-[45vh] max-w-full rounded-control border border-slate-200 bg-white p-2';

const ui = useUIStore();
const { qr, src, loading, error, load } = useGcashQr();
const { request, confirm, answer } = useConfirm();
const { isReauthOpen, withReauth, completeReauth, cancelReauth } = useReauth();
const picker = useTemplateRef('picker');
const fileError = ref('');
const saving = ref<'image' | 'removal' | null>(null);
/** The prepared image; kept while the dialog fades out. */
const picked = ref<GcashQrImage | null>(null);
const previewing = ref(false);
/** Only the last pick may open the dialog. */
let picks = 0;

onMounted(load);

/** No answer, or a 5xx: the change may have been made all the same. */
function isUnconfirmed(cause: unknown): boolean {
    return (
        isAxiosError(cause) && (!cause.response || cause.response.status >= 500)
    );
}

/** Reloads the QR after an unconfirmed change and reports what it finds. */
async function reportUnconfirmed(
    cause: unknown,
    version: number,
    image: GcashQrImage | null,
    done: string,
) {
    await load();
    if (error.value || !qr.value)
        ui.queueMessage(
            Color.ERROR,
            "The server didn't confirm the change. Check the current GCash QR before trying again.",
        );
    else if (qr.value.version === version)
        ui.queueMessage(
            Color.ERROR,
            apiErrorMessages(cause, 'Could not change the GCash QR.'),
        );
    else if (qr.value.image?.data === image?.data)
        ui.queueMessage(Color.SUCCESS, done);
    else ui.queueMessage(Color.ERROR, GCASH_QR_CHANGED);
}

/** Sends a change (null: removal); true once the dialog may close. */
async function send(
    path: string,
    body: SaveGcashQrRequest | RemoveGcashQrRequest,
    image: GcashQrImage | null,
    done: string,
): Promise<boolean> {
    saving.value = image ? 'image' : 'removal';
    try {
        const { data } = await withReauth(() =>
            api.post<StoreGcashQr>(path, body, {
                timeout: GCASH_QR_TIMEOUT_MS,
            }),
        );
        qr.value = data;
        ui.queueMessage(Color.SUCCESS, done);
        return true;
    } catch (cause) {
        if (isReauthCancelled(cause)) return false;
        if (isUnconfirmed(cause)) {
            await reportUnconfirmed(cause, body.version, image, done);
            return true;
        }
        ui.queueMessage(
            Color.ERROR,
            apiErrorMessages(cause, 'Could not change the GCash QR.'),
        );
        if (apiErrorCode(cause) !== ErrorCode.CONFLICT) return false;
        await load();
        return true;
    } finally {
        saving.value = null;
    }
}

/** Prepares the picked file and shows it; nothing is sent yet. */
async function pick(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    // So picking the same file again is a change too.
    input.value = '';
    if (!file) return;
    const current = ++picks;
    fileError.value = '';
    try {
        const image = await prepareGcashQrImage(file);
        if (current !== picks) return;
        picked.value = image;
        previewing.value = true;
    } catch (cause) {
        if (current !== picks) return;
        if (!(cause instanceof GcashQrFileError)) console.error(cause);
        fileError.value =
            cause instanceof GcashQrFileError
                ? cause.message
                : 'This image could not be used. Choose another one.';
    }
}

async function upload() {
    if (!qr.value || !picked.value || saving.value) return;
    const body = {
        version: qr.value.version,
        image: picked.value.data,
    } satisfies SaveGcashQrRequest;
    const closes = await send(
        '/settings/gcash-qr',
        body,
        picked.value,
        src.value ? 'GCash QR replaced.' : 'GCash QR uploaded.',
    );
    if (closes) previewing.value = false;
}

async function remove() {
    if (!qr.value || saving.value) return;
    picks++;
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
    await send('/settings/gcash-qr/remove', body, null, 'GCash QR removed.');
}
</script>
