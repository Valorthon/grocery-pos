import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type App, createApp, h, ref } from 'vue';
import { createPinia } from 'pinia';
import { UnitOfMeasure } from '@grocery-pos/contracts';
import { SEARCH_DEBOUNCE_MS } from '@/composables/useProductMatches';
import {
    check,
    click,
    field,
    fieldError,
    flush,
    pickFirstMatch,
    type,
} from '@/testing/form-dom';
import AddDialog from './AddDialog.vue';
import { RESTOCK_HELP } from './restock-help';
import type { AddForm } from './dto';
import type { ScannedLine } from '@/composables/useBarcodeCapture';

const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/axios', () => ({ default: api }));

const MILK = {
    EAN: '4800361002516',
    name: 'BEAR BRAND MILK',
    product: '64b000000000000000000001',
};

let app: App | null = null;
let added: AddForm[];
let updated: AddForm[];

beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.get.mockReset();
    api.get.mockImplementation((url: string) =>
        Promise.resolve({
            data: url === 'products/matches' ? [MILK] : { valid: true },
        }),
    );
    added = [];
    updated = [];
});

afterEach(() => {
    app?.unmount();
    app = null;
    document.body.innerHTML = '';
    vi.useRealTimers();
});

async function open(item?: AddForm, scanned?: ScannedLine) {
    const isOpen = ref(false);
    const host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({
        render: () =>
            h(AddDialog, {
                modelValue: isOpen.value,
                'onUpdate:modelValue': (v: boolean) => (isOpen.value = v),
                item,
                scanned,
                onAdd: (p: AddForm) => added.push(p),
                onUpdate: (p: AddForm) => updated.push(p),
            }),
    });
    app.use(createPinia());
    app.mount(host);
    isOpen.value = true;
    await flush();
}

async function searchAndPick(text: string) {
    await type('Search product', text);
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    await flush();
    await pickFirstMatch();
}

