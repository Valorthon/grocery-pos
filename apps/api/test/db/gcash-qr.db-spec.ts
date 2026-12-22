/**
 * The store's GCash QR (#705) against a real replica set: the step-up, the
 * version guard under concurrency, rollback and what is stored and audited.
 */
import { createHash } from 'node:crypto';
import { Types } from 'mongoose';
import {
    AuditAction,
    ErrorCode,
    GCASH_QR_LIMITS,
    Role,
    type AuditLogView,
    type Paginated,
    type StoreGcashQr,
    type StoreSettings,
} from '@grocery-pos/contracts';
import { png } from '../../src/settings/testing/images';
import {
    bootDbApp,
    caller,
    grantStepUp,
    read,
    type Caller,
    type DbApp,
} from './db-app';

const PATH = '/settings/gcash-qr';
const NONE = { image: null, version: 0 };
let db: DbApp;
const admin = caller('qr-admin', Role.Admin);
const other = caller('qr-other-admin', Role.Admin);
const seller = caller('qr-seller', Role.Seller);

beforeAll(async () => {
    db = await bootDbApp();
    for (const who of [admin, other])
        await db.model('User').create({
            _id: new Types.ObjectId(who.userId),
            name: who.username,
            roles: who.roles,
            isActive: true,
            passwordHash: 'unused',
        });
});
afterAll(async () => {
    await db?.close();
});
beforeEach(async () => {
    await db.model('GcashQr').deleteMany({});
    await db.model('AuditLog').collection.deleteMany({});
    await db.model('StepUp').deleteMany({});
    await grantStepUp(db, admin);
    await grantStepUp(db, other);
});

const A = png(120).toString('base64');
const B = png(140).toString('base64');
const sha = (image: string) =>
    createHash('sha256').update(Buffer.from(image, 'base64')).digest('hex');

const save = async (version: number, image: string, who: Caller = admin) =>
    read<StoreGcashQr & { error?: ErrorCode }>(
        await db.call(who, 'POST', PATH, { version, image }),
    );
const remove = async (version: number, who: Caller = admin) =>
    read<StoreGcashQr & { error?: ErrorCode }>(
        await db.call(who, 'POST', `${PATH}/remove`, { version }),
    );
const current = async (who: Caller = seller) =>
    (await read<StoreGcashQr>(await db.call(who, 'GET', PATH))).body;
const settings = async () =>
    (await read<StoreSettings>(await db.call(admin, 'GET', '/settings'))).body;
const audits = async () =>
    (
        await read<Paginated<AuditLogView>>(
            await db.call(
                admin,
                'GET',
                `/audit?action=${AuditAction.SETTINGS_GCASH_QR_CHANGED}`,
            ),
        )
    ).body.data;

it('uploads, replaces and removes, auditing hashes and leaving the settings alone', async () => {
    const before = await settings();
    expect(await current()).toEqual(NONE);

    const image = (data: string) => ({ mimeType: 'image/png', data });
    expect(await save(0, A)).toEqual({
        status: 200,
        body: { image: image(A), version: 1 },
    });
    expect((await save(1, B)).body).toEqual({ image: image(B), version: 2 });
    expect(await current()).toEqual({ image: image(B), version: 2 });
    expect((await remove(2)).body).toEqual({ image: null, version: 3 });
    expect(await current()).toEqual({ image: null, version: 3 });
    // A removal is not a fresh start: an old upload can't be replayed.
    expect((await save(0, A)).status).toBe(409);
    expect((await save(3, A)).body.version).toBe(4);

    expect(await settings()).toEqual(before);
    expect(JSON.stringify(before)).not.toMatch(/gcash|qr/i);

    const rows = await audits();
    expect(rows.map((row) => [row.before, row.after]).reverse()).toEqual([
        [
            { imageSha256: null, version: 0 },
            { imageSha256: sha(A), version: 1 },
        ],
        [
            { imageSha256: sha(A), version: 1 },
            { imageSha256: sha(B), version: 2 },
        ],
        [
            { imageSha256: sha(B), version: 2 },
            { imageSha256: null, version: 3 },
        ],
        [
            { imageSha256: null, version: 3 },
            { imageSha256: sha(A), version: 4 },
        ],
    ]);
    expect(rows[0].actor?.name).toBe(admin.username);
    expect(rows[0].target.label).toBe('Store settings');
    const raw = JSON.stringify(await db.model('AuditLog').find().lean());
    expect(raw).not.toContain(A.slice(0, 60));
});

