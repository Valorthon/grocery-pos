import { readStorage, writeStorage } from '@/utils/storage';
import { useSettingsStore } from './settings';
import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { isAxiosError } from 'axios';
import api, { refreshSession } from '@/axios';
import { USER_STORAGE_KEY, useCartStore } from './cart';
import { useShiftStore } from './shift';
import { useOfflineStore } from './offline';
import { Color, useUIStore } from './ui';
import { hasSessionMarker } from '@/utils/session-cookie';

import {
    type LoginRequest,
    type LoginResponse,
    type ProfileView,
    Role,
} from '@grocery-pos/contracts';

export { Role };

/**
 * The logged-in user: `GET /v1/users/profile` (contracts `ProfileView`),
 * cached in localStorage.
 */
export interface User extends Omit<ProfileView, 'userId'> {
    /**
     * The account's id; keys this cashier's saved basket (#23). Absent on a
     * user cached before it was sent, until the profile is re-read.
     */
    userId?: string;
}

function parseCachedUser(json: string | null): User | null {
    if (!json) return null;
    try {
        const value: unknown = JSON.parse(json);
        if (!value || typeof value !== 'object' || Array.isArray(value))
            return null;
        const raw = value as Record<string, unknown>;
        if (
            typeof raw.username !== 'string' ||
            !raw.username.trim() ||
            !Array.isArray(raw.roles) ||
            !raw.roles.every((role: unknown) =>
                Object.values(Role).includes(role as Role),
            ) ||
            (raw.userId !== undefined &&
                (typeof raw.userId !== 'string' || !raw.userId.trim())) ||
            (raw.mustChangePassword !== undefined &&
                raw.mustChangePassword !== true)
        )
            return null;
        return {
            username: raw.username,
            roles: raw.roles as Role[],
            ...(raw.userId !== undefined ? { userId: raw.userId } : {}),
            ...(raw.mustChangePassword === true
                ? { mustChangePassword: true }
                : {}),
        };
    } catch {
        return null;
    }
}

