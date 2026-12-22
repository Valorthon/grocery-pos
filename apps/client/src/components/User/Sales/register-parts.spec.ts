import { afterEach, expect, it, vi } from 'vitest';
import { type App, createApp, h, nextTick, ref } from 'vue';
import { DiscountType, PaymentType } from '@grocery-pos/contracts';
import RegisterScanBox from './RegisterScanBox.vue';
import RegisterMatches from './RegisterMatches.vue';
import RegisterTicket from './RegisterTicket.vue';
import RegisterTenderPanel from './RegisterTenderPanel.vue';

// The register's parts (#163) only render props and report actions; the
// behaviour itself is covered through Sell.spec.ts.

let app: App | null = null;

afterEach(() => {
    app?.unmount();
    app = null;
    document.body.innerHTML = '';
});

function mount(render: () => ReturnType<typeof h>) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({ render });
    app.mount(host);
}

const q = <T extends Element = HTMLElement>(selector: string) =>
    document.querySelector<T & HTMLElement>(selector)!;

it('scan box: two-way query, no Qty picker, actions emitted, input exposed', async () => {
    const query = ref('');
    const box = ref<{ input: HTMLInputElement | null } | null>(null);
    const on = {
        submit: vi.fn(),
        searchChange: vi.fn(() => query.value),
        clear: vi.fn(),
    };
    mount(() =>
        h(RegisterScanBox, {
            ref: box,
            modelValue: query.value,
            'onUpdate:modelValue': (v: string) => (query.value = v),
            locked: false,
            scanFeedback: { type: 'error', message: 'Nope' },
            onSubmit: on.submit,
            onSearchChange: on.searchChange,
            onClear: on.clear,
        }),
    );
    const input = q<HTMLInputElement>('[data-testid="scan-input"]');
    expect(box.value?.input).toBe(input);
    expect(document.querySelector('select')).toBeNull();
    // The matches are a dialog now (#572): the box controls no list.
    expect(input.hasAttribute('aria-activedescendant')).toBe(false);
    expect(input.hasAttribute('aria-controls')).toBe(false);
    expect(input.hasAttribute('aria-expanded')).toBe(false);
    // No N* multiplier badge (#550).
    expect(
        document.querySelector('[data-testid="multiplier-badge"]'),
    ).toBeNull();
    expect(q('[data-testid="scan-alert"]').textContent).toContain('Nope');

    input.value = 'milk';
    input.dispatchEvent(new Event('input'));
    // The query is updated before the search is asked to run.
    expect(on.searchChange).toHaveReturnedWith('milk');
    await nextTick();
    expect(input.className).toContain('pr-43');

    // Every arrow stays the text cursor's (#572: no ↓ into a list).
    for (const key of ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight']) {
        const event = new KeyboardEvent('keydown', { key, cancelable: true });
        input.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
    }

    q<HTMLButtonElement>('[aria-label="Clear search"]').click();
    expect(on.clear).toHaveBeenCalledOnce();

    // Escape clears a box with text too, matches or not (#645).
    const esc = new KeyboardEvent('keydown', {
        key: 'Escape',
        cancelable: true,
    });
    input.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(on.clear).toHaveBeenCalledTimes(2);

    input.form!.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(on.submit).toHaveBeenCalledOnce();
});

it('matches: lists, highlights and reports a pick; empty and error states', async () => {
    const onSelect = vi.fn();
    const state = ref({
        matches: [
            { product: 'p1', EAN: '2000000000015', name: 'milk' },
            { product: 'p2', EAN: '2000000000022', name: 'mints' },
        ],
        error: null as string | null,
        settled: true,
    });
    mount(() =>
        h(RegisterMatches, {
            ...state.value,
            open: true,
            query: 'mi',
            highlighted: 1,
            term: 'mi',
            locked: false,
            onSelect,
        }),
    );
    const options = document.querySelectorAll<HTMLButtonElement>(
        '[data-testid="search-match"]',
    );
    expect(options).toHaveLength(2);
    expect(options[1].getAttribute('aria-selected')).toBe('true');
    options[0].click();
    expect(onSelect).toHaveBeenCalledWith(state.value.matches[0]);

    state.value = { matches: [], error: null, settled: true };
    await nextTick();
    expect(q('[data-testid="search-empty"]').textContent).toContain('"mi"');

    state.value = { matches: [], error: 'down', settled: true };
    await nextTick();
    expect(q('[data-testid="search-error"]').textContent).toContain('down');
});

