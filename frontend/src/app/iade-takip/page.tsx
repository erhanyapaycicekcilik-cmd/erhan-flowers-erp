'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Camera, Download, ExternalLink, FileText, MessageCircle, RefreshCw, Search, Settings, Trash2, Upload, Video } from 'lucide-react'
import { AdminShell } from '@/components/AdminShell'
import { OrdersTabs } from '@/components/OrdersTabs'
import { api, apiBaseUrl, apiFileUrl, getStoredToken } from '@/lib/api'

/**
 * İade Takip — iade gelen siparişi bul, hangi platformdan geldiğini gör, iade paketinin açılış videosunu
 * kaydet (telefonda doğrudan kamerayla), iade reddi için platforma yüklemek üzere indir.
 */

type ReturnVideo = { id: number; filename: string; originalName: string | null; mimeType: string | null; sizeByte: number | null; note: string | null; createdAt: string }
type Item = { id: number; productName: string; quantity: string; unitPrice: string; barcode: string | null; sku: string | null; productImageUrl: string | null; stockCard?: { imagePath: string | null } | null }
type DamageReport = {
  reportNo: string; type: string; typeLabel: string; cargoCompany: string; description: string; receivedAt: string; file: string; createdAt: string
  whatsapp?: { ok: boolean; message: string; at: string; to: string }
  email?: { ok: boolean; message: string; at: string }
  videoIds?: number[]
}
type ReturnOrder = {
  id: number
  platform: string
  orderNumber: string
  externalOrderId: string
  status: string
  customerName: string | null
  totalAmount: string
  orderDate: string | null
  updatedAt: string
  cargoTrackingNumber: string | null
  cargoProvider: string | null
  returnNote: string | null
  returnStatus: string | null
  returnUpdatedAt: string | null
  claimId: string | null
  claimStatus: string | null
  claimReason: string | null
  claimDate: string | null
  damageReport: DamageReport | null
  items: Item[]
  returnVideos: ReturnVideo[]
}

const PROCESS: { key: string; label: string; color: string }[] = [
  { key: 'WAITING', label: 'İade geldi · inceleniyor', color: 'bg-amber-100 text-amber-800 border-amber-300' },
  { key: 'REJECT_REQUESTED', label: 'Red talebi gönderildi', color: 'bg-orange-100 text-orange-800 border-orange-300' },
  { key: 'REJECTED', label: 'İade reddedildi', color: 'bg-green-100 text-green-800 border-green-300' },
  { key: 'ACCEPTED', label: 'İade kabul edildi', color: 'bg-slate-100 text-slate-700 border-slate-300' },
  { key: 'CANCELLED', label: 'İptal edildi', color: 'bg-red-100 text-red-700 border-red-300' },
  { key: 'CLOSED', label: 'Kapandı', color: 'bg-slate-100 text-slate-500 border-slate-300' },
]
const processLabel = (k: string | null) => PROCESS.find((p) => p.key === k)

/** Satıcı panelleri — iade reddi / itiraz bu panellerden yapılır, video oraya yüklenir */
const PANEL: Record<string, { label: string; url: string }> = {
  TRENDYOL: { label: 'Trendyol Satıcı Paneli', url: 'https://partner.trendyol.com' },
  HEPSIBURADA: { label: 'Hepsiburada Satıcı Paneli', url: 'https://merchant.hepsiburada.com' },
  N11: { label: 'n11 Satıcı Ofisi', url: 'https://so.n11.com' },
}

function platformLabel(o: ReturnOrder) {
  const flora = String(o.externalOrderId ?? '').startsWith('FLORA_') || o.platform.includes('FLORA')
  const base = o.platform.replace('_FLORA', '')
  const name = base === 'TRENDYOL' ? 'Trendyol' : base === 'N11' ? 'n11' : base === 'HEPSIBURADA' ? 'Hepsiburada' : base === 'AMAZON' ? 'Amazon' : base
  return flora ? `${name} · Flora` : name
}
/** Üstteki platform sekmeleri — her biri ayrı ekran gibi */
const PLATFORM_TABS: { key: string; label: string; color: string; auto: boolean }[] = [
  { key: 'TRENDYOL', label: 'Trendyol', color: 'bg-orange-500 text-white', auto: true },
  { key: 'TRENDYOL_FLORA', label: 'Trendyol (Flora)', color: 'bg-pink-500 text-white', auto: true },
  { key: 'HEPSIBURADA', label: 'Hepsiburada', color: 'bg-orange-600 text-white', auto: true },
  { key: 'N11', label: 'n11', color: 'bg-purple-600 text-white', auto: false },
  { key: 'TRENDRUM', label: 'Trendrum', color: 'bg-teal-600 text-white', auto: false },
  { key: 'PAZARAMA', label: 'Pazarama', color: 'bg-blue-600 text-white', auto: false },
  { key: 'IDEFIX', label: 'İdefix', color: 'bg-yellow-500 text-white', auto: false },
  { key: 'OTHER', label: 'Diğer', color: 'bg-slate-600 text-white', auto: false },
]
type StatusTab = { key: string; label: string; hint: string; match: (o: ReturnOrder) => boolean }
const ALL_TAB: StatusTab = { key: 'ALL', label: 'Tüm İadeler', hint: 'Bu platformdaki tüm iade kayıtları (son 90 gün)', match: () => true }
const NO_CLAIM_TAB: StatusTab = {
  key: 'PLATFORM', label: 'İade Durumunda', hint: 'Platform iade talebi olmayanlar: teslim edilemeyip dönen kargolar, n11/Trendrum/Pazarama/İdefix iadeleri — paket gelince video çekin',
  match: (o) => !o.claimId,
}
const DAMAGE_TAB: StatusTab = { key: 'DAMAGE', label: 'Kargo İtirazı', hint: 'Hasar tutanağı düzenlenen (kırık / eksik gelen) paketler', match: (o) => !!o.damageReport }
const is = (...labels: string[]) => (o: ReturnOrder) => labels.includes(o.claimStatus ?? '')
/** Her platformun kendi panelindeki sıralama */
const TRENDYOL_TABS: StatusTab[] = [
  ALL_TAB,
  { key: 'CREATED', label: 'Talep Oluşturulan', hint: 'Müşteri iade talebi açtı, paket kargoyla geliyor', match: is('Talep Oluşturulan', 'Talep oluşturuldu') },
  { key: 'ARRIVED', label: 'Aksiyon Bekleyen', hint: 'Paket depoya ulaştı — açılış videosunu çekin, onaylayın ya da red talebi oluşturun', match: is('Aksiyon Bekleyen', 'Bize ulaştı') },
  { key: 'ACCEPTED', label: 'Onaylanan', hint: 'Onaylanan iadeler (son 90 gün)', match: is('Onaylanan') },
  { key: 'REJECTED', label: 'Reddedilen', hint: 'Reddedilen iadeler (son 90 gün)', match: is('Reddedilen') },
  { key: 'DISPUTE', label: 'İhtilaflı', hint: 'Red talebi Trendyol incelemesinde', match: is('İhtilaflı') },
  { key: 'ANALYSIS', label: 'Analiz', hint: 'Trendyol analizinde', match: is('Analiz') },
  { key: 'SUSPENDED', label: 'Askıda', hint: 'Askıdaki iadeler (kontrol)', match: is('Askıda') },
  DAMAGE_TAB,
  NO_CLAIM_TAB,
]
const HB_STATUS_TABS: StatusTab[] = [
  ALL_TAB,
  { key: 'CREATED', label: 'Ürün Bekleniyor', hint: 'Müşteri talep açtı, ürün kargoyla bize geliyor', match: is('Ürün bekleniyor', 'Talep oluşturuldu') },
  { key: 'ARRIVED', label: 'Yanıtlanacak', hint: 'Ürün geldi / onay bekliyor — videoyu çekin, HB panelinden kabul / red edin', match: is('Yanıtlanacak', 'Bize ulaştı') },
  { key: 'HB_WAIT', label: 'Hepsiburada Bekleniyor', hint: 'İtiraz / red talebi Hepsiburada incelemesinde', match: is('Hepsiburada bekleniyor') },
  { key: 'HB_DONE', label: 'Sonuçlandı', hint: 'Son 90 günde sonuçlanan talepler (kabul, red, para iadesi, iptal)', match: (o) => !!o.claimStatus?.startsWith('Sonuçlandı') },
  DAMAGE_TAB,
  NO_CLAIM_TAB,
]
const OTHER_TABS: StatusTab[] = [ALL_TAB, NO_CLAIM_TAB, DAMAGE_TAB]
const tabsFor = (platform: string) => (platform.startsWith('TRENDYOL') ? TRENDYOL_TABS : platform === 'HEPSIBURADA' ? HB_STATUS_TABS : OTHER_TABS)
/** Platform açılınca gösterilecek bölüm: aksiyon bekleyenler */
const defaultStatus = (platform: string) => (tabsFor(platform).some((t) => t.key === 'ARRIVED') ? 'ARRIVED' : 'PLATFORM')
const actionCount = (orders: ReturnOrder[], platform: string) => {
  const t = tabsFor(platform).find((x) => x.key === defaultStatus(platform))!
  return orders.filter((o) => platformKey(o) === platform && t.match(o) && (o.claimId || !o.returnStatus || o.returnStatus === 'WAITING')).length
}
const DAMAGE_OPTIONS: Array<{ key: string; label: string }> = [
  { key: 'KIRIK', label: '💥 Ürün kırık' }, { key: 'HASARLI', label: '📦 Ezik / hasarlı' }, { key: 'EKSIK', label: '➖ Eksik ürün / parça' },
  { key: 'YANLIS', label: '🔄 Yanlış ürün' }, { key: 'BOS', label: '🫙 Koli boş' }, { key: 'KOLI', label: '🧻 Koli yırtık / açılmış' },
]
const isFresh = (o: ReturnOrder) => !!o.claimDate && Date.now() - new Date(o.claimDate).getTime() < 3 * 86400000

