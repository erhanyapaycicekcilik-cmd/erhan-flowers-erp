import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { StockCardsModule } from '../stock-cards/stock-cards.module';
import { PhotoProductController } from './photo-product.controller';
import { PhotoProductService } from './photo-product.service';

@Module({
  imports: [AuthModule, StockCardsModule],
  controllers: [PhotoProductController],
  providers: [PhotoProductService],
})
export class PhotoProductModule {}
