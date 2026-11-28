import type { MetadataRoute } from 'next'
import { getCategories, getProductGroups, getProducts } from '@/lib/api/catalog'

const BASE = process.env.SITE_URL || 'https://www.erhanflowers.com'

// Saatte bir yeniden üretilir (yeni ürünler Google'a gecikmesiz bildirilsin)
export const revalidate = 3600

/**
 * Önceden getProducts() sayfa boyutu verilmeden çağrıldığı için sadece 48 ürün listeleniyordu (736 üründen);
 * kategoriler sabit listeydi (Saksılar, Kaktüs & Sazlık, Vazo & Şamdan yoktu), ürün grupları hiç yoktu.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const now = new Date()
  const staticPages: MetadataRoute.Sitemap = [
    { url: BASE, lastModified: now, changeFrequency: 'daily', priority: 1.0 },
    { url: `${BASE}/urunler`, lastModified: now, changeFrequency: 'daily', priority: 0.9 },
    { url: `${BASE}/urunler?sirala=newest`, lastModified: now, changeFrequency: 'daily', priority: 0.8 },
    { url: `${BASE}/urunler?sirala=bestseller`, lastModified: now, changeFrequency: 'daily', priority: 0.8 },
    { url: `${BASE}/yapay-cicek-bakimi`, changeFrequency: 'monthly', priority: 0.6 },
    { url: `${BASE}/agac-boyut-rehberi`, changeFrequency: 'monthly', priority: 0.6 },
    { url: `${BASE}/sss`, changeFrequency: 'monthly', priority: 0.5 },
    { url: `${BASE}/referanslarimiz`, changeFrequency: 'monthly', priority: 0.5 },
    { url: `${BASE}/projelerimiz`, changeFrequency: 'monthly', priority: 0.5 },
    { url: `${BASE}/dukkan-fotograflari`, changeFrequency: 'monthly', priority: 0.5 },
    { url: `${BASE}/toptan-satis`, changeFrequency: 'monthly', priority: 0.6 },
    { url: `${BASE}/hakkimizda`, changeFrequency: 'yearly', priority: 0.4 },
    { url: `${BASE}/iletisim`, changeFrequency: 'yearly', priority: 0.4 },
    { url: `${BASE}/kargo-ve-iade`, changeFrequency: 'yearly', priority: 0.3 },
    { url: `${BASE}/mekaninizi-gonderin`, changeFrequency: 'monthly', priority: 0.4 },
    { url: `${BASE}/oneri-istek`, changeFrequency: 'monthly', priority: 0.3 },
  ]

  // Kategoriler canlı veriden (yeni eklenen üst kategoriler de girsin)
  const categories = await getCategories().catch(() => [])
  const categoryPages: MetadataRoute.Sitemap = categories
    .filter((c) => c.slug && c.count > 0)
    .map((c) => ({ url: `${BASE}/urunler?kategori=${encodeURIComponent(c.slug)}`, lastModified: now, changeFrequency: 'weekly' as const, priority: 0.85 }))

  // Tüm ürünler: sayfa sayfa
  const productPages: MetadataRoute.Sitemap = []
  const seen = new Set<string>()
  try {
    for (let page = 1; page <= 20; page++) {
      const res = await getProducts({ page, limit: 500, sort: 'newest' })
      for (const p of res.products) {
        if (!p.slug || seen.has(p.slug)) continue
        seen.add(p.slug)
        productPages.push({ url: `${BASE}/urun/${p.slug}`, lastModified: now, changeFrequency: 'weekly', priority: 0.8 })
      }
      if (page >= (res.pagination?.totalPages ?? 1) || res.products.length === 0) break
    }
  } catch {
    // Ürün listesi alınamazsa harita statik sayfalarla yine çalışır
  }

  // Ürün grupları (boy / renk seçimli saksı serileri vb.)
  const groups = await getProductGroups().catch(() => [])
  const groupPages: MetadataRoute.Sitemap = groups
    .filter((g) => g.slug)
    .map((g) => ({ url: `${BASE}/urun-grubu/${g.slug}`, lastModified: now, changeFrequency: 'weekly' as const, priority: 0.75 }))

  return [...staticPages, ...categoryPages, ...productPages, ...groupPages]
}
