// Bambu paket boy serisi: 50–250 cm, 10'ar cm × paket (varsayılan 5'li ve 10'lu) — her boy × paket ayrı ilan.
// Ad çözümleme + maliyet → dükkan → site → e-ticaret fiyat zinciri. Sadece hesap yapar; veritabanına / pazaryerine dokunmaz.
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

/** Paket adedi: "10 Adet", "10'lu", "10 lu", "5 li paket" → 10 / 5. Yazmıyorsa 1 (tekli). */
export function parsePackCount(name: string): number {
  const text = String(name ?? '').replace(/[’`´]/g, "'");
  const m = text.match(/\b(\d{1,3})\s*(?:'\s*)?(adet|ad\.|li|lı|lu|lü|parça|parca|pcs|gövde|govde)(?![\p{L}])/iu);
  const n = m ? Number(m[1]) : 1;
  return n >= 1 && n <= 200 ? n : 1;
}

const BAMBOO = /bambu/i;
// Bambu çubuğu / paketi olmayan: paravan, seperatör (tüm yazımlar), duvar, set, takım, kafes, çerçeve, çit, MDF
const NOT_BAMBOO_STEM = /(paravan|seperat(?:ör|or|ur|r)?|separat(?:ör|or|ur|r)?|separator|mdf[\s-]|[\s-]mdf\b|çit|cit\b|duvar|takım|takim|set\b|kafes|çerçeve|cerceve|bölücü|bolucü)/i;
// Saksısız bambu paketi: adında çubuk/dal/ıslak doku varsa ve gerçek bir taban yoksa seriye girer
const LOOSE_PACK = /(çubu|cubu|(?<!\p{L})dal[ıi](?!\p{L})|[ıiIİ]slak\s*doku)/iu;
const HAS_BASE = /(saks|mdf|kasa|ayakl|çerçeve|kafes|çit|duvar|tak[ıi]m)/i;
// Gövdesi + yaprağı bambu olmayanlar: areka / palmiye (adında "bambu" geçse de) ve sadece yaprak / tek dal
const NOT_REAL_BAMBOO = /(areka|areca|palmiye|\bpalm)/i;
const LEAF_ONLY = /(tek\s*dal|\byaprak\b)/i;

/** Seriye girer mi: bambu çubuğu (paravan/duvar değil), saksılı değil; paket adedi döner. */
export function classifyBambooName(name: string): { ok: boolean; pack: number; reason?: string } {
  const text = String(name ?? '');
  const pack = parsePackCount(text);
  if (!BAMBOO.test(text)) return { ok: false, pack, reason: 'Adında bambu yok' };
  if (NOT_BAMBOO_STEM.test(text) && !(pack > 1 && LOOSE_PACK.test(text) && !HAS_BASE.test(text))) return { ok: false, pack, reason: 'Paravan / duvar / set' };
  if (NOT_REAL_BAMBOO.test(text)) return { ok: false, pack, reason: 'Areka / palmiye (bambu değil)' };
  if (LEAF_ONLY.test(text) && !/çubu|cubu|gövde|govde/i.test(text)) return { ok: false, pack, reason: 'Sadece yaprak / tek dal' };
  if (/saks[ıiIİ]/i.test(text) && !isPotlessName(text)) return { ok: false, pack, reason: 'Saksılı' };
  return { ok: true, pack };
}

function normalizeAssign(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    const value = String(x ?? '').trim().toUpperCase();
    if (/^\d+$/.test(k) && (/^\d+-\d+$/.test(value) || value === 'OUT')) out[k] = value;
  }
  return out;
}

/** Seri dışı kalan ilan: neden + (varsa) önerilen satır "paket-boy". */
export function bambooMatchHint(size: number | null, pack: number, packs: number[], sizes: number[]): { reason: string; suggestion: string | null } {
  const min = sizes[0];
  const max = sizes[sizes.length - 1];
  const nearest = size != null ? Math.min(max, Math.max(min, Math.round(size / 10) * 10)) : null;
  const packOk = packs.includes(pack);
  const reasons: string[] = [];
  if (size == null) reasons.push('adında boy yok');
  else if (!sizes.includes(size)) reasons.push(size < min || size > max ? `boy ${size} cm aralık dışında` : `boy ${size} cm 10'un katı değil`);
  if (!packOk) reasons.push(pack === 1 ? 'adında paket adedi yok (tekli sayıldı)' : `${pack}'li paket`);
  return { reason: reasons.join(', ') || 'seri dışı', suggestion: packOk && nearest != null ? `${pack}-${nearest}` : null };
}

/** Paket: adet, koli kesiti ve paket başına giderler (₺, paket başına; costBasis = PACK iken). */
export type BambooPack = {
  count: number;
  boxWidthCm: number;
  boxHeightCm: number;
  packLabor: number; // paket başı işçilik
  packOverhead: number; // paket başı genel gider
  packExpense: number; // paket başı masraf (koli, bant, poşet…)
};

/** PACK = giderler paket başına sabit tutar; LEAF = eski yöntem, yaprak başı işçilik/gider/masraf. */
export type BambooCostBasis = 'PACK' | 'LEAF';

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
  costBasis: BambooCostBasis; // giderler paket başına (varsayılan) mı yaprak başına mı
  packs: BambooPack[]; // açılacak paketler (varsayılan 5'li + 10'lu), koli kesiti ve paket başı gider
  boxExtraCm: number; // koli boyu = bambu boyu + bu (cm)
  commissionPercent: number;
  shippingCost: number; // elle tek kargo tutarı (desi tarifesi / Trendyol verisi yoksa)
  shippingSource: 'MANUAL' | 'TRENDYOL'; // TRENDYOL = Trendyol kargo faturalarından desi → ₺; MANUAL = elle tarife / tek tutar
  cargoTable: Record<string, number>; // elle desi tarifesi: desi → ₺ (ara değer hesaplanır)
  profitMarginPercent: number; // dükkan kârı (maliyet üstüne)
  minMarginPercent: number; // alt sınır: öneri bu kârın altına inmez
  vatPercent: number;
  priceSource: BambooPriceSource; // COST = zincir; AUTO = piyasa → bizim mevcut → maliyet
  marketOffsetPercent: number;
  oursOffsetPercent: number;
  leaves: Record<string, number>; // boy → bambu başı yaprak adedi (elle)
  prices: Record<string, number>; // "paket-boy" (ör. "10-180") → elle e-ticaret fiyatı
  costs: Record<string, number>; // "paket-boy" → elle paket malzeme maliyeti (gövde + yaprak yerine)
  templateVariantId: number | null; // elle seçilen görsel şablonu ilanı (boşsa en çok satan tekli bambu)
  floraTemplateVariantId: number | null; // Flora serisi için aynı (Flora ilanı)
  assign: Record<string, string>; // variantId → "paket-boy" (elle plana dahil) veya "OUT" (plandan çıkar)
  notBamboo: number[]; // elle "bambu değil" işaretlenen ilanlar (areka vb.): seriye, şablona, kolaja girmez
};

export const DEFAULT_BAMBOO_PACKS: BambooPack[] = [
  { count: 5, boxWidthCm: 15, boxHeightCm: 15, packLabor: 10, packOverhead: 10, packExpense: 10 },
  { count: 10, boxWidthCm: 20, boxHeightCm: 20, packLabor: 20, packOverhead: 15, packExpense: 15 },
];

export const DEFAULT_BAMBOO_PRICING: BambooPricingSettings = {
  stemRefLength: 200,
  stemRefPrice: 14,
  topLeaves: 2,
  leafEveryCm: 10,
  leafCost: 1.25,
  laborPerLeaf: 1,
  overheadPerLeaf: 1,
  expensePerLeaf: 1,
  costBasis: 'PACK',
  packs: DEFAULT_BAMBOO_PACKS,
  boxExtraCm: 5,
  commissionPercent: 35,
  shippingCost: 0,
  shippingSource: 'TRENDYOL',
  cargoTable: {},
  profitMarginPercent: 50,
  minMarginPercent: 20,
  vatPercent: 20,
  priceSource: 'COST',
  marketOffsetPercent: -5,
  oursOffsetPercent: 0,
  leaves: {},
  prices: {},
  costs: {},
  templateVariantId: null,
  floraTemplateVariantId: null,
  assign: {},
  notBamboo: [],
};

const num = (v: unknown, fallback: number, min = 0, max = 1_000_000) => {
  const n = Number(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) && String(v ?? '').trim() !== '' ? Math.min(max, Math.max(min, Math.round(n * 100) / 100)) : fallback;
};
const numMap = (v: unknown, keyPattern = /^\d+$/) => {
  const out: Record<string, number> = {};
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    const key = String(k).trim();
    const n = Number(String(x ?? '').replace(',', '.'));
    if (keyPattern.test(key) && String(x ?? '').trim() !== '' && Number.isFinite(n) && n >= 0) out[key] = Math.round(n * 100) / 100;
  }
  return out;
};
const SOURCES: BambooPriceSource[] = ['AUTO', 'MARKET', 'OURS', 'COST'];