it('matches (#322 review): a re-render keeps the highlight on the focused option, or hands the focus back', async () => {
    const MILK = { product: 'p1', EAN: '2000000000015', name: 'milk' };
    const MINTS = { product: 'p2', EAN: '2000000000022', name: 'mints' };
    const list = ref([MILK, MINTS]);
    const settled = ref(true);
    const onHighlight = vi.fn();
    const matches = ref<{ focusOption: (i: number) => void } | null>(null);
    mount(() =>
        h(RegisterMatches, {
            ref: matches,
            open: true,
            query: 'mi',
            matches: list.value,
            highlighted: -1,
            settled: settled.value,
            error: null,
            term: 'mi',
            locked: false,
            onHighlight,
        }),
    );
    const option = (name: string) =>
        [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
            (o) => o.textContent?.includes(name),
        )!;

    matches.value!.focusOption(1);
    expect(document.activeElement).toBe(option('mints'));
    onHighlight.mockClear();

    // Reordered: the focused option moved, the highlight follows it.
    list.value = [MINTS, MILK];
    await nextTick();
    await nextTick();
    expect(document.activeElement).toBe(option('mints'));
    expect(onHighlight).toHaveBeenLastCalledWith(0);
    const field = q('[data-testid="matches-input"]');

    // Gone: the focus goes back to the search field, never to the page.
    list.value = [MILK];
    await nextTick();
    await nextTick();
    expect(document.activeElement).toBe(field);

    // Unsettled: no entering, moving or picking.
    settled.value = false;
    await nextTick();
    matches.value!.focusOption(0);
    expect(document.activeElement).not.toBe(option('milk'));
});

it('ticket: renders lines and drafts, reports every line action', () => {
    const item = {
        product: 'p1',
        EAN: '2000000000015',
        name: 'milk',
        unitPrice: 9500,
        quantity: 2,
    };
    const setLineEl = vi.fn();
    const setQtyEl = vi.fn();
    const on = Object.fromEntries(
        [
            'onVoid',
            'onSelect',
            'onLineClick',
            'onMove',
            'onIncrement',
            'onDecrement',
            'onQtyInput',
            'onQtyCommit',
            'onQtyEnter',
            'onQtyCancel',
            'onRemove',
            'onUndo',
        ].map((name) => [name, vi.fn()]),
    );
    mount(() =>
        h(RegisterTicket, {
            items: [item],
            totalUnits: 2,
            locked: false,
            selectedLine: 'p1',
            qtyDrafts: { p1: '0' },
            qtyErrors: { p1: 'Must be at least 1' },
            stockHints: { p1: 'Low stock (2 pc left)' },
            undo: { item: { ...item, product: 'p9', name: 'eggs' }, index: 1 },
            bottomSpace: 16,
            setLineEl,
            setQtyEl,
            ...on,
        }),
    );
    const line = q('[data-testid="ticket-line-0"]');
    const qty = q<HTMLInputElement>('[data-testid="line-quantity"]');
    expect(setLineEl).toHaveBeenCalledWith('p1', line);
    expect(setQtyEl).toHaveBeenCalledWith('p1', qty);
    expect(line.getAttribute('aria-current')).toBe('true');
    expect(qty.value).toBe('0');
    expect(q('[data-testid="line-quantity-error"]').id).toBe('qty-error-0');
    expect(q('[data-testid="undo-bar"]').textContent).toContain('eggs');
    expect(q('[data-testid="line-stock-hint"]').textContent?.trim()).toBe(
        'Low stock (2 pc left)',
    );

    line.click();
    expect(on.onLineClick).toHaveBeenCalledWith('p1', expect.any(MouseEvent));
    line.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    expect(on.onMove).toHaveBeenCalledWith(1);
    qty.dispatchEvent(new FocusEvent('focus'));
    expect(on.onSelect).toHaveBeenCalledWith('p1');
    qty.dispatchEvent(new Event('input'));
    expect(on.onQtyInput).toHaveBeenCalledWith('p1', expect.any(Event));
    qty.dispatchEvent(new Event('change'));
    expect(on.onQtyCommit).toHaveBeenCalledWith('p1');
    qty.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(on.onQtyEnter).toHaveBeenCalledWith('p1');
    qty.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(on.onQtyCancel).toHaveBeenCalledWith('p1');

    q<HTMLButtonElement>('[aria-label="One more milk"]').click();
    expect(on.onIncrement).toHaveBeenCalledWith(item);
    q<HTMLButtonElement>('[aria-label="One less milk"]').click();
    expect(on.onDecrement).toHaveBeenCalledWith(item);
    q<HTMLButtonElement>('[aria-label="Remove milk"]').click();
    expect(on.onRemove).toHaveBeenCalledWith('p1');
    [...document.querySelectorAll('button')]
        .find((b) => b.textContent?.trim().startsWith('Void Ticket'))!
        .click();
    expect(on.onVoid).toHaveBeenCalledOnce();
    [...document.querySelectorAll('button')]
        .find((b) => b.textContent?.trim().startsWith('Undo'))!
        .click();
    expect(on.onUndo).toHaveBeenCalledOnce();
});

