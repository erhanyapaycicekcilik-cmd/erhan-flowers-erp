// Trendyol kategori öznitelikleri + marka kimliği (dinamik).
// 2995 (Yapay & Kuru Çiçek) ve 2615 (Saksı) için adaptördeki sabit öznitelikler kullanılır;
// diğer kategorilerde (ör. Paravan / Seperatör) zorunlu öznitelikler kategori listesinden
// ürün metnine en uygun değerle doldurulur. Marka: ürünün marka adı Trendyol marka listesinde
// aranır (Flora ürünü Erhan markasıyla gitmesin).
// GET {base}/product/product-categories/{id}/attributes
// GET {base}/product/brands/by-name?name=…

type Attr = { attributeId: number; attributeValueId?: number; customAttributeValue?: string };
type CatAttr = { id: number; name: string; required: boolean; allowCustom: boolean; values: Array<{ id: number; name: string }> };

const TTL = 6 * 60 * 60 * 1000;
const catCache = new Map<string, { at: number; attrs: CatAttr[] }>();
const brandCache = new Map<string, { at: number; id: number | null }>();

export const norm = (s: string) => String(s ?? '').toLocaleLowerCase('tr-TR')
  .replace(/ı/g, 'i').replace(/ş/g, 's').replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ö/g, 'o').replace(/ç/g, 'c')
  .replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

async function getJson(url: string, headers: Record<string, string>) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json() as Promise<any>;
}

export async function trendyolCategoryAttributes(base: string, categoryId: number, headers: Record<string, string>): Promise<CatAttr[]> {
  const key = `${base}|${categoryId}`;
  const hit = catCache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.attrs;
  const body = await getJson(`${base}/product/product-categories/${categoryId}/attributes`, headers);
  const attrs: CatAttr[] = (Array.isArray(body?.categoryAttributes) ? body.categoryAttributes : []).map((a: any) => ({
    id: Number(a?.attribute?.id),
    name: String(a?.attribute?.name ?? ''),
    required: Boolean(a?.required),
    allowCustom: Boolean(a?.allowCustom),
    values: (Array.isArray(a?.attributeValues) ? a.attributeValues : []).map((v: any) => ({ id: Number(v?.id), name: String(v?.name ?? '') })),
  })).filter((a: CatAttr) => Number.isFinite(a.id));
  catCache.set(key, { at: Date.now(), attrs });
  return attrs;
}

/** Ürün metninde geçen değer > kelime eşleşmesi > ilk değer. */
export function bestValue(values: Array<{ id: number; name: string }>, text: string, prefer?: string) {
  if (!values.length) return null;
  const t = ` ${norm(text)} `;
  const p = prefer ? norm(prefer) : '';
  let best: { v: { id: number; name: string }; score: number } | null = null;
  for (const v of values) {
    const n = norm(v.name);
    if (!n) continue;
    let score = 0;
    if (p && n === p) score += 1000;
    if (t.includes(` ${n} `)) score += 100 + n.length;
    for (const w of n.split(' ')) if (w.length > 2 && t.includes(` ${w}`)) score += 10 + w.length;
    if (!best || score > best.score) best = { v, score };
  }
  return best && best.score > 0 ? best.v : values[0];
}

/** Kategoriye göre öznitelik listesi (zorunlular + renk/menşei). Bilinmiyorsa null. */
export async function dynamicTrendyolAttributes(input: {
  base: string; categoryId: number; headers: Record<string, string>; text: string; color: string;
}): Promise<{ attributes: Attr[]; missing: string[] } | null> {
  let attrs: CatAttr[];
  try {
    attrs = await trendyolCategoryAttributes(input.base, input.categoryId, input.headers);
  } catch {
    return null;
  }
  if (!attrs.length) return null;
  const out: Attr[] = [];
  const missing: string[] = [];
  for (const a of attrs) {
    const name = norm(a.name);
    const isColor = /^(renk|web color|web rengi)$/.test(name) || name === 'color';
    const isOrigin = /mense/.test(name);
    if (!a.required && !isColor && !isOrigin) continue;
    if (isOrigin) {
      const v = bestValue(a.values, 'TR Türkiye', 'TR');
      if (v) out.push({ attributeId: a.id, attributeValueId: v.id });
      else if (a.allowCustom) out.push({ attributeId: a.id, customAttributeValue: 'TR' });
      continue;
    }
    if (isColor) {
      if (a.allowCustom && !a.values.length) { out.push({ attributeId: a.id, customAttributeValue: input.color }); continue; }
      const v = bestValue(a.values, `${input.color} ${input.text}`, input.color);
      if (v) out.push({ attributeId: a.id, attributeValueId: v.id });
      else if (a.allowCustom) out.push({ attributeId: a.id, customAttributeValue: input.color });
      continue;
    }
    if (a.values.length) {
      const v = bestValue(a.values, input.text);
      if (v) { out.push({ attributeId: a.id, attributeValueId: v.id }); continue; }
    }
    if (a.allowCustom) {
      // Boy/ölçü gibi serbest alanlar: metindeki "180 Cm" vb.
      const cm = input.text.match(/(\d{2,3})\s*cm/i);
      out.push({ attributeId: a.id, customAttributeValue: /boy|olcu|yukseklik|ebat|boyut/.test(name) && cm ? `${cm[1]} cm` : 'Belirtilmemiş' });
      continue;
    }
    missing.push(a.name);
  }
  return { attributes: out, missing };
}

export async function trendyolBrandId(base: string, brand: string, headers: Record<string, string>): Promise<number | null> {
  const name = String(brand ?? '').trim();
  if (!name) return null;
  const hit = brandCache.get(name);
  if (hit && Date.now() - hit.at < TTL) return hit.id;
  let id: number | null = null;
  try {
    const body = await getJson(`${base}/product/brands/by-name?name=${encodeURIComponent(name)}`, headers);
    const list: Array<{ id: number; name: string }> = Array.isArray(body) ? body : Array.isArray(body?.brands) ? body.brands : [];
    const exact = list.find((b) => norm(b.name) === norm(name));
    id = Number((exact ?? list[0])?.id) || null;
  } catch { id = null; }
  brandCache.set(name, { at: Date.now(), id });
  return id;
}