describe('Restock AddDialog (#17)', () => {
    it('opens with blank quantity and cost, not a pre-filled 0', async () => {
        await open();
        expect(field('Quantity').value).toBe('');
        expect(field('Unit cost').value).toBe('');
    });

    it('explains Unit Cost with the shared help (#309)', async () => {
        await open();
        const button = document.querySelector(
            '[data-info-tooltip][aria-label="About unit cost"]',
        );
        expect(button).not.toBeNull();
        expect(
            document
                .getElementById(button!.getAttribute('aria-describedby')!)
                ?.textContent?.trim(),
        ).toBe(RESTOCK_HELP.unitCost);
        expect(field('Unit cost')).not.toBeNull();
    });

    it('marks the fields for a touch keypad and the API limits', async () => {
        await open();
        expect(field('Quantity').getAttribute('inputmode')).toBe('numeric');
        expect(field('Quantity').getAttribute('min')).toBe('1');
        expect(field('Quantity').getAttribute('step')).toBe('1');
        expect(field('Unit cost').getAttribute('inputmode')).toBe('decimal');
        await check('This is a new product', true);
        expect(field('Selling Price').getAttribute('inputmode')).toBe(
            'decimal',
        );
        expect(field('Product name').getAttribute('maxlength')).toBe('50');
        expect(field('EAN').getAttribute('maxlength')).toBe('13');
    });

    it('rejects a blank unit cost instead of recording ₱0', async () => {
        await open();
        await searchAndPick('bear');
        await type('Quantity', '6');
        await click('Add item');
        expect(fieldError('Unit cost')).toBe('This field is required');
        expect(added).toEqual([]);
    });

    it('rejects a blank quantity', async () => {
        await open();
        await searchAndPick('bear');
        await type('Unit cost', '12.50');
        await click('Add item');
        expect(fieldError('Quantity')).toBe('This field is required');
        expect(added).toEqual([]);
    });

    it('rejects typed text that was never picked from the matches', async () => {
        await open();
        await type('Search product', 'bear');
        await type('Quantity', '6');
        await type('Unit cost', '12.50');
        await click('Add item');
        expect(fieldError('Search product')).toBe(
            'Pick a product from the matches',
        );
        expect(added).toEqual([]);
    });

    it('adds a picked product with its id and real EAN', async () => {
        await open();
        await searchAndPick('bear');
        expect(field('Search product').value).toBe(MILK.EAN);
        await type('Quantity', '6');
        await type('Unit cost', '12.50');
        await click('Add item');
        expect(added).toHaveLength(1);
        expect(added[0]).toMatchObject({
            isNewProduct: false,
            product: MILK.product,
            EAN: MILK.EAN,
            name: MILK.name,
            quantity: 6,
            unitCost: 1250,
        });
    });

    it('rejects a new product with a blank price', async () => {
        await open();
        await check('This is a new product', true);
        await check('Auto-generate EAN', true);
        await type('Product name', 'Coffee');
        await type('Quantity', '2');
        await type('Unit cost', '5');
        await click('Add item');
        expect(fieldError('Selling Price')).toBe('This field is required');
        expect(added).toEqual([]);
    });

    it('adds a new product with an auto-generated EAN', async () => {
        await open();
        await check('This is a new product', true);
        await check('Auto-generate EAN', true);
        await type('Product name', 'Coffee');
        await type('Selling Price', '9.75');
        await type('Quantity', '2');
        await type('Unit cost', '5');
        await click('Add item');
        expect(added).toHaveLength(1);
        expect(added[0]).toMatchObject({
            isNewProduct: true,
            autoGenerateEAN: true,
            name: 'COFFEE',
            price: 975,
            quantity: 2,
            unitCost: 500,
        });
    });

    it('checks a new product name on blur (#507)', async () => {
        await open();
        await check('This is a new product', true);
        await type('Product name', 'QA 🍎 APPLE');
        field('Product name').dispatchEvent(new Event('blur'));
        await flush();
        expect(fieldError('Product name')).toBe(
            "Use only letters, numbers, spaces and . , - & ' / ( ) %",
        );
        await type('Product name', 'Piña (1/2 kg)');
        field('Product name').dispatchEvent(new Event('blur'));
        await flush();
        expect(fieldError('Product name')).toBe('');
        await type('Product name', 'Mama’s Best');
        field('Product name').dispatchEvent(new Event('blur'));
        await flush();
        expect(fieldError('Product name')).toBe('');
    });

    it('clears the name error on edit, without a blur (#507)', async () => {
        await open();
        await check('This is a new product', true);
        await type('Product name', 'QA 🍎 APPLE');
        field('Product name').dispatchEvent(new Event('blur'));
        await flush();
        expect(fieldError('Product name')).not.toBe('');
        await type('Product name', 'QA APPLE');
        expect(fieldError('Product name')).toBe('');
    });

    it('adds a new product with a valid typed EAN', async () => {
        await open();
        await check('This is a new product', true);
        await type('EAN', '4006381333931');
        await type('Product name', 'Pens');
        await type('Selling Price', '20');
        await type('Quantity', '1');
        await type('Unit cost', '10');
        await click('Add item');
        expect(added).toHaveLength(1);
        expect(added[0]).toMatchObject({ EAN: '4006381333931', price: 2000 });
    });

    it('drops a pick when switching to a new product and back (review)', async () => {
        await open();
        await searchAndPick('bear');
        await check('This is a new product', true);
        expect(field('EAN').value).toBe('');
        expect(field('Product name').value).toBe('');
        await type('EAN', '96385074');
        await type('Product name', 'SOMETHING ELSE');
        await check('This is a new product', false);

        expect(document.body.textContent).not.toContain('Selected:');
        expect(field('Search product').value).toBe('');
        await type('Quantity', '6');
        await type('Unit cost', '12.50');
        await click('Add item');
        expect(added).toEqual([]);
        expect(fieldError('Search product')).toBe(
            'Pick a product from the matches',
        );
    });

    it('never sends a picked id with a new product', async () => {
        await open();
        await searchAndPick('bear');
        await check('This is a new product', true);
        await type('EAN', '96385074');
        await type('Product name', 'SOMETHING ELSE');
        await type('Selling Price', '15');
        await type('Quantity', '6');
        await type('Unit cost', '12.50');
        await click('Add item');
        expect(added).toHaveLength(1);
        expect(added[0]).not.toHaveProperty('product');
        expect(added[0]).toMatchObject({
            isNewProduct: true,
            EAN: '96385074',
            name: 'SOMETHING ELSE',
            price: 1500,
        });
    });

    it('never sends new-product fields with a picked product', async () => {
        await open();
        await check('This is a new product', true);
        await type('Product name', 'Typed first');
        await type('Selling Price', '9');
        await check('This is a new product', false);
        await searchAndPick('bear');
        await type('Quantity', '1');
        await type('Unit cost', '3');
        await click('Add item');
        expect(added).toHaveLength(1);
        expect(added[0]).not.toHaveProperty('price');
        expect(added[0]).toMatchObject({
            isNewProduct: false,
            autoGenerateEAN: false,
            product: MILK.product,
            name: MILK.name,
            EAN: MILK.EAN,
        });
    });

    it('shows a correct pick made after a failed submit', async () => {
        await open();
        await type('Search product', 'bear');
        await click('Add item');
        expect(fieldError('Search product')).toBe(
            'Pick a product from the matches',
        );
        await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
        await flush();
        await pickFirstMatch();
        expect(fieldError('Search product')).toBe('');
        expect(document.body.textContent).toContain('Selected:');
    });

    it('edits an existing-product draft and keeps its pick', async () => {
        await open({
            isNewProduct: false,
            autoGenerateEAN: false,
            EAN: MILK.EAN,
            name: MILK.name,
            product: MILK.product,
            quantity: 6,
            unitCost: 1250,
        });
        expect(document.body.textContent).toContain('Selected:');
        expect(field('Unit cost').value).toBe('12.50');
        await type('Quantity', '8');
        await click('Update item');
        expect(updated).toHaveLength(1);
        expect(updated[0]).toMatchObject({
            product: MILK.product,
            EAN: MILK.EAN,
            quantity: 8,
            unitCost: 1250,
        });
        expect(updated[0]).not.toHaveProperty('price');
    });

    it('edits a new-product draft without attaching a product id', async () => {
        await open({
            isNewProduct: true,
            autoGenerateEAN: false,
            EAN: '4006381333931',
            name: 'Pens',
            price: 2000,
            quantity: 1,
            unitCost: 1000,
        });
        expect(field('Product name').value).toBe('Pens');
        expect(field('Selling Price').value).toBe('20.00');
        await type('Selling Price', '21');
        await click('Update item');
        expect(updated).toHaveLength(1);
        expect(updated[0]).not.toHaveProperty('product');
        expect(updated[0]).toMatchObject({
            isNewProduct: true,
            EAN: '4006381333931',
            name: 'PENS',
            price: 2100,
        });
    });
});

