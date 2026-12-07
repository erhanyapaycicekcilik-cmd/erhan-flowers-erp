// Tekli bambu (saksısız) boy serisi: 50–250 cm, 10'ar cm (21 boy, her biri ayrı ilan). Ad çözümleme + maliyetten fiyat tablosu.
// Sadece hesap yapar; veritabanına / pazaryerine dokunmaz.
import { isPotlessName, psychRound } from './potless';

export const BAMBOO_SERIES_MIN = 50;
export const BAMBOO_SERIES_MAX = 250;
export const BAMBOO_SERIES_STEP = 10;

export function bambooSeriesSizes(min = BAMBOO_SERIES_MIN, max = BAMBOO_SERIES_MAX, step = BAMBOO_SERIES_STEP) {
  const out: number[] = [];
  for (let s = min; s <= max; s += step) out.push(s);
  return out;
}

/** Adındaki boy: "… 150 Cm …" → 150, "1.5 m" / "1,5 metre" → 150. Bulunamazsa null. */
export function parseSizeCm(name: string): number | null {
  const text = String(name ?? '');
  const cm = text.match(/(\d{2,3})\s*cm\b/i);
  if (cm) return Number(cm[1]);
  const m = text.match(/\b(\d)[.,](\d{1,2})\s*(m|mt|metre)\b/i);
  if (m) return Math.round(Number(`${m[1]}.${m[2]}`) * 100);
  return null;
}

const BAMBOO = /bambu/i;
// Çoklu / paravan / saksılı ürünler tekli sayılmaz
const NOT_SINGLE = /(paravan|seperat|separat|çit|cit\b|duvar|set\b|takım|takim)/i;
const MULTI_COUNT = /\b([2-9]|[1-9]\d)\s*(adet|ad\.|li\b|lı\b|lu\b|lü\b|'li|'lı|'lu|'lü|gövde|govde|dal\b)/i;

export function classifyBambooName(name: string): { single: boolean; reason?: string } {
  const text = String(name ?? '');
  if (!BAMBOO.test(text)) return { single: false, reason: 'Adında bambu yok' };
  if (!isPotlessName(text)) return { single: false, reason: 'Saksısız değil' };
  if (NOT_SINGLE.test(text)) return { single: false, reason: 'Paravan / set' };
  if (MULTI_COUNT.test(text)) return { single: false, reason: 'Birden fazla gövde' };
  return { single: true };
}

/**
 * Yaprak: gövde boyunca her `leafEveryCm` cm'de 1 tekli yaprak + tepede `topLeaves` (ikili) yaprak.
 * Varsayılan 10 cm / 2 → 100 cm = 10 + 2 = 12, 50 cm = 7, 250 cm = 27.
 */
export function leavesForHeight(height: number, s: Pick<BambooPricingSettings, 'topLeaves' | 'leafEveryCm'> = DEFAULT_BAMBOO_PRICING) {
  return Math.max(0, Math.round(s.topLeaves + height / Math.max(1, s.leafEveryCm)));
}

/**
 * Gövde maliyeti referans boydan oranla: 200 cm gövde 14 ₺ → 100 cm = yarım gövde 7 ₺, 160 cm = 11,20 ₺.
 * (Gövde boydan 10 cm kısa kesilir, tepedeki yaprak 10 cm'i tamamlar; artan parça kısa boylarda kullanılır.)
 */
export function stemCostForHeight(height: number, s: Pick<BambooPricingSettings, 'stemRefLength' | 'stemRefPrice'>) {
  return Math.round(((s.stemRefPrice * height) / Math.max(1, s.stemRefLength)) * 100) / 100;
}

export type BambooPriceSource = 'AUTO' | 'MARKET' | 'OURS' | 'COST';

export type BambooPricingSettings = {
  stemRefLength: number; // referans gövde boyu (cm), varsayılan 200
  stemRefPrice: number; // referans gövdenin adet maliyeti (₺)
  topLeaves: number; // tepedeki (ikili) yaprak adedi
  leafEveryCm: number; // gövde boyunca kaç cm'de 1 yaprak
  leafCost: number; // yaprak başı ₺
  laborPerLeaf: number; // yaprak başı işçilik ₺
  overheadPerLeaf: number; // yaprak başı genel gider ₺
  expensePerLeaf: number; // yaprak başı masraf ₺
  commissionPercent: number; // e-ticaret komisyonu (site fiyatı vergisiz × (1 + komisyon))
  shippingCost: number; // kargo maliyeti ₺ (kâr/KDV'den sonra fiyata eklenir — Ürün Merkezi kuralı)
  shippingSource: 'MANUAL' | 'TRENDYOL'; // TRENDYOL = boy bazında gerçek kargo kesintisi (yoksa elle girilen)
  profitMarginPercent: number; // dükkan kârı (maliyet üstüne)
  minMarginPercent: number; // alt sınır: öneri bu kârın altına inmez
  vatPercent: number;
  priceSource: BambooPriceSource; // AUTO = piyasa → bizim mevcut → maliyet
  marketOffsetPercent: number; // piyasa medyanına göre (ör. -5 = %5 altı)
  oursOffsetPercent: number; // mevcut fiyatımıza göre
  leaves: Record<string, number>; // boy → yaprak adedi (elle değiştirilen)
  prices: Record<string, number>; // boy → elle pazaryeri fiyatı
};

