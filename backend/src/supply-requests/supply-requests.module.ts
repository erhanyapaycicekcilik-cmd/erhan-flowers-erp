import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { SupplyRequestsController } from './supply-requests.controller';
import { SupplyRequestsService } from './supply-requests.service';

@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [SupplyRequestsController],
  providers: [SupplyRequestsService],
})
export class SupplyRequestsModule {}
