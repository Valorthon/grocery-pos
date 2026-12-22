import type { Connection, Model } from 'mongoose';
import {
    AuditAction,
    ErrorCode,
    GCASH_QR_CHANGED,
    Role,
    type AuthUser,
} from '@grocery-pos/contracts';
import type { AuditService } from '../audit/audit.service';
import { reauthRequired } from '../auth/step-up/step-up.service';
import type { StepUpService } from '../auth/step-up/step-up.service';
import type { User } from '../user/user.schema';
import { GcashQrService } from './gcash-qr.service';
import { readGcashQrImage } from './gcash-qr.image';
import type { GcashQr } from './gcash-qr.schema';
import type { SettingsService } from './settings.service';
import { png } from './testing/images';

const actor: AuthUser = {
    userId: '507f1f77bcf86cd799439011',
    username: 'admin',
    roles: [Role.Admin],
};
const NEW = png().toString('base64');
const OLD = readGcashQrImage(png(130).toString('base64'));

function setup(row: Pick<GcashQr, 'image' | 'version'> | null = null) {
    const session = {
        withTransaction: async (fn: (s: unknown) => Promise<void>) =>
            fn(session),
        endSession: () => Promise.resolve(),
    };
    const calls: string[] = [];
    const lean = (value: unknown) => ({ lean: () => Promise.resolve(value) });
    const users = {
        findOneAndUpdate: jest.fn<unknown, object[]>(() => {
            calls.push('lock admin');
            return { select: () => lean({ _id: actor.userId }) };
        }),
    };
    const model = {
        init: jest.fn(() => Promise.resolve()),
        findOne: jest.fn(() => ({ session: () => lean(row) })),
        updateOne: jest.fn<unknown, object[]>(() => {
            calls.push('write');
            return Promise.resolve({});
        }),
    };
    const settings = {
        lockContext: jest.fn(() => {
            calls.push('lock settings');
            return Promise.resolve();
        }),
    };
    const stepUp = {
        assertLive: jest.fn(() => {
            calls.push('step-up');
            return Promise.resolve();
        }),
    };
    const audit = { record: jest.fn(() => Promise.resolve()) };
    const service = new GcashQrService(
        {
            startSession: () => Promise.resolve(session),
        } as unknown as Connection,
        model as unknown as Model<GcashQr>,
        users as unknown as Model<User>,
        settings as unknown as SettingsService,
        stepUp as unknown as StepUpService,
        audit as unknown as AuditService,
    );
    return { service, session, calls, users, model, stepUp, audit };
}

describe('GcashQrService (#705)', () => {
    it('waits for its index at startup', async () => {
        const { service, model } = setup();
        await service.onModuleInit();
        expect(model.init).toHaveBeenCalled();
    });

    it('reads "none uploaded" as an answer, and never the stored hash', async () => {
        expect(await setup().service.read()).toEqual({
            image: null,
            version: 0,
        });
        expect(await setup({ image: OLD, version: 4 }).service.read()).toEqual({
            image: { mimeType: 'image/png', data: OLD.data },
            version: 4,
        });
    });

    it('locks the admin, checks the step-up, then writes and audits hashes in one transaction', async () => {
        const t = setup({ image: OLD, version: 4 });
        expect(await t.service.save(actor, { version: 4, image: NEW })).toEqual(
            { image: { mimeType: 'image/png', data: NEW }, version: 5 },
        );
        expect(t.calls).toEqual([
            'lock admin',
            'step-up',
            'lock settings',
            'write',
        ]);
        expect(t.users.findOneAndUpdate.mock.calls[0][0]).toEqual({
            _id: actor.userId,
            isActive: true,
            roles: Role.Admin,
        });
        expect(t.model.updateOne.mock.calls[0][2]).toMatchObject({
            session: t.session,
        });
        expect(t.audit.record).toHaveBeenCalledWith(
            {
                actor,
                action: AuditAction.SETTINGS_GCASH_QR_CHANGED,
                targetModel: 'Settings',
                before: { imageSha256: OLD.sha256, version: 4 },
                after: {
                    imageSha256: readGcashQrImage(NEW).sha256,
                    version: 5,
                },
            },
            t.session,
        );
    });

    it('removes the image but keeps counting versions', async () => {
        const t = setup({ image: OLD, version: 4 });
        expect(await t.service.remove(actor, { version: 4 })).toEqual({
            image: null,
            version: 5,
        });
        expect(t.audit.record).toHaveBeenCalledWith(
            expect.objectContaining({
                after: { imageSha256: null, version: 5 },
            }),
            t.session,
        );
    });

    it.each([
        ['a stale version', { image: OLD, version: 4 }, 3],
        ['an already removed image', { image: null, version: 4 }, 4],
        ['nothing uploaded', null, 0],
    ])('refuses a removal with %s', async (_label, row, version) => {
        const t = setup(row);
        await expect(
            t.service.remove(actor, { version }),
        ).rejects.toMatchObject({
            code: ErrorCode.CONFLICT,
            message: GCASH_QR_CHANGED,
        });
        expect(t.model.updateOne).not.toHaveBeenCalled();
        expect(t.audit.record).not.toHaveBeenCalled();
    });

    it('refuses a demoted admin and a missing step-up before any write', async () => {
        const demoted = setup();
        demoted.users.findOneAndUpdate.mockReturnValue({
            select: () => ({ lean: () => Promise.resolve(null) }),
        });
        await expect(
            demoted.service.save(actor, { version: 0, image: NEW }),
        ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
        expect(demoted.stepUp.assertLive).not.toHaveBeenCalled();

        const stale = setup();
        stale.stepUp.assertLive.mockRejectedValue(reauthRequired());
        await expect(
            stale.service.save(actor, { version: 0, image: NEW }),
        ).rejects.toMatchObject({ code: ErrorCode.USER_REAUTH_REQUIRED });
        expect(stale.model.updateOne).not.toHaveBeenCalled();
    });

    it('checks the image before opening a transaction', async () => {
        const t = setup();
        await expect(
            t.service.save(actor, { version: 0, image: 'PHN2Zy8+' }),
        ).rejects.toMatchObject({ message: 'Choose a PNG or JPEG image.' });
        expect(t.calls).toEqual([]);
    });
});
