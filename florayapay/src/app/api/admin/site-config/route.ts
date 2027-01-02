import { NextRequest, NextResponse } from 'next/server'
import { isAdmin } from '@/lib/require-admin'
import { readSiteConfig, writeSiteConfig } from '@/lib/site-config'

export async function GET() {
  try {
    const config = readSiteConfig()
    // Promosyon kodları sadece yönetici oturumuna gösterilir (herkese açık site ayarlarından çıkarılır)
    if (!(await isAdmin())) {
      const { promoCodes: _hidden, ...publicConfig } = config
      void _hidden
      return NextResponse.json(publicConfig)
    }
    return NextResponse.json(config)
  } catch {
    return NextResponse.json({ error: 'Okunamadı' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: 'Yetkisiz' }, { status: 401 })
  }
  try {
    const body = await req.json()
    writeSiteConfig(body)
    return NextResponse.json({ ok: true })
  } catch {
    return NextResponse.json({ error: 'Yazılamadı' }, { status: 500 })
  }
}
