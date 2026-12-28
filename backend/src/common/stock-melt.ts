// Stok Eritme — nakit (Instagram / WhatsApp / dükkan) satış fiyatı hesabı.
// Fiyat politikası: pazaryeri → site (−%25) → bireysel nakit (site −%20, KDV dahil).
// Taban: maliyet × (1 + KDV) × (1 + en az kâr). Kargo tabana ayrıca eklenir (elden teslimde yok).
// Maliyeti girilmemiş üründe taban bilinemez → fiyat ÖNERİLMEZ (yanlışlıkla zararına satılmasın).
export type CashPriceStatus = 'OK' | 'FLOOR' | 'NO_ROOM' | 'NO_COST' | 'NO_PRICE';

export interface CashPrice {
  status: CashPriceStatus;
  /** Önerilen elden teslim fiyatı; güvenle hesaplanamıyorsa null */
  cashPrice: number | null;
  /** Kargo bizden ise önerilen fiyat; kargo gideri girilmemişse null */
  cashPriceShipped: number | null;
  /** Zararsız en düşük fiyat (KDV dahil, elden teslim) */
  floor: number | null;
  /** Site fiyatından nakit indirimi uygulanmış hedef fiyat */
  target: number;
  /** Elden teslimde bir adet satınca maliyet ve KDV sonrası kalan */
  profit: number | null;
}

const up10 = (n: number) => Math.ceil((n - 1e-6) / 10) * 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

export function cashPrice(input: { cost: number; vatPercent: number; shippingCost: number; sitePrice: number; discountPercent: number; minProfitPercent: number }): CashPrice {
  const vat = 1 + Math.max(0, input.vatPercent) / 100;
  const site = Math.max(0, input.sitePrice);
  const target = site > 0 ? up10(site * (1 - input.discountPercent / 100)) : 0;
  if (!(input.cost > 0)) return { status: 'NO_COST', cashPrice: null, cashPriceShipped: null, floor: null, target, profit: null };

  const breakEven = round2(input.cost * vat);
  const minimum = up10(breakEven * (1 + input.minProfitPercent / 100));
  const price = Math.max(target, minimum);
  let status: CashPriceStatus = 'OK';
  if (!site) status = 'NO_PRICE';
  else if (minimum >= site) status = 'NO_ROOM';
  else if (minimum > target) status = 'FLOOR';
  return {
    status,
    cashPrice: price,
    cashPriceShipped: input.shippingCost > 0 ? Math.max(target, up10(minimum + input.shippingCost)) : null,
    floor: breakEven,
    target,
    profit: round2(price / vat - input.cost),
  };
}

export function stockCardUnitCost(card: { manualUnitCostEnabled: boolean; manualUnitCost: unknown; automaticUnitCost: unknown; purchasePrice: unknown; packageContent: unknown }): number {
  if (card.manualUnitCostEnabled) return Number(card.manualUnitCost) || 0;
  const stored = Number(card.automaticUnitCost) || 0;
  if (stored > 0) return stored;
  return (Number(card.purchasePrice) || 0) / (Number(card.packageContent) || 1);
}

/** Virgülle ayrılmış kelimelerden herhangi biri geçiyorsa eşleşir (Türkçe harf duyarsız). */
export function matchesAny(text: string, query: string): boolean {
  const norm = (s: string) => s.toLocaleLowerCase('tr-TR').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i');
  const words = query.split(',').map((w) => norm(w.trim())).filter(Boolean);
  if (!words.length) return true;
  const hay = norm(text);
  return words.some((w) => hay.includes(w));
}
