import { afterEach, describe, expect, it } from 'vitest';
import { type App, createApp, defineComponent, h } from 'vue';
import { flush } from '@/testing/form-dom';
import { useConfirm } from '@/composables/useConfirm';
import ConfirmDialog from './ConfirmDialog.vue';

let app: App | null = null;

afterEach(() => {
    app?.unmount();
    app = null;
    document.body.innerHTML = '';
});

function mount() {
    let api!: ReturnType<typeof useConfirm>;
    const host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(
        defineComponent({
            setup() {
                api = useConfirm();
                return () =>
                    h(ConfirmDialog, {
                        request: api.request.value,
                        onAnswer: api.answer,
                    });
            },
        }),
    );
    app.mount(host);
    return api;
}

const ask = (confirm: ReturnType<typeof useConfirm>['confirm']) =>
    confirm({
        title: 'Clear drafts?',
        message: 'Clear all 2 drafts?',
        confirmLabel: 'Clear',
        cancelLabel: 'Keep',
        danger: true,
    });

const button = (text: string) =>
    [...document.body.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === text,
    )!;

describe('ConfirmDialog with useConfirm (issue #19)', () => {
    it('shows the question and focuses the safe choice', async () => {
        const { confirm } = mount();
        void ask(confirm);
        await flush();

        expect(document.body.textContent).toContain('Clear all 2 drafts?');
        expect(document.activeElement).toBe(button('Keep'));
    });

    it('moves the focus between the answers with the arrow keys (#644)', async () => {
        const { confirm } = mount();
        void ask(confirm);
        await flush();
        const press = (key: string) => {
            const event = new KeyboardEvent('keydown', {
                key,
                bubbles: true,
                cancelable: true,
            });
            document.activeElement!.dispatchEvent(event);
            return event;
        };

        expect(press('ArrowRight').defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(button('Clear'));
        press('ArrowRight');
        expect(document.activeElement).toBe(button('Clear'));
        press('ArrowLeft');
        expect(document.activeElement).toBe(button('Keep'));
        press('ArrowLeft');
        expect(document.activeElement).toBe(button('Keep'));
        press('ArrowDown');
        expect(document.activeElement).toBe(button('Clear'));
        press('ArrowUp');
        expect(document.activeElement).toBe(button('Keep'));
    });

    it('resolves true for the action and false for Cancel', async () => {
        const { confirm } = mount();
        const yes = ask(confirm);
        await flush();
        button('Clear').click();
        expect(await yes).toBe(true);

        const no = ask(confirm);
        await flush();
        button('Keep').click();
        expect(await no).toBe(false);
    });

    it('treats Escape and the backdrop as Cancel', async () => {
        const { confirm } = mount();
        const escaped = ask(confirm);
        await flush();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(await escaped).toBe(false);

        const backdrop = ask(confirm);
        await flush();
        document.body
            .querySelector('.fixed.inset-0')!
            .dispatchEvent(new MouseEvent('mousedown'));
        expect(await backdrop).toBe(false);
    });

    it('answers an earlier question false when asked again', async () => {
        const { confirm } = mount();
        const first = ask(confirm);
        const second = ask(confirm);
        expect(await first).toBe(false);
        await flush();
        button('Clear').click();
        expect(await second).toBe(true);
    });

    it('answers false when the page goes away', async () => {
        const { confirm } = mount();
        const pending = ask(confirm);
        await flush();
        app!.unmount();
        app = null;
        expect(await pending).toBe(false);
    });

    it('gives the focus back to the button that asked', async () => {
        const { confirm } = mount();
        const trigger = document.createElement('button');
        trigger.textContent = 'Clear Drafts';
        document.body.appendChild(trigger);
        trigger.focus();

        const pending = ask(confirm);
        await flush();
        expect(document.activeElement).toBe(button('Keep'));
        button('Keep').click();
        await pending;
        await flush();

        expect(document.activeElement).toBe(trigger);
    });

    it('describes the question on both buttons', async () => {
        const { confirm } = mount();
        void ask(confirm);
        await flush();

        const id = button('Keep').getAttribute('aria-describedby');
        expect(id).toBeTruthy();
        expect(button('Clear').getAttribute('aria-describedby')).toBe(id);
        expect(document.getElementById(id!)?.textContent?.trim()).toBe(
            'Clear all 2 drafts?',
        );
    });

    it('styles a danger confirm with danger-solid, no ! override (#155)', async () => {
        const { confirm } = mount();
        void ask(confirm);
        await flush();

        const clear = button('Clear');
        expect(clear.classList).toContain('bg-danger-solid');
        expect(clear.classList).not.toContain('flex-1');
        expect(clear.className).not.toMatch(/!|bg-leaf-600|red-/);
    });

    it('styles a plain confirm as primary (#155)', async () => {
        const { confirm } = mount();
        void confirm({ title: 'Go?', message: 'Go on?', confirmLabel: 'Go' });
        await flush();

        expect(button('Go').classList).toContain('bg-leaf-600');
        expect(button('Go').className).not.toContain('danger');
    });
});
