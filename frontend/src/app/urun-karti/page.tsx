'use client'

import { useEffect, useState, useRef, useCallback } from 'react'
import { AdminShell } from '@/components/AdminShell'
import { api, apiBaseUrl, getStoredToken } from '@/lib/api'
import { buildPlatformTexts, HOOKS, PLATFORMS, type Platform, type PlatformText } from './caption'
import { loadReelAssets, recordReel } from './reel'
import { downloadBlob, renderShareImage, shareImage, type ShareFormat } from './share-image'

type Variant = {
  id: number
  productName: string
  barcode: string
  currentModelCode?: string
  trendyolSalePrice?: string
  trendyolProductUrl?: string
  productDescription?: string | null
  catalogCategory?: string | null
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

// Kart fiyatları. Site = Trendyol −%25 (sitenin kuralı).
// Dükkan kargosuz olduğu için siteden pahalı olamaz: kayıtlı dükkan fiyatı (reçete / ürün) siteden
// düşükse o kullanılır, yoksa ya da siteden yüksekse site −%10.
function cardPrices(v: Variant) {
  const trendyol = Number(v.trendyolSalePrice ?? v.productCostDraft?.marketplaceSalePrice ?? 0)
  const site = trendyol > 0 ? Math.round(trendyol * 0.75) : 0
  const shopExplicit = Number(v.productCostDraft?.salePrice || v.product?.shopPrice || 0)
  const shopFromSite = site > 0 ? Math.round(site * 0.9) : 0
  let shop = shopExplicit > 0 ? Math.round(shopExplicit) : shopFromSite
  if (site > 0 && shop >= site) shop = shopFromSite
  return { trendyol, site, shop }
}

// Sitenin ürün adresi: /urun/<ad>-<model kodu> (backend public-catalog productSlug ile aynı kural)
function slugify(value: string) {
  return value
    .toLocaleLowerCase('tr-TR')
    .replace(/ç/g, 'c').replace(/ğ/g, 'g').replace(/ı/g, 'i')
    .replace(/ö/g, 'o').replace(/ş/g, 's').replace(/ü/g, 'u')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function siteProductUrl(v: Variant) {
  const code = v.currentModelCode || v.barcode
  if (!code) return 'https://www.erhanflowers.com/urunler?q=' + encodeURIComponent(v.productName)
  return `https://www.erhanflowers.com/urun/${slugify(v.productName)}-${slugify(code)}`
}

function ProductCard({ variant, trendyolUrl, siteUrl }: { variant: Variant; trendyolUrl: string; siteUrl: string }) {
  const { trendyol, site, shop } = cardPrices(variant)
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
  const [format, setFormat] = useState<ShareFormat>('story')
  const [preview, setPreview] = useState<{ url: string; blob: Blob } | null>(null)
  const [rendering, setRendering] = useState(false)
  const [shareHint, setShareHint] = useState('')
  const [hookIndex, setHookIndex] = useState(0)
  const [platform, setPlatform] = useState<Platform>('instagram')
  const [texts, setTexts] = useState<Partial<Record<Platform, PlatformText>>>({})
  const caption = texts[platform]?.body ?? ''
  const platformInfo = PLATFORMS.find((p) => p.key === platform)!
  const [captionHint, setCaptionHint] = useState('')
  const [reel, setReel] = useState<{ url: string; blob: Blob; ext: string; forId: number } | null>(null)
  const [reelProgress, setReelProgress] = useState<number | null>(null)
  const [reelHint, setReelHint] = useState('')
  const [yt, setYt] = useState<{ connected: boolean; channelTitle: string | null; channelUrl: string | null } | null>(null)
  const [ytPrivacy, setYtPrivacy] = useState<'public' | 'unlisted' | 'private'>('public')
  const [ytBusy, setYtBusy] = useState(false)
  const [ytResult, setYtResult] = useState<{ ok: boolean; text: string; url?: string } | null>(null)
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
    api<{ connected: boolean; channelTitle: string | null; channelUrl: string | null }>('/integrations/youtube/status').then(setYt).catch(() => setYt(null))
    if (typeof window !== 'undefined') {
      const q = new URLSearchParams(window.location.search).get('youtube')
      if (q === 'connected') setYtResult({ ok: true, text: 'YouTube kanalı bağlandı.' })
      if (q === 'error') setYtResult({ ok: false, text: 'YouTube bağlanamadı. Tekrar deneyin.' })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function handleSearch(val: string) {
    setSearch(val)
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => load(val), 400)
  }

  // Seçili ürün / biçim değişince paylaşım görselini yeniden çiz
  useEffect(() => {
    if (!selected) return
    let cancelled = false
    setRendering(true)
    setShareHint('')
    const { trendyol, site, shop } = cardPrices(selected)
    renderShareImage({
      productName: selected.productName,
      modelCode: selected.currentModelCode,
      image: selected.images?.[0] ?? null,
      trendyol, site, shop,
    }, format)
      .then((blob) => {
        if (cancelled) return
        setPreview((old) => {
          if (old) URL.revokeObjectURL(old.url)
          return { url: URL.createObjectURL(blob), blob }
        })
      })
      .catch(() => { if (!cancelled) setShareHint('Görsel oluşturulamadı.') })
      .finally(() => { if (!cancelled) setRendering(false) })
    return () => { cancelled = true }
  }, [selected, format])

  const fileName = `${selected?.currentModelCode || selected?.barcode || 'urun-karti'}-${format === 'story' ? 'durum' : 'gonderi'}.png`

  async function handleShare() {
    if (!preview) return
    const link = siteUrl !== '#' ? siteUrl : undefined
    // Instagram Hikâye'de tıklanan şey "Bağlantı" çıkartmasıdır; link panoya kopyalanır, çıkartmaya yapıştırılır
    let copied = false
    if (link) {
      try { navigator.clipboard?.writeText(link).catch(() => undefined); copied = !!navigator.clipboard } catch { /* pano yok */ }
    }
    if (copied) setShareHint('Ürün linki kopyalandı. Instagram Hikâye: Çıkartma → Bağlantı → Yapıştır. WhatsApp Durum: açıklamada link hazır.')
    try {
      const shared = await shareImage(preview.blob, fileName, link)
      if (!shared) {
        downloadBlob(preview.blob, fileName)
        setShareHint('Bu cihaz doğrudan paylaşımı desteklemiyor; görsel indirildi. Telefondan açarsanız Instagram / WhatsApp seçilebilir.')
      }
    } catch {
      setShareHint('Paylaşım açılamadı, "İndir" ile kaydedip galeriden paylaşabilirsiniz.')
    }
  }

  const siteUrl = selected ? siteProductUrl(selected) : '#'

  // Hazır açıklama (kanca + açıklama + fiyat + link + hashtag); ürün/kanca değişince yeniden yazılır, elle düzenlenebilir
  useEffect(() => {
    if (!selected) return
    const { trendyol, site, shop } = cardPrices(selected)
    setTexts(buildPlatformTexts({
      hookIndex,
      productName: selected.productName,
      description: selected.productDescription,
      category: selected.catalogCategory ?? selected.product?.catalogCategory,
      trendyol, site, shop,
      siteUrl: site > 0 ? siteProductUrl(selected) : undefined,
    }))
    setCaptionHint('')
  }, [selected, hookIndex])

  async function makeReel() {
    if (!selected || reelProgress !== null) return
    const { trendyol, site, shop } = cardPrices(selected)
    setReelHint('')
    setReelProgress(0)
    try {
      const assets = await loadReelAssets({
        productName: selected.productName,
        images: selected.images ?? [],
        trendyol, site, shop,
      })
      const recorded = await recordReel(assets, (p) => setReelProgress(p * 0.85))
      // Tarayıcı kaydı parçalı MP4/WebM → Instagram yarıda kesiyor; sunucuda standart MP4'e çevrilir
      setReelProgress(0.9)
      let out: { blob: Blob; ext: 'mp4' | 'webm' } = recorded
      try {
        const form = new FormData()
        form.append('file', recorded.blob, `reel.${recorded.ext}`)
        const token = getStoredToken()
        const res = await fetch(`${apiBaseUrl}/product-center/reel-normalize`, {
          method: 'POST',
          body: form,
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
          credentials: 'include',
        })
        if (!res.ok) throw new Error('normalize')
        out = { blob: await res.blob(), ext: 'mp4' }
      } catch {
        setReelHint('Video sunucuda Instagram formatına çevrilemedi; ham kayıt kullanılıyor (Instagram\'da kesilebilir).')
      }
      setReel((old) => {
        if (old) URL.revokeObjectURL(old.url)
        return { url: URL.createObjectURL(out.blob), blob: out.blob, ext: out.ext, forId: selected.id }
      })
    } catch (e) {
      setReelHint((e as Error)?.message || 'Video oluşturulamadı.')
    } finally {
      setReelProgress(null)
    }
  }

  async function uploadYoutube() {
    if (!reel || !selected || ytBusy) return
    const yText = texts.youtube
    setYtBusy(true)
    setYtResult(null)
    try {
      const form = new FormData()
      form.append('file', reel.blob, `${selected.currentModelCode || selected.barcode || 'urun'}.${reel.ext}`)
      form.append('title', yText?.title ?? selected.productName)
      form.append('description', yText?.body ?? '')
      form.append('tags', (yText?.body.match(/#[\p{L}\p{N}_]+/gu) ?? []).join(' '))
      form.append('privacy', ytPrivacy)
      const out = await api<{ url: string; privacy: string }>('/integrations/youtube/upload', { method: 'POST', body: form })
      setYtResult({
        ok: true,
        url: out.url,
        text: out.privacy === 'public'
          ? 'YouTube Shorts\'a yüklendi.'
          : `YouTube'a yüklendi (${out.privacy === 'unlisted' ? 'liste dışı' : 'özel'}).`,
      })
    } catch (e) {
      setYtResult({ ok: false, text: (e as Error)?.message || 'YouTube\'a yüklenemedi.' })
    } finally {
      setYtBusy(false)
    }
  }

  async function shareReel() {
    if (!reel || !selected) return
    const name = `${selected.currentModelCode || selected.barcode || 'urun'}-reels.${reel.ext}`
    try {
      if (caption) navigator.clipboard?.writeText(caption).catch(() => undefined)
      const shared = await shareImage(reel.blob, name)
      if (!shared) {
        downloadBlob(reel.blob, name)
        setReelHint('Video indirildi. Aşağıdan platformu seçip yükleme sayfasını açın, metinleri kopyalayıp yapıştırın.')
      } else if (caption) {
        setReelHint(`${platformInfo.label} açıklaması kopyalandı — yüklerken açıklamaya yapıştırın. Müziği uygulamada ekleyin.`)
      }
    } catch {
      setReelHint('Paylaşım açılamadı; "Videoyu İndir" ile kaydedip paylaşın.')
    }
  }

  function editText(field: 'title' | 'body', value: string) {
    setTexts((curr) => ({ ...curr, [platform]: { ...(curr[platform] ?? { body: '' }), [field]: value } }))
  }

  async function copyText(value: string | undefined, what: string) {
    if (!value) return
    try {
      await navigator.clipboard.writeText(value)
      setCaptionHint(`${what} kopyalandı — ${platformInfo.label}'da ilgili alana yapıştırın.`)
    } catch {
      setCaptionHint('Kopyalanamadı; kutudaki metni seçip kopyalayın.')
    }
  }
  const trendyolUrl = selected?.trendyolProductUrl || (selected ? `https://www.trendyol.com/sr?q=${encodeURIComponent(selected.productName)}` : '#')

  return (
    <AdminShell>
      <div className="p-6 max-w-7xl mx-auto">
        <div className="mb-6">
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Ürün Fiyat Kartı</h1>
          <p className="text-sm text-gray-500 mt-1">Instagram / WhatsApp durumunda paylaşmak için hazır görsel</p>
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
                <div className="flex w-[320px] rounded-lg border border-gray-300 dark:border-gray-600 p-1 text-xs font-semibold">
                  {([['story', 'Durum / Hikâye (9:16)'], ['post', 'Gönderi (kare)']] as const).map(([key, label]) => (
                    <button
                      key={key}
                      onClick={() => setFormat(key)}
                      className={`flex-1 rounded-md py-2 ${format === key ? 'bg-green-600 text-white' : 'text-gray-600 dark:text-gray-300'}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div
                  className="relative w-[320px] overflow-hidden rounded-2xl bg-[#0d1f14] shadow-xl"
                  style={{ aspectRatio: format === 'story' ? '9 / 16' : '1 / 1' }}
                >
                  {preview && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={preview.url} alt="Paylaşım görseli" className="h-full w-full object-contain" />
                  )}
                  {rendering && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/30 text-sm text-white">Görsel hazırlanıyor…</div>
                  )}
                </div>

                <button
                  onClick={handleShare}
                  disabled={!preview || rendering}
                  className="w-[320px] py-3 rounded-lg bg-gradient-to-r from-[#f58529] via-[#dd2a7b] to-[#25D366] disabled:opacity-60 text-white text-sm font-bold"
                >
                  Paylaş — Instagram / WhatsApp Durum
                </button>

                <button
                  onClick={() => {
                    navigator.clipboard?.writeText(siteUrl)
                      .then(() => setShareHint('Ürün linki kopyalandı: ' + siteUrl))
                      .catch(() => setShareHint(siteUrl))
                  }}
                  className="w-[320px] py-2 rounded-lg border border-gray-300 dark:border-gray-600 text-sm font-semibold text-gray-700 dark:text-gray-200"
                >
                  Ürün Linkini Kopyala
                </button>

                <div className="flex gap-2 w-[320px]">
                  <button
                    onClick={() => preview && downloadBlob(preview.blob, fileName)}
                    disabled={!preview || rendering}
                    className="flex-1 py-2.5 rounded-lg bg-green-600 hover:bg-green-700 disabled:opacity-60 text-white text-sm font-semibold transition-colors flex items-center justify-center gap-2"
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                    Görseli İndir
                  </button>
                  <a
                    href={(() => {
                      const { trendyol, site, shop } = cardPrices(selected)
                      // Mesaj = sadece sitenin ürün linki. WhatsApp bu linkten önizleme kartı yapar
                      // (ürün resmi + ad + fiyat), resmin altında link görünür, dokununca satış sayfası açılır.
                      const lines = cardPrices(selected).site > 0 ? siteUrl : selected.productName
                      return `https://wa.me/?text=${encodeURIComponent(lines)}`
                    })()}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex-1 py-2.5 rounded-lg bg-[#25D366] hover:bg-[#1ebe5d] text-white text-sm font-semibold transition-colors flex items-center justify-center gap-2"
                  >
                    <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
                    WhatsApp Link
                  </a>
                </div>
                {shareHint && <p className="text-xs text-green-700 dark:text-green-400 text-center max-w-xs">{shareHint}</p>}
                <p className="text-xs text-gray-400 text-center max-w-xs">
                  Telefonda &quot;Paylaş&quot; → Instagram (Hikâye) veya WhatsApp (Durum). Hikâyede tıklanabilir olması için: Çıkartma → Bağlantı → Yapıştır (link otomatik kopyalanır).
                </p>

                <div className="w-[320px] mt-2 rounded-lg border border-gray-200 dark:border-gray-700 p-3">
                  <div className="text-sm font-bold text-gray-900 dark:text-white">Video (Reels · TikTok · Shorts · Pinterest, 10 sn)</div>
                  <p className="mt-1 text-xs text-gray-500">Ürün fotoğrafları yakınlaşarak döner, fiyatlar sırayla gelir, sonda site linki. Aynı video tüm platformlara uyar; müziği uygulamada ekleyin.</p>
                  {reel && reel.forId === selected.id && (
                    <video src={reel.url} controls playsInline loop className="mt-2 w-full rounded-lg bg-black" style={{ aspectRatio: '9 / 16' }} />
                  )}
                  <button
                    onClick={makeReel}
                    disabled={reelProgress !== null}
                    className="mt-2 w-full py-2.5 rounded-lg bg-gray-900 hover:bg-black disabled:opacity-70 text-white text-sm font-semibold"
                  >
                    {reelProgress !== null ? (reelProgress >= 0.9 ? 'Instagram formatına çevriliyor…' : `Video hazırlanıyor… %${Math.round(reelProgress * 100)}`) : (reel && reel.forId === selected.id ? 'Videoyu Yeniden Oluştur' : 'Video Oluştur')}
                  </button>
                  {reel && reel.forId === selected.id && (
                    <div className="mt-2 flex gap-2">
                      <button onClick={shareReel} className="flex-1 py-2.5 rounded-lg bg-gradient-to-r from-[#f58529] to-[#dd2a7b] text-white text-sm font-semibold">Paylaş ({platformInfo.label})</button>
                      <button
                        onClick={() => downloadBlob(reel.blob, `${selected.currentModelCode || selected.barcode || 'urun'}-reels.${reel.ext}`)}
                        className="flex-1 py-2.5 rounded-lg bg-green-600 hover:bg-green-700 text-white text-sm font-semibold"
                      >
                        Videoyu İndir
                      </button>
                    </div>
                  )}
                  {reelProgress !== null && <p className="mt-1 text-xs text-gray-500">Kayıt gerçek zamanlı yapılır; bu sekmede kalın.</p>}
                  {reelHint && <p className="mt-1 text-xs text-amber-600">{reelHint}</p>}

                  <div className="mt-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-bold text-red-700 dark:text-red-300">YouTube Shorts — otomatik yükleme</div>
                      {yt?.connected && yt.channelUrl && (
                        <a href={yt.channelUrl} target="_blank" rel="noopener noreferrer" className="truncate text-[11px] text-red-700 dark:text-red-300 hover:underline">{yt.channelTitle || 'Kanal'}</a>
                      )}
                    </div>
                    {!yt?.connected ? (
                      <a
                        href={`${apiBaseUrl}/integrations/gmail/auth?purpose=youtube`}
                        className="mt-2 block w-full rounded-lg bg-red-600 hover:bg-red-700 py-2 text-center text-sm font-semibold text-white"
                      >
                        YouTube kanalını bağla
                      </a>
                    ) : (
                      <>
                        <div className="mt-2 flex gap-2">
                          <select
                            value={ytPrivacy}
                            onChange={(e) => setYtPrivacy(e.target.value as 'public' | 'unlisted' | 'private')}
                            className="rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-2 text-xs text-gray-900 dark:text-gray-100"
                          >
                            <option value="public">Herkese açık</option>
                            <option value="unlisted">Liste dışı</option>
                            <option value="private">Özel</option>
                          </select>
                          <button
                            onClick={uploadYoutube}
                            disabled={!reel || reel.forId !== selected.id || ytBusy}
                            className="flex-1 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 py-2 text-sm font-semibold text-white"
                          >
                            {ytBusy ? 'Yükleniyor…' : 'YouTube\'a Yükle'}
                          </button>
                        </div>
                        {(!reel || reel.forId !== selected.id) && <p className="mt-1 text-[11px] text-gray-500">Önce &quot;Video Oluştur&quot;a basın. Başlık ve açıklama YouTube sekmesindeki metinden alınır.</p>}
                      </>
                    )}
                    {ytResult && (
                      <p className={`mt-1 text-xs ${ytResult.ok ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-300'}`}>
                        {ytResult.text}{' '}
                        {ytResult.url && <a href={ytResult.url} target="_blank" rel="noopener noreferrer" className="font-semibold underline">Videoyu aç</a>}
                      </p>
                    )}
                  </div>
                </div>

                <div className="w-[320px] mt-2 rounded-lg border border-gray-200 dark:border-gray-700 p-3">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <div className="text-sm font-bold text-gray-900 dark:text-white">Paylaşım metni</div>
                    <button
                      onClick={() => setHookIndex((i) => (i + 1) % HOOKS.length)}
                      className="text-xs font-semibold text-green-700 dark:text-green-400 hover:underline"
                    >
                      Başka kanca ↻
                    </button>
                  </div>
                  <div className="mb-2 grid grid-cols-4 gap-1 rounded-lg bg-gray-100 dark:bg-gray-800 p-1 text-[11px] font-semibold">
                    {PLATFORMS.map((p) => (
                      <button
                        key={p.key}
                        onClick={() => { setPlatform(p.key); setCaptionHint('') }}
                        className={`rounded-md py-1.5 ${platform === p.key ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow' : 'text-gray-500'}`}
                      >
                        {p.key === 'youtube' ? 'YouTube' : p.label}
                      </button>
                    ))}
                  </div>
                  <p className="mb-2 text-xs text-gray-500">{platformInfo.tip}</p>
                  {texts[platform]?.title !== undefined && (
                    <div className="mb-2">
                      <div className="flex items-center justify-between text-xs font-semibold text-gray-600 dark:text-gray-300">
                        <span>Başlık</span>
                        <button onClick={() => copyText(texts[platform]?.title, 'Başlık')} className="text-green-700 dark:text-green-400 hover:underline">Kopyala</button>
                      </div>
                      <input
                        value={texts[platform]?.title ?? ''}
                        onChange={(e) => editText('title', e.target.value)}
                        className="mt-1 w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 p-2 text-xs text-gray-900 dark:text-gray-100"
                      />
                    </div>
                  )}
                  <div className="flex items-center justify-between text-xs font-semibold text-gray-600 dark:text-gray-300">
                    <span>Açıklama</span>
                    <button onClick={() => copyText(caption, 'Açıklama')} className="text-green-700 dark:text-green-400 hover:underline">Kopyala</button>
                  </div>
                  <textarea
                    value={caption}
                    onChange={(e) => editText('body', e.target.value)}
                    rows={platform === 'pinterest' ? 6 : 11}
                    className="mt-1 w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 p-2 text-xs leading-relaxed text-gray-900 dark:text-gray-100"
                  />
                  {platform === 'pinterest' && texts.pinterest?.link && (
                    <div className="mt-1">
                      <div className="flex items-center justify-between text-xs font-semibold text-gray-600 dark:text-gray-300">
                        <span>Bağlantı (tıklanabilir)</span>
                        <button onClick={() => copyText(texts.pinterest?.link, 'Bağlantı')} className="text-green-700 dark:text-green-400 hover:underline">Kopyala</button>
                      </div>
                      <div className="mt-1 truncate rounded-md bg-gray-100 dark:bg-gray-800 p-2 text-xs text-gray-700 dark:text-gray-300">{texts.pinterest.link}</div>
                    </div>
                  )}
                  <div className="mt-2 flex gap-2">
                    <button
                      onClick={() => copyText(caption, 'Açıklama')}
                      className="flex-1 py-2.5 rounded-lg bg-[#dd2a7b] hover:bg-[#c41f6c] text-white text-sm font-semibold"
                    >
                      Açıklamayı Kopyala
                    </button>
                    <a
                      href={platformInfo.uploadUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex-1 py-2.5 rounded-lg bg-gray-900 hover:bg-black text-white text-center text-sm font-semibold"
                    >
                      {platformInfo.uploadLabel} ↗
                    </a>
                  </div>
                  {captionHint && <p className="mt-1 text-xs text-green-700 dark:text-green-400">{captionHint}</p>}
                </div>

                <div className="mt-4 text-xs font-semibold text-gray-500">Linkli kart (tıklanınca ilgili sayfaya gider)</div>
                <ProductCard variant={selected} trendyolUrl={trendyolUrl} siteUrl={siteUrl} />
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
