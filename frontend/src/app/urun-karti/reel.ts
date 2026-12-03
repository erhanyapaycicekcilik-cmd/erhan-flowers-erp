// Ürün Fiyat Kartı → Instagram Reels / WhatsApp Durum için hareketli video (1080×1920, ~10 sn, sessiz).
// Tarayıcıda canvas'a kare kare çizilir ve MediaRecorder ile kaydedilir (MP4 destekleniyorsa MP4, yoksa WebM).
// Müzik Instagram'da eklenir.

import { BG, FONT, drawCover, loadProductImage, roundRect, wrapLines } from './share-image'

export type ReelData = {
  productName: string
  images: string[]
  trendyol: number
  site: number
  shop: number
}

export type ReelAssets = { data: ReelData; photos: HTMLImageElement[]; blurred?: HTMLCanvasElement[] }

export const REEL_W = 1080
export const REEL_H = 1920
export const REEL_SECONDS = 10

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v))
const easeOut = (t: number) => 1 - Math.pow(1 - clamp(t), 3)
/** t anında [start, start+dur] aralığındaki ilerleme (0..1, yumuşak). */
const phase = (t: number, start: number, dur: number) => easeOut((t - start) / dur)

function tl(n: number) {
  return '₺' + Math.round(n).toLocaleString('tr-TR')
}

export async function loadReelAssets(data: ReelData): Promise<ReelAssets> {
  const unique = Array.from(new Set(data.images.filter(Boolean))).slice(0, 3)
  const loaded = await Promise.all(unique.map((src) => loadProductImage(src)))
  const photos = loaded.filter((p): p is HTMLImageElement => !!p)
  return { data, photos, blurred: photos.map(blurBackground) }
}

/** Bulanık arka plan bir kez hazırlanır (her karede blur hesaplamak telefonda kareleri düşürür). */
function blurBackground(img: HTMLImageElement): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = REEL_W / 4
  c.height = REEL_H / 4
  const x = c.getContext('2d')!
  if ('filter' in x) x.filter = 'blur(10px)'
  drawCover(x, img, -25, -25, c.width + 50, c.height + 50)
  return c
}

