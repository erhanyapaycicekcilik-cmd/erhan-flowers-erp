// Hepsiburada kategori özellikleri: zorunlu özellik boş giderse ürün "Aksiyon Bekleyen Ürünler"e düşer
// (ör. Yapay Bitki kategorisinde "Tipi*"). Kategori özellik listesi + değer listesi mpop'tan alınır,
// zorunlu ve doldurulmamış seçmeli özellikler ürün adına en uygun değerle doldurulur.
// GET /product/api/categories/{categoryId}/attributes
// GET /product/api/categories/{categoryId}/attribute/{attributeId}/values?page=0&size=1000

type HbAttr = { id: string; name: string; mandatory?: boolean; type?: string };
type CacheEntry = { at: number; attrs: HbAttr[]; values: Map<string, string[]> };

const cache = new Map<string, CacheEntry>();
const TTL = 6 * 60 * 60 * 1000;

const norm = (s: string) => s.toLocaleLowerCase('tr-TR')
  .replace(/ı/g, 'i').replace(/ş/g, 's').replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ö/g, 'o').replace(/ç/g, 'c')
  .replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

async function getJson(url: string, headers: Record<string, string>) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json() as Promise<any>;
}

async function loadCategory(base: string, categoryId: number, headers: Record<string, string>): Promise<CacheEntry> {
  const key = `${base}|${categoryId}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit;
  const body = await getJson(`${base}/product/api/categories/${categoryId}/attributes`, headers);
  const data = body?.data ?? body ?? {};
  const attrs: HbAttr[] = [...(data.baseAttributes ?? []), ...(data.attributes ?? []), ...(data.variantAttributes ?? [])]
    .filter((a: any) => a && a.id)
    .map((a: any) => ({ id: String(a.id), name: String(a.name ?? a.id), mandatory: Boolean(a.mandatory), type: String(a.type ?? '') }));
  const entry: CacheEntry = { at: Date.now(), attrs, values: new Map() };
  cache.set(key, entry);
  return entry;
}

async function attributeValues(base: string, categoryId: number, attr: HbAttr, entry: CacheEntry, headers: Record<string, string>) {
  if (entry.values.has(attr.id)) return entry.values.get(attr.id)!;
  let values: string[] = [];
  try {
    const body = await getJson(`${base}/product/api/categories/${categoryId}/attribute/${encodeURIComponent(attr.id)}/values?page=0&size=1000`, headers);
    const list = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : [];
    values = list.map((v: any) => String(v?.value ?? v?.name ?? v ?? '')).filter(Boolean);
  } catch { /* değer listesi alınamadı */ }
  entry.values.set(attr.id, values);
  return values;
}

/** Ürün metnine en uygun değer: ürün adında geçen değer > "yapay" içeren > ilk değer. */
export function pickValue(values: string[], text: string): string | null {
  if (!values.length) return null;
  const t = ` ${norm(text)} `;
  let best: { v: string; score: number } | null = null;
  for (const v of values) {
    const n = norm(v);
    if (!n) continue;
    let score = 0;
    if (t.includes(` ${n} `)) score += 100 + n.length;
    for (const w of n.split(' ')) if (w.length > 2 && t.includes(` ${w}`)) score += 10 + w.length;
    if (/yapay/.test(n)) score += 3;
    if (!best || score > best.score) best = { v, score };
  }
  return best && best.score > 0 ? best.v : values[0];
}

/** hbAttributes içinde olmayan zorunlu özellikleri doldurur; doldurulanları ve doldurulamayanları döner. */
export async function fillMandatoryHbAttributes(input: {
  base: string; categoryId: number; headers: Record<string, string>; attributes: Record<string, any>; text: string;
}): Promise<{ filled: string[]; missing: string[] }> {
  const filled: string[] = [];
  const missing: string[] = [];
  let entry: CacheEntry;
  try {
    entry = await loadCategory(input.base, input.categoryId, input.headers);
  } catch {
    return { filled, missing };
  }
  const have = new Set(Object.keys(input.attributes).map((k) => k.toLowerCase()));
  for (const attr of entry.attrs) {
    if (!attr.mandatory) continue;
    if (have.has(attr.id.toLowerCase()) || have.has(attr.name.toLowerCase())) continue;
    // ad üzerinden gönderilmiş değer varsa (ör. 'Çiçek Türü') id'ye taşı
    const byName = Object.keys(input.attributes).find((k) => norm(k) === norm(attr.name));
    if (byName) { input.attributes[attr.id] = input.attributes[byName]; filled.push(attr.name); continue; }
    if (/enum|select|list/i.test(attr.type ?? '') || !attr.type) {
      const value = pickValue(await attributeValues(input.base, input.categoryId, attr, entry, input.headers), input.text);
      if (value) { input.attributes[attr.id] = value; filled.push(`${attr.name}=${value}`); continue; }
    }
    missing.push(attr.name);
  }
  return { filled, missing };
}
