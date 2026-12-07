import { BadRequestException, Injectable } from '@nestjs/common'
import { PrismaService } from '../prisma/prisma.service'
import { Prisma } from '../generated/prisma-client'
import { IntegrationsService } from '../integrations/integrations.service'
import * as fs from 'fs'
import { basename, extname, join } from 'path'
import { randomBytes } from 'crypto'
import { buildDamageReportPdf, DAMAGE_TYPES, videoFrame } from './damage-report'
import { maskWhatsapp, readReturnWhatsapp, ReturnWhatsappSettings, saveReturnWhatsapp, sendReturnReportWhatsapp } from './return-whatsapp'

const RETURN_PROCESS = ['WAITING', 'REJECT_REQUESTED', 'REJECTED', 'ACCEPTED', 'CANCELLED', 'CLOSED']

@Injectable()
export class ReturnsService {
  constructor(private readonly prisma: PrismaService, private readonly integrations: IntegrationsService) {}

  /** Platformlardan (şimdilik Trendyol Erhan + Flora) iade taleplerini hemen çek */
  syncFromPlatforms(days = 30, auto = false) {
    return this.integrations.syncReturnClaims(days, auto)
  }

  private readonly include = {
    items: { include: { stockCard: { select: { imagePath: true } } } },
    returnVideos: { orderBy: { createdAt: 'desc' as const } },
  }

  /**
   * q yoksa: iade durumundaki siparişler + ERP'de iade süreci başlatılmış / videosu olanlar.
   * q varsa: tüm pazaryeri siparişlerinde arama (sipariş no, paket no, müşteri, kargo kodu, barkod, stok kodu, ürün adı).
   */
  async listReturns(page = 1, limit = 50, q = '') {
    const skip = (page - 1) * limit
    const term = q.trim()
    const where = term
      ? {
          OR: [
            { orderNumber: { contains: term, mode: 'insensitive' as const } },
            { externalOrderId: { contains: term, mode: 'insensitive' as const } },
            { customerName: { contains: term, mode: 'insensitive' as const } },
            { cargoTrackingNumber: { contains: term, mode: 'insensitive' as const } },
            { items: { some: { OR: [
              { barcode: { contains: term, mode: 'insensitive' as const } },
              { sku: { contains: term, mode: 'insensitive' as const } },
              { productName: { contains: term, mode: 'insensitive' as const } },
            ] } } },
          ],
        }
      : {
          // Sadece açık iadeler: platformda "talep oluşturuldu" / "bize ulaştı" olanlar
          // + platform talebi olmayan, elle iade sürecine alınmış (ör. n11, videosu çekilen) bekleyenler
          OR: [
            { claimStatus: { in: IntegrationsService.OPEN_CLAIM_LABELS } },
            // Sonuçlanan talepler (Trendyol Onaylanan/Reddedilen/İptal, HB Sonuçlandı): son 90 gün
            {
              OR: [{ claimStatus: { startsWith: 'Sonuçlandı' } }, { claimStatus: { in: ['Onaylanan', 'Reddedilen', 'İptal Edilen'] } }],
              AND: [{ OR: [{ claimDate: null }, { claimDate: { gte: new Date(Date.now() - 90 * 86400000) } }] }],
            },
            // Hasar tutanağı olanlar (kargo itirazı takibi)
            { damageReport: { not: Prisma.DbNull }, updatedAt: { gte: new Date(Date.now() - 90 * 86400000) } },
            { claimId: null, returnStatus: 'WAITING' },
            // Platform iade talebi olmayan iadeler: N11, Trendrum, Pazarama, İdefix (iade servisi yok) +
            // Trendyol/HB'de teslim edilemeyip geri dönen veya durumu iade olan siparişler. Talebi olan (claimId) hariç: çift olmasın
            {
              claimId: null,
              returnStatus: null,
              updatedAt: { gte: new Date(Date.now() - 45 * 86400000) },
              OR: [{ orderDate: null }, { orderDate: { gte: new Date(Date.now() - 90 * 86400000) } }],
              AND: [{ OR: ['return', 'iade', 'claim', 'undeliver', 'refund', 'teslim edilemedi'].map((k) => ({ status: { contains: k, mode: 'insensitive' as const } })) }],
            },
          ],
        }
    const [items, total] = await Promise.all([
      this.prisma.marketplaceOrder.findMany({
        where,
        include: this.include,
        orderBy: term ? { orderDate: 'desc' } : [{ claimDate: { sort: 'desc', nulls: 'last' } }, { updatedAt: 'desc' }],
        skip,
        take: term ? Math.min(limit, 50) : Math.min(limit, 1000),
      }),
      this.prisma.marketplaceOrder.count({ where }),
    ])
    await this.fillItemImages(items)
    return { items, total, page, limit }
  }

