import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import { PrismaService } from '../prisma/prisma.service'
import { SalesService } from '../sales/sales.service'
import { WebOrdersService } from '../web-orders/web-orders.service'
import {
  DEFAULT_SURAT_SETTINGS,
  SURAT_SETTINGS_KEY,
  SuratSettings,
  buildSuratGonderi,
  suratCreateBarcode, parseSuratLabel,
  shipmentStatusFromCode,
  suratPhone,
  suratSendShipment,
  suratTrack,
} from './surat-kargo'

export type CargoSourceType = 'RETAIL_SALE' | 'WEB_ORDER'

type Recipient = {
  sourceType: CargoSourceType
  sourceId: number
  orderNumber: string
  status: string
  name: string
  phone: string
  email: string | null
  address: string
  city: string
  district: string
  content: string
}

const MASK = '••••'
const FINAL_STATUSES = ['DELIVERED', 'RETURNED', 'CANCELLED']

@Injectable()
export class CargoService {
  private readonly logger = new Logger(CargoService.name)
  private tracking = false

  constructor(
    private readonly prisma: PrismaService,
    private readonly sales: SalesService,
    private readonly webOrders: WebOrdersService,
  ) {}

  // ── Ayarlar ────────────────────────────────────────────────────────────
  async readSettings(): Promise<SuratSettings> {
    const row = await this.prisma.appSetting.findUnique({ where: { key: SURAT_SETTINGS_KEY } })
    let saved: Partial<SuratSettings> = {}
    try { saved = row ? JSON.parse(row.value) : {} } catch { saved = {} }
    return { ...DEFAULT_SURAT_SETTINGS, ...saved }
  }

  private mask(s: SuratSettings) {
    const m = (v: string) => (v ? `${MASK}${v.slice(-2)}` : '')
    return { ...s, sendPassword: m(s.sendPassword), queryPassword: m(s.queryPassword), configured: !!(s.username && s.sendPassword) }
  }

  async getSettings() {
    return this.mask(await this.readSettings())
  }

