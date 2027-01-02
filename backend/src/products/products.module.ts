import { SharedStockService } from './shared-stock.service';
import { StockMeltController } from './stock-melt.controller';
import { StockMeltService } from './stock-melt.service';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { PublicCatalogModule } from '../public-catalog/public-catalog.module';
import { DriveSyncController } from './drive-sync.controller';
import { ModelCodesController } from './model-codes.controller';
import { ModelCodesService } from './model-codes.service';
import { GeminiContentService } from './gemini-content.service';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';
import { BulkPriceService } from './bulk-price.service';

@Module({
  imports: [AuthModule, IntegrationsModule, PublicCatalogModule],
  controllers: [ProductsController, ModelCodesController, DriveSyncController, StockMeltController],
  providers: [ProductsService, ModelCodesService, GeminiContentService, BulkPriceService, SharedStockService, StockMeltService],
  exports: [ProductsService, ModelCodesService, BulkPriceService],
})
export class ProductsModule {}
