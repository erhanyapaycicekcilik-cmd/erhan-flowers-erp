import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, Req, Res, UseGuards } from '@nestjs/common'
import { Request, Response } from 'express'
import { AuthGuard } from '../auth/auth.guard'
import { OwnerGuard } from '../auth/owner.guard'
import { CargoService } from './cargo.service'

type AuthenticatedRequest = Request & { user?: { id: number; name: string; email: string; role: string } }

@UseGuards(AuthGuard)
@Controller('cargo')
export class CargoController {
  constructor(private readonly cargo: CargoService) {}

  @Get('surat/settings')
  getSettings() {
    return this.cargo.getSettings()
  }

  @UseGuards(OwnerGuard)
  @Post('surat/settings')
  saveSettings(@Body() body: Record<string, unknown>) {
    return this.cargo.saveSettings(body ?? {})
  }

  @UseGuards(OwnerGuard)
  @Post('surat/test')
  test() {
    return this.cargo.testConnection()
  }

  /** {sourceType: RETAIL_SALE|WEB_ORDER, sourceId, desi?, kg?, pieces?, cargoType?, name?, phone?, address?, city?, district?, force?} */
  @Post('surat/shipments')
  create(@Body() body: Record<string, unknown>, @Req() req: AuthenticatedRequest) {
    return this.cargo.createShipment(body ?? {}, req.user!.id)
  }

  @Post('surat/track')
  track(@Body('id') id?: number) {
    return this.cargo.trackAll(id ? Number(id) : undefined)
  }

  /** keys=retail-12,web-5 → { "retail-12": gönderi } */
  @Get('shipments/by-keys')
  byKeys(@Query('keys') keys: string) {
    return this.cargo.listForKeys(keys)
  }

  /** A5 Sürat çıktısı verisi: ids=1,2,3 */
  @Get('shipments/print')
  print(@Query('ids') ids: string) {
    return this.cargo.printData(String(ids ?? '').split(',').map((x) => Number(x.trim())))
  }

  @Get('shipments')
  list(@Query('status') status?: string, @Query('limit') limit?: string) {
    return this.cargo.list({ status: status || undefined, limit: limit ? Number(limit) : undefined })
  }

  /** Barkod etiketi: PDF ise PDF, ZPL/EPL ise termal yazıcı dosyası */
  @Get('shipments/:id/label')
  async label(@Param('id', ParseIntPipe) id: number, @Res() res: Response) {
    const l = await this.cargo.label(id)
    res.setHeader('Content-Type', l.contentType)
    res.setHeader('Content-Disposition', `inline; filename="${l.filename}"`)
    res.send(l.data)
  }

  @Post('shipments/:id/cancel')
  cancel(@Param('id', ParseIntPipe) id: number) {
    return this.cargo.cancelLocal(id)
  }
}
