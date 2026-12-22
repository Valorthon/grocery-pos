import { SUPPLIER_LIMITS } from '@grocery-pos/contracts';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import mongoose, { Types } from 'mongoose';
import { User } from '../../user/user.schema';
import { NUMERIC_LIMITS, STRING_LIMITS } from '../../constants';
import type { NameRef } from '../../common/wire';

@Schema({ timestamps: true })
export class Restock {
    @Prop({ type: mongoose.Schema.Types.ObjectId, ref: 'Supplier' })
    supplier?: Types.ObjectId;
    @Prop({ type: String, trim: true, maxlength: SUPPLIER_LIMITS.INVOICE })
    invoiceNumber?: string;
    /** Set when this receipt received against a purchase order (#123). */
    @Prop({ type: mongoose.Schema.Types.ObjectId, ref: 'PurchaseOrder' })
    purchaseOrder?: Types.ObjectId;

    @Prop({
        type: String,
        required: true,
        maxLength: STRING_LIMITS.DESCRIPTION,
        trim: true,
    })
    description!: string;

    @Prop({
        type: mongoose.Schema.ObjectId,
        ref: User.name,
        required: true,
    })
    restockedBy!: User | Types.ObjectId;

    @Prop({
        type: Number,
        required: true,
        // A restock of ₱0-cost lines only totals ₱0 (#85).
        min: NUMERIC_LIMITS.UNIT_COST_MIN,
        validate: {
            validator: Number.isInteger,
            message: 'totalCost must be an integer number of centavos',
        },
    })
    /** Centavos. */
    totalCost!: number;
}

export const RestockSchema = SchemaFactory.createForClass(Restock);
// History pages and dashboard activity share descending date order (#339).
// `_id` is the lists' tie-break: without it every page would be an in-memory
// sort of all matching rows (#695).
RestockSchema.index({ createdAt: -1, _id: -1 });
RestockSchema.index({ restockedBy: 1, createdAt: -1, _id: -1 });
RestockSchema.index({ purchaseOrder: 1, createdAt: -1, _id: -1 });
RestockSchema.index({ supplier: 1, createdAt: -1, _id: -1 });

/** A restock read with `restockedBy` populated by name (null once deleted). */
export type RestockRowDoc = Omit<Restock, 'restockedBy' | 'supplier'> & {
    _id: Types.ObjectId;
    restockedBy: NameRef | null;
    supplier?: NameRef | null;
    createdAt: Date;
    updatedAt: Date;
};