function normalizePacks(v: unknown, fallback: BambooPack[]): BambooPack[] {
  if (!Array.isArray(v)) return fallback;
  const out = v
    .map((p: any) => ({
      count: Math.trunc(Number(p?.count)),
      boxWidthCm: num(p?.boxWidthCm, 20, 1, 200),
      boxHeightCm: num(p?.boxHeightCm, 20, 1, 200),
      packLabor: num(p?.packLabor, 0),
      packOverhead: num(p?.packOverhead, 0),
      packExpense: num(p?.packExpense, 0),
    }))
    .filter((p) => p.count >= 1 && p.count <= 100);
  const unique = Array.from(new Map(out.map((p) => [p.count, p])).values()).sort((a, b) => a.count - b.count);
  return unique.length ? unique : fallback;
}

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
    costBasis: b.costBasis === 'LEAF' || b.costBasis === 'PACK' ? b.costBasis : base.costBasis ?? d.costBasis,
    packs: normalizePacks(b.packs, base.packs ?? d.packs),
    boxExtraCm: num(b.boxExtraCm, base.boxExtraCm ?? d.boxExtraCm, 0, 100),
    commissionPercent: num(b.commissionPercent, base.commissionPercent ?? d.commissionPercent, 0, 300),
    shippingCost: num(b.shippingCost, base.shippingCost ?? d.shippingCost),
    shippingSource: b.shippingSource === 'MANUAL' || b.shippingSource === 'TRENDYOL' ? b.shippingSource : base.shippingSource ?? d.shippingSource,
    cargoTable: 'cargoTable' in b ? numMap(b.cargoTable) : base.cargoTable ?? {},
    profitMarginPercent: num(b.profitMarginPercent, base.profitMarginPercent ?? d.profitMarginPercent, 0, 500),
    minMarginPercent: num(b.minMarginPercent, base.minMarginPercent ?? d.minMarginPercent, 0, 500),
    vatPercent: num(b.vatPercent, base.vatPercent ?? d.vatPercent, 0, 100),
    priceSource: SOURCES.includes(source) ? source : base.priceSource ?? d.priceSource,
    marketOffsetPercent: num(b.marketOffsetPercent, base.marketOffsetPercent ?? d.marketOffsetPercent, -90, 200),
    oursOffsetPercent: num(b.oursOffsetPercent, base.oursOffsetPercent ?? d.oursOffsetPercent, -90, 200),
    leaves: 'leaves' in b ? numMap(b.leaves) : base.leaves ?? {},
    prices: 'prices' in b ? numMap(b.prices, /^\d+-\d+$/) : base.prices ?? {},
    costs: 'costs' in b ? numMap(b.costs, /^\d+-\d+$/) : base.costs ?? {},
    templateVariantId: 'templateVariantId' in b
      ? (Number(b.templateVariantId) > 0 ? Math.trunc(Number(b.templateVariantId)) : null)
      : base.templateVariantId ?? null,
    floraTemplateVariantId: 'floraTemplateVariantId' in b
      ? (Number(b.floraTemplateVariantId) > 0 ? Math.trunc(Number(b.floraTemplateVariantId)) : null)
      : base.floraTemplateVariantId ?? null,
    assign: 'assign' in b ? normalizeAssign(b.assign) : base.assign ?? {},
    notBamboo: 'notBamboo' in b
      ? Array.from(new Set((Array.isArray(b.notBamboo) ? b.notBamboo : []).map((x) => Math.trunc(Number(x))).filter((x) => x > 0)))
      : base.notBamboo ?? [],
  };
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function median(values: number[]) {
  const v = values.filter((x) => x > 0).sort((a, b) => a - b);
  if (!v.length) return 0;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : r2((v[m - 1] + v[m]) / 2);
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
  return r2((s.stemRefPrice * height) / Math.max(1, s.stemRefLength));
}

