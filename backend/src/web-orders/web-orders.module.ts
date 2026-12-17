import { Module } from '@nestjs/common'
import { PublicOrdersController, WebOrdersController } from './web-orders.controller'
import { WebOrdersService } from './web-orders.service'
import { PrismaModule } from '../prisma/prisma.module'
import { AuthModule } from '../auth/auth.module'
import { PublicCatalogModule } from '../public-catalog/public-catalog.module'
import { ProductsModule } from '../products/products.module'

@Module({
  imports: [PrismaModule, AuthModule, PublicCatalogModule, ProductsModule],
  controllers: [PublicOrdersController, WebOrdersController],
  providers: [WebOrdersService],
  exports: [WebOrdersService],
})
export class WebOrdersModule {}
