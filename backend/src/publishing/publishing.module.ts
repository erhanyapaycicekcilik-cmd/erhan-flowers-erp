import { ModelCodesService } from '../products/model-codes.service';
import { GeminiContentService } from '../products/gemini-content.service';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { PublishingController } from './publishing.controller';
import { PublishingService } from './publishing.service';
import { HepsiburadaMatchController } from './hepsiburada-match.controller';
import { HepsiburadaMatchService } from './hepsiburada-match.service';

@Module({
  imports: [PrismaModule, AuthModule, IntegrationsModule],
  controllers: [HepsiburadaMatchController, PublishingController],
  // GeminiContentService: Yayınlama Merkezi'nde ürün açıklaması üretmek için (Ürün Merkezi ile aynı servis)
  providers: [PublishingService, HepsiburadaMatchService, GeminiContentService, ModelCodesService],
  exports: [PublishingService],
})
export class PublishingModule {}
