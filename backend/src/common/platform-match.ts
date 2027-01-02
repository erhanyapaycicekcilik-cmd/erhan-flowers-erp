import { listingKey, PlatformListing } from '../integrations/adapters/platform-listing';

// Pazaryeri (Hepsiburada / n11 / Trendrum) ilanlarını ERP ürünleriyle (Trendyol fiyatı/stoku) eşleştirir ve farkları çıkarır.
// Saf hesap: hiçbir şey göndermez.

export type MatchVariant = {
  id: number;
  name: string;
  barcode: string;
  trendyolBarcode: string | null;
  modelCodes: string[]; // önerilen, mevcut, ürün kartı, tedarikçi stok kodu (öncelik sırasıyla)
  active: boolean; // Trendyol'da satışta
  price: number;
  stock: number;
};

export type MatchRow = {
  key: string; // listingId|stockCode
  listingId: string;
  stockCode: string;
  variantId: number;
  name: string;
  barcode: string;
  active: boolean;
  platformPrice: number;
  platformListPrice: number;
  trendyolPrice: number;
  platformStock: number;
  targetStock: number;
  priceDiff: boolean;
  stockDiff: boolean;
};

export type MissingRow = {
  variantId: number;
  name: string;
  barcode: string;
  modelCode: string | null;
  price: number;
  stock: number;
  /** Platform kataloğunda kaydı var ama satış ilanı yok (onay / işlem bekliyor) */
  inCatalog: boolean;
  /** Model kodu başka ürünle ortak: açılırsa diğer ürünün kaydının üzerine yazar */
  sharedCode: boolean;
};

export type MatchResult = {
  rows: MatchRow[];
  missing: MissingRow[];
  unmatched: Array<{ listingId: string; stockCode: string; price: number; stock: number; reason: 'NOT_IN_ERP' | 'AMBIGUOUS' }>;
};

export function matchPlatform(listings: PlatformListing[], variants: MatchVariant[], catalog: Array<{ merchantSku: string; barcode: string }> | null): MatchResult {
  const byId = new Map(variants.map((v) => [v.id, v]));
  const index = (codes: (v: MatchVariant) => Array<string | null>) => {
    const map = new Map<string, Set<number>>();
    for (const v of variants) {
      for (const code of codes(v)) {
        const key = listingKey(code);
        if (!key) continue;
        (map.get(key) ?? map.set(key, new Set()).get(key)!).add(v.id);
      }
    }
    return map;
  };
  const byBarcode = index((v) => [v.barcode, v.trendyolBarcode]);
  const byModel = index((v) => v.modelCodes);
  const catalogBarcodes = new Map<string, string>();
  const catalogCodes = new Set<string>();
  for (const c of catalog ?? []) {
    if (c.merchantSku && c.barcode) catalogBarcodes.set(listingKey(c.merchantSku), listingKey(c.barcode));
    for (const code of [c.merchantSku, c.barcode]) if (code) catalogCodes.add(listingKey(code));
  }

  const rows: MatchRow[] = [];
  const unmatched: MatchResult['unmatched'] = [];
  const listed = new Set<number>();
  for (const l of listings) {
    const sku = listingKey(l.stockCode);
    // Barkod en kesin eşleşmedir; model kodu birden fazla üründe varsa platformun bildirdiği barkod karar verir
    const candidates = [byBarcode.get(listingKey(l.barcode)), byBarcode.get(sku), byBarcode.get(catalogBarcodes.get(sku) ?? ''), byModel.get(sku)].filter((s): s is Set<number> => !!s?.size);
    const hit = candidates.find((s) => s.size === 1);
    if (!hit) {
      candidates.forEach((s) => s.forEach((id) => listed.add(id)));
      unmatched.push({ listingId: l.listingId, stockCode: l.stockCode, price: l.price, stock: l.stock, reason: candidates.length ? 'AMBIGUOUS' : 'NOT_IN_ERP' });
      continue;
    }
    const v = byId.get([...hit][0])!;
    listed.add(v.id);
    const targetStock = v.active ? Math.max(0, Math.trunc(v.stock)) : 0;
    rows.push({
      key: `${l.listingId}|${l.stockCode}`,
      listingId: l.listingId,
      stockCode: l.stockCode,
      variantId: v.id,
      name: v.name,
      barcode: v.barcode,
      active: v.active,
      platformPrice: l.price,
      platformListPrice: l.listPrice,
      trendyolPrice: v.price,
      platformStock: l.stock,
      targetStock,
      // Trendyol'da kapalı ürünün ERP fiyatı eski olabilir → fiyatı eşitlenmez
      priceDiff: v.active && v.price > 0 && Math.abs(l.price - v.price) >= 0.01,
      stockDiff: !l.stockLocked && l.stock !== targetStock,
    });
  }

  const missing: MissingRow[] = variants
    .filter((v) => v.active && v.price > 0 && v.stock > 0 && !listed.has(v.id))
    .map((v) => {
      const sendCode = v.modelCodes[0] ?? null;
      return {
        variantId: v.id,
        name: v.name,
        barcode: v.barcode,
        modelCode: sendCode,
        price: v.price,
        stock: v.stock,
        inCatalog: [v.barcode, v.trendyolBarcode, sendCode].some((c) => c && catalogCodes.has(listingKey(c))),
        sharedCode: !!sendCode && (byModel.get(listingKey(sendCode))?.size ?? 0) > 1,
      };
    });
  return { rows, missing, unmatched };
}
