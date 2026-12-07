// Tekli bambu (saksısız) boy serisi: 50–250 cm, 5'er cm. Ad çözümleme + maliyetten fiyat tablosu.
// Sadece hesap yapar; veritabanına / pazaryerine dokunmaz.
import { isPotlessName, priceFromRecipe } from './potless';

export const BAMBOO_SERIES_MIN = 50;
export const BAMBOO_SERIES_MAX = 250;
export const BAMBOO_SERIES_STEP = 5;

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

/** Kademeli yaprak: 50 cm'de `leavesAt50`, her `leafEveryCm` cm'de `leafStepCount` yaprak eklenir. */
export function leavesForHeight(height: number, s: Pick<BambooPricingSettings, 'leavesAt50' | 'leafEveryCm' | 'leafStepCount'> = DEFAULT_BAMBOO_PRICING) {
  const every = Math.max(1, s.leafEveryCm);
  return Math.max(0, Math.round(s.leavesAt50 + Math.floor(Math.max(0, height - BAMBOO_SERIES_MIN) / every) * s.leafStepCount));
}

/** Gövde maliyeti referans boydan oranla: 200 cm gövde 14 ₺ ise 160 cm = 14 × 160/200 = 11,20 ₺. */
export function stemCostForHeight(height: number, s: Pick<BambooPricingSettings, 'stemRefLength' | 'stemRefPrice'>) {
  return Math.round(((s.stemRefPrice * height) / Math.max(1, s.stemRefLength)) * 100) / 100;
}

/** Trendyol grubu: bu boy aralığındaki ilanlar `anchorSize` boyundaki ilanın varyantı olur. */
export type BambooGroupRule = { from: number; to: number; anchorSize: number };

export type BambooPricingSettings = {
  stemRefLength: number; // referans gövde boyu (cm), varsayılan 200
  stemRefPrice: number; // referans gövdenin adet maliyeti (₺)
  leavesAt50: number; // 50 cm'de yaprak adedi
  leafEveryCm: number; // kaç cm'de bir
  leafStepCount: number; // kaç yaprak eklenir
  leafCost: number; // yaprak başı ₺
  overhead: number; // ilan başı genel gider (paketleme, işçilik…)
  profitMarginPercent: number;
  vatPercent: number;
  shippingCost: number;
  leaves: Record<string, number>; // boy → yaprak adedi (elle değiştirilen)
  prices: Record<string, number>; // boy → elle pazaryeri fiyatı
  groups: BambooGroupRule[];
};

export const DEFAULT_BAMBOO_GROUPS: BambooGroupRule[] = [
  { from: 100, to: 145, anchorSize: 100 },
  { from: 150, to: 200, anchorSize: 150 },
];

export const DEFAULT_BAMBOO_PRICING: BambooPricingSettings = {
  stemRefLength: 200,
  stemRefPrice: 0,
  leavesAt50: 7,
  leafEveryCm: 10,
  leafStepCount: 1,
  leafCost: 0,
  overhead: 0,
  profitMarginPercent: 45,
  vatPercent: 20,
  shippingCost: 0,
  leaves: {},
  prices: {},
  groups: DEFAULT_BAMBOO_GROUPS,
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
const groupList = (v: unknown, fallback: BambooGroupRule[]) => {
  if (!Array.isArray(v)) return fallback;
  return v
    .map((g: any) => ({ from: Math.trunc(Number(g?.from)), to: Math.trunc(Number(g?.to)), anchorSize: Math.trunc(Number(g?.anchorSize)) }))
    .filter((g) => g.from > 0 && g.to >= g.from && g.anchorSize >= g.from && g.anchorSize <= g.to)
    .sort((a, b) => a.from - b.from);
};

export function normalizeBambooPricing(input: unknown, base: BambooPricingSettings = DEFAULT_BAMBOO_PRICING): BambooPricingSettings {
  const b = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  return {
    stemRefLength: num(b.stemRefLength, base.stemRefLength ?? 200, 1, 1000),
    stemRefPrice: num(b.stemRefPrice, base.stemRefPrice ?? 0),
    leavesAt50: num(b.leavesAt50, base.leavesAt50 ?? 7, 0, 500),
    leafEveryCm: num(b.leafEveryCm, base.leafEveryCm ?? 10, 1, 200),
    leafStepCount: num(b.leafStepCount, base.leafStepCount ?? 1, 0, 50),
    leafCost: num(b.leafCost, base.leafCost ?? 0),
    overhead: num(b.overhead, base.overhead ?? 0),
    profitMarginPercent: num(b.profitMarginPercent, base.profitMarginPercent ?? 45, 0, 500),
    vatPercent: num(b.vatPercent, base.vatPercent ?? 20, 0, 100),
    shippingCost: num(b.shippingCost, base.shippingCost ?? 0),
    leaves: 'leaves' in b ? numMap(b.leaves) : base.leaves ?? {},
    prices: 'prices' in b ? numMap(b.prices) : base.prices ?? {},
    groups: 'groups' in b ? groupList(b.groups, base.groups ?? DEFAULT_BAMBOO_GROUPS) : base.groups ?? DEFAULT_BAMBOO_GROUPS,
  };
}

export function groupForSize(size: number, groups: BambooGroupRule[]) {
  return groups.find((g) => size >= g.from && size <= g.to) ?? null;
}

export type BambooPriceRow = {
  size: number;
  leaves: number;
  stemCost: number;
  leafTotal: number;
  cost: number;
  shop: number;
  site: number;
  marketplace: number;
  manual: boolean;
  adjusted: boolean; // bir küçük boydan ucuz çıktığı için ona eşitlendi
};

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Her boy için maliyet → fiyat. Büyük boy küçük boydan ucuz olamaz (ucuz çıkarsa ona eşitlenir; …9 yuvarlamasıyla yan boylar aynı fiyatta olabilir). */
export function bambooPriceTable(sizes: number[], s: BambooPricingSettings): BambooPriceRow[] {
  const rows: BambooPriceRow[] = [];
  let prev = 0;
  for (const size of sizes) {
    const stemCost = stemCostForHeight(size, s);
    const leaves = s.leaves[String(size)] ?? leavesForHeight(size, s);
    const leafTotal = r2(leaves * s.leafCost);
    const cost = r2(stemCost + leafTotal + s.overhead);
    const calc = priceFromRecipe({ cost, profitMarginPercent: s.profitMarginPercent, vatPercent: s.vatPercent, shippingCost: s.shippingCost });
    const manualPrice = s.prices[String(size)];
    let marketplace = manualPrice && manualPrice > 0 ? manualPrice : calc.marketplace;
    let adjusted = false;
    if (marketplace > 0 && prev > 0 && marketplace < prev && !(manualPrice > 0)) {
      marketplace = prev;
      adjusted = true;
    }
    if (marketplace > 0) prev = marketplace;
    rows.push({ size, leaves, stemCost, leafTotal, cost, shop: calc.shop, site: calc.site, marketplace, manual: manualPrice > 0, adjusted });
  }
  return rows;
}

/** Grup ana ilanı kuralı: en çok favori, eşitse en çok değerlendirme (tavsiye), sonra satış. */
export function compareAnchor(a: { favorites: number; ratings: number; sold: number }, b: { favorites: number; ratings: number; sold: number }) {
  return b.favorites - a.favorites || b.ratings - a.ratings || b.sold - a.sold;
}
