import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../generated/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { TrendyolScraperService } from '../market-intelligence/trendyol-scraper.service';
import { IntegrationsService } from '../integrations/integrations.service';
import {
  BambooPricingSettings,
  DEFAULT_BAMBOO_PRICING,
  bambooPriceTable,
  bambooSeriesSizes,
  classifyBambooName,
  compareAnchor,
  isMarketSingleBamboo,
  normalizeBambooPricing,
  parseSizeCm,
  referenceCurve,
} from '../common/bamboo-series';

const SETTINGS_KEY = 'bamboo_single_pricing';
const MARKET_KEY = 'bamboo_single_market';
const CARGO_KEY = 'bamboo_single_cargo';
// Bu seriden açılan ilanlar (boy → variantId). 2. adım (ilan açma) buraya yazar; dolu boy bir daha açılmaz.
export const SERIES_MAP_KEY = 'bamboo_series_map';
const DEFAULT_MARKET_KEYWORDS = ['yapay bambu saksısız', 'yapay bambu ağacı', 'yapay bambu çubuğu', 'yapay bambu 150 cm', 'yapay bambu 200 cm'];

type MarketItem = { name: string; brand: string | null; seller: string | null; price: number; size: number; url: string | null; favorites: number; keyword: string };
type MarketSnapshot = { fetchedAt: string; keywords: string[]; failed: string[]; items: MarketItem[] };
type CargoItem = { size: number; amount: number; desi: number; orderNumber: string };
type CargoSnapshot = { fetchedAt: string; days: number; invoices: number; shipments: number; matched: number; errors: string[]; items: CargoItem[] };

type Listing = {
  variantId: number;
  barcode: string;
  modelCode: string | null;
  productName: string;
  status: string;
  size: number | null;
  trendyolSalePrice: number;
  n11SalePrice: number;
  hepsiburadaSalePrice: number;
  stockQuantity: number;
  imageCount: number;
  trendyolProductUrl: string | null;
  sold: number;
  favorites: number;
  ratings: number;
  statsSyncedAt: Date | null;
  channels: Record<string, 'SUCCESS' | 'FAILED'>;
  recipeCost: number | null;
};

// Tekli bambu (saksısız) 50–250 cm boy serisi (10'ar cm, her boy ayrı ilan) — 1. adım: SADECE OKUMA.
// Erhan Flowers ilanlarını tarar, 21 boyla eşleştirir; fiyatı maliyet (gövde + yaprak + işçilik + paketleme, kargo),
// bizim mevcut fiyatlarımız ve piyasa (Trendyol arama) fiyatına bakarak önerir. Hiçbir ilanı açmaz / fiyat göndermez.
// KURAL: planda var olan ilan bir daha açılmaz — boyda ilan varsa (her durumda), planlanan model kodu sistemde varsa
// veya boy daha önce bu seriden açıldıysa (app_settings.bamboo_series_map) o boy "açılmaz" sayılır.
@Injectable()
export class BambooSeriesService {
  private readonly logger = new Logger(BambooSeriesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly scraper: TrendyolScraperService,
    private readonly integrations: IntegrationsService,
  ) {}

  private async readSetting<T>(key: string): Promise<T | null> {
    const rows = await this.prisma.$queryRaw<Array<{ value: string }>>`SELECT value FROM app_settings WHERE key = ${key} LIMIT 1`;
    if (!rows[0]?.value) return null;
    try {
      return JSON.parse(rows[0].value) as T;
    } catch {
      return null;
    }
  }

  private async writeSetting(key: string, value: unknown) {
    const json = JSON.stringify(value);
    await this.prisma.$executeRaw`
      INSERT INTO app_settings (key, value, updated_at) VALUES (${key}, ${json}, NOW())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`;
  }

  async getSettings(): Promise<BambooPricingSettings> {
    const saved = await this.readSetting<unknown>(SETTINGS_KEY);
    return saved ? normalizeBambooPricing(saved) : { ...DEFAULT_BAMBOO_PRICING };
  }

  async saveSettings(body: unknown) {
    const settings = normalizeBambooPricing(body, await this.getSettings());
    await this.writeSetting(SETTINGS_KEY, settings);
    return settings;
  }