/** t saniyedeki kareyi çizer (saf fonksiyon: aynı t → aynı kare). */
export function drawReelFrame(ctx: CanvasRenderingContext2D, t: number, assets: ReelAssets) {
  const { data, photos } = assets
  const W = REEL_W
  const H = REEL_H
  ctx.save()
  ctx.fillStyle = BG
  ctx.fillRect(0, 0, W, H)

  // 1) Fotoğraflar: arka planda bulanık büyük hali, üstte kutu içinde yavaş yakınlaşma (Ken Burns) + geçişli değişim
  const photoEnd = 7
  const box = { x: 114, y: 250, w: 852, h: 852 }
  const photoAt = (i: number) => {
    const seg = photoEnd / photos.length
    const s = i * seg
    let alpha = i === 0 ? 1 : clamp((t - s) / 0.6)
    if (t < s || (i < photos.length - 1 && t > s + seg + 0.6)) alpha = 0
    return { alpha, local: clamp((t - s) / (seg + 0.6)) }
  }
  if (photos.length) {
    ctx.save()
    photos.forEach((img, i) => {
      const { alpha } = photoAt(i)
      if (alpha <= 0) return
      ctx.globalAlpha = alpha * 0.55
      const bg = assets.blurred?.[i]
      if (bg) ctx.drawImage(bg, 0, 0, W, H)
      else drawCover(ctx, img, -100, -100, W + 200, H + 200)
    })
    ctx.restore()
    ctx.fillStyle = 'rgba(13,31,20,0.6)'
    ctx.fillRect(0, 0, W, H)

    const intro = phase(t, 0, 0.6)
    const by = box.y + (1 - intro) * 60
    ctx.save()
    ctx.globalAlpha = intro
    roundRect(ctx, box.x, by, box.w, box.h, 44)
    ctx.clip()
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(box.x, by, box.w, box.h)
    photos.forEach((img, i) => {
      const { alpha, local } = photoAt(i)
      if (alpha <= 0) return
      const zoom = 1 + 0.14 * local
      const w = box.w * zoom
      const h = box.h * zoom
      const dx = (i % 2 === 0 ? -1 : 1) * 24 * local
      ctx.globalAlpha = alpha * intro
      drawCover(ctx, img, box.x + (box.w - w) / 2 + dx, by + (box.h - h) / 2, w, h)
    })
    ctx.restore()
  } else {
    ctx.fillStyle = 'rgba(255,255,255,0.15)'
    ctx.font = `360px ${FONT}`
    ctx.textAlign = 'center'
    ctx.fillText('🌿', W / 2, box.y + box.h / 2 + 120)
    ctx.textAlign = 'left'
  }

  // Okunabilirlik için üst ve alt karartma
  const top = ctx.createLinearGradient(0, 0, 0, 360)
  top.addColorStop(0, 'rgba(13,31,20,0.75)')
  top.addColorStop(1, 'rgba(13,31,20,0)')
  ctx.fillStyle = top
  ctx.fillRect(0, 0, W, 360)
  // Son bölüm: arka plan koyulaşır
  const outro = phase(t, 7, 0.8)
  if (outro > 0) {
    ctx.fillStyle = `rgba(13,31,20,${0.97 * outro})`
    ctx.fillRect(0, 0, W, H)
  }

  // 2) Marka
  const brand = phase(t, 0.2, 0.6)
  ctx.globalAlpha = brand
  ctx.fillStyle = '#ffffff'
  ctx.font = `800 44px ${FONT}`
  ctx.textAlign = 'center'
  ctx.fillText('ERHAN FLOWERS', W / 2, 150 - (1 - brand) * 30)
  ctx.font = `600 28px ${FONT}`
  ctx.fillStyle = 'rgba(255,255,255,0.75)'
  ctx.fillText('Yapay Çiçek & Bitki', W / 2, 196 - (1 - brand) * 30)
  ctx.textAlign = 'left'
  ctx.globalAlpha = 1

  // 3) Ürün adı + fiyatlar (Reels alt ve sağ arayüzünden uzak: x 64..940, y < 1500)
  const left = 64
  const width = W - left * 2
  const info = 1 - outro
  if (info > 0) {
    const nameIn = phase(t, 0.6, 0.7)
    ctx.globalAlpha = nameIn * info
    ctx.fillStyle = '#ffffff'
    ctx.font = `800 54px ${FONT}`
    const nameLines = wrapLines(ctx, data.productName.replace(/^[\s\-–•.]+/, ''), width, 2)
    let y = 1178 + (1 - nameIn) * 40
    for (const line of nameLines) {
      ctx.fillText(line, left, y)
      y += 64
    }
    ctx.globalAlpha = 1

    let rowY = 1178 + nameLines.length * 64 - 20
    const row = (start: number, label: string, price: number, opts: { color: string; fill: string; big?: boolean; strike?: boolean; note?: string }) => {
      const p = phase(t, start, 0.5)
      if (p <= 0) return
      const h = opts.big ? 130 : 90
      ctx.globalAlpha = p * info
      const x = left - (1 - p) * 120
      roundRect(ctx, x, rowY, width, h, 26)
      ctx.fillStyle = opts.fill
      ctx.fill()
      ctx.fillStyle = opts.color
      ctx.font = `700 ${opts.big ? 34 : 30}px ${FONT}`
      ctx.fillText(label, x + 36, opts.note ? rowY + 56 : rowY + h / 2 + 11)
      if (opts.note) {
        ctx.font = `700 28px ${FONT}`
        ctx.fillStyle = '#ffffff'
        ctx.fillText(opts.note, x + 36, rowY + 98)
      }
      const size = opts.big ? 70 : 46
      ctx.font = `800 ${size}px ${FONT}`
      const text = tl(price)
      const tw = ctx.measureText(text).width
      // büyük fiyat hafif "zıplar"
      const pop = opts.big ? 1 + 0.12 * Math.sin(clamp((t - start) / 0.5) * Math.PI) : 1
      ctx.save()
      ctx.translate(x + width - 36 - tw / 2, rowY + h / 2)
      ctx.scale(pop, pop)
      ctx.fillStyle = opts.strike ? 'rgba(255,255,255,0.65)' : '#ffffff'
      ctx.textAlign = 'center'
      ctx.fillText(text, 0, size / 3)
      if (opts.strike) {
        ctx.strokeStyle = 'rgba(255,255,255,0.8)'
        ctx.lineWidth = 5
        ctx.beginPath()
        ctx.moveTo(-tw / 2 - 6, 0)
        ctx.lineTo(tw / 2 + 6, 0)
        ctx.stroke()
      }
      ctx.restore()
      ctx.globalAlpha = 1
      rowY += h + 14
    }
    if (data.trendyol > 0 && data.site > 0) {
      row(1.6, 'Trendyol', data.trendyol, { color: '#f5a855', fill: 'rgba(40,28,12,0.85)', strike: true })
    }
    if (data.site > 0) {
      const pct = data.trendyol > data.site ? Math.round((1 - data.site / data.trendyol) * 100) : 0
      row(2.4, 'erhanflowers.com', data.site, { color: '#9be3ad', fill: 'rgba(31,92,52,0.92)', big: true, note: pct ? `%${pct} daha uygun` : undefined })
    }
    if (data.shop > 0) {
      row(3.3, 'Dükkanda', data.shop, { color: '#e5e5e5', fill: 'rgba(30,40,34,0.88)' })
    }
  }

  // 4) Kapanış: çağrı
  if (outro > 0) {
    const cta = phase(t, 7.3, 0.7)
    ctx.globalAlpha = cta
    ctx.textAlign = 'center'
    if (photos[0]) {
      const size = 520
      const px = (W - size) / 2
      const py = 330 + (1 - cta) * 40
      ctx.save()
      roundRect(ctx, px, py, size, size, 40)
      ctx.clip()
      drawCover(ctx, photos[0], px, py, size, size)
      ctx.restore()
    }
    ctx.fillStyle = '#ffffff'
    ctx.font = `800 70px ${FONT}`
    ctx.fillText('Hemen sipariş ver', W / 2, 1000)
    if (data.site > 0) {
      ctx.font = `800 96px ${FONT}`
      ctx.fillStyle = '#9be3ad'
      ctx.fillText(tl(data.site), W / 2, 1120)
    }
    const btn = phase(t, 7.8, 0.6)
    ctx.globalAlpha = btn
    roundRect(ctx, (W - 760) / 2, 1190, 760, 110, 55)
    ctx.fillStyle = '#ffffff'
    ctx.fill()
    ctx.fillStyle = BG
    ctx.font = `800 46px ${FONT}`
    ctx.fillText('www.erhanflowers.com', W / 2, 1262)
    ctx.fillStyle = 'rgba(255,255,255,0.85)'
    ctx.font = `600 34px ${FONT}`
    ctx.fillText('Link profilimizde · DM\'den sipariş', W / 2, 1380)
    ctx.fillText('Dükkan: Sarılar, Manavgat', W / 2, 1430)
    ctx.textAlign = 'left'
    ctx.globalAlpha = 1
  }
  ctx.restore()
}

