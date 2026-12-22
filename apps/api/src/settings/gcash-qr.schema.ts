import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import {
    GCASH_QR_LIMITS,
    GCASH_QR_TYPES,
    type GcashQrType,
} from '@grocery-pos/contracts';

@Schema({ _id: false })
export class StoredGcashQrImage {
    @Prop({ type: String, required: true, enum: GCASH_QR_TYPES })
    mimeType!: GcashQrType;

    /** Base64, as it goes on the wire. */
    @Prop({
        type: String,
        required: true,
        maxlength: GCASH_QR_LIMITS.BASE64_LENGTH,
    })
    data!: string;

    /** SHA-256 of the image bytes, for the audit log. */
    @Prop({ type: String, required: true })
    sha256!: string;
}

/**
 * The store's GCash QR (#705): one row, absent until the first upload.
 * Removing the image keeps the row, so `version` never repeats.
 */
@Schema({ timestamps: true })
export class GcashQr {
    @Prop({ type: String, required: true, unique: true, immutable: true })
    key!: string;

    @Prop({
        type: SchemaFactory.createForClass(StoredGcashQrImage),
        default: null,
    })
    image!: StoredGcashQrImage | null;

    @Prop({ type: Number, required: true, min: 1, validate: Number.isInteger })
    version!: number;
}
export const GcashQrSchema = SchemaFactory.createForClass(GcashQr);