export const useAuthStore = defineStore('auth', () => {
    const initialUser = parseCachedUser(readStorage(USER_STORAGE_KEY));

    const user = ref<User | null>(initialUser);
    // Restores this cashier's saved basket, if any (#23).
    useCartStore().setOwner(initialUser?.userId);

    const hasSessionCookie = (): boolean => hasSessionMarker(document.cookie);

    const isAuthenticated = computed(() => !!user.value && hasSessionCookie());

    const login = async (
        username: string,
        password: string,
    ): Promise<LoginResponse> => {
        const response = await api.post<LoginResponse>('/auth/login', {
            username,
            password,
        } satisfies LoginRequest);
        const data = response.data;
        // Immediately fetch full profile so roles are available
        await fetchMe();
        // A new session starts with a clean screen: nothing left over from
        // before (e.g. "Please log in to continue").
        useUIStore().clear();
        return data;
    };

    /**
     * Ends the session. `reason`, when given, is shown on the login page,
     * as an error unless `color` says otherwise: it is queued after
     * resetRegister clears the toasts.
     */
    const logout = async (
        reason?: string,
        color: Color = Color.ERROR,
    ): Promise<void> => {
        try {
            await api.post('/auth/logout');
        } catch {
            // logout is best-effort; local state is cleared either way
        } finally {
            clearUser();
            resetRegister();
            if (reason) useUIStore().queueMessage(color, reason);
            const { default: router } = await import('@/router');
            await router.push({ name: 'Login' });
        }
    };

    /**
     * True while a user-initiated logout (`requestLogout`) is navigating to
     * Login: the router lets an authenticated user through to Login then,
     * and a draft page asks before discarding its drafts (issue #19).
     */
    const userLogoutPending = ref(false);

    /**
     * The Log out button. Leaves the page first, so a page's leave guard
     * can ask (a draft page with unsaved drafts does); only once the
     * navigation to Login has gone through does the session end. "Stay"
     * cancels it: nothing is sent and the session goes on. Resolves true
     * when logged out.
     *
     * A forced end (the refresh failed, or the session is gone) calls
     * `logout` directly: the user is cleared before it navigates, so no
     * page asks and nothing can hold it up.
     *
     * `notice`, when given, is shown on the login page as a success (e.g.
     * "Password changed", #88), never as an error.
     */
    const requestLogout = async (notice?: string): Promise<boolean> => {
        if (userLogoutPending.value) return false;
        const { default: router } = await import('@/router');
        userLogoutPending.value = true;
        try {
            await router.push({ name: 'Login' });
        } finally {
            userLogoutPending.value = false;
        }
        if (router.currentRoute.value.name !== 'Login') return false;
        await logout(notice, Color.SUCCESS);
        return true;
    };

    /**
     * Forgets this browser's register state: the shift (and any Z-read on
     * screen) and the cart. Called whenever the session ends, on logout or
     * when the router finds it gone, so the next person at this register
     * never inherits the last cashier's basket or shift. The shift itself
     * stays open on the server; the same cashier resumes it at next login.
     * The toasts go too: the next person never sees the last one's errors.
     * The basket saved in this browser for the cashier goes as well (#23).
     */
    const resetRegister = (): void => {
        useOfflineStore().reset();
        useShiftStore().reset();
        useCartStore().reset();
        useUIStore().clear();
    };

    const clearUser = (): void => {
        user.value = null;
        useSettingsStore().setOwner(undefined);
        writeStorage(USER_STORAGE_KEY, null);
    };

    /**
     * Reloads the user (and so their roles) from the server. A 401 here
     * means the session is over (the axios interceptor already tried a
     * refresh), so the cached user is dropped. Any other failure (offline,
     * 5xx) keeps it: the session may well still be valid.
     */
    const fetchMe = async (): Promise<User | null> => {
        try {
            const response = await api.get<ProfileView>('/users/profile');
            user.value = response.data;
            writeStorage(USER_STORAGE_KEY, JSON.stringify(user.value));
            useCartStore().setOwner(user.value?.userId);
            return user.value;
        } catch (err) {
            if (isAxiosError(err) && err.response?.status === 401) clearUser();
            throw err;
        }
    };

    /**
     * The logged-in user renamed their own account (#106): the app bar and
     * profile menu show the new login name at once, and the cached copy
     * follows. The id, roles and session are unchanged.
     */
    const setUsername = (username: string): void => {
        if (!user.value) return;
        user.value = { ...user.value, username };
        writeStorage(USER_STORAGE_KEY, JSON.stringify(user.value));
    };

    /**
     * After a successful self-rename (#106): shows the new name at once
     * (`setUsername`), then refreshes the session so the access token (and
     * so `/users/profile`, receipts and shift records) carries it too, and
     * re-reads the profile. The refresh is the one the 401 interceptor
     * uses, shared with any in flight; only its 401 ends the session. Any
     * other failure keeps the name set here until the token refreshes on
     * its own. Never rejects.
     */
    const renameSelf = async (username: string): Promise<void> => {
        setUsername(username);
        try {
            await refreshSession();
            await fetchMe();
        } catch {
            // Handled: a 401 from the refresh logged out (axios.ts), one
            // from the profile dropped the user (fetchMe).
        }
    };

    let sessionCheck: Promise<void> | null = null;

    /**
     * The session ended while the app was closed (#23 review): the cached
     * user's cookie is gone, or the profile answered 401. Treated as a
     * forced logout, locally: the cached user, the shift and that
     * cashier's saved basket go, as if the logout had happened then. The
     * guard does not see it on a public page (e.g. `/` or Login), so it
     * cannot be left to the guard's own reset.
     */
    const endStaleSession = (): void => {
        if (!user.value && !useCartStore().owner) return;
        clearUser();
        resetRegister();
    };

    /**
     * Once per page load: when a session cookie exists, re-reads the user
     * from the server so roles revoked (or granted) since the last visit
     * take effect instead of the copy in localStorage (issue #12). Without
     * a session (no cookie, or a 401) whatever the last session left is
     * dropped (`endStaleSession`). The navigation guard awaits it before
     * its first decision. Never rejects.
     */
    const initSession = (): Promise<void> => {
        sessionCheck ??= (async () => {
            if (!hasSessionCookie()) {
                endStaleSession();
                return;
            }
            try {
                await fetchMe();
            } catch (err) {
                // Any other failure (offline, 5xx) keeps the session.
                if (isAxiosError(err) && err.response?.status === 401) {
                    endStaleSession();
                }
            }
        })();
        return sessionCheck;
    };

    const hasRole = (role: Role): boolean => {
        return user.value?.roles?.includes(role) ?? false;
    };

    const isAdmin = computed(() => hasRole(Role.Admin));

    return {
        user,
        isAuthenticated,
        login,
        logout,
        requestLogout,
        userLogoutPending,
        resetRegister,
        fetchMe,
        setUsername,
        renameSelf,
        initSession,
        hasRole,
        isAdmin,
    };
});
