import { Body, Controller, Get, Param, Post, Put, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { OwnerGuard } from '../auth/owner.guard';
import { PublishingService } from './publishing.service';

type AuthenticatedRequest = Request & { user?: { id: number; name: string; email: string; role: string } };

@UseGuards(AuthGuard, OwnerGuard)
@Controller('publishing')
export class PublishingController {
  constructor(private readonly publishing: PublishingService) {}

  @Get('products')
  products() {
    return this.publishing.listProducts();
  }

  @Get('products/:id/preview')
  preview(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.publishing.preview(Number(id), request.user!.id);
  }

  @Post('products/:id/description/generate')
  generateDescription(@Param('id') id: string) {
    return this.publishing.generateDescription(Number(id));
  }

  @Post('products/:id/model-code/generate')
  generateModelCode(@Param('id') id: string, @Body() body: { categoryId?: number }) {
    return this.publishing.generateModelCode(Number(id), body?.categoryId);
  }

  @Put('products/:id/model-code')
  saveModelCode(@Param('id') id: string, @Body() body: { modelCode?: string }) {
    return this.publishing.saveModelCode(Number(id), body?.modelCode);
  }

  @Put('products/:id/description')
  saveDescription(@Param('id') id: string, @Body() body: { description?: string }) {
    return this.publishing.saveDescription(Number(id), body?.description);
  }

  @Post('products/:id/test-update')
  testUpdate(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.publishing.testUpdate(Number(id), request.user!.id);
  }

  @Post('send')
  send(@Body() body: { variantIds?: number[]; allowIncomplete?: boolean; platforms?: string[] }, @Req() request: AuthenticatedRequest) {
    return this.publishing.send(body.variantIds ?? [], request.user!.id, {
      allowIncomplete: body.allowIncomplete === true,
      platforms: body.platforms as any,
    });
  }

  @Post('send-to-stores')
  sendToStores(@Body() body: { variantIds?: number[]; platforms?: string[]; stores?: Array<{ companyCode: string; barcodePrefix?: string; priceMultiplier?: number }>; allowIncomplete?: boolean }, @Req() request: AuthenticatedRequest) {
    return this.publishing.sendToStores(body.variantIds ?? [], request.user!.id, {
      platforms: body.platforms as any,
      stores: body.stores,
      allowIncomplete: body.allowIncomplete === true,
    });
  }

  @Post('excel-export')
  exportExcel(@Body() body: { variantIds?: number[]; platform?: string }, @Req() request: AuthenticatedRequest) {
    return this.publishing.exportExcel(body.variantIds ?? [], request.user!.id, body.platform as any);
  }

  @Get('history')
  history() {
    return this.publishing.history();
  }
}
