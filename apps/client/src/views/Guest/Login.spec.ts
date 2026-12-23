import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type App, createApp, defineComponent, h, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';
import {
    AxiosError,
    AxiosHeaders,
    type AxiosResponse,
    type InternalAxiosRequestConfig,
} from 'axios';
import { Role } from '@grocery-pos/contracts';
import Login from './Login.vue';
import { stubMatchMedia } from '@/testing/match-media';
import { LOGIN_ERRORS, loginErrorMessage } from './login-error';
import { SINGLE_PC_NETWORK_ERROR_MESSAGE } from '@/utils/api-error';

// jsdom's hostname is fixed at localhost; tests set this one (#623).
const host = vi.hoisted(() => ({
    env: undefined as string | undefined,
    name: 'localhost',
}));
vi.mock('@/settings/presentation', async (importOriginal) => {
    const real =
        await importOriginal<typeof import('@/settings/presentation')>();
    return {
        ...real,
        isLanTerminal: (appEnv = host.env, hostname = host.name) =>
            real.isLanTerminal(appEnv, hostname),
    };
});

const auth = vi.hoisted(() => ({
    login: vi.fn(),
    logout: vi.fn(),
    user: null as {
        username: string;
        roles: string[];
        mustChangePassword?: boolean;
    } | null,
}));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }));
// The required password change dialog (#361) is never submitted here.
vi.mock('@/axios', () => ({ default: { patch: vi.fn() } }));

const Stub = defineComponent({ render: () => h('div') });

let app: App | null = null;
let router: Router;

async function flush() {
    for (let i = 0; i < 5; i++) await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (let i = 0; i < 5; i++) await nextTick();
}

async function mount(): Promise<HTMLElement> {
    router = createRouter({
        history: createMemoryHistory(),
        routes: [
            { path: '/', name: 'Home', component: Stub },
            { path: '/login', name: 'Login', component: Stub },
            { path: '/seller', name: 'SellerDashboard', component: Stub },
            { path: '/dashboard', name: 'Dashboard', component: Stub },
        ],
    });
    await router.push('/login');
    const host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(Login);
    app.use(createPinia());
    app.use(router);
    app.mount(host);
    await flush();
    return host;
}

/** An axios error as the API client rejects with it. */
function httpError(status: number, data: unknown = {}): AxiosError {
    const config = {
        headers: new AxiosHeaders(),
    } as InternalAxiosRequestConfig;
    const response: AxiosResponse = {
        status,
        statusText: String(status),
        data,
        headers: new AxiosHeaders(),
        config,
    };
    return new AxiosError(
        `Request failed with status code ${status}`,
        status >= 500
            ? AxiosError.ERR_BAD_RESPONSE
            : AxiosError.ERR_BAD_REQUEST,
        config,
        undefined,
        response,
    );
}

function input(host: HTMLElement, name: string): HTMLInputElement {
    const el = host.querySelector<HTMLInputElement>(`input[name="${name}"]`);
    if (!el) throw new Error(`no input named ${name}`);
    return el;
}

async function submit(host: HTMLElement, username = 'ana', password = 'pw') {
    for (const [name, value] of [
        ['username', username],
        ['password', password],
    ]) {
        const el = input(host, name);
        el.value = value;
        el.dispatchEvent(new Event('input'));
    }
    host.querySelector('form')!.dispatchEvent(
        new Event('submit', { cancelable: true }),
    );
    await flush();
}

function errorBox(host: HTMLElement): HTMLElement | null {
    return host.querySelector('[role="alert"]');
}

beforeEach(() => {
    auth.login.mockReset();
    auth.logout.mockReset();
    auth.user = null;
});

afterEach(() => {
    app?.unmount();
    app = null;
    document.body.innerHTML = '';
});

