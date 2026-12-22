import {
    IsInt,
    IsNotEmpty,
    IsString,
    Max,
    MaxLength,
    Min,
} from 'class-validator';
import {
    GCASH_QR_LIMITS,
    GCASH_QR_TOO_LARGE,
    type RemoveGcashQrRequest,
    type SaveGcashQrRequest,
} from '@grocery-pos/contracts';
import { Trim } from '../common/validators';

export class RemoveGcashQrDto implements RemoveGcashQrRequest {
    @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) version!: number;
}

export class SaveGcashQrDto
    extends RemoveGcashQrDto
    implements SaveGcashQrRequest
{
    /** The content is checked by `readGcashQrImage`. */
    @IsString()
    @IsNotEmpty()
    @MaxLength(GCASH_QR_LIMITS.BASE64_LENGTH, { message: GCASH_QR_TOO_LARGE })
    @Trim()
    image!: string;
}
