import * as fs from 'fs'
import { basename } from 'path'
import type { PrismaService } from '../prisma/prisma.service'

/**
 * Kargo hasar tutanağını WhatsApp'tan gönderme.
 * - META: WhatsApp Business Cloud API (PDF belge olarak). İşletme hattının numarayla son 24 saatte yazışması yoksa
 *   onaylı şablon gerekir (başlığı "Belge" olan, gövdesinde 1 değişken {{1}} olan şablon).
 * - CALLMEBOT: ücretsiz bildirim servisi; PDF bağlantısı metin mesajı olarak gider.
 */
export const RETURN_WHATSAPP_KEY = 'return_whatsapp_settings'
export type ReturnWhatsappSettings = {
  provider: 'OFF' | 'META' | 'CALLMEBOT'
  to: string
  autoSend: boolean
  /** Tutanak e-postası alıcıları (virgülle); boşsa sunucudaki NOTIFY_EMAIL */
  emails: string
  emailAuto: boolean
  metaToken: string
  metaPhoneNumberId: string
  metaTemplate: string
  metaTemplateLang: string
  callmebotApiKey: string
}
export const DEFAULT_RETURN_WHATSAPP: ReturnWhatsappSettings = {
  provider: 'OFF', to: '905385245453', autoSend: true, emails: '', emailAuto: true, metaToken: '', metaPhoneNumberId: '', metaTemplate: '', metaTemplateLang: 'tr', callmebotApiKey: '',
}

export function normalizePhone(v: string) {
  let d = String(v ?? '').replace(/\D/g, '')
  if (d.startsWith('00')) d = d.slice(2)
  if (d.length === 10 && d.startsWith('5')) d = `90${d}`
  if (d.length === 11 && d.startsWith('05')) d = `9${d}`
  return d
}

export async function readReturnWhatsapp(prisma: PrismaService): Promise<ReturnWhatsappSettings> {
  const row = await prisma.appSetting.findUnique({ where: { key: RETURN_WHATSAPP_KEY } })
  let saved: Partial<ReturnWhatsappSettings> = {}
  try { saved = row ? JSON.parse(row.value) : {} } catch { saved = {} }
  return { ...DEFAULT_RETURN_WHATSAPP, ...saved }
}

export function maskWhatsapp(s: ReturnWhatsappSettings) {
  const mask = (v: string) => (v ? `••••${v.slice(-4)}` : '')
  return { ...s, metaToken: mask(s.metaToken), callmebotApiKey: mask(s.callmebotApiKey) }
}

export async function saveReturnWhatsapp(prisma: PrismaService, body: Partial<ReturnWhatsappSettings>) {
  const cur = await readReturnWhatsapp(prisma)
  const next: ReturnWhatsappSettings = { ...cur }
  if (body.provider && ['OFF', 'META', 'CALLMEBOT'].includes(body.provider)) next.provider = body.provider
  if (typeof body.to === 'string') next.to = normalizePhone(body.to)
  if (typeof body.autoSend === 'boolean') next.autoSend = body.autoSend
  if (typeof body.emailAuto === 'boolean') next.emailAuto = body.emailAuto
  if (typeof body.emails === 'string') next.emails = body.emails.split(/[,;\s]+/).map((x) => x.trim()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)).join(', ')
  for (const k of ['metaPhoneNumberId', 'metaTemplate', 'metaTemplateLang'] as const) if (typeof body[k] === 'string') next[k] = body[k]!.trim()
  // Maskeli değer geri gelirse eskisini koru
  for (const k of ['metaToken', 'callmebotApiKey'] as const) {
    const v = body[k]
    if (typeof v === 'string' && !v.startsWith('••••')) next[k] = v.trim()
  }
  await prisma.appSetting.upsert({
    where: { key: RETURN_WHATSAPP_KEY },
    create: { key: RETURN_WHATSAPP_KEY, value: JSON.stringify(next) },
    update: { value: JSON.stringify(next) },
  })
  return maskWhatsapp(next)
}

const GRAPH = 'https://graph.facebook.com/v19.0'

async function graphError(res: Response) {
  const t = await res.text().catch(() => '')
  try {
    const j = JSON.parse(t)
    return `${j?.error?.message ?? t}${j?.error?.code ? ` (kod ${j.error.code})` : ''}`.slice(0, 300)
  } catch { return t.slice(0, 300) }
}