describe('Login page (#21)', () => {
    it('has no dead controls: no remember-me, privacy, terms or forgot-password button', async () => {
        const host = await mount();
        const text = host.textContent ?? '';

        expect(text).not.toMatch(/remember me/i);
        expect(text).not.toMatch(/privacy/i);
        expect(text).not.toMatch(/terms/i);
        expect(host.querySelector('input[type="checkbox"]')).toBeNull();
        const buttons = [...host.querySelectorAll('button')].map(
            (b) => b.textContent?.trim() ?? '',
        );
        expect(buttons.some((t) => /forgot/i.test(t))).toBe(false);
        expect(
            host.querySelector('[data-testid="forgot-password"]')?.textContent,
        ).toContain('Forgot your password? Ask an admin to reset it.');
    });

    it('labels the fields for password managers, not as an email address', async () => {
        const host = await mount();

        const username = input(host, 'username');
        const password = input(host, 'password');
        expect(username.getAttribute('autocomplete')).toBe('username');
        expect(username.type).toBe('text');
        expect(username.placeholder).not.toMatch(/@/);
        expect(password.getAttribute('autocomplete')).toBe('current-password');
        expect(password.type).toBe('password');
    });

    it('shows a visible label above each field, tied to it by for/id (#85)', async () => {
        const host = await mount();

        for (const [name, text] of [
            ['username', 'Username'],
            ['password', 'Password'],
        ]) {
            const field = input(host, name);
            expect(field.id).not.toBe('');
            const label = host.querySelector<HTMLLabelElement>(
                `label[for="${field.id}"]`,
            );
            expect(label?.textContent?.trim()).toBe(text);
            // The label names the field (no aria-label overriding it).
            expect(label?.control).toBe(field);
            expect(field.labels?.[0]).toBe(label);
            expect(field.hasAttribute('aria-label')).toBe(false);
            // Above the field, and the placeholder stays as a hint.
            expect(
                label!.compareDocumentPosition(field) &
                    Node.DOCUMENT_POSITION_FOLLOWING,
            ).toBeTruthy();
            expect(field.placeholder).not.toBe('');
        }
    });

    it('says "Log in", matching "Log out" (#85)', async () => {
        const host = await mount();
        const submit = host.querySelector('button[type="submit"]');
        expect(submit?.textContent?.trim()).toBe('Log in');
        expect(host.textContent).not.toMatch(/sign in|login\b/i);
    });

    describe('error messages', () => {
        it.each([
            [
                'a 401 (any rejected sign-in)',
                httpError(401, { error: 'AUTH_001', message: 'x' }),
                LOGIN_ERRORS.credentials,
            ],
            [
                'a 400 (input the API refused)',
                httpError(400, { error: 'VALIDATION_001' }),
                LOGIN_ERRORS.credentials,
            ],
            [
                'a 429 with the wait',
                httpError(429, {
                    error: 'RATE_LIMITED',
                    details: { retryAfterS: 900 },
                }),
                'Too many attempts. Try again in 15 minutes.',
            ],
            [
                'a 429 without details',
                httpError(429, {}),
                LOGIN_ERRORS.rateLimited,
            ],
            [
                'a 500',
                httpError(500, { error: 'INTERNAL_001' }),
                LOGIN_ERRORS.unreachable,
            ],
            [
                'a network failure',
                new AxiosError('Network Error', AxiosError.ERR_NETWORK),
                LOGIN_ERRORS.unreachable,
            ],
            [
                'a timeout',
                new AxiosError('timeout', AxiosError.ECONNABORTED),
                LOGIN_ERRORS.unreachable,
            ],
        ])('shows the right message for %s', async (_label, err, message) => {
            auth.login.mockRejectedValue(err);
            const host = await mount();

            await submit(host);

            expect(auth.login).toHaveBeenCalledWith('ana', 'pw');
            expect(errorBox(host)?.textContent?.trim()).toBe(message);
            expect(host.textContent).not.toMatch(/AUTH_|INTERNAL_|RATE_/);
            expect(router.currentRoute.value.name).toBe('Login');
        });

        it('shows no error box before a failed attempt', async () => {
            const host = await mount();

            expect(errorBox(host)).toBeNull();
        });

        it('goes home on success', async () => {
            auth.login.mockImplementation(() => {
                auth.user = { username: 'ana', roles: [Role.Seller] };
                return Promise.resolve({});
            });
            const host = await mount();

            await submit(host);

            expect(errorBox(host)).toBeNull();
            expect(router.currentRoute.value.name).not.toBe('Login');
        });

        // #361: the bootstrap ADMIN's temporary password.
        // Also after an ADMIN reset another user's password (owner decision).
        it.each([
            ['the bootstrap ADMIN', [Role.Admin]],
            ['a cashier after an admin reset', [Role.Seller]],
        ])(
            'asks %s for a new password instead of going home',
            async (_who, roles) => {
                auth.login.mockImplementation(() => {
                    auth.user = {
                        username: 'owner',
                        roles,
                        mustChangePassword: true,
                    };
                    return Promise.resolve({});
                });
                const host = await mount();

                await submit(host, 'owner', 'temporary-pass');

                expect(router.currentRoute.value.name).toBe('Login');
                expect(input(host, 'password').value).toBe('');
                const dialog = document.querySelector('[role="dialog"]');
                expect(dialog?.textContent).toContain(
                    'Change your temporary password',
                );
                // No close button; the secondary action logs out.
                expect(
                    dialog?.querySelector(
                        '[data-testid="change-password-cancel"]',
                    )?.textContent,
                ).toContain('Log out');
                expect(
                    dialog?.querySelector('button[aria-label="Close"]'),
                ).toBeNull();
            },
        );
    });
});

