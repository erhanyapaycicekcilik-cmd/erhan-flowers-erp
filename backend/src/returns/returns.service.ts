import { BadRequestException, Injectable } from '@nestjs/common'
import { PrismaService } from '../prisma/prisma.service'
import { Prisma } from '../generated/prisma-client'
import { IntegrationsService } from '../integrations/integrations.service'
import { MailService } from '../mail/mail.service'
import * as fs from 'fs'
import { basename, extname, join } from 'path'
import { randomBytes } from 'crypto'
import { buildDamageReportPdf, DAMAGE_TYPES, videoFrame } from './damage-report'
import { maskWhatsapp, readReturnWhatsapp, ReturnWhatsappSettings, saveReturnWhatsapp, sendReturnReportWhatsapp } from './return-whatsapp'

type SaleItemRow = { name: string; barcode: string | null; qty: number; price: number; image: string | null }

const RETURN_PROCESS = ['WAITING', 'REJECT_REQUESTED', 'REJECTED', 'ACCEPTED', 'CANCELLED', 'CLOSED']

@Injectable()
export class ReturnsService {
  constructor(private readonly prisma: PrismaService, private readonly integrations: IntegrationsService, private readonly mail: MailService) {}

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
    await this.fillFromSales(items)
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
    const o = await this.prisma.marketplaceOrder.findUniqueOrThrow({ where: { id }, include: this.include })
    await this.fillFromSales([o])
    await this.fillItemImages([o])
    return o
  }

  /** Sipariş için ERP'deki eşleşme anahtarları (platform sipariş no / paket no; Flora öneki ve CLAIM_ kayıtları ayıklanır) */
  private orderKeys(o: { orderNumber: string; externalOrderId: string }) {
    const ext = o.externalOrderId.replace(/^FLORA_/, '')
    return Array.from(new Set([o.orderNumber, ext.startsWith('CLAIM_') ? '' : ext, `FLORA_${o.orderNumber}`].filter(Boolean)))
  }

  /** Satış kaydındaki kalemler (ad, barkod, adet, fiyat, görsel) — anahtar → kalemler */
  private async saleItemsByKeys(keys: string[]) {
    if (!keys.length) return new Map<string, SaleItemRow[]>()
    const rows = await this.prisma.$queryRaw<Array<SaleItemRow & { keys: string[] }>>`
      SELECT ARRAY[rs.platform_order_number, rs.external_order_id, rs.sale_number] AS keys,
             rsi.product_name_snapshot AS name, rsi.barcode, rsi.quantity::float AS qty, rsi.unit_price::float AS price,
             COALESCE(NULLIF(rsi.external_image_url, ''), NULLIF(sc.image_path, ''),
               (SELECT img->>'url' FROM trendyol_product_variants v,
                  jsonb_array_elements(CASE WHEN jsonb_typeof(v.images) = 'array' THEN v.images ELSE '[]'::jsonb END) img
                WHERE v.id = rsi.variant_id AND COALESCE(img->>'url', '') <> '' LIMIT 1)) AS image
      FROM retail_sales rs
      JOIN retail_sale_items rsi ON rsi.sale_id = rs.id
      LEFT JOIN stock_cards sc ON sc.id = rsi.stock_card_id
      WHERE rs.platform_order_number = ANY(${keys}) OR rs.external_order_id = ANY(${keys})
    `.catch(() => [] as Array<SaleItemRow & { keys: string[] }>)
    const map = new Map<string, SaleItemRow[]>()
    for (const r of rows) for (const k of r.keys) if (k) map.set(k, [...(map.get(k) ?? []), r])
    return map
  }

  /**
   * İade kaydında ürün adı/görseli yoksa (ör. HB talebi "Hepsiburada ürünü", ₺0) satıştaki kalemle doldur:
   * önce aynı siparişin pazaryeri kaydı, yoksa ERP satış kaydı (personel ekranı).
   */
  private async fillFromSales(orders: Array<{ id: number; orderNumber: string; externalOrderId: string; platform: string; totalAmount: unknown; items: Array<Record<string, any>> }>) {
    const weak = (i: Record<string, any>) => !i.productImageUrl || !i.barcode || /ürünü$/i.test(String(i.productName ?? '')) || Number(i.unitPrice ?? 0) === 0
    const need = orders.filter((o) => !o.items.length || o.items.some(weak))
    if (!need.length) return
    // 1) Aynı siparişin asıl pazaryeri kaydı (iade talebi ayrı kayıt açtıysa)
    const nums = Array.from(new Set(need.map((o) => o.orderNumber)))
    const originals = await this.prisma.marketplaceOrder.findMany({
      where: { orderNumber: { in: nums }, NOT: { externalOrderId: { contains: 'CLAIM_' } } },
      include: { items: true },
    })
    const sales = await this.saleItemsByKeys(Array.from(new Set(need.flatMap((o) => this.orderKeys(o)))))
    for (const o of need) {
      const orig = originals.find((x) => x.id !== o.id && x.orderNumber === o.orderNumber && x.platform === o.platform && x.items.length)
      const saleItems = this.orderKeys(o).map((k) => sales.get(k)).find((x) => x?.length) ?? []
      const src: Array<{ name: string; barcode: string | null; qty: number; price: number; image: string | null }> = orig
        ? orig.items.map((i) => ({ name: i.productName ?? '', barcode: i.barcode, qty: Number(i.quantity ?? 1), price: Number(i.unitPrice ?? 0), image: i.productImageUrl }))
        : saleItems.map((i) => ({ name: i.name, barcode: i.barcode, qty: i.qty, price: i.price, image: i.image }))
      if (!src.length) continue
      if (!o.items.length) {
        o.items = src.map((x, idx) => ({ id: -(o.id * 100 + idx), productName: x.name, barcode: x.barcode, sku: null, quantity: x.qty, unitPrice: x.price, productImageUrl: x.image, stockCard: null }))
      } else {
        o.items.forEach((it, idx) => {
          const m = src.find((x) => it.barcode && x.barcode === it.barcode) ?? (src.length === o.items.length ? src[idx] : src.length === 1 ? src[0] : null)
          if (!m) return
          if (/ürünü$/i.test(String(it.productName ?? '')) || !it.productName) it.productName = m.name
          if (!it.barcode) it.barcode = m.barcode
          if (!it.productImageUrl && m.image) it.productImageUrl = m.image
          if (!Number(it.unitPrice ?? 0) && m.price) { it.unitPrice = m.price; it.totalPrice = m.price * Number(it.quantity ?? 1) }
        })
      }
      if (!Number(o.totalAmount ?? 0)) o.totalAmount = src.reduce((sum, x) => sum + x.price * x.qty, 0) as never
    }
  }

  /**
   * Sipariş hazırlanırken personel ekranında çekilen kanıt fotoğraf/videoları (ürün doğru gitti mi?).
   * orderId verilirse o siparişin satış kaydı; q verilirse sipariş no / müşteri / barkod / ürün adı araması.
   */
  async preparationProof(params: { orderId?: number; q?: string }) {
    let keys: string[] = []
    if (params.orderId) {
      const o = await this.prisma.marketplaceOrder.findUniqueOrThrow({ where: { id: params.orderId }, select: { orderNumber: true, externalOrderId: true } })
      keys = this.orderKeys(o)
    }
    const term = (params.q ?? '').trim()
    if (!keys.length && term.length < 2) return []
    const like = `%${term}%`
    const where = keys.length
      ? Prisma.sql`(rs.platform_order_number = ANY(${keys}) OR rs.external_order_id = ANY(${keys}))`
      : Prisma.sql`(rs.sale_number ILIKE ${like} OR rs.platform_order_number ILIKE ${like} OR rs.external_order_id ILIKE ${like} OR rc.display_name ILIKE ${like}
          OR EXISTS (SELECT 1 FROM retail_sale_items i WHERE i.sale_id = rs.id AND (i.barcode ILIKE ${like} OR i.product_name_snapshot ILIKE ${like})))
          AND EXISTS (SELECT 1 FROM retail_sale_proof_photos p WHERE p.sale_id = rs.id)`
    const sales = await this.prisma.$queryRaw<Array<{ id: number; saleNumber: string; platformOrderNumber: string | null; channel: string; customerName: string | null; createdAt: Date; status: string }>>`
      SELECT rs.id, rs.sale_number AS "saleNumber", rs.platform_order_number AS "platformOrderNumber", rs.channel::text AS channel,
             rc.display_name AS "customerName", rs.created_at AS "createdAt", rs.status::text AS status
      FROM retail_sales rs
      LEFT JOIN retail_customers rc ON rc.id = rs.customer_id
      WHERE ${where}
      ORDER BY rs.created_at DESC
      LIMIT 20
    `
    if (!sales.length) return []
    const ids = sales.map((x) => x.id)
    const [photos, items] = await Promise.all([
      this.prisma.$queryRaw<Array<{ id: number; saleId: number; imagePath: string; thumbnailPath: string | null; photoType: string; takenAt: Date; expiresAt: Date }>>`
        SELECT id, sale_id AS "saleId", image_path AS "imagePath", thumbnail_path AS "thumbnailPath", photo_type AS "photoType", taken_at AS "takenAt", expires_at AS "expiresAt"
        FROM retail_sale_proof_photos WHERE sale_id = ANY(${ids}) ORDER BY taken_at ASC`,
      this.saleItemsByKeys(sales.flatMap((x) => [x.saleNumber, x.platformOrderNumber ?? ''].filter(Boolean))),
    ])
    return sales.map((x) => ({
      ...x,
      items: items.get(x.saleNumber) ?? (x.platformOrderNumber ? items.get(x.platformOrderNumber) : undefined) ?? [],
      photos: photos.filter((p) => p.saleId === x.id),
    }))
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
    let cargoCompany = (body.cargoCompany ?? '').trim() || o.cargoProvider || String((o.claimPayload as any)?.cargoProviderName ?? (o.claimPayload as any)?.cargoCompany ?? '') || ''
    if (!cargoCompany) {
      // Satış kaydındaki kargo firması (personel ekranı)
      const keys = this.orderKeys(o)
      const row = await this.prisma.retailSale.findFirst({
        where: { OR: [{ platformOrderNumber: { in: keys } }, { externalOrderId: { in: keys } }], cargoProvider: { not: null } },
        select: { cargoProvider: true },
      })
      cargoCompany = row?.cargoProvider ?? ''
    }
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
      videoIds: chosen.map((v) => v.id),
    }
    // Eski tutanak dosyası silinir (tek güncel tutanak)
    const old = (o.damageReport as { file?: string } | null)?.file
    if (old) fs.promises.unlink(this.reportPath(old)).catch(() => undefined)
    await this.prisma.marketplaceOrder.update({
      where: { id },
      data: { damageReport: report as Prisma.InputJsonValue, ...(o.returnStatus ? {} : { returnStatus: 'WAITING', returnUpdatedAt: new Date() }) },
    })
    const settings = await readReturnWhatsapp(this.prisma)
    // Kendiliğinden gönderim: e-posta (sunucu SMTP'si hazır) + WhatsApp (yöntem seçildiyse)
    if (body.send !== false) {
      if (settings.emailAuto) await this.sendReportEmail(id).catch(() => undefined)
      if (settings.autoSend && settings.provider !== 'OFF') await this.sendReportWhatsapp(id).catch(() => undefined)
    }
    return this.getReturn(id)
  }

  /** Ayarsız gönderim: WhatsApp'ı tutanak bağlantısıyla açan wa.me linki (personel de kullanır) */
  async reportWhatsappLink(id: number) {
    const o = await this.prisma.marketplaceOrder.findUniqueOrThrow({ where: { id } })
    const report = o.damageReport as Record<string, any> | null
    if (!report?.token) throw new BadRequestException('Önce hasar tutanağı oluşturun.')
    const settings = await readReturnWhatsapp(this.prisma)
    const media = await this.reportMedia(id, report)
    const mediaLines = media.map((m, i) => `${/^image\//.test(m.mime) ? 'Fotoğraf' : 'Video'} ${i + 1}: ${m.url}`).join('\n')
    const text = `Kargo hasar tutanağı ${report.reportNo}\nSipariş: ${o.orderNumber} (${o.platform.replace('_FLORA', '')})\nKargo: ${report.cargoCompany || '-'} · Takip: ${o.cargoTrackingNumber || '-'}\nTespit: ${report.typeLabel}${report.description ? `\nNot: ${report.description}` : ''}\n\nTutanak (PDF): ${this.publicReportUrl(report.token)}${mediaLines ? `\n${mediaLines}` : ''}`
    return { url: `https://wa.me/${settings.to}?text=${encodeURIComponent(text)}`, to: settings.to }
  }

  /** Tutanağa eklenen video/fotoğraflar (yoksa siparişin tüm medyası), herkese açık bağlantılarıyla */
  private async reportMedia(id: number, report: Record<string, any>) {
    const videos = await this.prisma.returnVideo.findMany({ where: { orderId: id }, orderBy: { createdAt: 'asc' } })
    const ids: number[] = Array.isArray(report.videoIds) && report.videoIds.length ? report.videoIds : videos.map((v) => v.id)
    const base = this.publicReportUrl(report.token)
    return videos.filter((v) => ids.includes(v.id)).map((v) => {
      const path = this.getVideoPath(v.filename)
      return { id: v.id, path, name: v.originalName || v.filename, mime: v.mimeType || 'video/mp4', size: fs.existsSync(path) ? fs.statSync(path).size : 0, url: `${base}/media/${v.id}` }
    })
  }

  /** Oturumsuz medya bağlantısı: tutanak anahtarı + o siparişin videosu */
  async reportMediaByToken(token: string, videoId: number) {
    if (!/^[a-f0-9]{32}$/.test(token)) return null
    const o = await this.prisma.marketplaceOrder.findFirst({ where: { damageReport: { path: ['token'], equals: token } }, select: { id: true } })
    if (!o) return null
    const v = await this.prisma.returnVideo.findFirst({ where: { id: videoId, orderId: o.id } })
    return v ? { path: this.getVideoPath(v.filename), mime: v.mimeType || 'application/octet-stream', name: v.originalName || v.filename } : null
  }

  /** Tutanak e-postası: PDF + videolar ek (toplam ~20 MB'a kadar), büyükler bağlantı */
  async sendReportEmail(id: number) {
    const o = await this.prisma.marketplaceOrder.findUniqueOrThrow({ where: { id } })
    const report = o.damageReport as Record<string, any> | null
    if (!report?.file) throw new BadRequestException('Önce hasar tutanağı oluşturun.')
    const settings = await readReturnWhatsapp(this.prisma)
    const media = await this.reportMedia(id, report)
    const attachments: Array<{ filename: string; path: string; contentType?: string }> = [{ filename: report.file, path: this.reportPath(report.file), contentType: 'application/pdf' }]
    let budget = 20 * 1024 * 1024 - (fs.existsSync(this.reportPath(report.file)) ? fs.statSync(this.reportPath(report.file)).size : 0)
    const links: string[] = []
    for (const m of media) {
      if (m.size && m.size <= budget) { attachments.push({ filename: m.name, path: m.path, contentType: m.mime }); budget -= m.size }
      else links.push(`<li><a href="${m.url}">${m.name}</a> (${(m.size / 1024 / 1024).toFixed(1)} MB)</li>`)
    }
    const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
    const html = `<div style="font-family:Arial,sans-serif;font-size:14px">
      <h2 style="margin:0 0 8px">Kargo Hasar Tutanağı ${esc(report.reportNo)}</h2>
      <p><b>Sipariş:</b> ${esc(o.orderNumber)} (${esc(o.platform.replace('_FLORA', ''))})<br/><b>Müşteri:</b> ${esc(o.customerName)}<br/>
      <b>Kargo:</b> ${esc(report.cargoCompany || '-')} · <b>Takip:</b> ${esc(o.cargoTrackingNumber || '-')}<br/><b>Tespit:</b> ${esc(report.typeLabel)}</p>
      ${report.description ? `<p><b>Açıklama:</b> ${esc(report.description)}</p>` : ''}
      <p>Tutanak PDF ve ${attachments.length - 1} video/fotoğraf ektedir.</p>
      ${links.length ? `<p>Ek sınırını aşan videolar:</p><ul>${links.join('')}</ul>` : ''}
    </div>`
    const result = await this.mail.sendWithAttachments({
      to: settings.emails ? settings.emails.split(/,\s*/) : [],
      subject: `Kargo hasar tutanağı ${report.reportNo} · ${o.orderNumber}`,
      html, attachments,
    })
    await this.prisma.marketplaceOrder.update({
      where: { id },
      data: { damageReport: { ...report, email: { ...result, at: new Date().toISOString() } } as Prisma.InputJsonValue },
    })
    return { ...result, order: await this.getReturn(id) }
  }

  async sendReportWhatsapp(id: number) {
    const o = await this.prisma.marketplaceOrder.findUniqueOrThrow({ where: { id } })
    const report = o.damageReport as Record<string, any> | null
    if (!report?.file) throw new BadRequestException('Önce hasar tutanağı oluşturun.')
    const settings = await readReturnWhatsapp(this.prisma)
    const caption = `Kargo hasar tutanağı ${report.reportNo}\nSipariş: ${o.orderNumber} (${o.platform.replace('_FLORA', '')})\nKargo: ${report.cargoCompany || '-'} · Takip: ${o.cargoTrackingNumber || '-'}\nTespit: ${report.typeLabel}${report.description ? `\nNot: ${report.description}` : ''}`
    let result: { ok: boolean; message: string }
    try {
      const media = await this.reportMedia(id, report)
      result = await sendReturnReportWhatsapp(settings, { pdfPath: this.reportPath(report.file), filename: report.file, caption, publicUrl: this.publicReportUrl(report.token), media })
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
