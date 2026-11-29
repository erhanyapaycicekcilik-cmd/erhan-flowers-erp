// Fiyat koruması — pazaryerine giden fiyat, bilinen güncel platform fiyatının
// PRICE_DROP_GUARD_PERCENT'ten (varsayılan %10) fazla altındaysa GÖNDERİLMEZ:
// mevcut platform fiyatı korunur, sadece stok güncellenir.
// PRICE_NEVER_DROP=true ise herhangi bir düşüş engellenir (yüzdeye bakılmaz).
// Amaç: otomatik akışların (stok kartı güncellemesi, ürün kaydı, maliyet onayı vb.)
// yanlışlıkla alış/maliyet/dükkan fiyatını Trendyol'a basıp fiyatları aşağı çekmesini önlemek.
// Bilerek indirim: Toplu Zam/İndirim ekranı (`allowPriceDrop: true`) veya Katalog Stratejisi
// yayını (önce ERP'deki platform fiyatını günceller, sonra gönderir).
export function priceDropGuardPercent(): number {
  const raw = Number(process.env.PRICE_DROP_GUARD_PERCENT ?? 10);
  return Number.isFinite(raw) && raw >= 0 ? raw : 10;
}

export function priceNeverDrop(): boolean {
  return (process.env.PRICE_NEVER_DROP ?? '').toLowerCase() === 'true';
}

export interface PriceDropCheck {
  blocked: boolean;
  dropPercent: number;
}

// 0 = koruma kapalı (PRICE_NEVER_DROP aktifse bu sayılmaz). Güncel fiyat bilinmiyorsa (0) koruma uygulanmaz.
export function checkPriceDrop(newPrice: number, currentPrice: number, maxDropPercent = priceDropGuardPercent()): PriceDropCheck {
  const next = Number(newPrice) || 0;
  const current = Number(currentPrice) || 0;
  if (next <= 0 || current <= 0 || next >= current) return { blocked: false, dropPercent: 0 };
  const dropPercent = Math.round(((current - next) / current) * 1000) / 10;
  if (priceNeverDrop()) return { blocked: true, dropPercent };
  if (maxDropPercent <= 0) return { blocked: false, dropPercent };
  return { blocked: dropPercent > maxDropPercent, dropPercent };
}