/** Koli desisi: (boy + ek) × en × yükseklik ÷ 3000, yukarı yuvarlı. 10'lu 180 cm: 185 × 20 × 20 ÷ 3000 = 24,7 → 25. */
export function packDesi(size: number, pack: BambooPack, boxExtraCm: number) {
  return Math.ceil(((size + boxExtraCm) * pack.boxWidthCm * pack.boxHeightCm) / 3000);
}

export type RefPoint = { price: number; count: number; estimated: boolean };

/** Sayısal anahtar → değer noktalarından (ör. desi → ₺) bir değer: tam eşleşme, ara değer; altta düz, üstte son eğimle. */
export function curveValue(points: Array<{ x: number; y: number; count?: number }>, x: number): RefPoint | null {
  const pts = points.filter((p) => p.y > 0).sort((a, b) => a.x - b.x);
  if (!pts.length) return null;
  const exact = pts.find((p) => p.x === x);
  if (exact) return { price: exact.y, count: exact.count ?? 1, estimated: false };
  const lo = [...pts].reverse().find((p) => p.x < x);
  const hi = pts.find((p) => p.x > x);
  let y: number;
  if (lo && hi) y = lo.y + ((hi.y - lo.y) * (x - lo.x)) / (hi.x - lo.x);
  else if (!lo) y = pts[0].y;
  else if (pts.length === 1) y = lo.y * (x / lo.x);
  else {
    const a = pts[pts.length - 2];
    const b = pts[pts.length - 1];
    y = b.y + Math.max(0, (b.y - a.y) / (b.x - a.x)) * (x - b.x);
  }
  return { price: r2(y), count: 0, estimated: true };
}

