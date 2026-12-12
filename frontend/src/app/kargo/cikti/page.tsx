'use client'

import { Suspense, useEffect, useRef, useState } from 'react'
import JsBarcode from 'jsbarcode'
import { useSearchParams } from 'next/navigation'
import { api } from '@/lib/api'

const SENDER = {
  name: 'Erhan Flowers',
  address: 'Sarılar Mahallesi Cumhuriyet Caddesi No: 52, Manavgat / Antalya',
  phone: '0544 654 62 20',
}

const CARGO_TYPE: Record<number, string> = { 1: 'Dosya', 2: 'Mi', 3: 'Koli' }

type PrintRow = {
  id: number
  orderCode: string
  trackingNumber: string | null
  createdAt: string
  barcode: string
  barcodeSource: 'SURAT_LABEL' | 'TRACKING' | 'ORDER_CODE'
  arrivalBranch: string | null
  transfer: string | null
  senderBranch: string | null
  receiver: { name: string; phone: string; address: string; city: string; district: string }
  content: string
  cargoType: number | null
  pieces: number | null
  desi: number | null
  kg: number | null
  sms: boolean
  customerCode: string | null
}

function phoneText(p: string) {
  const d = String(p ?? '').replace(/\D/g, '')
  return d.length === 10 ? `0${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6, 8)} ${d.slice(8)}` : p
}

function Barcode({ value, height = 90, width = 2.4 }: { value: string; height?: number; width?: number }) {
  const ref = useRef<SVGSVGElement>(null)
  useEffect(() => {
    if (!ref.current || !value) return
    try {
      JsBarcode(ref.current, value, { format: 'CODE128', width, height, margin: 0, displayValue: false })
    } catch {
      ref.current.innerHTML = ''
    }
  }, [value, height, width])
  return <svg ref={ref} className="barcode-svg" />
}

function A5Page({ row, piece, total }: { row: PrintRow; piece: number; total: number }) {
  const date = new Date(row.createdAt).toLocaleDateString('tr-TR')
  const r = row.receiver
  return (
    <article className="a5-page bg-white shadow-xl">
      <header className="flex items-start justify-between border-b-4 border-red-600 pb-2">
        <div>
          <p className="text-[26px] font-black leading-none tracking-tight text-red-600">SÜRAT KARGO</p>
          <p className="mt-1 text-[11px] text-slate-600">Gönderici ödemeli · {row.customerCode ? `Cari: ${row.customerCode}` : ''}</p>
        </div>
        <div className="text-right text-[11px] leading-tight text-slate-700">
          <p>{date}</p>
          {total > 1 && <p className="text-[20px] font-black text-slate-900">{piece} / {total}</p>}
        </div>
      </header>

      <section className="mt-3 text-center">
        <div className="flex justify-center"><Barcode value={row.barcode} /></div>
        <p className="mt-1 font-mono text-[22px] font-bold tracking-widest">{row.barcode}</p>
        <p className="text-[10px] text-slate-500">
          {row.barcodeSource === 'ORDER_CODE' ? 'Sürat sipariş kodu (Özel Kargo Takip No)' : row.barcodeSource === 'TRACKING' ? 'Sürat takip no' : 'Sürat barkodu'}
        </p>
      </section>

      {row.barcodeSource !== 'ORDER_CODE' ? (
        <section className="mt-2 grid grid-cols-2 gap-2 text-[12px]">
          {row.trackingNumber && row.trackingNumber !== row.barcode && <p><span className="text-slate-500">Takip no: </span><b className="font-mono">{row.trackingNumber}</b></p>}
          <p className="col-start-2 text-right"><span className="text-slate-500">Sipariş kodu: </span><b className="font-mono">{row.orderCode}</b></p>
        </section>
      ) : null}

      {(row.arrivalBranch || row.transfer) && (
        <section className="mt-2 grid grid-cols-2 gap-2 border-y-2 border-slate-900 py-1.5">
          <div><p className="text-[10px] uppercase text-slate-500">Varış şubesi</p><p className="text-[20px] font-black leading-tight">{row.arrivalBranch ?? '—'}</p></div>
          <div><p className="text-[10px] uppercase text-slate-500">Aktarma</p><p className="text-[16px] font-bold leading-tight">{row.transfer ?? '—'}</p></div>
        </section>
      )}

      <section className="mt-3 rounded border-2 border-slate-900 p-3">
        <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Alıcı</p>
        <p className="mt-0.5 text-[22px] font-black leading-tight">{r.name}</p>
        <p className="mt-1 text-[15px] leading-snug">{r.address}</p>
        <p className="mt-1 text-[18px] font-bold">{[r.district, r.city].filter(Boolean).join(' / ').toLocaleUpperCase('tr-TR')}</p>
        <p className="mt-1 text-[15px]">Tel: <b>{phoneText(r.phone)}</b></p>
      </section>

      <section className="mt-2 rounded border border-slate-400 p-2 text-[12px]">
        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Gönderen{row.senderBranch ? ` · Şube: ${row.senderBranch}` : ''}</p>
        <p><b>{SENDER.name}</b> · {SENDER.phone}</p>
        <p className="text-slate-700">{SENDER.address}</p>
      </section>

      <section className="mt-2 grid grid-cols-4 gap-1 text-center text-[11px]">
        <div className="rounded border border-slate-300 p-1"><p className="text-slate-500">Tür</p><p className="text-[15px] font-bold">{CARGO_TYPE[row.cargoType ?? 3] ?? 'Koli'}</p></div>
        <div className="rounded border border-slate-300 p-1"><p className="text-slate-500">Parça</p><p className="text-[15px] font-bold">{total}</p></div>
        <div className="rounded border border-slate-300 p-1"><p className="text-slate-500">Desi</p><p className="text-[15px] font-bold">{row.desi ?? '—'}</p></div>
        <div className="rounded border border-slate-300 p-1"><p className="text-slate-500">Kg</p><p className="text-[15px] font-bold">{row.kg ?? '—'}</p></div>
      </section>

      {row.content && (
        <section className="mt-2 text-[11px] text-slate-700"><b>İçerik:</b> {row.content}</section>
      )}

      <footer className="mt-auto flex items-end justify-between pt-2 text-[10px] text-slate-500">
        <span>Sipariş: <b className="font-mono text-slate-800">{row.orderCode}</b>{row.sms ? ' · Alıcıya SMS' : ''}</span>
        {row.barcodeSource !== 'ORDER_CODE' && <Barcode value={row.orderCode} height={28} width={1.1} />}
      </footer>
    </article>
  )
}

