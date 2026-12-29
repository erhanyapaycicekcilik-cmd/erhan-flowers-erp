// Fotoğrafla Ürün: telefondan fotoğraf çekip sitede satışa açılan / sayılan ürünler.
import { SITE_ONLY_MODEL_PREFIX } from './site-only';

// WEB- ile başladığı için bu ürünler pazaryerlerine gitmez, Trendyol senkronu pasif yapmaz.
export const PHOTO_PRODUCT_PREFIX = `${SITE_ONLY_MODEL_PREFIX}FOTO-`;
// Sayım düzeltmeleri satış/kullanım değildir (Stok Eritme bu hareketleri "çıkış" saymaz).
export const PHOTO_COUNT_REFERENCE = 'PHOTO_COUNT';

// Sitedeki kategori adları (public-catalog listCategories ile aynı yazılmalı)
export const PHOTO_PRODUCT_CATEGORIES = [
  'Ağaçlar', 'Bambu', 'Yapay Çiçekler', 'Buketler', 'Dikey Bahçeler', 'Sarmaşıklar', 'Bonsai ve Zeytin Ağaçları',
  'Saksı Aranjmanları', 'Yapay Bitkiler', 'Kaktüs ve Sazlıklar', 'Saksılar', 'Vazo ve Şamdanlar',
];

export function isPhotoProductCode(modelCode?: string | null): boolean {
  return !!modelCode && modelCode.toUpperCase().startsWith(PHOTO_PRODUCT_PREFIX);
}

const normalize = (text: string) =>
  text.toLocaleLowerCase('tr-TR').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i');

// Neredeyse her üründe geçen, ayırt edici olmayan kelimeler
const COMMON_WORDS = new Set(['yapay', 'dekoratif', 'cm', 'adet', 'icin', 've', 'ile', 'model', 'urun', 'renk', 'renkli', 'lu', 'li']);

export function searchTokens(text: string): string[] {
  return [...new Set(normalize(text).split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !COMMON_WORDS.has(w)))];
}

/** 0–1: aranan kelimelerin kaçı adayda geçiyor. Kelime başı eşleşir (ağaç ~ ağacı); sayılar (boy) birebir. */
export function matchScore(tokens: string[], candidate: string): number {
  if (!tokens.length) return 0;
  const words = normalize(candidate).split(/[^a-z0-9]+/).filter(Boolean);
  const hits = tokens.filter((t) => {
    if (/^\d+$/.test(t)) return words.includes(t);
    const stem = t.length > 4 ? t.slice(0, Math.max(4, t.length - 2)) : t;
    return words.some((w) => w.startsWith(stem));
  });
  return hits.length / tokens.length;
}

/** Dosya içeriğinden görsel türü (uzantıya / tarayıcının bildirdiği türe güvenilmez) */
export function imageExtension(buffer: Buffer): 'jpg' | 'png' | 'webp' | null {
  if (buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}