it('tender panel: discount and charge actions, fields exposed', async () => {
    const reason = ref('');
    const fixed = ref('');
    const panel = ref<{
        discountOptionsEl: HTMLElement | null;
        fixedInput: HTMLInputElement | null;
        reasonInput: HTMLInputElement | null;
    } | null>(null);
    const on = {
        onClose: vi.fn(),
        onToggleDiscount: vi.fn(),
        onApplyDiscount: vi.fn(),
        onCheckout: vi.fn(),
    };
    mount(() =>
        h(RegisterTenderPanel, {
            ref: panel,
            isLarge: false,
            locked: false,
            offline: false,
            showDiscount: true,
            discountOptions: [0, 5],
            discountChoice: DiscountType.FIXED,
            discountLabel: '₱5.00',
            discountAmount: 500,
            fixedErrorShown: '',
            needsReason: true,
            totalUnits: 2,
            subtotal: 10000,
            total: 9500,
            canCheckout: true,
            fixedText: fixed.value,
            'onUpdate:fixedText': (v: string) => (fixed.value = v),
            discountReason: reason.value,
            'onUpdate:discountReason': (v: string) => (reason.value = v),
            ...on,
        }),
    );
    await nextTick();
    expect(panel.value?.reasonInput).toBe(q('#discount-reason'));
    expect(panel.value?.fixedInput).toBe(q('#discount-amount'));
    expect(panel.value?.discountOptionsEl).toBe(q('#discount-options'));
    expect(q('#discount-reason').className).toContain('border-danger-border');

    const reasonInput = q<HTMLInputElement>('#discount-reason');
    reasonInput.value = 'loyalty';
    reasonInput.dispatchEvent(new Event('input'));
    expect(reason.value).toBe('loyalty');

    q<HTMLButtonElement>('[data-testid="close-tender"]').click();
    expect(on.onClose).toHaveBeenCalledOnce();
    q<HTMLButtonElement>('[aria-controls="discount-options"]').click();
    expect(on.onToggleDiscount).toHaveBeenCalledOnce();
    const buttons = [...document.querySelectorAll('button')];
    buttons.find((b) => b.textContent?.trim() === '5%')!.click();
    buttons.find((b) => b.textContent?.trim() === '₱ Amount')!.click();
    expect(on.onApplyDiscount.mock.calls).toEqual([[5], [DiscountType.FIXED]]);
    buttons.find((b) => b.textContent?.includes('Tender & Charge'))!.click();
    expect(on.onCheckout.mock.calls).toEqual([[PaymentType.CASH]]);
    // #571: no Split Payment button; split is chosen in Complete Payment.
    expect(buttons.some((b) => /split/i.test(b.textContent ?? ''))).toBe(false);
});

const classesOf = (el: Element) => el.className.split(/\s+/);

it('ticket design (#164): two-line item cell, no EAN or # column, tabular totals, marked selection', () => {
    const lines = [
        {
            product: 'p1',
            EAN: '2000000000015',
            name: 'milk',
            unitPrice: 9500,
            quantity: 2,
        },
        {
            product: 'p2',
            EAN: '2000000000022',
            name: 'mints',
            unitPrice: 2500,
            quantity: 1,
        },
    ];
    mount(() =>
        h(RegisterTicket, {
            items: lines,
            totalUnits: 3,
            locked: false,
            selectedLine: 'p1',
            qtyDrafts: {},
            qtyErrors: {},
            undo: null,
            bottomSpace: 16,
            setLineEl: () => {},
            setQtyEl: () => {},
        }),
    );
    const headers = [...document.querySelectorAll('th')].map((th) =>
        th.textContent?.trim(),
    );
    expect(headers).toEqual(['Item', 'Quantity', 'Line Total', 'Remove']);

    const detail = q(
        '[data-testid="ticket-line-0"] [data-testid="line-detail"]',
    );
    expect(classesOf(detail)).toContain('text-muted');
    expect(detail.textContent).toContain('2000000000015');
    expect(detail.textContent).toContain('₱95.00/');

    const total = q('[data-testid="ticket-line-0"] [data-testid="line-total"]');
    expect(classesOf(total)).toEqual(
        expect.arrayContaining(['num', 'text-right']),
    );
    expect(total.textContent).toContain('₱190.00');

    expect(classesOf(q('[data-testid="ticket-line-0"]'))).toContain(
        'bg-leaf-50',
    );
    expect(classesOf(q('[data-testid="ticket-line-1"]'))).not.toContain(
        'bg-leaf-50',
    );
});

