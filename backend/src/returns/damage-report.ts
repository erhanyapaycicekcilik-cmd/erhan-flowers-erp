import * as fs from 'fs'
import { join } from 'path'
import { execFile } from 'child_process'
import PDFDocument = require('pdfkit')

/** Kargo hasar / eksik tespit tutanağı (kargo firmasına itiraz için) */
export const DAMAGE_TYPES: Record<string, { label: string; sentence: string }> = {
  KIRIK: { label: 'Ürün kırık', sentence: 'ürünün KIRIK olarak teslim edildiği' },
  HASARLI: { label: 'Ürün ezik / hasarlı', sentence: 'ürünün EZİK / HASARLI olarak teslim edildiği' },
  EKSIK: { label: 'Eksik ürün / parça', sentence: 'paket içeriğinin EKSİK olduğu' },
  YANLIS: { label: 'Yanlış / farklı ürün', sentence: 'pakette sipariş edilenden FARKLI bir ürün bulunduğu' },
  BOS: { label: 'Koli boş geldi', sentence: 'kolinin BOŞ olarak teslim edildiği' },
  KOLI: { label: 'Koli yırtık / açılmış', sentence: 'dış kolinin YIRTIK / AÇILMIŞ olarak teslim edildiği' },
}

export type DamageReportInput = {
  reportNo: string
  store: 'ERHAN' | 'FLORA'
  platform: string
  orderNumber: string
  claimId?: string | null
  customerName?: string | null
  cargoCompany: string
  trackingNumber?: string | null
  receivedAt: Date
  type: string
  description?: string
  items: Array<{ name: string; qty: number; barcode?: string | null }>
  images: string[]
  hasVideo: boolean
}

const FONT_DIRS = ['/usr/share/fonts/truetype/dejavu', 'C:/Windows/Fonts']
function font(name: 'regular' | 'bold') {
  const files = name === 'regular' ? ['DejaVuSans.ttf', 'arial.ttf'] : ['DejaVuSans-Bold.ttf', 'arialbd.ttf']
  for (const d of FONT_DIRS) for (const f of files) if (fs.existsSync(join(d, f))) return join(d, f)
  return null
}

/** Videodan tek kare (ffmpeg) → jpg; olmazsa null */
export function videoFrame(videoPath: string, outPath: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('ffmpeg', ['-y', '-ss', '1', '-i', videoPath, '-frames:v', '1', '-vf', 'scale=900:-2', outPath], { timeout: 30000 }, (err) => {
      resolve(!err && fs.existsSync(outPath) ? outPath : null)
    })
  })
}

const fmt = (d: Date) => d.toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

