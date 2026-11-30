import { afterEach, describe, expect, it } from 'vitest';
import { type App, createApp, h, nextTick, ref } from 'vue';
import RailLabel from './RailLabel.vue';

let app: App | null = null;
let host: HTMLElement | null = null;
const tick = () => new Promise((r) => setTimeout(r));

afterEach(() => {
    app?.unmount();
    host?.remove();
    app = null;
});

function mount(withLabel = ref(true)) {
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
        render: () =>
            h('a', { href: '#x', id: 'rail-link' }, [
                withLabel.value ? h(RailLabel, { label: 'Products' }) : null,
            ]),
    });
    app.mount(host);
    const a = host.querySelector<HTMLAnchorElement>('#rail-link')!;
    const label = () => host!.querySelector('[data-testid="rail-label"]');
    return { a, label, withLabel };
}

describe('RailLabel (#560)', () => {
    it('shows on keyboard focus and hides on blur', async () => {
        const { a, label } = mount();
        a.focus();
        await nextTick();
        expect(label()!.getAttribute('data-shown')).toBe('true');
        expect(label()!.textContent).toBe('Products');
        a.blur();
        await nextTick();
        expect(label()!.hasAttribute('data-shown')).toBe(false);
    });

    it('shows none on a pointer press, but the next keyboard focus after a press that never focused does', async () => {
        const { a, label } = mount();
        a.dispatchEvent(new Event('pointerdown'));
        a.focus();
        await nextTick();
        expect(label()!.hasAttribute('data-shown')).toBe(false);
        a.blur();

        // A press without focus (Safari), then the press ends.
        a.dispatchEvent(new Event('pointerdown'));
        window.dispatchEvent(new Event('pointerup'));
        await tick();
        a.focus();
        await nextTick();
        expect(label()!.getAttribute('data-shown')).toBe('true');
    });

    it('hides on scroll and on resize', async () => {
        const { a, label } = mount();
        a.focus();
        await nextTick();
        document.body.dispatchEvent(new Event('scroll'));
        await nextTick();
        expect(label()!.hasAttribute('data-shown')).toBe(false);

        a.blur();
        a.focus();
        await nextTick();
        window.dispatchEvent(new Event('resize'));
        await nextTick();
        expect(label()!.hasAttribute('data-shown')).toBe(false);
    });

    it('shows at once when mounted inside the focused link', async () => {
        const withLabel = ref(false);
        const { a, label } = mount(withLabel);
        a.focus();
        withLabel.value = true;
        await nextTick();
        await nextTick();
        expect(label()!.getAttribute('data-shown')).toBe('true');
    });

    it('goes away when unmounted with its link focused (the rail expands)', async () => {
        const { a, label, withLabel } = mount();
        a.focus();
        await nextTick();
        withLabel.value = false;
        await nextTick();
        expect(label()).toBeNull();
        // No stale listener: a scroll after unmount throws nothing.
        document.body.dispatchEvent(new Event('scroll'));
    });
});