it('ticket on a phone (#697): stacked rows, total and trash in the row, still a table', () => {
    const milk = {
        product: 'p1',
        EAN: '2000000000015',
        name: 'milk',
        unitPrice: 9500,
        quantity: 2,
    };
    mount(() =>
        h(RegisterTicket, {
            items: [milk],
            totalUnits: 2,
            locked: false,
            selectedLine: 'p1',
            qtyDrafts: {},
            qtyErrors: {},
            undo: null,
            bottomSpace: 16,
            setLineEl: () => {},
            setQtyEl: () => {},
        }),
    );
    const table = q('[data-testid="ticket-scroll"] table');
    expect(classesOf(table)).toContain('max-sm:block');
    expect(classesOf(q('thead'))).toContain('max-sm:sr-only');
    const row = q('[data-testid="ticket-line-0"]');
    // The first column may shrink, so a long name wraps instead of
    // pushing the total and the trash out.
    expect(classesOf(row)).toEqual(
        expect.arrayContaining([
            'max-sm:grid',
            'max-sm:grid-cols-[minmax(0,1fr)_auto_auto]',
        ]),
    );
    // Item, quantity, total, trash: the order Tab follows is unchanged.
    const cells = [...row.children];
    expect(cells.map((cell) => cell.getAttribute('role'))).toEqual(
        Array(4).fill('cell'),
    );
    const [item, quantity, total, remove] = cells;
    expect(item!.getAttribute('data-testid')).toBe('line-item');
    expect(quantity!.querySelector('input')).not.toBeNull();
    expect(classesOf(quantity!)).toContain('max-sm:row-start-2');
    expect(classesOf(total!)).toContain('max-sm:row-start-1');
    expect(classesOf(remove!)).toContain('max-sm:row-start-2');
    expect(remove!.querySelector('[aria-label="Remove milk"]')).not.toBeNull();
    // `display` changes drop native table semantics, so they're explicit.
    expect(table.getAttribute('role')).toBe('table');
    expect(row.getAttribute('role')).toBe('row');
    expect(document.querySelectorAll('[role="columnheader"]')).toHaveLength(4);
    expect(document.querySelectorAll('[role="rowgroup"]')).toHaveLength(2);
});

it('tender panel design (#164): display total and one citrus CTA with ink text', () => {
    mount(() =>
        h(RegisterTenderPanel, {
            isLarge: true,
            locked: false,
            offline: false,
            showDiscount: false,
            discountOptions: [0, 5],
            discountChoice: 0,
            discountLabel: '',
            discountAmount: 0,
            fixedErrorShown: '',
            needsReason: false,
            totalUnits: 1,
            subtotal: 9500,
            total: 9500,
            canCheckout: true,
            fixedText: '',
            discountReason: '',
        }),
    );
    expect(classesOf(q('[data-testid="amount-due"]'))).toEqual(
        expect.arrayContaining(['font-display', 'num', 'font-[800]']),
    );
    const citrus = [...document.querySelectorAll('button')].filter((b) =>
        classesOf(b).includes('bg-citrus-500'),
    );
    expect(citrus).toEqual([q('[data-testid="charge"]')]);
    expect(classesOf(citrus[0])).toContain('text-ink');
    expect(classesOf(citrus[0])).not.toContain('text-white');
    // The discount toggle stays a quiet secondary row.
    expect(classesOf(q('[aria-controls="discount-options"]'))).toContain(
        'text-muted',
    );
});

it('scan box design (#164): prominent field with a visible focus state', () => {
    mount(() =>
        h(RegisterScanBox, {
            locked: false,
            scanFeedback: null,
            modelValue: '',
        }),
    );
    const c = classesOf(q('[data-testid="scan-input"]'));
    expect(c).toEqual(
        expect.arrayContaining([
            'min-h-14',
            'border-2',
            'focus:border-leaf-600',
            'focus:outline-3',
        ]),
    );
    expect(c).not.toContain('focus:outline-none');
});

it('matches (#482): a low or out-of-stock hint shows only with a known stock', () => {
    mount(() =>
        h(RegisterMatches, {
            open: true,
            query: 'm',
            matches: [
                { product: 'p1', EAN: '2000000000015', name: 'milk', stock: 0 },
                {
                    product: 'p2',
                    EAN: '2000000000022',
                    name: 'mints',
                    stock: 3,
                    reorderLevel: 5,
                },
                {
                    product: 'p3',
                    EAN: '2000000000039',
                    name: 'mango',
                    stock: 50,
                },
                { product: 'p4', EAN: '2000000000046', name: 'melon' },
            ],
            error: null,
            settled: true,
            highlighted: -1,
            term: 'm',
            locked: false,
        }),
    );
    const options = document.querySelectorAll('[data-testid="search-match"]');
    const hint = (i: number) =>
        options[i]
            .querySelector('[data-testid="match-stock-hint"]')
            ?.textContent?.trim() ?? null;
    expect(hint(0)).toBe('Out of stock');
    expect(hint(1)).toBe('Low stock (3 pc left)');
    expect(hint(2)).toBeNull();
    expect(hint(3)).toBeNull();
});
