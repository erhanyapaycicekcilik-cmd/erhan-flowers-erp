'use client'

import { useEffect, useState } from 'react'
import { api } from '@/lib/api'
import { SHIPMENT_STATUS, openSuratA5, openSuratLabel } from '@/lib/cargo'

type Order = {
  kind: 'web' | 'retail'
  id: number
  key: string
  customerName?: string
  customerPhone?: string
  address?: string
  city?: string
  district?: string
}

/** Web & Telefon sipariş detayında: Sürat'a gönder / takip durumu */
export function SuratShipmentPanel({ order, shipment, onChanged }: { order: Order; shipment?: any; onChanged: () => void }) {
  const [defaults, setDefaults] = useState<{ enabled: boolean; configured?: boolean; defaultDesi: number; defaultKg: number; defaultCargoType: number } | null>(null)
  const [desi, setDesi] = useState('')
  const [kg, setKg] = useState('')
  const [pieces, setPieces] = useState('1')
  const [cargoType, setCargoType] = useState('')
  const [edit, setEdit] = useState(false)
  const [fix, setFix] = useState({ name: '', phone: '', address: '', city: '', district: '' })
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    api<any>('/cargo/surat/settings').then((s) => {
      setDefaults(s)
      setDesi(String(s.defaultDesi ?? 3)); setKg(String(s.defaultKg ?? 2)); setCargoType(String(s.defaultCargoType ?? 3))
    }).catch(() => setDefaults(null))
  }, [])

  useEffect(() => {
    setMsg(null); setEdit(false)
    setFix({ name: order.customerName ?? '', phone: order.customerPhone ?? '', address: order.address ?? '', city: order.city ?? '', district: order.district ?? '' })
  }, [order.key])

  async function send(force = false) {
    setBusy(true); setMsg(null)
    try {
      const r = await api<{ message: string; hasLabel?: boolean; shipment?: { id: number } }>('/cargo/surat/shipments', {
        method: 'POST',
        json: {
          sourceType: order.kind === 'web' ? 'WEB_ORDER' : 'RETAIL_SALE', sourceId: order.id,
          desi: Number(desi), kg: Number(kg), pieces: Number(pieces), cargoType: Number(cargoType), force,
          ...(edit ? fix : {}),
        },
      })
      setMsg({ ok: true, text: r.hasLabel ? `Barkod hazır: ${r.message}` : `Sürat'a iletildi: ${r.message}` })
      onChanged()
      // ERP'nin kendi A5 çıktısı (Sürat kodu barkodlu) otomatik açılır
      if (r.shipment?.id) openSuratA5(r.shipment.id)
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) })
    } finally { setBusy(false) }
  }

  async function track() {
    if (!shipment) return
    setBusy(true); setMsg(null)
    try {
      await api('/cargo/surat/track', { method: 'POST', json: { id: shipment.id } })
      onChanged()
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) })
    } finally { setBusy(false) }
  }

  if (defaults && !defaults.enabled && !shipment) {
    return (
      <div className="mb-4 pb-4 border-b border-gray-100 text-xs text-gray-400">
        🚚 Sürat Kargo entegrasyonu kapalı — <a href="/kargo" className="text-blue-600 hover:underline">Sürat Kargo</a> sekmesinden açılır.
      </div>
    )
  }

  const active = shipment && !['CANCELLED', 'ERROR'].includes(shipment.status)
  const st = shipment ? SHIPMENT_STATUS[shipment.status] ?? { label: shipment.status, color: 'bg-gray-100' } : null

  return (
    <div className="mb-4 pb-4 border-b border-gray-100">
      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">🚚 Sürat Kargo</p>
      {shipment && (
        <div className="text-sm space-y-1 mb-2">
          <div className="flex items-center gap-2 flex-wrap">
            <span className={`text-xs px-2 py-0.5 rounded-full font-semibold ${st!.color}`}>{st!.label}</span>
            <span className="font-mono text-xs text-gray-400">{shipment.orderCode}</span>
          </div>
          {shipment.trackingNumber && (
            <p>Takip no: {shipment.trackingUrl
              ? <a href={shipment.trackingUrl} target="_blank" rel="noreferrer" className="font-mono text-blue-600 hover:underline">{shipment.trackingNumber}</a>
              : <span className="font-mono">{shipment.trackingNumber}</span>}</p>
          )}
          {shipment.statusText && <p className="text-xs text-gray-500">{shipment.statusText}{shipment.location ? ` · ${shipment.location}` : ''}</p>}
          {shipment.receiverName && <p className="text-xs text-gray-500">Teslim alan: {shipment.receiverName}</p>}
          {shipment.lastError && <p className="text-xs text-red-600">{shipment.lastError}</p>}
          <div className="flex gap-2 pt-1 flex-wrap">
            {active && (
              <button onClick={() => openSuratA5(shipment.id)}
                className="text-xs px-2 py-1 rounded bg-red-600 text-white font-semibold hover:bg-red-700">
                🖨️ A5 Sürat çıktısı
              </button>
            )}
            {shipment.labelFormat && (
              <button onClick={() => openSuratLabel(shipment.id).catch((e) => setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }))}
                className="text-xs px-2 py-1 rounded border border-red-200 text-red-700 hover:bg-red-50">
                🏷️ Sürat'ın etiketi{shipment.labelFormat !== 'PDF' ? ` (${shipment.labelFormat})` : ''}
              </button>
            )}
            <button disabled={busy} onClick={track} className="text-xs px-2 py-1 rounded border border-gray-200 hover:bg-gray-50 disabled:opacity-50">🔄 Durumu sorgula</button>
            {shipment.trackingNumber && order.customerPhone && (
              <a target="_blank" rel="noreferrer"
                href={`https://wa.me/${String(order.customerPhone).replace(/\D/g, '').replace(/^0/, '90')}?text=${encodeURIComponent(`Merhaba, siparişiniz Sürat Kargo'ya verildi. Takip no: ${shipment.trackingNumber}${shipment.trackingUrl ? `\n${shipment.trackingUrl}` : ''}`)}`}
                className="text-xs px-2 py-1 rounded border border-green-200 text-green-700 hover:bg-green-50">💬 Takip no gönder</a>
            )}
          </div>
        </div>
      )}

      {!active && (
        <div className="space-y-2">
          <div className="grid grid-cols-4 gap-2 text-xs">
            <label>Tür
              <select className="w-full border rounded px-1 py-1" value={cargoType} onChange={(e) => setCargoType(e.target.value)}>
                <option value="3">Koli</option><option value="2">Mi</option><option value="1">Dosya</option>
              </select>
            </label>
            <label>Desi<input type="number" min={1} className="w-full border rounded px-1 py-1" value={desi} onChange={(e) => setDesi(e.target.value)} /></label>
            <label>Kg<input type="number" min={1} className="w-full border rounded px-1 py-1" value={kg} onChange={(e) => setKg(e.target.value)} /></label>
            <label>Adet<input type="number" min={1} className="w-full border rounded px-1 py-1" value={pieces} onChange={(e) => setPieces(e.target.value)} /></label>
          </div>
          <button onClick={() => setEdit((v) => !v)} className="text-xs text-blue-600 hover:underline">{edit ? 'Alıcı düzeltmesini kapat' : 'Alıcı bilgisini düzelt (il/ilçe/telefon)'}</button>
          {edit && (
            <div className="grid grid-cols-2 gap-2 text-xs">
              <input className="border rounded px-2 py-1 col-span-2" placeholder="Alıcı adı" value={fix.name} onChange={(e) => setFix({ ...fix, name: e.target.value })} />
              <input className="border rounded px-2 py-1" placeholder="Cep telefonu" value={fix.phone} onChange={(e) => setFix({ ...fix, phone: e.target.value })} />
              <input className="border rounded px-2 py-1" placeholder="İl" value={fix.city} onChange={(e) => setFix({ ...fix, city: e.target.value })} />
              <input className="border rounded px-2 py-1" placeholder="İlçe" value={fix.district} onChange={(e) => setFix({ ...fix, district: e.target.value })} />
              <textarea className="border rounded px-2 py-1 col-span-2" rows={2} placeholder="Adres" value={fix.address} onChange={(e) => setFix({ ...fix, address: e.target.value })} />
            </div>
          )}
          <button disabled={busy} onClick={() => send(!!shipment)}
            className="w-full py-2 rounded-lg bg-red-600 text-white text-sm font-semibold hover:bg-red-700 disabled:opacity-50">
            {busy ? 'Gönderiliyor…' : shipment ? "Sürat'a tekrar gönder" : "🚚 Sürat'a Gönder"}
          </button>
        </div>
      )}
      {msg && <p className={`mt-2 text-xs ${msg.ok ? 'text-green-700' : 'text-red-600'}`}>{msg.text}</p>}
    </div>
  )
}
