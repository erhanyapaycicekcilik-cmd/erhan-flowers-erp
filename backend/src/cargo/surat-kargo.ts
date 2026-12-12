/**
 * Sürat Kargo REST API (doküman: "REST API ve SOAP API" paketi, 2024)
 *  - GonderiyiKargoyaGonder: gönderi bilgisini Sürat'ın operatör ekranına düşürür (JSON gövde)
 *  - KargoTakipHareketDetayi: bizim verdiğimiz OzelKargoTakipNo (= WebSiparisKodu) ile takip
 *    (query string: CariKodu, Sifre, WebSiparisKodu)
 * Sürat "tüm gönderileri listele" vermez → sadece ERP'den açılan gönderiler takip edilir.
 * Cari kodunu başka firmalar da kullansa sorun olmaz: sadece kendi kodlarımızı sorgularız.
 */

export const SURAT_SETTINGS_KEY = 'surat_kargo_settings'

export type SuratSettings = {
  enabled: boolean
  /** LIVE = api01, TEST = api02 */
  env: 'LIVE' | 'TEST'
  /** Kullanıcı adı = Sürat cari (müşteri) kodu */
  username: string
  /** Kargo gönderim şifresi (Sanal Şube → Entegrasyon Şifre Değişikliği → Kargo Gönderim) */
  sendPassword: string
  /** Kargo sorgulama / web servis şifresi; boşsa gönderim şifresi kullanılır */
  queryPassword: string
  /** OzelKargoTakipNo ön eki — kodu paylaşan diğer firmalarla çakışmasın */
  codePrefix: string
  defaultDesi: number
  defaultKg: number
  /** 1 Dosya, 2 Mi, 3 Koli */
  defaultCargoType: number
  /** Alıcıya SMS (EkHizmetler=AliciyaSms) */
  smsToReceiver: boolean
  /** Durum değişince ERP siparişini otomatik Kargoda / Teslim edildi yap */
  autoStatus: boolean
  /**
   * NONE = GonderiyiKargoyaGonder (bilgi şubeye düşer, etiketi şube basar)
   * ORTAK_BARKOD = OrtakBarkodOlustur (takip no + barkod etiketi hemen gelir, etiketi biz basarız).
   * Sürat'ın hesaba "ortak barkod" yetkisi tanımlaması gerekir; etiket formatı varsayılan EPL,
   * Sürat'tan Base64 (PDF) istenirse her yazıcıdan basılır.
   */
  labelMode: 'NONE' | 'ORTAK_BARKOD'
}

export const DEFAULT_SURAT_SETTINGS: SuratSettings = {
  enabled: false,
  env: 'LIVE',
  username: '',
  sendPassword: '',
  queryPassword: '',
  codePrefix: 'EF',
  defaultDesi: 3,
  defaultKg: 2,
  defaultCargoType: 3,
  smsToReceiver: true,
  autoStatus: true,
  labelMode: 'NONE',
}

export function suratBaseUrl(env: SuratSettings['env']) {
  return env === 'TEST' ? 'https://api02.suratkargo.com.tr/api' : 'https://api01.suratkargo.com.tr/api'
}

export type SuratShipmentInput = {
  orderCode: string
  name: string
  address: string
  city: string
  district: string
  phone: string
  email?: string | null
  content?: string
  pieces: number
  desi: number
  kg: number
  cargoType: number
  sms: boolean
}

/** Sürat cep telefonu kuralı: 10 hane, 5 ile başlar (019–024 hataları) */
export function suratPhone(raw: string | null | undefined): string {
  let d = String(raw ?? '').replace(/\D/g, '')
  if (d.startsWith('90') && d.length === 12) d = d.slice(2)
  if (d.startsWith('0') && d.length === 11) d = d.slice(1)
  return d
}

