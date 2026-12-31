import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs'
import { join } from 'path'
import sourceData from './site-config-data.json'

const CONFIG_PATH = process.env.NODE_ENV === 'production'
  ? join(process.cwd(), 'data/site-config.json')
  : join(process.cwd(), 'src/lib/site-config-data.json')

export interface CategoryItem {
  slug: string | null
  label: string
  desc: string
  image: string
  active: boolean
}

export interface MekanItem {
  slug: string
  label: string
  desc: string
  image: string
  active: boolean
}

export interface PromoBannerItem {
  id: string
  title: string
  subtitle: string
  desc: string
  href: string
  cta: string
  bg: string
  active: boolean
}

export interface PromoCode {
  code: string           // "TAKIPET10"
  type: 'percent' | 'fixed'
  value: number          // 10 → %10 indirim veya 100 → 100₺ indirim
  active: boolean
  description: string    // "Instagram takip indirimi"
  usageLimit: number     // 0 = sınırsız
  usedCount: number
  expiresAt: string | null  // ISO tarih veya null
}

export interface SiteConfig {
  // Duyuru çubuğu (Header top bar)
  announcementBar: string
  // İletişim
  phone: string
  whatsapp: string
  address: string
  // Kargo
  freeShippingThreshold: number
  shippingFee: number
  // Çalışma saatleri
  workingHours: string
  // Sosyal medya
  instagramHandle: string
  facebookUrl: string
  // Kategori grid görselleri
  categories: CategoryItem[]
  // Mekan kategorileri
  mekanlar: MekanItem[]
  // Promo bannerlar
  promoBanners: PromoBannerItem[]
  // EFT / Havale bilgileri
  ibanBanka: string
  ibanNo: string
  ibanHesapSahibi: string
  ibanSwift: string
  // Online ödeme (iyzico - eski)
  iyzicoAktif: boolean
  // Online ödeme (Tami Sanal POS)
  tamiAktif: boolean
  // Peşin fiyatına 3 taksit (Tami hesabında taksit açık olunca yönetimden açılır)
  taksit3Aktif: boolean
  taksit3MinTutar: number
  // Promosyon / indirim kodları
  promoCodes: PromoCode[]
}

