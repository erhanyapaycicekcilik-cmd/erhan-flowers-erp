import { assertFloraOpen } from '../common/flora-closure';
import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { Prisma } from '../generated/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { TrendyolScraperService } from '../market-intelligence/trendyol-scraper.service';
import { IntegrationsService } from '../integrations/integrations.service';
import { ProductionCostsService } from '../production-costs/production-costs.service';
import { BulkPriceService } from '../products/bulk-price.service';
import { revalidateSite } from '../common/site-revalidate';
import { STORE_DEFAULT_BRAND, StoreCode } from '../common/store';
import { ProductCenterService } from './product-center.service';
import {
  BambooPricingSettings,
  DEFAULT_BAMBOO_PRICING,
  RefPoint,
  bambooPriceTable,
  bambooSeriesSizes,
  classifyBambooName,
  compareAnchor,
  compareBestseller,
  bambooMatchHint,
  medianPoints,
  normalizeBambooPricing,
  parseSizeCm,
  referenceCurve,
} from '../common/bamboo-series';

const SETTINGS_KEY = 'bamboo_pack_pricing';
const MARKET_KEY = 'bamboo_pack_market';
const CARGO_KEY = 'bamboo_pack_cargo';
// Bu seriden açılan ilanlar ("paket-boy" → variantId). İlan açma adımı buraya yazar; dolu satır bir daha açılmaz.
export const SERIES_MAP_KEY = 'bamboo_series_map';
// Yeni açılan seri ilanlarının model kodu: ERH-BMB-<boy>-<paket> (ör. ERH-BMB-180-10)
export const SERIES_CODE_PREFIX = 'ERH-BMB';
// Seri görselleri: kolaj + ortak görseller (2. görselden sonrası her ilanda aynı), ilan başına kapak, eski görsellerin yedeği
const IMAGES_KEY = 'bamboo_series_images';
// Flora Yapay Çiçek serisi: ayrı eşleme/görsel kayıtları ve FL-BMB-<boy>-<paket> kodları (fiyat ayarları ortak)
export const FLORA_SERIES_CODE_PREFIX = 'FL-BMB';
const storeOf = (input: Record<string, unknown>): StoreCode => (String(input.store ?? '').toUpperCase() === 'FLORA' ? 'FLORA' : 'ERHAN');
const mapKey = (store: StoreCode) => (store === 'FLORA' ? `${SERIES_MAP_KEY}_flora` : SERIES_MAP_KEY);
const imagesKey = (store: StoreCode) => (store === 'FLORA' ? `${IMAGES_KEY}_flora` : IMAGES_KEY);
const MAX_IMAGES = 6;
type SeriesImages = { uploads: string[]; collage: string | null; collageSources: number[]; common: string[]; covers: Record<string, string>; backup: Record<string, { images: unknown; imageUrls: unknown }>; appliedAt: string | null };
const DEFAULT_MARKET_KEYWORDS = ['yapay bambu 10 adet', 'yapay bambu 10 lu', 'yapay bambu 5 adet', 'ıslak doku bambu', 'yapay bambu çubuğu'];

type MarketItem = { name: string; brand: string | null; seller: string | null; price: number; size: number; pack: number; url: string | null; favorites: number; keyword: string };
type MarketSnapshot = { fetchedAt: string; keywords: string[]; failed: string[]; items: MarketItem[] };
type CargoSnapshot = { fetchedAt: string; days: number; invoices: number; shipments: number; errors: string[]; points: Array<{ x: number; y: number; count: number }> };

type Listing = {
  variantId: number;
  barcode: string;
  modelCode: string | null;
  productName: string;
  status: string;
  size: number | null;
  pack: number;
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
  assigned?: string | null; // elle eşleştirme: "paket-boy" / "OUT"
  reason?: string; // seri dışı ise neden
  suggestion?: string | null; // seri dışı ise önerilen "paket-boy"
  image?: string | null; // ilk görsel (ekranda küçük resim)
};

type RowState = 'MISSING' | 'EXISTS' | 'DUPLICATE' | 'OPENED_BEFORE' | 'CODE_TAKEN';

// Bambu paket boy serisi (50–250 cm, 10'ar cm × 5'li ve 10'lu paket, her biri ayrı ilan) — SADECE OKUMA / önizleme.
// Erhan Flowers ilanlarını tarar; eksik paket×boy açılacak, var olanların fiyatı aynı formülle düzeltilecek.
// Fiyat: maliyet → dükkan → site (kargo, desiden) → e-ticaret zinciri; bizim mevcut ve piyasa fiyatı karşılaştırma için.
// KURAL: var olan ilan bir daha açılmaz — satırda ilan varsa (her durumda), planlanan model kodu sistemde varsa
// veya satır daha önce bu seriden açıldıysa (app_settings.bamboo_series_map) "açılmaz".
@Injectable()
export class BambooSeriesService implements OnModuleInit {
  private readonly logger = new Logger(BambooSeriesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly scraper: TrendyolScraperService,
    private readonly integrations: IntegrationsService,
    private readonly productCenter: ProductCenterService,
    private readonly productionCosts: ProductionCostsService,
    private readonly bulkPrice: BulkPriceService,
  ) {}

  async onModuleInit() {
    try {
      const saved = await this.readSetting<Record<string, unknown>>(SETTINGS_KEY);
      if (saved && (saved.commissionPercent === 25 || saved.commissionPercent == null)) {
        await this.saveSettings({ ...saved, commissionPercent: 35 });
        this.logger.log('Bambu serisi komisyon %35 olarak güncellendi (migration v1)');
      }
    } catch (err) {
      this.logger.warn('Bambu serisi komisyon migration hatası (non-fatal): ' + (err instanceof Error ? err.message : String(err)));
    }
  }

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