  /** Piyasa fiyatları: Trendyol aramasından tekli bambu ilanları (bizim mağaza hariç). Kayıt app_settings'te, ekrandan yenilenir. */
  async refreshMarket(body: unknown) {
    const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const keywords = (Array.isArray(input.keywords) ? input.keywords.map(String) : String(input.keywords ?? '').split(','))
      .map((k) => k.trim()).filter(Boolean).slice(0, 8);
    const list = keywords.length ? keywords : DEFAULT_MARKET_KEYWORDS;
    const seen = new Map<string, MarketItem>();
    const failed: string[] = [];
    for (const keyword of list) {
      const products = await this.scraper.searchTopProducts(keyword, 48).catch(() => []);
      if (!products.length) failed.push(keyword);
      for (const p of products) {
        const own = /erhan/i.test(`${p.brand ?? ''} ${p.sellerName ?? ''}`);
        const size = parseSizeCm(p.productName);
        if (own || !size || size < 40 || size > 260 || !(p.priceCurrent > 0) || !isMarketSingleBamboo(p.productName)) continue;
        const key = p.trendyolProductId || p.productUrl || `${p.productName}-${p.priceCurrent}`;
        if (!seen.has(key)) seen.set(key, { name: p.productName, brand: p.brand, seller: p.sellerName, price: p.priceCurrent, size, url: p.productUrl, favorites: p.favoriteCount, keyword });
      }
      await new Promise((r) => setTimeout(r, 800));
    }
    const snapshot: MarketSnapshot = { fetchedAt: new Date().toISOString(), keywords: list, failed, items: [...seen.values()].sort((a, b) => a.size - b.size || a.price - b.price) };
    if (snapshot.items.length || !(await this.readSetting<MarketSnapshot>(MARKET_KEY))) await this.writeSetting(MARKET_KEY, snapshot);
    this.logger.log(`Bambu piyasa: ${snapshot.items.length} ilan, başarısız arama ${failed.length}`);
    return { count: snapshot.items.length, failed, fetchedAt: snapshot.fetchedAt };
  }

  /**
   * Kargo: Erhan Trendyol kargo faturalarındaki gönderi başı kesinti, tekli bambu siparişleriyle eşleştirilir
   * (siparişte tek kalem + 1 adet + kalem tekli bambu ilanımız). Boy bazında medyan → fiyat hesabındaki kargo.
   */
  async refreshCargo(body: unknown) {
    const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const days = Math.min(180, Math.max(14, Math.trunc(Number(input.days) || 90)));
    const result = await this.integrations.trendyolCargoCosts(days);
    const byOrder = new Map(result.items.map((i) => [i.orderNumber, i]));
    const sizeByKey = await this.singleListingSizeKeys();
    const orderNumbers = [...byOrder.keys()];
    const floraPattern = 'FLORA\\_%';
    const items: CargoItem[] = [];
    for (let i = 0; i < orderNumbers.length; i += 1000) {
      const chunk = orderNumbers.slice(i, i + 1000);
      const rows = await this.prisma.$queryRaw<Array<{ order_number: string; keys: string[]; qty: number; lines: number }>>(Prisma.sql`
        SELECT o.order_number, ARRAY_AGG(UPPER(COALESCE(NULLIF(it.barcode, ''), it.sku, ''))) AS keys, SUM(it.quantity)::float AS qty, COUNT(*)::int AS lines
        FROM marketplace_orders o JOIN marketplace_order_items it ON it.order_id = o.id
        WHERE o.platform = 'TRENDYOL' AND o.external_order_id NOT LIKE ${floraPattern} AND o.order_number IN (${Prisma.join(chunk)})
        GROUP BY o.order_number`);
      for (const r of rows) {
        if (r.lines !== 1 || Number(r.qty) !== 1) continue;
        const size = sizeByKey.get(String(r.keys[0] ?? ''));
        const c = byOrder.get(r.order_number);
        if (size && c) items.push({ size, amount: c.amount, desi: c.desi, orderNumber: r.order_number });
      }
    }
    const snapshot: CargoSnapshot = {
      fetchedAt: new Date().toISOString(), days, invoices: result.invoices, shipments: result.items.length, matched: items.length,
      errors: result.errors.slice(0, 5), items: items.sort((a, b) => a.size - b.size),
    };
    if (items.length || !(await this.readSetting<CargoSnapshot>(CARGO_KEY))) await this.writeSetting(CARGO_KEY, snapshot);
    return { invoices: snapshot.invoices, shipments: snapshot.shipments, matched: snapshot.matched, errors: snapshot.errors };
  }