function platformKey(o: ReturnOrder) {
  const flora = String(o.externalOrderId ?? '').startsWith('FLORA_') || o.platform.includes('FLORA')
  const base = o.platform.replace('_FLORA', '')
  if (base === 'TRENDYOL') return flora ? 'TRENDYOL_FLORA' : 'TRENDYOL'
  if (['HEPSIBURADA', 'N11', 'TRENDRUM', 'PAZARAMA', 'IDEFIX'].includes(base)) return base
  return 'OTHER'
}
const panelOf = (o: ReturnOrder) => PANEL[o.platform.replace('_FLORA', '')]
const fmtDate = (s: string | null) => (s ? new Date(s).toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—')
const fmtAmount = (s: string) => Number(s).toLocaleString('tr-TR', { style: 'currency', currency: 'TRY' })
const fmtSize = (b: number | null) => (b ? `${(b / 1024 / 1024).toFixed(1)} MB` : '')
const itemImage = (i: Item) => {
  const p = i.productImageUrl || i.stockCard?.imagePath || ''
  return p ? (p.startsWith('http') ? p : apiFileUrl(p)) : ''
}
function videoUrl(filename: string, download = false) {
  const t = getStoredToken()
  const qs = new URLSearchParams()
  if (t) qs.set('token', t)
  if (download) qs.set('download', '1')
  return `${apiBaseUrl}/returns/videos/${encodeURIComponent(filename)}/stream?${qs.toString()}`
}

export default function IadeTakipPage() {
  const [orders, setOrders] = useState<ReturnOrder[]>([])
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [searched, setSearched] = useState('')
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [noteEdit, setNoteEdit] = useState<Record<number, string>>({})
  const [videoNote, setVideoNote] = useState('')
  const [progress, setProgress] = useState<number | null>(null)
  const [msg, setMsg] = useState('')
  const [syncing, setSyncing] = useState(false)
  const [tab, setTab] = useState('TRENDYOL')
  const [statusTab, setStatusTab] = useState('ARRIVED')
  const [showWa, setShowWa] = useState(false)
  const cameraRef = useRef<HTMLInputElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const load = useCallback(async (q = '') => {
    setLoading(true)
    try {
      const data = await api<{ items: ReturnOrder[] }>(`/returns?limit=1000${q ? `&q=${encodeURIComponent(q)}` : ''}`)
      setOrders(data.items ?? [])
      setSearched(q)
      if (q && data.items?.length === 1) setSelectedId(data.items[0].id)
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Yüklenemedi')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
    // Ekran açılınca platformlardan yeni iadeleri arka planda çek (son 5 dk'da çekildiyse sunucu atlar), sonra listeyi yenile
    void api<{ skipped?: boolean }>('/returns/sync?days=30&auto=1', { method: 'POST' })
      .then((r) => { if (!r?.skipped) void load() })
      .catch(() => undefined)
  }, [load])

  // Platformlardan (Trendyol Erhan + Flora) iade taleplerini çek
  async function syncReturns() {
    setSyncing(true)
    setMsg('')
    try {
      const r = await api<{ results: Array<{ store: string; ok: boolean; claims: number; created: number; updated: number; message?: string }>; message?: string }>('/returns/sync?days=30', { method: 'POST' })
      const parts = (r.results ?? []).map((x) => (x.ok ? `${x.store}: ${x.claims} iade (${x.created} yeni)` : `${x.store}: hata (${(x.message ?? '').slice(0, 80)})`))
      setMsg(r.message ?? (parts.length ? parts.join(' · ') : 'Bağlı mağaza bulunamadı'))
      await load('')
      setQuery('')
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'İadeler çekilemedi')
    } finally {
      setSyncing(false)
    }
  }

  // Aramada platform/durum filtresi uygulanmaz (aranan sipariş hangi durumda olursa görünsün)
  const statusTabs = tabsFor(tab)
  const statusDef = statusTabs.find((t) => t.key === statusTab) ?? statusTabs[0]
  const tabCounts = PLATFORM_TABS.reduce<Record<string, number>>((acc, t) => {
    acc[t.key] = actionCount(orders, t.key)
    return acc
  }, {})
  const byPlatform = orders.filter((o) => platformKey(o) === tab)
  const statusCounts = statusTabs.reduce<Record<string, number>>((acc, t) => { acc[t.key] = byPlatform.filter(t.match).length; return acc }, {})
  const visible = searched ? orders : byPlatform.filter(statusDef.match)
  const activeTab = PLATFORM_TABS.find((t) => t.key === tab) ?? PLATFORM_TABS[0]
  const selected = visible.find((o) => o.id === selectedId) ?? null
  const replace = (o: ReturnOrder) => setOrders((prev) => prev.map((x) => (x.id === o.id ? o : x)))

  async function saveNote(order: ReturnOrder) {
    const note = noteEdit[order.id] ?? order.returnNote ?? ''
    await api(`/returns/${order.id}/note`, { method: 'PATCH', json: { note } })
    replace({ ...order, returnNote: note })
    setMsg('Not kaydedildi')
  }

  async function setStatus(order: ReturnOrder, status: string | null) {
    const updated = await api<ReturnOrder>(`/returns/${order.id}/return-status`, { method: 'PATCH', json: { status } })
    replace(updated)
  }

  function upload(file: File | undefined) {
    if (!selected || !file) return
    const orderId = selected.id
    const fd = new FormData()
    fd.append('file', file)
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `${apiBaseUrl}/returns/${orderId}/videos?note=${encodeURIComponent(videoNote)}`)
    const t = getStoredToken()
    if (t) xhr.setRequestHeader('Authorization', `Bearer ${t}`)
    xhr.withCredentials = true
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) setProgress(Math.round((e.loaded / e.total) * 100)) }
    xhr.onload = async () => {
      setProgress(null)
      if (xhr.status >= 200 && xhr.status < 300) {
        setVideoNote('')
        setMsg('Video kaydedildi ✓')
        const fresh = await api<ReturnOrder>(`/returns/${orderId}`).catch(() => null)
        if (fresh) {
          setOrders((prev) => (prev.some((x) => x.id === fresh.id) ? prev.map((x) => (x.id === fresh.id ? fresh : x)) : [fresh, ...prev]))
        }
      } else {
        setMsg(`Video yüklenemedi (HTTP ${xhr.status})`)
      }
    }
    xhr.onerror = () => { setProgress(null); setMsg('Video yüklenemedi — bağlantıyı kontrol edin') }
    setProgress(0)
    xhr.send(fd)
  }

  async function deleteVideo(order: ReturnOrder, videoId: number) {
    if (!confirm('Bu video silinsin mi?')) return
    await api(`/returns/videos/${videoId}`, { method: 'DELETE' })
    replace({ ...order, returnVideos: order.returnVideos.filter((v) => v.id !== videoId) })
  }

  return (
    <AdminShell title="Siparişler">
      <OrdersTabs />
      <div className="mx-auto max-w-7xl space-y-4">
        <div className="rounded-xl border bg-white p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1 className="text-xl font-bold text-slate-900">İade Takip</h1>
              <p className="text-sm text-slate-500">
                Her platform ayrı ekran, kendi panelindeki sırayla. Trendyol (Erhan + Flora) ve Hepsiburada 30 dakikada bir otomatik çekilir. Paketi açarken video çekin; Trendyol'da red talebini buradan oluşturun; kırık / eksik gelen pakete kargo hasar tutanağı düzenleyin (WhatsApp'a otomatik gider).
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
            <button onClick={() => setShowWa(true)} className="inline-flex items-center gap-2 rounded-lg border px-3 py-2.5 text-sm font-semibold hover:bg-slate-50">
              <Settings size={16} /> WhatsApp Ayarları
            </button>
            <button onClick={() => void syncReturns()} disabled={syncing} className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60">
              <RefreshCw size={16} className={syncing ? 'animate-spin' : ''} /> {syncing ? 'İadeler çekiliyor…' : 'İadeleri Çek'}
            </button>
            </div>
          </div>
          <form
            onSubmit={(e) => { e.preventDefault(); void load(query.trim()) }}
            className="flex gap-2"
          >
            <div className="relative flex-1">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Sipariş no, paket no, müşteri adı, kargo kodu, barkod veya ürün adı"
                className="w-full rounded-lg border px-9 py-2.5 text-sm"
              />
            </div>
            <button className="rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white">Siparişi Bul</button>
            {searched && (
              <button type="button" onClick={() => { setQuery(''); void load('') }} className="rounded-lg border px-3 text-sm">İadelere dön</button>
            )}
          </form>
          {msg && (
            <div className="flex justify-between rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-800">{msg}<button onClick={() => setMsg('')}>✕</button></div>
          )}
        </div>

        {/* Platform sekmeleri — her platform ayrı ekran */}
        <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
          {PLATFORM_TABS.filter((t) => ['TRENDYOL', 'TRENDYOL_FLORA', 'HEPSIBURADA', 'N11'].includes(t.key) || orders.some((o) => platformKey(o) === t.key)).map((t) => (
            <button
              key={t.key}
              onClick={() => { setTab(t.key); setStatusTab(defaultStatus(t.key)); setSelectedId(null) }}
              className={`flex shrink-0 items-center gap-2 rounded-xl border-2 px-4 py-3 text-sm font-bold transition ${
                tab === t.key ? `${t.color} border-transparent shadow` : 'border-slate-200 bg-white text-slate-700 hover:border-slate-400'
              }`}
            >
              {t.label}
              <span className={`rounded-full px-2 py-0.5 text-xs font-black ${tab === t.key ? 'bg-white/25' : 'bg-slate-100 text-slate-600'}`}>{tabCounts[t.key] ?? 0}</span>
            </button>
          ))}
        </div>
        {/* Durum sekmeleri — platformun kendi panelindeki sıra */}
        {!searched && (
          <div className="rounded-xl border bg-white">
            <div className="flex overflow-x-auto">
              {statusTabs.map((t) => (
                <button
                  key={t.key}
                  onClick={() => { setStatusTab(t.key); setSelectedId(null) }}
                  className={`shrink-0 border-b-2 px-4 py-3 text-left transition ${statusDef.key === t.key ? 'border-orange-500 text-orange-600' : 'border-transparent text-slate-700 hover:bg-slate-50'}`}
                >
                  <div className="text-sm font-bold whitespace-nowrap">{t.label}</div>
                  <div className={`text-xs ${statusDef.key === t.key ? 'text-orange-500' : 'text-slate-500'}`}>{statusCounts[t.key] ?? 0} Paket</div>
                </button>
              ))}
            </div>
            <div className="border-t px-4 py-2 text-xs text-slate-500">{statusDef.hint}</div>
          </div>
        )}
        {!activeTab.auto && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
            {activeTab.label} için iade talebi servisi yok; iadeler siparişin platformdaki durumundan ("iade edildi" vb.) gelir ve "↩️ İade Durumunda" bölümünde görünür. Listede olmayan iade paketi için siparişi yukarıdan aratıp videosunu ekleyin.
          </div>
        )}

        <div className="grid gap-4 lg:grid-cols-[340px_1fr]">
          {/* Liste */}
          <div className="space-y-2 lg:max-h-[calc(100vh-260px)] lg:overflow-y-auto">
            <div className="px-1 text-xs font-semibold uppercase text-slate-500">
              {searched ? `"${searched}" için ${visible.length} sipariş` : `${activeTab.label} · ${statusDef.label} · ${visible.length}`}
            </div>
            {loading ? (
              <div className="py-10 text-center text-slate-400">Yükleniyor…</div>
            ) : visible.length === 0 ? (
              <div className="rounded-xl border border-dashed bg-white p-6 text-center text-sm text-slate-500">
                {searched ? 'Sipariş bulunamadı. Sipariş/paket numarasını ya da müşteri adını deneyin.' : `${statusDef.label}: kayıt yok 👍`}
              </div>
            ) : visible.map((o) => {
              const p = processLabel(o.returnStatus)
              return (
                <button
                  key={o.id}
                  onClick={() => setSelectedId(o.id)}
                  className={`w-full rounded-xl border bg-white p-3 text-left transition ${selectedId === o.id ? 'border-emerald-500 ring-1 ring-emerald-500' : 'hover:border-slate-400'}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase text-orange-600">
                      {platformLabel(o)}
                      {isFresh(o) && <span className="ml-1.5 rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-black text-white">YENİ</span>}
                    </span>
                    <span className="text-xs text-slate-400">{o.claimDate ? `İade: ${fmtDate(o.claimDate)}` : fmtDate(o.orderDate ?? o.updatedAt)}</span>
                  </div>
                  <div className="mt-1 truncate text-sm font-semibold">{o.customerName ?? '—'}</div>
                  <div className="text-xs text-slate-500">#{o.orderNumber}</div>
                  {o.items[0] && <div className="truncate text-xs text-slate-600">{o.items.map((i) => i.productName).join(', ')}</div>}
                  {o.claimReason && <div className="truncate text-xs text-red-700">Sebep: {o.claimReason}</div>}
                  {o.cargoTrackingNumber && <div className="truncate text-xs text-slate-500">🚚 {[o.cargoProvider, o.cargoTrackingNumber].filter(Boolean).join(' ')}</div>}
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-bold">{fmtAmount(o.totalAmount)}</span>
                    {o.claimStatus && <span className="rounded border border-purple-300 bg-purple-50 px-1.5 py-0.5 text-[11px] font-semibold text-purple-800">{o.claimStatus}</span>}
                    {p && <span className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${p.color}`}>{p.label}</span>}
                    {o.returnVideos.length > 0 && <span className="rounded bg-green-100 px-1.5 py-0.5 text-[11px] font-semibold text-green-700">🎥 {o.returnVideos.length}</span>}
                  </div>
                </button>
              )
            })}
          </div>

          {/* Detay */}
          {selected ? (
            <div className="space-y-5 rounded-xl border bg-white p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-orange-100 px-2 py-0.5 text-xs font-bold uppercase text-orange-700">{platformLabel(selected)}</span>
                    <span className="text-lg font-bold">#{selected.orderNumber}</span>
                    <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-600">Platform durumu: {selected.status}</span>
                    {selected.claimStatus && <span className="rounded bg-purple-100 px-2 py-0.5 text-xs font-semibold text-purple-800">İade talebi: {selected.claimStatus}</span>}
                  </div>
                  <div className="mt-1 text-sm text-slate-600">
                    {selected.customerName ?? '—'} · Sipariş: {fmtDate(selected.orderDate)} · Tutar: {fmtAmount(selected.totalAmount)}
                  </div>
                  <div className="text-xs text-slate-500">
                    Paket no: {selected.externalOrderId.replace(/^FLORA_/, '').replace(/^CLAIM_/, 'iade talebi ')}
                    {selected.cargoTrackingNumber ? ` · Kargo: ${[selected.cargoProvider, selected.cargoTrackingNumber].filter(Boolean).join(' ')}` : ''}
                  </div>
                </div>
                {panelOf(selected) && (
                  <a href={panelOf(selected)!.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-semibold hover:bg-slate-50">
                    <ExternalLink size={15} /> {panelOf(selected)!.label}
                  </a>
                )}
              </div>

              {selected.claimReason && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
                  <b>Müşterinin iade sebebi:</b> {selected.claimReason}
                  {selected.claimDate && <span className="ml-1 text-xs text-red-600">· {new Date(selected.claimDate).toLocaleString('tr-TR')}</span>}
                </div>
              )}

              {/* Ürünler */}
              <div className="space-y-2">
                <div className="text-xs font-semibold uppercase text-slate-500">Ürünler</div>
                {selected.items.map((item) => (
                  <div key={item.id} className="flex items-center gap-3 rounded-lg border px-3 py-2 text-sm">
                    {itemImage(item)
                      ? <img src={itemImage(item)} alt="" className="h-12 w-12 rounded object-cover" />
                      : <div className="flex h-12 w-12 items-center justify-center rounded bg-slate-100 text-[9px] text-slate-400">görsel yok</div>}
                    <div className="min-w-0 flex-1">
                      <div className="font-medium">{item.productName}</div>
                      <div className="text-xs text-slate-500">{[item.barcode, item.sku].filter(Boolean).join(' · ')}</div>
                    </div>
                    <span className="text-slate-500">x{Number(item.quantity)}</span>
                    <span className="font-semibold">{fmtAmount(item.unitPrice)}</span>
                  </div>
                ))}
              </div>

              <PreparationProof key={`prep-${selected.id}`} order={selected} />

              {/* İade süreci */}
              <div>
                <div className="mb-2 text-xs font-semibold uppercase text-slate-500">İade Süreci</div>
                <div className="flex flex-wrap gap-2">
                  {PROCESS.map((p) => (
                    <button
                      key={p.key}
                      onClick={() => void setStatus(selected, p.key)}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${selected.returnStatus === p.key ? p.color : 'bg-white text-slate-600 hover:border-slate-400'}`}
                    >
                      {p.label}
                    </button>
                  ))}
                  {selected.returnStatus && (
                    <button onClick={() => void setStatus(selected, null)} className="rounded-lg px-3 py-1.5 text-xs text-slate-400 hover:text-red-600">Süreçten çıkar</button>
                  )}
                </div>
                {selected.returnUpdatedAt && <div className="mt-1 text-xs text-slate-400">Son güncelleme: {new Date(selected.returnUpdatedAt).toLocaleString('tr-TR')}</div>}
              </div>

              {/* Video ekle */}
              <div className="rounded-xl border-2 border-dashed border-emerald-300 bg-emerald-50/50 p-4 space-y-3">
                <div className="flex items-center gap-2 font-semibold text-emerald-800"><Video size={18} /> İade paketinin videosu</div>
                <p className="text-xs text-slate-600">
                  Paketi açmadan önce kargo etiketi görünecek şekilde çekmeye başlayın, kesintisiz açın ve ürünün durumunu gösterin. Platform red talebinde bu video istenir.
                </p>
                <input
                  value={videoNote}
                  onChange={(e) => setVideoNote(e.target.value)}
                  placeholder="Video notu (ör. ürün kırık geldi, farklı ürün gönderilmiş)"
                  className="w-full rounded-lg border px-3 py-2 text-sm"
                />
                <div className="flex flex-wrap gap-2">
                  <button onClick={() => cameraRef.current?.click()} disabled={progress !== null} className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">
                    <Camera size={16} /> Kamerayla Video Çek
                  </button>
                  <button onClick={() => fileRef.current?.click()} disabled={progress !== null} className="inline-flex items-center gap-2 rounded-lg border bg-white px-4 py-2.5 text-sm font-semibold disabled:opacity-50">
                    <Upload size={16} /> Dosyadan Yükle (video / fotoğraf)
                  </button>
                  <input ref={cameraRef} type="file" accept="video/*" capture="environment" className="hidden" onChange={(e) => { upload(e.target.files?.[0]); e.target.value = '' }} />
                  <input ref={fileRef} type="file" accept="video/*,image/*" className="hidden" onChange={(e) => { upload(e.target.files?.[0]); e.target.value = '' }} />
                </div>
                {progress !== null && (
                  <div>
                    <div className="h-2 overflow-hidden rounded bg-slate-200"><div className="h-full bg-emerald-600 transition-all" style={{ width: `${progress}%` }} /></div>
                    <div className="mt-1 text-xs text-slate-600">Yükleniyor… %{progress} (büyük videolar 1-2 dakika sürebilir, sayfayı kapatmayın)</div>
                  </div>
                )}
              </div>

              {/* Videolar */}
              {selected.returnVideos.length > 0 && (
                <div className="space-y-3">
                  <div className="text-xs font-semibold uppercase text-slate-500">Kayıtlı Videolar ({selected.returnVideos.length})</div>
                  {selected.returnVideos.map((v) => {
                    const isImage = (v.mimeType ?? '').startsWith('image/')
                    return (
                      <div key={v.id} className="rounded-xl border p-3">
                        <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
                          <div className="text-sm">
                            <div className="font-medium">{v.originalName ?? v.filename}</div>
                            <div className="text-xs text-slate-500">{new Date(v.createdAt).toLocaleString('tr-TR')} {fmtSize(v.sizeByte)}{v.note ? ` · ${v.note}` : ''}</div>
                          </div>
                          <div className="flex gap-2">
                            <a href={videoUrl(v.filename, true)} className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white">
                              <Download size={14} /> İndir (platforma yüklemek için)
                            </a>
                            <button onClick={() => void deleteVideo(selected, v.id)} className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs text-red-500 hover:bg-red-50">
                              <Trash2 size={14} /> Sil
                            </button>
                          </div>
                        </div>
                        {isImage
                          ? <img src={videoUrl(v.filename)} alt="" className="max-h-72 rounded bg-black object-contain" />
                          : <video controls preload="metadata" className="max-h-72 w-full rounded bg-black" src={videoUrl(v.filename)} />}
                      </div>
                    )
                  })}
                </div>
              )}

              <ReturnActions key={selected.id} order={selected} onUpdate={(o) => setOrders((prev) => prev.map((x) => (x.id === o.id ? o : x)))} setMsg={setMsg} />

              {/* Not */}
              <div>
                <div className="mb-2 text-xs font-semibold uppercase text-slate-500">İade Notu</div>
                <textarea
                  className="w-full resize-none rounded-lg border px-3 py-2 text-sm"
                  rows={3}
                  placeholder="İade sebebi, müşteri açıklaması, platforma yazılan red gerekçesi…"
                  value={noteEdit[selected.id] ?? selected.returnNote ?? ''}
                  onChange={(e) => setNoteEdit((prev) => ({ ...prev, [selected.id]: e.target.value }))}
                />
                <button onClick={() => void saveNote(selected)} className="mt-2 rounded-lg bg-blue-600 px-4 py-1.5 text-sm text-white">Notu Kaydet</button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-center rounded-xl border border-dashed bg-white p-10 text-sm text-slate-400">
              Soldan bir sipariş seçin ya da yukarıdan aratın
            </div>
          )}
        </div>
      </div>
      {showWa && <WhatsappSettingsModal onClose={() => setShowWa(false)} />}
    </AdminShell>
  )
}

function reportUrl(file: string) {
  const t = getStoredToken()
  return `${apiBaseUrl}/returns/reports/${encodeURIComponent(file)}${t ? `?token=${encodeURIComponent(t)}` : ''}`
}

/** Red talebi / onay (Trendyol API) + kargo hasar tutanağı + WhatsApp */
function ReturnActions({ order, onUpdate, setMsg }: { order: ReturnOrder; onUpdate: (o: ReturnOrder) => void; setMsg: (m: string) => void }) {
  const isTrendyol = order.platform.startsWith('TRENDYOL')
  const waiting = ['Aksiyon Bekleyen', 'Bize ulaştı'].includes(order.claimStatus ?? '')
  const panel = panelOf(order)
  const [mode, setMode] = useState<'' | 'reject' | 'damage'>('')
  const [busy, setBusy] = useState(false)
  // Red talebi
  const [reasons, setReasons] = useState<Array<{ id: number; name: string }> | null>(null)
  const [reasonId, setReasonId] = useState('')
  const [desc, setDesc] = useState('')
  const [media, setMedia] = useState<number[]>(order.returnVideos.map((v) => v.id))
  const [withReport, setWithReport] = useState(!!order.damageReport)
  // Tutanak
  const [dmgType, setDmgType] = useState('KIRIK')
  const [cargo, setCargo] = useState(order.damageReport?.cargoCompany || order.cargoProvider || '')
  const [dmgDesc, setDmgDesc] = useState('')
  const [received, setReceived] = useState(() => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16))
  const report = order.damageReport
  const [shareFiles, setShareFiles] = useState<File[] | null>(null)
  const [preparing, setPreparing] = useState(false)

  // Telefonun Paylaş menüsü: PDF + videolar dosya olarak (WhatsApp, Mail, Drive…). Büyük videolar önce indirilir.
  async function prepareShare() {
    if (!report) return
    setPreparing(true)
    try {
      const files: File[] = []
      const pdf = await fetch(reportUrl(report.file), { credentials: 'include' })
      if (!pdf.ok) throw new Error(`Tutanak indirilemedi (HTTP ${pdf.status})`)
      files.push(new File([await pdf.blob()], report.file, { type: 'application/pdf' }))
      const ids = report.videoIds?.length ? report.videoIds : order.returnVideos.map((v) => v.id)
      for (const v of order.returnVideos.filter((x) => ids.includes(x.id))) {
        const r = await fetch(videoUrl(v.filename), { credentials: 'include' })
        if (r.ok) files.push(new File([await r.blob()], v.originalName || v.filename, { type: v.mimeType || 'video/mp4' }))
      }
      const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean }
      if (!nav.share || !nav.canShare?.({ files })) {
        // Bilgisayar: dosyaları indir
        for (const f of files) {
          const a = document.createElement('a')
          a.href = URL.createObjectURL(f)
          a.download = f.name
          a.click()
          setTimeout(() => URL.revokeObjectURL(a.href), 5000)
        }
        setMsg('Bu cihazda Paylaş menüsü yok — tutanak ve videolar indirildi; WhatsApp Web / e-postaya sürükleyip ekleyin.')
        return
      }
      setShareFiles(files)
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Dosyalar hazırlanamadı')
    } finally {
      setPreparing(false)
    }
  }
  async function shareNow() {
    if (!shareFiles || !report) return
    try {
      await navigator.share({ files: shareFiles, title: `Hasar tutanağı ${report.reportNo}`, text: `Kargo hasar tutanağı ${report.reportNo} · Sipariş ${order.orderNumber} · ${report.typeLabel}` })
      setShareFiles(null)
    } catch (e) {
      if ((e as Error)?.name !== 'AbortError') setMsg(e instanceof Error ? e.message : 'Paylaşılamadı')
    }
  }

  async function openReject() {
    setMode('reject')
    if (!isTrendyol || reasons) return
    try { setReasons(await api(`/returns/${order.id}/claim-issue-reasons`)) } catch (e) { setMsg(e instanceof Error ? e.message : 'Red sebepleri alınamadı'); setReasons([]) }
  }
  async function run<T>(fn: () => Promise<T>, ok: string) {
    setBusy(true)
    try { await fn(); setMsg(ok) } catch (e) { setMsg(e instanceof Error ? e.message : 'İşlem başarısız') } finally { setBusy(false) }
  }
  const toggle = (id: number) => setMedia((m) => (m.includes(id) ? m.filter((x) => x !== id) : [...m, id]))
  const mediaPicker = order.returnVideos.length > 0 && (
    <div className="space-y-1">
      <div className="text-xs font-semibold text-slate-600">Eklenecek video / fotoğraflar</div>
      {order.returnVideos.map((v) => (
        <label key={v.id} className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={media.includes(v.id)} onChange={() => toggle(v.id)} />
          {(v.mimeType ?? '').startsWith('image/') ? '🖼️' : '🎥'} {v.originalName ?? v.filename} {fmtSize(v.sizeByte)}{v.note ? ` · ${v.note}` : ''}
        </label>
      ))}
    </div>
  )

  return (
    <div className="space-y-3 rounded-xl border border-slate-300 p-4">
      <div className="text-xs font-semibold uppercase text-slate-500">İşlemler</div>
      <div className="flex flex-wrap gap-2">
        {isTrendyol && (
          <button
            disabled={busy || !waiting}
            title={waiting ? '' : 'Sadece Aksiyon Bekleyen iadeler onaylanabilir'}
            onClick={() => { if (confirm('İade Trendyol\'da onaylansın mı? Para iadesi müşteriye yapılır.')) void run(async () => onUpdate(await api<ReturnOrder>(`/returns/${order.id}/approve`, { method: 'POST' })), 'İade onaylandı ✓') }}
            className="rounded-lg border-2 border-green-600 px-4 py-2 text-sm font-bold text-green-700 hover:bg-green-50 disabled:opacity-40"
          >
            İadeyi Onayla
          </button>
        )}
        <button onClick={() => void openReject()} className={`rounded-lg border-2 px-4 py-2 text-sm font-bold ${mode === 'reject' ? 'border-red-600 bg-red-600 text-white' : 'border-red-500 text-red-600 hover:bg-red-50'}`}>
          İade Ret Talebi Oluştur
        </button>
        <button onClick={() => setMode(mode === 'damage' ? '' : 'damage')} className={`inline-flex items-center gap-1.5 rounded-lg border-2 px-4 py-2 text-sm font-bold ${mode === 'damage' ? 'border-amber-600 bg-amber-600 text-white' : 'border-amber-500 text-amber-700 hover:bg-amber-50'}`}>
          <FileText size={15} /> Kargo Hasar Tutanağı
        </button>
      </div>

      {mode === 'reject' && (isTrendyol ? (
        <div className="space-y-2 rounded-lg bg-red-50 p-3">
          {!waiting && <div className="rounded bg-amber-100 px-2 py-1 text-xs text-amber-800">Trendyol red talebi sadece <b>Aksiyon Bekleyen</b> iadelerde açılır (bu iade: {order.claimStatus ?? '—'}). Paket depoya ulaşınca tekrar deneyin.</div>}
          <select value={reasonId} onChange={(e) => setReasonId(e.target.value)} className="w-full rounded-lg border px-3 py-2 text-sm">
            <option value="">{reasons === null ? 'Red sebepleri yükleniyor…' : 'Red sebebi seçin'}</option>
            {(reasons ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
          <textarea value={desc} onChange={(e) => setDesc(e.target.value.slice(0, 500))} rows={3} placeholder="Açıklama (en fazla 500 karakter) — ör. Ürün kullanılmış / kırık geldi, video ektedir." className="w-full rounded-lg border px-3 py-2 text-sm" />
          {mediaPicker}
          {report && <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={withReport} onChange={(e) => setWithReport(e.target.checked)} /> Hasar tutanağını (PDF) ekle</label>}
          {order.returnVideos.length === 0 && <div className="text-xs text-red-700">Trendyol çoğu red sebebinde dosya ister — önce paketin açılış videosunu / fotoğrafını ekleyin.</div>}
          <button
            disabled={busy || !reasonId || !desc.trim() || !waiting}
            onClick={() => void run(async () => onUpdate(await api<ReturnOrder>(`/returns/${order.id}/reject`, { method: 'POST', json: { reasonId: Number(reasonId), description: desc, videoIds: media, includeReport: withReport } })), 'Red talebi Trendyol\'a gönderildi ✓')}
            className="rounded-lg bg-red-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-40"
          >
            {busy ? 'Gönderiliyor… (büyük videolar 1-2 dk)' : 'Red Talebini Trendyol\'a Gönder'}
          </button>
        </div>
      ) : (
        <div className="space-y-2 rounded-lg bg-red-50 p-3 text-sm">
          <div>{platformLabel(order)} red talebi için ERP'den API servisi yok: videoları indirip satıcı panelinden red talebi açın, sonra burada işaretleyin.</div>
          <div className="flex flex-wrap gap-2">
            {panel && <a href={panel.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-lg border bg-white px-3 py-2 text-xs font-semibold"><ExternalLink size={14} /> {panel.label}</a>}
            {order.returnVideos.map((v) => <a key={v.id} href={videoUrl(v.filename, true)} className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white"><Download size={13} /> {v.originalName ?? 'video'}</a>)}
            {report && <a href={reportUrl(report.file)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-3 py-2 text-xs font-semibold text-white"><FileText size={13} /> Tutanak PDF</a>}
            <button
              disabled={busy}
              onClick={() => void run(async () => onUpdate(await api<ReturnOrder>(`/returns/${order.id}/return-status`, { method: 'PATCH', json: { status: 'REJECT_REQUESTED' } })), 'Red talebi gönderildi olarak işaretlendi')}
              className="rounded-lg bg-red-600 px-3 py-2 text-xs font-bold text-white"
            >
              Red talebi gönderildi olarak işaretle
            </button>
          </div>
        </div>
      ))}

      {mode === 'damage' && (
        <div className="space-y-2 rounded-lg bg-amber-50 p-3">
          <div className="text-xs text-slate-600">Paket kırık / eksik geldiyse kargo firmasına itiraz için tutanak. PDF oluşur, imza alanları vardır; WhatsApp ayarı açıksa otomatik gönderilir.</div>
          <div className="flex flex-wrap gap-1.5">
            {DAMAGE_OPTIONS.map((d) => (
              <button key={d.key} onClick={() => setDmgType(d.key)} className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${dmgType === d.key ? 'border-amber-600 bg-amber-600 text-white' : 'bg-white'}`}>{d.label}</button>
            ))}
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <input value={cargo} onChange={(e) => setCargo(e.target.value)} list="cargo-firms" placeholder="Kargo firması (seçin veya yazın)" className={`rounded-lg border px-3 py-2 text-sm ${cargo.trim() ? '' : 'border-red-400'}`} />
            <datalist id="cargo-firms">
              {['Sürat Kargo', 'Yurtiçi Kargo', 'Aras Kargo', 'MNG Kargo', 'PTT Kargo', 'HepsiJet', 'Trendyol Express', 'Kolay Gelsin', 'DHL eCommerce', 'Sendeo'].map((c) => <option key={c} value={c} />)}
            </datalist>
            <input type="datetime-local" value={received} onChange={(e) => setReceived(e.target.value)} className="rounded-lg border px-3 py-2 text-sm" title="Paketin teslim alındığı tarih" />
          </div>
          <textarea value={dmgDesc} onChange={(e) => setDmgDesc(e.target.value)} rows={2} placeholder="Açıklama — ör. Saksı ikiye ayrılmış, koli dışı ezik" className="w-full rounded-lg border px-3 py-2 text-sm" />
          {mediaPicker}
          <button
            disabled={busy}
            onClick={() => void run(async () => {
              const o = await api<ReturnOrder>(`/returns/${order.id}/damage-report`, { method: 'POST', json: { type: dmgType, cargoCompany: cargo, description: dmgDesc, receivedAt: new Date(received).toISOString(), videoIds: media } })
              onUpdate(o)
              setMode('')
            }, 'Tutanak oluşturuldu ✓')}
            className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-40"
          >
            {busy ? 'Oluşturuluyor…' : report ? 'Tutanağı Yenile + WhatsApp' : 'Tutanak Oluştur + WhatsApp\'a Gönder'}
          </button>
        </div>
      )}

      {report && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm">
          <FileText size={16} className="text-amber-700" />
          <b>{report.reportNo}</b> · {report.typeLabel} · {report.cargoCompany || 'kargo ?'}
          <a href={reportUrl(report.file)} target="_blank" rel="noreferrer" className="rounded bg-amber-600 px-2 py-1 text-xs font-semibold text-white">PDF aç / yazdır</a>
          <span className={`text-xs ${report.whatsapp?.ok ? 'text-green-700' : 'text-red-700'}`}>
            <MessageCircle size={13} className="mr-0.5 inline" />
            {report.whatsapp ? `${report.whatsapp.message} · ${new Date(report.whatsapp.at).toLocaleString('tr-TR')}` : 'WhatsApp otomatik gönderilmedi'}
          </span>
          <span className={`w-full text-xs ${report.email?.ok ? 'text-green-700' : 'text-red-700'}`}>
            ✉️ {report.email ? `${report.email.message} · ${new Date(report.email.at).toLocaleString('tr-TR')}` : 'E-posta gönderilmedi'}
          </span>
          <button
            onClick={() => {
              // Açılır pencere engellenmesin diye pencere tıklamada açılır, adres sonra verilir
              const w = window.open('about:blank', '_blank')
              api<{ url: string }>(`/returns/${order.id}/damage-report/whatsapp-link`)
                .then((r) => { if (w) w.location.href = r.url; else window.location.href = r.url })
                .catch((e) => { w?.close(); setMsg(e instanceof Error ? e.message : 'WhatsApp bağlantısı alınamadı') })
            }}
            className="rounded bg-green-600 px-2 py-1 text-xs font-bold text-white"
          >
            WhatsApp'ta Aç
          </button>
          {shareFiles ? (
            <button onClick={() => void shareNow()} className="rounded bg-blue-600 px-2 py-1 text-xs font-bold text-white animate-pulse">
              📤 Şimdi Paylaş ({shareFiles.length} dosya)
            </button>
          ) : (
            <button disabled={preparing} onClick={() => void prepareShare()} className="rounded bg-blue-600 px-2 py-1 text-xs font-bold text-white disabled:opacity-50">
              {preparing ? 'Videolar hazırlanıyor…' : '📤 Paylaş (PDF + videolar)'}
            </button>
          )}
          <button
            disabled={busy}
            onClick={() => void run(async () => {
              const r = await api<{ ok: boolean; message: string; order: ReturnOrder }>(`/returns/${order.id}/damage-report/email`, { method: 'POST' })
              onUpdate(r.order)
              if (!r.ok) throw new Error(r.message)
            }, 'E-posta gönderildi ✓')}
            className="rounded border border-slate-500 px-2 py-1 text-xs font-semibold text-slate-700"
          >
            ✉️ E-posta gönder
          </button>
          <button
            disabled={busy}
            onClick={() => void run(async () => {
              const r = await api<{ ok: boolean; message: string; order: ReturnOrder }>(`/returns/${order.id}/damage-report/whatsapp`, { method: 'POST' })
              onUpdate(r.order)
              if (!r.ok) throw new Error(r.message)
            }, 'WhatsApp\'a gönderildi ✓')}
            className="rounded border border-green-600 px-2 py-1 text-xs font-semibold text-green-700"
          >
            Otomatik gönder (API)
          </button>
        </div>
      )}
    </div>
  )
}