export function buildSuratGonderi(input: SuratShipmentInput) {
  const desi = Math.max(1, Number(input.desi) || 1)
  const kg = Math.max(1, Number(input.kg) || 1)
  return {
    KisiKurum: input.name.slice(0, 100),
    SahisBirim: (input.content ?? '').slice(0, 250),
    AliciAdresi: input.address.slice(0, 500),
    Il: input.city,
    Ilce: input.district,
    TelefonEv: '',
    TelefonIs: '',
    TelefonCep: suratPhone(input.phone),
    Email: input.email ?? '',
    AliciKodu: '',
    KargoTuru: input.cargoType === 1 || input.cargoType === 2 ? input.cargoType : 3,
    OdemeTipi: 1, // Peşin ödeme (gönderen öder)
    IrsaliyeSeriNo: '',
    IrsaliyeSiraNo: '',
    ReferansNo: '',
    OzelKargoTakipNo: input.orderCode.slice(0, 50),
    Adet: Math.max(1, Math.round(Number(input.pieces) || 1)),
    // Mi türünde desi/kg 1 olmalı (032)
    BirimDesi: input.cargoType === 2 ? 1 : desi,
    BirimKg: input.cargoType === 2 ? 1 : kg,
    KargoIcerigi: '',
    KapidanOdemeTahsilatTipi: 0,
    KapidanOdemeTutari: 0,
    EkHizmetler: input.sms ? 'AliciyaSms' : '',
    TasimaSekli: 1,
    TeslimSekli: 1,
    SevkAdresi: '',
    GonderiSekli: 0,
    TeslimSubeKodu: '',
    Pazaryerimi: 0,
    EntegrasyonFirmasi: '',
    Iademi: 0,
  }
}

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text()
  try { return JSON.parse(text) } catch { return text }
}

/** GonderiyiKargoyaGonder cevabı "Tamam" ise başarılı; değilse metin hata mesajıdır */
export function interpretSendResult(body: unknown): { ok: boolean; message: string } {
  const pick = (v: unknown): string => {
    if (v == null) return ''
    if (typeof v === 'string') return v
    if (typeof v === 'object') {
      const o = v as Record<string, unknown>
      for (const k of ['Message', 'message', 'Mesaj', 'Result', 'result', 'Sonuc', 'errorMessage', 'ErrorMessage']) {
        if (typeof o[k] === 'string' && o[k]) return String(o[k])
      }
      return JSON.stringify(o)
    }
    return String(v)
  }
  const message = pick(body).trim()
  const obj = body && typeof body === 'object' ? (body as Record<string, unknown>) : null
  const isErrorFlag = obj && (obj.IsError === true || obj.isError === true)
  // "Tamam", "zaten var", "kaydedildi, varış merkezi sonra bulunacak" (009–016) başarı sayılır
  const ok = !isErrorFlag && /tamam|barkod (tekrardan )?ilet|barkod gönderil|güncellen|gönderi oluşmuştur|sipariş kaydedildi|önceden gelen sipariş/i.test(message)
  return { ok, message: message || 'Boş cevap' }
}

export async function suratSendShipment(s: SuratSettings, gonderi: ReturnType<typeof buildSuratGonderi>) {
  const res = await fetch(`${suratBaseUrl(s.env)}/GonderiyiKargoyaGonder`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ KullaniciAdi: s.username, Sifre: s.sendPassword, Gonderi: gonderi }),
    signal: AbortSignal.timeout(30000),
  })
  const body = await readBody(res)
  const r = interpretSendResult(body)
  return { ...r, ok: res.ok && r.ok, httpStatus: res.status, body }
}

/** Sürat cevap kodları (OrtakBarkodOlustur / GonderiyiKargoyaGonder "Message") */
const SURAT_CODES: Record<string, string> = {
  '001': 'Kullanıcı adı veya şifre yanlış', '002': 'Alıcı adı olmalı', '003': 'Alıcı adresi olmalı',
  '004': 'İl / ilçe geçerli olmalı', '006': 'Desi ve kg sıfırdan büyük olmalı', '008': 'Adet 0\'dan büyük olmalı',
  '009': 'Bu siparişe ait gönderi zaten oluşmuş', '010': 'Sipariş kaydedildi, varış merkezi bulunamadı',
  '011': 'Desi güncellendi (varış merkezi bekleniyor)', '012': 'Varış merkezi tespiti bekleniyor',
  '013': 'Barkod tekrar iletildi', '014': 'Desi/kg güncellendi, barkod tekrar iletildi', '015': 'Desi/kg güncellendi, barkod iletildi',
  '016': 'Barkod gönderildi', '017': 'Barkod oluşturmada hata', '018': 'Sözleşme bulunamadı (ortak barkod yetkisi yok olabilir)',
  '019': 'Ev telefonu 10 haneli olmalı', '020': 'Telefon sadece rakam olmalı', '023': 'Cep telefonu 5 ile başlamalı',
  '024': 'Cep telefonu en az 10 haneli olmalı', '030': 'Kargo türü geçersiz', '031': 'Dosya türünde desi/kg 0 olmalı',
  '032': 'Mi türünde desi/kg 1 olmalı', '038': 'Takip numarası oluşturulamadı, tekrar deneyin',
  '039': 'Sipariş kaydedildi ama barkod oluşturulamadı', '040': 'Barkod okuma hatası', '042': 'Sürat sistem hatası',
}
/** Başarı sayılan kodlar: sipariş Sürat'ta kayıtlı */
const SURAT_OK_CODES = ['009', '010', '011', '012', '013', '014', '015', '016', '039']

