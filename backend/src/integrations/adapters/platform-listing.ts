// Pazaryerindeki canlı ilan (Hepsiburada / n11 / Trendrum / Pazarama / İdefix) — eşitleme ekranının ortak biçimi

export const MATCH_PLATFORMS = ['HEPSIBURADA', 'N11', 'TRENDRUM', 'PAZARAMA', 'IDEFIX'] as const;
export type MatchPlatform = (typeof MATCH_PLATFORMS)[number];

export type PlatformListing = {
  /** Platformun kendi ilan kodu (HB: hepsiburadaSku, n11: ürün no, diğerleri: barkod) */
  listingId: string;
  /** Bizim stok kodumuz (genelde model kodu) */
  stockCode: string;
  barcode: string;
  price: number;
  listPrice: number;
  stock: number;
  /** Stoğu platform yönetiyor (HB deposu) → stok gönderilmez */
  stockLocked: boolean;
};

export type ListingChangeKind = 'PRICE' | 'STOCK';
export type ListingChange = Pick<PlatformListing, 'listingId' | 'stockCode' | 'barcode' | 'price' | 'listPrice' | 'stock'>;
export type ListingReason = { codes: string[]; message: string };

export interface ListingAdapter {
  /** İlanların tamamı; liste eksik gelirse hata verir (eksik listeyle ürün "yok" sanılmasın) */
  fetchListings(maxAgeMs?: number): Promise<PlatformListing[]>;
  /** Katalogdaki ama ilanı olmayan kayıtlar; platformda yoksa tanımsız, alınamazsa null */
  fetchCatalogCodes?(): Promise<Array<{ merchantSku: string; barcode: string }> | null>;
  /** Toplu gönderir, varsa takip numarası döner (kabul ≠ uygulandı) */
  uploadChanges(kind: ListingChangeKind, items: ListingChange[]): Promise<string | null>;
  uploadReasons(kind: ListingChangeKind, uploadId: string): Promise<ListingReason[]>;
}

export const listingKey = (value: unknown) => String(value ?? '').trim().toLocaleUpperCase('en-US');
export const money2 = (value: number) => Math.round(value * 100) / 100;

/** Liste (üstü çizili) fiyatı satıştan düşük olamaz; yoksa ERP kuralı: satış + %10 */
export const listPriceFor = (salePrice: number, listPrice: number) => (listPrice > salePrice ? money2(listPrice) : Math.ceil(salePrice * 1.1));

/** 1234.5 · "1234.50" · "1.234,50" · {amount} / {value} */
export function listingNumber(value: unknown): number {
  const raw = value && typeof value === 'object' ? ((value as any).amount ?? (value as any).value) : value;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  const text = String(raw ?? '').trim();
  return Number(text.includes(',') ? text.replace(/\./g, '').replace(',', '.') : text) || 0;
}

/** Mağaza başına ilan listesi önbelleği (tek tek fiyat gönderiminde liste her seferinde okunmasın) */
export class ListingCache {
  private readonly items = new Map<string, { at: number; promise: Promise<PlatformListing[]> }>();
  get(key: string, maxAgeMs: number, load: () => Promise<PlatformListing[]>) {
    const cached = this.items.get(key);
    if (cached && Date.now() - cached.at <= maxAgeMs) return cached.promise;
    const promise = load();
    this.items.set(key, { at: Date.now(), promise });
    promise.catch(() => { if (this.items.get(key)?.promise === promise) this.items.delete(key); });
    return promise;
  }
}