  /** Tekli bambu ilanlarımızın barkod / model kodu → boy. */
  private async singleListingSizeKeys() {
    const variants = await this.prisma.trendyolProductVariant.findMany({
      where: { storeCode: 'ERHAN', OR: [{ productName: { contains: 'bambu', mode: 'insensitive' } }, { seoManualProductName: { contains: 'bambu', mode: 'insensitive' } }] },
      select: { barcode: true, productName: true, seoManualProductName: true, currentModelCode: true, proposedModelCode: true, product: { select: { modelCode: true } } },
    });
    const map = new Map<string, number>();
    for (const v of variants) {
      const name = v.seoManualProductName || v.productName;
      if (!classifyBambooName(name).single && !classifyBambooName(v.productName).single) continue;
      const size = parseSizeCm(name) ?? parseSizeCm(v.productName);
      if (!size) continue;
      for (const k of [v.barcode, this.modelCode(v)]) if (k) map.set(k.toUpperCase(), size);
    }
    return map;
  }

  async preview(body: unknown) {
    const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const days = Math.min(365, Math.max(7, Math.trunc(Number(input.days) || 90)));
    const settings = normalizeBambooPricing(input.pricing ?? {}, await this.getSettings());
    const sizes = bambooSeriesSizes();

    const variants = await this.prisma.trendyolProductVariant.findMany({
      where: {
        storeCode: 'ERHAN',
        OR: [
          { productName: { contains: 'bambu', mode: 'insensitive' } },
          { seoManualProductName: { contains: 'bambu', mode: 'insensitive' } },
        ],
      },
      select: {
        id: true, barcode: true, productName: true, seoManualProductName: true, currentModelCode: true, proposedModelCode: true,
        status: true, trendyolSalePrice: true, n11SalePrice: true, hepsiburadaSalePrice: true, stockQuantity: true, images: true,
        trendyolProductUrl: true, trendyolFavoriteCount: true, trendyolRatingCount: true, trendyolStatsSyncedAt: true,
        product: { select: { modelCode: true } },
      },
    });

    const excluded: Array<{ variantId: number; productName: string; modelCode: string | null; reason: string }> = [];
    const singles: typeof variants = [];
    for (const v of variants) {
      const name = v.seoManualProductName || v.productName;
      const cls = classifyBambooName(name);
      const clsRaw = name === v.productName ? cls : classifyBambooName(v.productName);
      if (cls.single || clsRaw.single) singles.push(v);
      else if (/bambu/i.test(name) && /saks[ıi]s[ıi]z/i.test(name)) {
        excluded.push({ variantId: v.id, productName: name, modelCode: this.modelCode(v), reason: cls.reason ?? '' });
      }
    }

    const sales = await this.erhanSales(days);
    const channels = await this.channelStatuses(singles.map((v) => v.id));
    const recipeCosts = await this.recipeCosts(singles.map((v) => v.id));

    const listings: Listing[] = singles.map((v) => {
      const modelCode = this.modelCode(v);
      const name = v.seoManualProductName || v.productName;
      const sold = Math.max(
        sales.get(v.barcode.toUpperCase()) ?? 0,
        modelCode ? sales.get(modelCode.toUpperCase()) ?? 0 : 0,
      );
      return {
        variantId: v.id,
        barcode: v.barcode,
        modelCode,
        productName: name,
        status: String(v.status),
        size: parseSizeCm(name) ?? parseSizeCm(v.productName),
        trendyolSalePrice: Number(v.trendyolSalePrice) || 0,
        n11SalePrice: Number(v.n11SalePrice) || 0,
        hepsiburadaSalePrice: Number(v.hepsiburadaSalePrice) || 0,
        stockQuantity: v.stockQuantity,
        imageCount: Array.isArray(v.images) ? (v.images as unknown[]).length : 0,
        trendyolProductUrl: v.trendyolProductUrl,
        sold,
        favorites: v.trendyolFavoriteCount ?? 0,
        ratings: v.trendyolRatingCount ?? 0,
        statsSyncedAt: v.trendyolStatsSyncedAt,
        channels: channels.get(v.id) ?? {},
        recipeCost: recipeCosts.get(v.id) ?? null,
      };
    });

    const sizeSet = new Set(sizes);
    const bySize = new Map<number, Listing[]>();
    const offGrid: Listing[] = [];
    const unparsed: Listing[] = [];
    for (const l of listings) {
      if (l.size == null) unparsed.push(l);
      else if (!sizeSet.has(l.size)) offGrid.push(l);
      else bySize.set(l.size, [...(bySize.get(l.size) ?? []), l]);
    }

    // Referans fiyatlar: bizim satıştaki tekli bambu ilanlarımız (seri dışı boylar dahil) + piyasa kaydı
    const ours = referenceCurve(
      listings.filter((l) => l.size && l.status === 'ACTIVE' && l.trendyolSalePrice > 0).map((l) => ({ size: l.size as number, price: l.trendyolSalePrice })),
      sizes,
    );
    const market = await this.readSetting<MarketSnapshot>(MARKET_KEY);
    const marketCurve = referenceCurve((market?.items ?? []).map((m) => ({ size: m.size, price: m.price })), sizes);
    const cargo = await this.readSetting<CargoSnapshot>(CARGO_KEY);
    const cargoCurve = referenceCurve((cargo?.items ?? []).map((c) => ({ size: c.size, price: c.amount })), sizes, { flatBelow: true });
    const priceRows = bambooPriceTable(sizes, settings, { market: marketCurve, ours, cargo: cargoCurve });

    // Görsel şablonu: en çok favori → değerlendirme → satış
    const templates = [...listings].sort(compareAnchor).slice(0, 8);
    const template = templates[0] ?? null;
    const codeBase = template?.modelCode ? template.modelCode.toUpperCase().replace(/-\d{2,3}$/, '') : null;

    // Bir daha açılmama koruması: daha önce bu seriden açılanlar + planlanan model kodu sistemde (her mağaza) var mı
    const seriesMap = (await this.readSetting<Record<string, number>>(SERIES_MAP_KEY)) ?? {};
    const mappedIds = Object.values(seriesMap).filter((id) => Number(id) > 0).map(Number);
    const mappedAlive = new Set(
      mappedIds.length ? (await this.prisma.trendyolProductVariant.findMany({ where: { id: { in: mappedIds } }, select: { id: true } })).map((v) => v.id) : [],
    );
    const plannedCodes = codeBase ? sizes.map((size) => `${codeBase}-${size}`) : [];
    const takenCodes = new Set<string>();
    if (plannedCodes.length) {
      const [vs, ps] = await Promise.all([
        this.prisma.trendyolProductVariant.findMany({
          where: { OR: [{ currentModelCode: { in: plannedCodes, mode: 'insensitive' } }, { proposedModelCode: { in: plannedCodes, mode: 'insensitive' } }] },
          select: { currentModelCode: true, proposedModelCode: true },
        }),
        this.prisma.product.findMany({ where: { modelCode: { in: plannedCodes, mode: 'insensitive' } }, select: { modelCode: true } }),
      ]);
      for (const v of vs) for (const c of [v.currentModelCode, v.proposedModelCode]) if (c) takenCodes.add(c.toUpperCase());
      for (const p of ps) if (p.modelCode) takenCodes.add(p.modelCode.toUpperCase());
    }

    const rows = priceRows.map((p) => {
      const found = (bySize.get(p.size) ?? []).sort(compareAnchor);
      const current = found[0]?.trendyolSalePrice ?? 0;
      const plannedModelCode = codeBase ? `${codeBase}-${p.size}` : null;
      const mappedId = Number(seriesMap[String(p.size)] || 0);
      let state: 'MISSING' | 'EXISTS' | 'DUPLICATE' | 'OPENED_BEFORE' | 'CODE_TAKEN' = found.length === 0 ? 'MISSING' : found.length > 1 ? 'DUPLICATE' : 'EXISTS';
      if (state === 'MISSING' && mappedId && mappedAlive.has(mappedId)) state = 'OPENED_BEFORE';
      else if (state === 'MISSING' && plannedModelCode && takenCodes.has(plannedModelCode)) state = 'CODE_TAKEN';
      return {
        ...p,
        state,
        willOpen: state === 'MISSING',
        plannedModelCode: state === 'MISSING' ? plannedModelCode : null,
        listings: found,
        currentPrice: current,
        changePercent: current > 0 && p.marketplace > 0 ? Math.round(((p.marketplace - current) / current) * 1000) / 10 : null,
      };
    });

    const synced = listings.map((l) => l.statsSyncedAt).filter((d): d is Date => Boolean(d)).sort((a, b) => a.getTime() - b.getTime());

    return {
      days,
      settings,
      summary: {
        sizes: sizes.length,
        exists: rows.filter((r) => !r.willOpen).length,
        missing: rows.filter((r) => r.willOpen).length,
        duplicate: rows.filter((r) => r.state === 'DUPLICATE').length,
        blocked: rows.filter((r) => r.state === 'OPENED_BEFORE' || r.state === 'CODE_TAKEN').length,
        listings: listings.length,
        offGrid: offGrid.length,
        unparsed: unparsed.length,
        priceDropOver10: rows.filter((r) => r.changePercent != null && r.changePercent < -10).length,
        floored: rows.filter((r) => r.floored).length,
        costMissing: settings.stemRefPrice <= 0,
        statsOldest: synced[0] ?? null,
        statsMissing: listings.filter((l) => !l.statsSyncedAt).length,
        template: template ? { variantId: template.variantId, modelCode: template.modelCode, productName: template.productName, favorites: template.favorites, imageCount: template.imageCount } : null,
      },
      market: market
        ? { fetchedAt: market.fetchedAt, keywords: market.keywords, failed: market.failed, count: market.items.length, items: market.items.slice(0, 300) }
        : null,
      cargo: cargo
        ? { fetchedAt: cargo.fetchedAt, days: cargo.days, invoices: cargo.invoices, shipments: cargo.shipments, matched: cargo.matched, errors: cargo.errors }
        : null,
      rows,
      offGrid: offGrid.sort((a, b) => (a.size ?? 0) - (b.size ?? 0)),
      unparsed,
      excluded,
      templates,
    };
  }