export function suratCodeText(msg: string) {
  const code = /^\s*\[?\s*(\d{3})\s*\]?\s*$/.exec(msg)?.[1]
  return code ? `${code} · ${SURAT_CODES[code] ?? 'Sürat kodu'}` : msg
}

export type SuratLabel = { format: 'PDF' | 'ZPL' | 'EPL' | 'UNKNOWN'; data: string }

export function detectLabelFormat(raw: string): SuratLabel['format'] {
  const t = raw.trim()
  if (t.startsWith('JVBER')) return 'PDF' // base64 "%PDF"
  if (t.startsWith('^XA') || t.includes('^XZ')) return 'ZPL'
  if (/^N\s*[\r\n]/.test(t) || /\nP\d/.test(t)) return 'EPL'
  return 'UNKNOWN'
}

/** OrtakBarkodOlustur: gönderiyi açar, takip no + barkod etiketi döner */
export async function suratCreateBarcode(s: SuratSettings, gonderi: ReturnType<typeof buildSuratGonderi>) {
  const res = await fetch(`${suratBaseUrl(s.env)}/OrtakBarkodOlustur`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ KullaniciAdi: s.username, Sifre: s.sendPassword, Gonderi: gonderi }),
    signal: AbortSignal.timeout(45000),
  })
  const body = await readBody(res)
  const o = body && typeof body === 'object' ? (body as Record<string, unknown>) : null
  if (!o) {
    const r = interpretSendResult(body)
    return { ok: res.ok && r.ok, message: suratCodeText(r.message), httpStatus: res.status, body, trackingNumber: undefined as string | undefined, labels: [] as SuratLabel[] }
  }
  const message = String(o.Message ?? o.message ?? o.errorMessage ?? '').trim()
  const code = /(\d{3})/.exec(message)?.[1]
  const isError = o.isError === true || o.IsError === true
  const raw = (Array.isArray(o.Barcode) ? o.Barcode : o.Barcode ? [o.Barcode] : []).map((b) => String(b ?? '')).filter(Boolean)
  const labels: SuratLabel[] = raw.map((data) => ({ format: detectLabelFormat(data), data }))
  const trackingNumber = o.KargoTakipNo ? String(o.KargoTakipNo) : undefined
  const ok = res.ok && !isError && (!!trackingNumber || labels.length > 0 || (code ? SURAT_OK_CODES.includes(code) : /tamam/i.test(message)))
  return { ok, message: suratCodeText(message) || (ok ? 'Tamam' : 'Boş cevap'), httpStatus: res.status, body, trackingNumber, labels }
}

export type SuratTrackResult = {
  found: boolean
  error?: string
  credentialError?: boolean
  trackingNumber?: string
  trackingUrl?: string
  statusCode?: number
  statusText?: string
  location?: string
  receiverName?: string
  deliveredAt?: Date | null
  lastMoveAt?: string
  /** Şubede evrak oluştu / hareket var (ortak barkodda takip no kurye almadan da gelir) */
  moved?: boolean
  movements?: Array<{ at: string; place: string; action: string }>
  raw?: unknown
}

function parseTrDate(v: unknown): Date | null {
  const s = String(v ?? '').trim()
  const m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(s)
  if (m) return new Date(`${m[3]}-${m[2]}-${m[1]}T12:00:00+03:00`)
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d
}