/** Örnekleri anahtara göre gruplayıp medyan alır: [{x, y}] → [{x, y(medyan), count}] */
export function medianPoints(samples: Array<{ x: number; y: number }>) {
  const bucket = new Map<number, number[]>();
  for (const s of samples) if (s.x > 0 && s.y > 0) bucket.set(s.x, [...(bucket.get(s.x) ?? []), s.y]);
  return [...bucket.entries()].map(([x, ys]) => ({ x, y: median(ys), count: ys.length })).sort((a, b) => a.x - b.x);
}

/** Boy → fiyat örneklerinden serideki her boy için referans (boylar 10 cm'ye yuvarlanır). */
export function referenceCurve(samples: Array<{ size: number; price: number }>, sizes: number[]): Map<number, RefPoint> {
  const pts = medianPoints(samples.map((s) => ({ x: Math.round(s.size / BAMBOO_SERIES_STEP) * BAMBOO_SERIES_STEP, y: s.price })));
  const out = new Map<number, RefPoint>();
  if (!pts.length) return out;
  for (const size of sizes) {
    const v = curveValue(pts, size);
    if (v) out.set(size, v);
  }
  return out;
}

/**
 * Fiyat zinciri (bu seriye özel):
 *   dükkan     = maliyet × (1 + kâr)          — KDV hariç, dükkan/tezgâh fiyatı
 *   site       = dükkan × (1 + KDV)           — KDV dahil, kargo 1.500 TL altı karşı ödemeli
 *   pazaryeri  = dükkan × (1 + komisyon%)     — …9'a yuvarlanır, pazaryerine giden
 */
