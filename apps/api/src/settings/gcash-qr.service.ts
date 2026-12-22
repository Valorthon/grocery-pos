import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model } from 'mongoose';
import {
    AuditAction,
    Role,
    type AuthUser,
    type StoreGcashQr,
} from '@grocery-pos/contracts';
import { AuditService } from '../audit/audit.service';
import { StepUpService } from '../auth/step-up/step-up.service';
import { ConflictError, ErrorCode, ForbiddenError } from '../common/errors';
import { runInTransaction } from '../common/utils/db';
import { User } from '../user/user.schema';
import { RemoveGcashQrDto, SaveGcashQrDto } from './gcash-qr.dto';
import { readGcashQrImage } from './gcash-qr.image';
import { GcashQr, type StoredGcashQrImage } from './gcash-qr.schema';
import { SettingsService } from './settings.service';

const KEY = 'store';

function view(row: Pick<GcashQr, 'image' | 'version'> | null): StoreGcashQr {
    if (!row) return { image: null, version: 0 };
    const { image, version } = row;
    return {
        image: image && { mimeType: image.mimeType, data: image.data },
        version,
    };
}

/** The store's GCash QR (#705). */
@Injectable()
export class GcashQrService implements OnModuleInit {
    constructor(
        @InjectConnection() private connection: Connection,
        @InjectModel(GcashQr.name) private model: Model<GcashQr>,
        @InjectModel(User.name) private users: Model<User>,
        private settings: SettingsService,
        private stepUp: StepUpService,
        private audit: AuditService,
    ) {}

    async onModuleInit(): Promise<void> {
        await this.model.init();
    }

    async read(): Promise<StoreGcashQr> {
        return view(await this.find());
    }

    async save(actor: AuthUser, dto: SaveGcashQrDto): Promise<StoreGcashQr> {
        return this.change(actor, dto.version, readGcashQrImage(dto.image));
    }

    async remove(
        actor: AuthUser,
        dto: RemoveGcashQrDto,
    ): Promise<StoreGcashQr> {
        return this.change(actor, dto.version, null);
    }

    private find(session: ClientSession | null = null) {
        return this.model.findOne({ key: KEY }).session(session).lean();
    }

    /**
     * A swapped QR would send customers' payments to someone else, so every
     * change needs an active ADMIN with a live step-up (#310) and names the
     * version it replaces.
     */
    private change(
        actor: AuthUser,
        version: number,
        image: StoredGcashQrImage | null,
    ): Promise<StoreGcashQr> {
        return runInTransaction(async (session) => {
            // Writes the actor's row first, as assertLive needs: a logout,
            // demotion or password change serializes with this (#374).
            const admin = await this.users
                .findOneAndUpdate(
                    { _id: actor.userId, isActive: true, roles: Role.Admin },
                    { $inc: { overrideApprovalLock: 1 } },
                    { session, timestamps: false },
                )
                .select('_id')
                .lean();
            if (!admin)
                throw new ForbiddenError(
                    ErrorCode.FORBIDDEN,
                    'Only an active admin can change the GCash QR',
                );
            await this.stepUp.assertLive(actor, session);
            // Serializes the changes, the first upload included, without
            // touching the settings version.
            await this.settings.lockContext(session);
            const before = await this.find(session);
            if (
                (before?.version ?? 0) !== version ||
                (!image && !before?.image)
            )
                throw new ConflictError(
                    ErrorCode.CONFLICT,
                    'The GCash QR was changed by someone else. Check the current one, then try again.',
                );
            const after = { image, version: version + 1 };
            await this.model.updateOne(
                { key: KEY },
                { $set: after },
                { session, upsert: true, runValidators: true },
            );
            await this.audit.record(
                {
                    actor,
                    action: AuditAction.SETTINGS_GCASH_QR_CHANGED,
                    targetModel: 'Settings',
                    before: {
                        imageSha256: before?.image?.sha256 ?? null,
                        version,
                    },
                    after: {
                        imageSha256: image?.sha256 ?? null,
                        version: after.version,
                    },
                },
                session,
            );
            return view(after);
        }, this.connection);
    }
}
