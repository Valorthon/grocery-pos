import { ref, watch, type Ref } from 'vue';

/**
 * A vertical list that is one Tab stop (#562), like the register matches
 * (#322): roving `tabindex`, ↑/↓ move the real focus between the items
 * (no wrap), Enter runs `onEnter`, Delete runs `onDelete`. Keys count only
 * on the item itself, never from a button or field inside it, so those
 * keep their own behaviour. Bind `tabindex(i)`, `data-index` and
 * `onKeydown` on each item.
 */
export function useRovingList(
    count: () => number,
    actions: {
        onEnter?: (index: number, item: HTMLElement) => void;
        onDelete?: (index: number, item: HTMLElement) => void;
    },
) {
    const active: Ref<number> = ref(0);
    watch(count, (n) => {
        if (active.value >= n) active.value = Math.max(n - 1, 0);
    });
    function tabindex(index: number): 0 | -1 {
        return index === active.value ? 0 : -1;
    }
    function focusItem(from: HTMLElement, index: number) {
        const list = from.parentElement;
        const target = list?.querySelector<HTMLElement>(
            `:scope > [data-index="${index}"]`,
        );
        if (!target) return;
        active.value = index;
        target.focus();
        target.scrollIntoView?.({ block: 'nearest' });
    }
    function onKeydown(event: KeyboardEvent, index: number) {
        if (event.target !== event.currentTarget) return;
        if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey)
            return;
        const item = event.currentTarget as HTMLElement;
        switch (event.key) {
            case 'ArrowDown':
                event.preventDefault();
                if (index + 1 < count()) focusItem(item, index + 1);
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
    function onFocus(index: number) {
        active.value = index;
    }
    return { active, tabindex, onKeydown, onFocus };
}