  /** İade kayıtlarında görsel gelmez: barkod / stok kodundan Trendyol ürün görseli veya ERP ürün görseli */
  private async fillItemImages(orders: Array<{ items: Array<{ barcode: string | null; sku: string | null; productImageUrl: string | null; stockCard?: { imagePath: string | null } | null }> }>) {
    const missing = orders.flatMap((o) => o.items).filter((i) => !i.productImageUrl && !i.stockCard?.imagePath)
    const codes = Array.from(new Set(missing.flatMap((i) => [i.barcode, i.sku]).filter((x): x is string => !!x)))
    if (!codes.length) return
    const rows = await this.prisma.$queryRaw<Array<{ code: string; url: string }>>`
      SELECT DISTINCT ON (code) code, url FROM (
        SELECT v.barcode AS code, img->>'url' AS url FROM trendyol_product_variants v,
          jsonb_array_elements(CASE WHEN jsonb_typeof(v.images) = 'array' THEN v.images ELSE '[]'::jsonb END) AS img
        WHERE v.barcode = ANY(${codes}) AND img->>'url' IS NOT NULL AND img->>'url' <> ''
        UNION ALL
        SELECT v.supplier_stock_code AS code, img->>'url' AS url FROM trendyol_product_variants v,
          jsonb_array_elements(CASE WHEN jsonb_typeof(v.images) = 'array' THEN v.images ELSE '[]'::jsonb END) AS img
        WHERE v.supplier_stock_code = ANY(${codes}) AND img->>'url' IS NOT NULL AND img->>'url' <> ''
        UNION ALL
        SELECT p.barcode AS code, u AS url FROM products p,
          jsonb_array_elements_text(CASE WHEN jsonb_typeof(p.image_urls) = 'array' THEN p.image_urls ELSE '[]'::jsonb END) AS u
        WHERE p.barcode = ANY(${codes}) AND u <> ''
        UNION ALL
        SELECT p.model_code AS code, u AS url FROM products p,
          jsonb_array_elements_text(CASE WHEN jsonb_typeof(p.image_urls) = 'array' THEN p.image_urls ELSE '[]'::jsonb END) AS u
        WHERE p.model_code = ANY(${codes}) AND u <> ''
      ) x
    `.catch(() => [] as Array<{ code: string; url: string }>)
    const map = new Map(rows.map((r) => [r.code, r.url]))
    for (const i of missing) {
      const url = (i.barcode && map.get(i.barcode)) || (i.sku && map.get(i.sku)) || null
      if (url) i.productImageUrl = url
    }
  }

  async getReturn(id: number) {
    return this.prisma.marketplaceOrder.findUniqueOrThrow({ where: { id }, include: this.include })
  }

  /** İade süreci durumu (null = süreçten çıkar) */
  async setReturnStatus(id: number, status: string | null) {
    if (status !== null && !RETURN_PROCESS.includes(status)) throw new BadRequestException('Geçersiz iade durumu.')
    await this.prisma.marketplaceOrder.update({
      where: { id },
      data: { returnStatus: status, returnUpdatedAt: new Date() },
    })
    return this.getReturn(id)
  }

  async updateReturnNote(id: number, note: string) {
    return this.prisma.marketplaceOrder.update({
      where: { id },
      data: { returnNote: note },
    })
  }

