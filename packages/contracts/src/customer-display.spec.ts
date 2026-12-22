import { describe, expect, it } from 'vitest';
import {
    CUSTOMER_DISPLAY_LINES_MAX,
    CUSTOMER_DISPLAY_VERSION as v,
    isNewerCustomerDisplayMessage,
    parseCustomerDisplayMessage as parse,
} from './customer-display.js';
import { UnitOfMeasure } from './enums.js';

const LINE = {
    name: 'MILK',
    quantity: 2,
    unit: UnitOfMeasure.PIECE,
    amount: 19000,
};
const BASKET = {
    screen: 'basket',
    lines: [LINE],
    active: 0,
    discount: 0,
    total: 19000,
};
const QR = { mimeType: 'image/png', data: 'iVBORw0=' };
const PAID = {
    screen: 'paid',
    total: 19000,
    cash: 20000,
    gcash: null,
    change: 1000,
};
const message = (state: unknown) => ({
    v,
    type: 'state',
    source: 'a',
    activeAt: 1,
    seq: 1,
    storeName: 'Store',
    state,
});

describe('customer display messages (#603)', () => {
    it.each([
        { v, type: 'hello' },
        { v, type: 'ping' },
        { v, type: 'bye' },
        { v, type: 'gone', source: 'a' },
        { v, type: 'find', source: 'a' },
        { v, type: 'alive', source: 'a', activeAt: 0, seq: 3 },
        message({ screen: 'idle' }),
        message(BASKET),
        message({ ...BASKET, active: null }),
        message({ screen: 'gcash', amount: 100, qr: null }),
        message({ screen: 'gcash', amount: 100, qr: QR }),
        message(PAID),
        message({ ...PAID, cash: null, gcash: 19000 }),
    ])('reads $type back unchanged', (raw) => {
        expect(parse(raw)).toEqual(raw);
    });

    it('drops every field it does not know', () => {
        const extra = { cost: 1, idempotencyKey: 'k', cashierName: 'ana' };
        const raw = message({
            ...BASKET,
            ...extra,
            lines: [{ ...LINE, ...extra }],
        });
        expect(parse({ ...raw, ...extra })).toEqual(message(BASKET));
        expect(
            parse(
                message({
                    screen: 'gcash',
                    amount: 1,
                    qr: { ...QR, ...extra },
                    ...extra,
                }),
            ),
        ).toEqual(message({ screen: 'gcash', amount: 1, qr: QR }));
    });

    it.each<readonly [string, unknown]>([
        ['nothing', null],
        ['text', 'hello'],
        ['a list', []],
        ['another version', { v: v + 1, type: 'hello' }],
        ['no version', { type: 'hello' }],
        ['an unknown type', { ...message(BASKET), type: 'sale' }],
        ['no source', { v, type: 'gone' }],
        ['an empty source', { v, type: 'gone', source: '' }],
        ['a bad time', { ...message(BASKET), activeAt: '1' }],
        ['a bad seq', { v, type: 'alive', source: 'a', activeAt: 1, seq: -1 }],
        [
            'a long store name',
            { ...message(BASKET), storeName: 'x'.repeat(121) },
        ],
        ['no state', message(undefined)],
        ['an unknown screen', message({ screen: 'login' })],
        ['no lines', message({ ...BASKET, lines: null })],
        [
            'too many lines',
            message({
                ...BASKET,
                lines: Array(CUSTOMER_DISPLAY_LINES_MAX + 1).fill(LINE),
            }),
        ],
        ['a line that is none', message({ ...BASKET, lines: ['MILK'] })],
        ['a fractional amount', message({ ...BASKET, total: 1.5 })],
        ['a negative discount', message({ ...BASKET, discount: -1 })],
        ['a missing active line', message({ ...BASKET, active: 1 })],
        ...(
            [
                ['name', 'x'.repeat(51)],
                ['quantity', -1],
                ['unit', 'BOX'],
                ['amount', null],
            ] as const
        ).map(
            ([key, value]) =>
                [
                    `a line's ${key}`,
                    message({ ...BASKET, lines: [{ ...LINE, [key]: value }] }),
                ] as const,
        ),
        ['a GCash amount', message({ screen: 'gcash', qr: null })],
        ['a GCash without qr', message({ screen: 'gcash', amount: 1 })],
        [
            'an SVG',
            message({
                screen: 'gcash',
                amount: 1,
                qr: { ...QR, mimeType: 'image/svg+xml' },
            }),
        ],
        [
            'an image that is not base64',
            message({
                screen: 'gcash',
                amount: 1,
                qr: { ...QR, data: '"><script>' },
            }),
        ],
        ['a paid total', message({ ...PAID, total: null })],
        ['a change', message({ ...PAID, change: undefined })],
        ['a cash', message({ ...PAID, cash: 'x' })],
        ['a gcash', message({ ...PAID, gcash: undefined })],
    ])('refuses %s', (_, raw) => {
        expect(parse(raw)).toBeNull();
    });

    it('tells a newer build from an older or malformed message', () => {
        expect(isNewerCustomerDisplayMessage({ v: v + 1 })).toBe(true);
        for (const raw of [{ v }, { v: v - 1 }, { v: 'x' }, {}, null, 9])
            expect(isNewerCustomerDisplayMessage(raw)).toBe(false);
    });
});