export const DEFAULT_CONFIG: SiteConfig = {
  announcementBar: '🚚 1.000 TL ve üzeri ÜCRETSİZ kargo  ·  📞 0544 654 62 20',
  phone: '0544 654 62 20',
  whatsapp: '905446546220',
  address: 'Sarılar Mah. Cumhuriyet Cad. 2038 Sk. No:52/1/2, Manavgat / Antalya',
  freeShippingThreshold: 1000,
  shippingFee: 150,
  workingHours: 'Pzt–Cum 09:00–18:00, Cmt 09:00–17:00',
  instagramHandle: 'erhanflowers',
  facebookUrl: 'https://www.facebook.com/erhanflowers',
  categories: [
    { slug: 'yapay-agac', label: 'Yapay Ağaçlar', desc: 'Evinize canlı bir ağaç dokunuşu', image: 'https://images.unsplash.com/photo-1614594975525-e45190c55d0b?w=600&q=85&fit=crop', active: true },
    { slug: 'demet-cicek', label: 'Demet Çiçekler', desc: 'Solmayan buketler, ömür boyu taze', image: 'https://images.unsplash.com/photo-1487530811015-780780169c2?w=600&q=85&fit=crop', active: true },
    { slug: 'bambu', label: 'Bambular', desc: 'Sade, zarif ve dingin bir köşe', image: 'https://images.unsplash.com/photo-1523485096982-5b899a1c4df7?w=600&q=85&fit=crop', active: true },
    { slug: 'yapay-bitki', label: 'Yapay Bitkiler', desc: 'Her mevsim açan, hiç solmayan renkler', image: 'https://images.unsplash.com/photo-1416879595882-3373a0480b5b?w=600&q=85&fit=crop', active: true },
    { slug: 'sarmasik', label: 'Yapay Sarmaşıklar', desc: 'Tavandan sarkan, duvarı kaplayan yeşillik', image: 'https://images.unsplash.com/photo-1545239351-1141bd82e8a6?w=600&q=85&fit=crop', active: true },
    { slug: 'dikey-bahce', label: 'Dikey Bahçe', desc: 'Yosun duvar, doğal yeşil atmosfer', image: 'https://images.unsplash.com/photo-1598300042247-d088f8ab3a91?w=600&q=85&fit=crop', active: true },
    { slug: 'saksilar', label: 'Saksılar', desc: 'Şık saksı ve vazo koleksiyonu', image: 'https://images.unsplash.com/photo-1485955900006-10f4d324d411?w=600&q=85&fit=crop', active: true },
    { slug: null, label: 'Tüm Ürünler', desc: 'Bütün koleksiyonu keşfet', image: 'https://images.unsplash.com/photo-1487530811015-780780169c2?w=600&q=85&fit=crop', active: true },
  ],
  mekanlar: [
    { slug: 'ofis-lobi', label: 'Ofis & Lobi', desc: 'Kurumsal alanlara şık, bakım gerektirmeyen yeşillik', image: 'https://images.unsplash.com/photo-1497366216548-37526070297c?w=600&q=85&fit=crop', active: true },
    { slug: 'restaurant-kafe', label: 'Restaurant & Kafe', desc: 'Müşterilerinizi büyüleyecek doğal atmosfer', image: 'https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?w=600&q=85&fit=crop', active: true },
    { slug: 'duvar-yesili', label: 'Duvar Yeşili', desc: 'Yosun duvar, panel ve dikey bahçe çözümleri', image: 'https://images.unsplash.com/photo-1598300042247-d088f8ab3a91?w=600&q=85&fit=crop', active: true },
    { slug: 'bahce-balkon', label: 'Bahçe & Balkon', desc: 'Dış mekana dayanıklı yapay bitki ve çiçekler', image: 'https://images.unsplash.com/photo-1416879595882-3373a0480b5b?w=600&q=85&fit=crop', active: true },
    { slug: 'asili-bitkiler', label: 'Asılı Bitkiler', desc: 'Tavandan sarkan sarmaşık ve sarkık bitkiler', image: 'https://images.unsplash.com/photo-1545239351-1141bd82e8a6?w=600&q=85&fit=crop', active: true },
  ],
  promoBanners: [
    { id: 'agaclar', title: 'Yapay Ağaçlar', subtitle: 'Salonunuza doğal dokunuş', desc: 'Benjamin, zeytin, palmiye ve daha fazlası', href: '/urunler?kategori=yapay-agac', cta: 'Koleksiyonu Keşfet', bg: '#1A2E1C', active: true },
    { id: 'dikey-bahce', title: 'Dikey Bahçe', subtitle: 'Duvarlarınızı yeşile boyayın', desc: 'Yapay panel sistemleri, balkon ve ofis için', href: '/urunler?kategori=dikey-bahce', cta: 'İncele', bg: '#0D1510', active: true },
  ],
  ibanBanka: process.env.IBAN_BANKA || 'Yapı Kredi Bankası',
  ibanNo: process.env.IBAN_NO || 'TR__ ____ ____ ____ ____ ____ __',
  ibanHesapSahibi: process.env.IBAN_HESAP_SAHIBI || 'ERHAN FLOWERS ÇİÇEKÇİLİK ELEKTRONİK TİCARET VE SANAYİ LİMİTED ŞİRKETİ',
  ibanSwift: process.env.IBAN_SWIFT || '',
  iyzicoAktif: !!(process.env.IYZICO_API_KEY && process.env.IYZICO_SECRET_KEY),
  tamiAktif: !!(process.env.TAMI_MERCHANT_ID && process.env.TAMI_TERMINAL_ID && process.env.TAMI_SECRET_KEY),
  taksit3Aktif: false,
  taksit3MinTutar: 1500,
  promoCodes: [],
}

/**
 * Kart ödeme seçenekleri her zaman sunucudaki gerçek API bilgilerinden hesaplanır.
 * Kayıtlı site ayarındaki eski "aktif" değeri kullanılmaz: Tami bilgileri yokken
 * sitede kart seçeneği görünüyor, müşteri ödeme yapamıyordu.
 */
function paymentFlags() {
  const env = process.env
  return {
    tamiAktif: !!(env.TAMI_MERCHANT_ID && env.TAMI_TERMINAL_ID && env.TAMI_SECRET_KEY && env.TAMI_JWK_KID && env.TAMI_JWK_K),
    iyzicoAktif: !!(env.IYZICO_API_KEY && env.IYZICO_SECRET_KEY),
  }
}

export function readSiteConfig(): SiteConfig {
  // categories ve mekanlar her zaman derleme zamanındaki kaynak dosyadan gelir
  const sourceOverrides = {
    categories: sourceData.categories as CategoryItem[],
    mekanlar: sourceData.mekanlar as MekanItem[],
  }
  try {
    const raw = readFileSync(CONFIG_PATH, 'utf-8')
    const { categories: _, mekanlar: __, ...dynamicSettings } = JSON.parse(raw) as Partial<SiteConfig>
    return { ...DEFAULT_CONFIG, ...dynamicSettings, ...sourceOverrides, ...paymentFlags() }
  } catch {
    return { ...DEFAULT_CONFIG, ...sourceOverrides, ...paymentFlags() }
  }
}

/** Son geçerlilik günü dahildir: "2026-12-31" → o gün Türkiye saatiyle 23:59:59'a kadar geçerli */
export function promoExpired(expiresAt: string | null | undefined, now = new Date()): boolean {
  if (!expiresAt) return false
  const end = new Date(`${expiresAt.slice(0, 10)}T23:59:59.999+03:00`)
  return Number.isNaN(end.getTime()) ? false : end < now
}

export function writeSiteConfig(config: SiteConfig): void {
  const dir = CONFIG_PATH.replace(/\/[^/]+$/, '')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf-8')
}
