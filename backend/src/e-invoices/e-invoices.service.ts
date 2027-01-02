import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Cron } from '@nestjs/schedule';
import { Prisma, RetailSaleChannel, RetailSaleStatus, WebOrderStatus } from '../generated/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { EInvoiceDraft, EInvoiceSettings } from './providers/e-invoice-provider.interface';
import { TrendyolEFaturamProvider } from './providers/trendyol-efaturam.provider';
import { N11Adapter } from '../integrations/adapters/n11.adapter';

type SourceType = 'RETAIL_SALE' | 'WEB_ORDER' | 'MARKETPLACE_ORDER';
type SourceRef = { sourceType: SourceType; sourceId: number };

export type PendingInvoiceRow = {
  sourceType: SourceType;
  sourceId: number;
  sourceNumber: string;
  channel: string;
  customerName: string;
  amount: number;
  invoiceType: 'E_ARSIV' | 'E_FATURA';
  date: Date;
  lastError: string | null;
  attempts: number;
  /** Telefon/dükkan satışı henüz teslim edilmedi: listede görünür, elle kesilebilir; otomatik / "Hepsini Faturala" kesmez */
  notDelivered?: boolean;
};

const num = (v: unknown) => {
  const n = typeof v === 'string' ? Number(v.replace(',', '.')) : Number(v);
  return Number.isFinite(n) ? n : 0;
};
const formatTl = (n: number) => n.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Pazaryerinin faturaya yazılmasını istediği zorunlu açıklamalar */
const PAYMENT_AGENT_NOTES: Record<string, string> = {
  N11: 'İşbu fatura tutarı n11 Elektronik Ticaret ve Bilişim Hizmetleri A.Ş. hesabına devredilmiştir.',
};

type DraftLine = { name: string; quantity: number; unitPriceInclVat: number; vatRate: number; totalInclVat: number };

/** Adres + mahalle (pazaryeri adresinde mahalle ayrı alanda gelebilir) */
function withNeighborhood(addr: Record<string, unknown> | null): string | null {
  if (!addr) return null;
  const text = String(addr.fullAddress ?? addr.address ?? '').trim();
  const hood = String(addr.neighborhood ?? addr.neighbourhood ?? addr.district2 ?? '').trim();
  if (!text) return hood || null;
  if (hood && !text.toLocaleLowerCase('tr').includes(hood.toLocaleLowerCase('tr'))) return `${hood} ${text}`;
  return text;
}

/** Hata mesajı için ham siparişteki tutar alanları (ad=değer); kimlik/telefon/barkod gibi alanlar hariç */
function amountFields(obj: Record<string, unknown> | null, prefix: string): string[] {
  if (!obj) return [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (/(^id$|Id$|_id$)/.test(k) || /(number|code|phone|barcode|sku|gsm|tckn|taxno|taxnumber|taxoffice|zip|postal|date|status|^count$|quantity)/i.test(k)) continue;
    let val: unknown = v;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      val = o.value ?? o.amount ?? o.price;
    }
    if (typeof val === 'number' || (typeof val === 'string' && /^-?\d+([.,]\d+)?$/.test(val.trim()))) out.push(`${prefix}${k}=${val}`);
  }
  return out;
}

const rawLinesOf = (raw: Record<string, unknown> | null): Array<Record<string, unknown>> | null => {
  if (!raw) return null;
  for (const k of ['lines', 'orderItems', 'items', 'orderLines']) {
    const v = raw[k];
    if (Array.isArray(v) && v.length) return v as Array<Record<string, unknown>>;
  }
  return null;
};
const has = (o: Record<string, unknown> | null | undefined, k: string) =>
  !!o && o[k] !== undefined && o[k] !== null && o[k] !== '' && Number.isFinite(num(o[k]));

/**
 * Pazaryerinin bildirdiği "satıcının keseceği fatura tutarı" (müşterinin ödediği, mağaza indirimi düşülmüş).
 * Tahmin YOK: platform bu tutarı vermiyorsa null döner ve fatura kesilmez.
 */
/** Pazarama tutarları sayı veya {value} nesnesi olabilir */
const pzAmt = (v: unknown): number | null => {
  if (v === undefined || v === null || v === '') return null;
  const x = v && typeof v === 'object' ? ((v as Record<string, unknown>).value ?? (v as Record<string, unknown>).amount) : v;
  if (x === undefined || x === null || x === '') return null;
  const n = num(x);
  return Number.isFinite(n) ? n : null;
};
const VALID_VAT = [1, 8, 10, 18, 20];

export function platformInvoiceAmount(
  platform: string,
  raw: Record<string, unknown> | null,
): { amount: number; field: string; vatRate?: number } | null {
  const p = platform.toUpperCase();
  const lines = rawLinesOf(raw);
  if (p === 'PAZARAMA') {
    // Pazarama faturası = panelin "Sipariş Toplam Tutarı" = Ara Toplam − Pazarama indirimleri (müşterinin ödediği).
    // Örnek 371786783: ara toplam 136,50 − 2,73 − 9,89 = 123,88 → fatura 123,88. (Kullanıcı kararı 24.12.2026)
    // Tahmin YOK: tutar ya doğrudan toplam alanından ya da ara toplam − bildirilen indirimden; ikisi varsa tutmalı.
    if (!raw) return null;
    const firstAmt = (o: Record<string, unknown>, keys: string[]) => {
      for (const k of keys) { const a = pzAmt(o[k]); if (a !== null && a > 0) return { k, a }; }
      return null;
    };
    const sub = firstAmt(raw, ['orderAmount', 'subTotal', 'subtotal', 'totalAmount']);
    if (!sub) return null;
    // Bildirilen indirim: sipariş düzeyi, yoksa satırların toplamı
    let discount: number | null = null;
    let discountField = '';
    for (const k of ['discountAmount', 'totalDiscountAmount', 'discount', 'totalDiscount', 'campaignDiscountAmount']) {
      const d = pzAmt(raw[k]);
      if (d !== null) { discount = Math.abs(d); discountField = k; break; }
    }
    if (discount === null && lines?.length) {
      for (const k of ['discountAmount', 'totalDiscountAmount', 'discount', 'campaignDiscountAmount']) {
        const ds = lines.map((l) => pzAmt(l[k]));
        if (ds.every((d) => d !== null)) {
          discount = (ds as number[]).reduce((x, d) => x + Math.abs(d), 0); discountField = `items[].${k}`; break;
        }
      }
    }
    // Doğrudan "ödenen toplam" alanı (ara toplamdan küçük ya da eşit olmalı)
    let paid: { k: string; a: number } | null = null;
    for (const k of ['totalPrice', 'paidAmount', 'paidPrice', 'netAmount', 'netTotal', 'payableAmount', 'orderTotalAmount', 'grandTotal', 'totalPaidAmount']) {
      if (k === sub.k) continue;
      const a = pzAmt(raw[k]);
      if (a !== null && a > 0 && a <= sub.a + 0.01) { paid = { k, a }; break; }
    }
    const fromDiscount = discount !== null ? Math.round((sub.a - discount) * 100) / 100 : null;
    let amount: number;
    let field: string;
    if (paid && fromDiscount !== null) {
      if (Math.abs(paid.a - fromDiscount) > 0.02) return null; // iki kaynak tutmuyor → doğrulanamadı
      amount = paid.a; field = `${paid.k} (= ${sub.k} − ${discountField})`;
    } else if (paid) {
      amount = paid.a; field = paid.k;
    } else if (fromDiscount !== null) {
      amount = fromDiscount; field = `${sub.k} − ${discountField}`;
    } else {
      return null; // indirim bilgisi gelmedi → müşterinin ödediği tutar bilinemez, kesilmez
    }
    if (!(amount > 0)) return null;
    // KDV oranı: panel KDV'yi ara toplamdan gösterir → orandan doğrula
    let tax: number | null = null;
    for (const k of ['taxAmount', 'vatAmount', 'totalTaxAmount', 'totalVatAmount', 'kdvAmount', 'totalTax', 'totalVat']) {
      const t = pzAmt(raw[k]);
      if (t !== null && t > 0) { tax = t; break; }
    }
    if (tax === null && lines?.length) {
      for (const k of ['taxAmount', 'vatAmount', 'kdvAmount']) {
        const ts = lines.map((l) => pzAmt(l[k]));
        if (ts.every((t) => t !== null)) { const sum = (ts as number[]).reduce((x, t) => x + t, 0); if (sum > 0) { tax = sum; break; } }
      }
    }
    if (tax !== null) {
      const tol = 0.05 + (lines?.length ?? 1) * 0.01;
      const rate = VALID_VAT.find((r) => Math.abs(sub.a * r / (100 + r) - (tax as number)) <= tol || Math.abs(amount * r / (100 + r) - (tax as number)) <= tol);
      if (rate === undefined) return null;
      return { amount, field, vatRate: rate };
    }
    return { amount, field };
  }
  if (p === 'N11') {
    // n11: satır başına "Mağaza Fatura Tutarı" (sellerInvoiceAmount, satır toplamı)
    if (lines && lines.every((l) => has(l, 'sellerInvoiceAmount'))) {
      return { amount: lines.reduce((a, l) => a + num(l.sellerInvoiceAmount), 0), field: 'lines[].sellerInvoiceAmount' };
    }
    return null;
  }
  if (p === 'IDEFIX') {
    if (has(raw, 'discountedTotalPrice')) return { amount: num(raw!.discountedTotalPrice), field: 'discountedTotalPrice' };
    if (lines && lines.every((l) => has(l, 'discountedPrice'))) {
      return {
        amount: lines.reduce((a, l) => a + num(l.discountedPrice) * (num(l.totalQuantity ?? l.quantity) || 1), 0),
        field: 'items[].discountedPrice',
      };
    }
    return null;
  }
  if (p === 'TRENDYOL') {
    // Trendyol paket: totalPrice = satıcı indirimleri düşülmüş paket tutarı
    if (has(raw, 'totalPrice')) return { amount: num(raw!.totalPrice), field: 'totalPrice' };
    return null;
  }
  if (p === 'HEPSIBURADA') {
    if (lines && lines.every((l) => has(l, 'totalPrice') && typeof l.totalPrice !== 'object')) {
      return { amount: lines.reduce((a, l) => a + num(l.totalPrice), 0), field: 'items[].totalPrice' };
    }
    return null;
  }
  return null;
}

