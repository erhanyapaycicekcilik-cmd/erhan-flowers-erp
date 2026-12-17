// Instagram / WhatsApp paylaşımı için hazır açıklama metni: kanca + ürün açıklaması + fiyat + link + hashtag.
// Şablonla anında üretilir (yapay zekâ beklemez); ekranda düzenlenip kopyalanır.

export const HOOKS = [
  'Sulama yok, solma yok, bakım derdi yok — sadece şıklık ✨',
  'Gerçeğinden ayırt etmek gerçekten zor! 👀🌿',
  'Evinize tek dokunuşla doğallık katın 🌱',
  'Salonunuzun ya da ofisinizin en çok konuşulan köşesi olmaya aday 💚',
  'Işık, su, bakım istemeden yıl boyu yemyeşil 🌿',
  'Misafirleriniz "bu gerçek mi?" diye soracak 😍',
  'Boş duran köşeler için en şık çözüm burada 🏡',
  'Doğanın huzuru, bakım zahmeti olmadan 🍃',
]

const BASE_TAGS = ['#yapaybitki', '#yapaycicek', '#evdekorasyonu', '#dekorasyon', '#salondekorasyonu', '#ofisdekorasyonu', '#erhanflowers', '#manavgat', '#antalya']

const KEYWORD_TAGS: Array<[RegExp, string[]]> = [
  [/bambu/i, ['#yapaybambu', '#bambu']],
  [/zeytin/i, ['#yapayzeytinagaci', '#zeytinagaci']],
  [/f[ıi]kus|ficus/i, ['#ficus', '#yapayficus']],
  [/benjamin/i, ['#benjamin']],
  [/orkide/i, ['#yapayorkide', '#orkide']],
  [/palmiye|areka|kentia/i, ['#yapaypalmiye', '#palmiye']],
  [/monstera/i, ['#monstera']],
  [/kakt[üu]s/i, ['#yapaykaktus', '#kaktus']],
  [/sukulent|sukkulent/i, ['#sukulent']],
  [/lavanta/i, ['#lavanta']],
  [/g[üu]l\b|güller/i, ['#yapaygul', '#gul']],
  [/aranjman/i, ['#aranjman', '#cicekaranjmani']],
  [/sarma[şs][ıi]k|sarkan|duvar/i, ['#yapaysarmasik', '#dikeybahce']],
  [/sazl[ıi]k|pampas|kuru/i, ['#pampas', '#kurucicek']],
  [/a[ğg]a[çc]/i, ['#yapayagac']],
  [/saks[ıi]/i, ['#saksi', '#saksicicegi']],
  [/vazo/i, ['#vazo']],
  [/bitki|yaprak/i, ['#bitki', '#yesil']],
]

export function hashtagsFor(name: string, category?: string | null): string[] {
  const text = `${name} ${category ?? ''}`
  const tags: string[] = []
  for (const [re, list] of KEYWORD_TAGS) if (re.test(text)) tags.push(...list)
  tags.push(...BASE_TAGS)
  return Array.from(new Set(tags)).slice(0, 18)
}

/** HTML'li ürün açıklamasını 2-3 cümlelik düz metne çevirir. */
export function shortDescription(raw?: string | null, max = 380): string {
  if (!raw) return ''
  const text = raw
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(p|li|div|h\d)>/gi, '. ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s*\.\s*\./g, '.')
    .replace(/\s+/g, ' ')
    .trim()
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  const lastStop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '))
  return lastStop > max * 0.5 ? cut.slice(0, lastStop + 1) : `${cut.replace(/\s+\S*$/, '')}…`
}

function tl(n: number) {
  return '₺' + Math.round(n).toLocaleString('tr-TR')
}

