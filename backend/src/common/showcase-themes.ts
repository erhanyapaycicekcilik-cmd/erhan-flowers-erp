// Trendyol mağaza vitrini için hazır temalar. Ürün adı (Türkçe küçük harf) bu kelimelerden birini içerirse temaya girer.
export type ShowcaseTheme = { code: string; label: string; keywords: string[] };

export const SHOWCASE_THEMES: ShowcaseTheme[] = [
  { code: 'YILBASI', label: 'Yılbaşı / Yeni Yıl', keywords: ['yılbaşı', 'yilbasi', 'noel', 'christmas', 'çam', 'kozalak', ' kar ', 'karlı', 'ökseotu', 'atatürk çiçeği', 'atatürk', 'poinsettia', 'mum', 'şamdan', 'kış'] },
  { code: 'SEVGILILER', label: 'Sevgililer Günü', keywords: ['gül', 'kırmızı', 'kalp', 'sevgili', 'aşk', 'şakayık', 'orkide'] },
  { code: 'ANNELER', label: 'Anneler Günü', keywords: ['orkide', 'gül', 'şakayık', 'lavanta', 'aranjman', 'buket', 'saksılı çiçek'] },
  { code: 'BAHAR', label: 'Bahar / Yaz', keywords: ['lavanta', 'papatya', 'zeytin', 'limon', 'begonvil', 'sukulent', 'kaktüs', 'yeşil', 'sarmaşık'] },
  { code: 'SALON', label: 'Salon & Ofis Ağaçları', keywords: ['ağaç', 'agac', 'ficus', 'kauçuk', 'zeytin', 'palmiye', 'areka', 'bambu', 'monstera', 'strelitzia'] },
  { code: 'ORKIDE', label: 'Orkideler', keywords: ['orkide', 'orchid'] },
];

export function normalizeShowcaseText(value: string) {
  return ` ${String(value ?? '').toLocaleLowerCase('tr').replace(/\s+/g, ' ')} `;
}

export function matchesShowcaseKeywords(name: string, keywords: string[]) {
  const text = normalizeShowcaseText(name);
  return keywords.some((keyword) => {
    const key = keyword.toLocaleLowerCase('tr');
    return key.trim() && text.includes(key.endsWith(' ') ? key : key.trim());
  });
}
