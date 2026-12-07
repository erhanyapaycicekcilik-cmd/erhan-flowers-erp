import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import {
  BambooPricingSettings,
  DEFAULT_BAMBOO_PRICING,
  bambooPriceTable,
  bambooSeriesSizes,
  classifyBambooName,
  compareAnchor,
  groupForSize,
  normalizeBambooPricing,
  parseSizeCm,
} from '../common/bamboo-series';

const SETTINGS_KEY = 'bamboo_single_pricing';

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

// Tekli bambu (saksısız) 50–250 cm boy serisi — 1. adım: SADECE OKUMA.
// Erhan Flowers ilanlarını tarar, 41 boyla eşleştirir, maliyetten fiyat önizlemesi ve şablon (en çok satan) önerisi verir.
// Hiçbir ilanı açmaz / fiyat göndermez; sadece fiyat ayarları app_settings'e kaydedilebilir.
@Injectable()
export class BambooSeriesService {
  constructor(private readonly prisma: PrismaService) {}

  async getSettings(): Promise<BambooPricingSettings> {
    const rows = await this.prisma.$queryRaw<Array<{ value: string }>>`SELECT value FROM app_settings WHERE key = ${SETTINGS_KEY} LIMIT 1`;
    if (!rows[0]?.value) return { ...DEFAULT_BAMBOO_PRICING };
    try {
      return normalizeBambooPricing(JSON.parse(rows[0].value));
    } catch {
      return { ...DEFAULT_BAMBOO_PRICING };
    }
  }

  async saveSettings(body: unknown) {
    const settings = normalizeBambooPricing(body, await this.getSettings());
    const json = JSON.stringify(settings);
    await this.prisma.$executeRaw`
      INSERT INTO app_settings (key, value, updated_at) VALUES (${SETTINGS_KEY}, ${json}, NOW())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`;
    return settings;
  }

  async preview(body: unknown) {
    const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const days = Math.min(365, Math.max(7, Math.trunc(Number(input.days) || 90)));
    const settings = normalizeBambooPricing(input.pricing ?? {}, await this.getSettings());
    const sizes = bambooSeriesSizes();
    const priceRows = bambooPriceTable(sizes, settings);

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
      const favorites = v.trendyolFavoriteCount ?? 0;
      const ratings = v.trendyolRatingCount ?? 0;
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
        favorites,
        ratings,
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

    const rows = priceRows.map((p) => {
      const found = (bySize.get(p.size) ?? []).sort(compareAnchor);
      const current = found[0]?.trendyolSalePrice ?? 0;
      const rule = groupForSize(p.size, settings.groups);
      const anchor = rule ? (bySize.get(rule.anchorSize) ?? []).slice().sort(compareAnchor)[0] ?? null : null;
      return {
        ...p,
        group: rule
          ? { from: rule.from, to: rule.to, anchorSize: rule.anchorSize, isAnchor: rule.anchorSize === p.size, anchorVariantId: anchor?.variantId ?? null, anchorModelCode: anchor?.modelCode ?? null }
          : null,
        state: found.length === 0 ? 'MISSING' : found.length > 1 ? 'DUPLICATE' : 'EXISTS',
        listings: found,
        changePercent: current > 0 && p.marketplace > 0 ? Math.round(((p.marketplace - current) / current) * 1000) / 10 : null,
      };
    });

    // Her grubun ana ilanı: o boydaki ilanlardan en çok favori + tavsiye (değerlendirme) alan
    const groups = settings.groups.map((g) => {
      const candidates = (bySize.get(g.anchorSize) ?? []).slice().sort(compareAnchor);
      const members = sizes.filter((size) => size >= g.from && size <= g.to);
      return {
        ...g,
        anchor: candidates[0] ?? null,
        candidates,
        sizes: members,
        missingSizes: members.filter((size) => !(bySize.get(size)?.length)),
      };
    });
    const ungroupedSizes = sizes.filter((size) => !groupForSize(size, settings.groups));
    const templates = [...listings].sort(compareAnchor).slice(0, 8);
    const synced = listings.map((l) => l.statsSyncedAt).filter((d): d is Date => Boolean(d)).sort((a, b) => a.getTime() - b.getTime());

    return {
      days,
      settings,
      summary: {
        sizes: sizes.length,
        exists: rows.filter((r) => r.state !== 'MISSING').length,
        missing: rows.filter((r) => r.state === 'MISSING').length,
        duplicate: rows.filter((r) => r.state === 'DUPLICATE').length,
        listings: listings.length,
        offGrid: offGrid.length,
        unparsed: unparsed.length,
        priceDropOver10: rows.filter((r) => r.changePercent != null && r.changePercent < -10).length,
        costMissing: settings.stemRefPrice <= 0,
        ungroupedSizes,
        statsOldest: synced[0] ?? null,
        statsMissing: listings.filter((l) => !l.statsSyncedAt).length,
      },
      rows,
      offGrid: offGrid.sort((a, b) => (a.size ?? 0) - (b.size ?? 0)),
      unparsed,
      excluded,
      templates,
      groups,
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
