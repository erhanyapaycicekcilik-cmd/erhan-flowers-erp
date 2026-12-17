import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Res, UseGuards, UseInterceptors, UploadedFile } from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import { diskStorage } from 'multer'
import { extname, join } from 'path'
import * as fs from 'fs'
import { Response } from 'express'
import { AuthGuard } from '../auth/auth.guard'
import { ReturnsService } from './returns.service'

@UseGuards(AuthGuard)
@Controller('returns')
export class ReturnsController {
  constructor(private readonly svc: ReturnsService) {}

  @Get()
  list(@Query('page') page = '1', @Query('limit') limit = '50', @Query('q') q = '') {
    return this.svc.listReturns(Number(page) || 1, Number(limit) || 50, q ?? '')
  }

  /** Platformlardan iadeleri çek (Trendyol Erhan + Flora) */
  @Post('sync')
  sync(@Query('days') days?: string, @Query('auto') auto?: string) {
    return this.svc.syncFromPlatforms(Number(days) || 30, auto === '1')
  }

  /** Hasar tutanağı WhatsApp ayarları — personel de açabilir (anahtarlar GET'te maskeli döner) */
  @Get('whatsapp-settings')
  whatsappSettings() {
    return this.svc.whatsappSettings()
  }

  @Post('whatsapp-settings')
  saveWhatsappSettings(@Body() body: Record<string, unknown>) {
    return this.svc.saveWhatsappSettings(body)
  }

  /** Sipariş hazırlanırken çekilen kanıt fotoğraf/videoları: ?orderId= (iade siparişi) veya ?q= (arama) */
  @Get('preparation-proof')
  preparationProof(@Query('orderId') orderId?: string, @Query('q') q?: string) {
    return this.svc.preparationProof({ orderId: orderId ? Number(orderId) : undefined, q })
  }

  @Get('reports/:file')
  async downloadReport(@Param('file') file: string, @Res() res: Response) {
    const p = this.svc.reportPath(file)
    if (!fs.existsSync(p)) return res.status(404).json({ error: 'Not found' })
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `inline; filename="${file.replace(/[^\w.-]/g, '')}"`)
    return res.sendFile(p)
  }

  @Get(':id/claim-issue-reasons')
  reasons(@Param('id') id: string) {
    return this.svc.claimIssueReasons(Number(id))
  }

  /** Trendyol red talebi (Aksiyon Bekleyen) */
  @Post(':id/reject')
  reject(@Param('id') id: string, @Body() body: { reasonId: number; description: string; videoIds?: number[]; includeReport?: boolean }) {
    return this.svc.rejectClaim(Number(id), body)
  }

  @Post(':id/approve')
  approve(@Param('id') id: string) {
    return this.svc.approveClaim(Number(id))
  }

  /** Kargo hasar tutanağı (PDF) + otomatik WhatsApp */
  @Post(':id/damage-report')
  damageReport(@Param('id') id: string, @Body() body: { type: string; cargoCompany?: string; description?: string; receivedAt?: string; videoIds?: number[]; send?: boolean }) {
    return this.svc.createDamageReport(Number(id), body)
  }

  @Post(':id/damage-report/email')
  sendReportEmail(@Param('id') id: string) {
    return this.svc.sendReportEmail(Number(id))
  }

  @Get(':id/damage-report/whatsapp-link')
  reportWhatsappLink(@Param('id') id: string) {
    return this.svc.reportWhatsappLink(Number(id))
  }

  @Post(':id/damage-report/whatsapp')
  sendReport(@Param('id') id: string) {
    return this.svc.sendReportWhatsapp(Number(id))
  }

  @Get(':id')
  getOne(@Param('id') id: string) {
    return this.svc.getReturn(Number(id))
  }

  @Patch(':id/return-status')
  setStatus(@Param('id') id: string, @Body() body: { status: string | null }) {
    return this.svc.setReturnStatus(Number(id), body?.status ?? null)
  }

  @Patch(':id/note')
  updateNote(@Param('id') id: string, @Body() body: { note: string }) {
    return this.svc.updateReturnNote(Number(id), body.note ?? '')
  }

  @Post(':id/videos')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: (_req, _file, cb) => {
          const dest = join(process.cwd(), 'uploads', 'return-videos')
          fs.mkdirSync(dest, { recursive: true })
          cb(null, dest)
        },
        filename: (_req, file, cb) => {
          cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${extname(file.originalname)}`)
        },
      }),
      limits: { fileSize: 500 * 1024 * 1024 },
    }),
  )
  uploadVideo(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
    @Query('note') note?: string,
  ) {
    return this.svc.addVideo(Number(id), file, note)
  }

  @Delete('videos/:videoId')
  deleteVideo(@Param('videoId') videoId: string) {
    return this.svc.deleteVideo(Number(videoId))
  }

  @Get('videos/:filename/stream')
  async streamVideo(@Param('filename') filename: string, @Query('download') download: string | undefined, @Res() res: Response) {
    const filePath = this.svc.getVideoPath(filename)
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Not found' })
      return
    }
    // ?download=1 → platforma yüklemek için anlaşılır adla indir
    if (download) return res.download(filePath, await this.svc.videoOriginalName(filename))
    res.sendFile(filePath)
  }
}

/** WhatsApp'taki tutanak bağlantısı (oturumsuz, 32 haneli rastgele anahtar) */
@Controller('public/return-reports')
export class PublicReturnReportsController {
  constructor(private readonly svc: ReturnsService) {}

  @Get(':token/media/:videoId')
  async media(@Param('token') token: string, @Param('videoId') videoId: string, @Res() res: Response) {
    const m = await this.svc.reportMediaByToken(token, Number(videoId))
    if (!m || !fs.existsSync(m.path)) return res.status(404).json({ error: 'Not found' })
    res.setHeader('Content-Type', m.mime)
    res.setHeader('Content-Disposition', `inline; filename="${m.name.replace(/[^\w.-]/g, '_')}"`)
    return res.sendFile(m.path)
  }

  @Get(':token')
  async get(@Param('token') token: string, @Res() res: Response) {
    const p = await this.svc.reportByToken(token)
    if (!p || !fs.existsSync(p)) return res.status(404).json({ error: 'Not found' })
    res.setHeader('Content-Type', 'application/pdf')
    return res.sendFile(p)
  }
}
