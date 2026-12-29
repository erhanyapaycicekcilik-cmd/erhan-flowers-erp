import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { computeRecipeCapacities } from '../common/shared-stock';
import { isSiteOnlyModelCode } from '../common/site-only';
import { productSitePrice } from '../common/site-pricing';
import { cashPrice, matchesAny, stockCardUnitCost } from '../common/stock-melt';
import { storeFilter } from '../common/store';
import { parseWebProductId } from '../common/web-order-stock';
import { PrismaService } from '../prisma/prisma.service';
import { StockCardsService } from '../stock-cards/stock-cards.service';

const DAY = 86400000;
const PAGE = 500;

type Sold = { quantity: number; last: Date | null };

function clamp(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(String(value ?? '').replace(',', '.'));
  return value === undefined || value === '' || !Number.isFinite(n) ? fallback : Math.min(max, Math.max(min, n));
}

const code = (value: unknown) => String(value ?? '').trim().toUpperCase();

@Injectable()
export class StockMeltService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly moduleRef: ModuleRef,
  ) {}

  /** Satmayan / yavaş satan ilanlar + nakit fiyat önerisi */
  async products(query: Record<string, string>) {
    const days = Math.round(clamp(query.days, 90, 7, 365));
    const maxSold = Math.round(clamp(query.maxSold, 0, 0, 100));
    const discountPercent = clamp(query.discount, 20, 0, 80);
    const minProfitPercent = clamp(query.minProfit, 0, 0, 200);
    const store = storeFilter(query.store);
    const since = new Date(Date.now() - days * DAY);

    const all = await this.loadVariants();
    const [{ sold, dataSince }, capacities] = await Promise.all([
      this.salesByVariant(all, since),
      computeRecipeCapacities(this.prisma),
    ]);
    const cardStock = await this.ownCardStock(all);

    const rows = [];
    let skippedNew = 0;
    for (const v of all) {
      if (v.status !== 'ACTIVE' && query.includePassive !== '1') continue;
      if (store && v.storeCode !== store) continue;
      const modelCode = v.currentModelCode ?? v.proposedModelCode;
      if (isSiteOnlyModelCode(modelCode) || isSiteOnlyModelCode(v.barcode)) continue;
      if (!matchesAny(`${v.productName} ${v.trendyolCategoryName ?? ''} ${v.catalogCategory ?? ''} ${v.catalogSubCategory ?? ''} ${modelCode ?? ''} ${v.barcode}`, query.q ?? '')) continue;

      // Gerçek depo adedi: onaylı reçete → ürünün kendi stok kartı → (son çare) ilan adedi
      const recipe = capacities.get(v.id);
      const own = cardStock.get(code(v.barcode)) ?? (modelCode ? cardStock.get(code(modelCode)) : undefined);
      const quantitySource = recipe ? 'RECIPE' : own !== undefined ? 'CARD' : 'LISTING';
      const quantity = Math.max(0, recipe ? recipe.capacity : Math.floor(own ?? v.stockQuantity));
      if (quantity <= 0) continue;

      const s = sold.get(v.id) ?? { quantity: 0, last: null };
      if (s.quantity > maxSold) continue;
      // Pencereden sonra açılan ilan henüz "satmayan" sayılmaz
      if (v.createdAt > since) { skippedNew += 1; continue; }

      const draft = v.productCostDraft;
      const cost = Number(draft?.totalCost ?? 0);
      const marketPrice = Number(v.trendyolSalePrice) || Number(draft?.marketplaceSalePrice ?? 0);
      const sitePrice = productSitePrice({
        modelCode,
        trendyolSalePrice: marketPrice,
        sitePrice: v.product?.sitePrice,
        marketPrice: v.product?.marketPrice,
        shopPrice: v.product?.shopPrice,
      });
      const vatPercent = Number(draft?.vatPercent ?? 20);
      const price = cashPrice({ cost, vatPercent, shippingCost: Number(draft?.shippingCost ?? 0), sitePrice, discountPercent, minProfitPercent });
      rows.push({
        variantId: v.id,
        store: v.storeCode,
        passive: v.status !== 'ACTIVE',
        productName: v.productName,
        modelCode,
        barcode: v.barcode,
        quantity,
        quantitySource,
        soldQuantity: s.quantity,
        lastSoldAt: s.last,
        cost,
        costDraft: Boolean(draft) && draft?.status !== 'APPROVED',
        // Reçetesi eksik üründe taban olduğundan düşük çıkar
        costSuspicious: cost > 0 && sitePrice > 0 && cost * (1 + vatPercent / 100) < sitePrice * 0.15,
        marketPrice,
        sitePrice,
        tiedMoney: Math.round(cost * quantity),
        priceStatus: price.status,
        cashPrice: price.cashPrice,
        cashPriceShipped: price.cashPriceShipped,
        floor: price.floor,
        target: price.target,
        profit: price.profit,
      });
    }
    rows.sort((a, b) => b.tiedMoney - a.tiedMoney || b.sitePrice * b.quantity - a.sitePrice * a.quantity);
    const page = rows.slice(0, PAGE);
    const images = await this.prisma.trendyolProductVariant.findMany({ where: { id: { in: page.map((r) => r.variantId) } }, select: { id: true, images: true } });
    const imageById = new Map(images.map((i) => [i.id, firstImage(i.images)]));
    return {
      days,
      dataSince,
      total: rows.length,
      skippedNew,
      withoutCost: rows.filter((r) => r.cashPrice === null).length,
      rows: page.map((r) => ({ ...r, imageUrl: imageById.get(r.variantId) ?? null })),
    };
  }

  /** Depodaki gerçek mal: hareketsiz stok kartları ve bağlı para (KDV hariç alış maliyetiyle) */
  async cards(query: Record<string, string>) {
    const days = Math.round(clamp(query.days, 90, 7, 365));
    const since = new Date(Date.now() - days * DAY);
    const [cards, moves, lineUses, recipes, variants] = await Promise.all([
      this.prisma.stockCard.findMany({
        where: { status: 'ACTIVE', stockQuantity: { gt: 0 } },
        select: {
          id: true, name: true, sku: true, category: true, unit: true, stockQuantity: true, createdAt: true, imagePath: true,
          manualUnitCostEnabled: true, manualUnitCost: true, automaticUnitCost: true, purchasePrice: true, packageContent: true,
          images: { select: { filePath: true }, orderBy: [{ isMain: 'desc' }, { id: 'asc' }], take: 1 },
        },
      }),
      // Çıkış miktarı bazı akışlarda eksi, bazılarında artı kaydediliyor
      this.prisma.$queryRaw<Array<{ id: number; used: number; last: Date }>>`
        SELECT stock_card_id AS id, COALESCE(SUM(ABS(quantity)) FILTER (WHERE created_at >= ${since}), 0)::float AS used, MAX(created_at) AS last
        FROM stock_movements WHERE type = 'OUT' AND stock_card_id IS NOT NULL AND reference_type IS DISTINCT FROM 'PHOTO_COUNT' GROUP BY stock_card_id`,
      this.prisma.$queryRaw<Array<{ id: number; last: Date }>>`
        SELECT id, MAX(at) AS last FROM (
          SELECT i.stock_card_id AS id, COALESCE(o.order_date, o.created_at) AS at FROM marketplace_order_items i JOIN marketplace_orders o ON o.id = i.order_id
          WHERE i.stock_card_id IS NOT NULL AND COALESCE(o.status, '') !~* '(cancel|iptal|return|iade|undeliver|reject|refund)'
          UNION ALL
          SELECT i.stock_card_id, COALESCE(s.order_date, s.created_at) FROM retail_sale_items i JOIN retail_sales s ON s.id = i.sale_id
          WHERE i.stock_card_id IS NOT NULL AND s.status::text NOT IN ('CANCELLED', 'DRAFT')
        ) x GROUP BY id`,
      this.prisma.$queryRaw<Array<{ id: number; variant_id: number }>>`
        SELECT DISTINCT i.stock_card_id AS id, d.variant_id FROM product_cost_items i JOIN product_cost_drafts d ON d.id = i.draft_id WHERE i.stock_card_id IS NOT NULL AND i.is_active
        UNION
        SELECT DISTINCT p.stock_card_id, d.variant_id FROM product_pot_items p JOIN product_cost_drafts d ON d.id = p.draft_id WHERE p.stock_card_id IS NOT NULL`,
      this.loadVariants(),
    ]);
    const { sold, dataSince } = await this.salesByVariant(variants, since);
    const activeIds = new Set(variants.filter((v) => v.status === 'ACTIVE').map((v) => v.id));
    const moveById = new Map(moves.map((m) => [m.id, m]));
    const lastById = new Map<number, Date>();
    const touch = (id: number, at: Date | null) => {
      const prev = lastById.get(id);
      if (at && (!prev || at > prev)) lastById.set(id, at);
    };
    for (const m of moves) touch(m.id, m.last);
    for (const l of lineUses) touch(l.id, l.last);
    const products = new Map<number, number>();
    for (const r of recipes) {
      // Stok düşümü çalışmamış olsa bile ürünü satan kart "hareketsiz" sayılmaz
      touch(r.id, sold.get(r.variant_id)?.last ?? null);
      if (activeIds.has(r.variant_id)) products.set(r.id, (products.get(r.id) ?? 0) + 1);
    }

    let totalValue = 0;
    let deadValue = 0;
    let withoutCost = 0;
    const rows = [];
    for (const c of cards) {
      if (!matchesAny(`${c.name} ${c.category ?? ''} ${c.sku ?? ''}`, query.q ?? '')) continue;
      const quantity = Number(c.stockQuantity);
      const unitCost = stockCardUnitCost(c);
      const value = Math.round(quantity * unitCost);
      const last = lastById.get(c.id) ?? null;
      const dead = last ? last < since : c.createdAt < since;
      totalValue += value;
      if (!(unitCost > 0)) withoutCost += 1;
      if (!dead) continue;
      deadValue += value;
      rows.push({
        id: c.id, name: c.name, sku: c.sku, category: c.category, unit: c.unit, quantity, unitCost, value, lastUsedAt: last,
        usedQuantity: moveById.get(c.id)?.used ?? 0, productCount: products.get(c.id) ?? 0,
        imageUrl: this.cardImage(c.images[0]?.filePath ?? c.imagePath),
      });
    }
    rows.sort((a, b) => b.value - a.value || b.quantity - a.quantity);
    return { days, dataSince, totalValue, deadValue, withoutCost, total: rows.length, rows: rows.slice(0, PAGE) };
  }

  private loadVariants() {
    return this.prisma.trendyolProductVariant.findMany({
      select: {
        id: true, barcode: true, productName: true, currentModelCode: true, proposedModelCode: true, supplierStockCode: true, storeCode: true, status: true,
        stockQuantity: true, trendyolCategoryName: true, catalogCategory: true, catalogSubCategory: true, trendyolSalePrice: true, createdAt: true, productId: true,
        product: { select: { barcode: true, trendyolBarcode: true, sitePrice: true, marketPrice: true, shopPrice: true } },
        productCostDraft: { select: { totalCost: true, vatPercent: true, shippingCost: true, marketplaceSalePrice: true, status: true } },
      },
    });
  }

  /**
   * Tüm kanallardaki satışlar varyanta bağlanır; her sipariş satırı tek kez sayılır.
   * Model/stok kodu birden çok ilanda ortaksa eşleşmede kullanılmaz (kardeş ilanın satışı bu ilana yazılmasın).
   */
  private async salesByVariant(variants: Awaited<ReturnType<StockMeltService['loadVariants']>>, since: Date) {
    const byBarcode = new Map<string, number>();
    const byCode = new Map<string, number | null>();
    const byProduct = new Map<number, number>();
    for (const v of variants) {
      byBarcode.set(code(v.barcode), v.id);
      if (v.productId) byProduct.set(v.productId, v.id);
      const codes = new Set([v.currentModelCode, v.proposedModelCode, v.supplierStockCode, v.product?.barcode, v.product?.trendyolBarcode].map(code).filter(Boolean));
      for (const c of codes) byCode.set(c, byCode.has(c) && byCode.get(c) !== v.id ? null : v.id);
    }
    const resolve = (...values: unknown[]): number | undefined => {
      const keys = values.map(code).filter(Boolean);
      // Eski Flora ilanları Erhan kodunun başına FL- eklenerek açılmıştı
      const all = [...keys, ...keys.filter((k) => k.startsWith('FL-')).map((k) => k.slice(3))];
      for (const k of all) { const id = byBarcode.get(k); if (id) return id; }
      for (const k of all) { const id = byCode.get(k); if (id) return id; }
      return undefined;
    };

    const [market, retail, web, first] = await Promise.all([
      this.prisma.$queryRaw<Array<{ barcode: string | null; sku: string | null; qty: number; last: Date }>>`
        SELECT i.barcode, i.sku, COALESCE(SUM(i.quantity) FILTER (WHERE COALESCE(o.order_date, o.created_at) >= ${since}), 0)::float AS qty, MAX(COALESCE(o.order_date, o.created_at)) AS last
        FROM marketplace_order_items i JOIN marketplace_orders o ON o.id = i.order_id
        WHERE COALESCE(o.status, '') !~* '(cancel|iptal|return|iade|undeliver|reject|refund)' GROUP BY i.barcode, i.sku`,
      // Pazaryerinden aktarılan satışlar marketplace_orders'ta sayıldı; burada sadece elle girilenler
      this.prisma.$queryRaw<Array<{ variant_id: number | null; barcode: string | null; model_code: string | null; qty: number; last: Date }>>`
        SELECT i.variant_id, i.barcode, i.model_code, COALESCE(SUM(i.quantity) FILTER (WHERE COALESCE(s.order_date, s.created_at) >= ${since}), 0)::float AS qty, MAX(COALESCE(s.order_date, s.created_at)) AS last
        FROM retail_sale_items i JOIN retail_sales s ON s.id = i.sale_id
        WHERE s.status::text NOT IN ('CANCELLED', 'DRAFT') AND s.channel::text IN ('STORE', 'PHONE', 'WHATSAPP', 'INSTAGRAM', 'OTHER')
          AND (s.integration_sync_status IS NULL OR s.integration_sync_status = 'MANUAL')
        GROUP BY i.variant_id, i.barcode, i.model_code`,
      this.prisma.$queryRaw<Array<{ product_id: string; qty: number; last: Date }>>`
        SELECT i.product_id, COALESCE(SUM(i.quantity) FILTER (WHERE o.created_at >= ${since}), 0)::float AS qty, MAX(o.created_at) AS last
        FROM web_order_items i JOIN web_orders o ON o.id = i.order_id
        WHERE o.status::text <> 'CANCELLED' AND (o.paid_at IS NOT NULL OR o.status::text <> 'PENDING') GROUP BY i.product_id`,
      this.prisma.$queryRaw<Array<{ first: Date | null }>>`SELECT MIN(COALESCE(order_date, created_at)) AS first FROM marketplace_orders`,
    ]);

    const sold = new Map<number, Sold>();
    const add = (id: number | null | undefined, qty: number, last: Date) => {
      if (!id) return;
      const cur = sold.get(id) ?? { quantity: 0, last: null };
      cur.quantity += Number(qty);
      if (!cur.last || last > cur.last) cur.last = last;
      sold.set(id, cur);
    };
    for (const r of market) add(resolve(r.barcode, r.sku), r.qty, r.last);
    for (const r of retail) add(r.variant_id ?? resolve(r.barcode, r.model_code), r.qty, r.last);
    for (const r of web) {
      const { productId, variantId } = parseWebProductId(r.product_id);
      add(variantId ?? (productId ? byProduct.get(productId) : undefined), r.qty, r.last);
    }
    return { sold, dataSince: first[0]?.first ?? null };
  }

  /** Reçetesiz (hazır alınan) üründe barkod / model koduyla eşleşen stok kartının adedi */
  private async ownCardStock(variants: Awaited<ReturnType<StockMeltService['loadVariants']>>) {
    const wanted = new Set(variants.flatMap((v) => [v.barcode, v.currentModelCode, v.proposedModelCode]).map(code).filter(Boolean));
    const cards = await this.prisma.stockCard.findMany({ where: { status: 'ACTIVE' }, select: { barcode: true, model: true, sku: true, stockQuantity: true } });
    const out = new Map<string, number>();
    for (const c of cards) {
      for (const k of new Set([c.barcode, c.sku, c.model].map(code).filter(Boolean))) {
        if (wanted.has(k) && !out.has(k)) out.set(k, Number(c.stockQuantity));
      }
    }
    return out;
  }

  private cardImage(path: string | null | undefined): string | null {
    if (!path) return null;
    // StockCardsModule ProductsModule'ü import ettiği için doğrudan enjekte edilemez (döngü)
    try { return this.moduleRef.get(StockCardsService, { strict: false }).publicImagePath(path); } catch { return path; }
  }
}

function firstImage(images: unknown): string | null {
  const list = Array.isArray(images) ? images : images && typeof images === 'object' ? Object.values(images as Record<string, unknown>) : [];
  for (const item of list) {
    const url = typeof item === 'string' ? item : (item as Record<string, unknown> | null)?.url ?? (item as Record<string, unknown> | null)?.imageUrl;
    if (typeof url === 'string' && url.trim()) return url.trim();
  }
  return null;
}