export const DEFAULT_BAMBOO_PRICING: BambooPricingSettings = {
  stemRefLength: 200,
  stemRefPrice: 14,
  topLeaves: 2,
  leafEveryCm: 10,
  leafCost: 1.25,
  laborPerLeaf: 1,
  overheadPerLeaf: 1,
  expensePerLeaf: 1,
  commissionPercent: 25,
  shippingCost: 0,
  shippingSource: 'TRENDYOL',
  profitMarginPercent: 50,
  minMarginPercent: 20,
  vatPercent: 20,
  priceSource: 'COST',
  marketOffsetPercent: -5,
  oursOffsetPercent: 0,
  leaves: {},
  prices: {},
};

const num = (v: unknown, fallback: number, min = 0, max = 1_000_000) => {
  const n = Number(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) && String(v ?? '').trim() !== '' ? Math.min(max, Math.max(min, Math.round(n * 100) / 100)) : fallback;
};
const numMap = (v: unknown) => {
  const out: Record<string, number> = {};
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    const key = Math.trunc(Number(k));
    const n = Number(String(x ?? '').replace(',', '.'));
    if (key > 0 && String(x ?? '').trim() !== '' && Number.isFinite(n) && n >= 0) out[String(key)] = Math.round(n * 100) / 100;
  }
  return out;
};
const SOURCES: BambooPriceSource[] = ['AUTO', 'MARKET', 'OURS', 'COST'];