type WaSettings = { provider: 'OFF' | 'META' | 'CALLMEBOT'; to: string; autoSend: boolean; emails: string; emailAuto: boolean; metaToken: string; metaPhoneNumberId: string; metaTemplate: string; metaTemplateLang: string; callmebotApiKey: string }

function WhatsappSettingsModal({ onClose }: { onClose: () => void }) {
  const [s, setS] = useState<WaSettings | null>(null)
  const [msg, setMsg] = useState('')
  useEffect(() => { api<WaSettings>('/returns/whatsapp-settings').then(setS).catch((e) => setMsg(e instanceof Error ? e.message : 'Yüklenemedi')) }, [])
  const set = (patch: Partial<WaSettings>) => setS((p) => (p ? { ...p, ...patch } : p))
  async function save() {
    try { setS(await api<WaSettings>('/returns/whatsapp-settings', { method: 'POST', json: s })); setMsg('Kaydedildi ✓') } catch (e) { setMsg(e instanceof Error ? e.message : 'Kaydedilemedi') }
  }
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="max-h-[90vh] w-full max-w-lg space-y-3 overflow-y-auto rounded-xl bg-white p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between"><h2 className="text-lg font-bold">Tutanak → WhatsApp / E-posta</h2><button onClick={onClose}>✕</button></div>
        {!s ? <div className="text-sm text-slate-500">{msg || 'Yükleniyor…'}</div> : (
          <>
            <label className="block text-sm font-semibold">Gönderilecek numara
              <input value={s.to} onChange={(e) => set({ to: e.target.value })} className="mt-1 w-full rounded-lg border px-3 py-2 text-sm font-normal" placeholder="905385245453" />
            </label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={s.autoSend} onChange={(e) => set({ autoSend: e.target.checked })} /> Tutanak oluşunca WhatsApp'a otomatik gönder</label>
            <div className="space-y-1 rounded-lg border p-3 text-sm">
              <div className="font-semibold">✉️ E-posta (PDF + videolar ekli)</div>
              <input value={s.emails} onChange={(e) => set({ emails: e.target.value })} placeholder="ornek@gmail.com, diger@gmail.com (boşsa işletme bildirim adresi)" className="w-full rounded-lg border px-3 py-2 font-normal" />
              <label className="flex items-center gap-2"><input type="checkbox" checked={s.emailAuto} onChange={(e) => set({ emailAuto: e.target.checked })} /> Tutanak oluşunca e-postayı otomatik gönder</label>
            </div>
            <div className="space-y-1 text-sm">
              <div className="font-semibold">Gönderim yöntemi</div>
              {([['OFF', 'Kapalı'], ['META', 'WhatsApp Business Cloud API (PDF dosyası olarak)'], ['CALLMEBOT', 'CallMeBot — ücretsiz (PDF bağlantısı olarak)']] as const).map(([k, l]) => (
                <label key={k} className="flex items-center gap-2"><input type="radio" checked={s.provider === k} onChange={() => set({ provider: k })} /> {l}</label>
              ))}
            </div>
            {s.provider === 'META' && (
              <div className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm">
                <p className="text-xs text-slate-600">Meta Business → WhatsApp → API Kurulumu: kalıcı erişim anahtarı (System User token) ve gönderen <b>Telefon numarası ID</b>. İşletme hattıyla bu numaranın son 24 saatte yazışması yoksa WhatsApp sadece onaylı şablon kabul eder: başlığı <b>Belge</b>, gövdesinde bir değişken ({'{{1}}'}) olan bir şablon oluşturup adını girin.</p>
                <input value={s.metaToken} onChange={(e) => set({ metaToken: e.target.value })} placeholder="Erişim anahtarı (token)" className="w-full rounded-lg border px-3 py-2" />
                <input value={s.metaPhoneNumberId} onChange={(e) => set({ metaPhoneNumberId: e.target.value })} placeholder="Telefon numarası ID" className="w-full rounded-lg border px-3 py-2" />
                <div className="flex gap-2">
                  <input value={s.metaTemplate} onChange={(e) => set({ metaTemplate: e.target.value })} placeholder="Şablon adı (isteğe bağlı)" className="flex-1 rounded-lg border px-3 py-2" />
                  <input value={s.metaTemplateLang} onChange={(e) => set({ metaTemplateLang: e.target.value })} placeholder="tr" className="w-16 rounded-lg border px-3 py-2" />
                </div>
              </div>
            )}
            {s.provider === 'CALLMEBOT' && (
              <div className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm">
                <p className="text-xs text-slate-600">Kurulum: <b>{s.to || 'gönderilecek numara'}</b> telefonundan CallMeBot'un WhatsApp numarasına (callmebot.com sitesinde yazar) <i>"I allow callmebot to send me messages"</i> mesajını gönderin; gelen API anahtarını buraya yazın. Mesajda tutanağın PDF bağlantısı gider.</p>
                <input value={s.callmebotApiKey} onChange={(e) => set({ callmebotApiKey: e.target.value })} placeholder="CallMeBot API anahtarı" className="w-full rounded-lg border px-3 py-2" />
              </div>
            )}
            {msg && <div className="rounded bg-blue-50 px-3 py-2 text-sm text-blue-800">{msg}</div>}
            <button onClick={() => void save()} className="w-full rounded-lg bg-emerald-600 py-2.5 text-sm font-bold text-white">Kaydet</button>
          </>
        )}
      </div>
    </div>
  )
}

