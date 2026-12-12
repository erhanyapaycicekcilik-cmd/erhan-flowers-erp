'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { AdminShell } from '@/components/AdminShell'
import { OrdersTabs } from '@/components/OrdersTabs'
import { api } from '@/lib/api'
import { SHIPMENT_STATUS, openSuratA5, openSuratLabel } from '@/lib/cargo'

type Settings = {
  enabled: boolean
  env: 'LIVE' | 'TEST'
  username: string
  sendPassword: string
  queryPassword: string
  codePrefix: string
  defaultDesi: number
  defaultKg: number
  defaultCargoType: number
  smsToReceiver: boolean
  autoStatus: boolean
  labelMode: 'NONE' | 'ORTAK_BARKOD'
  configured?: boolean
}

function dt(v?: string | null) {
  return v ? new Date(v).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'
}

export default function KargoPage() {
  const [role, setRole] = useState<string>('')
  const [s, setS] = useState<Settings | null>(null)
  const [rows, setRows] = useState<any[]>([])
  const [status, setStatus] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  async function load() {
    const [me, settings, list] = await Promise.all([
      api<{ role: string }>('/auth/me').catch(() => ({ role: '' })),
      api<Settings>('/cargo/surat/settings').catch(() => null),
      api<any[]>(`/cargo/shipments?limit=200${status ? `&status=${status}` : ''}`).catch(() => []),
    ])
    setRole(me.role)
    setS(settings)
    setRows(Array.isArray(list) ? list : [])
  }
  useEffect(() => { load() }, [status])

  async function run(fn: () => Promise<{ ok?: boolean; message?: string } | unknown>, okText?: string) {
    setBusy(true); setMsg(null)
    try {
      const r = (await fn()) as { ok?: boolean; message?: string; checked?: number; changed?: number }
      if (r && typeof r === 'object' && 'checked' in r) setMsg({ ok: true, text: `${r.checked} gönderi sorgulandı, ${r.changed} gönderide değişiklik var.` })
      else setMsg({ ok: r?.ok !== false, text: r?.message || okText || 'Tamam' })
      await load()
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) })
    } finally { setBusy(false) }
  }

  const isOwner = role === 'OWNER'
  const set = (patch: Partial<Settings>) => setS((cur) => (cur ? { ...cur, ...patch } : cur))

  return (
    <AdminShell title="Siparişler">
      <div className="max-w-7xl mx-auto">
        <OrdersTabs />
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">🚚 Sürat Kargo</h1>
            <p className="text-sm text-gray-500 mt-1">
              Web & Telefon siparişlerinde <b>Sürat&apos;a Gönder</b> denince alıcı bilgisi Sürat&apos;a gider. Kurye okuttuğunda takip no gelir,
              sipariş otomatik <b>Kargoda</b>, teslimde <b>Teslim edildi</b> olur (15 dk&apos;da bir sorgulanır).
            </p>
          </div>
          <div className="flex gap-2">
            <Link href="/web-siparisler" className="text-sm font-semibold px-3 py-1.5 rounded-lg border border-gray-200 hover:bg-gray-50">Siparişlere dön</Link>
            {rows.some((r) => r.status === 'SENT') && (
              <button onClick={() => openSuratA5(rows.filter((r) => r.status === 'SENT').map((r) => r.id))}
                className="text-sm font-semibold px-3 py-1.5 rounded-lg bg-red-600 text-white hover:bg-red-700">🖨️ Kurye bekleyenleri A5 yazdır ({rows.filter((r) => r.status === 'SENT').length})</button>
            )}
            <button disabled={busy} onClick={() => run(() => api('/cargo/surat/track', { method: 'POST', json: {} }))}
              className="text-sm font-semibold px-3 py-1.5 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">🔄 Şimdi sorgula</button>
          </div>
        </div>

        {msg && <div className={`mb-4 rounded-lg px-4 py-2 text-sm ${msg.ok ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'}`}>{msg.text}</div>}

        {s && isOwner && (
          <div className="bg-white rounded-xl border border-gray-200 p-5 mb-6">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-bold text-gray-900">Bağlantı ayarları</h2>
              <label className="flex items-center gap-2 text-sm font-semibold">
                <input type="checkbox" checked={s.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> Entegrasyon açık
              </label>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-sm">
              <label className="block">Kullanıcı adı (cari / müşteri kodu)
                <input className="mt-1 w-full border rounded-lg px-3 py-2" value={s.username} onChange={(e) => set({ username: e.target.value })} />
              </label>
              <label className="block">Kargo gönderim şifresi
                <input type="password" autoComplete="new-password" className="mt-1 w-full border rounded-lg px-3 py-2" value={s.sendPassword}
                  placeholder="Sanal Şube → Entegrasyon Şifre (API)" onChange={(e) => set({ sendPassword: e.target.value })} />
              </label>
              <label className="block">Kargo sorgulama (web servis) şifresi
                <input type="password" autoComplete="new-password" className="mt-1 w-full border rounded-lg px-3 py-2" value={s.queryPassword}
                  placeholder="Boşsa gönderim şifresi kullanılır" onChange={(e) => set({ queryPassword: e.target.value })} />
              </label>
              <label className="block">Ortam
                <select className="mt-1 w-full border rounded-lg px-3 py-2" value={s.env} onChange={(e) => set({ env: e.target.value as Settings['env'] })}>
                  <option value="LIVE">Canlı (api01)</option>
                  <option value="TEST">Test (api02)</option>
                </select>
              </label>
              <label className="block">Sipariş kodu ön eki
                <input className="mt-1 w-full border rounded-lg px-3 py-2" value={s.codePrefix} onChange={(e) => set({ codePrefix: e.target.value })} />
                <span className="text-xs text-gray-400">Sürat&apos;a giden kod: {s.codePrefix || 'EF'}-S-&lt;satış no&gt; / {s.codePrefix || 'EF'}-W-&lt;web sipariş no&gt;</span>
              </label>
              <label className="block">Varsayılan kargo türü
                <select className="mt-1 w-full border rounded-lg px-3 py-2" value={s.defaultCargoType} onChange={(e) => set({ defaultCargoType: Number(e.target.value) })}>
                  <option value={3}>Koli</option><option value={2}>Mi</option><option value={1}>Dosya</option>
                </select>
              </label>
              <label className="block md:col-span-3">Barkod etiketi
                <select className="mt-1 w-full border rounded-lg px-3 py-2" value={s.labelMode ?? 'NONE'} onChange={(e) => set({ labelMode: e.target.value as Settings['labelMode'] })}>
                  <option value="NONE">Şube basar: bilgi Sürat&apos;a gider, etiketi kurye / şube basar</option>
                  <option value="ORTAK_BARKOD">Barkodu ERP basar (Ortak Barkod): takip no + etiket hemen gelir, biz yapıştırırız</option>
                </select>
                <span className="text-xs text-gray-500">
                  &quot;Barkodu ERP basar&quot; için Sürat&apos;ın hesabınıza <b>ortak barkod yetkisi</b> tanımlaması gerekir. Etiketin her yazıcıdan basılması için
                  formatı <b>Base64 (PDF)</b> istemelisiniz; istemezseniz varsayılan EPL (sadece termal etiket yazıcısı).
                </span>
              </label>
              <label className="block">Varsayılan desi
                <input type="number" min={1} className="mt-1 w-full border rounded-lg px-3 py-2" value={s.defaultDesi} onChange={(e) => set({ defaultDesi: Number(e.target.value) })} />
              </label>
              <label className="block">Varsayılan kg
                <input type="number" min={1} className="mt-1 w-full border rounded-lg px-3 py-2" value={s.defaultKg} onChange={(e) => set({ defaultKg: Number(e.target.value) })} />
              </label>
              <div className="space-y-2 pt-5">
                <label className="flex items-center gap-2"><input type="checkbox" checked={s.smsToReceiver} onChange={(e) => set({ smsToReceiver: e.target.checked })} /> Alıcıya SMS (Sürat ek hizmeti)</label>
                <label className="flex items-center gap-2"><input type="checkbox" checked={s.autoStatus} onChange={(e) => set({ autoStatus: e.target.checked })} /> Sipariş durumunu otomatik güncelle</label>
              </div>
            </div>
            <p className="text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2 mt-3">
              ⚠️ Sürat Sanal Şube&apos;deki şifreleri değiştirmeyin: cari kodu başka firmalar da kullanıyor, onların bağlantısı bozulur. Buraya mevcut şifreyi girin.
            </p>
            <div className="flex gap-2 mt-3">
              <button disabled={busy} onClick={() => run(async () => { const r = await api<Settings>('/cargo/surat/settings', { method: 'POST', json: s }); setS(r); return { ok: true } }, 'Kaydedildi.')}
                className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 disabled:opacity-50">Kaydet</button>
              <button disabled={busy} onClick={() => run(() => api('/cargo/surat/test', { method: 'POST', json: {} }))}
                className="px-4 py-2 rounded-lg border border-gray-200 text-sm font-semibold hover:bg-gray-50 disabled:opacity-50">Bağlantıyı test et</button>
            </div>
          </div>
        )}
        {s && !isOwner && !s.configured && (
          <div className="mb-4 rounded-lg bg-amber-50 text-amber-800 px-4 py-2 text-sm">Sürat Kargo bilgileri henüz girilmemiş (sistem sahibi girer).</div>
        )}

        <div className="flex gap-2 mb-3 flex-wrap">
          {[['', 'Tümü'], ...Object.entries(SHIPMENT_STATUS).map(([k, v]) => [k, v.label])].map(([k, l]) => (
            <button key={k} onClick={() => setStatus(k)}
              className={`px-3 py-1.5 rounded-full text-sm font-medium border ${status === k ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-600 border-gray-200'}`}>{l}</button>
          ))}
        </div>

        <div className="bg-white rounded-xl border border-gray-200 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-gray-500 text-xs uppercase">
              <tr>
                <th className="text-left px-3 py-2">Sipariş kodu</th>
                <th className="text-left px-3 py-2">Durum</th>
                <th className="text-left px-3 py-2">Takip no</th>
                <th className="text-left px-3 py-2">Nerede</th>
                <th className="text-left px-3 py-2">Desi / Kg / Adet</th>
                <th className="text-left px-3 py-2">Gönderildi</th>
                <th className="text-left px-3 py-2">Son sorgu</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={8} className="text-center text-gray-400 py-10">Henüz Sürat gönderisi yok</td></tr>}
              {rows.map((r) => {
                const st = SHIPMENT_STATUS[r.status] ?? { label: r.status, color: 'bg-gray-100' }
                return (
                  <tr key={r.id} className="border-t border-gray-100 align-top">
                    <td className="px-3 py-2 font-mono text-xs">{r.orderCode}<div className="text-gray-400">{r.sourceType === 'WEB_ORDER' ? '🌐 Web' : '📞 Telefon/WhatsApp'}</div></td>
                    <td className="px-3 py-2">
                      <span className={`text-xs px-2 py-0.5 rounded-full font-semibold ${st.color}`}>{st.label}</span>
                      {r.statusText && <div className="text-xs text-gray-500 mt-1">{r.statusText}</div>}
                      {r.lastError && <div className="text-xs text-red-600 mt-1">{r.lastError}</div>}
                      {r.receiverName && <div className="text-xs text-gray-500">Teslim alan: {r.receiverName}</div>}
                    </td>
                    <td className="px-3 py-2">{r.trackingNumber ? (r.trackingUrl ? <a href={r.trackingUrl} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline font-mono">{r.trackingNumber}</a> : <span className="font-mono">{r.trackingNumber}</span>) : '—'}</td>
                    <td className="px-3 py-2 text-xs">{r.location ?? '—'}</td>
                    <td className="px-3 py-2 text-xs">{Number(r.desi ?? 0)} / {Number(r.kg ?? 0)} / {r.pieces}</td>
                    <td className="px-3 py-2 text-xs">{dt(r.createdAt)}</td>
                    <td className="px-3 py-2 text-xs">{dt(r.lastCheckedAt)}</td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      {!['CANCELLED', 'ERROR'].includes(r.status) && (
                        <button onClick={() => openSuratA5(r.id)} className="text-xs text-red-600 font-semibold hover:underline mr-2">🖨️ A5</button>
                      )}
                      {r.labelFormat && (
                        <button onClick={() => openSuratLabel(r.id).catch((e) => setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }))} className="text-xs text-red-600 font-semibold hover:underline mr-2">🏷️ Etiket</button>
                      )}
                      <button disabled={busy} onClick={() => run(() => api('/cargo/surat/track', { method: 'POST', json: { id: r.id } }))} className="text-xs text-blue-600 hover:underline mr-2">Sorgula</button>
                      {!r.trackingNumber && !['CANCELLED', 'DELIVERED'].includes(r.status) && (
                        <button disabled={busy} onClick={() => { if (confirm('ERP\'de iptal edilsin mi? (Sürat Sanal Şube\'den de silmeniz gerekir)')) run(() => api(`/cargo/shipments/${r.id}/cancel`, { method: 'POST', json: {} }), 'İptal edildi.') }}
                          className="text-xs text-red-600 hover:underline">İptal</button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </AdminShell>
  )
}