function pickMime(): string {
  const options = ['video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
  return options.find((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) ?? ''
}

/** Videoyu gerçek zamanlı kaydeder (~10 sn sürer). */
export async function recordReel(assets: ReelAssets, onProgress?: (p: number) => void): Promise<{ blob: Blob; ext: 'mp4' | 'webm' }> {
  if (typeof MediaRecorder === 'undefined') throw new Error('Bu tarayıcı video kaydını desteklemiyor. Chrome ile deneyin.')
  if (typeof document !== 'undefined' && document.fonts?.ready) await document.fonts.ready.catch(() => undefined)
  const canvas = document.createElement('canvas')
  canvas.width = REEL_W
  canvas.height = REEL_H
  const ctx = canvas.getContext('2d')!
  drawReelFrame(ctx, 0, assets)

  const mime = pickMime()
  const stream = canvas.captureStream(30)
  const recorder = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 8_000_000 })
  const chunks: BlobPart[] = []
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data) }
  const done = new Promise<void>((resolve) => { recorder.onstop = () => resolve() })

  recorder.start(250)
  const start = performance.now()
  await new Promise<void>((resolve) => {
    const tick = () => {
      const t = (performance.now() - start) / 1000
      drawReelFrame(ctx, Math.min(t, REEL_SECONDS), assets)
      onProgress?.(clamp(t / REEL_SECONDS))
      if (t >= REEL_SECONDS) { resolve(); return }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  recorder.stop()
  await done
  stream.getTracks().forEach((tr) => tr.stop())
  const type = recorder.mimeType || mime || 'video/webm'
  return { blob: new Blob(chunks, { type: type.split(';')[0] }), ext: type.includes('mp4') ? 'mp4' : 'webm' }
}
