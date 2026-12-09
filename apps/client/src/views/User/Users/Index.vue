<template>
    <PageFrame>
        <template #actions>
            <BaseButton
                size="sm"
                variant="outline"
                data-testid="open-role-guide"
                @click="rolesOpen = true"
            >
                <Shield class="w-4 h-4" aria-hidden="true" />
                What each role can do
            </BaseButton>
            <BaseButton size="sm" @click="openCreate">
                <Plus class="w-4 h-4" />
                Add User
            </BaseButton>
        </template>
        <PageCard>
            <FilterBar
                v-model:search="searchName"
                search-label="Search Name"
                :maxlength="STRING_LIMITS.USERNAME"
                :clearable="false"
                class="px-5 py-4 border-b border-line"
                @search="applySearch"
            />

            <BaseTable
                v-model:page="page"
                v-model:items-per-page="limit"
                :headers="headers"
                :items="serverItems"
                :loading="loading"
                :error="loadError"
                empty-text="No users found"
                :items-length="totalItems"
                row-click
                :row-clickable="canEdit"
                row-hint="Press Enter to edit the user"
                @click:row="openEdit"
                @retry="fetchUsers"
            >
                <template #cell-name="{ item }">
                    <span data-testid="user-name">{{ item.name }}</span>
                    <!-- Phones (#627): the roles on a second line. -->
                    <span
                        class="block text-xs text-muted sm:hidden"
                        data-testid="row-meta"
                        >{{ item.roles.map(roleLabel).join(', ') }}</span
                    >
                </template>
                <template #cell-roles="{ item }">
                    <div class="flex flex-wrap gap-1">
                        <Badge
                            v-for="role in item.roles"
                            :key="role"
                            color="primary"
                            >{{ roleLabel(role) }}</Badge
                        >
                    </div>
                </template>
                <template #cell-isActive="{ item }">
                    <Badge :color="item.isActive ? 'success' : 'error'">{{
                        item.isActive ? 'Active' : 'Inactive'
                    }}</Badge>
                </template>
                <template #cell-actions="{ item }">
                    <RowActions
                        :label="item.name"
                        :actions="rowActions(item)"
                    />
                </template>
            </BaseTable>
        </PageCard>
    </PageFrame>

    <!-- The Roles page as a dialog (#580); /admin/roles opens it too. -->
    <BaseModal
        v-model="rolesOpen"
        title="What each role can do"
        subtitle="Give a user several roles to combine them."
        scrollable
        max-width="72rem"
    >
        <RoleGuide />
    </BaseModal>

    <BaseModal
        v-model="createModel"
        title="Add User"
        scrollable
        max-width="36rem"
        :closable="!saving"
    >
        <div class="space-y-4">
            <BaseInput
                v-model="createForm.name"
                label="Username"
                :maxlength="STRING_LIMITS.USERNAME"
                :error="createErrors.name"
                @update:model-value="clearCreateError('name')"
            />
            <BaseInput
                v-model="createForm.password"
                label="Password"
                type="password"
                :placeholder="PASSWORD_HINT"
                :error="
                    createErrors.password ||
                    (createForm.password ? createPasswordError : '')
                "
                @update:model-value="clearCreateError('password')"
            />
            <div>
                <span
                    id="create-roles-heading"
                    class="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-2"
                    >Roles</span
                >
                <RoleCards
                    id-prefix="create-role"
                    labelledby="create-roles-heading"
                    :roles="grantableRoles"
                    :selected="createForm.roles"
                    @toggle="
                        (role, checked) => {
                            toggleRole(createForm.roles, role, checked);
                            clearCreateError('roles');
                        }
                    "
                />
                <p
                    v-if="createErrors.roles"
                    data-testid="create-roles-error"
                    class="text-xs text-red-600 mt-1"
                >
                    {{ createErrors.roles }}
                </p>
            </div>
        </div>
        <template #footer>
            <BaseButton
                variant="outline"
                :disabled="saving"
                @click="createModel = false"
                >Cancel</BaseButton
            >
            <BaseButton :loading="saving" @click="createUser">Save</BaseButton>
        </template>
    </BaseModal>

    <BaseModal
        v-model="editModel"
        title="Edit User"
        scrollable
        max-width="36rem"
        :closable="!saving"
    >
        <div class="space-y-4">
            <BaseInput
                v-model="editForm.name"
                label="Username"
                :maxlength="STRING_LIMITS.USERNAME"
                :error="editErrors.name"
                @update:model-value="editErrors = {}"
            />
            <BaseInput
                v-if="canResetPassword"
                v-model="editForm.password"
                label="New Password (optional)"
                type="password"
                :placeholder="`${PASSWORD_HINT}, or blank to keep it`"
                :error="editPasswordError"
            />
            <div>
                <span
                    id="edit-roles-heading"
                    class="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-2"
                    >Roles</span
                >
                <RoleCards
                    id-prefix="edit-role"
                    labelledby="edit-roles-heading"
                    hint-id="roles-locked-hint"
                    :roles="roleOptions"
                    :selected="editForm.roles"
                    :is-disabled="
                        (role) =>
                            isEditingSelf || !grantableRoles.includes(role)
                    "
                    @toggle="
                        (role, checked) =>
                            toggleRole(editForm.roles, role, checked)
                    "
                />
                <p
                    v-if="rolesLockedReason"
                    id="roles-locked-hint"
                    class="mt-2 text-xs text-slate-500"
                    data-testid="roles-locked-hint"
                >
                    {{ rolesLockedReason }}
                </p>
            </div>
            <div>
                <BaseCheckbox
                    v-model="editForm.isActive"
                    label="Active"
                    :disabled="!canToggleActive"
                />
                <p
                    v-if="!canToggleActive"
                    class="mt-1 text-xs text-slate-500"
                    data-testid="self-active-hint"
                >
                    You can't deactivate your own account.
                </p>
            </div>
        </div>
        <template #footer>
            <BaseButton
                variant="outline"
                :disabled="saving"
                @click="editModel = false"
                >Cancel</BaseButton
            >
            <BaseButton
                :loading="saving"
                :disabled="!!editPasswordError"
                @click="updateUser"
                >Save</BaseButton
            >
        </template>
    </BaseModal>

    <SetManagerPinDialog :user="pinUser" @close="pinUser = null" />
    <ReauthDialog
        :model-value="isReauthOpen"
        @confirmed="completeReauth"
        @cancel="cancelReauth"
    />
    <ConfirmDialog :request="confirmRequest" @answer="answerConfirm" />
</template>

<script setup lang="ts">
import { USER_HELP } from '../list-help';
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Plus, Shield } from '@lucide/vue';
import RoleGuide from '../Roles/RoleGuide.vue';
import FilterBar from '@/components/ui/FilterBar.vue';
import api from '@/axios';
import PageCard from '@/components/ui/PageCard.vue';
import PageFrame from '@/components/ui/PageFrame.vue';
import BaseTable from '@/components/ui/BaseTable.vue';
import RowActions from '@/components/ui/RowActions.vue';
import type { RowAction } from '@/components/ui/row-actions';
import BaseInput from '@/components/ui/BaseInput.vue';
import BaseButton from '@/components/ui/BaseButton.vue';
import BaseModal from '@/components/ui/BaseModal.vue';
import BaseCheckbox from '@/components/ui/BaseCheckbox.vue';
import Badge from '@/components/ui/Badge.vue';
import RoleCards from './RoleCards.vue';
import { roleLabel } from '../role-look';
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue';
import SetManagerPinDialog from '@/components/User/SetManagerPinDialog.vue';
import ReauthDialog from '@/components/User/Account/ReauthDialog.vue';
import { isReauthCancelled, useReauth } from '@/composables/useReauth';
import { useConfirm } from '@/composables/useConfirm';
import {
    fieldErrors,
    PASSWORD_HINT,
    passwordError,
    textError,
} from '@/utils/rules';
import { Color, useUIStore } from '@/stores/ui';
import { Role, useAuthStore } from '@/stores/auth';
import {
    ASSIGNABLE_ROLES,
    canGrantRole,
    canManageUser,
    type CreateUsersRequest,
    type Paginated,
    STRING_LIMITS,
    type UpdateUsersRequest,
    type UserUpdate,
    type UserView,
} from '@grocery-pos/contracts';
import {
    useAppliedFilters,
    useListFetch,
    useListPaging,
} from '@/composables/useListFetch';
import { apiErrorMessages, isDuplicateName } from '@/utils/api-error';

const { page, limit, search } = useListPaging(() => fetchUsers(), 10);
const totalItems = ref(0);
const searchName = ref('');
// What the list was last searched for: paging and Retry reuse it.
const { applied, apply: applySearch } = useAppliedFilters(
    () => ({ name: searchName.value }),
    search,
);
const serverItems = ref<UserView[]>([]);
const pinUser = ref<UserView | null>(null);

const uiStore = useUIStore();
const saving = ref(false);
// Step-up (#310): a guarded save asks for the own password, then retries.
const { isReauthOpen, withReauth, completeReauth, cancelReauth } = useReauth();

const authStore = useAuthStore();

// "What each role can do" (#580): `?roles=1` (the old Roles page's
// address redirects here with it) opens the dialog; closing drops it.
const route = useRoute() as ReturnType<typeof useRoute> | undefined;
const router = useRouter() as ReturnType<typeof useRouter> | undefined;
const rolesOpen = ref(route?.query.roles === '1');
watch(
    () => route?.query.roles,
    (roles) => {
        if (roles === '1') rolesOpen.value = true;
    },
);
watch(rolesOpen, (open) => {
    if (!open && route?.query.roles !== undefined && router)
        void router.replace({ query: { ...route.query, roles: undefined } });
});
const myRoles = computed(() => authStore.user?.roles ?? []);

// The server enforces all of this (issue #3); the form only hides what it
// would refuse. A user manager grants and manages only SELLER, ADJUSTER
// and RESTOCKER (MANAGEABLE_ROLES); ADMIN and USER_MANAGER holders are
// admin-only. Nobody changes their own roles, and only an admin resets
// someone else's password.
const roleOptions = ASSIGNABLE_ROLES;
const grantableRoles = computed(() =>
    roleOptions.filter((role) => canGrantRole(myRoles.value, role)),
);

function canEdit(item: UserView): boolean {
    return isSelf(item) || canManageUser(myRoles.value, item.roles);
}

/**
 * Edit (the row's own target, or disabled with the reason) and, for an
 * ADMIN viewer on an Admin/Supervisor row, Manager PIN (#311).
 */
function rowActions(item: UserView): RowAction[] {
    const editable = canEdit(item);
    return [
        {
            label: 'Edit',
            disabled: !editable,
            reason: editable ? undefined : 'Only an admin can edit this user',
            onSelect: () => openEdit(item),
        },
        ...(authStore.isAdmin &&
        item.roles.some((r) => r === Role.Admin || r === Role.Supervisor)
            ? [{ label: 'Manager PIN', onSelect: () => (pinUser.value = item) }]
            : []),
    ];
}

const headers = [
    { key: 'name', title: 'Name' },
    {
        key: 'roles',
        title: 'Roles',
        hideBelow: 'sm' as const,
        help: USER_HELP.roles,
    },
    { key: 'isActive', title: 'Status', help: USER_HELP.status },
    { key: 'actions', title: 'Actions', align: 'right' as const },
];

const isCreateOpen = ref(false);
const createForm = ref({ name: '', password: '', roles: [] as Role[] });

const isEditOpen = ref(false);

/**
 * The dialogs' v-model: Escape, the backdrop and Cancel cannot close one
 * while its save is in flight (as the save dialogs, issue #18).
 */
function guardedOpen(open: typeof isCreateOpen) {
    return computed({
        get: () => open.value,
        set: (value: boolean) => {
            if (!value && saving.value) return;
            open.value = value;
        },
    });
}
const createModel = guardedOpen(isCreateOpen);
const editModel = guardedOpen(isEditOpen);
const editForm = ref({
    _id: '',
    /** The row's username when the dialog opened, as stored. */
    originalName: '',
    name: '',
    password: '',
    roles: [] as Role[],
    isActive: true,
});
/** Why the new username would be refused (issue #106), set on Save. */
const editErrors = ref<{ name?: string }>({});

const {
    request: confirmRequest,
    confirm,
    answer: answerConfirm,
} = useConfirm();

/**
 * The username as the API stores it (`UpdateFields.name`: trimmed and
 * lowercased), so "Ana " for "ana" is no rename.
 */
const newName = computed(() => editForm.value.name.trim().toLowerCase());
const isRename = computed(() => newName.value !== editForm.value.originalName);

// Your own row: by id when the session knows it (a rename would leave the
// stored username stale), else by username (a user cached before the
// id was sent).
function isSelf(row: { _id: string; name: string }): boolean {
    const me = authStore.user;
    if (!me) return false;
    return me.userId ? row._id === me.userId : row.name === me.username;
}
// By the row as opened: typing a new username must not change whose row
// this is (a cached user without an id is matched by name).
const isEditingSelf = computed(() =>
    isSelf({ _id: editForm.value._id, name: editForm.value.originalName }),
);
// A user manager may rename themselves but not deactivate themselves
// (issue #61). An admin may, unless they are the last active one, which
// the server checks.
const canToggleActive = computed(
    () => authStore.isAdmin || !isEditingSelf.value,
);
const canResetPassword = computed(
    () => authStore.isAdmin && !isEditingSelf.value,
);

/** Why some role cards in the editor are disabled (#297), or ''. */
const rolesLockedReason = computed(() => {
    if (isEditingSelf.value) return "You can't change your own roles.";
    const locked = roleOptions
        .filter((role) => !grantableRoles.value.includes(role))
        .map(roleLabel);
    return locked.length ? `Only an admin can grant ${locked.join(', ')}.` : '';
});

const createPasswordError = computed(() =>
    passwordError(createForm.value.password),
);
const editPasswordError = computed(() =>
    canResetPassword.value ? passwordError(editForm.value.password, true) : '',
);

function toggleRole(list: Role[], role: Role, checked: boolean) {
    if (checked) {
        if (!list.includes(role)) list.push(role);
    } else {
        const i = list.indexOf(role);
        if (i > -1) list.splice(i, 1);
    }
}

const {
    loading,
    error: loadError,
    load: fetchUsers,
} = useListFetch(
    () =>
        api.get<Paginated<UserView>>(`/users`, {
            params: {
                page: page.value,
                limit: limit.value,
                name: applied.value.name?.toLowerCase(),
            },
        }),
    (result) => {
        serverItems.value = result.data.data;
        totalItems.value = result.data.totalItems;
    },
    'Could not load the users.',
);

void fetchUsers();

/** Why each create field would be refused, set when Save is pressed. */
const createErrors = ref<Record<string, string>>({});

/**
 * The API's `CreateFields` rules (issue #20): a username, trimmed, of at
 * most `STRING_LIMITS.USERNAME`; the password policy; at least one role.
 */
function createFormErrors(): Record<string, string> {
    return fieldErrors({
        name: textError(createForm.value.name, STRING_LIMITS.USERNAME),
        password: passwordError(createForm.value.password),
        roles: createForm.value.roles.length ? '' : 'Pick at least one role',
    });
}

/** Drops a field's Save error once it is edited (as #17's dialogs). */
function clearCreateError(field: string) {
    const next = { ...createErrors.value };
    delete next[field];
    createErrors.value = next;
}

/** Opens the Add User dialog empty: an earlier Cancel kept nothing. */
function openCreate() {
    createForm.value = { name: '', password: '', roles: [] };
    createErrors.value = {};
    isCreateOpen.value = true;
}

async function createUser() {
    if (saving.value) return;
    createErrors.value = createFormErrors();
    if (Object.keys(createErrors.value).length) return;
    saving.value = true;
    try {
        const body = {
            users: [
                {
                    name: createForm.value.name,
                    password: createForm.value.password,
                    roles: createForm.value.roles,
                },
            ],
        } satisfies CreateUsersRequest;
        await withReauth(() => api.post('/users', body));
        uiStore.queueMessage(Color.SUCCESS, 'User created');
        isCreateOpen.value = false;
        createForm.value = { name: '', password: '', roles: [] };
        void fetchUsers();
    } catch (error) {
        // Cancelled "Confirm it's you": nothing saved, the form stays.
        if (isReauthCancelled(error)) return;
        uiStore.queueMessage(
            Color.ERROR,
            apiErrorMessages(error, 'Could not create the user.'),
        );
    } finally {
        saving.value = false;
    }
}

function openEdit(item: UserView) {
    editForm.value = {
        _id: item._id,
        originalName: item.name,
        name: item.name,
        password: '',
        // A new array (issue #20): ticking roles edits this copy, never
        // the table row, so Cancel leaves the row as it was. It also drops
        // roles that can't be stored (e.g. UNAUTHENTICATED on legacy
        // documents), so saving cleans them up.
        roles: item.roles.filter((role) => ASSIGNABLE_ROLES.includes(role)),
        isActive: item.isActive,
    };
    editErrors.value = {};
    isEditOpen.value = true;
}

/**
 * The username is the login name, so a rename is confirmed first, naming
 * the name to log in with from now on (issue #106).
 */
function confirmRename(): Promise<boolean> {
    const self = isEditingSelf.value;
    const name = newName.value;
    return confirm({
        title: self ? 'Rename your account?' : 'Rename this user?',
        message: `${editForm.value.originalName} becomes ${name}. ${
            self ? 'You' : 'They'
        } will log in as ${name}.`,
        confirmLabel: 'Rename',
    });
}

async function updateUser() {
    if (saving.value) return;
    // Any user the editor opens for may be renamed: the API lets an admin
    // rename anyone and a user manager rename themselves and the users
    // they manage, exactly the rows `canEdit` opens (issue #106).
    const renaming = isRename.value;
    if (renaming) {
        // Measured as the API measures it: trimmed and lowercased (a
        // lowercase can be longer, e.g. "İ").
        const nameError = textError(newName.value, STRING_LIMITS.USERNAME);
        editErrors.value = nameError ? { name: nameError } : {};
        if (nameError) return;
        if (!(await confirmRename())) return;
    }
    const self = isEditingSelf.value;
    const name = newName.value;
    saving.value = true;
    try {
        const update: UserUpdate = {
            isActive: editForm.value.isActive,
        };
        // Sent only when it changed, as the API stores it.
        if (renaming) update.name = name;
        if (!isEditingSelf.value) update.roles = editForm.value.roles;
        if (canResetPassword.value && editForm.value.password) {
            update.password = editForm.value.password;
        }

        const body = {
            updates: [{ user: editForm.value._id, update }],
        } satisfies UpdateUsersRequest;
        await withReauth(() => api.patch('/users', body));
        // A rename keeps the session; the app bar shows the new name now,
        // and the refreshed token carries it to the server's copies.
        if (renaming && self) void authStore.renameSelf(name);
        uiStore.queueMessage(Color.SUCCESS, 'User updated');
        isEditOpen.value = false;
        void fetchUsers();
    } catch (error) {
        if (isReauthCancelled(error)) return;
        // The new name is taken: the duplicate key names `name`.
        if (renaming && isDuplicateName(error)) {
            editErrors.value = { name: 'This username is already taken' };
            return;
        }
        uiStore.queueMessage(
            Color.ERROR,
            apiErrorMessages(error, 'Could not update the user.'),
        );
    } finally {
        saving.value = false;
    }
}
</script>
