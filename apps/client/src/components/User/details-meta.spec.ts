import { describe, expect, it } from 'vitest';
import { META_ITEM } from './details-meta';

describe('META_ITEM (#635)', () => {
    it('ends a line with the separator, never starts one with it', () => {
        expect(META_ITEM).toContain("after:content-['·']");
        expect(META_ITEM).toContain('last:after:content-none');
        expect(META_ITEM).not.toContain('before:');
    });
});