function PrintInner() {
  const params = useSearchParams()
  const ids = params.get('ids') ?? ''
  const auto = params.get('auto') === '1'
  const [rows, setRows] = useState<PrintRow[]>([])
  const [error, setError] = useState('')

  useEffect(() => {
    if (!ids) { setError('Gönderi seçilmedi.'); return }
    api<PrintRow[]>(`/cargo/shipments/print?ids=${encodeURIComponent(ids)}`)
      .then((r) => { setRows(r); if (!r.length) setError('Gönderi bulunamadı.') })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }, [ids])

  useEffect(() => {
    if (auto && rows.length) {
      const t = setTimeout(() => window.print(), 400)
      return () => clearTimeout(t)
    }
  }, [auto, rows])

  if (error) return <div className="mx-auto mt-16 max-w-xl rounded-md border border-red-200 bg-red-50 p-6 text-red-800">{error}</div>
  if (!rows.length) return <div className="p-10 text-center text-slate-600">Çıktı hazırlanıyor…</div>

  return (
    <main className="min-h-screen bg-slate-100 pb-8 text-slate-950">
      <div className="print-toolbar sticky top-0 z-20 flex items-center justify-center gap-3 bg-slate-900 px-4 py-3">
        <button className="rounded-md bg-white px-4 py-2 text-sm font-semibold text-slate-800" onClick={() => window.close()}>Kapat</button>
        <button className="rounded-md bg-red-600 px-5 py-2 text-sm font-bold text-white" onClick={() => window.print()}>🖨️ A5 Sürat çıktısı yazdır</button>
      </div>
      <div className="mx-auto mt-5 flex max-w-[160mm] flex-col items-center gap-5">
        {rows.flatMap((row) => {
          const total = Math.max(1, Math.min(20, Number(row.pieces) || 1))
          return Array.from({ length: total }, (_, i) => <A5Page key={`${row.id}-${i}`} row={row} piece={i + 1} total={total} />)
        })}
      </div>
      <style jsx global>{`
        .a5-page {
          box-sizing: border-box;
          width: 148mm;
          min-height: 210mm;
          padding: 7mm;
          display: flex;
          flex-direction: column;
        }
        .barcode-svg { max-width: 100%; }
        @page { size: A5 portrait; margin: 0; }
        @media print {
          html, body { margin: 0 !important; padding: 0 !important; background: white !important; }
          main { background: white !important; padding: 0 !important; }
          .print-toolbar { display: none !important; }
          main > div { margin: 0 !important; gap: 0 !important; max-width: none !important; }
          .a5-page {
            width: 148mm !important;
            height: 209mm !important;
            min-height: 0 !important;
            box-shadow: none !important;
            overflow: hidden;
            page-break-after: always;
            break-after: page;
          }
          .a5-page:last-child { page-break-after: auto; break-after: auto; }
        }
      `}</style>
    </main>
  )
}

export default function SuratA5PrintPage() {
  return (
    <Suspense fallback={<div className="p-10 text-center text-slate-600">Çıktı hazırlanıyor…</div>}>
      <PrintInner />
    </Suspense>
  )
}