it('stores an image of the largest size', async () => {
    const overhead = png(120, 120, { padding: 1 }).length - 1;
    const largest = png(120, 120, {
        padding: GCASH_QR_LIMITS.IMAGE_BYTES - overhead,
    });
    expect(largest).toHaveLength(GCASH_QR_LIMITS.IMAGE_BYTES);
    const image = largest.toString('base64');
    expect((await save(0, image)).status).toBe(200);
    expect((await current()).image?.data).toBe(image);
});

it('needs a live step-up for an upload, a replacement and a removal', async () => {
    await db.model('StepUp').deleteMany({});
    const refused = await save(0, A);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe(ErrorCode.USER_REAUTH_REQUIRED);
    expect(await current()).toEqual(NONE);

    await grantStepUp(db, admin);
    expect((await save(0, A)).status).toBe(200);
    // Someone else's step-up doesn't count.
    await db
        .model('StepUp')
        .deleteMany({ user: new Types.ObjectId(admin.userId) });
    for (const answer of [await save(1, B), await remove(1)])
        expect(answer.body.error).toBe(ErrorCode.USER_REAUTH_REQUIRED);

    // Expired, though the TTL sweep hasn't deleted it yet.
    await grantStepUp(db, admin);
    await db
        .model('StepUp')
        .updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1) } });
    expect((await save(1, B)).body.error).toBe(ErrorCode.USER_REAUTH_REQUIRED);

    expect((await current()).image?.data).toBe(A);
    expect(await audits()).toHaveLength(1);
});

it('refuses an admin whose stored roles no longer say so', async () => {
    const demoted = caller('qr-demoted', Role.Admin);
    await db.model('User').create({
        _id: new Types.ObjectId(demoted.userId),
        name: demoted.username,
        roles: [Role.Seller],
        isActive: true,
        passwordHash: 'unused',
    });
    await grantStepUp(db, demoted);
    const answer = await save(0, A, demoted);
    expect(answer.status).toBe(403);
    expect(answer.body.error).toBe(ErrorCode.FORBIDDEN);
});

it('lets exactly one of two admins win, on the first upload and on a replacement', async () => {
    for (const version of [0, 1]) {
        const answers = await Promise.all([
            save(version, A, admin),
            save(version, B, other),
        ]);
        expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
        const winner = answers.find((a) => a.status === 200)!;
        const loser = answers.find((a) => a.status === 409)!;
        expect(loser.body.error).toBe(ErrorCode.CONFLICT);
        expect(await current()).toEqual(winner.body);
        expect(winner.body.version).toBe(version + 1);
    }
    const race = await Promise.all([save(2, A, admin), remove(2, other)]);
    expect(race.map((a) => a.status).sort()).toEqual([200, 409]);
    expect(await db.model('GcashQr').countDocuments()).toBe(1);
    expect(await audits()).toHaveLength(3);
});

it('rolls the change back when the audit entry fails', async () => {
    await save(0, A);
    const failing = () =>
        jest
            .spyOn(db.model('AuditLog'), 'create')
            .mockRejectedValueOnce(new Error('audit write failed'));
    for (const attempt of [() => save(1, B), () => remove(1)]) {
        const spy = failing();
        try {
            expect((await attempt()).status).toBe(500);
        } finally {
            spy.mockRestore();
        }
        expect(await current()).toEqual({
            image: { mimeType: 'image/png', data: A },
            version: 1,
        });
    }
    expect(await audits()).toHaveLength(1);
});

it('refuses a renamed SVG and stores nothing', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
    expect((await save(0, svg.toString('base64'))).status).toBe(400);
    expect(await db.model('GcashQr').countDocuments()).toBe(0);
});
