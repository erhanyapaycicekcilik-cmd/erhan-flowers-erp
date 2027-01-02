import { ModelCodesService } from '../products/model-codes.service';
import { GeminiContentService } from '../products/gemini-content.service';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { PublishingController } from './publishing.controller';
import { PublishingService } from './publishing.service';
import { PlatformMatchController } from './platform-match.controller';
import { FloraClosureController } from './flora-closure.controller';
import { FloraClosureService } from './flora-closure.service';
import { PlatformMatchService } from './platform-match.service';

@Module({
  imports: [PrismaModule, AuthModule, IntegrationsModule],
  controllers: [FloraClosureController, PlatformMatchController, PublishingController],
  // GeminiContentService: Yayınlama Merkezi'nde ürün açıklaması üretmek için (Ürün Merkezi ile aynı servis)
  providers: [PublishingService, PlatformMatchService, FloraClosureService, GeminiContentService, ModelCodesService],
  exports: [PublishingService],
})
export class PublishingModule {}
