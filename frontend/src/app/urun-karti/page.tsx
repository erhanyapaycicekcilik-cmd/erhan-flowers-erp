'use client'

import { useEffect, useState, useRef, useCallback } from 'react'
import { AdminShell } from '@/components/AdminShell'
import { api } from '@/lib/api'

type Variant = {
  id: number
  productName: string
  barcode: string
  currentModelCode?: string
  trendyolSalePrice?: string
  trendyolProductUrl?: string
  images?: string[]
  productCostDraft?: { salePrice?: string; marketplaceSalePrice?: string }
  product?: { catalogCategory?: string | null; shopPrice?: string | null }
}

function fmt(n: number) {
  return '₺' + Math.round(n).toLocaleString('tr-TR')
}

function imageUrl(img: string) {
  if (!img) return null
  if (img.startsWith('http')) return img
  return `https://api.erhanflowers.com${img.startsWith('/') ? '' : '/'}${img}`
}

function ProductCard({ variant, ref: _ref }: { variant: Variant; ref?: React.Ref<HTMLDivElement> }) {
  const trendyol = Number(variant.trendyolSalePrice ?? variant.productCostDraft?.marketplaceSalePrice ?? 0)
  const site = trendyol > 0 ? Math.round(trendyol * 0.75) : 0
  const shop = Number(variant.product?.shopPrice ?? variant.productCostDraft?.salePrice ?? 0)
  const img = variant.images?.[0] ? imageUrl(variant.images[0]) : null

  return (
    <div
      style={{
        width: 320,
        borderRadius: 16,
        overflow: 'hidden',
        background: '#0d1f14',
        boxShadow: '0 12px 40px rgba(0,0,0,0.35)',
        fontFamily: "'DM Sans', 'Inter', sans-serif",
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* Görsel */}
      <div style={{ position: 'relative', width: '100%', aspectRatio: '1 / 1', background: '#1a2e1e', overflow: 'hidden' }}>
        {img ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={img}
            alt={variant.productName}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            crossOrigin="anonymous"
          />
        ) : (
          <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 48 }}>
            🌿
          </div>
        )}
        {/* Logo şeridi */}
        <div style={{
          position: 'absolute', bottom: 0, left: 0, right: 0,
          background: 'linear-gradient(to top, rgba(13,31,20,0.9) 0%, transparent 100%)',
          padding: '20px 14px 10px',
        }}>
          <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.15em', textTransform: 'uppercase', color: 'rgba(255,255,255,0.5)' }}>
            Erhan Flowers
          </div>
        </div>
      </div>

      {/* Bilgi alanı */}
      <div style={{ padding: '14px 16px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        {/* Ürün adı */}
        <div style={{ fontSize: 15, fontWeight: 600, color: '#fff', lineHeight: 1.35, minHeight: 42 }}>
          {variant.productName}
        </div>

        {/* Fiyatlar */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {/* Trendyol */}
          {trendyol > 0 && (
            <div style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              padding: '8px 12px', borderRadius: 8,
              background: 'rgba(242,122,26,0.12)', border: '1px solid rgba(242,122,26,0.2)',
            }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#f5a855' }}>
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#f27a1a', display: 'inline-block' }} />
                Trendyol
              </span>
              <span style={{ fontSize: 16, fontWeight: 700, color: '#fff', fontVariantNumeric: 'tabular-nums' }}>
                {fmt(trendyol)}
              </span>
            </div>
          )}

          {/* Site */}
          {site > 0 && (
            <div style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              padding: '8px 12px', borderRadius: 8,
              background: 'rgba(74,140,92,0.15)', border: '1px solid rgba(74,140,92,0.25)',
            }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#7ec893' }}>
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#4a8c5c', display: 'inline-block' }} />
                Site
              </span>
              <span style={{ fontSize: 16, fontWeight: 700, color: '#a8f5be', fontVariantNumeric: 'tabular-nums' }}>
                {fmt(site)}
              </span>
            </div>
          )}

          {/* Dükkan */}
          {shop > 0 && (
            <div style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              padding: '8px 12px', borderRadius: 8,
              background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)',
            }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#bdbdbd' }}>
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#aaa', display: 'inline-block' }} />
                Dükkan
              </span>
              <span style={{ fontSize: 16, fontWeight: 700, color: '#fff', fontVariantNumeric: 'tabular-nums' }}>
                {fmt(shop)}
              </span>
            </div>
          )}
        </div>

        {/* Alt bilgi */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 4, borderTop: '1px solid rgba(255,255,255,0.08)' }}>
          <span style={{ fontSize: 9, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'rgba(255,255,255,0.3)' }}>
            erhanflowers.com
          </span>
          {variant.currentModelCode && (
            <span style={{ fontSize: 9, color: 'rgba(255,255,255,0.25)' }}>
              {variant.currentModelCode}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

export default function UrunKartiPage() {
  const [variants, setVariants] = useState<Variant[]>([])
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(false)
  const [selected, setSelected] = useState<Variant | null>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const load = useCallback(async (q: string) => {
    setLoading(true)
    try {
      const data = await api<Variant[]>(`/product-center/variants${q ? `?search=${encodeURIComponent(q)}` : ''}`)
      setVariants(data || [])
      if (!selected && data?.length) setSelected(data[0])
    } finally {
      setLoading(false)
    }
  }, [selected])

  useEffect(() => {
    load('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function handleSearch(val: string) {
    setSearch(val)
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => load(val), 400)
  }

  const [downloading, setDownloading] = useState(false)
  const [linksOpen, setLinksOpen] = useState(false)

  async function handleDownload() {
    if (!cardRef.current || !selected) return
    setDownloading(true)
    try {
      // @ts-ignore
      const html2canvas = (await import('https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js' as any)).default ?? (window as any).html2canvas
      const canvas = await html2canvas(cardRef.current, { useCORS: true, scale: 2, backgroundColor: null })
      const link = document.createElement('a')
      link.download = `${selected.currentModelCode || selected.barcode || 'urun-karti'}.png`
      link.href = canvas.toDataURL('image/png')
      link.click()
    } catch {
      // Fallback: ekran görüntüsü yönlendirmesi
      alert('İndirme için ekran görüntüsü alın (Android: Güç + Ses kısma).')
    } finally {
      setDownloading(false)
    }
  }

  const siteSlug = selected?.currentModelCode?.toLowerCase().replace(/[^a-z0-9]+/g, '-') ?? ''
  const siteUrl = selected ? `https://www.erhanflowers.com/urun/${siteSlug}` : ''

  return (
    <AdminShell>
      <div className="p-6 max-w-7xl mx-auto">
        <div className="mb-6">
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Ürün Fiyat Kartı</h1>
          <p className="text-sm text-gray-500 mt-1">Trendyol, Site ve Dükkan fiyatlarını gösteren ürün kartları</p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          {/* Sol: Ürün listesi */}
          <div>
            <div className="mb-3">
              <input
                type="text"
                value={search}
                onChange={e => handleSearch(e.target.value)}
                placeholder="Ürün adı veya barkod ara..."
                className="w-full px-4 py-2.5 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-green-500"
              />
            </div>
            {loading && <div className="text-sm text-gray-400 py-2">Yükleniyor...</div>}
            <div className="space-y-1 max-h-[600px] overflow-y-auto pr-1">
              {variants.slice(0, 200).map(v => {
                const trendyol = Number(v.trendyolSalePrice ?? v.productCostDraft?.marketplaceSalePrice ?? 0)
                const img = v.images?.[0] ? imageUrl(v.images[0]) : null
                return (
                  <button
                    key={v.id}
                    onClick={() => setSelected(v)}
                    className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-left transition-colors ${
                      selected?.id === v.id
                        ? 'bg-green-100 dark:bg-green-900/40 border border-green-400'
                        : 'hover:bg-gray-100 dark:hover:bg-gray-800 border border-transparent'
                    }`}
                  >
                    {img ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={img} alt="" className="w-10 h-10 rounded-md object-cover shrink-0" />
                    ) : (
                      <div className="w-10 h-10 rounded-md bg-gray-200 dark:bg-gray-700 flex items-center justify-center text-lg shrink-0">🌿</div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-gray-900 dark:text-white truncate">{v.productName}</div>
                      <div className="text-xs text-gray-500">
                        {trendyol > 0 ? `₺${Math.round(trendyol).toLocaleString('tr-TR')} Trendyol` : 'Fiyat yok'}
                        {v.currentModelCode && ` · ${v.currentModelCode}`}
                      </div>
                    </div>
                  </button>
                )
              })}
              {variants.length === 0 && !loading && (
                <div className="text-sm text-gray-400 py-4 text-center">Ürün bulunamadı</div>
              )}
            </div>
            {variants.length > 200 && (
              <div className="text-xs text-gray-400 mt-2 text-center">İlk 200 ürün gösteriliyor — daha fazlası için ara</div>
            )}
          </div>

          {/* Sağ: Kart önizleme */}
          <div className="flex flex-col items-center gap-4">
            {selected ? (
              <>
                <div ref={cardRef}>
                  <ProductCard variant={selected} />
                </div>

                {/* İndir butonu */}
                <button
                  onClick={handleDownload}
                  disabled={downloading}
                  className="mt-1 w-[320px] py-2.5 rounded-lg bg-green-600 hover:bg-green-700 disabled:opacity-60 text-white text-sm font-semibold transition-colors flex items-center justify-center gap-2"
                >
                  {downloading ? (
                    <span className="animate-spin text-base">↻</span>
                  ) : (
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                  )}
                  {downloading ? 'İndiriliyor...' : 'İndir'}
                </button>

                {/* Açılır bağlantılar */}
                <div className="w-[320px] rounded-xl border border-gray-200 dark:border-gray-700 overflow-hidden">
                  <button
                    onClick={() => setLinksOpen(o => !o)}
                    className="w-full flex items-center justify-between px-4 py-3 bg-gray-50 dark:bg-gray-800 text-sm font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                  >
                    <span>Bağlantılar & Konum</span>
                    <svg className={`w-4 h-4 transition-transform ${linksOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
                  </button>

                  {linksOpen && (
                    <div className="divide-y divide-gray-100 dark:divide-gray-700">
                      {/* Trendyol */}
                      <a
                        href={selected.trendyolProductUrl || `https://www.trendyol.com/sr?q=${encodeURIComponent(selected.productName)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-3 px-4 py-3 hover:bg-orange-50 dark:hover:bg-orange-900/20 transition-colors"
                      >
                        <span className="w-7 h-7 rounded-full bg-orange-100 flex items-center justify-center text-xs font-bold text-orange-600">T</span>
                        <div>
                          <div className="text-sm font-medium text-gray-800 dark:text-gray-100">Trendyol&apos;da Gör</div>
                          <div className="text-xs text-gray-400">{selected.trendyolProductUrl ? 'Ürün sayfasına git' : 'Ürün araması'}</div>
                        </div>
                        <svg className="w-3.5 h-3.5 ml-auto text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" /></svg>
                      </a>

                      {/* Site */}
                      <a
                        href={siteUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-3 px-4 py-3 hover:bg-green-50 dark:hover:bg-green-900/20 transition-colors"
                      >
                        <span className="w-7 h-7 rounded-full bg-green-100 flex items-center justify-center text-xs font-bold text-green-700">E</span>
                        <div>
                          <div className="text-sm font-medium text-gray-800 dark:text-gray-100">Sitede Gör</div>
                          <div className="text-xs text-gray-400">erhanflowers.com</div>
                        </div>
                        <svg className="w-3.5 h-3.5 ml-auto text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" /></svg>
                      </a>

                      {/* Dükkan konumu */}
                      <a
                        href="https://maps.google.com/?q=Erhan+Flowers+Sar%C4%B1lar+Cumhuriyet+Caddesi+Manavgat+Antalya"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-3 px-4 py-3 hover:bg-blue-50 dark:hover:bg-blue-900/20 transition-colors"
                      >
                        <span className="w-7 h-7 rounded-full bg-blue-100 flex items-center justify-center text-base">📍</span>
                        <div>
                          <div className="text-sm font-medium text-gray-800 dark:text-gray-100">Dükkan Konumu</div>
                          <div className="text-xs text-gray-400">Google Maps&apos;te aç</div>
                        </div>
                        <svg className="w-3.5 h-3.5 ml-auto text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" /></svg>
                      </a>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="text-gray-400 text-sm py-12">Soldan ürün seçin</div>
            )}
          </div>
        </div>
      </div>
    </AdminShell>
  )
}