  /** Piyasa fiyatları: Trendyol aramasından bambu paket ilanları (bizim mağaza hariç). Kayıt app_settings'te. */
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
        const cls = classifyBambooName(p.productName);
        if (own || !size || size < 40 || size > 260 || !(p.priceCurrent > 0) || !cls.ok) continue;
        const key = p.trendyolProductId || p.productUrl || `${p.productName}-${p.priceCurrent}`;
        if (!seen.has(key)) seen.set(key, { name: p.productName, brand: p.brand, seller: p.sellerName, price: p.priceCurrent, size, pack: cls.pack, url: p.productUrl, favorites: p.favoriteCount, keyword });
      }
      await new Promise((r) => setTimeout(r, 800));
    }
    const snapshot: MarketSnapshot = { fetchedAt: new Date().toISOString(), keywords: list, failed, items: [...seen.values()].sort((a, b) => a.pack - b.pack || a.size - b.size || a.price - b.price) };
    if (snapshot.items.length || !(await this.readSetting<MarketSnapshot>(MARKET_KEY))) await this.writeSetting(MARKET_KEY, snapshot);
    this.logger.log(`Bambu piyasa: ${snapshot.items.length} ilan, başarısız arama ${failed.length}`);
    return { count: snapshot.items.length, failed, fetchedAt: snapshot.fetchedAt };
  }

  /**
   * Kargo: Erhan Trendyol kargo faturalarındaki TÜM gönderiler (desi, kesilen tutar) → desi başına medyan.
   * Fiyat hesabında her paket×boyun koli desisine karşılık gelen tutar bu eğriden okunur.
   */
  async refreshCargo(body: unknown) {
    const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const days = Math.min(180, Math.max(14, Math.trunc(Number(input.days) || 90)));
    const result = await this.integrations.trendyolCargoCosts(days);
    const points = medianPoints(result.items.filter((i) => i.desi > 0).map((i) => ({ x: Math.ceil(i.desi), y: i.amount })));
    const snapshot: CargoSnapshot = {
      fetchedAt: new Date().toISOString(), days, invoices: result.invoices, shipments: result.items.length, errors: result.errors.slice(0, 5), points,
    };
    if (points.length || !(await this.readSetting<CargoSnapshot>(CARGO_KEY))) await this.writeSetting(CARGO_KEY, snapshot);
    return { invoices: snapshot.invoices, shipments: snapshot.shipments, desiPoints: points.length, errors: snapshot.errors };
  }

  async preview(body: unknown) {
    const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const days = Math.min(365, Math.max(7, Math.trunc(Number(input.days) || 90)));
    const store = storeOf(input);
    const settings = normalizeBambooPricing(input.pricing ?? {}, await this.getSettings());
    const sizes = bambooSeriesSizes();
    const packCounts = new Set(settings.packs.map((p) => p.count));

    const variants = await this.prisma.trendyolProductVariant.findMany({
      where: {
        storeCode: store,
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

    const excluded: Array<{ variantId: number; productName: string; modelCode: string | null; reason: string; manual?: boolean; image?: string | null }> = [];
    const notBamboo = new Set(settings.notBamboo);
    const candidates: Array<{ v: (typeof variants)[number]; name: string; pack: number }> = [];
    for (const v of variants) {
      const name = v.seoManualProductName || v.productName;
      if (notBamboo.has(v.id)) {
        excluded.push({ variantId: v.id, productName: name, modelCode: this.modelCode(v), reason: 'Elle: bambu değil', manual: true, image: this.firstImage(v.images) });
        continue;
      }
      const cls = classifyBambooName(name);
      const raw = name === v.productName ? cls : classifyBambooName(v.productName);
      const ok = cls.ok ? cls : raw.ok ? raw : null;
      if (ok) candidates.push({ v, name, pack: ok.pack });
      else excluded.push({ variantId: v.id, productName: name, modelCode: this.modelCode(v), reason: cls.reason ?? '' });
    }

    const sales = await this.erhanSales(days, store);
    const channels = await this.channelStatuses(candidates.map((c) => c.v.id));
    const listings: Listing[] = candidates.map(({ v, name, pack }) => {
      const modelCode = this.modelCode(v);
      const sold = Math.max(sales.get(v.barcode.toUpperCase()) ?? 0, modelCode ? sales.get(modelCode.toUpperCase()) ?? 0 : 0);
      return {
        variantId: v.id,
        barcode: v.barcode,
        modelCode,
        productName: name,
        status: String(v.status),
        size: parseSizeCm(name) ?? parseSizeCm(v.productName),
        pack,
        trendyolSalePrice: Number(v.trendyolSalePrice) || 0,
        n11SalePrice: Number(v.n11SalePrice) || 0,
        hepsiburadaSalePrice: Number(v.hepsiburadaSalePrice) || 0,
        stockQuantity: v.stockQuantity,
        imageCount: Array.isArray(v.images) ? (v.images as unknown[]).length : 0,
        image: this.firstImage(v.images),
        trendyolProductUrl: v.trendyolProductUrl,
        sold,
        favorites: v.trendyolFavoriteCount ?? 0,
        ratings: v.trendyolRatingCount ?? 0,
        statsSyncedAt: v.trendyolStatsSyncedAt,
        channels: channels.get(v.id) ?? {},
      };
    });

    // Seri satırı = paket × boy. Diğer paket adetleri (tekli, 3'lü…) ve seri dışı boylar ayrı listelenir, dokunulmaz.
    const sizeSet = new Set(sizes);
    const byKey = new Map<string, Listing[]>();
    const others: Listing[] = [];
    const packList = [...packCounts].sort((a, b) => a - b);
    for (const l of listings) {
      // Elle eşleştirme adı okumanın önüne geçer: "paket-boy" → o satıra dahil, "OUT" → plandan çıkar
      const manual = settings.assign[String(l.variantId)];
      if (manual === 'OUT') {
        others.push({ ...l, assigned: 'OUT', reason: 'elle plandan çıkarıldı', suggestion: null });
        continue;
      }
      if (manual) {
        const [p, z] = manual.split('-').map(Number);
        if (packCounts.has(p) && sizeSet.has(z)) {
          l.pack = p;
          l.size = z;
          l.assigned = manual;
        }
      }
      if (l.size != null && sizeSet.has(l.size) && packCounts.has(l.pack)) {
        const key = `${l.pack}-${l.size}`;
        byKey.set(key, [...(byKey.get(key) ?? []), l]);
      } else {
        const hint = bambooMatchHint(l.size, l.pack, packList, sizes);
        others.push({ ...l, reason: hint.reason, suggestion: hint.suggestion });
      }
    }

    // Referanslar: paket başına bizim satıştaki fiyatlarımız ve piyasa; kargo desi eğrisi
    const perPack = <T extends { size: number; price: number; pack: number }>(items: T[]) => {
      const out = new Map<number, Map<number, RefPoint>>();
      for (const count of packCounts) out.set(count, referenceCurve(items.filter((i) => i.pack === count), sizes));
      return out;
    };
    const ours = perPack(listings.filter((l) => l.size && l.status === 'ACTIVE' && l.trendyolSalePrice > 0).map((l) => ({ size: l.size as number, price: l.trendyolSalePrice, pack: l.pack })));
    const market = await this.readSetting<MarketSnapshot>(MARKET_KEY);
    const marketRefs = perPack((market?.items ?? []).map((m) => ({ size: m.size, price: m.price, pack: m.pack })));
    const cargo = await this.readSetting<CargoSnapshot>(CARGO_KEY);
    const priceRows = bambooPriceTable(sizes, settings, { market: marketRefs, ours, cargoPoints: cargo?.points ?? [] });

    // Görsel şablonu: en çok satan TEKLİ bambu ilanı (satış → favori → değerlendirme); tekli yoksa tüm bambu ilanları.
    // Ekrandan başka bir ilan seçildiyse (templateVariantId) o kullanılır.
    const singles = listings.filter((l) => l.pack === 1);
    const templates = [...(singles.length ? singles : listings)].sort(compareBestseller).slice(0, 30);
    const chosenId = store === 'FLORA' ? settings.floraTemplateVariantId : settings.templateVariantId;
    const chosen = chosenId ? listings.find((l) => l.variantId === chosenId) ?? null : null;
    if (chosen && !templates.some((l) => l.variantId === chosen.variantId)) templates.unshift(chosen);
    const template = chosen ?? templates[0] ?? null;
    const seriesListings = [...byKey.values()].flat();
    const templateImages = template
      ? (((variants.find((v) => v.id === template.variantId)?.images as unknown[]) ?? []).map((x) => String(x ?? '').trim()).filter(Boolean))
      : [];
    const codeBase = store === 'FLORA' ? FLORA_SERIES_CODE_PREFIX : SERIES_CODE_PREFIX;

    // Bir daha açılmama koruması
    const seriesMap = (await this.readSetting<Record<string, number>>(mapKey(store))) ?? {};
    const mappedIds = Object.values(seriesMap).filter((id) => Number(id) > 0).map(Number);
    const mappedAlive = new Set(
      mappedIds.length ? (await this.prisma.trendyolProductVariant.findMany({ where: { id: { in: mappedIds } }, select: { id: true } })).map((v) => v.id) : [],
    );
    const plannedCode = (pack: number, size: number) => (codeBase ? `${codeBase}-${size}-${pack}` : null);
    const plannedCodes = priceRows.map((r) => plannedCode(r.pack, r.size)).filter((c): c is string => Boolean(c));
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
      const found = (byKey.get(p.key) ?? []).sort(compareAnchor);
      const code = plannedCode(p.pack, p.size);
      const mappedId = Number(seriesMap[p.key] || 0);
      let state: RowState = found.length === 0 ? 'MISSING' : found.length > 1 ? 'DUPLICATE' : 'EXISTS';
      if (state === 'MISSING' && mappedId && mappedAlive.has(mappedId)) state = 'OPENED_BEFORE';
      else if (state === 'MISSING' && code && takenCodes.has(code)) state = 'CODE_TAKEN';
      // Var olan ilanların fiyat düzeltmesi: her ilan için şu anki → yeni
      const priceUpdates = found.map((l) => ({
        variantId: l.variantId,
        modelCode: l.modelCode,
        status: l.status,
        current: l.trendyolSalePrice,
        next: p.marketplace,
        changePercent: l.trendyolSalePrice > 0 && p.marketplace > 0 ? Math.round(((p.marketplace - l.trendyolSalePrice) / l.trendyolSalePrice) * 1000) / 10 : null,
      }));
      const current = found[0]?.trendyolSalePrice ?? 0;
      return {
        ...p,
        state,
        willOpen: state === 'MISSING',
        plannedModelCode: state === 'MISSING' ? code : null,
        listings: found,
        priceUpdates,
        currentPrice: current,
        changePercent: priceUpdates[0]?.changePercent ?? null,
      };
    });

    const updates = rows.flatMap((r) => r.priceUpdates);
    const synced = listings.map((l) => l.statsSyncedAt).filter((d): d is Date => Boolean(d)).sort((a, b) => a.getTime() - b.getTime());

    return {
      days,
      store,
      settings,
      summary: {
        rows: rows.length,
        packs: settings.packs.map((p) => p.count),
        exists: rows.filter((r) => !r.willOpen).length,
        missing: rows.filter((r) => r.willOpen).length,
        duplicate: rows.filter((r) => r.state === 'DUPLICATE').length,
        listings: listings.length,
        seriesListings: seriesListings.length,
        others: others.length,
        priceUpdates: updates.length,
        priceUp: updates.filter((u) => (u.changePercent ?? 0) > 0).length,
        priceDropOver10: updates.filter((u) => u.changePercent != null && u.changePercent < -10).length,
        floored: rows.filter((r) => r.floored).length,
        statsOldest: synced[0] ?? null,
        statsMissing: listings.filter((l) => !l.statsSyncedAt).length,
        template: template ? { variantId: template.variantId, modelCode: template.modelCode, productName: template.productName, favorites: template.favorites, sold: template.sold, imageCount: template.imageCount, images: templateImages, manual: !!chosen } : null,
        codePattern: codeBase ? `${codeBase}-<boy>-<paket>` : null,
      },
      market: market
        ? { fetchedAt: market.fetchedAt, keywords: market.keywords, failed: market.failed, count: market.items.length, items: market.items.slice(0, 300) }
        : null,
      cargo: cargo
        ? { fetchedAt: cargo.fetchedAt, days: cargo.days, invoices: cargo.invoices, shipments: cargo.shipments, errors: cargo.errors, points: cargo.points }
        : null,
      rows,
      others: others.sort((a, b) => a.pack - b.pack || (a.size ?? 0) - (b.size ?? 0)),
      excluded,
      templates,
    };
  }

  /**
   * Eksik paket×boy ilanlarını açar (sadece ERP'de; pazaryerine göndermez — ekran /publishing/send ile gönderir).
   * İçerik (kategori, marka, renk, katalog) aynı paketteki en çok satan seri ilanından; görseller görsel şablonundan;
   * ad/açıklama/kod/fiyat seriden. Maliyet reçetesi tek MANUAL kalem (paket maliyeti), TASLAK. Her satır
   * app_settings.bamboo_series_map'e yazılır → bir daha açılmaz.
   */
  async open(body: unknown) {
    const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const keys = Array.isArray(input.keys) ? new Set(input.keys.map(String)) : null;
    const store = storeOf(input);
    const flora = store === 'FLORA';
    if (flora) await assertFloraOpen(this.prisma);
    const plan = await this.preview({ days: input.days, store });
    const rows = plan.rows.filter((r) => r.willOpen && r.plannedModelCode && (!keys || keys.has(r.key)));
    if (!rows.length) throw new BadRequestException('Açılacak eksik ilan yok.');
    // Flora: Erhan fotoğrafı ASLA kopyalanmaz — Flora şablonu varsa onun görselleri, yoksa boş (kapak adımı doldurur)
    const templateImages = flora ? [] : plan.summary.template?.images ?? [];
    if (!templateImages.length && !flora) throw new BadRequestException('Görsel şablonu bulunamadı; önce bir şablon ilan seçin.');

    // İçerik kaynağı: aynı paketteki, ürün kartı olan, en çok satan seri ilanı (yoksa herhangi bir seri ilanı)
    // Seri ilanlarının yanında diğer bambu ilanları (tekli/seri dışı) da kaynak olabilir — Trendyol'dan gelen ilanların çoğunda ERP ürün kartı yok
    const seriesListings = [...plan.rows.flatMap((r) => r.listings), ...plan.others, ...plan.templates];
    const ids = [...new Set(seriesListings.map((l) => l.variantId))];
    const full = ids.length
      ? await this.prisma.trendyolProductVariant.findMany({ where: { id: { in: ids }, storeCode: store }, include: { product: true } })
      : [];
    const byId = new Map(full.map((v) => [v.id, v]));
    // Flora'da seri ilanı yoksa kategori/öznitelik bilgisi Erhan serisinden alınır (marka, görsel, ad, açıklama Flora'nın)
    const fallback = flora && !full.some((v) => v.product)
      ? await (async () => {
          const ep = await this.preview({ days: input.days, store: 'ERHAN' });
          const el = ep.rows.flatMap((r) => r.listings);
          const ev = el.length ? await this.prisma.trendyolProductVariant.findMany({ where: { id: { in: el.map((l) => l.variantId) }, storeCode: 'ERHAN' }, include: { product: true } }) : [];
          for (const v of ev) byId.set(v.id, v);
          return el;
        })()
      : [];
    const pool0 = [...seriesListings, ...fallback];
    const contentFor = (pack: number) => {
      const pool = pool0
        .filter((l) => byId.get(l.variantId))
        .sort((a, b) => Number(!!byId.get(b.variantId)?.product) - Number(!!byId.get(a.variantId)?.product)
          || Number(b.pack === pack) - Number(a.pack === pack) || Number(b.status === 'ACTIVE') - Number(a.status === 'ACTIVE') || b.sold - a.sold);
      return pool[0] ? byId.get(pool[0].variantId)! : null;
    };
    // Kaynak ilanın ürün kartı yoksa: ERP kategorisi bambu ürün kartlarından / "bambu" adlı kategoriden (platform kategori ID'leri buradan)
    // Paravan / seperatör / saksılı ürün kategorisi bambu çubuğuna uymaz → hariç
    const notStick = ['paravan', 'separat', 'seperat', 'saks', 'duvar', 'set'].map((w) => ({ productName: { contains: w, mode: 'insensitive' as const } }));
    const fallbackProduct = await this.prisma.product.findFirst({
      where: { storeCode: store, productName: { contains: 'bambu', mode: 'insensitive' }, NOT: notStick },
      orderBy: { id: 'desc' },
    });
    const bambooCategory = (await this.prisma.category.findFirst({ where: { name: { contains: 'bambu', mode: 'insensitive' }, trendyolCategoryId: { not: null } } }))
      ?? (await this.prisma.category.findFirst({ where: { name: { contains: 'bambu', mode: 'insensitive' } } }));
    const brand = STORE_DEFAULT_BRAND[store];

    const seriesMap = (await this.readSetting<Record<string, number>>(mapKey(store))) ?? {};
    const created: Array<{ key: string; variantId: number; modelCode: string; productName: string; barcode: string; price: number }> = [];
    const errors: string[] = [];
    for (const row of rows) {
      const content = contentFor(row.pack);
      const srcProduct = content?.product ?? fallbackProduct;
      const categoryId = content?.product?.categoryId ?? bambooCategory?.id ?? fallbackProduct?.categoryId;
      if (!content || !categoryId) { errors.push(`${row.key}: içerik alınacak bambu ilanı / bambu kategorisi bulunamadı`); continue; }
      const code = row.plannedModelCode as string;
      // Flora: Erhan ilanıyla aynı ad/açıklama olmasın (iki mağaza bağımsız görünmeli)
      const packWord = `${row.pack}'${row.pack === 10 ? 'lu' : 'li'}`;
      const name = flora
        ? `${packWord} Paket Yapay Bambu ${row.size} Cm Gerçek Dokulu Yapraklı Dekoratif Bambu Dalı`
        : `Yapay Bambu Çubuğu ${row.size} Cm Islak Doku Yapraklı ${row.pack} Adet`;
      const description = (flora
        ? [
            `Flora Yapay Çiçek ${packWord} yapay bambu paketi: her biri ${row.size} cm boyunda ${row.pack} adet bambu dalı.`,
            'Gerçek dokulu yaprakları ve doğal görünümlü boğumlu gövdesiyle canlı bambu görünümü verir; sulama ve bakım istemez.',
            'Saksıya, uzun vazoya veya köşe düzenlemelerine dikilerek kullanılır. Saksı ve vazo pakete dahil değildir.',
            'Kesinlikle 50 cm alanda kullanılması tavsiye edilir.',
            'Ürün görseli temsili olarak yapılmıştır.',
            `Paket içeriği: ${row.pack} adet ${row.size} cm yapay bambu dalı.`,
          ]
        : [
            `${row.pack} adet ${row.size} cm yapay bambu çubuğu.`,
            'Islak doku (gerçek dokunuşlu) yapraklı; her bambu tek gövde, tepede ikili yaprak.',
            'Saksı, vazo ve dekoratif düzenlemeler için uygundur. Saksı dahil değildir.',
            'Kesinlikle 50 cm alanda kullanılması tavsiye edilir.',
            'Ürün görseli temsili olarak yapılmıştır.',
            `Paket içeriği: ${row.pack} adet ${row.size} cm bambu çubuğu.`,
          ]).join(' ');
      const price = row.marketplace;
      const stock = content.stockQuantity > 0 ? content.stockQuantity : 10;
      try {
        const variantId = await this.prisma.$transaction(async (tx) => {
          const taken = await tx.product.findFirst({ where: { modelCode: { equals: code, mode: 'insensitive' } }, select: { id: true } })
            || await tx.trendyolProductVariant.findFirst({ where: { OR: [{ currentModelCode: { equals: code, mode: 'insensitive' } }, { proposedModelCode: { equals: code, mode: 'insensitive' } }] }, select: { id: true } });
          if (taken) throw new Error(`model kodu ${code} zaten var`);
          const barcode = await this.productCenter.nextEan13Barcode(tx, store);
          const src = srcProduct;
          const product = await tx.product.create({
            data: {
              productName: name,
              modelCode: code,
              categoryId,
              barcode,
              stockQuantity: stock,
              costPrice: row.cost,
              desi: row.desi,
              shippingCost: row.shipping,
              shopPrice: row.shop,
              sitePrice: row.site,
              marketPrice: price,
              listPrice: Math.ceil(price * 1.1),
              imageUrls: templateImages as Prisma.InputJsonValue,
              brand: flora ? brand : src?.brand ?? content.brand ?? brand,
              vatRate: src?.vatRate ?? 20,
              origin: src?.origin ?? 'Türkiye',
              colorVariant: src?.colorVariant ?? content.productColor ?? 'Yeşil',
              material: src?.material ?? null,
              productHeight: `${row.size} cm`,
              stemCount: row.pack,
              leafCount: row.leaves * row.pack,
              catalogCategory: src?.catalogCategory ?? content.catalogCategory ?? (flora ? null : 'Bambu'),
              catalogSubCategory: src?.catalogSubCategory ?? content.catalogSubCategory ?? null,
              storeCode: store,
              status: 'ACTIVE',
              description,
            },
          });
          const variant = await tx.trendyolProductVariant.create({
            data: {
              productId: product.id,
              barcode,
              productName: name,
              currentModelCode: code,
              proposedModelCode: code,
              supplierStockCode: code,
              brand: flora ? brand : content.brand,
              storeCode: store,
              trendyolCategoryName: content.trendyolCategoryName,
              productColor: content.productColor,
              productDescription: description,
              stockQuantity: stock,
              images: templateImages as Prisma.InputJsonValue,
              detectedSize: `${row.size} cm`,
              seoProductName: name,
              seoManualProductName: name,
              seoMarketTitle: name,
              seoWebTitle: name,
              seoShortDescription: description,
              seoLongDescription: description,
              importSource: 'BAMBOO_SERIES',
              importedAt: new Date(),
              shopCategoryId: content.shopCategoryId,
              catalogCategory: content.catalogCategory,
              catalogSubCategory: content.catalogSubCategory,
              trendyolSalePrice: new Prisma.Decimal(price),
              n11SalePrice: new Prisma.Decimal(price),
              hepsiburadaSalePrice: new Prisma.Decimal(price),
              commissionPercent: content.commissionPercent,
              status: 'ACTIVE',
            },
          });
          return { id: variant.id, barcode };
        }, { timeout: 30000 });

        const settings = plan.settings;
        await this.productionCosts.saveVariantCostDraft(variantId.id, {
          salePrice: row.shop,
          marketplaceSalePrice: price,
          profitMarginPercent: settings.profitMarginPercent,
          commissionPercent: settings.commissionPercent,
          vatPercent: settings.vatPercent,
          shippingCost: row.shipping,
          desi: row.desi,
          marketplaceMarkupPercent: settings.commissionPercent,
          campaignBufferPercent: 0,
          items: [{
            name: `Bambu paket maliyeti (${row.pack} × ${row.size} cm: malzeme ${row.material} + gider ${row.leafExtra})`,
            group: 'OTHER', quantity: 1, unit: 'adet', source: 'MANUAL', stockCardId: null, manualUnitCost: row.cost,
            isActive: true, isDefaultExpense: false, defaultExpenseKey: null, defaultAmount: null,
          }],
          pots: [],
        }, false, 'OWNER').catch((e) => this.logger.warn(`Bambu reçetesi kaydedilemedi (${code}): ${e instanceof Error ? e.message : e}`));

        seriesMap[row.key] = variantId.id;
        await this.writeSetting(mapKey(store), seriesMap);
        created.push({ key: row.key, variantId: variantId.id, modelCode: code, productName: name, barcode: variantId.barcode, price });
      } catch (e) {
        errors.push(`${row.key}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (created.length && !flora) void revalidateSite();
    this.logger.log(`Bambu serisi (${store}): ${created.length} ilan açıldı, ${errors.length} hata`);
    return { created, errors };
  }

  private async imagesState(store: StoreCode = 'ERHAN'): Promise<SeriesImages> {
    const s = (await this.readSetting<Partial<SeriesImages>>(imagesKey(store))) ?? {};
    return { uploads: s.uploads ?? [], collage: s.collage ?? null, collageSources: s.collageSources ?? [], common: s.common ?? [], covers: s.covers ?? {}, backup: s.backup ?? {}, appliedAt: s.appliedAt ?? null };
  }

  private firstImage(images: unknown): string | null {
    if (!Array.isArray(images)) return null;
    const x = images.find((i) => typeof i === 'string' && i.trim());
    return typeof x === 'string' ? x.trim() : null;
  }

  /**
   * Kolaj için en çok satan bambu ilanları (seriden açılanlar hariç; ilk görseli olan, aynı görsel tekrar etmez)
   * + şu anki seri görsel durumu (kolaj, ortak liste).
   */
  async imagesInfo(body: unknown) {
    const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const store = storeOf(input);
    const plan = await this.preview({ days: input.days, store });
    const state = await this.imagesState(store);
    const seriesMap = (await this.readSetting<Record<string, number>>(mapKey(store))) ?? {};
    const openedIds = new Set(Object.values(seriesMap).map(Number));
    const all = new Map<number, Listing>();
    for (const l of [...plan.rows.flatMap((r) => r.listings), ...plan.others, ...plan.templates]) if (!openedIds.has(l.variantId)) all.set(l.variantId, l);
    const sorted = [...all.values()].filter((l) => l.imageCount > 0).sort((a, b) => b.sold - a.sold || b.favorites - a.favorites);
    const vs = await this.prisma.trendyolProductVariant.findMany({ where: { id: { in: sorted.slice(0, 60).map((l) => l.variantId) }, storeCode: store }, select: { id: true, images: true } });
    const img = new Map(vs.map((v) => [v.id, this.firstImage(v.images)]));
    const allImgs = new Map(vs.map((v) => [v.id, Array.isArray(v.images) ? (v.images as unknown[]).filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 6) : []]));
    const seen = new Set<string>();
    const candidates: Array<{ variantId: number; modelCode: string | null; productName: string; sold: number; image: string; images: string[] }> = [];
    for (const l of sorted.slice(0, 60)) {
      const image = img.get(l.variantId);
      if (!image || seen.has(image)) continue;
      seen.add(image);
      candidates.push({ variantId: l.variantId, modelCode: l.modelCode, productName: l.productName, sold: l.sold, image, images: allImgs.get(l.variantId) ?? [image] });
      if (candidates.length >= 12) break;
    }
    const existing = plan.rows.flatMap((r) => r.listings.map((l) => ({ variantId: l.variantId, pack: r.pack, size: r.size, modelCode: l.modelCode, status: l.status }))).filter((l) => !openedIds.has(l.variantId));
    return {
      candidates,
      uploads: state.uploads,
      templateImages: plan.summary.template?.images ?? [],
      collage: state.collage,
      collageSources: state.collageSources,
      common: state.common,
      appliedAt: state.appliedAt,
      existing,
    };
  }

  /** Seçilen (en fazla 4) ilanın ilk görselinden 2×2 kolaj (1200×1200, beyaz zemin) — ffmpeg ile. */
  async makeCollage(body: unknown) {
    const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const store = storeOf(input);
    // Kaynak: yüklenen fotoğraflar (images) veya ilanların ilk görseli (variantIds)
    const uploaded = (await this.imagesState(store)).uploads;
    const imgs = Array.from(new Set((Array.isArray(input.images) ? input.images : []).map((x) => String(x ?? '').trim()).filter((x) => uploaded.includes(x)))).slice(0, 4);
    const ids = imgs.length ? [] : Array.from(new Set((Array.isArray(input.variantIds) ? input.variantIds : []).map((x) => Math.trunc(Number(x))).filter((x) => x > 0))).slice(0, 4);
    if (imgs.length < 2 && ids.length < 2) throw new BadRequestException('Kolaj için en az 2 fotoğraf / ilan seçin.');
    const vs = ids.length ? await this.prisma.trendyolProductVariant.findMany({ where: { id: { in: ids }, storeCode: store }, select: { id: true, images: true } }) : [];
    const sources = imgs.length ? [...imgs] : ids.map((id) => this.firstImage(vs.find((v) => v.id === id)?.images)).filter((x): x is string => Boolean(x));
    if (sources.length < 2) throw new BadRequestException('Seçilen ilanların görseli yok.');
    while (sources.length < 4) sources.push(sources[sources.length % 2]);
    const tmp = await fs.mkdtemp(join(tmpdir(), 'bambu-kolaj-'));
    try {
      const files: string[] = [];
      for (let i = 0; i < 4; i += 1) files.push(await this.localImage(sources[i], join(tmp, `in-${i}`)));
      const dir = join(process.cwd(), 'uploads', 'trendyol-variants');
      await fs.mkdir(dir, { recursive: true });
      const name = `bambu-kolaj-${Date.now()}.jpg`;
      // şeffaf PNG'ler siyaha dönmesin: her kare beyaz zemin üstüne bindirilir
      const cell = (i: number) => `color=white:s=600x600:d=1[b${i}];[${i}:v]scale=584:584:force_original_aspect_ratio=decrease,format=rgba[f${i}];[b${i}][f${i}]overlay=(W-w)/2:(H-h)/2,setsar=1[v${i}]`;
      const filter = `${[0, 1, 2, 3].map(cell).join(';')};[v0][v1][v2][v3]xstack=inputs=4:layout=0_0|w0_0|0_h0|w0_h0[out]`;
      const args = ['-y', ...files.flatMap((f) => ['-i', f]), '-filter_complex', filter, '-map', '[out]', '-frames:v', '1', '-q:v', '3', join(dir, name)];
      await new Promise<void>((resolve, reject) => execFile('ffmpeg', args, { timeout: 60000 }, (err, _o, stderr) => (err ? reject(new Error(`Kolaj oluşturulamadı: ${String(stderr).split('\n').filter(Boolean).slice(-1)[0] ?? err.message}`)) : resolve())));
      const imagePath = `/uploads/trendyol-variants/${name}`;
      const state = await this.imagesState(store);
      await this.writeSetting(imagesKey(store), { ...state, collage: imagePath, collageSources: ids });
      return { imagePath };
    } finally {
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Kendi fotoğrafların: uploads/trendyol-variants/bambu-ortak-*.jpg, mağazanın seri görsel kaydına eklenir (en fazla 20). */
  async uploadImages(storeValue: unknown, files: Express.Multer.File[]) {
    const store = storeOf({ store: storeValue });
    const ok = files.filter((f) => /^image\/(jpeg|png|webp)$/i.test(f.mimetype) && f.buffer?.length);
    if (!ok.length) throw new BadRequestException('JPG / PNG / WEBP fotoğraf seçin.');
    const dir = join(process.cwd(), 'uploads', 'trendyol-variants');
    await fs.mkdir(dir, { recursive: true });
    const paths: string[] = [];
    for (const f of ok) {
      const ext = /png/i.test(f.mimetype) ? 'png' : /webp/i.test(f.mimetype) ? 'webp' : 'jpg';
      const name = `bambu-ortak-${store.toLowerCase()}-${Date.now()}-${Math.round(Math.random() * 1e6)}.${ext}`;
      await fs.writeFile(join(dir, name), f.buffer);
      paths.push(`/uploads/trendyol-variants/${name}`);
    }
    const state = await this.imagesState(store);
    const uploads = Array.from(new Set([...state.uploads, ...paths])).slice(-20);
    await this.writeSetting(imagesKey(store), { ...state, uploads });
    return { uploads, added: paths };
  }

  async removeUpload(body: unknown) {
    const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const store = storeOf(input);
    const state = await this.imagesState(store);
    const uploads = state.uploads.filter((u) => u !== String(input.path ?? ''));
    await this.writeSetting(imagesKey(store), { ...state, uploads });
    return { uploads };
  }

  private async localImage(src: string, base: string) {
    if (src.startsWith('/uploads/')) return join(process.cwd(), src.replace(/^\/+/, ''));
    if (!/^https?:\/\//i.test(src)) throw new BadRequestException(`Görsel okunamadı: ${src}`);
    const res = await fetch(src);
    if (!res.ok) throw new BadRequestException(`Görsel indirilemedi (${res.status}): ${src}`);
    const file = `${base}.img`;
    await fs.writeFile(file, Buffer.from(await res.arrayBuffer()));
    return file;
  }

  /**
   * Seri ilanlarının görselleri: 1. görsel ilanın kendi kapağı (yoksa mevcut ilk görseli), 2. ve sonrası HERKESTE AYNI
   * (kolaj + ortak görseller, toplam en fazla 6). Seriden açılanlar her zaman; var olan seri ilanları `includeExisting` ile.
   * Eski görseller ilk değişiklikte `bamboo_series_images.backup`'a yazılır. Pazaryerine göndermez.
   */
  async applyImages(body: unknown) {
    const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const store = storeOf(input);
    const state = await this.imagesState(store);
    const okPath = (x: unknown) => typeof x === 'string' && /^(\/uploads\/|https?:\/\/)/i.test(x.trim());
    const covers = { ...state.covers };
    if (input.covers && typeof input.covers === 'object') {
      for (const [k, v] of Object.entries(input.covers as Record<string, unknown>)) if (Number(k) > 0 && okPath(v)) covers[String(Math.trunc(Number(k)))] = String(v).trim();
    }
    if (input.recordOnly) {
      await this.writeSetting(imagesKey(store), { ...state, covers });
      return { updated: 0, variantIds: [], common: state.common };
    }
    const common = Array.isArray(input.common)
      ? Array.from(new Set(input.common.filter(okPath).map((x) => String(x).trim()))).slice(0, MAX_IMAGES - 1)
      : state.common;
    if (!common.length) throw new BadRequestException('Ortak görsel listesi boş (önce kolajı yapın).');
    const seriesMap = (await this.readSetting<Record<string, number>>(mapKey(store))) ?? {};
    const ids = new Set(Object.values(seriesMap).map(Number).filter((n) => n > 0));
    if (input.includeExisting) {
      const plan = await this.preview({ days: input.days, store });
      for (const l of plan.rows.flatMap((r) => r.listings)) ids.add(l.variantId);
    }
    if (Array.isArray(input.variantIds)) {
      const only = new Set(input.variantIds.map(Number));
      for (const id of [...ids]) if (!only.has(id)) ids.delete(id);
    }
    if (!ids.size) throw new BadRequestException('Görseli değişecek ilan yok.');
    const vs = await this.prisma.trendyolProductVariant.findMany({
      where: { id: { in: [...ids] }, storeCode: store },
      select: { id: true, images: true, productId: true, product: { select: { id: true, imageUrls: true } } },
    });
    const backup = { ...state.backup };
    const commonSet = new Set(common);
    let updated = 0;
    for (const v of vs) {
      if (!backup[String(v.id)]) backup[String(v.id)] = { images: v.images, imageUrls: v.product?.imageUrls ?? null };
      const current = this.firstImage(v.images);
      const old = backup[String(v.id)];
      // Kapak: kayıtlı kapak → yoksa ilk görsel (ortak listede değilse, kolaj değilse)
      const first = covers[String(v.id)] ?? (current && !commonSet.has(current) && current !== state.collage ? current : this.firstImage(old.images) ?? null);
      const images = Array.from(new Set([...(first ? [first] : []), ...common])).slice(0, MAX_IMAGES);
      const productId = v.productId ?? v.product?.id ?? null;
      await this.prisma.$transaction([
        this.prisma.trendyolProductVariant.update({ where: { id: v.id }, data: { images: images as Prisma.InputJsonValue } }),
        ...(productId
          ? [
              // ürün kartında sadece ortak liste: yayında variant.images + product.imageUrls birleşir → sıra korunur
              this.prisma.product.update({ where: { id: productId }, data: { imageUrls: common as Prisma.InputJsonValue } }),
              this.prisma.mediaFile.deleteMany({ where: { productId, folderName: 'Trendyol Varyasyon Görselleri', filePath: { notIn: images } } }),
            ]
          : []),
      ]);
      updated += 1;
    }
    await this.writeSetting(imagesKey(store), { ...state, covers, common, backup, appliedAt: new Date().toISOString() });
    return { updated, variantIds: vs.map((v) => v.id), common };
  }

  /**
   * Seri ilanlarının TÜM görsellerini siler (baştan yüklemek için): variant.images, product.imageUrls ve
   * 'Trendyol Varyasyon Görselleri' medya kayıtları boşalır; kayıtlı kapaklar ve ortak liste temizlenir.
   * Seriden açılanlar her zaman, var olan seri ilanları `includeExisting` ile. Pazaryerine göndermez.
   */
  async resetImages(body: unknown) {
    const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const store = storeOf(input);
    const seriesMap = (await this.readSetting<Record<string, number>>(mapKey(store))) ?? {};
    const ids = new Set(Object.values(seriesMap).map(Number).filter((n) => n > 0));
    if (input.includeExisting) {
      const plan = await this.preview({ days: input.days, store });
      for (const l of plan.rows.flatMap((r) => r.listings)) ids.add(l.variantId);
    }
    if (!ids.size) throw new BadRequestException('Görseli silinecek ilan yok.');
    const vs = await this.prisma.trendyolProductVariant.findMany({
      where: { id: { in: [...ids] }, storeCode: store },
      select: { id: true, images: true, productId: true, product: { select: { imageUrls: true } } },
    });
    const state = await this.imagesState(store);
    const backup = { ...state.backup };
    for (const v of vs) {
      if (!backup[String(v.id)]) backup[String(v.id)] = { images: v.images, imageUrls: v.product?.imageUrls ?? null };
      await this.prisma.$transaction([
        this.prisma.trendyolProductVariant.update({ where: { id: v.id }, data: { images: [] as Prisma.InputJsonValue } }),
        ...(v.productId
          ? [
              this.prisma.product.update({ where: { id: v.productId }, data: { imageUrls: [] as Prisma.InputJsonValue } }),
              this.prisma.mediaFile.deleteMany({ where: { productId: v.productId, folderName: 'Trendyol Varyasyon Görselleri' } }),
            ]
          : []),
      ]);
    }
    await this.writeSetting(imagesKey(store), { ...state, covers: {}, common: [], collage: null, collageSources: [], backup, appliedAt: null });
    return { cleared: vs.length };
  }

  /** Bu seriden açılmış ilanlar (kapak / gönderim için): "paket-boy" → ilan. */
  async opened(storeValue?: unknown) {
    const store = storeOf({ store: storeValue });
    const seriesMap = (await this.readSetting<Record<string, number>>(mapKey(store))) ?? {};
    const ids = Object.values(seriesMap).map(Number).filter((n) => n > 0);
    if (!ids.length) return { items: [] };
    const vs = await this.prisma.trendyolProductVariant.findMany({
      where: { id: { in: ids }, storeCode: store },
      select: { id: true, barcode: true, currentModelCode: true, productName: true, images: true, status: true, trendyolSalePrice: true, product: { select: { imageUrls: true } } },
    });
    const byId = new Map(vs.map((v) => [v.id, v]));
    const imgState = await this.imagesState(store);
    const covers = imgState.covers;
    const common = new Set([...imgState.common, ...(imgState.collage ? [imgState.collage] : [])]);
    const items = Object.entries(seriesMap).flatMap(([key, id]) => {
      const v = byId.get(Number(id));
      if (!v) return [];
      const [pack, size] = key.split('-').map(Number);
      const images = Array.isArray(v.images) ? (v.images as unknown[]).map(String) : [];
      // Kapak = ürün kartındaki (şablon) görsellerde olmayan ilk görsel
      const base = new Set(Array.isArray(v.product?.imageUrls) ? (v.product!.imageUrls as unknown[]).map(String) : []);
      return [{ key, pack, size, variantId: v.id, modelCode: v.currentModelCode, productName: v.productName, barcode: v.barcode, status: v.status, price: Number(v.trendyolSalePrice ?? 0), images, hasCover: Boolean(images[0]) && (covers[String(v.id)] === images[0] || (!base.has(images[0]) && !common.has(images[0]))) }];
    }).sort((a, b) => a.pack - b.pack || a.size - b.size);
    return { items };
  }

  /**
   * Seri ilanlarının son pazaryeri gönderim sonucu. Trendyol ürün açma asenkron: "gönderildi" cevabı onay demek
   * değildir → batch durumu sorgulanır, reddedilenlerin nedeni gösterilir (aynı batch bir kez sorgulanır).
   */
  async sendStatus(body: unknown) {
    const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const store = storeOf(input);
    const { items } = await this.opened(store);
    if (!items.length) return { rows: [] };
    const logs = await this.prisma.publishingLog.findMany({
      where: { variantId: { in: items.map((i) => i.variantId) }, actionType: 'LIVE_SEND' },
      orderBy: { id: 'desc' },
      select: { variantId: true, status: true, errorMessage: true, requestPayload: true, responseBody: true, createdAt: true },
    });
    const latest = new Map<string, (typeof logs)[number]>();
    for (const log of logs) {
      const req = (log.requestPayload ?? {}) as Record<string, unknown>;
      const res = (log.responseBody ?? {}) as Record<string, unknown>;
      const platform = String(req.platform ?? res.platform ?? '').toUpperCase();
      const k = `${log.variantId}|${platform}`;
      if (platform && !latest.has(k)) latest.set(k, log);
    }
    const batchCache = new Map<string, Promise<{ ok: boolean; message: string; batchStatus?: string }>>();
    const rows: Array<Record<string, unknown>> = [];
    for (const item of items) {
      const platforms: Array<Record<string, unknown>> = [];
      for (const [k, log] of latest) {
        const [vid, platform] = k.split('|');
        if (Number(vid) !== item.variantId) continue;
        const res = (log.responseBody ?? {}) as Record<string, unknown>;
        const row: Record<string, unknown> = { platform, sentAt: log.createdAt, ok: log.status === 'SUCCESS', state: log.status === 'SUCCESS' ? 'SENT' : 'FAILED', message: log.errorMessage || String(res.message ?? '') };
        const batchId = String(res.batchRequestId ?? '').split(',')[0];
        if (platform === 'TRENDYOL' && log.status === 'SUCCESS' && batchId) {
          if (!batchCache.has(batchId)) batchCache.set(batchId, this.integrations.checkBatchStatus('TRENDYOL', batchId, store).catch((e) => ({ ok: false, message: `Sorgulanamadı: ${(e as Error).message}` })));
          const check = await batchCache.get(batchId)!;
          row.ok = check.ok;
          row.state = !check.ok ? 'REJECTED' : check.batchStatus && check.batchStatus !== 'COMPLETED' ? 'PENDING' : 'DONE';
          row.message = check.ok ? check.message : `Trendyol reddetti: ${check.message}`;
        }
        platforms.push(row);
      }
      rows.push({ variantId: item.variantId, key: item.key, modelCode: item.modelCode, pack: item.pack, size: item.size, status: item.status, platforms });
    }
    return { rows };
  }

  /** Var olan seri ilanlarının fiyatını önizlemedeki yeni fiyata çeker ve pazaryerlerine gönderir (indirim izinli, geri alınabilir). */
  async applyPrices(body: unknown) {
    const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const only = Array.isArray(input.variantIds) ? new Set(input.variantIds.map(Number)) : null;
    const store = storeOf(input);
    const plan = await this.preview({ days: input.days, store });
    // onlyManual: sadece elle fiyat yazılan satırlar (diğer boy/paketlere dokunulmaz)
    const onlyManual = input.onlyManual === true;
    const items = plan.rows
      .filter((r) => !onlyManual || r.source === 'MANUAL')
      .flatMap((r) => r.priceUpdates)
      .filter((u) => u.next > 0 && u.status === 'ACTIVE' && Math.abs(u.next - u.current) >= 1 && (!only || only.has(u.variantId)))
      .map((u) => ({ variantId: u.variantId, price: u.next }));
    if (!items.length) throw new BadRequestException('Fiyatı değişecek aktif ilan yok.');
    return store === 'FLORA'
      ? this.bulkPrice.applyTargets(items, 'Flora bambu paket serisi fiyat düzeltmesi', { flora: true })
      : this.bulkPrice.applyTargets(items, 'Bambu paket serisi fiyat düzeltmesi');
  }

  private modelCode(v: { currentModelCode: string | null; proposedModelCode: string | null; product?: { modelCode: string | null } | null }) {
    return v.product?.modelCode || v.currentModelCode || v.proposedModelCode || null;
  }

  /** Mağazanın pazaryeri satışları (iptal/iade hariç), barkod ve SKU anahtarıyla. Flora siparişleri FLORA_ önekli. */
  private async erhanSales(days: number, store: StoreCode = 'ERHAN') {
    const floraPattern = 'FLORA\\_%';
    if (store === 'FLORA') return this.floraSales(days, floraPattern);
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

  private async floraSales(days: number, floraPattern: string) {
    const rows = await this.prisma.$queryRaw<Array<{ key: string; quantity: number }>>`
      SELECT k.key, SUM(k.quantity)::float AS quantity FROM (
        SELECT i.barcode AS key, i.quantity FROM marketplace_order_items i JOIN marketplace_orders o ON o.id = i.order_id
        WHERE o.external_order_id LIKE ${floraPattern} AND COALESCE(o.order_date, o.created_at) >= NOW() - make_interval(days => ${days}::int) AND o.status !~* '(cancel|iptal|return|iade|undeliver)'
        UNION ALL
        SELECT i.sku AS key, i.quantity FROM marketplace_order_items i JOIN marketplace_orders o ON o.id = i.order_id
        WHERE o.external_order_id LIKE ${floraPattern} AND COALESCE(o.order_date, o.created_at) >= NOW() - make_interval(days => ${days}::int) AND o.status !~* '(cancel|iptal|return|iade|undeliver)' AND i.sku IS DISTINCT FROM i.barcode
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
}
