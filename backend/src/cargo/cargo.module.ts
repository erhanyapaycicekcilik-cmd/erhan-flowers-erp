import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { PrismaModule } from '../prisma/prisma.module'
import { SalesModule } from '../sales/sales.module'
import { WebOrdersModule } from '../web-orders/web-orders.module'
import { CargoController } from './cargo.controller'
import { CargoService } from './cargo.service'

@Module({
  imports: [PrismaModule, AuthModule, SalesModule, WebOrdersModule],
  controllers: [CargoController],
  providers: [CargoService],
})
export class CargoModule {}
