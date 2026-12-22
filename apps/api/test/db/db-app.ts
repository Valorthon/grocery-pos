/**
 * The real app over a real MongoDB replica set, for the DB suite (issue #30).
 *
 * `bootDbApp` boots the production `AppModule` (every module, the real
 * Mongoose models and indexes, the global guards, filter and
 * `createValidationPipe`) against a throwaway database on MONGO_URI_TEST,
 * serves it over HTTP on a random port, and drops the database on `close`.
 * Requests are signed with a JWT cookie, like the access harness, so no
 * login is needed. The one seam is `SuiteSessionLiveness` (#480): a caller
 * with no user row, or the default `sid` (its own user id, which no real
 * login produces), skips the per-request session check; a stored user's
 * active flag and an explicit `sid` are checked as in production.
 * `bootDbApp({ realSessions: true })` drops the seam entirely.
 */
import { TERMINAL_ID_HEADER } from '@grocery-pos/contracts';
import { DEFAULT_TEST_TERMINAL } from '../../src/common/testing/access-harness';
import { createHmac, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { INestApplication, VersioningType } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import mongoose, { ClientSession, Connection, Model, Types } from 'mongoose';
import {
    gtinCheckDigit,
    PaymentType,
    TenderType,
} from '@grocery-pos/contracts';
import { AppModule } from '../../src/app.module';
import { SessionLivenessService } from '../../src/auth/session-liveness.service';
import type { JWTPayload } from '../../src/auth/types';
import { Role } from '../../src/auth/types';
import { useBodyParsers } from '../../src/common/body-parsers';
import { applyTrustProxy } from '../../src/common/http-topology';
import { createValidationPipe } from '../../src/common/pipes/validation.pipe';
import { DB_PREFIX, uriWithDb } from './db-uri';

const COOKIE_SECRET = process.env.COOKIE_SECRET!;
const JWT_SECRET = process.env.JWT_SECRET!;

export interface Caller {
    userId: string;
    username: string;
    roles: Role[];
    sid?: string;
    /** Signs the #361 temporary-password claim. */
    mustChangePassword?: true;
}

export function caller(username: string, ...roles: Role[]): Caller {
    return { userId: new Types.ObjectId().toString(), username, roles };
}

/** This spec file's throwaway database (named by setup-env.ts). */
export function dbName(): string {
    const name = process.env.DB_SUITE_DB_NAME;
    if (!name?.startsWith(DB_PREFIX)) {
        throw new Error('DB_SUITE_DB_NAME is not set: run through test:db');
    }
    return name;
}

/** cookie-parser's signed format: `s:<value>.<base64 HMAC-SHA256>`. */
function signCookie(value: string): string {
    const mac = createHmac('sha256', COOKIE_SECRET)
        .update(value)
        .digest('base64')
        .replace(/=+$/, '');
    return encodeURIComponent(`s:${value}.${mac}`);
}

/**
 * Seeds a database directly through the driver, before the app boots, so
 * the collections the app itself writes first stay cold.
 */
export async function withRawDb<T>(
    fn: (db: mongoose.mongo.Db) => Promise<T>,
): Promise<T> {
    const conn = await mongoose
        .createConnection(uriWithDb(process.env.MONGO_URI_TEST!, dbName()))
        .asPromise();
    try {
        return await fn(conn.db!);
    } finally {
        await conn.close();
    }
}

export interface DbApp {
    app: INestApplication;
    connection: Connection;
    /** Sends a request to `/v1${path}` signed in as `who`. */
    call(
        who: Caller,
        method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
        path: string,
        body?: unknown,
        headers?: Record<string, string>,
    ): Promise<Response>;
    model<T>(name: string): Model<T>;
    /** Closes the app and drops its database. */
    close(): Promise<void>;
}

/**
 * Boots AppModule on this file's throwaway database. Mirrors main.ts: the
 * global ValidationPipe, signed cookies and URI versioning. Boot it once
 * per spec file: the env (and so the database) is fixed at import.
 */
export async function bootDbApp(
    opts: { realSessions?: boolean } = {},
): Promise<DbApp> {
    const name = dbName();

    const builder = Test.createTestingModule({
        imports: [AppModule],
    });
    if (!opts.realSessions)
        builder
            .overrideProvider(SessionLivenessService)
            .useClass(SuiteSessionLiveness);
    const moduleRef = await builder.compile();
    const app = moduleRef.createNestApplication<NestExpressApplication>({
        logger: ['error'],
        bodyParser: false,
    });
    useBodyParsers(app);
    // As main.ts: single-pc, dev and test trust no proxy (#358).
    applyTrustProxy(app, process.env.APP_ENV ?? '');
    app.useGlobalPipes(createValidationPipe());
    app.use(cookieParser(COOKIE_SECRET));
    app.enableVersioning({ defaultVersion: '1', type: VersioningType.URI });
    await app.listen(0, '127.0.0.1');

    const server = app.getHttpServer();
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}/v1`;
    const jwt = app.get(JwtService);
    const connection = app.get<Connection>(getConnectionToken());

    // The guard against dropping anything but the throwaway database.
    if (connection.db?.databaseName !== name) {
        await app.close();
        throw new Error(
            `Connected to ${connection.db?.databaseName}, expected ${name}`,
        );
    }

    return {
        app,
        connection,
        call(who, method, path, body, headers = {}) {
            const token = jwt.sign(
                {
                    userId: who.userId,
                    username: who.username,
                    roles: who.roles,
                    sid: who.sid ?? who.userId,
                    ...(who.mustChangePassword
                        ? { mustChangePassword: true }
                        : {}),
                },
                { secret: JWT_SECRET, expiresIn: 600 },
            );
            return fetch(`${base}${path}`, {
                method,
                headers: {
                    cookie: `jwt=${signCookie(token)}`,
                    'content-type': 'application/json',
                    // One browser by default; pass another to act from a
                    // second terminal, or '' to send none (#509).
                    [TERMINAL_ID_HEADER]: DEFAULT_TEST_TERMINAL,
                    ...headers,
                },
                body: body === undefined ? undefined : JSON.stringify(body),
            });
        },
        model<T>(name: string) {
            return app.get<Model<T>>(getModelToken(name));
        },
        async close() {
            // App first, database second: dropped while the app was still
            // up, a late write (e.g. Mongoose finishing a background index
            // build) could recreate a collection and leave the database
            // behind. `withRawDb` only ever opens this file's database.
            try {
                await app.close();
            } finally {
                await withRawDb((raw) => raw.dropDatabase());
            }
        },
    };
}

/** See the file comment: production checks, minus the suite's shortcuts. */
class SuiteSessionLiveness extends SessionLivenessService {
    override async isLive(
        payload: JWTPayload,
        session?: ClientSession,
    ): Promise<boolean> {
        const row = await this.users
            .findById(payload.userId)
            .select('isActive')
            .session(session ?? null)
            .lean<{ isActive?: boolean }>();
        if (!row) return true;
        if (row.isActive === false) return false;
        if (payload.sid === payload.userId) return true;
        return super.isLive(payload, session);
    }
}

let eanSeq = 0;

/** A unique, valid EAN-13 outside the store's generated 200… range. */
export function nextEan(): string {
    eanSeq++;
    const body = `480${String(Date.now() % 1e5).padStart(5, '0')}${String(eanSeq).padStart(4, '0')}`;
    return `${body}${gtinCheckDigit(body)}`;
}

/** A product priced `price` centavos with `stock` units in inventory. */
export function productDocs(
    price: number,
    stock: number,
    updatedBy = new Types.ObjectId(),
) {
    const _id = new Types.ObjectId();
    const now = new Date();
    return {
        product: {
            _id,
            EAN: nextEan(),
            name: `item ${_id.toString()}`,
            price,
            createdAt: now,
            updatedAt: now,
        },
        inventory: {
            _id: new Types.ObjectId(),
            product: _id,
            stock,
            updatedBy,
            createdAt: now,
            updatedAt: now,
        },
    };
}

/** Inserts a product and its inventory row through the app's models. */
export async function seedProduct(
    db: DbApp,
    price: number,
    stock: number,
): Promise<string> {
    const { product, inventory } = productDocs(price, stock);
    await db.model('Product').create(product);
    await db.model('Inventory').create(inventory);
    return product._id.toString();
}

/** The stock of `product`'s inventory row. */
export async function stockOf(db: DbApp, product: string): Promise<number> {
    const row = await db
        .model<{ stock: number }>('Inventory')
        .findOne({ product: new Types.ObjectId(product) })
        .lean();
    if (!row) throw new Error(`No inventory row for ${product}`);
    return row.stock;
}

/** A ₱1,000 opening count. */
export const FLOAT_COUNTS = { '1000': 1 };

/** Opens a shift for `who` over HTTP and returns its id. */
export async function openShift(db: DbApp, who: Caller): Promise<string> {
    const res = await db.call(who, 'POST', '/shifts', {
        counts: FLOAT_COUNTS,
    });
    if (res.status !== 201) {
        throw new Error(`open shift: ${res.status} ${await res.text()}`);
    }
    return ((await res.json()) as { _id: string })._id;
}

/** An exact-cash `POST /sales` body for `quantity` of `product`. */
export function cashSale(
    product: string,
    quantity: number,
    total: number,
    idempotencyKey: string = randomUUID(),
) {
    return {
        idempotencyKey,
        paymentType: PaymentType.CASH,
        tenders: [{ type: TenderType.CASH, amount: total }],
        sellDetails: [{ product, quantity }],
    };
}

/** A GCash `POST /sales` body with `referenceNumber`. */
export function gcashSale(
    product: string,
    quantity: number,
    total: number,
    referenceNumber: string,
    idempotencyKey: string = randomUUID(),
) {
    return {
        idempotencyKey,
        paymentType: PaymentType.GCASH,
        referenceNumber,
        tenders: [{ type: TenderType.GCASH, amount: total }],
        sellDetails: [{ product, quantity }],
    };
}

/** Status and parsed body of a response. */
export async function read<T = Record<string, unknown>>(
    res: Response,
): Promise<{ status: number; body: T }> {
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

/** Explicit procurement fixture; production requests never receive an implicit supplier. */
export async function seedSupplier(db: DbApp): Promise<string> {
    const row = await db
        .model<{ name: string; isActive: boolean }>('Supplier')
        .create({ name: `Farm ${randomUUID()}`, isActive: true });
    return String(row._id);
}

/**
 * Gives `who`'s session (`sid`, default its user id, as `call` signs it) a
 * live refresh token and a fresh step-up (#310), as `POST /auth/reauth`
 * would, so a guarded account change goes through.
 */
export async function grantStepUp(db: DbApp, who: Caller): Promise<void> {
    const sid = who.sid ?? who.userId;
    const user = new Types.ObjectId(who.userId);
    const family = new Types.ObjectId(sid);
    const tokens = db.model('RefreshToken');
    if (!(await tokens.exists({ user, family })))
        await tokens.create({
            user,
            family,
            expiry: new Date(Date.now() + 3_600_000),
        });
    await db
        .model('StepUp')
        .updateOne(
            { user, sid },
            { $set: { expiresAt: new Date(Date.now() + 300_000) } },
            { upsert: true },
        );
}

/** Explicit retry identity for a new drawer movement in HTTP fixtures. */
export async function drawerRequest(db: DbApp, who: Caller) {
    const shift = await db
        .model<{ _id: Types.ObjectId }>('Shift')
        .findOne({ cashier: new Types.ObjectId(who.userId), status: 'OPEN' })
        .lean();
    if (!shift)
        throw new Error('Open a test shift before creating a drawer request');
    return { shiftId: String(shift._id), idempotencyKey: randomUUID() };
}