export async function suratTrack(s: SuratSettings, orderCode: string): Promise<SuratTrackResult> {
  const qs = new URLSearchParams({ CariKodu: s.username, Sifre: s.queryPassword || s.sendPassword, WebSiparisKodu: orderCode })
  const res = await fetch(`${suratBaseUrl(s.env)}/KargoTakipHareketDetayi?${qs.toString()}`, {
    method: 'POST',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(30000),
  })
  const body = (await readBody(res)) as Record<string, unknown> | string
  if (typeof body !== 'object' || body === null) {
    return { found: false, error: `Sürat cevabı okunamadı (HTTP ${res.status}): ${String(body).slice(0, 200)}`, raw: body }
  }
  const list = (Array.isArray(body.Gonderiler) ? body.Gonderiler : []) as Array<Record<string, unknown>>
  if (body.IsError === true || !list.length) {
    const msg = String(body.errorMessage ?? body.ErrorMessage ?? body.Message ?? '').trim()
    return {
      found: false,
      error: msg || undefined,
      credentialError: /kullanıcı|şifre|sifre|yetki/i.test(msg),
      raw: body,
    }
  }
  // Parçalı gönderide en son hareket görenini al
  const g = [...list].sort((a, b) => String(b.SonHareketTarihi ?? '').localeCompare(String(a.SonHareketTarihi ?? '')))[0]
  const moves = (Array.isArray(g.Hareketler) ? g.Hareketler : []) as Array<Record<string, unknown>>
  const code = Number(g.KargonunDurumuSayi)
  return {
    found: true,
    moved: moves.length > 0 || (Number.isFinite(code) && code > 1),
    trackingNumber: g.KargoTakipNo ? String(g.KargoTakipNo) : undefined,
    trackingUrl: g.TakipUrl ? String(g.TakipUrl) : undefined,
    statusCode: Number.isFinite(code) ? code : undefined,
    statusText: g.KargonunDurumu ? String(g.KargonunDurumu) : undefined,
    location: g.KargonunBulunduguYer ? String(g.KargonunBulunduguYer) : undefined,
    receiverName: g.TeslimAlan ? String(g.TeslimAlan) : undefined,
    deliveredAt: g.TeslimTarihi ? parseTrDate(g.TeslimTarihi) : null,
    lastMoveAt: g.SonHareketTarihi ? String(g.SonHareketTarihi) : undefined,
    movements: moves.slice(0, 30).map((m) => ({ at: String(m.IslemTarihi ?? ''), place: String(m.HareketYeri ?? ''), action: String(m.Islem ?? '') })),
    raw: body,
  }
}

/**
 * KargonunDurumuSayi → ERP gönderi durumu
 * 1–5, 8 yolda · 6–7 teslim · 9–11, 13–16 iade sürecinde · 12 iade teslim edildi (bize döndü)
 */
export function shipmentStatusFromCode(code: number | undefined): 'IN_TRANSIT' | 'DELIVERED' | 'RETURNING' | 'RETURNED' {
  if (code === 6 || code === 7) return 'DELIVERED'
  if (code === 12) return 'RETURNED'
  if (code != null && code >= 9 && code <= 16) return 'RETURNING'
  return 'IN_TRANSIT'
}

/**
 * Sürat ortak barkod etiketinden (ZPL / EPL) A5 çıktısı için alanlar.
 * Konumlar Sürat'ın sabit 9×12 şablonundan (doküman v4): barkod = Code128 verisi,
 * varış şubesi (ZPL ^FT193,653 / EPL A193,609), son aktarma (^FT196,725 / A196,658),
 * gönderen şube (^FT113,78 / A113,50). PDF etiketten okunamaz.
 */
export function parseSuratLabel(data: string | null | undefined, format: string | null | undefined): {
  barcode?: string; arrivalBranch?: string; transfer?: string; senderBranch?: string
} {
  const text = String(data ?? '').replace(/\\r\\n/g, '\n')
  if (!text) return {}
  const out: { barcode?: string; arrivalBranch?: string; transfer?: string; senderBranch?: string } = {}
  const clean = (v?: string) => {
    // ^FH\ onaltılık kaçışları (Sürat CP857 kullanıyor: \99 = Ö)
    const cp857: Record<string, string> = { '80': 'Ç', '81': 'ü', '87': 'ç', '8D': 'ı', '94': 'ö', '98': 'İ', '99': 'Ö', '9A': 'Ü', '9E': 'Ş', '9F': 'ş', 'A6': 'Ğ', 'A7': 'ğ' }
    const s = String(v ?? '').replace(/\\([0-9A-Fa-f]{2})/g, (_m, h: string) => cp857[h.toUpperCase()] ?? '').trim()
    return s || undefined
  }
  if (format === 'ZPL' || /\^XA/.test(text)) {
    out.barcode = clean(/\^BC[^\^]*(?:\^[A-Z]{2}[^\^]*)*?\^FD([^\^]+)\^FS/.exec(text)?.[1])
    const field = (x: number, y: number) => {
      const re = new RegExp(`\\^FT${x},${y}\\^[^\\n]*?\\^FD([^\\^]*)\\^FS`)
      return clean(re.exec(text)?.[1])
    }
    out.arrivalBranch = field(193, 653)
    out.transfer = field(196, 725)
    out.senderBranch = field(113, 78)
  } else if (format === 'EPL' || /^\s*N\s*$/m.test(text)) {
    out.barcode = clean(/^\s*B\d+,\d+,\d+,[^"\n]*"([^"]+)"/m.exec(text)?.[1])
    const field = (x: number, y: number) => clean(new RegExp(`^\\s*A${x},${y},[^"\\n]*"([^"]*)"`, 'm').exec(text)?.[1])
    out.arrivalBranch = field(193, 609)
    out.transfer = field(196, 658)
    out.senderBranch = field(113, 50)
  }
  return out
}