type PrepPhoto = { id: number; imagePath: string; thumbnailPath: string | null; photoType: string; takenAt: string }
type PrepSale = {
  id: number; saleNumber: string; platformOrderNumber: string | null; channel: string; customerName: string | null; createdAt: string; status: string
  items: Array<{ name: string; barcode: string | null; qty: number; price: number; image: string | null }>
  photos: PrepPhoto[]
}
const prepMedia = (p: string) => (p.startsWith('http') ? p : `${apiBaseUrl}/${p.replace(/^\/+/, '')}`)
const isVideoPath = (p: string) => /\.(mp4|mov|avi|webm|mkv|m4v|3gp)$/i.test(p)

/** Sipariş hazırlanırken çekilen fotoğraf/videolar — ürünün doğru ve sağlam gönderildiğinin kanıtı */
function PreparationProof({ order }: { order: ReturnOrder }) {
  const [sales, setSales] = useState<PrepSale[] | null>(null)
  const [q, setQ] = useState('')
  const [searching, setSearching] = useState(false)
  const [searchedFor, setSearchedFor] = useState('')
  useEffect(() => {
    api<PrepSale[]>(`/returns/preparation-proof?orderId=${order.id}`).then(setSales).catch(() => setSales([]))
  }, [order.id])
  async function search(term: string) {
    if (term.trim().length < 2) return
    setSearching(true)
    try { setSales(await api<PrepSale[]>(`/returns/preparation-proof?q=${encodeURIComponent(term.trim())}`)); setSearchedFor(term.trim()) } catch { setSales([]) } finally { setSearching(false) }
  }
  const totalMedia = (sales ?? []).reduce((n, x) => n + x.photos.length, 0)
  return (
    <div className="space-y-3 rounded-xl border-2 border-blue-200 bg-blue-50/40 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-semibold text-blue-900">📦 Gönderim kanıtı — hazırlanırken çekilen fotoğraf / videolar</div>
        {sales !== null && <span className="text-xs text-blue-800">{searchedFor ? `"${searchedFor}" araması` : 'Bu sipariş'} · {totalMedia} kayıt</span>}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); void search(q) }} className="flex gap-2">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Hazırlık videosu ara: sipariş no, müşteri adı, barkod, ürün adı" className="flex-1 rounded-lg border bg-white px-3 py-2 text-sm" />
        <button disabled={searching} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white disabled:opacity-50"><Search size={15} /> {searching ? 'Aranıyor…' : 'Ara'}</button>
        {searchedFor && <button type="button" onClick={() => { setSearchedFor(''); setQ(''); setSales(null); void api<PrepSale[]>(`/returns/preparation-proof?orderId=${order.id}`).then(setSales).catch(() => setSales([])) }} className="rounded-lg border bg-white px-3 text-sm">Bu sipariş</button>}
      </form>
      {sales === null ? <div className="text-sm text-slate-500">Yükleniyor…</div>
        : sales.length === 0 ? <div className="text-sm text-slate-600">{searchedFor ? 'Eşleşen hazırlık kaydı bulunamadı.' : 'Bu sipariş için personel ekranında çekilmiş hazırlık fotoğrafı/videosu bulunamadı. Yukarıdan müşteri adı veya barkodla arayın.'}</div>
        : sales.map((x) => (
          <div key={x.id} className="space-y-2 rounded-lg border bg-white p-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <b>{x.saleNumber}</b>
              {x.platformOrderNumber && <span className="text-slate-500">#{x.platformOrderNumber}</span>}
              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">{x.channel}</span>
              <span className="text-slate-600">{x.customerName ?? '—'}</span>
              <span className="text-xs text-slate-400">{new Date(x.createdAt).toLocaleDateString('tr-TR')}</span>
            </div>
            {x.items.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {x.items.map((i, idx) => (
                  <div key={idx} className="flex items-center gap-2 rounded border px-2 py-1 text-xs">
                    {i.image ? <img src={i.image.startsWith('http') ? i.image : apiFileUrl(i.image)} alt="" className="h-10 w-10 rounded object-cover" /> : null}
                    <span>{i.name} × {i.qty}</span>
                  </div>
                ))}
              </div>
            )}
            {x.photos.length === 0 ? <div className="text-xs text-red-700">Bu siparişte hazırlık fotoğrafı/videosu yok.</div> : (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {x.photos.map((p) => (
                  <div key={p.id} className="overflow-hidden rounded border bg-black">
                    {isVideoPath(p.imagePath)
                      ? <video controls preload="metadata" poster={p.thumbnailPath ? prepMedia(p.thumbnailPath) : undefined} src={prepMedia(p.imagePath)} className="h-48 w-full object-contain" />
                      : <a href={prepMedia(p.imagePath)} target="_blank" rel="noreferrer"><img src={prepMedia(p.imagePath)} alt="" className="h-48 w-full object-contain" /></a>}
                    <div className="flex items-center justify-between bg-white px-2 py-1 text-[11px] text-slate-600">
                      <span>{new Date(p.takenAt).toLocaleString('tr-TR')}</span>
                      <a href={prepMedia(p.imagePath)} download className="font-semibold text-blue-700">İndir</a>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
    </div>
  )
}
