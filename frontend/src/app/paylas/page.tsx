'use client'

import { useEffect, useRef, useState } from 'react'
import { CheckCircle, Search, Upload, Video } from 'lucide-react'
import { AdminShell } from '@/components/AdminShell'
import { api, apiBaseUrl, getStoredToken } from '@/lib/api'

/**
 * Telefonda WhatsApp grubundaki videoya basılı tut → Paylaş → "Erhan Flowers ERP".
 * Dosya(lar) bu sayfaya gelir; sipariş aranıp seçilir ve videosu o siparişe eklenir.
 * Hazırlık videosu → sipariş kanıtı (durum değişmez); iade paketi videosu → İadeler ekranındaki sipariş.
 */

type Target = 'PREP' | 'RETURN'
type SaleHit = { kind: 'sale' | 'web'; id: number; number: string; platformOrderNumber: string | null; channel: string; status: string; date: string; customerName: string | null; products: string | null; proofCount: number }
type ReturnHit = { id: number; platform: string; orderNumber: string; customerName: string | null; orderDate: string | null; items: Array<{ productName: string }>; returnVideos: unknown[] }
type Hit = { key: string; title: string; sub: string; meta: string; badge: string; upload: (f: File, onPct: (n: number) => void) => Promise<void> }

const SINGLE_MAX = 80 * 1024 * 1024
const CHUNK = 40 * 1024 * 1024

function post(url: string, body: FormData | string, onPct?: (loaded: number) => void, json = false): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', url)
    const t = getStoredToken()
    if (t) xhr.setRequestHeader('Authorization', `Bearer ${t}`)
    if (json) xhr.setRequestHeader('Content-Type', 'application/json')
    xhr.withCredentials = true
    if (onPct) xhr.upload.onprogress = (e) => { if (e.lengthComputable) onPct(e.loaded) }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve()
      let m = `HTTP ${xhr.status}`
      try { m = JSON.parse(xhr.responseText)?.message ?? m } catch { /* düz metin */ }
      reject(new Error(Array.isArray(m) ? m.join(', ') : String(m)))
    }
    xhr.onerror = () => reject(new Error('Bağlantı hatası — interneti kontrol edip tekrar deneyin'))
    xhr.send(body)
  })
}

/** Hazırlık kanıtı: büyük video parça parça (Cloudflare 100 MB sınırı) */
async function uploadProof(f: File, id: number, web: boolean, onPct: (n: number) => void) {
  if (f.size <= SINGLE_MAX) {
    const fd = new FormData()
    fd.append('files', f)
    const url = web ? `${apiBaseUrl}/sales/web-orders/${id}/proof-photos` : `${apiBaseUrl}/sales/${id}/proof-photos`
    return post(`${url}?photoType=PACKAGE&keepStatus=1`, fd, (l) => onPct(Math.round((l / f.size) * 100)))
  }
  const uploadId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  const total = Math.ceil(f.size / CHUNK)
  for (let i = 0; i < total; i++) {
    const fd = new FormData()
    fd.append('uploadId', uploadId)
    fd.append('index', String(i))
    fd.append('chunk', f.slice(i * CHUNK, Math.min(f.size, (i + 1) * CHUNK)), `${f.name}.part${i}`)
    for (let attempt = 1; ; attempt++) {
      try { await post(`${apiBaseUrl}/sales/proof-chunks/part`, fd, (l) => onPct(Math.min(99, Math.round(((i * CHUNK + l) / f.size) * 100)))); break } catch (e) { if (attempt >= 3) throw e }
    }
  }
  await post(`${apiBaseUrl}/sales/proof-chunks/assemble`, JSON.stringify({ uploadId, total, filename: f.name, orderId: id, web, photoType: 'PACKAGE', keepStatus: true }), undefined, true)
}

const fmtSize = (b: number) => `${(b / 1024 / 1024).toFixed(1)} MB`
const fmtDate = (s: string | null) => (s ? new Date(s).toLocaleDateString('tr-TR') : '')

