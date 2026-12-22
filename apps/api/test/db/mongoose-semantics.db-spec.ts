/**
 * The Mongoose and MongoDB driver behaviour the app relies on, pinned on a
 * real server so a major upgrade (#678: Mongoose 9, driver 7) can't change
 * it unnoticed: indexes built by an older release, strictness, casting,
 * error classification, retries and the append-only audit guard.
 */
import type { Model, QueryFilter } from 'mongoose';
import { AuditAction } from '@grocery-pos/contracts';
import type { AuditLog } from '../../src/audit/audit.schema';
import type { Category } from '../../src/category/category.schema';
import { AppError, ErrorCode } from '../../src/common/errors';
import { runInTransaction } from '../../src/common/utils/db';
import { bootDbApp, type DbApp } from './db-app';

let db: DbApp;
let categories: Model<Category>;

beforeAll(async () => {
    db = await bootDbApp();
    await Promise.all(
        Object.values(db.connection.models).map((model) => model.init()),
    );
    categories = db.model<Category>('Category');
});
afterAll(async () => {
    await db?.close();
});

const category = (name: string) => ({
    name,
    nameKey: name.toLowerCase(),
    isActive: true,
    sortOrder: 0,
});

/** What `run` rejects with; fails when it resolves. */
async function failure(run: Promise<unknown>): Promise<unknown> {
    try {
        await run;
    } catch (err) {
        return err;
    }
    throw new Error('Expected a rejection');
}

it('accepts every index an older release built with background: true', async () => {
    // Mongoose 8 sent `background: true`; Mongoose 9 doesn't. Existing
    // databases keep the old index documents, and startup must not conflict.
    let rebuilt = 0;
    for (const model of Object.values(db.connection.models)) {
        const { collection } = model;
        const before = await collection.indexes();
        for (const { key, name, ...options } of before) {
            if (name === '_id_') continue;
            await collection.dropIndex(name!);
            await collection.createIndex(key, {
                ...options,
                name,
                background: true,
            });
            rebuilt++;
        }
        const old = await collection.indexes();
        expect(old.filter((index) => index.background).length).toBe(
            before.length - 1,
        );

        await model.createIndexes();

        const after = await collection.indexes();
        const plain = (list: typeof before) =>
            list
                .map((index) => ({ ...index, background: undefined }))
                .sort((a, b) => a.name!.localeCompare(b.name!));
        expect(plain(after)).toEqual(plain(before));
    }
    expect(rebuilt).toBeGreaterThan(30);
});

it('drops unknown fields on write but never widens a filter', async () => {
    const row = await categories.create({
        ...category('Strict'),
        surprise: 'x',
    } as Partial<Category>);
    await categories.updateOne(
        { _id: row._id },
        { $set: { sortOrder: 4, another: 'y' } },
    );
    const stored = await categories.collection.findOne({ _id: row._id });
    expect(stored).toMatchObject({ name: 'Strict', sortOrder: 4 });
    expect(stored).not.toHaveProperty('surprise');
    expect(stored).not.toHaveProperty('another');

    // strictQuery stays off: an unknown path matches nothing. Stripping it
    // would turn this into "every category".
    const unknown = { notAField: 'x' } as QueryFilter<Category>;
    expect(await categories.find(unknown).lean()).toEqual([]);
});

it('names the clashing field of a duplicate key, by create and by bulk insert', async () => {
    await categories.create(category('Taken'));

    const single = await failure(
        runInTransaction(
            (session) => categories.create([category('Taken')], { session }),
            db.connection,
        ),
    );
    expect(single).toBeInstanceOf(AppError);
    expect(single).toMatchObject({
        code: ErrorCode.DB_DUPLICATE_KEY,
        statusCode: 400,
        details: [{ msg: 'Already exists', property: 'nameKey' }],
    });

    const bulk = await failure(
        runInTransaction(
            (session) =>
                categories.insertMany([category('Free'), category('Taken')], {
                    session,
                }),
            db.connection,
        ),
    );
    expect(bulk).toMatchObject({
        code: ErrorCode.DB_DUPLICATE_KEY,
        statusCode: 400,
        details: [{ msg: 'Already exists', property: 'nameKey', index: 1 }],
    });
    // Rolled back with the clash.
    expect(await categories.countDocuments({ name: 'Free' })).toBe(0);
});

it('answers validation and cast failures as DB_VALIDATION_ERROR', async () => {
    const missing = await failure(
        runInTransaction(
            (session) =>
                categories.create([{ name: 'No key' }], {
                    session,
                }),
            db.connection,
        ),
    );
    expect(missing).toMatchObject({
        code: ErrorCode.DB_VALIDATION_ERROR,
        statusCode: 400,
        details: [{ field: 'nameKey', message: 'Invalid value' }],
    });

    const cast = await failure(
        runInTransaction(
            (session) => categories.findById('not-an-id').session(session),
            db.connection,
        ),
    );
    expect(cast).toMatchObject({
        code: ErrorCode.DB_VALIDATION_ERROR,
        statusCode: 400,
        details: [{ field: '_id', message: 'Invalid value' }],
    });
});

it('retries a write conflict and commits each increment once', async () => {
    const row = await categories.create(category('Contended'));
    let attempts = 0;
    await Promise.all(
        Array.from({ length: 6 }, () =>
            runInTransaction(async (session) => {
                attempts++;
                const current = await categories
                    .findById(row._id)
                    .session(session)
                    .orFail();
                // Overlap the transactions, so most attempts conflict.
                await new Promise((resolve) => setTimeout(resolve, 20));
                await categories.updateOne(
                    { _id: row._id },
                    { $set: { sortOrder: current.sortOrder + 1 } },
                    { session },
                );
            }, db.connection),
        ),
    );
    expect((await categories.findById(row._id))?.sortOrder).toBe(6);
    expect(attempts).toBeGreaterThan(6);
});

it('refuses audit changes through a document or an update pipeline', async () => {
    const audit = db.model<AuditLog>('AuditLog');
    const row = await audit.create({
        action: AuditAction.USER_CREATED,
        actorName: 'original',
        targetModel: 'User',
    });
    await expect(
        row.updateOne({ $set: { actorName: 'changed' } }).exec(),
    ).rejects.toThrow('append-only');
    await expect(
        audit
            .updateOne({ _id: row._id }, [{ $set: { actorName: 'changed' } }], {
                updatePipeline: true,
            })
            .exec(),
    ).rejects.toThrow('append-only');
    expect((await audit.findById(row._id))?.actorName).toBe('original');
});
