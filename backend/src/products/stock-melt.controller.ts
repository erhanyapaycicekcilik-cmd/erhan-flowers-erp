import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { OwnerGuard } from '../auth/owner.guard';
import { StockMeltService } from './stock-melt.service';

// Salt okunur: fiyat/stok değiştirmez, pazaryerine bir şey göndermez.
@UseGuards(AuthGuard, OwnerGuard)
@Controller('stock-melt')
export class StockMeltController {
  constructor(private readonly stockMelt: StockMeltService) {}

  @Get('products')
  products(@Query() query: Record<string, string>) {
    return this.stockMelt.products(query ?? {});
  }

  @Get('cards')
  cards(@Query() query: Record<string, string>) {
    return this.stockMelt.cards(query ?? {});
  }
}
