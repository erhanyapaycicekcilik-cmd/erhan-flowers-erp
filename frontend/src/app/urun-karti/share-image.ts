// Ürün Fiyat Kartı → paylaşılabilir PNG (Instagram / WhatsApp durum = 1080×1920, gönderi = 1080×1080).
// html2canvas yerine doğrudan canvas'a çizilir; ürün fotoğrafı backend'den (/product-center/card-image)
// aynı kaynaktan alınır, böylece Trendyol CDN görselleri tuvali "kirletmez" ve PNG alınabilir.

import { apiBaseUrl, getStoredToken } from '@/lib/api'

export type ShareFormat = 'story' | 'post'

export type ShareCardData = {
  productName: string
  modelCode?: string
  image?: string | null
  trendyol: number
  site: number
  shop: number
}

export const BG = '#0d1f14'
export const FONT = "'DM Sans', 'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"

function fmt(n: number) {
  return '₺' + Math.round(n).toLocaleString('tr-TR')
}

export async function loadProductImage(src: string | null | undefined): Promise<HTMLImageElement | null> {
  if (!src) return null
  try {
    const token = getStoredToken()
    const res = await fetch(`${apiBaseUrl}/product-center/card-image?url=${encodeURIComponent(src)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      credentials: 'include',
    })
    if (!res.ok) return null
    const url = URL.createObjectURL(await res.blob())
    const img = new Image()
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('image'))
      img.src = url
    })
    return img
  } catch {
    return null
  }
}

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

/** Görseli kutuya "cover" gibi yerleştirir (taşanı kırpar). */
export function drawCover(ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, w: number, h: number) {
  const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight)
  const sw = w / scale
  const sh = h / scale
  const sx = (img.naturalWidth - sw) / 2
  const sy = (img.naturalHeight - sh) / 2
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h)
}

export function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let line = ''
  for (const word of words) {
    const test = line ? `${line} ${word}` : word
    if (ctx.measureText(test).width <= maxWidth || !line) {
      line = test
    } else {
      lines.push(line)
      line = word
    }
  }
  if (line) lines.push(line)
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines)
    let last = kept[maxLines - 1]
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1)
    kept[maxLines - 1] = `${last.trimEnd()}…`
    return kept
  }
  return lines
}

type Row = { label: string; price: number; dot: string; fill: string; big?: boolean; strike?: boolean; note?: string }

export async function renderShareImage(data: ShareCardData, format: ShareFormat): Promise<Blob> {
  if (typeof document !== 'undefined' && document.fonts?.ready) await document.fonts.ready.catch(() => undefined)
  const W = 1080
  const H = format === 'story' ? 1920 : 1080
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')!
  ctx.textBaseline = 'alphabetic'

  ctx.fillStyle = BG
  ctx.fillRect(0, 0, W, H)

  const img = await loadProductImage(data.image)
  const pad = 64

  // Fotoğraf alanı
  const photoX = format === 'story' ? pad : pad
  const photoY = format === 'story' ? 150 : pad
  const photoW = format === 'story' ? W - pad * 2 : 520
  const photoH = format === 'story' ? 800 : H - pad * 2
  ctx.save()
  roundRect(ctx, photoX, photoY, photoW, photoH, 36)
  ctx.clip()
  ctx.fillStyle = '#1a2e1e'
  ctx.fillRect(photoX, photoY, photoW, photoH)
  if (img) {
    drawCover(ctx, img, photoX, photoY, photoW, photoH)
  } else {
    ctx.fillStyle = 'rgba(255,255,255,0.25)'
    ctx.font = `200px ${FONT}`
    ctx.textAlign = 'center'
    ctx.fillText('🌿', photoX + photoW / 2, photoY + photoH / 2 + 70)
    ctx.textAlign = 'left'
  }
  ctx.restore()

  // Üst marka
  if (format === 'story') {
    ctx.fillStyle = 'rgba(255,255,255,0.85)'
    ctx.font = `700 40px ${FONT}`
    ctx.textAlign = 'center'
    ctx.fillText('ERHAN FLOWERS', W / 2, 100)
    ctx.textAlign = 'left'
  }

  // Bilgi alanı
  const infoX = format === 'story' ? pad : photoX + photoW + 48
  const infoW = format === 'story' ? W - pad * 2 : W - infoX - pad
  let y = format === 'story' ? photoY + photoH + 90 : pad + 40

  if (format === 'post') {
    ctx.fillStyle = 'rgba(255,255,255,0.55)'
    ctx.font = `700 28px ${FONT}`
    ctx.fillText('ERHAN FLOWERS', infoX, y)
    y += 64
  }

  const nameSize = format === 'story' ? 56 : 40
  ctx.fillStyle = '#ffffff'
  ctx.font = `700 ${nameSize}px ${FONT}`
  for (const line of wrapLines(ctx, data.productName, infoW, format === 'story' ? 2 : 4)) {
    ctx.fillText(line, infoX, y)
    y += nameSize * 1.25
  }
  y += format === 'story' ? 30 : 24

  const rows: Row[] = []
  if (data.trendyol > 0) rows.push({ label: 'Trendyol', price: data.trendyol, dot: '#f5a855', fill: 'rgba(242,122,26,0.14)', strike: data.site > 0 })
  if (data.site > 0) rows.push({ label: 'erhanflowers.com', price: data.site, dot: '#7ec893', fill: 'rgba(74,140,92,0.28)', big: true, note: data.trendyol > data.site ? `%${Math.round((1 - data.site / data.trendyol) * 100)} daha uygun` : undefined })
  if (data.shop > 0) rows.push({ label: 'Dükkanda', price: data.shop, dot: '#d9d9d9', fill: 'rgba(255,255,255,0.08)' })

  const stacked = format === 'post' // kare görselde dar sütun: etiket üstte, fiyat altta
  const rowH = stacked ? 128 : 116
  const gap = stacked ? 16 : 18
  for (const row of rows) {
    const noteBelow = stacked && !!row.note
    const h = (row.big ? rowH + 20 : rowH) + (noteBelow ? 36 : 0)
    roundRect(ctx, infoX, y, infoW, h, 24)
    ctx.fillStyle = row.fill
    ctx.fill()
    ctx.strokeStyle = `${row.dot}44`
    ctx.lineWidth = 2
    ctx.stroke()

    const labelSize = stacked ? 24 : 34
    const priceSize = row.big ? (stacked ? 54 : 64) : (stacked ? 44 : 46)
    const labelY = stacked ? y + 44 : (row.note ? y + h / 2 - 4 : y + h / 2 + labelSize / 3)
    const dotY = stacked ? labelY - labelSize / 3 : y + h / 2

    ctx.fillStyle = row.dot
    ctx.beginPath()
    ctx.arc(infoX + 36, dotY, 9, 0, Math.PI * 2)
    ctx.fill()

    ctx.font = `700 ${labelSize}px ${FONT}`
    ctx.fillStyle = row.dot
    ctx.fillText(row.label, infoX + 62, labelY)
    if (row.note) {
      ctx.font = `600 ${labelSize - (stacked ? 4 : 8)}px ${FONT}`
      ctx.fillStyle = 'rgba(255,255,255,0.75)'
      if (stacked) {
        ctx.fillText(row.note, infoX + 62, y + h - 26)
      } else {
        ctx.fillText(row.note, infoX + 62, labelY + labelSize + 4)
      }
    }

    ctx.font = `800 ${priceSize}px ${FONT}`
    const priceText = fmt(row.price)
    const tw = ctx.measureText(priceText).width
    const px = stacked ? infoX + 62 : infoX + infoW - 32 - tw
    const py = stacked ? y + h - 26 - (noteBelow ? 36 : 0) : y + h / 2 + priceSize / 3
    ctx.fillStyle = row.strike ? 'rgba(255,255,255,0.6)' : '#ffffff'
    ctx.fillText(priceText, px, py)
    if (row.strike) {
      ctx.strokeStyle = 'rgba(255,255,255,0.7)'
      ctx.lineWidth = 4
      ctx.beginPath()
      ctx.moveTo(px - 4, py - priceSize / 3)
      ctx.lineTo(px + tw + 4, py - priceSize / 3)
      ctx.stroke()
    }
    y += h + gap
  }

  // Hikâye: Instagram "Bağlantı" çıkartmasının konacağı yer (resim tıklanamaz, tıklanan çıkartmadır)
  if (format === 'story') {
    const by = Math.max(y + 10, 1660)
    const bw = 720
    const bx = (W - bw) / 2
    roundRect(ctx, bx, by, bw, 96, 48)
    ctx.fillStyle = '#ffffff'
    ctx.fill()
    ctx.fillStyle = BG
    ctx.font = `800 36px ${FONT}`
    ctx.textAlign = 'center'
    ctx.fillText('Satın al → bağlantıya dokun', W / 2, by + 61)
    ctx.textAlign = 'left'
  }

  // Alt bilgi
  const footY = format === 'story' ? H - 70 : H - pad
  ctx.fillStyle = 'rgba(255,255,255,0.55)'
  ctx.font = `600 ${format === 'story' ? 32 : 24}px ${FONT}`
  if (format === 'story') {
    ctx.textAlign = 'center'
    ctx.fillText('www.erhanflowers.com  ·  Sarılar, Manavgat', W / 2, footY)
    ctx.textAlign = 'left'
  } else {
    ctx.fillText('www.erhanflowers.com', infoX, footY - 36)
    ctx.fillText('Sarılar, Manavgat', infoX, footY)
  }
  if (data.modelCode) {
    ctx.fillStyle = 'rgba(255,255,255,0.3)'
    ctx.font = `500 22px ${FONT}`
    ctx.textAlign = 'right'
    ctx.fillText(data.modelCode, W - pad, format === 'story' ? footY + 44 : footY)
    ctx.textAlign = 'left'
  }

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Görsel oluşturulamadı.'))), 'image/png')
  })
}

/** Telefonda paylaş menüsünü açar (Instagram, WhatsApp...). Desteklenmiyorsa false döner. */
export async function shareImage(blob: Blob, fileName: string, text?: string): Promise<boolean> {
  const file = new File([blob], fileName, { type: blob.type || 'image/png' })
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean }
  if (!nav.share || !nav.canShare?.({ files: [file] })) return false
  try {
    await nav.share({ files: [file], ...(text ? { text } : {}) })
  } catch (err) {
    if ((err as Error)?.name !== 'AbortError') throw err
  }
  return true
}

export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}
