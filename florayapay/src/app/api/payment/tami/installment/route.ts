import { NextRequest, NextResponse } from 'next/server'
import { fetchInstallmentInfo, tamiEnabled } from '@/lib/tami'
import { fetchPayableOrder } from '@/lib/erp-internal'
import { readSiteConfig } from '@/lib/site-config'
import { installmentAllowed, supportsInstallment } from '@/lib/installment'

export const dynamic = 'force-dynamic'

/** Kart (ilk 8 hane) ve sipariş tutarı peşin fiyatına 3 taksite uygun mu? Kart numarasının tamamı buraya gönderilmez. */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const bin = String(body?.bin ?? '')
    const cfg = readSiteConfig()
    if (!tamiEnabled() || !/^\d{8}$/.test(bin) || !cfg.taksit3Aktif) return NextResponse.json({ available: false })
    const order = await fetchPayableOrder(String(body?.orderId ?? ''))
    if (!order || !installmentAllowed(cfg, order.grandTotal)) return NextResponse.json({ available: false })
    const card = supportsInstallment(await fetchInstallmentInfo(bin))
    return NextResponse.json({ available: card !== false, cardRejected: card === false, amount: order.grandTotal })
  } catch (err) {
    console.error('tami installment error:', err)
    return NextResponse.json({ available: false })
  }
}