/**
 * Pazaryeri ilanındaki KDV oranı: önce siparişin kendi satırındaki oran, yoksa ERP'nin o pazaryerine
 * ilanı açarken gönderdiği oran. Fatura KDV'si pazaryerinin gösterdiği KDV ile aynı olmalı.
 */
const PLATFORM_LISTING_VAT: Record<string, number> = {
  // n11.adapter.ts ürün açma ve fiyat/stok güncellemesinde vatRate: 10 gönderir
  N11: 10,
};
const VAT_FIELDS = ['vatRate', 'vat', 'vatPercentage', 'vatPercent', 'taxRate', 'kdvRate', 'kdv'];
export function platformLineVat(platform: string, rawLine: Record<string, unknown> | null | undefined): number | null {
  for (const k of VAT_FIELDS) {
    if (rawLine && has(rawLine, k)) {
      const v = num(rawLine[k]);
      const rate = v > 0 && v < 1 ? Math.round(v * 100) : Math.round(v);
      if ([0, 1, 8, 10, 18, 20].includes(rate)) return rate;
    }
  }
  return PLATFORM_LISTING_VAT[platform.toUpperCase()] ?? null;
}

/** Ürün satırlarını platformun bildirdiği fatura tutarına oturtur (indirim oransal dağıtılır, toplam kuruşu kuruşuna aynı) */
export function fitLinesToTotal(lines: DraftLine[], target: number): DraftLine[] {
  const sum = lines.reduce((a, l) => a + l.totalInclVat, 0);
  if (sum <= 0) return lines;
  const factor = target / sum;
  let remaining = Math.round(target * 100) / 100;
  return lines.map((l, i) => {
    const total = i === lines.length - 1 ? remaining : Math.round(l.totalInclVat * factor * 100) / 100;
    remaining = Math.round((remaining - total) * 100) / 100;
    return { ...l, totalInclVat: total, unitPriceInclVat: Math.round((total / (l.quantity || 1)) * 100) / 100 };
  });
}

const SETTINGS_KEY = 'einvoice_settings';
/** Test ortamında kesilen faturalar ayrı etiketlenir; gerçek satışı "faturalandı" yapmaz */
const providerTag = (s: EInvoiceSettings) => (s.environment === 'PROD' ? 'TRENDYOL_EFATURAM' : 'TRENDYOL_EFATURAM_TEST');
const STALE_PENDING_MS = 5 * 60 * 1000;
const PASSWORD_MASK = '••••••••';

/** Pazaryeri siparişlerinin faturası pazaryeri tarafında kesilir; burada sadece dükkan/web kanalları */
const OWN_CHANNELS: RetailSaleChannel[] = ['STORE', 'PHONE', 'WHATSAPP', 'INSTAGRAM', 'WEBSITE', 'OTHER'];

const DEFAULT_SETTINGS: EInvoiceSettings = {
  provider: 'TRENDYOL_EFATURAM',
  active: false,
  environment: 'STAGE',
  email: '',
  password: '',
  firmId: '',
  userId: '',
  eArchiveSeries: 'TRD',
  eInvoiceSeries: 'TRD',
  autoIssue: false,
  issueOn: 'DELIVERED',
  vatRate: 20,
  webSiteUrl: 'https://www.erhanflowers.com',
  carrierName: '',
  carrierTaxId: '',
  defaultCity: '',
  defaultDistrict: '',
  defaultAddress: '',
  marketplacePlatforms: [],
};

