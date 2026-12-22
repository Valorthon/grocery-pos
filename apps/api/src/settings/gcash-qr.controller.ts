import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import type { StoreGcashQr } from '@grocery-pos/contracts';
import { Roles } from '../auth/auth.decorator';
import { CurrentUser, Role, type AuthUser } from '../auth/types';
import { RemoveGcashQrDto, SaveGcashQrDto } from './gcash-qr.dto';
import { GcashQrService } from './gcash-qr.service';

/** The store's GCash QR (#705), kept out of `GET /settings`. */
@Controller('settings/gcash-qr')
export class GcashQrController {
    constructor(private qr: GcashQrService) {}

    @Get()
    @Roles(Role.Seller, Role.Admin)
    async get(): Promise<StoreGcashQr> {
        return this.qr.read();
    }

    /** Uploads or replaces it. `useBodyParsers` allows this body more room. */
    @Post()
    @HttpCode(200)
    @Roles(Role.Admin)
    async save(
        @CurrentUser() actor: AuthUser,
        @Body() dto: SaveGcashQrDto,
    ): Promise<StoreGcashQr> {
        return this.qr.save(actor, dto);
    }

    @Post('remove')
    @HttpCode(200)
    @Roles(Role.Admin)
    async remove(
        @CurrentUser() actor: AuthUser,
        @Body() dto: RemoveGcashQrDto,
    ): Promise<StoreGcashQr> {
        return this.qr.remove(actor, dto);
    }
}