it('accepts a decimal kg delivery and emits integer grams at cost per kg', async () => {
    api.get.mockImplementation(() =>
        Promise.resolve({ data: [{ ...MILK, unit: UnitOfMeasure.KG }] }),
    );
    await open();
    await searchAndPick('milk');
    expect(field('Quantity').getAttribute('inputmode')).toBe('decimal');
    expect(field('Quantity').getAttribute('min')).toBe('0.001');
    await type('Quantity', '1.250');
    await type('Unit cost', '100.00');
    await click('Add item');
    expect(added[0]).toMatchObject({
        quantity: 1250,
        unit: UnitOfMeasure.KG,
        unitCost: 10000,
    });
});

it('offers one unit selector for a new measured product and uses it for the delivery', async () => {
    await open();
    await check('This is a new product', true);
    const selectors = [...document.querySelectorAll('select')].filter(
        (select) =>
            [...select.options].some(
                (option) => option.value === String(UnitOfMeasure.KG),
            ),
    );
    expect(selectors).toHaveLength(1);
    selectors[0].value = UnitOfMeasure.KG;
    selectors[0].dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    await check('Auto-generate EAN', true);
    await type('Product name', 'Rice');
    await type('Selling Price', '180');
    await type('Quantity', '0.450');
    await type('Unit cost', '100');
    await click('Add item');
    expect(added[0]).toMatchObject({
        isNewProduct: true,
        quantity: 450,
        unit: UnitOfMeasure.KG,
        unitCost: 10000,
        price: 18000,
    });
});