describe('loginErrorMessage', () => {
    it.each([
        [1, 'in 1 second'],
        [45, 'in 45 seconds'],
        [60, 'in 1 minute'],
        [61, 'in 2 minutes'],
    ])('words a %is wait as "%s"', (retryAfterS, phrase) => {
        expect(
            loginErrorMessage(httpError(429, { details: { retryAfterS } })),
        ).toBe(`Too many attempts. Try again ${phrase}.`);
    });

    it('treats a non-axios failure as the server being unreachable', () => {
        expect(loginErrorMessage(new Error('boom'))).toBe(
            LOGIN_ERRORS.unreachable,
        );
    });

    it.each([
        ['a single-pc LAN terminal', 'single-pc', '192.168.1.8', true],
        ['the single-pc main PC (localhost)', 'single-pc', 'localhost', false],
        ['a cloud build', 'prod', 'pos.example.com', false],
    ])(
        'names a renewed certificate on a network failure only on %s (#623)',
        (_label, stage, hostname, lan) => {
            host.env = stage;
            host.name = hostname;
            try {
                expect(
                    loginErrorMessage(
                        new AxiosError('Network Error', AxiosError.ERR_NETWORK),
                    ),
                ).toBe(
                    lan
                        ? SINGLE_PC_NETWORK_ERROR_MESSAGE
                        : LOGIN_ERRORS.unreachable,
                );
                // A 5xx got an answer: the main PC is reachable.
                expect(
                    loginErrorMessage(
                        httpError(500, { error: 'INTERNAL_001' }),
                    ),
                ).toBe(LOGIN_ERRORS.unreachable);
            } finally {
                host.env = undefined;
                host.name = 'localhost';
            }
        },
    );
});

describe('Login hero photo (#26)', () => {
    it('is self-hosted, on its own layer over the token gradient', async () => {
        const host = await mount();
        const hero = host.querySelector<HTMLElement>(
            '[data-testid="login-hero"]',
        )!;
        const photo = host.querySelector<HTMLElement>(
            '[data-testid="login-hero-photo"]',
        )!;

        expect(photo.style.backgroundImage).toContain('/images/login-hero.jpg');
        expect(photo.style.backgroundImage).not.toContain('unsplash');
        // Works without the file: the gradient is a class, not the photo layer.
        expect(hero.classList.contains('hero-gradient')).toBe(true);
        expect(hero.getAttribute('style') ?? '').toBe('');
    });
});

describe('Market-themed Login (#168)', () => {
    it('has one h1, decorative artwork and the logo in the form column', async () => {
        const host = await mount();

        expect(host.querySelectorAll('h1')).toHaveLength(1);
        const art = host.querySelector('[data-testid="login-hero-art"]');
        expect(art?.getAttribute('aria-hidden')).toBe('true');
        const logo = host.querySelector('a[aria-label="Grocery POS home"]');
        expect(logo).not.toBeNull();
        // The app header's storefront (#728).
        expect(logo!.querySelector('svg.lucide-store')).not.toBeNull();
        expect(logo!.closest('form')).toBeNull();
        expect(logo!.closest('[data-testid="login-hero"]')).toBeNull();
    });

    it('hides the produce art once the hero photo loads (#193)', async () => {
        const probes: { onload: (() => void) | null; src: string }[] = [];
        vi.stubGlobal(
            'Image',
            class {
                onload: (() => void) | null = null;
                src = '';
                constructor() {
                    probes.push(this);
                }
            },
        );
        try {
            const host = await mount();
            const art = () =>
                host.querySelector('[data-testid="login-hero-art"]');
            expect(art()).not.toBeNull();
            expect(probes).toHaveLength(1);
            probes[0].onload?.();
            await nextTick();
            expect(art()).toBeNull();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('does not fetch the hero photo below lg (#193 review)', async () => {
        const media = stubMatchMedia(false);
        const probes: unknown[] = [];
        vi.stubGlobal(
            'Image',
            class {
                constructor() {
                    probes.push(this);
                }
            },
        );
        try {
            await mount();
            expect(probes).toHaveLength(0);
        } finally {
            vi.unstubAllGlobals();
            media.restore();
        }
    });

    it('puts the hero text on a dark scrim that holds AA over any photo', async () => {
        const host = await mount();
        const text = host.querySelector('[data-testid="login-hero-text"]');
        expect(text?.className).toMatch(/\bbg-leaf-950\/(8\d|9\d)\b/);
        expect(text?.textContent).toContain('Fresh stock');
    });

    it('uses the shared field style with a keyboard focus ring', async () => {
        const host = await mount();
        for (const name of ['username', 'password']) {
            const cls = input(host, name).className;
            expect(cls).toContain('focus-ring');
            expect(cls).not.toMatch(/outline-none/);
        }
        const toggle = host.querySelector('button[aria-label="Show password"]');
        expect(toggle?.className).toContain('focus-ring');
        expect(toggle?.className).toContain('w-11');
    });
});
