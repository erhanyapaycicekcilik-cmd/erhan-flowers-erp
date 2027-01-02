import { Body, Controller, Get, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { OwnerGuard } from '../auth/owner.guard';
import { PlatformMatchService } from './platform-match.service';

@UseGuards(AuthGuard, OwnerGuard)
@Controller('platform-match')
export class PlatformMatchController {
  constructor(private readonly match: PlatformMatchService) {}

  @Get('compare')
  compare(@Query('platform') platform: string, @Query('store') store?: string) {
    return this.match.compare(platform, store);
  }

  @Get('status')
  status() {
    return this.match.status();
  }

  @Post('prices')
  prices(@Body() body: { platform: string; store?: string; keys?: string[] }) {
    return this.match.applyPrices(body?.platform, body?.store, body?.keys ?? []);
  }

  @Post('prices-all')
  pricesAll(@Body() body: { store?: string }) {
    return this.match.applyAllPrices(body?.store);
  }

  @Post('everything')
  everything(@Req() request: Request & { user?: { id: number } }) {
    return this.match.applyEverything(request.user!.id);
  }

  @Post('stop')
  stop() {
    return this.match.stop();
  }

  @Post('auto')
  auto(@Body() body: { enabled: boolean }) {
    return this.match.setAuto(body?.enabled === true);
  }

  @Post('stocks')
  stocks(@Body() body: { platform: string; store?: string; keys?: string[] }) {
    return this.match.applyStocks(body?.platform, body?.store, body?.keys ?? []);
  }

  @Post('open')
  open(@Body() body: { platform: string; store?: string; variantIds?: number[] }, @Req() request: Request & { user?: { id: number } }) {
    return this.match.openMissing(body?.platform, body?.store, body?.variantIds ?? [], request.user!.id);
  }

  @Post('undo-prices')
  undo(@Body() body: { platform: string; store?: string }) {
    return this.match.undoPrices(body?.platform, body?.store);
  }
}