@Injectable()
export class EInvoicesService {
  private readonly logger = new Logger(EInvoicesService.name);
  private autoRunning = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly provider: TrendyolEFaturamProvider,
    @Optional() private readonly n11Adapter: N11Adapter,
  ) {}

  // ─── Ayarlar ────────────────────────────────────────────────────────────

  private async loadSettings(): Promise<EInvoiceSettings> {
    const row = await this.prisma.appSetting.findUnique({ where: { key: SETTINGS_KEY } });
    if (!row) return { ...DEFAULT_SETTINGS };
    try {
      const stored = JSON.parse(row.value) as Partial<EInvoiceSettings> & Record<string, unknown>;
      const merged = { ...DEFAULT_SETTINGS, ...stored } as EInvoiceSettings & Record<string, unknown>;
      delete merged.firmCode;
      delete merged.username;
      return merged;
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  async getSettings() {
    const settings = await this.loadSettings();
    return {
      settings: { ...settings, password: settings.password ? PASSWORD_MASK : '' },
      providerReady: this.provider.ready,
      providerNotice: this.provider.ready ? null : this.provider.notReadyReason ?? null,
    };
  }

  async saveSettings(body: Partial<EInvoiceSettings>) {
    const current = await this.loadSettings();
    const str = (v: unknown, fallback: string) => (typeof v === 'string' ? v.trim() : fallback);
    const next: EInvoiceSettings = {
      ...current,
      active: typeof body.active === 'boolean' ? body.active : current.active,
      environment: body.environment === 'PROD' || body.environment === 'STAGE' ? body.environment : current.environment,
      password:
        typeof body.password === 'string' && body.password !== PASSWORD_MASK ? body.password.trim() : current.password,
      email: str(body.email, current.email).toLowerCase(),
      firmId: str(body.firmId, current.firmId),
      userId: str(body.userId, current.userId),
      webSiteUrl: str(body.webSiteUrl, current.webSiteUrl),
      carrierName: str(body.carrierName, current.carrierName),
      carrierTaxId: str(body.carrierTaxId, current.carrierTaxId).replace(/\D/g, ''),
      defaultCity: str(body.defaultCity, current.defaultCity),
      defaultDistrict: str(body.defaultDistrict, current.defaultDistrict),
      defaultAddress: str(body.defaultAddress, current.defaultAddress),
      eArchiveSeries: str(body.eArchiveSeries, current.eArchiveSeries).toUpperCase(),
      eInvoiceSeries: str(body.eInvoiceSeries, current.eInvoiceSeries).toUpperCase(),
      autoIssue: typeof body.autoIssue === 'boolean' ? body.autoIssue : current.autoIssue,
      issueOn: body.issueOn === 'SHIPPED' || body.issueOn === 'DELIVERED' ? body.issueOn : current.issueOn,
      vatRate: body.vatRate !== undefined && Number.isFinite(Number(body.vatRate)) ? Number(body.vatRate) : current.vatRate,
      marketplacePlatforms: Array.isArray(body.marketplacePlatforms)
        ? (body.marketplacePlatforms as string[]).map((p) => String(p).trim().toUpperCase()).filter(Boolean)
        : current.marketplacePlatforms,
    };
    for (const series of [next.eArchiveSeries, next.eInvoiceSeries]) {
      if (series && !/^[A-Z0-9]{3}$/.test(series)) {
        throw new BadRequestException('Fatura serisi 3 karakter olmalı (harf/rakam), örn. TRD.');
      }
    }
    await this.prisma.appSetting.upsert({
      where: { key: SETTINGS_KEY },
      update: { value: JSON.stringify(next) },
      create: { key: SETTINGS_KEY, value: JSON.stringify(next) },
    });
    return this.getSettings();
  }

  async testConnection() {
    return this.provider.testConnection(await this.loadSettings());
  }

  // ─── Faturasız satışlar ─────────────────────────────────────────────────

  private retailStatuses(issueOn: EInvoiceSettings['issueOn']): RetailSaleStatus[] {
    return issueOn === 'SHIPPED' ? ['OUT_FOR_DELIVERY', 'DELIVERED', 'COMPLETED'] : ['DELIVERED', 'COMPLETED'];
  }

  private webStatuses(issueOn: EInvoiceSettings['issueOn']): WebOrderStatus[] {
    return issueOn === 'SHIPPED' ? ['SHIPPED', 'DELIVERED'] : ['DELIVERED'];
  }

  async listPending(daysParam?: string | number): Promise<{ days: number; rows: PendingInvoiceRow[] }> {
    const days = Math.min(Math.max(Number(daysParam) || 90, 1), 365);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const settings = await this.loadSettings();

    const platforms = settings.marketplacePlatforms ?? [];
    const [sales, webOrders, marketplaceOrders, existing] = await Promise.all([
      this.prisma.retailSale.findMany({
        where: {
          channel: { in: OWN_CHANNELS },
          // Teslim edilmemiş (onaylı / hazırlanıyor…) satışlar da listelenir: Telefon Siparişi Gir'den kaydedilen müşteri faturaya düşsün
          status: { notIn: ['DRAFT', 'CANCELLED'] },
          invoiceStatus: 'WAITING',
          grandTotal: { gt: 0 },
          OR: [{ completedAt: { gte: since } }, { completedAt: null, createdAt: { gte: since } }],
        },
        select: {
          id: true, saleNumber: true, channel: true, grandTotal: true, completedAt: true, createdAt: true, status: true,
          customer: { select: { displayName: true, companyTitle: true, isEInvoicePayer: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 500,
      }),
      this.prisma.webOrder.findMany({
        where: { status: { in: this.webStatuses(settings.issueOn) }, createdAt: { gte: since }, grandTotal: { gt: 0 } },
        select: { id: true, orderNumber: true, grandTotal: true, createdAt: true, customerName: true, companyTitle: true, invoiceCorporate: true },
        orderBy: { createdAt: 'desc' },
        take: 500,
      }),
      platforms.length
        ? this.prisma.marketplaceOrder.findMany({
            where: {
              platform: { in: platforms },
              status: { notIn: ['Cancelled', 'CANCELLED', 'Returned', 'RETURNED', 'New', 'NEW', 'Waiting', 'WAITING', 'Processing', 'PROCESSING'] },
              totalAmount: { gt: 0 },
              // Tarihi gelmeyen siparişler (ör. Pazarama) kayıt tarihine göre
              OR: [{ orderDate: { gte: since } }, { orderDate: null, createdAt: { gte: since } }],
            },
            select: { id: true, orderNumber: true, platform: true, totalAmount: true, orderDate: true, createdAt: true, customerName: true },
            orderBy: { orderDate: 'desc' },
            take: 500,
          })
        : Promise.resolve([]),
      this.prisma.eInvoice.findMany({
        where: { sourceType: { in: ['RETAIL_SALE', 'WEB_ORDER', 'MARKETPLACE_ORDER'] } },
        select: { sourceType: true, sourceId: true, status: true, errorMessage: true, attempts: true, provider: true },
      }),
    ]);

    // Sadece aktif ortamda (test/canlı) kesilmiş kayıtlar satışı "faturalı" sayar
    const tag = providerTag(settings);
    const byKey = new Map(existing.filter((e) => e.provider === tag).map((e) => [`${e.sourceType}:${e.sourceId}`, e]));
    // "Faturalama" ile hariç tutulanlar her iki ortamda da listelenmez
    const skipped = new Set(existing.filter((e) => e.status === 'SKIPPED').map((e) => `${e.sourceType}:${e.sourceId}`));
    const rows: PendingInvoiceRow[] = [];

    const deliveredRetail: string[] = this.retailStatuses(settings.issueOn);
    for (const s of sales) {
      if (skipped.has(`RETAIL_SALE:${s.id}`)) continue;
      const inv = byKey.get(`RETAIL_SALE:${s.id}`);
      if (inv && inv.status !== 'ERROR') continue;
      rows.push({
        sourceType: 'RETAIL_SALE',
        sourceId: s.id,
        sourceNumber: s.saleNumber,
        channel: s.channel,
        customerName: s.customer.companyTitle || s.customer.displayName,
        amount: Number(s.grandTotal),
        invoiceType: s.customer.isEInvoicePayer ? 'E_FATURA' : 'E_ARSIV',
        date: s.completedAt ?? s.createdAt,
        lastError: inv?.errorMessage ?? null,
        attempts: inv?.attempts ?? 0,
        ...(deliveredRetail.includes(s.status) ? {} : { notDelivered: true }),
      });
    }
    for (const w of webOrders) {
      if (skipped.has(`WEB_ORDER:${w.id}`)) continue;
      const inv = byKey.get(`WEB_ORDER:${w.id}`);
      if (inv && inv.status !== 'ERROR') continue;
      rows.push({
        sourceType: 'WEB_ORDER',
        sourceId: w.id,
        sourceNumber: w.orderNumber,
        channel: 'WEB',
        customerName: (w.invoiceCorporate && w.companyTitle) || w.customerName,
        amount: Number(w.grandTotal),
        invoiceType: 'E_ARSIV',
        date: w.createdAt,
        lastError: inv?.errorMessage ?? null,
        attempts: inv?.attempts ?? 0,
      });
    }
    for (const m of marketplaceOrders) {
      if (skipped.has(`MARKETPLACE_ORDER:${m.id}`)) continue;
      const inv = byKey.get(`MARKETPLACE_ORDER:${m.id}`);
      if (inv && inv.status !== 'ERROR') continue;
      rows.push({
        sourceType: 'MARKETPLACE_ORDER',
        sourceId: m.id,
        sourceNumber: m.orderNumber,
        channel: m.platform,
        customerName: m.customerName || m.platform,
        amount: Number(m.totalAmount),
        invoiceType: 'E_ARSIV',
        date: m.orderDate ?? m.createdAt,
        lastError: inv?.errorMessage ?? null,
        attempts: inv?.attempts ?? 0,
      });
    }
    rows.sort((a, b) => b.date.getTime() - a.date.getTime());
    return { days, rows };
  }

  // ─── Kesilen faturalar ──────────────────────────────────────────────────

  async listInvoices(query: { status?: string; limit?: string; group?: string }) {
    const limit = Math.min(Math.max(Number(query.limit) || 100, 1), 500);
    const where: Prisma.EInvoiceWhereInput = query.status ? { status: query.status } : {};
    // Platform sekmesi: OWN = dükkan/telefon/WhatsApp/Instagram, WEB = web sitesi, diğerleri pazaryeri adı
    const group = String(query.group ?? '').trim().toUpperCase();
    if (group === 'OWN') {
      where.sourceType = 'RETAIL_SALE';
    } else if (group === 'WEB') {
      where.sourceType = 'WEB_ORDER';
    } else if (group) {
      where.sourceType = 'MARKETPLACE_ORDER';
      where.channel = group;
    }
    const [rows, total] = await Promise.all([
      this.prisma.eInvoice.findMany({ where, orderBy: { createdAt: 'desc' }, take: limit }),
      this.prisma.eInvoice.count({ where }),
    ]);
    return { total, rows: rows.map((r) => ({ ...r, amount: Number(r.amount) })) };
  }

  // ─── Fatura taslağı ─────────────────────────────────────────────────────

  async buildDraft(ref: SourceRef, settings?: EInvoiceSettings): Promise<EInvoiceDraft> {
    const s = settings ?? (await this.loadSettings());
    const vat = s.vatRate;
    const round = (n: number) => Math.round(n * 100) / 100;

    if (ref.sourceType === 'RETAIL_SALE') {
      const sale = await this.prisma.retailSale.findUnique({
        where: { id: ref.sourceId },
        include: {
          customer: true,
          address: true,
          items: { select: { productNameSnapshot: true, quantity: true, lineTotal: true } },
        },
      });
      if (!sale) throw new NotFoundException('Satış bulunamadı.');
      if (sale.status === 'CANCELLED') throw new BadRequestException('Satış iptal edilmiş; fatura kesilemez.');
      const c = sale.customer;
      // Satışa girilmiş ayrı fatura bilgisi (Telefon Siparişi Gir → Fatura Bilgileri) teslimat adresinin / müşteri kartının önüne geçer
      const inv = (sale.invoiceInfo && typeof sale.invoiceInfo === 'object' ? sale.invoiceInfo : {}) as Record<string, string | null>;
      const invoiceType = c.isEInvoicePayer ? 'E_FATURA' : 'E_ARSIV';
      const lines = sale.items.map((i) => {
        const qty = Number(i.quantity);
        const total = Number(i.lineTotal);
        return { name: i.productNameSnapshot, quantity: qty, unitPriceInclVat: qty ? round(total / qty) : total, vatRate: vat, totalInclVat: total };
      });
      if (Number(sale.deliveryFee) > 0) {
        lines.push({ name: 'Teslimat Ücreti', quantity: 1, unitPriceInclVat: Number(sale.deliveryFee), vatRate: vat, totalInclVat: Number(sale.deliveryFee) });
      }
      return {
        sourceType: 'RETAIL_SALE',
        sourceId: sale.id,
        sourceNumber: sale.saleNumber,
        retailChannel: sale.channel,
        invoiceType,
        series: invoiceType === 'E_FATURA' ? s.eInvoiceSeries : s.eArchiveSeries,
        issueDate: new Date(),
        orderDate: sale.orderDate ?? sale.createdAt,
        currency: sale.currency,
        buyer: {
          name: inv.companyTitle || c.companyTitle || c.displayName,
          vknTckn: inv.taxNumber || c.taxNumber || c.nationalId || null,
          taxOffice: inv.taxNumber ? inv.taxOffice ?? null : c.taxOffice,
          email: c.email,
          phone: c.phone,
          address: inv.address || (sale.address?.fullAddress ?? null),
          city: inv.address ? inv.city ?? null : sale.address?.city ?? null,
          district: inv.address ? inv.district ?? null : sale.address?.district ?? null,
          postalCode: sale.address?.postalCode ?? null,
        },
        internetSale: null,
        lines,
        totalInclVat: Number(sale.grandTotal),
      };
    }

    if (ref.sourceType === 'MARKETPLACE_ORDER') {
      const order = await this.prisma.marketplaceOrder.findUnique({ where: { id: ref.sourceId }, include: { items: true } });
      if (!order) throw new NotFoundException('Pazaryeri siparişi bulunamadı.');
      if (['Cancelled', 'CANCELLED'].includes(order.status)) throw new BadRequestException('Sipariş iptal edilmiş; fatura kesilemez.');
      const rawLines = order.items
        .map((i) => ({
          name: i.productName || `${order.platform} Ürünü`,
          quantity: Number(i.quantity) || 1,
          unitPriceInclVat: round(Number(i.unitPrice) || Number(i.totalPrice) / (Number(i.quantity) || 1)),
          vatRate: vat,
          totalInclVat: Number(i.totalPrice) || Number(i.unitPrice) * (Number(i.quantity) || 1),
        }))
        .filter((l) => l.totalInclVat > 0);
      // Fallback: items fiyatsızsa order.totalAmount'tan tek satır oluştur
      const lines = rawLines.length > 0
        ? rawLines
        : [{ name: `${order.platform} Siparişi #${order.orderNumber}`, quantity: 1, unitPriceInclVat: round(Number(order.totalAmount)), vatRate: vat, totalInclVat: Number(order.totalAmount) }];
      const raw = order.rawPayload as Record<string, unknown> | null;
      // Fatura tutarı HESAPLANMAZ: pazaryerinin bildirdiği satıcı fatura tutarı kullanılır. Yoksa fatura kesilmez.
      const reported = platformInvoiceAmount(order.platform, raw);
      if (!reported || !(reported.amount > 0)) {
        const amounts = [...amountFields(raw, ''), ...amountFields(rawLinesOf(raw)?.[0] ?? null, 'satır.')].slice(0, 40).join(', ');
        throw new BadRequestException(
          `${order.platform} bu sipariş için satıcı fatura tutarı tanımlı değil; tahminle fatura kesilmez. Faturayı pazaryeri panelindeki fatura tutarıyla portaldan kesin. (Gelen tutarlar: ${amounts || 'yok'})`,
        );
      }
      const invoiceTotal = round(reported.amount);
      const itemsGross = round(lines.reduce((a, l) => a + l.totalInclVat, 0));
      const cargo = Number(order.cargoAmount) > 0 ? Number(order.cargoAmount) : 0;
      // Kargo müşteriden alındıysa ve bildirilen tutarın içindeyse ayrı satır; değilse sadece ürünler
      const cargoInside = cargo > 0 && invoiceTotal >= itemsGross + cargo - 0.01;
      const goodsTotal = round(invoiceTotal - (cargoInside ? cargo : 0));
      if (goodsTotal > itemsGross + 1) {
        throw new BadRequestException(
          `${order.platform} fatura tutarı (${formatTl(invoiceTotal)} TL) ürünlerin liste fiyatından (${formatTl(itemsGross)} TL) yüksek; tutarsız veri, fatura kesilmedi.`,
        );
      }
      if (goodsTotal < itemsGross * 0.5) {
        throw new BadRequestException(
          `${order.platform} fatura tutarı (${formatTl(invoiceTotal)} TL) ürünlerin liste fiyatının (${formatTl(itemsGross)} TL) yarısından az; tutar doğrulanamadı, fatura kesilmedi. Pazaryeri panelindeki mağaza fatura tutarını kontrol edin.`,
        );
      }
      // KDV oranı pazaryeri ilanındaki orandan (N11 ilanları %10); bulunamazsa ayardaki oran
      const rawOrderLines = rawLinesOf(raw);
      const vatFitted = lines.map((l, i) => {
        const rate = reported.vatRate ?? platformLineVat(order.platform, rawOrderLines && rawOrderLines.length === lines.length ? rawOrderLines[i] : rawOrderLines?.[0]);
        return rate === null ? l : { ...l, vatRate: rate };
      });
      const finalLines = fitLinesToTotal(vatFitted, goodsTotal);
      if (cargoInside) finalLines.push({ name: 'Kargo Bedeli', quantity: 1, unitPriceInclVat: cargo, vatRate: vat, totalInclVat: cargo });
      const discount = round(itemsGross - goodsTotal);
      const notes: string[] = [];
      if (discount > 0.009) notes.push(`${order.platform.toUpperCase() === 'PAZARAMA' ? 'Pazarama indirimi' : 'Mağaza indirimi'} ${formatTl(discount)} TL satır tutarlarından düşülmüştür.`);
      const agent = PAYMENT_AGENT_NOTES[order.platform.toUpperCase()];
      if (agent) notes.push(agent);
      const rawAddr = (raw?.deliveryAddress ?? raw?.shippingAddress ?? null) as Record<string, unknown> | null;
      return {
        sourceType: 'MARKETPLACE_ORDER',
        sourceId: order.id,
        sourceNumber: order.orderNumber,
        invoiceType: 'E_ARSIV',
        series: s.eArchiveSeries,
        issueDate: new Date(),
        orderDate: order.orderDate ?? order.createdAt,
        currency: order.currency,
        buyer: {
          name: order.customerName || order.platform,
          vknTckn: null,
          taxOffice: null,
          email: order.customerEmail,
          phone: null,
          address: withNeighborhood(rawAddr) ?? (s.defaultAddress || null),
          city: ((rawAddr?.city as string | null) ?? s.defaultCity) || null,
          district: ((rawAddr?.district as string | null) ?? s.defaultDistrict) || null,
          postalCode: (rawAddr?.postalCode as string | null) ?? null,
        },
        internetSale: {
          paymentMeans: 'OTHER',
          paymentDate: order.orderDate ?? order.createdAt,
          shippedAt: order.updatedAt,
          paymentAgent: order.platform, // IDEFIX, TRENDYOL, N11 vb. — API zorunlu
        },
        lines: finalLines,
        totalInclVat: invoiceTotal,
        notes,
      };
    }

    const order = await this.prisma.webOrder.findUnique({ where: { id: ref.sourceId }, include: { items: true } });
    if (!order) throw new NotFoundException('Web siparişi bulunamadı.');
    if (order.status === 'CANCELLED') throw new BadRequestException('Sipariş iptal edilmiş; fatura kesilemez.');
    const lines = order.items.map((i) => ({
      name: i.productName, quantity: i.quantity, unitPriceInclVat: Number(i.unitPrice), vatRate: vat, totalInclVat: Number(i.lineTotal),
    }));
    const itemsTotal = lines.reduce((sum, l) => sum + l.totalInclVat, 0);
    const extra = round(Number(order.grandTotal) - itemsTotal);
    if (extra > 0) lines.push({ name: 'Kargo / Hizmet Bedeli', quantity: 1, unitPriceInclVat: extra, vatRate: vat, totalInclVat: extra });
    const corporate = order.invoiceCorporate && !!order.taxNumber;
    return {
      sourceType: 'WEB_ORDER',
      sourceId: order.id,
      sourceNumber: order.orderNumber,
      invoiceType: 'E_ARSIV',
      series: s.eArchiveSeries,
      issueDate: new Date(),
      orderDate: order.createdAt,
      currency: 'TRY',
      buyer: {
        name: (corporate && order.companyTitle) || order.customerName,
        vknTckn: corporate ? order.taxNumber : order.tcKimlik,
        taxOffice: corporate ? order.taxOffice : null,
        email: order.customerEmail,
        phone: order.customerPhone,
        address: order.address,
        city: order.city,
        district: order.district,
        postalCode: order.postalCode,
      },
      internetSale: {
        paymentMeans: order.paymentMethod === 'ONLINE' ? 'CREDIT_CARD' : order.paymentMethod === 'EFT' ? 'EFT' : 'OTHER',
        paymentDate: order.paidAt,
        shippedAt: order.updatedAt,
      },
      lines,
      totalInclVat: Number(order.grandTotal),
    };
  }

  // ─── Fatura kesme ───────────────────────────────────────────────────────

  private assertReady(settings: EInvoiceSettings) {
    if (!this.provider.ready) throw new BadRequestException(this.provider.notReadyReason);
    if (!settings.active) throw new BadRequestException('e-Dönüşüm entegrasyonu pasif. Önce ayarlardan aktif edin.');
  }

  async issue(body: { items?: SourceRef[]; all?: boolean; days?: number }) {
    const settings = await this.loadSettings();
    this.assertReady(settings);
    let refs: SourceRef[] = (body.items ?? []).filter(
      (r) => (['RETAIL_SALE', 'WEB_ORDER', 'MARKETPLACE_ORDER'] as string[]).includes(r.sourceType) && Number.isInteger(Number(r.sourceId)),
    );
    if (body.all) {
      const pending = await this.listPending(body.days);
      refs = pending.rows.filter((r) => !r.notDelivered).map((r) => ({ sourceType: r.sourceType, sourceId: r.sourceId }));
    }
    if (!refs.length) throw new BadRequestException('Faturalanacak satış seçilmedi.');
    return this.issueMany(refs, settings);
  }

  /** Satışı faturalamadan çıkar (deneme/iptal satışlar). Kesilmiş canlı fatura varsa izin verilmez */
  async skip(body: { sourceType?: string; sourceId?: number; sourceNumber?: string; customerName?: string; amount?: number }) {
    const sourceType = body.sourceType === 'WEB_ORDER' ? 'WEB_ORDER' : 'RETAIL_SALE';
    const sourceId = Number(body.sourceId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) throw new BadRequestException('Satış seçilmedi.');
    const key = { sourceType_sourceId: { sourceType, sourceId } };
    const existing = await this.prisma.eInvoice.findUnique({ where: key });
    if (existing?.status === 'ISSUED' && existing.provider === 'TRENDYOL_EFATURAM') {
      throw new BadRequestException('Bu satışın canlı faturası kesilmiş; faturalamadan çıkarılamaz.');
    }
    const data = {
      status: 'SKIPPED',
      errorMessage: null,
      sourceNumber: String(body.sourceNumber ?? existing?.sourceNumber ?? `${sourceType}#${sourceId}`),
      customerName: body.customerName ?? existing?.customerName ?? null,
      amount: new Prisma.Decimal(Number(body.amount ?? existing?.amount ?? 0)),
    };
    await this.prisma.eInvoice.upsert({ where: key, create: { ...data, sourceType, sourceId }, update: data });
    return { ok: true };
  }

  /** Faturalama dışı bırakılanı geri al → tekrar faturasız listesine döner */
  async unskip(id: number) {
    const inv = await this.prisma.eInvoice.findUnique({ where: { id } });
    if (!inv || inv.status !== 'SKIPPED') throw new BadRequestException('Bu kayıt faturalama dışı değil.');
    await this.prisma.eInvoice.delete({ where: { id } });
    return { ok: true };
  }

  /**
   * Fatura kaydını sil → sipariş bekleyenler listesine düşer (portalda iptal edilen faturalar için).
   * MÜKERRER FATURA KORUMASI: canlı (gerçek) kesilmiş faturanın kaydı, e-Faturam portalı faturanın İPTAL
   * edildiğini (statü 305) ya da hiç oluşmadığını söylemeden silinmez. Aksi halde aynı siparişe ikinci fatura
   * kesilir ve KDV iki kez ödenir.
   */
  async cancelInvoice(id: number) {
    const inv = await this.prisma.eInvoice.findUnique({ where: { id } });
    if (!inv) throw new NotFoundException('Fatura kaydı bulunamadı.');
    const live = inv.provider === 'TRENDYOL_EFATURAM';
    let portalStatus: string | null = null;
    if (live && (inv.status === 'ISSUED' || (inv.status === 'CANCELLED' && inv.providerRef))) {
      if (!inv.providerRef) throw new BadRequestException('Bu faturanın ETTN bilgisi yok; portalda durumu doğrulanamadığı için kayıt silinemez.');
      const settings = await this.loadSettings();
      const primary: 'E_ARSIV' | 'E_FATURA' = inv.invoiceType === 'E_FATURA' ? 'E_FATURA' : 'E_ARSIV';
      const other: 'E_ARSIV' | 'E_FATURA' = primary === 'E_FATURA' ? 'E_ARSIV' : 'E_FATURA';
      let st: number | 'NOT_FOUND';
      try {
        st = await this.provider.documentStatus(settings, inv.providerRef, primary);
        if (st === 'NOT_FOUND') st = await this.provider.documentStatus(settings, inv.providerRef, other);
      } catch (e) {
        throw new BadRequestException(`Fatura e-Faturam'da hâlâ geçerli mi doğrulanamadı, kayıt silinmedi: ${(e as Error).message}`);
      }
      const voidStatuses = [305, 29, 405];
      if (st !== 'NOT_FOUND' && !voidStatuses.includes(st)) {
        throw new BadRequestException(
          `${inv.sourceNumber} faturası (${inv.invoiceNumber ?? inv.providerRef}) e-Faturam'da hâlâ GEÇERLİ (statü ${st}). ` +
          `Önce e-Faturam portalında iptal edin${primary === 'E_FATURA' ? ' (e-Fatura iptal edilemez; iade faturası kesilir, kayıt silinmez)' : ''}. ` +
          'İptal edilmemiş fatura silinirse aynı siparişe ikinci fatura kesilir ve KDV iki kez ödenir.',
        );
      }
      portalStatus = String(st);
    }
    // Silinen kaydın izi kalsın (ETTN, fatura no, portal durumu)
    try {
      const key = 'einvoice_deleted_log';
      const row = await this.prisma.appSetting.findUnique({ where: { key } });
      let log: unknown[] = [];
      try { const parsed = row?.value ? JSON.parse(row.value) : []; if (Array.isArray(parsed)) log = parsed; } catch { /* boş */ }
      log.unshift({
        at: new Date().toISOString(), id: inv.id, sourceType: inv.sourceType, sourceId: inv.sourceId, sourceNumber: inv.sourceNumber,
        provider: inv.provider, status: inv.status, invoiceNumber: inv.invoiceNumber, providerRef: inv.providerRef,
        amount: inv.amount?.toString() ?? null, portalStatus,
      });
      const value = JSON.stringify(log.slice(0, 500));
      await this.prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
    } catch { /* kayıt tutulamasa da silme engellenmez */ }
    await this.prisma.eInvoice.delete({ where: { id } });
    return { deleted: true, sourceType: inv.sourceType, sourceId: inv.sourceId };
  }

  async retry(id: number) {
    const inv = await this.prisma.eInvoice.findUnique({ where: { id } });
    if (!inv) throw new NotFoundException('Fatura kaydı bulunamadı.');
    if (inv.status === 'ISSUED') throw new BadRequestException('Bu fatura zaten kesilmiş.');
    if (inv.status === 'CANCELLED' || inv.status === 'SKIPPED') throw new BadRequestException('Bu satış faturalanmayacak olarak işaretli.');
    const settings = await this.loadSettings();
    this.assertReady(settings);
    return this.issueMany([{ sourceType: inv.sourceType as SourceType, sourceId: inv.sourceId }], settings);
  }

  private async issueMany(refs: SourceRef[], settings: EInvoiceSettings) {
    let issued = 0;
    let failed = 0;
    const errors: Array<SourceRef & { message: string }> = [];
    for (const ref of refs) {
      const ok = await this.issueOne(ref, settings);
      if (ok) issued++;
      else {
        failed++;
        // Ekranda gerçek nedeni göstermek için kaydın hata mesajı
        const rec = await this.prisma.eInvoice.findUnique({
          where: { sourceType_sourceId: { sourceType: ref.sourceType, sourceId: ref.sourceId } },
          select: { errorMessage: true, status: true },
        }).catch(() => null);
        errors.push({ ...ref, message: rec?.errorMessage || (rec?.status === 'PENDING' ? 'Aynı satış için başka bir kesim sürüyor; birazdan e-Dönüşüm sayfasına bakın.' : 'Bilinmeyen hata') });
      }
    }
    return { issued, failed, errors };
  }

  /** Bu siparişe daha önce canlıda verilmiş ETTN'ler (mevcut kayıt + silinen kayıtlar günlüğü) */
  private async priorLiveUuids(ref: SourceRef, existingRef: string | null) {
    const out: Array<{ uuid: string; type: 'E_ARSIV' | 'E_FATURA' | null }> = [];
    if (existingRef) out.push({ uuid: existingRef, type: null });
    try {
      const row = await this.prisma.appSetting.findUnique({ where: { key: 'einvoice_deleted_log' } });
      const log = row?.value ? (JSON.parse(row.value) as Array<Record<string, unknown>>) : [];
      for (const e of Array.isArray(log) ? log : []) {
        if (e.sourceType === ref.sourceType && Number(e.sourceId) === ref.sourceId && e.provider === 'TRENDYOL_EFATURAM' && typeof e.providerRef === 'string') {
          out.push({ uuid: e.providerRef, type: null });
        }
      }
    } catch { /* günlük okunamazsa sadece mevcut kayıt */ }
    // Aynı ETTN tekrar gönderilecekse de önce portala sorulur (önceki deneme aslında kesilmiş olabilir)
    const seen = new Set<string>();
    return out.filter((x) => {
      if (!x.uuid || seen.has(x.uuid)) return false;
      seen.add(x.uuid);
      return true;
    });
  }

  /** e-Faturam'da bu ETTN geçerli bir fatura mı (iptal 305 / hatalı 29-405 / yok değil) */
  private async portalState(settings: EInvoiceSettings, uuid: string, hint: 'E_ARSIV' | 'E_FATURA' | null): Promise<{ valid: boolean; type: 'E_ARSIV' | 'E_FATURA' }> {
    const order: Array<'E_ARSIV' | 'E_FATURA'> = hint === 'E_FATURA' ? ['E_FATURA', 'E_ARSIV'] : ['E_ARSIV', 'E_FATURA'];
    for (const t of order) {
      try {
        const st = await this.provider.documentStatus(settings, uuid, t);
        if (st === 'NOT_FOUND') continue;
        return { valid: ![305, 29, 405].includes(st), type: t };
      } catch { /* sorgu başarısız: aynı ETTN ile gönderim zaten 409 korumalı */ }
    }
    return { valid: false, type: hint ?? 'E_ARSIV' };
  }

  private async issueOne(ref: SourceRef, settings: EInvoiceSettings): Promise<boolean> {
    const key = { sourceType_sourceId: { sourceType: ref.sourceType, sourceId: ref.sourceId } };
    const existing = await this.prisma.eInvoice.findUnique({ where: key });
    const tag = providerTag(settings);
    if (existing?.status === 'SKIPPED') return false;
    const sameEnv = existing?.provider === tag;
    if (existing && sameEnv && existing.status === 'ISSUED') return true;
    // Canlıda kesilmiş fatura her ortamda "kesilmiş" sayılır (ayar TEST'e alınıp geri dönülse de ikinci fatura kesilmez)
    if (existing && existing.status === 'ISSUED' && existing.provider === 'TRENDYOL_EFATURAM') return true;
    if (existing && sameEnv && existing.status === 'PENDING' && Date.now() - existing.updatedAt.getTime() < STALE_PENDING_MS) return false;

    let draft: EInvoiceDraft;
    try {
      draft = await this.buildDraft(ref, settings);
    } catch (e) {
      const message = `Fatura taslağı oluşturulamadı: ${(e as Error).message}`;
      this.logger.warn(`${ref.sourceType}#${ref.sourceId} ${message}`);
      await this.prisma.eInvoice.upsert({
        where: key,
        create: { provider: tag, sourceType: ref.sourceType, sourceId: ref.sourceId, sourceNumber: `${ref.sourceType}#${ref.sourceId}`, status: 'ERROR', errorMessage: message, attempts: 1 },
        update: { provider: tag, status: 'ERROR', errorMessage: message, attempts: sameEnv ? { increment: 1 } : 1 },
      });
      return false;
    }

    const channel: string | null = draft.sourceType === 'MARKETPLACE_ORDER'
      ? (draft.internetSale?.paymentAgent ?? null)
      : draft.sourceType === 'WEB_ORDER' ? 'WEB'
      : (draft as any).retailChannel ?? null;
    const base = {
      provider: tag,
      sourceNumber: draft.sourceNumber,
      customerName: draft.buyer.name,
      amount: new Prisma.Decimal(draft.totalInclVat),
      invoiceType: draft.invoiceType,
      status: 'PENDING',
      errorMessage: null,
      ...(channel ? { channel } : {}),
    };
    // ETTN (UUID) kayıt başına bir kez üretilir; tekrar denemelerde aynı ETTN gider, fatura iki kez kesilmez
    const documentUuid = (sameEnv && existing?.status !== 'ISSUED' && existing?.providerRef) || randomUUID();
    // Kaydı ATOMİK sahiplen: aynı anda iki kesim (otomatik cron + elle tık, çift tık) aynı siparişe iki ayrı
    // ETTN ile fatura göndermesin. Kayıt yoksa oluştur (çakışırsa diğeri kazanır), varsa sadece okuduğumuz
    // haliyle değişmemişse güncelle.
    let record: { id: number };
    if (!existing) {
      try {
        record = await this.prisma.eInvoice.create({
          data: { ...base, providerRef: documentUuid, sourceType: ref.sourceType, sourceId: ref.sourceId, attempts: 1 },
          select: { id: true },
        });
      } catch {
        this.logger.warn(`${ref.sourceType}#${ref.sourceId} aynı anda başka bir kesim başladı, bu deneme atlandı.`);
        return false;
      }
    } else {
      const claimed = await this.prisma.eInvoice.updateMany({
        where: { id: existing.id, status: existing.status, updatedAt: existing.updatedAt },
        data: { ...base, providerRef: documentUuid, invoiceNumber: null, pdfUrl: null, issuedAt: null, attempts: sameEnv ? { increment: 1 } : 1 },
      });
      if (claimed.count !== 1) {
        this.logger.warn(`${ref.sourceType}#${ref.sourceId} aynı anda başka bir kesim başladı, bu deneme atlandı.`);
        return false;
      }
      record = { id: existing.id };
    }

    // e-Faturam'dan gelen bilgiyle karar: bu siparişin daha önce gönderilmiş bir faturası portalda GEÇERLİ ise
    // yeni fatura gönderilmez, o fatura bu siparişin faturası olarak kaydedilir (tekrar kesim = çift KDV olmasın)
    if (tag === 'TRENDYOL_EFATURAM') {
      const prior = await this.priorLiveUuids(ref, existing?.providerRef ?? null);
      for (const p of prior) {
        const state = await this.portalState(settings, p.uuid, p.type);
        if (state.valid) {
          await this.prisma.eInvoice.update({
            where: { id: record.id },
            data: {
              status: 'ISSUED', providerRef: p.uuid, invoiceType: state.type, invoiceNumber: `ETTN ${p.uuid}`,
              issuedAt: new Date(), errorMessage: 'Bu siparişin faturası e-Faturam\'da zaten var; yeni fatura kesilmedi, mevcut fatura bağlandı.',
            },
          });
          this.logger.warn(`${ref.sourceType}#${ref.sourceId} e-Faturam'da geçerli fatura bulundu (${p.uuid}); tekrar kesilmedi.`);
          return true;
        }
      }
    }

    try {
      const result = await this.provider.issue(settings, draft, documentUuid);
      await this.prisma.eInvoice.update({
        where: { id: record.id },
        data: {
          status: 'ISSUED',
          ...(result.invoiceType ? { invoiceType: result.invoiceType } : {}),
          invoiceNumber: result.invoiceNumber,
          providerRef: result.providerRef ?? documentUuid,
          pdfUrl: result.pdfUrl ?? null,
          issuedAt: new Date(),
          errorMessage: null,
        },
      });
      if (ref.sourceType === 'RETAIL_SALE' && settings.environment === 'PROD') {
        await this.prisma.retailSale.update({
          where: { id: ref.sourceId },
          data: {
            invoiceStatus: (result.invoiceType ?? draft.invoiceType) === 'E_FATURA' ? 'E_INVOICE' : 'E_ARCHIVE',
            invoiceNote: `${(result.invoiceType ?? draft.invoiceType) === 'E_FATURA' ? 'e-Fatura' : 'e-Arşiv'} ${result.invoiceNumber}`,
          },
        });
      }
      // N11 siparişleri için fatura otomatik yükle
      if (ref.sourceType === 'MARKETPLACE_ORDER' && result.invoiceNumber && this.n11Adapter) {
        const order = await this.prisma.marketplaceOrder.findUnique({
          where: { id: ref.sourceId },
          select: { platform: true, externalOrderId: true, orderDate: true },
        });
        if (order?.platform === 'N11' && order.externalOrderId) {
          const invoiceDate = (order.orderDate ?? new Date()).toISOString().slice(0, 10);
          const uploadResult = await this.n11Adapter.uploadInvoice({
            packageId: order.externalOrderId,
            invoiceNumber: result.invoiceNumber,
            invoiceDate,
            totalAmount: draft.totalInclVat, // kesilen fatura tutarı (indirim düşülmüş)
          });
          if (!uploadResult.ok) {
            this.logger.warn(`N11 fatura yükleme başarısız (sipariş ${order.externalOrderId}): ${uploadResult.message}`);
            // Fatura kesildi ama N11'e gitmedi: ekranda görünsün (N11 panelinden elle yüklenmeli)
            await this.prisma.eInvoice.update({
              where: { id: record.id },
              data: { errorMessage: `N11'e otomatik yüklenemedi — N11 panelinden elle yükleyin. ${uploadResult.message}`.slice(0, 1000) },
            }).catch(() => undefined);
          } else {
            this.logger.log(`N11 fatura yüklendi: sipariş ${order.externalOrderId}, fatura ${result.invoiceNumber}`);
          }
        }
      }
      return true;
    } catch (e) {
      const message = (e as Error).message || 'Bilinmeyen hata';
      await this.prisma.eInvoice.update({ where: { id: record.id }, data: { status: 'ERROR', errorMessage: message } });
      this.logger.warn(`Fatura kesilemedi ${ref.sourceType}#${ref.sourceId}: ${message}`);
      return false;
    }
  }

  async pdf(id: number) {
    const inv = await this.prisma.eInvoice.findUnique({ where: { id } });
    if (!inv) throw new NotFoundException('Fatura kaydı bulunamadı.');
    if (inv.status !== 'ISSUED' || !inv.providerRef) throw new BadRequestException('Bu fatura henüz kesilmemiş.');
    if (inv.pdfUrl) return { url: inv.pdfUrl };
    const settings = await this.loadSettings();
    try {
      const url = await this.provider.pdfUrl(settings, inv.providerRef, inv.invoiceType === 'E_FATURA' ? 'E_FATURA' : 'E_ARSIV');
      await this.prisma.eInvoice.update({ where: { id }, data: { pdfUrl: url } });
      return { url };
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
  }

  // ─── İade → otomatik fatura iptali (her 30 dk) ─────────────────────────

  /** İade/iptal olan siparişin (pazaryeri, dükkan/telefon, web) canlı faturası: e-Arşiv → e-Faturam'da iptal; e-Fatura → iade faturası uyarısı */
  @Cron('*/30 * * * *')
  async cancelReturnedInvoices() {
    const settings = await this.loadSettings();
    if (!settings.active || settings.environment !== 'PROD' || !this.provider.ready) return;
    const issued = await this.prisma.eInvoice.findMany({
      where: { status: 'ISSUED', provider: 'TRENDYOL_EFATURAM' },
      select: { id: true, sourceType: true, sourceId: true, providerRef: true, sourceNumber: true, invoiceType: true, errorMessage: true },
    });
    if (!issued.length) return;
    const ids = (t: string) => issued.filter((i) => i.sourceType === t).map((i) => i.sourceId);
    const RETURN_RE = /cancel|iptal|return|iade|refund|undeliver/i;
    const [mp, retail, web] = await Promise.all([
      this.prisma.marketplaceOrder.findMany({ where: { id: { in: ids('MARKETPLACE_ORDER') } }, select: { id: true, status: true } }),
      this.prisma.retailSale.findMany({ where: { id: { in: ids('RETAIL_SALE') }, status: 'CANCELLED' }, select: { id: true } }),
      this.prisma.webOrder.findMany({ where: { id: { in: ids('WEB_ORDER') }, status: 'CANCELLED' }, select: { id: true } }),
    ]);
    const returned = new Set<string>([
      ...mp.filter((o) => RETURN_RE.test(String(o.status ?? ''))).map((o) => `MARKETPLACE_ORDER:${o.id}`),
      ...retail.map((o) => `RETAIL_SALE:${o.id}`),
      ...web.map((o) => `WEB_ORDER:${o.id}`),
    ]);
    for (const inv of issued) {
      if (!returned.has(`${inv.sourceType}:${inv.sourceId}`)) continue;
      await this.voidIssued(inv, settings, 'otomatik').catch((e) => this.logger.warn(`İade faturası iptali ${inv.sourceNumber}: ${(e as Error).message}`));
    }
  }

  /** Elle: iade gelen siparişin faturasını e-Faturam'da iptal et (ekrandaki "e-Faturam'da İptal Et") */
  async voidInvoice(id: number) {
    const inv = await this.prisma.eInvoice.findUnique({ where: { id } });
    if (!inv) throw new NotFoundException('Fatura kaydı bulunamadı.');
    if (inv.status !== 'ISSUED') throw new BadRequestException('Sadece kesilmiş fatura iptal edilebilir.');
    if (inv.provider !== 'TRENDYOL_EFATURAM') {
      await this.prisma.eInvoice.update({ where: { id }, data: { status: 'CANCELLED', errorMessage: 'Test faturası iptal edildi (gerçek değil).' } });
      return { ok: true, message: 'Test faturası iptal edildi.' };
    }
    const settings = await this.loadSettings();
    return this.voidIssued(inv, settings, 'elle');
  }

  private async voidIssued(
    inv: { id: number; providerRef: string | null; sourceNumber: string | null; invoiceType: string | null; errorMessage?: string | null },
    settings: EInvoiceSettings,
    by: string,
  ): Promise<{ ok: boolean; message: string }> {
    if (!inv.providerRef) {
      const message = 'ETTN yok; faturayı e-Faturam portalından iptal edin.';
      await this.prisma.eInvoice.update({ where: { id: inv.id }, data: { errorMessage: `İade/iptal: ${message}` } });
      return { ok: false, message };
    }
    const state = await this.portalState(settings, inv.providerRef, inv.invoiceType === 'E_FATURA' ? 'E_FATURA' : null);
    if (state.type === 'E_FATURA' && state.valid) {
      const message = 'e-Fatura iptal edilemez: alıcıya İADE FATURASI kesilmeli (alıcı kendi sisteminden iade faturası keser ya da reddeder).';
      if (inv.errorMessage !== `İade/iptal: ${message}`) {
        await this.prisma.eInvoice.update({ where: { id: inv.id }, data: { errorMessage: `İade/iptal: ${message}` } });
      }
      return { ok: false, message };
    }
    const result = state.valid ? await this.provider.cancel(settings, inv.providerRef) : { ok: true, message: 'Fatura portalda zaten geçersiz/iptal.' };
    await this.prisma.eInvoice.update({
      where: { id: inv.id },
      data: result.ok
        ? { status: 'CANCELLED', errorMessage: `İade/iptal nedeniyle iptal (${by}): ${result.message}` }
        : { errorMessage: `İade/iptal var ama e-Faturam'da iptal edilemedi — portaldan iptal edin. ${result.message}`.slice(0, 1000) },
    });
    this.logger.log(`Fatura iptali ${inv.sourceNumber}: ${result.ok ? 'başarılı' : result.message}`);
    return result;
  }

  // ─── Otomatik kesim (15 dk) ─────────────────────────────────────────────

  @Cron('*/15 * * * *')
  async autoIssue() {
    if (!this.provider.ready || this.autoRunning) return;
    const settings = await this.loadSettings();
    // Otomatik kesim sadece canlı ortamda çalışır
    if (!settings.active || !settings.autoIssue || settings.environment !== 'PROD') return;
    this.autoRunning = true;
    try {
      const pending = await this.listPending(7);
      // Aynı satışı sürekli denememek için 3 başarısız denemeden sonra otomatik kesim durur (elle "Tekrar Dene")
      const refs = pending.rows
        .filter((r) => r.attempts < 3 && !r.notDelivered)
        .map((r) => ({ sourceType: r.sourceType, sourceId: r.sourceId }));
      if (!refs.length) return;
      const result = await this.issueMany(refs, settings);
      this.logger.log(`Otomatik fatura: ${result.issued} kesildi, ${result.failed} hata`);
    } catch (e) {
      this.logger.error(`Otomatik fatura hatası: ${(e as Error).message}`);
    } finally {
      this.autoRunning = false;
    }
  }
}