  private modelCode(v: { currentModelCode: string | null; proposedModelCode: string | null; product?: { modelCode: string | null } | null }) {
    return v.product?.modelCode || v.currentModelCode || v.proposedModelCode || null;
  }

  /** Erhan pazaryeri satışları (iptal/iade hariç), barkod ve SKU anahtarıyla. */
  private async erhanSales(days: number) {
    const floraPattern = 'FLORA\\_%';
    const rows = await this.prisma.$queryRaw<Array<{ key: string; quantity: number }>>`
      SELECT k.key, SUM(k.quantity)::float AS quantity FROM (
        SELECT i.barcode AS key, i.quantity FROM marketplace_order_items i JOIN marketplace_orders o ON o.id = i.order_id
        WHERE o.external_order_id NOT LIKE ${floraPattern} AND COALESCE(o.order_date, o.created_at) >= NOW() - make_interval(days => ${days}::int) AND o.status !~* '(cancel|iptal|return|iade|undeliver)'
        UNION ALL
        SELECT i.sku AS key, i.quantity FROM marketplace_order_items i JOIN marketplace_orders o ON o.id = i.order_id
        WHERE o.external_order_id NOT LIKE ${floraPattern} AND COALESCE(o.order_date, o.created_at) >= NOW() - make_interval(days => ${days}::int) AND o.status !~* '(cancel|iptal|return|iade|undeliver)' AND i.sku IS DISTINCT FROM i.barcode
      ) k WHERE k.key IS NOT NULL AND k.key <> '' GROUP BY k.key`;
    const map = new Map<string, number>();
    for (const r of rows) {
      const key = String(r.key).trim().toUpperCase();
      map.set(key, (map.get(key) ?? 0) + Number(r.quantity || 0));
    }
    return map;
  }