export function bambooChannelPrices(cost: number, shipping: number, s: Pick<BambooPricingSettings, 'vatPercent' | 'commissionPercent'>, marginPercent: number) {
  if (!(cost > 0)) return { shop: 0, site: 0, marketplace: 0 };
  const vat = 1 + s.vatPercent / 100;
  // dükkan: KDV hariç net fiyat
  const shop = r2(cost * (1 + marginPercent / 100));
  // site: dükkan + KDV (kargo ayrıca karşı ödemeli politikasıyla)
  const site = r2(shop * vat);
  // pazaryeri: dükkan × (1 + komisyon), …9'a yuvarlanır
  const marketplace = psychRound(shop * (1 + s.commissionPercent / 100));
  return { shop, site, marketplace };
}

/** Fiyattan geri hesap (zincirin tersi) → maliyet üstü kâr %. */
export function marginFromPrice(price: number, cost: number, s: Pick<BambooPricingSettings, 'vatPercent' | 'commissionPercent'> & { shippingCost: number }) {
  if (!(price > 0) || !(cost > 0)) return null;
  // pazaryeri = dükkan × (1 + komisyon%) → dükkan = pazaryeri / (1 + komisyon%)
  const shop = price / (1 + s.commissionPercent / 100);
  return Math.round(((shop / cost) - 1) * 1000) / 10;
}

export type BambooPriceRow = {
  key: string; // "paket-boy", ör. "10-180"
  pack: number;
  size: number;
  leaves: number; // bambu başı
  stemCost: number; // bambu başı
  unitCost: number; // bambu başı malzeme: gövde + yaprak
  leafTotal: number; // paket: yaprak malzemesi
  material: number; // paket malzeme maliyeti (adet × bambu başı, ya da elle girilen)
  materialManual: boolean; // malzeme elle girildi
  labor: number; // paket: işçilik
  overhead: number; // paket: genel gider
  expense: number; // paket: masraf
  leafExtra: number; // paket: işçilik + genel gider + masraf toplamı
  cost: number; // paket maliyeti = malzeme + işçilik + genel gider + masraf (kargo hariç)
  profit: number; // dükkan kârı ₺ (maliyet × kâr %)
  desi: number;
  shipping: number;
  shippingFrom: 'TRENDYOL' | 'TRENDYOL_EST' | 'TABLE' | 'MANUAL';
  shop: number;
  site: number;
  costPrice: number; // maliyet zincirinden e-ticaret fiyatı
  floorPrice: number; // en düşük kârla e-ticaret fiyatı
  market: RefPoint | null;
  ours: RefPoint | null;
  source: 'MANUAL' | 'MARKET' | 'OURS' | 'COST';
  marketplace: number; // önerilen e-ticaret fiyatı (paket)
  perPiece: number; // adet başı
  floored: boolean;
  adjusted: boolean;
  marginPercent: number | null;
};

/**
 * Her paket × boy için fiyat: kaynak (COST = zincir; AUTO = piyasa → bizim → maliyet) ± yüzde, …9 yuvarlı;
 * en düşük kârın altına inmez; aynı pakette büyük boy küçük boydan ucuz olamaz. Elle yazılan fiyat aynen kalır.
 */