it('requires a real expiry date for tracked stock and preserves batch metadata on edit', async () => {
    await open({
        isNewProduct: false,
        product: MILK.product,
        EAN: MILK.EAN,
        name: MILK.name,
        autoGenerateEAN: false,
        quantity: 2,
        unitCost: 100,
        tracksExpiry: true,
        expiryDate: '2026-02-28',
        batchNo: 'LOT-A',
    });
    expect(field('Expiry date').value).toBe('2026-02-28');
    expect(field('Batch number').value).toBe('LOT-A');
    await type('Expiry date', '');
    await click('Update item');
    expect(updated).toEqual([]);
    expect(document.body.textContent).toContain('Choose a valid expiry date.');
    await type('Expiry date', '2026-03-01');
    await click('Update item');
    expect(updated[0]).toMatchObject({
        tracksExpiry: true,
        expiryDate: '2026-03-01',
        batchNo: 'LOT-A',
        quantity: 2,
    });
});
it('creates a new tracked receipt line with required expiry and no stale metadata when switching modes', async () => {
    await open();
    await check('This is a new product', true);
    await check('Track expiry and batches', true);
    await check('Auto-generate EAN', true);
    await type('Product name', 'Yoghurt');
    await type('Selling Price', '20');
    await type('Quantity', '1');
    await type('Unit cost', '10');
    await click('Add item');
    expect(added).toHaveLength(0);
    await type('Expiry date', '2026-12-31');
    await type('Batch number', ' A ');
    await click('Add item');
    expect(added[0]).toMatchObject({
        tracksExpiry: true,
        expiryDate: '2026-12-31',
        batchNo: 'A',
        isNewProduct: true,
    });
});
it('requires expiry for a freshly picked tracked product from the catalogue', async () => {
    api.get.mockImplementation((url: string) =>
        Promise.resolve({
            data:
                url === 'products/matches'
                    ? [{ ...MILK, tracksExpiry: true }]
                    : [],
        }),
    );
    await open();
    await searchAndPick('Milk');
    await type('Quantity', '2');
    await type('Unit cost', '5');
    await click('Add item');
    expect(added).toHaveLength(0);
    await type('Expiry date', '2026-11-01');
    await click('Add item');
    expect(added[0]).toMatchObject({
        tracksExpiry: true,
        expiryDate: '2026-11-01',
    });
});

describe('Restock AddDialog scans (#214)', () => {
    it('opens with a scanned product picked, as a new line', async () => {
        await open(undefined, {
            product: {
                _id: MILK.product,
                name: MILK.name,
                EAN: MILK.EAN,
                price: 100,
                createdAt: '',
                updatedAt: '',
            },
        });
        expect(field('Search product').value).toBe(MILK.EAN);
        await type('Quantity', '2');
        await type('Unit cost', '1');
        await click('Add item');
        expect(added[0]).toMatchObject({
            isNewProduct: false,
            product: MILK.product,
            quantity: 2,
        });
        expect(updated).toHaveLength(0);
    });

    it('opens an unknown code as a new product with its EAN, auto-generate off', async () => {
        await open(undefined, { EAN: '4006381333931' });
        expect(field('EAN').value).toBe('4006381333931');
        expect(field('Auto-generate EAN').checked).toBe(false);
        await type('Product name', 'Pens');
        await type('Selling Price', '20');
        await type('Quantity', '1');
        await type('Unit cost', '10');
        await click('Add item');
        expect(api.get).toHaveBeenCalledWith(
            'products/ensureValid',
            expect.anything(),
        );
        expect(added[0]).toMatchObject({
            isNewProduct: true,
            EAN: '4006381333931',
            autoGenerateEAN: false,
        });
    });
});
