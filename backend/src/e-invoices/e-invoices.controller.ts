import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { OwnerGuard } from '../auth/owner.guard';
import { EInvoicesService } from './e-invoices.service';
import { EInvoiceSettings } from './providers/e-invoice-provider.interface';

@UseGuards(AuthGuard, OwnerGuard)
@Controller('e-invoices')
export class EInvoicesController {
  constructor(private readonly service: EInvoicesService) {}

  @Get('settings')
  getSettings() {
    return this.service.getSettings();
  }

  @Put('settings')
  saveSettings(@Body() body: Partial<EInvoiceSettings>) {
    return this.service.saveSettings(body ?? {});
  }

  @Post('settings/test')
  test() {
    return this.service.testConnection();
  }

  @Get('pending')
  pending(@Query('days') days?: string) {
    return this.service.listPending(days);
  }

  @Get('draft/:sourceType/:sourceId')
  draft(@Param('sourceType') sourceType: string, @Param('sourceId', ParseIntPipe) sourceId: number) {
    return this.service.buildDraft({ sourceType: sourceType === 'WEB_ORDER' ? 'WEB_ORDER' : 'RETAIL_SALE', sourceId });
  }

  @Post('issue')
  issue(@Body() body: Parameters<EInvoicesService['issue']>[0]) {
    return this.service.issue(body ?? {});
  }

  @Get()
  list(@Query('status') status?: string, @Query('limit') limit?: string, @Query('group') group?: string) {
    return this.service.listInvoices({ status, limit, group });
  }

  @Get(':id/pdf')
  pdf(@Param('id', ParseIntPipe) id: number) {
    return this.service.pdf(id);
  }

  @Post('skip')
  skip(@Body() body: Parameters<EInvoicesService['skip']>[0]) {
    return this.service.skip(body ?? {});
  }

  @Post(':id/unskip')
  unskip(@Param('id', ParseIntPipe) id: number) {
    return this.service.unskip(id);
  }

  @Post(':id/retry')
  retry(@Param('id', ParseIntPipe) id: number) {
    return this.service.retry(id);
  }

  /** Faturayı e-Faturam'da iptal et (iade gelen sipariş); e-Fatura iptal edilemez → iade faturası uyarısı */
  @Post(':id/void')
  @UseGuards(OwnerGuard)
  voidInvoice(@Param('id', ParseIntPipe) id: number) {
    return this.service.voidInvoice(id);
  }

  /** Fatura kaydını sil (DB) → bekleyenler listesine düşer; canlı faturada önce portalda iptal edilmiş olmalı */
  @Delete(':id/cancel')
  @UseGuards(OwnerGuard)
  cancel(@Param('id', ParseIntPipe) id: number) {
    return this.service.cancelInvoice(id);
  }
}