export function bambooPriceTable(
  sizes: number[],
  s: BambooPricingSettings,
  refs: {
    market?: Map<number, Map<number, RefPoint>>; // paket → boy → fiyat
    ours?: Map<number, Map<number, RefPoint>>;
    cargoPoints?: Array<{ x: number; y: number; count?: number }>; // Trendyol desi → ₺
  } = {},
): BambooPriceRow[] {
  const rows: BambooPriceRow[] = [];
  const tablePoints = Object.entries(s.cargoTable).map(([x, y]) => ({ x: Number(x), y }));
  for (const pack of s.packs) {
    let prev = 0;
    for (const size of sizes) {
      const key = `${pack.count}-${size}`;
      const stemCost = stemCostForHeight(size, s);
      const leaves = s.leaves[String(size)] ?? leavesForHeight(size, s);
      const unitCost = r2(stemCost + leaves * s.leafCost);
      const manualCost = s.costs[key];
      const material = manualCost > 0 ? manualCost : r2(unitCost * pack.count);
      const perLeaf = s.costBasis === 'LEAF';
      const labor = r2(perLeaf ? leaves * pack.count * s.laborPerLeaf : pack.packLabor);
      const overhead = r2(perLeaf ? leaves * pack.count * s.overheadPerLeaf : pack.packOverhead);
      const expense = r2(perLeaf ? leaves * pack.count * s.expensePerLeaf : pack.packExpense);
      const cost = r2(material + labor + overhead + expense);
      const desi = packDesi(size, pack, s.boxExtraCm);

      let shipping = s.shippingCost;
      let shippingFrom: BambooPriceRow['shippingFrom'] = 'MANUAL';
      const fromTrendyol = s.shippingSource === 'TRENDYOL' ? curveValue(refs.cargoPoints ?? [], desi) : null;
      const fromTable = curveValue(tablePoints, desi);
      if (fromTrendyol) { shipping = fromTrendyol.price; shippingFrom = fromTrendyol.estimated ? 'TRENDYOL_EST' : 'TRENDYOL'; }
      else if (fromTable) { shipping = fromTable.price; shippingFrom = 'TABLE'; }

      const chain = bambooChannelPrices(cost, shipping, s, s.profitMarginPercent);
      const floorPrice = bambooChannelPrices(cost, shipping, s, s.minMarginPercent).marketplace;
      const market = refs.market?.get(pack.count)?.get(size) ?? null;
      const ours = refs.ours?.get(pack.count)?.get(size) ?? null;
      const manualPrice = s.prices[key];

      let source: BambooPriceRow['source'] = 'COST';
      let base = chain.marketplace;
      if (manualPrice > 0) { source = 'MANUAL'; base = manualPrice; }
      else {
        const order: Array<'MARKET' | 'OURS' | 'COST'> = s.priceSource === 'AUTO' ? ['MARKET', 'OURS', 'COST'] : [s.priceSource];
        for (const o of order) {
          if (o === 'MARKET' && market?.price) { source = 'MARKET'; base = market.price * (1 + s.marketOffsetPercent / 100); break; }
          if (o === 'OURS' && ours?.price) { source = 'OURS'; base = ours.price * (1 + s.oursOffsetPercent / 100); break; }
          if (o === 'COST') { source = 'COST'; base = chain.marketplace; break; }
        }
      }
      let marketplace = source === 'MANUAL' ? base : psychRound(base);
      let floored = false;
      if (source !== 'MANUAL' && floorPrice > 0 && marketplace < floorPrice) { marketplace = floorPrice; floored = true; }
      let adjusted = false;
      if (source !== 'MANUAL' && marketplace > 0 && prev > 0 && marketplace < prev) { marketplace = prev; adjusted = true; }
      if (marketplace > 0) prev = marketplace;
      rows.push({
        key, pack: pack.count, size, leaves, stemCost, unitCost,
        leafTotal: r2(leaves * s.leafCost * pack.count),
        material, materialManual: manualCost > 0, labor, overhead, expense,
        leafExtra: r2(labor + overhead + expense),
        cost, profit: r2(cost * s.profitMarginPercent / 100), desi, shipping, shippingFrom, shop: chain.shop, site: chain.site, costPrice: chain.marketplace, floorPrice,
        market, ours, source, marketplace, perPiece: r2(marketplace / pack.count), floored, adjusted,
        marginPercent: marginFromPrice(marketplace, cost, { vatPercent: s.vatPercent, commissionPercent: s.commissionPercent, shippingCost: shipping }),
      });
    }
  }
  return rows;
}

/** Görsel şablonu (tekli bambu): görseli olan önce, sonra en çok satış → favori → değerlendirme. */
export function compareBestseller(
  a: { favorites: number; ratings: number; sold: number; imageCount: number },
  b: { favorites: number; ratings: number; sold: number; imageCount: number },
) {
  return Number(b.imageCount > 0) - Number(a.imageCount > 0) || b.sold - a.sold || b.favorites - a.favorites || b.ratings - a.ratings;
}

/** Görsel şablonu sırası: en çok favori, eşitse en çok değerlendirme (tavsiye), sonra satış. */
export function compareAnchor(a: { favorites: number; ratings: number; sold: number }, b: { favorites: number; ratings: number; sold: number }) {
  return b.favorites - a.favorites || b.ratings - a.ratings || b.sold - a.sold;
}
