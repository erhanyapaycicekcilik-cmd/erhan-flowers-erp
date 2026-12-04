// Erhan Flowers ürününden Flora Yapay Çiçek için "saksısız" kopya: ad ve fiyat kuralları.
// Fiyat Ürün Merkezi'ndeki hesapla aynı (frontend ProductCenterPage calculatePricing):
//   dükkan = maliyet × (1 + kâr) × (1 + KDV), site = dükkan + kargo, pazaryeri = site × 1,35

const POT_WORD = /saks[ıiIİ]/i;
const POTLESS_WORD = /saks[ıiIİ]s[ıiIİ]z/i;
// "saksı" kelimesinden hemen önce gelip saksıyı anlatan kelimeler (renk, malzeme, biçim)
const POT_DESCRIBERS = new Set([
  'beyaz', 'siyah', 'gri', 'antrasit', 'krem', 'bej', 'kahve', 'kahverengi', 'altın', 'altin', 'gold', 'gümüş', 'gumus', 'bronz', 'yeşil', 'yesil', 'mavi', 'pembe', 'kırmızı', 'kirmizi', 'füme', 'fume', 'vizon', 'taş', 'tas', 'mermer',
  'plastik', 'fiber', 'seramik', 'metal', 'mdf', 'ahşap', 'ahsap', 'rattan', 'hasır', 'hasir', 'beton', 'cam', 'polyester', 'kompozit', 'toprak', 'ferforje',
  'desenli', 'silindir', 'kare', 'yuvarlak', 'oval', 'dekoratif', 'özel', 'ozel', 'lüks', 'luks', 'mat', 'parlak', 'büyük', 'buyuk', 'küçük', 'kucuk', 've', 'ile', 'saksı', 'saksi',
]);

export function isPotlessName(name: string) {
  return POTLESS_WORD.test(name);
}

/** "Yapay Zeytin Ağacı 150 Cm Beyaz Plastik Saksılı" → "Yapay Zeytin Ağacı 150 Cm Saksısız" */
export function potlessName(name: string): string {
  const clean = String(name ?? '').replace(/^[\s\-–•.]+/, '').replace(/\s+/g, ' ').trim();
  if (isPotlessName(clean)) return clean;
  const tokens = clean.split(' ');
  const keep = new Array(tokens.length).fill(true);
  for (let i = 0; i < tokens.length; i += 1) {
    if (!POT_WORD.test(tokens[i])) continue;
    keep[i] = false;
    // saksı kelimesinin önündeki renk/malzeme kelimeleri ("Beyaz Plastik Saksıda")
    for (let j = i - 1; j >= 0 && keep[j]; j -= 1) {
      const word = tokens[j].toLocaleLowerCase('tr-TR').replace(/[^\p{L}]/gu, '');
      if (!word || !POT_DESCRIBERS.has(word)) break;
      keep[j] = false;
    }
    // "Saksı Dahil", "Saksısıyla Birlikte" gibi ekler
    if (tokens[i + 1] && /^(dahil|birlikte|ile)$/i.test(tokens[i + 1])) keep[i + 1] = false;
  }
  const base = tokens.filter((_, i) => keep[i]).join(' ').replace(/\s+[-–,/]+\s*$/, '').replace(/\s+/g, ' ').trim();
  return `${base || clean} Saksısız`;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Pazaryeri fiyatını …9 ile biten tam TL'ye yuvarlar (ör. 1.873,40 → 1.879). */
export function psychRound(price: number) {
  if (!(price > 0)) return 0;
  return Math.max(9, Math.ceil(price / 10) * 10 - 1);
}

export function priceFromRecipe(input: { cost: number; profitMarginPercent?: number; vatPercent?: number; shippingCost?: number; marketplaceMarkupPercent?: number }) {
  const cost = Math.max(0, Number(input.cost) || 0);
  const margin = (Number(input.profitMarginPercent) || 45) / 100;
  const vat = (Number(input.vatPercent ?? 20)) / 100;
  const shipping = Math.max(0, Number(input.shippingCost) || 0);
  const markup = 0.35; // Ürün Merkezi: e-ticaret payı sabit %35
  const shop = round2(round2(cost * (1 + margin)) * (1 + vat));
  const site = round2(shop + shipping);
  const marketplace = psychRound(site * (1 + markup));
  return { shop, site, marketplace };
}
