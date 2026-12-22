import { Module } from '@nestjs/common';
import { RefreshTokenService } from './refresh-token.service';
import { MongooseModule } from '@nestjs/mongoose';
import { RefreshToken, RefreshTokenSchema } from './refresh-token.schema';
import { User, UserSchema } from '../../user/user.schema';
import { SessionLivenessService } from '../session-liveness.service';
import { StepUp, StepUpSchema } from '../step-up/step-up.schema';
import { StepUpService } from '../step-up/step-up.service';

@Module({
    imports: [
        MongooseModule.forFeature([
            {
                name: RefreshToken.name,
                schema: RefreshTokenSchema,
            },
            { name: StepUp.name, schema: StepUpSchema },
            { name: User.name, schema: UserSchema },
        ]),
    ],
    providers: [RefreshTokenService, StepUpService, SessionLivenessService],
    exports: [
        RefreshTokenService,
        StepUpService,
        SessionLivenessService,
        MongooseModule,
    ],
})
export class RefreshTokenModule {}
