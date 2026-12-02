import { InventoryBatchModule } from '../inventory-man/batch/batch.module';
import { Module } from '@nestjs/common';
import { DashboardService } from './dashboard.service';
import { DashboardController } from './dashboard.controller';
import { MongooseModule } from '@nestjs/mongoose';
import { Sales, SalesSchema } from '../sales/sales.schema';
import {
    Inventory,
    InventorySchema,
} from '../inventory-man/inventory/inventory.schema';
import { Product, ProductSchema } from '../product/product.schema';
import {
    Restock,
    RestockSchema,
} from '../inventory-man/restock/restock.schema';
import {
    Adjustment,
    AdjustmentSchema,
} from '../inventory-man/adjustment/adjustment.schema';
import {
    StockCount,
    StockCountSchema,
} from '../stock-count/stock-count.schema';
import {
    PurchaseOrder,
    PurchaseOrderSchema,
} from '../purchase-order/purchase-order.schema';
import { Shift, ShiftSchema } from '../shift/shift.schema';

@Module({
    imports: [
        InventoryBatchModule,
        MongooseModule.forFeature([
            { name: Sales.name, schema: SalesSchema },
            { name: Inventory.name, schema: InventorySchema },
            { name: Product.name, schema: ProductSchema },
            { name: Restock.name, schema: RestockSchema },
            { name: Adjustment.name, schema: AdjustmentSchema },
            { name: StockCount.name, schema: StockCountSchema },
            { name: PurchaseOrder.name, schema: PurchaseOrderSchema },
            { name: Shift.name, schema: ShiftSchema },
        ]),
    ],
    providers: [DashboardService],
    controllers: [DashboardController],
})
export class DashboardModule {}