  async addVideo(orderId: number, file: Express.Multer.File, note?: string) {
    if (!file) throw new BadRequestException('Dosya seçilmedi.')
    // Video eklenen sipariş iade sürecine alınır (listeden kaybolmasın)
    await this.prisma.marketplaceOrder.updateMany({
      where: { id: orderId, returnStatus: null },
      data: { returnStatus: 'WAITING', returnUpdatedAt: new Date() },
    })
    return this.prisma.returnVideo.create({
      data: {
        orderId,
        filename: file.filename,
        originalName: file.originalname,
        mimeType: file.mimetype,
        sizeByte: file.size,
        note: note ?? null,
      },
    })
  }

  async deleteVideo(videoId: number) {
    const video = await this.prisma.returnVideo.findUniqueOrThrow({ where: { id: videoId } })
    const filePath = join(process.cwd(), 'uploads', 'return-videos', video.filename)
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath)
    await this.prisma.returnVideo.delete({ where: { id: videoId } })
    return { deleted: true }
  }

  getVideoPath(filename: string) {
    // Yol geçişini engelle (../)
    return join(process.cwd(), 'uploads', 'return-videos', basename(filename))
  }

  async videoOriginalName(filename: string) {
    const v = await this.prisma.returnVideo.findFirst({ where: { filename: basename(filename) }, include: { order: { select: { platform: true, orderNumber: true } } } })
    if (!v) return basename(filename)
    const ext = extname(v.filename)
    return `iade-${v.order.platform}-${v.order.orderNumber}-${v.id}${ext}`
  }

  // ───────────── Red talebi / onay (Trendyol API) ─────────────

  private storeOf(o: { externalOrderId: string; platform: string }): 'ERHAN' | 'FLORA' {
    return o.externalOrderId.startsWith('FLORA_') || o.platform.includes('FLORA') ? 'FLORA' : 'ERHAN'
  }

  /** Trendyol talebindeki kalemler: id + durum */
  private claimItems(payload: unknown): Array<{ id: string; status: string; name: string }> {
    const lines = Array.isArray((payload as any)?.items) ? (payload as any).items as Array<Record<string, any>> : []
    return lines.flatMap((l) => (Array.isArray(l.claimItems) ? l.claimItems : []).map((ci: Record<string, any>) => ({
      id: String(ci.id ?? ''),
      status: String(ci.claimItemStatus?.name ?? ''),
      name: String(l.orderLine?.productName ?? ''),
    }))).filter((x: { id: string }) => x.id)
  }

  private async trendyolOrder(id: number) {
    const o = await this.prisma.marketplaceOrder.findUniqueOrThrow({ where: { id }, include: { returnVideos: true } })
    if (!o.platform.startsWith('TRENDYOL')) throw new BadRequestException('Bu işlem ERP\'den sadece Trendyol iadelerinde yapılabilir. Diğer platformlarda satıcı panelini kullanın.')
    if (!o.claimId) throw new BadRequestException('Bu siparişin Trendyol iade talebi yok. Önce "İadeleri Çek".')
    return o
  }

  async claimIssueReasons(id: number) {
    const o = await this.trendyolOrder(id)
    const adapter = await this.integrations.trendyolClaimAdapter(this.storeOf(o))
    return adapter.fetchClaimIssueReasons()
  }

  /** Trendyol red talebi: seçilen video/fotoğraflar (+ hasar tutanağı) ile */
  async rejectClaim(id: number, body: { reasonId: number; description: string; videoIds?: number[]; includeReport?: boolean }) {
    const o = await this.trendyolOrder(id)
    if (!body?.reasonId) throw new BadRequestException('Red sebebi seçin.')
    if (!body.description?.trim()) throw new BadRequestException('Açıklama yazın.')
    const items = this.claimItems(o.claimPayload).filter((i) => i.status === 'WaitingInAction')
    if (!items.length) throw new BadRequestException('Red talebi sadece "Aksiyon Bekleyen" iadelerde oluşturulabilir. Önce "İadeleri Çek" ile durumu güncelleyin.')
    const files: Array<{ data: Buffer; name: string; mime: string }> = []
    for (const v of o.returnVideos.filter((v) => (body.videoIds ?? []).includes(v.id))) {
      const p = this.getVideoPath(v.filename)
      if (fs.existsSync(p)) files.push({ data: fs.readFileSync(p), name: v.originalName || v.filename, mime: v.mimeType || 'application/octet-stream' })
    }
    const report = o.damageReport as { file?: string } | null
    if (body.includeReport && report?.file) {
      const p = this.reportPath(report.file)
      if (fs.existsSync(p)) files.push({ data: fs.readFileSync(p), name: report.file, mime: 'application/pdf' })
    }
    const adapter = await this.integrations.trendyolClaimAdapter(this.storeOf(o))
    await adapter.createClaimIssue(o.claimId!, { reasonId: Number(body.reasonId), claimItemIds: items.map((i) => i.id), description: body.description.trim(), files })
    await this.prisma.marketplaceOrder.update({
      where: { id },
      data: {
        returnStatus: 'REJECT_REQUESTED', returnUpdatedAt: new Date(), claimStatus: 'İhtilaflı',
        returnNote: [o.returnNote, `Red talebi Trendyol'a gönderildi (${new Date().toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' })}): ${body.description.trim()}`].filter(Boolean).join('\n'),
      },
    })
    return this.getReturn(id)
  }

  async approveClaim(id: number) {
    const o = await this.trendyolOrder(id)
    const items = this.claimItems(o.claimPayload).filter((i) => i.status === 'WaitingInAction')
    if (!items.length) throw new BadRequestException('Onaylanacak "Aksiyon Bekleyen" kalem yok. Önce "İadeleri Çek".')
    const adapter = await this.integrations.trendyolClaimAdapter(this.storeOf(o))
    await adapter.approveClaimItems(o.claimId!, items.map((i) => i.id))
    await this.prisma.marketplaceOrder.update({ where: { id }, data: { returnStatus: 'ACCEPTED', returnUpdatedAt: new Date(), claimStatus: 'Onaylanan' } })
    return this.getReturn(id)
  }

  // ───────────── Kargo hasar tutanağı + WhatsApp ─────────────

  reportPath(file: string) {
    return join(process.cwd(), 'uploads', 'return-reports', basename(file))
  }

  async whatsappSettings() {
    return maskWhatsapp(await readReturnWhatsapp(this.prisma))
  }

  saveWhatsappSettings(body: Partial<ReturnWhatsappSettings>) {
    return saveReturnWhatsapp(this.prisma, body)
  }

  private publicReportUrl(token: string) {
    const base = (process.env.BACKEND_PUBLIC_URL || 'https://api.erhanflowers.com').replace(/\/+$/, '')
    return `${base}/public/return-reports/${token}`
  }

  async reportByToken(token: string) {
    if (!/^[a-f0-9]{32}$/.test(token)) return null
    const o = await this.prisma.marketplaceOrder.findFirst({ where: { damageReport: { path: ['token'], equals: token } }, select: { damageReport: true } })
    const file = (o?.damageReport as { file?: string } | null)?.file
    return file ? this.reportPath(file) : null
  }

  async createDamageReport(id: number, body: { type: string; cargoCompany?: string; description?: string; receivedAt?: string; videoIds?: number[]; send?: boolean }) {
    if (!DAMAGE_TYPES[body?.type]) throw new BadRequestException('Hasar türü seçin.')
    const o = await this.prisma.marketplaceOrder.findUniqueOrThrow({ where: { id }, include: { items: true, returnVideos: { orderBy: { createdAt: 'asc' } } } })
    const dir = join(process.cwd(), 'uploads', 'return-reports')
    fs.mkdirSync(dir, { recursive: true })
    // Görseller: seçilen fotoğraflar + videolardan birer kare
    const chosen = o.returnVideos.filter((v) => !body.videoIds?.length || body.videoIds.includes(v.id))
    const images: string[] = []
    const temps: string[] = []
    for (const v of chosen) {
      if (images.length >= 4) break
      const p = this.getVideoPath(v.filename)
      if (!fs.existsSync(p)) continue
      const isImage = /^image\/(jpe?g|png)/i.test(v.mimeType ?? '') || /\.(jpe?g|png)$/i.test(v.filename)
      if (isImage) { images.push(p); continue }
      if (/^video\//i.test(v.mimeType ?? '') || /\.(mp4|mov|webm|3gp|mkv)$/i.test(v.filename)) {
        const out = join(dir, `frame-${v.id}-${Date.now()}.jpg`)
        const f = await videoFrame(p, out)
        if (f) { images.push(f); temps.push(f) }
      }
    }
    const store = this.storeOf(o)
    const base = o.platform.replace('_FLORA', '')
    const platformName = ({ TRENDYOL: 'Trendyol', HEPSIBURADA: 'Hepsiburada', N11: 'n11', TRENDRUM: 'Trendrum', PAZARAMA: 'Pazarama', IDEFIX: 'İdefix', AMAZON: 'Amazon' } as Record<string, string>)[base] ?? base
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '')
    const reportNo = `TUT-${day}-${o.id}`
    const file = `hasar-tutanagi-${o.orderNumber.replace(/[^\w-]/g, '')}-${Date.now()}.pdf`
    const received = body.receivedAt ? new Date(body.receivedAt) : new Date()
    const cargoCompany = (body.cargoCompany ?? '').trim() || o.cargoProvider || String((o.claimPayload as any)?.cargoProviderName ?? '') || ''
    await buildDamageReportPdf({
      reportNo, store, platform: `${platformName}${store === 'FLORA' ? ' (Flora)' : ''}`,
      orderNumber: o.orderNumber, claimId: o.claimId, customerName: o.customerName,
      cargoCompany, trackingNumber: o.cargoTrackingNumber,
      receivedAt: Number.isNaN(received.getTime()) ? new Date() : received,
      type: body.type, description: body.description,
      items: o.items.map((i) => ({ name: i.productName ?? 'Ürün', qty: Number(i.quantity ?? 1), barcode: i.barcode })),
      images, hasVideo: o.returnVideos.some((v) => /^video\//i.test(v.mimeType ?? '')),
    }, join(dir, file))
    for (const t of temps) fs.promises.unlink(t).catch(() => undefined)

    const token = randomBytes(16).toString('hex')
    const report: Record<string, unknown> = {
      reportNo, type: body.type, typeLabel: DAMAGE_TYPES[body.type].label, cargoCompany, description: body.description ?? '',
      receivedAt: received.toISOString(), file, token, createdAt: new Date().toISOString(),
    }
    // Eski tutanak dosyası silinir (tek güncel tutanak)
    const old = (o.damageReport as { file?: string } | null)?.file
    if (old) fs.promises.unlink(this.reportPath(old)).catch(() => undefined)
    await this.prisma.marketplaceOrder.update({
      where: { id },
      data: { damageReport: report as Prisma.InputJsonValue, ...(o.returnStatus ? {} : { returnStatus: 'WAITING', returnUpdatedAt: new Date() }) },
    })
    const settings = await readReturnWhatsapp(this.prisma)
    if (body.send !== false && settings.autoSend && settings.provider !== 'OFF') await this.sendReportWhatsapp(id)
    return this.getReturn(id)
  }

  async sendReportWhatsapp(id: number) {
    const o = await this.prisma.marketplaceOrder.findUniqueOrThrow({ where: { id } })
    const report = o.damageReport as Record<string, any> | null
    if (!report?.file) throw new BadRequestException('Önce hasar tutanağı oluşturun.')
    const settings = await readReturnWhatsapp(this.prisma)
    const caption = `Kargo hasar tutanağı ${report.reportNo}\nSipariş: ${o.orderNumber} (${o.platform.replace('_FLORA', '')})\nKargo: ${report.cargoCompany || '-'} · Takip: ${o.cargoTrackingNumber || '-'}\nTespit: ${report.typeLabel}${report.description ? `\nNot: ${report.description}` : ''}`
    let result: { ok: boolean; message: string }
    try {
      result = await sendReturnReportWhatsapp(settings, { pdfPath: this.reportPath(report.file), filename: report.file, caption, publicUrl: this.publicReportUrl(report.token) })
    } catch (e) {
      result = { ok: false, message: e instanceof Error ? e.message : 'WhatsApp gönderilemedi' }
    }
    await this.prisma.marketplaceOrder.update({
      where: { id },
      data: { damageReport: { ...report, whatsapp: { ...result, at: new Date().toISOString(), to: settings.to } } as Prisma.InputJsonValue },
    })
    return { ...result, order: await this.getReturn(id) }
  }
}