export function buildDamageReportPdf(input: DamageReportInput, outPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40 })
    const stream = fs.createWriteStream(outPath)
    doc.pipe(stream)
    stream.on('finish', () => resolve())
    stream.on('error', reject)
    const R = font('regular'), B = font('bold')
    if (R) doc.registerFont('R', R)
    if (B) doc.registerFont('B', B)
    const reg = R ? 'R' : 'Helvetica', bold = B ? 'B' : 'Helvetica-Bold'
    const green = '#1f5d3f'
    const W = doc.page.width - 80

    const firm = input.store === 'FLORA'
      ? { name: 'Flora Yapay Çiçek', line: 'Sarılar Mah. Cumhuriyet Cad. 2038 Sk. No:52/1/2\nManavgat / Antalya' }
      : { name: 'Erhan Flowers', line: 'Sarılar Mah. Cumhuriyet Cad. 2038 Sk. No:52/1/2\nManavgat / Antalya' }

    // Başlık
    const logo = join(process.cwd(), 'templates', 'logo-erhan-flowers.png')
    if (input.store === 'ERHAN' && fs.existsSync(logo)) doc.image(logo, 40, 30, { width: 70 })
    doc.font(bold).fontSize(14).fillColor(green).text(firm.name, 120, 40)
    doc.font(reg).fontSize(9).fillColor('#333').text(`${firm.line}\nTel: 0544 654 62 20 · www.erhanflowers.com`, 120, 58, { width: 250 })
    doc.font(bold).fontSize(9).fillColor('#000').text(`Tutanak No: ${input.reportNo}`, 380, 40, { width: 175, align: 'right' })
    doc.font(reg).text(`Düzenleme: ${fmt(new Date())}`, 380, 54, { width: 175, align: 'right' })
    doc.moveTo(40, 108).lineTo(40 + W, 108).lineWidth(2).strokeColor(green).stroke()

    doc.font(bold).fontSize(16).fillColor('#000').text('KARGO HASAR TESPİT TUTANAĞI', 40, 120, { width: W, align: 'center' })
    doc.font(reg).fontSize(9).fillColor('#555').text('Kargo ile teslim alınan iade paketi — kargo firmasına itiraz / tazmin başvurusu içindir', { width: W, align: 'center' })

    // Bilgi tablosu
    const rows: Array<[string, string]> = [
      ['Platform', input.platform],
      ['Sipariş No', input.orderNumber],
      ...(input.claimId ? [['İade Talep No', input.claimId] as [string, string]] : []),
      ['Gönderici (Müşteri)', input.customerName || '-'],
      ['Kargo Firması', input.cargoCompany || '-'],
      ['Kargo Takip No', input.trackingNumber || '-'],
      ['Teslim Alınma', fmt(input.receivedAt)],
      ['Tespit', DAMAGE_TYPES[input.type]?.label ?? input.type],
    ]
    let y = 165
    for (const [k, v] of rows) {
      doc.rect(40, y, 150, 20).fillAndStroke('#f1f5f2', '#bbb')
      doc.rect(190, y, W - 150, 20).strokeColor('#bbb').lineWidth(1).stroke()
      doc.font(bold).fontSize(9.5).fillColor('#000').text(k, 46, y + 6, { width: 140 })
      doc.font(k === 'Tespit' ? bold : reg).fillColor(k === 'Tespit' ? '#b91c1c' : '#000').text(v, 196, y + 6, { width: W - 162, height: 12, ellipsis: true })
      y += 20
    }

    // Ürünler
    y += 10
    doc.font(bold).fontSize(10.5).fillColor('#000').text('Paketteki ürün(ler)', 40, y)
    y += 15
    for (const it of input.items.slice(0, 6)) {
      doc.font(reg).fontSize(9.5).text(`• ${it.name} × ${it.qty}${it.barcode ? `  (Barkod: ${it.barcode})` : ''}`, 48, y, { width: W - 8 })
      y = doc.y + 3
    }

    // Beyan
    y += 8
    const sentence = DAMAGE_TYPES[input.type]?.sentence ?? 'paketin hasarlı olarak teslim edildiği'
    const statement = `Yukarıda bilgileri yer alan iade paketi ${fmt(input.receivedAt)} tarihinde ${input.cargoCompany || 'kargo firması'} tarafından firmamıza teslim edilmiş olup, paket açıldığında ${sentence} tespit edilmiştir.${input.hasVideo ? ' Paketin açılışı video ile kayıt altına alınmıştır; video ve fotoğraflar talep halinde sunulacaktır.' : ''} İşbu tutanak, oluşan zararın kargo firmasınca karşılanması amacıyla düzenlenmiştir.`
    doc.rect(40, y, W, 4).fill(green)
    doc.font(reg).fontSize(10).fillColor('#000').text(statement, 48, y + 12, { width: W - 16, align: 'justify', lineGap: 2 })
    y = doc.y + 8
    if (input.description?.trim()) {
      doc.font(bold).fontSize(10).text('Açıklama: ', 48, y, { continued: true }).font(reg).text(input.description.trim().slice(0, 800), { width: W - 16 })
      y = doc.y + 8
    }

    // Fotoğraflar (en fazla 4, 2 sütun)
    const imgs = input.images.slice(0, 4)
    if (imgs.length) {
      const boxW = (W - 10) / 2, boxH = imgs.length > 2 ? 140 : 170
      if (y + 15 + Math.ceil(imgs.length / 2) * (boxH + 8) > doc.page.height - 40) { doc.addPage(); y = 40 }
      doc.font(bold).fontSize(10.5).text('Fotoğraflar', 40, y)
      y += 15
      imgs.forEach((p, i) => {
        const x = 40 + (i % 2) * (boxW + 10), yy = y + Math.floor(i / 2) * (boxH + 8)
        try { doc.image(p, x, yy, { fit: [boxW, boxH], align: 'center', valign: 'center' }) } catch { /* bozuk görsel */ }
        doc.rect(x, yy, boxW, boxH).strokeColor('#ccc').lineWidth(1).stroke()
      })
      y += Math.ceil(imgs.length / 2) * (boxH + 8) + 6
    }

    // İmzalar
    if (y + 110 > doc.page.height - 40) { doc.addPage(); y = 40 }
    y += 10
    const colW = (W - 20) / 2
    ;[['TESLİM ALAN (Firma Yetkilisi)', firm.name], ['KARGO GÖREVLİSİ / ŞUBE', input.cargoCompany || '']].forEach(([t, sub], i) => {
      const x = 40 + i * (colW + 20)
      doc.rect(x, y, colW, 95).strokeColor('#999').stroke()
      doc.font(bold).fontSize(9.5).fillColor('#000').text(t, x + 8, y + 8, { width: colW - 16 })
      doc.font(reg).fontSize(9).fillColor('#444').text(sub, x + 8, y + 22, { width: colW - 16 })
      doc.text('Ad Soyad: ..............................................', x + 8, y + 45)
      doc.text('İmza / Kaşe:', x + 8, y + 68)
    })
    doc.font(reg).fontSize(7.5).fillColor('#777').text(`${firm.name} · ${input.reportNo} · ERP tarafından oluşturuldu`, 40, doc.page.height - 50, { width: W, align: 'center' })
    doc.end()
  })
}
