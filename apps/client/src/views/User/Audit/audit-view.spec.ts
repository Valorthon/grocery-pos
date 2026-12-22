import { expect, it } from 'vitest';
import { changeRows } from './audit-view';

it('shows a GCash QR change by a short image hash (#705)', () => {
    expect(
        changeRows(
            { imageSha256: null, version: 0 },
            { imageSha256: 'a1b2c3d4'.repeat(8), version: 1 },
        ),
    ).toEqual([
        {
            key: 'imageSha256',
            field: 'Image hash',
            before: 'empty',
            after: 'a1b2c3d4…2c3d4',
            changed: true,
        },
        {
            key: 'version',
            field: 'Version',
            before: '0',
            after: '1',
            changed: true,
        },
    ]);
});