  /** Platform → son canlı gönderim sonucu (Platform Eşitleme ile aynı kaynak). */
  private async channelStatuses(variantIds: number[]) {
    const map = new Map<number, Record<string, 'SUCCESS' | 'FAILED'>>();
    if (!variantIds.length) return map;
    const rows = await this.prisma.$queryRaw<Array<{ variant_id: number; platform: string; status: string }>>(Prisma.sql`
      SELECT DISTINCT ON (variant_id, request_payload->>'platform')
        variant_id, request_payload->>'platform' AS platform, status::text AS status
      FROM publishing_logs
      WHERE action_type = 'LIVE_SEND'
        AND variant_id IN (${Prisma.join(variantIds)})
        AND request_payload->>'platform' IS NOT NULL
        AND status::text IN ('SUCCESS', 'FAILED')
      ORDER BY variant_id, request_payload->>'platform', created_at DESC`);
    for (const r of rows) {
      const entry = map.get(r.variant_id) ?? {};
      entry[r.platform] = r.status === 'SUCCESS' ? 'SUCCESS' : 'FAILED';
      map.set(r.variant_id, entry);
    }
    return map;
  }

  /** Kayıtlı reçetedeki toplam maliyet (bilgi amaçlı). */
  private async recipeCosts(variantIds: number[]) {
    const map = new Map<number, number>();
    if (!variantIds.length) return map;
    const drafts = await this.prisma.productCostDraft.findMany({
      where: { variantId: { in: variantIds } },
      select: { variantId: true, totalCost: true },
    });
    for (const d of drafts) if (d.variantId && Number(d.totalCost) > 0) map.set(d.variantId, Number(d.totalCost));
    return map;
  }
}