  async saveSettings(body: Record<string, unknown>) {
    const cur = await this.readSettings()
    const next: SuratSettings = { ...cur }
    if (typeof body.enabled === 'boolean') next.enabled = body.enabled
    if (body.env === 'LIVE' || body.env === 'TEST') next.env = body.env
    if (typeof body.username === 'string') next.username = body.username.trim()
    for (const k of ['sendPassword', 'queryPassword'] as const) {
      const v = body[k]
      if (typeof v === 'string' && !v.startsWith(MASK)) next[k] = v.trim()
    }
    if (typeof body.codePrefix === 'string') next.codePrefix = body.codePrefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 6) || 'EF'
    for (const k of ['defaultDesi', 'defaultKg'] as const) {
      const n = Number(body[k])
      if (Number.isFinite(n) && n > 0 && n < 1000) next[k] = n
    }
    const t = Number(body.defaultCargoType)
    if ([1, 2, 3].includes(t)) next.defaultCargoType = t
    if (typeof body.smsToReceiver === 'boolean') next.smsToReceiver = body.smsToReceiver
    if (typeof body.autoStatus === 'boolean') next.autoStatus = body.autoStatus
    if (body.labelMode === 'NONE' || body.labelMode === 'ORTAK_BARKOD') next.labelMode = body.labelMode
    await this.prisma.appSetting.upsert({
      where: { key: SURAT_SETTINGS_KEY },
      create: { key: SURAT_SETTINGS_KEY, value: JSON.stringify(next) },
      update: { value: JSON.stringify(next) },
    })
    return this.mask(next)
  }

  /** Bağlantı testi: var olmayan bir kodu sorgular — şifre hatası mı, "bulunamadı" mı ona bakar */
  async testConnection() {
    const s = await this.readSettings()
    if (!s.username || !s.sendPassword) throw new BadRequestException('Önce cari kodu ve gönderim şifresini girin.')
    try {
      const r = await suratTrack(s, `${s.codePrefix}-BAGLANTI-TESTI`)
      if (r.credentialError) return { ok: false, message: `Sürat şifreyi kabul etmedi: ${r.error}` }
      return { ok: true, message: r.error ? `Bağlantı kuruldu (Sürat: ${r.error})` : 'Bağlantı kuruldu.' }
    } catch (err) {
      return { ok: false, message: `Sürat'a ulaşılamadı: ${err instanceof Error ? err.message : String(err)}` }
    }
  }

  // ── Sipariş bilgisi ───────────────────────────────────────────────────
  private async recipient(sourceType: CargoSourceType, sourceId: number): Promise<Recipient> {
    if (sourceType === 'RETAIL_SALE') {
      const rows = await this.prisma.$queryRaw<Array<Record<string, any>>>`
        SELECT s.id, s.sale_number, s.status::text AS status,
               COALESCE(NULLIF(a.recipient_name, ''), c.display_name) AS name,
               COALESCE(NULLIF(a.recipient_phone, ''), c.phone, c.secondary_phone) AS phone,
               c.email, a.full_address, a.neighborhood, a.city, a.district,
               (SELECT string_agg(si.product_name_snapshot || ' x' || TRIM(TRAILING '.' FROM TRIM(TRAILING '0' FROM si.quantity::text)), '; ')
                  FROM retail_sale_items si WHERE si.sale_id = s.id) AS content
        FROM retail_sales s
        JOIN retail_customers c ON c.id = s.customer_id
        LEFT JOIN retail_customer_addresses a ON a.id = COALESCE(s.address_id, (SELECT d.address_id FROM retail_deliveries d WHERE d.sale_id = s.id))
        WHERE s.id = ${sourceId}
      `
      const r = rows[0]
      if (!r) throw new NotFoundException(`Satış bulunamadı: ${sourceId}`)
      const address = [r.neighborhood && !String(r.full_address ?? '').toLocaleLowerCase('tr').includes(String(r.neighborhood).toLocaleLowerCase('tr')) ? r.neighborhood : null, r.full_address]
        .filter(Boolean).join(' ')
      return {
        sourceType, sourceId, orderNumber: String(r.sale_number), status: String(r.status),
        name: String(r.name ?? '').trim(), phone: String(r.phone ?? ''), email: r.email ?? null,
        address: address.trim(), city: String(r.city ?? '').trim(), district: String(r.district ?? '').trim(),
        content: String(r.content ?? ''),
      }
    }
    const o = await this.prisma.webOrder.findUnique({ where: { id: sourceId }, include: { items: true } })
    if (!o) throw new NotFoundException(`Web siparişi bulunamadı: ${sourceId}`)
    return {
      sourceType, sourceId, orderNumber: o.orderNumber, status: o.status,
      name: o.customerName.trim(), phone: o.customerPhone, email: o.customerEmail,
      address: o.address.trim(), city: o.city.trim(), district: (o.district ?? '').trim(),
      content: o.items.map((i) => `${i.productName} x${i.quantity}`).join('; '),
    }
  }

  private orderCode(s: SuratSettings, r: Recipient) {
    const tag = r.sourceType === 'WEB_ORDER' ? 'W' : 'S'
    return `${s.codePrefix}-${tag}-${r.orderNumber}`.replace(/\s+/g, '').slice(0, 50)
  }

  // ── Gönderi oluştur ───────────────────────────────────────────────────
  async createShipment(body: Record<string, unknown>, userId: number) {
    const sourceType = body.sourceType === 'WEB_ORDER' ? 'WEB_ORDER' : body.sourceType === 'RETAIL_SALE' ? 'RETAIL_SALE' : null
    const sourceId = Number(body.sourceId)
    if (!sourceType || !Number.isInteger(sourceId) || sourceId <= 0) throw new BadRequestException('Sipariş seçilmedi.')
    const s = await this.readSettings()
    if (!s.enabled) throw new BadRequestException('Sürat Kargo entegrasyonu kapalı. Kargo → Sürat Kargo ayarlarından açın.')
    if (!s.username || !s.sendPassword) throw new BadRequestException('Sürat Kargo cari kodu / gönderim şifresi girilmemiş.')

    const r = await this.recipient(sourceType, sourceId)
    if (['CANCELLED', 'DRAFT'].includes(r.status)) throw new BadRequestException('İptal / taslak sipariş kargoya verilemez.')
    // Ekranda elle düzeltilen alıcı bilgileri (adres/il/ilçe/telefon) öncelikli
    for (const k of ['name', 'phone', 'address', 'city', 'district'] as const) {
      if (typeof body[k] === 'string' && String(body[k]).trim()) r[k] = String(body[k]).trim()
    }
    const missing = [
      !r.name && 'alıcı adı', !r.address && 'adres', !r.city && 'il', !r.district && 'ilçe',
      suratPhone(r.phone).length !== 10 && 'geçerli cep telefonu (5XX XXX XX XX)',
    ].filter(Boolean)
    if (missing.length) throw new BadRequestException(`Eksik bilgi: ${missing.join(', ')}. Siparişte düzeltip tekrar deneyin.`)

    const existing = await this.prisma.cargoShipment.findMany({
      where: { provider: 'SURAT', sourceType, sourceId, status: { notIn: ['CANCELLED', 'ERROR'] } },
    })
    if (existing.length && body.force !== true) {
      throw new BadRequestException(`Bu sipariş Sürat'a zaten gönderilmiş (${existing[0].orderCode}).`)
    }

    const pieces = Math.max(1, Math.round(Number(body.pieces) || 1))
    const desi = Number(body.desi) > 0 ? Number(body.desi) : s.defaultDesi
    const kg = Number(body.kg) > 0 ? Number(body.kg) : s.defaultKg
    const cargoType = [1, 2, 3].includes(Number(body.cargoType)) ? Number(body.cargoType) : s.defaultCargoType
    // Tekrar gönderimde (force) yeni kod: …-2, -3
    const base = this.orderCode(s, r)
    const used = await this.prisma.cargoShipment.count({ where: { provider: 'SURAT', orderCode: { startsWith: base } } })
    const orderCode = used ? `${base}-${used + 1}`.slice(0, 50) : base

    const gonderi = buildSuratGonderi({
      orderCode, name: r.name, address: r.address, city: r.city, district: r.district,
      phone: r.phone, email: r.email, content: r.content, pieces, desi, kg, cargoType, sms: s.smsToReceiver,
    })
    const useBarcode = s.labelMode === 'ORTAK_BARKOD'
    let result: { ok: boolean; message: string; body: unknown; trackingNumber?: string; labels?: Array<{ format: string; data: string }> }
    try {
      result = useBarcode ? await suratCreateBarcode(s, gonderi) : await suratSendShipment(s, gonderi)
    } catch (err) {
      throw new BadRequestException(`Sürat'a ulaşılamadı: ${err instanceof Error ? err.message : String(err)}`)
    }
    const label = result.labels?.[0]
    const labelData = result.labels?.length ? result.labels.map((l) => l.data).join('\n') : null
    // Etiket verisi büyük: son cevaba yazılmaz, ayrı kolonda tutulur
    const responseForLog = useBarcode && result.body && typeof result.body === 'object'
      ? { ...(result.body as Record<string, unknown>), Barcode: result.labels?.length ? `[${result.labels.length} etiket, ${label?.format}]` : null }
      : result.body
    const shipment = await this.prisma.cargoShipment.upsert({
      where: { provider_orderCode: { provider: 'SURAT', orderCode } },
      create: {
        provider: 'SURAT', sourceType, sourceId, orderCode,
        status: result.ok ? 'SENT' : 'ERROR',
        statusText: result.ok ? (labelData ? 'Barkod hazır — etiketi yapıştırıp kuryeye verin' : 'Sürat\'a iletildi — kurye bekleniyor') : null,
        trackingNumber: result.trackingNumber ?? null,
        trackingUrl: result.trackingNumber ? `https://www.suratkargo.com.tr/KargoTakip/?kargotakipno=${result.trackingNumber}` : null,
        labelFormat: label?.format ?? null, labelData,
        desi, kg, pieces, requestPayload: gonderi as any, lastResponse: responseForLog as any,
        lastError: result.ok ? null : result.message, createdById: userId,
      },
      update: {
        status: result.ok ? 'SENT' : 'ERROR', desi, kg, pieces, requestPayload: gonderi as any,
        ...(result.trackingNumber ? { trackingNumber: result.trackingNumber, trackingUrl: `https://www.suratkargo.com.tr/KargoTakip/?kargotakipno=${result.trackingNumber}` } : {}),
        ...(labelData ? { labelFormat: label?.format ?? null, labelData } : {}),
        lastResponse: responseForLog as any, lastError: result.ok ? null : result.message,
      },
    })
    if (!result.ok) throw new BadRequestException(`Sürat Kargo reddetti: ${result.message}`)
    await this.markSourceCarrier(r, result.trackingNumber ?? null)
    const { labelData: _omit, ...publicShipment } = shipment
    return { ok: true, message: result.message, shipment: publicShipment, hasLabel: !!labelData, labelFormat: label?.format ?? null }
  }

  /** Kaynak siparişe kargo firmasını (ve varsa takip no) yaz — retail_sales'te alan var */
  private async markSourceCarrier(r: Pick<Recipient, 'sourceType' | 'sourceId'>, trackingNumber: string | null) {
    if (r.sourceType !== 'RETAIL_SALE') return
    await this.prisma.$executeRaw`
      UPDATE retail_sales
      SET cargo_provider = 'Sürat Kargo',
          cargo_tracking_number = COALESCE(${trackingNumber}, cargo_tracking_number),
          updated_at = NOW()
      WHERE id = ${r.sourceId}
    `
  }

  // ── Listeleme ─────────────────────────────────────────────────────────
  /** keys: "retail-12,web-5" (Web & Telefon ekranının anahtarları) */
  async listForKeys(keys: string) {
    const parsed = String(keys ?? '').split(',').map((k) => k.trim()).filter(Boolean).slice(0, 500)
    const retail = parsed.filter((k) => k.startsWith('retail-')).map((k) => Number(k.slice(7))).filter((n) => n > 0)
    const web = parsed.filter((k) => k.startsWith('web-')).map((k) => Number(k.slice(4))).filter((n) => n > 0)
    if (!retail.length && !web.length) return {}
    const rows = await this.prisma.cargoShipment.findMany({
      where: {
        OR: [
          ...(retail.length ? [{ sourceType: 'RETAIL_SALE', sourceId: { in: retail } }] : []),
          ...(web.length ? [{ sourceType: 'WEB_ORDER', sourceId: { in: web } }] : []),
        ],
      },
      orderBy: { id: 'desc' },
      select: this.publicSelect,
    })
    const out: Record<string, unknown> = {}
    for (const row of rows) {
      const key = `${row.sourceType === 'WEB_ORDER' ? 'web' : 'retail'}-${row.sourceId}`
      if (!out[key]) out[key] = row // en yenisi
    }
    return out
  }

  async list(params: { status?: string; limit?: number }) {
    return this.prisma.cargoShipment.findMany({
      where: params.status ? { status: params.status } : {},
      orderBy: { id: 'desc' },
      take: Math.min(500, Math.max(1, params.limit ?? 100)),
      select: this.publicSelect,
    })
  }

  private readonly publicSelect = {
    id: true, provider: true, sourceType: true, sourceId: true, orderCode: true, status: true, statusCode: true,
    statusText: true, trackingNumber: true, trackingUrl: true, location: true, receiverName: true, deliveredAt: true,
    desi: true, kg: true, pieces: true, lastError: true, lastCheckedAt: true, createdAt: true, labelFormat: true,
  } as const

  /** Etiket: PDF (base64) → PDF dosyası, ZPL/EPL → termal yazıcıya gönderilecek ham dosya */
  async label(id: number) {
    const row = await this.prisma.cargoShipment.findUnique({ where: { id }, select: { orderCode: true, labelFormat: true, labelData: true } })
    if (!row?.labelData) throw new NotFoundException('Bu gönderinin barkod etiketi yok (Sürat ayarında "Barkodu ERP basar" açık değilken gönderilmiş olabilir).')
    const name = row.orderCode.replace(/[^A-Za-z0-9-]/g, '_')
    if (row.labelFormat === 'PDF') {
      // Birden fazla parça varsa ilk etiket (her parça ayrı PDF gelir)
      const first = row.labelData.split('\n')[0].replace(/\s+/g, '')
      return { contentType: 'application/pdf', filename: `surat-${name}.pdf`, data: Buffer.from(first, 'base64') }
    }
    const ext = row.labelFormat === 'ZPL' ? 'zpl' : row.labelFormat === 'EPL' ? 'epl' : 'txt'
    return { contentType: 'text/plain; charset=utf-8', filename: `surat-${name}.${ext}`, data: Buffer.from(row.labelData, 'utf8') }
  }

  /**
   * A5 çıktısı (ERP'nin kendi çıktısı) için veri. Barkoda basılacak kod öncelik sırası:
   * Sürat etiketindeki barkod verisi → Sürat takip no → bizim OzelKargoTakipNo (sipariş kodu).
   */
  async printData(ids: number[]) {
    const list = ids.filter((n) => Number.isInteger(n) && n > 0).slice(0, 100)
    if (!list.length) throw new BadRequestException('Gönderi seçilmedi.')
    const rows = await this.prisma.cargoShipment.findMany({ where: { id: { in: list } }, orderBy: { id: 'asc' } })
    const s = await this.readSettings()
    return rows.map((r) => {
      const g = (r.requestPayload ?? {}) as Record<string, any>
      const label = parseSuratLabel(r.labelFormat !== 'PDF' ? r.labelData : null, r.labelFormat)
      const barcode = label.barcode || r.trackingNumber || r.orderCode
      return {
        id: r.id, sourceType: r.sourceType, sourceId: r.sourceId, status: r.status,
        orderCode: r.orderCode, trackingNumber: r.trackingNumber, createdAt: r.createdAt,
        barcode, barcodeSource: label.barcode ? 'SURAT_LABEL' : r.trackingNumber ? 'TRACKING' : 'ORDER_CODE',
        arrivalBranch: label.arrivalBranch ?? null, transfer: label.transfer ?? null, senderBranch: label.senderBranch ?? null,
        receiver: {
          name: g.KisiKurum ?? '', phone: g.TelefonCep ?? '', address: g.AliciAdresi ?? '', city: g.Il ?? '', district: g.Ilce ?? '',
        },
        content: g.SahisBirim ?? '',
        cargoType: Number(g.KargoTuru) || null,
        pieces: r.pieces ?? (Number(g.Adet) || 1), desi: r.desi, kg: r.kg,
        sms: String(g.EkHizmetler ?? '').includes('AliciyaSms'),
        customerCode: s.username || null,
      }
    })
  }

  async cancelLocal(id: number) {
    const row = await this.prisma.cargoShipment.findUnique({ where: { id } })
    if (!row) throw new NotFoundException('Gönderi bulunamadı')
    if (row.trackingNumber) throw new BadRequestException('Kurye gönderiyi almış (takip no var). İptal için Sürat şubesiyle görüşün.')
    return this.prisma.cargoShipment.update({
      where: { id },
      data: { status: 'CANCELLED', statusText: 'ERP\'de iptal edildi (Sürat Sanal Şube\'den de silin)' },
      select: this.publicSelect,
    })
  }

  // ── Takip ─────────────────────────────────────────────────────────────
  @Cron('7,22,37,52 * * * *')
  async trackCron() {
    const s = await this.readSettings().catch(() => null)
    if (!s?.enabled || !s.username || !s.sendPassword) return
    await this.trackAll().catch((err) => this.logger.warn(`Sürat takip hatası: ${String(err)}`))
  }

  async trackAll(onlyId?: number) {
    if (this.tracking && !onlyId) return { checked: 0, changed: 0, skipped: 'Takip zaten çalışıyor' }
    this.tracking = true
    try {
      const s = await this.readSettings()
      if (!s.username || !s.sendPassword) throw new BadRequestException('Sürat Kargo bilgileri girilmemiş.')
      const since = new Date(Date.now() - 45 * 86400000)
      const rows = await this.prisma.cargoShipment.findMany({
        where: onlyId
          ? { id: onlyId }
          : { provider: 'SURAT', status: { notIn: [...FINAL_STATUSES, 'ERROR'] }, createdAt: { gte: since } },
        orderBy: { lastCheckedAt: { sort: 'asc', nulls: 'first' } },
        take: 300,
      })
      const owner = await this.prisma.user.findFirst({ where: { role: 'OWNER' }, orderBy: { id: 'asc' }, select: { id: true } })
      let changed = 0
      for (const row of rows) {
        try {
          const r = await suratTrack(s, row.orderCode)
          if (r.credentialError) {
            this.logger.warn(`Sürat takip: şifre reddedildi — ${r.error}`)
            await this.prisma.cargoShipment.update({ where: { id: row.id }, data: { lastCheckedAt: new Date(), lastError: r.error ?? 'Şifre hatası' } })
            break
          }
          if (!r.found) {
            await this.prisma.cargoShipment.update({ where: { id: row.id }, data: { lastCheckedAt: new Date() } })
            continue
          }
          // Ortak barkodda takip no baştan var → kurye okutana (hareket) kadar SENT kalır
          const status = r.moved ? shipmentStatusFromCode(r.statusCode) : 'SENT'
          const isChange = status !== row.status || (r.trackingNumber && r.trackingNumber !== row.trackingNumber)
          await this.prisma.cargoShipment.update({
            where: { id: row.id },
            data: {
              status, statusCode: r.statusCode ?? null, statusText: r.statusText ?? null,
              trackingNumber: r.trackingNumber ?? row.trackingNumber, trackingUrl: r.trackingUrl ?? row.trackingUrl,
              location: r.location ?? null, receiverName: r.receiverName ?? null,
              deliveredAt: status === 'DELIVERED' ? (r.deliveredAt ?? new Date()) : null,
              lastResponse: r.raw as any, lastError: null, lastCheckedAt: new Date(),
            },
          })
          if (isChange) {
            changed++
            if (r.trackingNumber) await this.markSourceCarrier(row as any, r.trackingNumber)
            if (s.autoStatus && owner && status !== 'SENT') await this.applySourceStatus(row.sourceType as CargoSourceType, row.sourceId, status, r, owner.id)
          }
        } catch (err) {
          await this.prisma.cargoShipment.update({
            where: { id: row.id },
            data: { lastCheckedAt: new Date(), lastError: err instanceof Error ? err.message : String(err) },
          }).catch(() => undefined)
        }
      }
      return { checked: rows.length, changed }
    } finally {
      this.tracking = false
    }
  }

  /** Sadece ileri götürür: Kargoda → Teslim edildi. İade sadece not düşer. */
  private async applySourceStatus(sourceType: CargoSourceType, sourceId: number, status: string, r: { trackingNumber?: string; statusText?: string; receiverName?: string }, userId: number) {
    const tn = r.trackingNumber ? ` · Takip ${r.trackingNumber}` : ''
    if (sourceType === 'RETAIL_SALE') {
      const rows = await this.prisma.$queryRaw<{ status: string }[]>`SELECT status::text AS status FROM retail_sales WHERE id = ${sourceId}`
      const cur = rows[0]?.status
      if (!cur || ['CANCELLED', 'DRAFT', 'COMPLETED', 'DELIVERED'].includes(cur)) return
      if (status === 'DELIVERED') {
        await this.sales.updateStatus(sourceId, { status: 'DELIVERED', note: `Sürat Kargo: teslim edildi${r.receiverName ? ` (${r.receiverName})` : ''}${tn}` }, userId)
      } else if (status === 'IN_TRANSIT' && cur !== 'OUT_FOR_DELIVERY') {
        await this.sales.updateStatus(sourceId, { status: 'OUT_FOR_DELIVERY', note: `Sürat Kargo: kargoya verildi${tn}` }, userId)
      }
      return
    }
    const o = await this.prisma.webOrder.findUnique({ where: { id: sourceId }, select: { status: true } })
    if (!o || ['CANCELLED', 'DELIVERED', 'PENDING'].includes(o.status)) return
    if (status === 'DELIVERED') await this.webOrders.updateStatus(sourceId, 'DELIVERED')
    else if (status === 'IN_TRANSIT' && o.status !== 'SHIPPED') await this.webOrders.updateStatus(sourceId, 'SHIPPED')
  }
}
