const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8001'

export interface PublicProduct {
  id: number
  name: string
  slug: string
  modelCode: string
  category: string | null
  categorySlug: string | null
  sitePrice: number
  /** Fiyatı olmayan site ürünü: sepete eklenmez, "Fiyat için iletişime geçin" gösterilir */
  priceOnRequest?: boolean
  originalPrice: number | null
  /** originalPrice'ın kaynağı; 'Trendyol' ise üstü çizili fiyat Trendyol fiyatıdır (indirim değil, karşılaştırma) */
  compareAtLabel?: string | null
  /** Son 90 günde en çok satanlardan (önce Trendyol) */
  bestseller?: boolean
  brand: string
  description: string | null
  colorVariant: string | null
  material: string | null
  origin: string
  vatRate: number
  warrantyMonths: number
  inStock: boolean
  images: string[]
  mainImage: string | null
  videoUrl: string | null
}

export interface ProductsResponse {
  products: PublicProduct[]
  pagination: {
    total: number
    page: number
    limit: number
    totalPages: number
  }
}

export interface Category {
  id: number
  name: string
  slug: string
  count: number
}

// Sunucu tarafında ERP'ye iç ağdan (docker: http://backend:8001) bağlan — internet/Caddy turu yok
// (Derleme sırasında backend ayakta olmadığı için o aşamada yine genel adres kullanılır.)
const SERVER_API_URL =
  typeof window === 'undefined' && process.env.NEXT_PHASE !== 'phase-production-build' && process.env.INTERNAL_API_URL
    ? process.env.INTERNAL_API_URL
    : API_URL

async function apiFetch<T>(path: string): Promise<T> {
  const res = await fetch(`${SERVER_API_URL}${path}`, {
    next: { revalidate: 60 }, // 60 saniye cache — yeni ürün 1 dakikada sitede
  })
  if (!res.ok) throw new Error(`API error: ${res.status}`)
  return res.json()
}

export async function getCategories(): Promise<Category[]> {
  try {
    return await apiFetch<Category[]>('/public/catalog/categories')
  } catch {
    return []
  }
}

export async function getSubCategories(categorySlug: string): Promise<Category[]> {
  try {
    return await apiFetch<Category[]>(`/public/catalog/subcategories?category=${encodeURIComponent(categorySlug)}`)
  } catch {
    return []
  }
}

export interface LatestByCategoryItem {
  category: { name: string; slug: string }
  product: PublicProduct
}

/** Ana sayfa: her kategoriden en son eklenen (satıştaki) ürün */
export async function getLatestByCategory(): Promise<LatestByCategoryItem[]> {
  try {
    return await apiFetch<LatestByCategoryItem[]>('/public/catalog/latest-by-category')
  } catch {
    return []
  }
}

export async function getProducts(params: {
  category?: string
  subcategory?: string
  q?: string
  page?: number
  limit?: number
  sort?: string
}): Promise<ProductsResponse> {
  const qs = new URLSearchParams()
  if (params.category) qs.set('category', params.category)
  if (params.subcategory) qs.set('subcategory', params.subcategory)
  if (params.q) qs.set('q', params.q)
  if (params.page) qs.set('page', String(params.page))
  if (params.limit) qs.set('limit', String(params.limit))
  if (params.sort) qs.set('sort', params.sort)

  try {
    return await apiFetch<ProductsResponse>(`/public/catalog/products?${qs}`)
  } catch {
    return { products: [], pagination: { total: 0, page: 1, limit: 48, totalPages: 0 } }
  }
}

/**
 * null = ürün gerçekten yok (API 404). Geçici hata (ağ, 5xx, 429) ürün yok sayılmaz:
 * bir kez daha denenir, yine olmazsa hata fırlatılır → site "Bir hata oluştu, tekrar deneyin" gösterir
 * (önceden her hata "Sayfa Bulunamadı" 404'ü veriyordu).
 */
export async function getProductBySlug(slug: string): Promise<PublicProduct | null> {
  const path = `/public/catalog/products/slug/${encodeURIComponent(slug)}`
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await apiFetch<PublicProduct>(path)
    } catch (e) {
      if (e instanceof Error && e.message === 'API error: 404') return null
      if (attempt === 2) throw e
      await new Promise((r) => setTimeout(r, 400))
    }
  }
  return null
}

/** Her üründe geçen, aramayı daraltmayan kelimeler */
const GENERIC_WORDS = new Set(['cm', 'adet', 'yapay', 'dekoratif', 'suni', 'ozel', 'set', 'web', 'li', 'lu', 'icin', 'ile', 've'])

/** Bağlantıdaki kelimelerden arama metni (model kodu / sayılar atılır): yapay-zeytin-agaci-150-cm-zyt-150 → "zeytin agaci" */
export function searchTextFromSlug(slug: string): string {
  return decodeURIComponent(slug)
    .split('-')
    .filter((w) => /^[a-z]{3,}$/i.test(w) && !GENERIC_WORDS.has(w.toLowerCase()))
    .slice(0, 2)
    .join(' ')
}

export interface ProductGroupVariant {
  id: number
  sizeLabel: string | null
  potLabel: string | null
  potImage: string | null
  price: number
  images: string[]
  productName: string
  productId: number | null
  trendyolVariantId: number | null
}

export interface ProductGroup {
  id: number
  name: string
  slug: string
  description: string | null
  mainImage: string | null
  videoUrl: string | null
  category: string | null
  subCategory: string | null
  variants: ProductGroupVariant[]
}

export async function getProductGroup(slug: string): Promise<ProductGroup | null> {
  try {
    return await apiFetch<ProductGroup>(`/public/catalog/groups/${encodeURIComponent(slug)}`)
  } catch {
    return null
  }
}

export async function getProductGroups(category?: string, subcategory?: string): Promise<ProductGroup[]> {
  try {
    const params = new URLSearchParams()
    if (category) params.set('category', category)
    if (subcategory) params.set('subcategory', subcategory)
    const qs = params.toString() ? `?${params}` : ''
    return await apiFetch<ProductGroup[]>(`/public/catalog/groups${qs}`)
  } catch {
    return []
  }
}

export function getImageUrl(path: string | null): string {
  if (!path) return '/placeholder-product.svg'
  if (path.startsWith('http')) return path
  return `${API_URL}/${path.replace(/^\//, '')}`
}
