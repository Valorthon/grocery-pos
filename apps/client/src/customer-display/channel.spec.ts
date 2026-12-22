import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    CUSTOMER_DISPLAY_CHANNEL,
    CUSTOMER_DISPLAY_VERSION as v,
} from '@grocery-pos/contracts';
import { stubBroadcastChannel } from '@/testing/broadcast-channel';
import {
    customerDisplaySupported,
    isCustomerDisplayPath,
    openDisplayChannel,
} from './channel';

afterEach(() => vi.unstubAllGlobals());

describe('customer display channel (#603)', () => {
    it('knows its own address only', () => {
        expect(isCustomerDisplayPath('/customer-display')).toBe(true);
        expect(isCustomerDisplayPath('/customer-display/')).toBe(true);
        for (const path of ['/', '/seller/register', '/customer-display/x'])
            expect(isCustomerDisplayPath(path)).toBe(false);
    });

    it('carries messages until closed, and outlives a listener that throws', () => {
        stubBroadcastChannel();
        const heard = vi.fn(() => {
            throw new Error('bad message');
        });
        openDisplayChannel(heard);
        const other = openDisplayChannel(() => {});
        other.post({ v, type: 'hello' });
        other.post({ v, type: 'ping' });
        expect(heard.mock.calls).toEqual([
            [{ v, type: 'hello' }],
            [{ v, type: 'ping' }],
        ]);
        other.close();
        other.post({ v, type: 'bye' });
        expect(heard).toHaveBeenCalledTimes(2);
    });

    it.each([
        ['missing', undefined],
        [
            'refused',
            class {
                constructor() {
                    throw new Error('SecurityError');
                }
            },
        ],
        [
            'broken',
            class {
                name = CUSTOMER_DISPLAY_CHANNEL;
                postMessage() {
                    throw new Error('DataCloneError');
                }
                close() {}
            },
        ],
    ])('never throws when BroadcastChannel is %s', (_, impl) => {
        vi.stubGlobal('BroadcastChannel', impl);
        expect(customerDisplaySupported()).toBe(impl !== undefined);
        const channel = openDisplayChannel(() => {});
        expect(() => channel.post({ v, type: 'hello' })).not.toThrow();
        expect(() => channel.close()).not.toThrow();
    });
});
