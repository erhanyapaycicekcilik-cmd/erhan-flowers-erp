import { Body, Controller, Get, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { OwnerGuard } from '../auth/owner.guard';
import { HepsiburadaMatchService } from './hepsiburada-match.service';

@UseGuards(AuthGuard, OwnerGuard)
@Controller('hepsiburada-match')
export class HepsiburadaMatchController {
  constructor(private readonly match: HepsiburadaMatchService) {}

  @Get('compare')
  compare(@Query('store') store?: string) {
    return this.match.compare(store);
  }

  @Get('status')
  status() {
    return this.match.status();
  }

  @Post('prices')
  prices(@Body() body: { store?: string; keys?: string[] }) {
    return this.match.applyPrices(body?.store, body?.keys ?? []);
  }

  @Post('stocks')
  stocks(@Body() body: { store?: string; keys?: string[] }) {
    return this.match.applyStocks(body?.store, body?.keys ?? []);
  }

  @Post('open')
  open(@Body() body: { store?: string; variantIds?: number[] }, @Req() request: Request & { user?: { id: number } }) {
    return this.match.openMissing(body?.store, body?.variantIds ?? [], request.user!.id);
  }

  @Post('undo-prices')
  undo() {
    return this.match.undoPrices();
  }
}