export function buildCaption(input: {
  hookIndex: number
  productName: string
  description?: string | null
  category?: string | null
  site: number
  trendyol: number
  shop: number
  siteUrl?: string
}): string {
  const hook = HOOKS[((input.hookIndex % HOOKS.length) + HOOKS.length) % HOOKS.length]
  const desc = shortDescription(input.description)
  const lines: Array<string | null> = [
    hook,
    '',
    `🌿 ${input.productName.replace(/^[\s\-–•.]+/, '')}`,
    desc ? '' : null,
    desc || null,
    '',
    input.site > 0 ? `💚 Sitede: ${tl(input.site)}${input.trendyol > input.site ? ` (Trendyol'da ${tl(input.trendyol)})` : ''}` : null,
    input.shop > 0 ? `🏪 Dükkanda: ${tl(input.shop)}` : null,
    '🚚 Türkiye\'nin her yerine özenli paketleme ile kargo',
    input.siteUrl ? `🛒 Sipariş: ${input.siteUrl}` : null,
    '🔗 Link profilimizde · DM\'den de sipariş alıyoruz',
    '📍 Erhan Flowers — Sarılar, Manavgat',
    '',
    hashtagsFor(input.productName, input.category).join(' '),
  ]
  return lines.filter((l): l is string => l !== null).join('\n')
}

export type Platform = 'instagram' | 'tiktok' | 'youtube' | 'pinterest'
export type PlatformText = { title?: string; body: string; link?: string }

export const PLATFORMS: Array<{ key: Platform; label: string; uploadUrl: string; uploadLabel: string; tip: string }> = [
  { key: 'instagram', label: 'Instagram', uploadUrl: 'https://www.instagram.com/', uploadLabel: 'Instagram\'ı aç', tip: 'Reels / gönderi açıklamasına yapıştırın. Hikâyede link için: Çıkartma → Bağlantı.' },
  { key: 'tiktok', label: 'TikTok', uploadUrl: 'https://www.tiktok.com/tiktokstudio/upload', uploadLabel: 'TikTok yükleme sayfası', tip: 'Videoyu yükleyip açıklamaya yapıştırın. Müziği TikTok\'ta ekleyin. Link profildeki bağlantıdan.' },
  { key: 'youtube', label: 'YouTube Shorts', uploadUrl: 'https://www.youtube.com/upload', uploadLabel: 'YouTube yükleme sayfası', tip: '9:16 ve 60 sn altı olduğu için otomatik Shorts olur. Başlık ve açıklamayı ayrı ayrı yapıştırın.' },
  { key: 'pinterest', label: 'Pinterest', uploadUrl: 'https://www.pinterest.com/pin-creation-tool/', uploadLabel: 'Pinterest pin oluştur', tip: 'Pinterest\'te link tıklanabilir: "Bağlantı" alanına ürün linkini yapıştırın; pine dokunan satış sayfasına gider.' },
]

function cleanName(name: string) {
  return name.replace(/^[\s\-–•.]+/, '').trim()
}

function clip(text: string, max: number) {
  return text.length <= max ? text : `${text.slice(0, max - 1).replace(/\s+\S*$/, '')}…`
}

export function buildPlatformTexts(input: Parameters<typeof buildCaption>[0]): Record<Platform, PlatformText> {
  const name = cleanName(input.productName)
  const hook = HOOKS[((input.hookIndex % HOOKS.length) + HOOKS.length) % HOOKS.length]
  const desc = shortDescription(input.description, 300)
  const tags = hashtagsFor(input.productName, input.category)
  const price = input.site > 0 ? `${tl(input.site)}${input.trendyol > input.site ? ` (Trendyol'da ${tl(input.trendyol)})` : ''}` : ''
  const link = input.siteUrl

  const tiktok = [
    hook,
    `${name}${input.site > 0 ? ` — sitede ${tl(input.site)}` : ''}`,
    'Link profilimizde 🔗 · DM\'den sipariş',
    '',
    ['#yapaybitki', ...tags.slice(0, 5), '#keşfet', '#fyp', '#evdekorasyonu'].filter((t, i, a) => a.indexOf(t) === i).join(' '),
  ].join('\n')

  const youtubeTitle = clip(`${name}${input.site > 0 ? ` | ${tl(input.site)}` : ''} | Erhan Flowers #shorts`, 100)
  const youtubeBody = [
    hook,
    '',
    name,
    desc || null,
    '',
    price ? `💚 Fiyat: ${price}` : null,
    input.shop > 0 ? `🏪 Dükkanda: ${tl(input.shop)}` : null,
    link ? `🛒 Sipariş: ${link}` : null,
    '📍 Erhan Flowers — Sarılar, Manavgat',
    '',
    ['#shorts', ...tags.slice(0, 10)].join(' '),
  ].filter((l): l is string => l !== null).join('\n')

  const pinterestTitle = clip(`${name}${input.site > 0 ? ` – ${tl(input.site)}` : ''}`, 100)
  const pinterestBody = clip([
    `${hook.replace(/\s*[^\p{L}\p{N}\s!?.,'"—-]+\s*$/u, '').replace(/[.!?]*$/, '')}.`,
    desc || name,
    price ? `Fiyat: ${price}. Türkiye'nin her yerine kargo.` : 'Türkiye\'nin her yerine kargo.',
    tags.slice(0, 6).join(' '),
  ].join(' '), 500)

  return {
    instagram: { body: buildCaption(input), link },
    tiktok: { body: tiktok, link },
    youtube: { title: youtubeTitle, body: youtubeBody, link },
    pinterest: { title: pinterestTitle, body: pinterestBody, link },
  }
}