export function normalizeBambooPricing(input: unknown, base: BambooPricingSettings = DEFAULT_BAMBOO_PRICING): BambooPricingSettings {
  const b = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const d = DEFAULT_BAMBOO_PRICING;
  const source = String(b.priceSource ?? '').toUpperCase() as BambooPriceSource;
  return {
    stemRefLength: num(b.stemRefLength, base.stemRefLength ?? d.stemRefLength, 1, 1000),
    stemRefPrice: num(b.stemRefPrice, base.stemRefPrice ?? d.stemRefPrice),
    topLeaves: num(b.topLeaves, base.topLeaves ?? d.topLeaves, 0, 50),
    leafEveryCm: num(b.leafEveryCm, base.leafEveryCm ?? d.leafEveryCm, 1, 200),
    leafCost: num(b.leafCost, base.leafCost ?? d.leafCost),
    laborPerLeaf: num(b.laborPerLeaf, base.laborPerLeaf ?? d.laborPerLeaf),
    overheadPerLeaf: num(b.overheadPerLeaf, base.overheadPerLeaf ?? d.overheadPerLeaf),
    expensePerLeaf: num(b.expensePerLeaf, base.expensePerLeaf ?? d.expensePerLeaf),
    commissionPercent: num(b.commissionPercent, base.commissionPercent ?? d.commissionPercent, 0, 300),
    shippingCost: num(b.shippingCost, base.shippingCost ?? d.shippingCost),
    shippingSource: b.shippingSource === 'MANUAL' || b.shippingSource === 'TRENDYOL' ? b.shippingSource : base.shippingSource ?? d.shippingSource,
    profitMarginPercent: num(b.profitMarginPercent, base.profitMarginPercent ?? d.profitMarginPercent, 0, 500),
    minMarginPercent: num(b.minMarginPercent, base.minMarginPercent ?? d.minMarginPercent, 0, 500),
    vatPercent: num(b.vatPercent, base.vatPercent ?? d.vatPercent, 0, 100),
    priceSource: SOURCES.includes(source) ? source : base.priceSource ?? d.priceSource,
    marketOffsetPercent: num(b.marketOffsetPercent, base.marketOffsetPercent ?? d.marketOffsetPercent, -90, 200),
    oursOffsetPercent: num(b.oursOffsetPercent, base.oursOffsetPercent ?? d.oursOffsetPercent, -90, 200),
    leaves: 'leaves' in b ? numMap(b.leaves) : base.leaves ?? {},
    prices: 'prices' in b ? numMap(b.prices) : base.prices ?? {},
  };
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function median(values: number[]) {
  const v = values.filter((x) => x > 0).sort((a, b) => a - b);
  if (!v.length) return 0;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : r2((v[m - 1] + v[m]) / 2);
}

export type RefPoint = { price: number; count: number; estimated: boolean };

/**
 * Boy → fiyat noktalarından (ör. 100 cm: 249 ₺) serideki her boy için referans: o boyda veri varsa medyan,
 * yoksa iki komşu veri arasında doğrusal ara değer, uçlarda en yakın iki noktanın eğimiyle (en az %50'si) — "tahmini".
 */
export function referenceCurve(samples: Array<{ size: number; price: number }>, sizes: number[], opts: { flatBelow?: boolean } = {}): Map<number, RefPoint> {
  const bucket = new Map<number, number[]>();
  for (const x of samples) {
    if (!(x.price > 0) || !(x.size > 0)) continue;
    const key = Math.round(x.size / BAMBOO_SERIES_STEP) * BAMBOO_SERIES_STEP;
    bucket.set(key, [...(bucket.get(key) ?? []), x.price]);
  }
  const pts = [...bucket.entries()].map(([size, prices]) => ({ size, price: median(prices), count: prices.length })).sort((a, b) => a.size - b.size);
  const out = new Map<number, RefPoint>();
  if (!pts.length) return out;
  for (const size of sizes) {
    const exact = pts.find((p) => p.size === size);
    if (exact) { out.set(size, { price: exact.price, count: exact.count, estimated: false }); continue; }
    let price: number;
    const lo = [...pts].reverse().find((p) => p.size < size);
    const hi = pts.find((p) => p.size > size);
    if (lo && hi) price = lo.price + ((hi.price - lo.price) * (size - lo.size)) / (hi.size - lo.size);
    else if (opts.flatBelow && !lo) price = pts[0].price; // kargo: en küçük veri boyunun altına inmez (alt barem)
    else if (pts.length === 1) price = pts[0].price * (size / pts[0].size) ** 0.5;
    else {
      const [a, b] = lo ? [pts[pts.length - 2], pts[pts.length - 1]] : [pts[0], pts[1]];
      const slope = Math.max(0, (b.price - a.price) / (b.size - a.size));
      const edge = lo ? b : a;
      price = Math.max(edge.price * 0.5, edge.price + slope * (size - edge.size));
    }
    out.set(size, { price: r2(price), count: 0, estimated: true });
  }
  return out;
}

/** Piyasa (rakip) arama sonucunu tekli bambu olarak sayabilir miyiz? Saksılı olanlar ve paravan/çoklu hariç. */
export function isMarketSingleBamboo(name: string) {
  const text = String(name ?? '');
  if (!BAMBOO.test(text) || NOT_SINGLE.test(text) || MULTI_COUNT.test(text)) return false;
  if (isPotlessName(text)) return true;
  return !/saks[ıiIİ]/i.test(text); // saksıdan hiç söz etmeyen tekli bambu da sayılır
}

export type BambooPriceRow = {
  size: number;
  leaves: number;
  stemCost: number;
  leafTotal: number;
  leafExtra: number; // yaprak × (işçilik + genel gider + masraf)
  cost: number; // gövde + yaprak + yaprak başı işçilik/gider/masraf (kargo hariç)
  shop: number; // dükkan fiyatı (KDV dahil)
  site: number; // site fiyatı (KDV dahil, kargo dahil)
  shipping: number; // bu boyda kullanılan kargo maliyeti
  shippingFrom: 'TRENDYOL' | 'TRENDYOL_EST' | 'MANUAL';
  costPrice: number; // maliyetten e-ticaret (pazaryeri) fiyatı — zincirin son halkası
  floorPrice: number; // en düşük kârla fiyat (öneri bunun altına inmez)
  market: RefPoint | null;
  ours: RefPoint | null;
  source: 'MANUAL' | 'MARKET' | 'OURS' | 'COST';
  marketplace: number; // önerilen pazaryeri fiyatı
  floored: boolean; // referans alt sınırın altında kaldığı için alt sınıra çekildi
  adjusted: boolean; // küçük boydan ucuz çıktığı için ona eşitlendi
  marginPercent: number | null; // önerilen fiyatla gerçekleşen kâr (KDV, komisyon ve kargo ayrıldıktan sonra maliyete göre)
};

/**
 * Fiyat zinciri (bu seriye özel):
 *   dükkan = maliyet × (1 + kâr) × (1 + KDV)
 *   site   = (dükkan ÷ (1 + KDV) + kargo) × (1 + KDV)
 *   e-ticaret = site ÷ (1 + KDV) × (1 + komisyon) × (1 + KDV)  → …9'a yuvarlanır, pazaryerine bu gider
 */
export function bambooChannelPrices(cost: number, shipping: number, s: Pick<BambooPricingSettings, 'vatPercent' | 'commissionPercent'>, marginPercent: number) {
  const vat = 1 + s.vatPercent / 100;
  if (!(cost > 0)) return { shop: 0, site: 0, marketplace: 0 };
  const shop = r2(cost * (1 + marginPercent / 100) * vat);
  const site = r2((shop / vat + shipping) * vat);
  const marketplace = psychRound((site / vat) * (1 + s.commissionPercent / 100) * vat);
  return { shop, site, marketplace };
}

/** Fiyattan geri hesap (zincirin tersi) → maliyet üstü kâr %. */
export function marginFromPrice(price: number, cost: number, s: Pick<BambooPricingSettings, 'vatPercent' | 'commissionPercent'> & { shippingCost: number }) {
  if (!(price > 0) || !(cost > 0)) return null;
  const vat = 1 + s.vatPercent / 100;
  const shopNet = price / vat / (1 + s.commissionPercent / 100) - s.shippingCost;
  return Math.round(((shopNet / cost) - 1) * 1000) / 10;
}

/**
 * Her boy için fiyat: kaynak (AUTO = piyasa → bizim mevcut → maliyet) ± yüzde, …9 yuvarlı;
 * en düşük kârın altına inmez; büyük boy küçük boydan ucuz olamaz. Elle yazılan fiyat aynen kalır.
 */
export function bambooPriceTable(
  sizes: number[],
  s: BambooPricingSettings,
  refs: { market?: Map<number, RefPoint>; ours?: Map<number, RefPoint>; cargo?: Map<number, RefPoint> } = {},
): BambooPriceRow[] {
  const rows: BambooPriceRow[] = [];
  let prev = 0;
  for (const size of sizes) {
    const stemCost = stemCostForHeight(size, s);
    const leaves = s.leaves[String(size)] ?? leavesForHeight(size, s);
    const leafTotal = r2(leaves * s.leafCost);
    const leafExtra = r2(leaves * (s.laborPerLeaf + s.overheadPerLeaf + s.expensePerLeaf));
    const cost = r2(stemCost + leafTotal + leafExtra);
    const cargo = s.shippingSource === 'TRENDYOL' ? refs.cargo?.get(size) ?? null : null;
    const shipping = cargo?.price ? cargo.price : s.shippingCost;
    const shippingFrom: BambooPriceRow['shippingFrom'] = cargo?.price ? (cargo.estimated ? 'TRENDYOL_EST' : 'TRENDYOL') : 'MANUAL';
    const chain = bambooChannelPrices(cost, shipping, s, s.profitMarginPercent);
    const costPrice = chain.marketplace;
    const floorPrice = bambooChannelPrices(cost, shipping, s, s.minMarginPercent).marketplace;
    const market = refs.market?.get(size) ?? null;
    const ours = refs.ours?.get(size) ?? null;
    const manualPrice = s.prices[String(size)];

    let source: BambooPriceRow['source'] = 'COST';
    let base = costPrice;
    if (manualPrice > 0) { source = 'MANUAL'; base = manualPrice; }
    else {
      const order: Array<'MARKET' | 'OURS' | 'COST'> = s.priceSource === 'AUTO' ? ['MARKET', 'OURS', 'COST'] : [s.priceSource];
      for (const o of order) {
        if (o === 'MARKET' && market?.price) { source = 'MARKET'; base = market.price * (1 + s.marketOffsetPercent / 100); break; }
        if (o === 'OURS' && ours?.price) { source = 'OURS'; base = ours.price * (1 + s.oursOffsetPercent / 100); break; }
        if (o === 'COST') { source = 'COST'; base = costPrice; break; }
      }
    }
    let marketplace = source === 'MANUAL' ? base : psychRound(base);
    let floored = false;
    if (source !== 'MANUAL' && floorPrice > 0 && marketplace < floorPrice) { marketplace = floorPrice; floored = true; }
    let adjusted = false;
    if (source !== 'MANUAL' && marketplace > 0 && prev > 0 && marketplace < prev) { marketplace = prev; adjusted = true; }
    if (marketplace > 0) prev = marketplace;
    rows.push({
      size, leaves, stemCost, leafTotal, leafExtra, cost, shop: chain.shop, site: chain.site, shipping, shippingFrom, costPrice, floorPrice, market, ours, source, marketplace, floored, adjusted,
      marginPercent: marginFromPrice(marketplace, cost, { vatPercent: s.vatPercent, commissionPercent: s.commissionPercent, shippingCost: shipping }),
    });
  }
  return rows;
}

/** Görsel şablonu sırası: en çok favori, eşitse en çok değerlendirme (tavsiye), sonra satış. */
export function compareAnchor(a: { favorites: number; ratings: number; sold: number }, b: { favorites: number; ratings: number; sold: number }) {
  return b.favorites - a.favorites || b.ratings - a.ratings || b.sold - a.sold;
}