export async function sendReturnReportWhatsapp(
  s: ReturnWhatsappSettings,
  input: { pdfPath: string; filename: string; caption: string; publicUrl: string; media?: Array<{ path: string; name: string; mime: string; size: number; url: string }> },
): Promise<{ ok: boolean; message: string }> {
  const to = normalizePhone(s.to)
  if (!to) return { ok: false, message: 'WhatsApp numarası girilmemiş' }
  if (s.provider === 'OFF') return { ok: false, message: 'WhatsApp gönderimi kapalı (İadeler → WhatsApp Ayarları)' }

  if (s.provider === 'CALLMEBOT') {
    if (!s.callmebotApiKey) return { ok: false, message: 'CallMeBot API anahtarı girilmemiş' }
    const url = new URL('https://api.callmebot.com/whatsapp.php')
    url.searchParams.set('phone', `+${to}`)
    const mediaLines = (input.media ?? []).map((m, i) => `${/^image\//.test(m.mime) ? 'Fotoğraf' : 'Video'} ${i + 1}: ${m.url}`).join('\n')
    url.searchParams.set('text', `${input.caption}\n\nTutanak (PDF): ${input.publicUrl}${mediaLines ? `\n${mediaLines}` : ''}`)
    url.searchParams.set('apikey', s.callmebotApiKey)
    const res = await fetch(url, { signal: AbortSignal.timeout(30000) })
    const text = await res.text().catch(() => '')
    const plain = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    if (!res.ok || /error|invalid/i.test(plain)) return { ok: false, message: `CallMeBot: HTTP ${res.status} ${plain.slice(0, 200)}` }
    return { ok: true, message: `WhatsApp'a gönderildi (+${to}, bağlantı olarak)` }
  }

  // META Cloud API
  if (!s.metaToken || !s.metaPhoneNumberId) return { ok: false, message: 'WhatsApp Cloud API bilgileri (token, telefon numarası ID) girilmemiş' }
  const auth = { Authorization: `Bearer ${s.metaToken}` }
  const form = new FormData()
  form.append('messaging_product', 'whatsapp')
  form.append('type', 'application/pdf')
  form.append('file', new Blob([new Uint8Array(fs.readFileSync(input.pdfPath))], { type: 'application/pdf' }), basename(input.filename))
  const up = await fetch(`${GRAPH}/${s.metaPhoneNumberId}/media`, { method: 'POST', headers: auth, body: form, signal: AbortSignal.timeout(60000) })
  if (!up.ok) return { ok: false, message: `WhatsApp dosya yükleme hatası: ${await graphError(up)}` }
  const mediaId = String(((await up.json().catch(() => ({}))) as { id?: string }).id ?? '')
  if (!mediaId) return { ok: false, message: 'WhatsApp dosya kimliği alınamadı' }

  const send = (payload: Record<string, unknown>) => fetch(`${GRAPH}/${s.metaPhoneNumberId}/messages`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to, ...payload }),
    signal: AbortSignal.timeout(30000),
  })
  const doc = { id: mediaId, filename: input.filename }
  if (s.metaTemplate) {
    const res = await send({
      type: 'template',
      template: {
        name: s.metaTemplate,
        language: { code: s.metaTemplateLang || 'tr' },
        components: [
          { type: 'header', parameters: [{ type: 'document', document: doc }] },
          { type: 'body', parameters: [{ type: 'text', text: input.caption.replace(/\s+/g, ' ').slice(0, 900) }] },
        ],
      },
    })
    if (!res.ok) return { ok: false, message: `WhatsApp şablon mesajı gönderilemedi: ${await graphError(res)}` }
    return { ok: true, message: `WhatsApp'a gönderildi (+${to}, PDF${await sendMetaMedia(s, to, input.media ?? [])})` }
  }
  const res = await send({ type: 'document', document: { ...doc, caption: input.caption.slice(0, 1000) } })
  if (!res.ok) {
    const err = await graphError(res)
    return { ok: false, message: `WhatsApp gönderilemedi: ${err}${/131047|24/.test(err) ? ' — 24 saat kuralı: ayarlara onaylı şablon adı girin' : ''}` }
  }
  return { ok: true, message: `WhatsApp'a gönderildi (+${to}, PDF${await sendMetaMedia(s, to, input.media ?? [])})` }
}

/** Cloud API: video/fotoğrafları ayrı mesaj olarak gönder (video ≤ 16 MB, büyükse bağlantı metni) */
async function sendMetaMedia(s: ReturnWhatsappSettings, to: string, media: Array<{ path: string; name: string; mime: string; size: number; url: string }>) {
  if (!media.length) return ''
  const auth = { Authorization: `Bearer ${s.metaToken}` }
  let sent = 0
  const links: string[] = []
  for (const m of media) {
    const isImage = /^image\//.test(m.mime)
    if (m.size > (isImage ? 5 : 16) * 1024 * 1024 || !fs.existsSync(m.path)) { links.push(m.url); continue }
    try {
      const form = new FormData()
      form.append('messaging_product', 'whatsapp')
      form.append('type', m.mime)
      form.append('file', new Blob([new Uint8Array(fs.readFileSync(m.path))], { type: m.mime }), m.name)
      const up = await fetch(`${GRAPH}/${s.metaPhoneNumberId}/media`, { method: 'POST', headers: auth, body: form, signal: AbortSignal.timeout(120000) })
      const id = up.ok ? String(((await up.json().catch(() => ({}))) as { id?: string }).id ?? '') : ''
      if (!id) { links.push(m.url); continue }
      const res = await fetch(`${GRAPH}/${s.metaPhoneNumberId}/messages`, {
        method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', to, type: isImage ? 'image' : 'video', [isImage ? 'image' : 'video']: { id } }),
        signal: AbortSignal.timeout(30000),
      })
      if (res.ok) sent += 1; else links.push(m.url)
    } catch { links.push(m.url) }
  }
  if (links.length) {
    await fetch(`${GRAPH}/${s.metaPhoneNumberId}/messages`, {
      method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body: `Videolar:\n${links.join('\n')}` } }),
      signal: AbortSignal.timeout(30000),
    }).catch(() => undefined)
  }
  return ` + ${sent} video/foto${links.length ? `, ${links.length} bağlantı` : ''}`
}
