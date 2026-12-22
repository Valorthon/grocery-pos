import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import mongoose, { Types } from 'mongoose';
import { User } from '../../user/user.schema';

@Schema()
export class RefreshToken {
    @Prop({
        type: mongoose.Schema.ObjectId,
        ref: User.name,
        required: true,
        index: true,
    })
    user!: User | Types.ObjectId;

    /**
     * Absolute end of the session. Rotation carries it over unchanged, and
     * the TTL index below makes MongoDB delete the row once it passes, so
     * abandoned sessions do not pile up (the TTL monitor runs about once a
     * minute; `rotate` checks the expiry itself, so a late sweep grants
     * nothing).
     */
    @Prop({
        type: Date,
        required: true,
    })
    expiry!: Date;

    /**
     * Session id: set at login and carried over by every rotation, so all
     * tokens of one sign-in share it. Access tokens carry it as `sid`, which
     * lets `PATCH /users/me/password` revoke the user's other sessions but
     * keep the caller's. Missing on rows created before it existed.
     */
    @Prop({
        type: mongoose.Schema.ObjectId,
        required: false,
    })
    family?: Types.ObjectId;

    /**
     * The token this one replaced, and until when a refresh that still sends
     * that one is answered with this one again (#708,
     * `REFRESH_REPEAT_GRACE_S`). Kept here rather than on the old token, so
     * whatever deletes this row (rotation, logout, revocation) ends the
     * grace with it. Missing on a login's own token.
     */
    @Prop({
        type: mongoose.Schema.ObjectId,
        required: false,
    })
    previous?: Types.ObjectId;

    @Prop({
        type: Date,
        required: false,
    })
    previousUntil?: Date;
}

export const RefreshTokenSchema = SchemaFactory.createForClass(RefreshToken);

RefreshTokenSchema.index({ expiry: 1 }, { expireAfterSeconds: 0 });
// Every refresh or logout with an unknown id looks here too.
RefreshTokenSchema.index({ previous: 1 }, { sparse: true });
