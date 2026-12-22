import { StockMovementModule } from '../stock-movement/stock-movement.module';
import { OfflineCost, OfflineCostSchema } from './offline-cost.schema';
import { InventoryModule } from '../inventory-man/inventory/inventory.module';
import { ProductModule } from '../product/product.module';
import { ShiftModule } from '../shift/shift.module';
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { JwtModule } from '@nestjs/jwt';
import { OfflineController } from './offline.controller';
import { OfflineService } from './offline.service';
import { OfflineLease, OfflineLeaseSchema } from './offline-lease.schema';
import { Product, ProductSchema } from '../product/product.schema';
import { User, UserSchema } from '../user/user.schema';
import { Shift, ShiftSchema } from '../shift/shift.schema';
import {
    RefreshToken,
    RefreshTokenSchema,
} from '../auth/refresh-token/refresh-token.schema';
import { SalesModule } from '../sales/sales.module';
@Module({
    imports: [
        StockMovementModule,
        JwtModule.register({}),
        ProductModule,
        InventoryModule,
        ShiftModule,
        SalesModule,
        MongooseModule.forFeature([
            { name: OfflineLease.name, schema: OfflineLeaseSchema },
            { name: OfflineCost.name, schema: OfflineCostSchema },
            { name: Product.name, schema: ProductSchema },
            { name: User.name, schema: UserSchema },
            { name: Shift.name, schema: ShiftSchema },
            { name: RefreshToken.name, schema: RefreshTokenSchema },
        ]),
    ],
    providers: [OfflineService],
    controllers: [OfflineController],
})
export class OfflineModule {}
