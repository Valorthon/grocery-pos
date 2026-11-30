import { nextTick, ref, watch, type Ref } from 'vue';
import { focusables } from '@/components/ui/modal-stack';

/**
 * A vertical list that is one Tab stop (#562), like the register matches
 * (#322): roving `tabindex`, ↑/↓ move the real focus between the items
 * (no wrap), Enter runs `onEnter`, Delete runs `onDelete`. Keys count only
 * on the item itself, never from a button or field inside it, so those
 * keep their own behaviour. Bind `tabindex(i)`, `data-index`, `onKeydown`
 * and `onFocus` on each item. `keys` names the items, so the active one
 * stays the same item when one above it goes. When a removal drops the
 * focus, it goes to the item now active, else the dialog's first control.
 */
export function useRovingList(
    keys: () => string[],
    actions: {
        onEnter?: (index: number, item: HTMLElement) => void;
        onDelete?: (index: number, item: HTMLElement) => void;
    },
) {
    const active: Ref<number> = ref(0);
    let list: HTMLElement | null = null;
    watch(keys, (now, before) => {
        const kept = now.indexOf(before[active.value] ?? '');
        active.value =
            kept >= 0
                ? kept
                : Math.max(Math.min(active.value, now.length - 1), 0);
        void nextTick(() => {
            const focused = document.activeElement;
            if (!list || (focused && focused !== document.body)) return;
            const item = list.querySelector<HTMLElement>(
                `:scope > [data-index="${active.value}"]`,
            );
            if (item) return item.focus();
            const dialog = list.closest<HTMLElement>('[role="dialog"]');
            if (dialog) (focusables(dialog)[0] ?? dialog).focus();
        });
    });
    function tabindex(index: number): 0 | -1 {
        return index === active.value ? 0 : -1;
    }
    function focusItem(from: HTMLElement, index: number) {
        const target = from.parentElement?.querySelector<HTMLElement>(
            `:scope > [data-index="${index}"]`,
        );
        if (!target) return;
        active.value = index;
        target.focus();
        target.scrollIntoView?.({ block: 'nearest' });
    }
    function onKeydown(event: KeyboardEvent, index: number) {
        if (event.target !== event.currentTarget || event.isComposing) return;
        if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey)
            return;
        const item = event.currentTarget as HTMLElement;
        switch (event.key) {
            case 'ArrowDown':
                event.preventDefault();
                if (index + 1 < keys().length) focusItem(item, index + 1);
                break;
            case 'ArrowUp':
                event.preventDefault();
                if (index > 0) focusItem(item, index - 1);
                break;
            case 'Enter':
                if (!actions.onEnter || event.repeat) return;
                event.preventDefault();
                actions.onEnter(index, item);
                break;
            case 'Delete':
                if (!actions.onDelete || event.repeat) return;
                event.preventDefault();
                actions.onDelete(index, item);
                break;
        }
    }
    function onFocus(event: FocusEvent, index: number) {
        active.value = index;
        list = (event.currentTarget as HTMLElement).parentElement;
    }
    return { active, tabindex, onKeydown, onFocus };
}
