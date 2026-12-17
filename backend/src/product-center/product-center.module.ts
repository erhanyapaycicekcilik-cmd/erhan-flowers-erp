import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { ProductionCostsModule } from '../production-costs/production-costs.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { ImageProcessingModule } from '../image-processing/image-processing.module';
import { ProductCenterController } from './product-center.controller';
import { ProductCenterService } from './product-center.service';
import { BambooSeriesService } from './bamboo-series.service';
import { TrendyolScraperService } from '../market-intelligence/trendyol-scraper.service';
import { ProductsModule } from '../products/products.module';

@Module({
  imports: [PrismaModule, AuthModule, ProductionCostsModule, IntegrationsModule, ConfigModule, ImageProcessingModule, ProductsModule],
  controllers: [ProductCenterController],
  providers: [ProductCenterService, BambooSeriesService, TrendyolScraperService],
})
export class ProductCenterModule {}
