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

const MAPS_URL = 'https://maps.google.com/?q=Erhan+Flowers+Sar%C4%B1lar+Cumhuriyet+Caddesi+Manavgat+Antalya'

function PriceRow({
  href, color, dot, label, price,
}: {
  href: string; color: string; dot: string; label: string; price: number
}) {
  return (
    <a
      href={href && href !== '#' ? href : undefined}
      target="_blank"
      rel="noopener noreferrer"
      style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        padding: '8px 12px', borderRadius: 8,
        background: color, border: `1px solid ${dot}22`,
        textDecoration: 'none', cursor: 'pointer',
      }}
    >
      <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase' as const, color: dot }}>
        <span style={{ width: 6, height: 6, borderRadius: '50%', background: dot, display: 'inline-block' }} />
        {label}
      </span>
      <span style={{ fontSize: 16, fontWeight: 700, color: '#fff', fontVariantNumeric: 'tabular-nums' as const }}>
        {fmt(price)}
      </span>
    </a>
  )
}

function ProductCard({ variant, trendyolUrl, siteUrl }: { variant: Variant; trendyolUrl: string; siteUrl: string }) {
  const trendyol = Number(variant.trendyolSalePrice ?? variant.productCostDraft?.marketplaceSalePrice ?? 0)
  const site = trendyol > 0 ? Math.round(trendyol * 0.75) : 0
  // Dükkan: maliyet reçetesi → elle girilen → siteden %10 indirim (kargo yok)
  const shopExplicit = Number(variant.productCostDraft?.salePrice || variant.product?.shopPrice || 0)
  const shop = shopExplicit > 0 ? shopExplicit : (site > 0 ? Math.round(site * 0.9) : 0)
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
        <div style={{ fontSize: 15, fontWeight: 600, color: '#fff', lineHeight: 1.35, minHeight: 42 }}>
          {variant.productName}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {trendyol > 0 && (
            <PriceRow
              href={trendyolUrl}
              color="rgba(242,122,26,0.12)"
              dot="#f5a855"
              label="Trendyol"
              price={trendyol}
            />
          )}
          {site > 0 && (
            <PriceRow
              href={siteUrl}
              color="rgba(74,140,92,0.15)"
              dot="#7ec893"
              label="Site"
              price={site}
            />
          )}
          {shop > 0 && (
            <PriceRow
              href={MAPS_URL}
              color="rgba(255,255,255,0.05)"
              dot="#aaa"
              label="Dükkan"
              price={shop}
            />
          )}
        </div>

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
  const [downloading, setDownloading] = useState(false)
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

  async function handleDownload() {
    if (!cardRef.current || !selected) return
    setDownloading(true)
    try {
      const { default: html2canvas } = await import('html2canvas')
      const canvas = await html2canvas(cardRef.current, { useCORS: true, scale: 2, backgroundColor: '#0d1f14' })
      const link = document.createElement('a')
      link.download = `${selected.currentModelCode || selected.barcode || 'urun-karti'}.png`
      link.href = canvas.toDataURL('image/png')
      link.click()
    } catch {
      alert('İndirme için ekran görüntüsü alın (Android: Güç + Ses kısma).')
    } finally {
      setDownloading(false)
    }
  }

  const siteSlug = selected?.currentModelCode?.toLowerCase().replace(/[^a-z0-9]+/g, '-') ?? ''
  const siteUrl = selected ? `https://www.erhanflowers.com/urun/${siteSlug}` : '#'
  const trendyolUrl = selected?.trendyolProductUrl || (selected ? `https://www.trendyol.com/sr?q=${encodeURIComponent(selected.productName)}` : '#')

  return (
    <AdminShell>
      <div className="p-6 max-w-7xl mx-auto">
        <div className="mb-6">
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Ürün Fiyat Kartı</h1>
          <p className="text-sm text-gray-500 mt-1">Fiyat satırına tıklayınca ilgili platforma gider</p>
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
                  <ProductCard variant={selected} trendyolUrl={trendyolUrl} siteUrl={siteUrl} />
                </div>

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
                <p className="text-xs text-gray-400 text-center max-w-xs">
                  Trendyol • Site • Dükkan satırlarına tıkla → ilgili sayfaya gider
                </p>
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