export default function PaylasPage() {
  const [files, setFiles] = useState<File[]>([])
  const [previews, setPreviews] = useState<string[]>([])
  const [info, setInfo] = useState('')
  const [target, setTarget] = useState<Target>('PREP')
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<Hit[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [chosen, setChosen] = useState<Hit | null>(null)
  const [pct, setPct] = useState<number | null>(null)
  const [done, setDone] = useState('')
  const [error, setError] = useState('')
  const pickRef = useRef<HTMLInputElement>(null)

  // Paylaşımdan gelen dosyalar (service worker önbelleği)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get('err') === 'sw') setError('Paylaşım alınamadı: uygulama ilk kez açılıyordu. ERP uygulamasını bir kez açıp kapatın, sonra tekrar paylaşın.')
    else if (params.get('err')) setError('Paylaşılan dosya okunamadı, tekrar deneyin.')
    const t = params.get('t')
    if (t) {
      setInfo(t)
      // WhatsApp mesajındaki sipariş no / isim aramaya yazılsın
      setQ(t.slice(0, 60))
    }
    if (!('caches' in window)) return
    void (async () => {
      const cache = await caches.open('erp-share')
      const keys = await cache.keys()
      const list: File[] = []
      for (const k of keys) {
        const res = await cache.match(k)
        if (!res) continue
        const blob = await res.blob()
        const name = decodeURIComponent(res.headers.get('X-File-Name') ?? 'paylasim')
        list.push(new File([blob], name, { type: blob.type || res.headers.get('Content-Type') || '' }))
      }
      setFiles(list)
    })()
  }, [])

  useEffect(() => {
    const urls = files.map((f) => URL.createObjectURL(f))
    setPreviews(urls)
    return () => urls.forEach((u) => URL.revokeObjectURL(u))
  }, [files])

  async function search(term = q) {
    if (term.trim().length < 2) return
    setSearching(true)
    setError('')
    setChosen(null)
    try {
      if (target === 'PREP') {
        const rows = await api<SaleHit[]>(`/sales/share-search?q=${encodeURIComponent(term.trim())}`)
        setHits(rows.map((r) => ({
          key: `${r.kind}-${r.id}`,
          title: `${r.customerName ?? '—'} · ${r.number}`,
          sub: r.products ?? '',
          meta: [r.platformOrderNumber ? `#${r.platformOrderNumber}` : '', r.channel, r.status, fmtDate(r.date)].filter(Boolean).join(' · '),
          badge: r.proofCount ? `🎥 ${r.proofCount}` : '',
          upload: (f, onPct) => uploadProof(f, r.id, r.kind === 'web', onPct),
        })))
      } else {
        const data = await api<{ items: ReturnHit[] }>(`/returns?q=${encodeURIComponent(term.trim())}`)
        setHits((data.items ?? []).map((r) => ({
          key: `r-${r.id}`,
          title: `${r.customerName ?? '—'} · #${r.orderNumber}`,
          sub: r.items.map((i) => i.productName).join(', '),
          meta: [r.platform, fmtDate(r.orderDate)].filter(Boolean).join(' · '),
          badge: r.returnVideos.length ? `🎥 ${r.returnVideos.length}` : '',
          upload: (f, onPct) => {
            const fd = new FormData()
            fd.append('file', f)
            return post(`${apiBaseUrl}/returns/${r.id}/videos?note=${encodeURIComponent('WhatsApp paylaşımı')}`, fd, (l) => onPct(Math.round((l / f.size) * 100)))
          },
        })))
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Arama yapılamadı')
      setHits([])
    } finally {
      setSearching(false)
    }
  }

  async function send() {
    if (!chosen || !files.length) return
    setError('')
    try {
      for (let i = 0; i < files.length; i++) {
        await chosen.upload(files[i], (n) => setPct(Math.round(((i + n / 100) / files.length) * 100)))
      }
      setPct(null)
      setDone(`${files.length} dosya "${chosen.title}" siparişine eklendi ✓`)
      if ('caches' in window) await caches.delete('erp-share').catch(() => undefined)
      setFiles([])
    } catch (e) {
      setPct(null)
      setError(e instanceof Error ? e.message : 'Yüklenemedi')
    }
  }

  return (
    <AdminShell title="Video Paylaş">
      <div className="mx-auto max-w-2xl space-y-4">
        <div className="rounded-xl border bg-white p-4 space-y-3">
          <h1 className="flex items-center gap-2 text-lg font-bold"><Video size={20} /> WhatsApp videosunu siparişe ekle</h1>
          <p className="text-sm text-slate-600">
            WhatsApp grubunda videoya basılı tutun → <b>Paylaş</b> → <b>Erhan Flowers ERP</b>. Video buraya gelir; siparişi arayıp seçin.
          </p>
          {info && <div className="rounded bg-slate-50 px-3 py-2 text-xs text-slate-600">Mesaj: {info}</div>}

          {files.length > 0 ? (
            <div className="grid grid-cols-2 gap-2">
              {files.map((f, i) => (
                <div key={i} className="overflow-hidden rounded-lg border bg-black">
                  {f.type.startsWith('image/')
                    ? <img src={previews[i]} alt="" className="h-40 w-full object-contain" />
                    : <video src={previews[i]} controls preload="metadata" className="h-40 w-full object-contain" />}
                  <div className="truncate bg-white px-2 py-1 text-[11px] text-slate-600">{f.name} · {fmtSize(f.size)}</div>
                </div>
              ))}
            </div>
          ) : (
            <button onClick={() => pickRef.current?.click()} className="flex w-full items-center justify-center gap-2 rounded-lg border-2 border-dashed px-4 py-6 text-sm font-semibold text-slate-600">
              <Upload size={18} /> {done ? 'Başka video seç' : 'Video / fotoğraf seç'}
            </button>
          )}
          <input ref={pickRef} type="file" accept="video/*,image/*" multiple className="hidden" onChange={(e) => { setFiles(Array.from(e.target.files ?? [])); setDone(''); e.target.value = '' }} />
        </div>

        {done && (
          <div className="flex items-center gap-2 rounded-xl border border-green-300 bg-green-50 p-4 text-sm font-semibold text-green-800">
            <CheckCircle size={20} /> {done}
          </div>
        )}
        {error && <div className="rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</div>}

        {files.length > 0 && (
          <div className="rounded-xl border bg-white p-4 space-y-3">
            <div className="grid grid-cols-2 gap-2">
              {([['PREP', '📦 Sipariş hazırlık videosu', 'Ürün doğru/sağlam gitti kanıtı'], ['RETURN', '↩️ İade paketi videosu', 'Gelen iade paketinin açılışı']] as const).map(([k, l, h]) => (
                <button key={k} onClick={() => { setTarget(k); setHits(null); setChosen(null) }} className={`rounded-lg border-2 p-3 text-left ${target === k ? 'border-emerald-600 bg-emerald-50' : 'border-slate-200'}`}>
                  <div className="text-sm font-bold">{l}</div>
                  <div className="text-xs text-slate-500">{h}</div>
                </button>
              ))}
            </div>
            <form onSubmit={(e) => { e.preventDefault(); void search() }} className="flex gap-2">
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Müşteri adı, sipariş no, telefon veya ürün adı" className="min-w-0 flex-1 rounded-lg border px-3 py-2.5 text-sm" autoFocus />
              <button disabled={searching} className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white disabled:opacity-50"><Search size={16} /> {searching ? '…' : 'Ara'}</button>
            </form>
            {hits !== null && (hits.length === 0
              ? <div className="text-sm text-slate-500">Sipariş bulunamadı. İsmin bir kısmını ya da sipariş numarasını deneyin.</div>
              : (
                <div className="max-h-80 space-y-1.5 overflow-y-auto">
                  {hits.map((h) => (
                    <button key={h.key} onClick={() => setChosen(h)} className={`w-full rounded-lg border p-2.5 text-left ${chosen?.key === h.key ? 'border-emerald-600 ring-1 ring-emerald-600' : 'hover:border-slate-400'}`}>
                      <div className="flex items-center justify-between gap-2 text-sm font-semibold"><span className="truncate">{h.title}</span>{h.badge && <span className="shrink-0 text-xs text-green-700">{h.badge}</span>}</div>
                      {h.sub && <div className="truncate text-xs text-slate-600">{h.sub}</div>}
                      <div className="text-[11px] text-slate-400">{h.meta}</div>
                    </button>
                  ))}
                </div>
              ))}
            {chosen && (
              <button onClick={() => void send()} disabled={pct !== null} className="w-full rounded-lg bg-emerald-600 py-3 text-base font-bold text-white disabled:opacity-60">
                {pct !== null ? `Yükleniyor… %${pct}` : `${files.length} dosyayı bu siparişe ekle`}
              </button>
            )}
            {pct !== null && <div className="h-2 overflow-hidden rounded bg-slate-200"><div className="h-full bg-emerald-600 transition-all" style={{ width: `${pct}%` }} /></div>}
          </div>
        )}
      </div>
    </AdminShell>
  )
}
