import { apiBaseUrl, getStoredToken } from '@/lib/api'

/** Sürat Kargo gönderi durumları (backend cargo_shipments.status) */
export const SHIPMENT_STATUS: Record<string, { label: string; color: string }> = {
  SENT: { label: "Sürat'a iletildi · kurye bekleniyor", color: 'bg-amber-100 text-amber-800' },
  IN_TRANSIT: { label: 'Kargoda', color: 'bg-indigo-100 text-indigo-800' },
  DELIVERED: { label: 'Teslim edildi', color: 'bg-green-100 text-green-800' },
  RETURNING: { label: 'İade sürecinde', color: 'bg-orange-100 text-orange-800' },
  RETURNED: { label: 'İade bize döndü', color: 'bg-red-100 text-red-800' },
  CANCELLED: { label: 'İptal', color: 'bg-gray-100 text-gray-600' },
  ERROR: { label: 'Hata', color: 'bg-red-100 text-red-700' },
}


/** Sürat barkod etiketini açar: PDF yeni sekmede (yazdır), ZPL/EPL termal yazıcı dosyası olarak iner */
export async function openSuratLabel(shipmentId: number) {
  const token = getStoredToken()
  const res = await fetch(`${apiBaseUrl}/cargo/shipments/${shipmentId}/label`, {
    credentials: 'include',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  if (!res.ok) {
    let msg = `Etiket alınamadı (${res.status})`
    try { const j = await res.json(); if (j?.message) msg = String(j.message) } catch {}
    throw new Error(msg)
  }
  const type = res.headers.get('Content-Type') ?? ''
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'surat-etiket'
  const url = URL.createObjectURL(await res.blob())
  if (type.includes('pdf')) {
    const w = window.open(url, '_blank')
    if (!w) { const a = document.createElement('a'); a.href = url; a.download = name; a.click() }
  } else {
    const a = document.createElement('a'); a.href = url; a.download = name; a.click()
  }
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}

/** ERP'nin kendi A5 Sürat çıktısı (Sürat kodu barkodlu) — yeni sekmede açılır, otomatik yazdırır */
export function openSuratA5(ids: number | number[]) {
  const list = (Array.isArray(ids) ? ids : [ids]).filter(Boolean).join(',')
  if (list) window.open(`/kargo/cikti?ids=${list}&auto=1`, '_blank')
}
