import { AuditAction } from '@grocery-pos/contracts';
import { auditFields } from './audit-fields';

describe('business audit field allowlist', () => {
    it('never copies secret fields even when a caller accidentally passes a whole document', () => {
        expect(
            auditFields(AuditAction.USER_CREATED, {
                name: 'staff',
                roles: ['SELLER'],
                isActive: true,
                password: 'secret',
                passwordHash: 'hash',
                overridePinHash: 'pin',
                refreshToken: 'token',
                cookie: 'sid',
                authorization: 'Bearer secret',
                nested: { password: 'hidden' },
            }),
        ).toEqual({ name: 'staff', roles: ['SELLER'], isActive: true });
    });
    it('records the store expiry alert window on settings updates (#213)', () => {
        expect(
            auditFields(AuditAction.SETTINGS_UPDATED, {
                expiryAlertDays: 14,
                contextLock: 3,
            }),
        ).toEqual({ expiryAlertDays: 14 });
    });
    it('records a GCash QR change by hash, never the image (#705)', () => {
        expect(
            auditFields(AuditAction.SETTINGS_GCASH_QR_CHANGED, {
                imageSha256: null,
                version: 2,
                image: 'iVBORw0KGgo=',
                data: 'iVBORw0KGgo=',
            }),
        ).toEqual({ imageSha256: null, version: 2 });
    });
    it('records only the fact of a credential change', () => {
        expect(
            auditFields(AuditAction.USER_PASSWORD_RESET, {
                passwordChanged: true,
                password: 'secret',
                name: 'unrelated',
            }),
        ).toEqual({ passwordChanged: true });
        expect(
            auditFields(AuditAction.USER_PIN_CHANGED, {
                pinConfigured: false,
                pin: '123456',
            }),
        ).toEqual({ pinConfigured: false });
    });
    it('rejects objects, noninteger money, unbounded role lists and nonstring roles', () => {
        expect(
            auditFields(AuditAction.USER_UPDATED, {
                name: { secret: 'nested' },
                roles: [{ password: 'nested' }],
            }),
        ).toEqual({});
        expect(
            auditFields(AuditAction.USER_UPDATED, {
                roles: Array(201).fill('SELLER'),
            }),
        ).toEqual({});
        expect(
            auditFields(AuditAction.PRODUCT_PRICE_CHANGED, { price: Infinity }),
        ).toEqual({});
        expect(
            auditFields(AuditAction.PRODUCT_PRICE_CHANGED, { price: 1.5 }),
        ).toEqual({});
    });
    it('bounds attacker-controlled strings and preserves zero/false/null', () => {
        expect(
            auditFields(AuditAction.AUTH_LOGIN_FAILED, {
                name: 'x'.repeat(2000),
            }).name,
        ).toHaveLength(1024);
        expect(
            auditFields(AuditAction.USER_UPDATED, {
                roles: ['x'.repeat(200)],
                isActive: false,
                name: null,
            }),
        ).toEqual({ roles: ['x'.repeat(128)], isActive: false, name: null });
        expect(
            auditFields(AuditAction.PRODUCT_PRICE_CHANGED, { price: 0 }),
        ).toEqual({ price: 0 });
    });
    it('keeps only allowlisted purchase-order facts, never keys, hashes or documents', () => {
        const lines = Array.from({ length: 200 }, (_, i) => `p${i}:1:0`);
        expect(
            auditFields(AuditAction.PURCHASE_ORDER_RECEIVED, {
                reference: 'PO-ABCDEF12',
                status: 'RECEIVED',
                restock: 'r1',
                lines,
                idempotencyKey: 'key',
                requestHash: 'hash',
                receipts: [{ key: 'key' }],
                note: 'free text',
            }),
        ).toEqual({
            reference: 'PO-ABCDEF12',
            status: 'RECEIVED',
            restock: 'r1',
            lines,
        });
        expect(
            auditFields(AuditAction.PURCHASE_ORDER_CANCELLED, {
                closedShort: false,
                lines: ['x'],
                supplier: 's',
            }),
        ).toEqual({ closedShort: false });
        expect(
            auditFields(AuditAction.PURCHASE_ORDER_CREATED, {
                lines: [...lines, 'one-too-many'],
                note: 'n',
                lineCount: 201,
            }),
        ).toEqual({ lineCount: 201 });
    });

    it('records a database restore by backup identity and overrides only (#363)', () => {
        expect(
            auditFields(AuditAction.SYSTEM_DATABASE_RESTORED, {
                backupId: '20261114T020000Z-manual-abcdef',
                backupCreatedAt: '2026-11-14T02:00:00.000Z',
                safetyBackupId: null,
                replacementInstallation: true,
                acceptOpenShifts: false,
                acceptNewerSales: true,
                acceptPendingOffline: false,
                source: 'restore.mjs',
                from: 'D:\\GroceryPOS-backup-x',
                rootPassword: 'secret',
                cookieSecret: 'secret',
            }),
        ).toEqual({
            backupId: '20261114T020000Z-manual-abcdef',
            backupCreatedAt: '2026-11-14T02:00:00.000Z',
            safetyBackupId: null,
            replacementInstallation: true,
            acceptOpenShifts: false,
            acceptNewerSales: true,
            acceptPendingOffline: false,
            source: 'restore.mjs',
        });
    });
});
