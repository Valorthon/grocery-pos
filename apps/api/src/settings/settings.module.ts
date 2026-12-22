import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Settings, SettingsSchema } from './settings.schema';
import { Shift, ShiftSchema } from '../shift/shift.schema';
import {
    OfflineLease,
    OfflineLeaseSchema,
} from '../offline/offline-lease.schema';
import { SettingsService } from './settings.service';
import { SettingsAdminService } from './settings-admin.service';
import { SettingsController } from './settings.controller';
import { RefreshTokenModule } from '../auth/refresh-token/refresh-token.module';
import { GcashQr, GcashQrSchema } from './gcash-qr.schema';
import { GcashQrService } from './gcash-qr.service';
import { GcashQrController } from './gcash-qr.controller';
@Global()
@Module({
    imports: [
        MongooseModule.forFeature([
            { name: Settings.name, schema: SettingsSchema },
            { name: GcashQr.name, schema: GcashQrSchema },
            { name: Shift.name, schema: ShiftSchema },
            { name: OfflineLease.name, schema: OfflineLeaseSchema },
        ]),
        // The step-up check and the User model (#705).
        RefreshTokenModule,
    ],
    providers: [SettingsService, SettingsAdminService, GcashQrService],
    exports: [SettingsService],
    controllers: [SettingsController, GcashQrController],
})
export class SettingsModule {}
