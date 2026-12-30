import { HbListing, hbKey } from '../integrations/adapters/hepsiburada.adapter';

// Hepsiburada ilanlarını ERP ürünleriyle (Trendyol fiyatı/stoku) eşleştirir ve farkları çıkarır.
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
  key: string; // hepsiburadaSku|merchantSku
  hepsiburadaSku: string;
  merchantSku: string;
  variantId: number;
  name: string;
  barcode: string;
  active: boolean;
  fulfilledByHb: boolean;
  hbPrice: number;
  trendyolPrice: number;
  hbStock: number;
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
  /** HB kataloğunda kaydı var ama satış ilanı yok (onay / işlem bekliyor) */
  inCatalog: boolean;
  /** Model kodu başka ürünle ortak: açılırsa diğer ürünün HB kaydının üzerine yazar */
  sharedCode: boolean;
};

export type MatchResult = {
  rows: MatchRow[];
  missing: MissingRow[];
  unmatched: Array<{ hepsiburadaSku: string; merchantSku: string; price: number; stock: number; reason: 'NOT_IN_ERP' | 'AMBIGUOUS' }>;
};

export function matchHepsiburada(listings: HbListing[], variants: MatchVariant[], catalog: Array<{ merchantSku: string; barcode: string }> | null): MatchResult {
  const byId = new Map(variants.map((v) => [v.id, v]));
  const index = (codes: (v: MatchVariant) => Array<string | null>) => {
    const map = new Map<string, Set<number>>();
    for (const v of variants) {
      for (const code of codes(v)) {
        const key = hbKey(code);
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
    if (c.merchantSku && c.barcode) catalogBarcodes.set(hbKey(c.merchantSku), hbKey(c.barcode));
    for (const code of [c.merchantSku, c.barcode]) if (code) catalogCodes.add(hbKey(code));
  }

  const rows: MatchRow[] = [];
  const unmatched: MatchResult['unmatched'] = [];
  const listed = new Set<number>();
  for (const l of listings) {
    const sku = hbKey(l.merchantSku);
    // Barkod en kesin eşleşmedir; model kodu birden fazla üründe varsa HB'nin bildirdiği barkod karar verir
    const candidates = [byBarcode.get(sku), byBarcode.get(catalogBarcodes.get(sku) ?? ''), byModel.get(sku)].filter((s): s is Set<number> => !!s?.size);
    const hit = candidates.find((s) => s.size === 1);
    if (!hit) {
      candidates.forEach((s) => s.forEach((id) => listed.add(id)));
      unmatched.push({ hepsiburadaSku: l.hepsiburadaSku, merchantSku: l.merchantSku, price: l.price, stock: l.availableStock, reason: candidates.length ? 'AMBIGUOUS' : 'NOT_IN_ERP' });
      continue;
    }
    const v = byId.get([...hit][0])!;
    listed.add(v.id);
    const targetStock = v.active ? Math.max(0, Math.trunc(v.stock)) : 0;
    rows.push({
      key: `${l.hepsiburadaSku}|${l.merchantSku}`,
      hepsiburadaSku: l.hepsiburadaSku,
      merchantSku: l.merchantSku,
      variantId: v.id,
      name: v.name,
      barcode: v.barcode,
      active: v.active,
      fulfilledByHb: l.fulfilledByHb,
      hbPrice: l.price,
      trendyolPrice: v.price,
      hbStock: l.availableStock,
      targetStock,
      // Trendyol'da kapalı ürünün ERP fiyatı eski olabilir → fiyatı eşitlenmez
      priceDiff: v.active && v.price > 0 && Math.abs(l.price - v.price) >= 0.01,
      stockDiff: !l.fulfilledByHb && l.availableStock !== targetStock,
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
        inCatalog: [v.barcode, v.trendyolBarcode, sendCode].some((c) => c && catalogCodes.has(hbKey(c))),
        sharedCode: !!sendCode && (byModel.get(hbKey(sendCode))?.size ?? 0) > 1,
      };
    });
  return { rows, missing, unmatched };
}
