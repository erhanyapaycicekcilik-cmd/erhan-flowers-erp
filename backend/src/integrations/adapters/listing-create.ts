import { norm } from './trendyol-catalog';

// Pazarama ve İdefix'te yeni ilan açma — ortak kategori / özellik eşleştirme (saf hesap, hiçbir şey göndermez)

/** Yeni ilan gönderiminin sonucu. errors: barkod → neden (ürün hiç gönderilmedi) */
export type CreateProductsResult = { batchId: string | null; errors: Map<string, string>; notes: Map<string, string> };
/** Platformun gönderimi işleme durumu. rejected: barkod → red nedeni ('' = paket geneli) */
export type CreateState = { done: boolean; rejected: Map<string, string>; info?: string };

/** Ürünleri toplu açabilen adaptörler */
export interface ProductCreator {
  createProducts(payloads: Array<Record<string, any>>): Promise<CreateProductsResult>;
  createState(batchId: string): Promise<CreateState>;
}
export const isProductCreator = (a: unknown): a is ProductCreator => typeof (a as ProductCreator)?.createProducts === 'function';

export type CategoryNode = { id: string; name: string; path: string };
export type CreateAttr = { id: string; name: string; required: boolean; allowCustom: boolean; values: Array<{ id: string; name: string }> };

// Ürün türü → o türün kategori adında aranacak kelimeler (sırayla denenir)
const KINDS: Array<{ test: RegExp; leaf: RegExp[] }> = [
  { test: /\b(paravan|seperator|separator)/, leaf: [/\bparavan/, /\bse[pr]+[ea]rator/] },
  { test: /\b(yapay|cicek|agac|bitki|bambu|sarmasik|bonsai|zeytin|palmiye|orkide|buket|aranjman|yaprak|dal|gul|cim|kaktus)/, leaf: [/yapay.*cicek/, /yapay.*(bitki|agac)/] },
  { test: /\b(saksi|saksilik)/, leaf: [/^saksi(lar)?$/, /^saksi/, /\bsaksi/] },
  { test: /\bvazo/, leaf: [/^vazo(lar)?$/, /\bvazo/] },
];
/** Yapay çiçek / ağaç / bitki mi? (paravan, saksı, vazo değil) */
export const isPlantName = (name: string) => KINDS.find((k) => k.test.test(norm(name))) === KINDS[1];

// Yanlış dala düşmesin: ev/dekorasyon/bahçe yolundaki kategori öne alınır, bunlar hiç seçilmez
const BAD_PATH = /(kitap|oyuncak|giyim|aksesuar.*taki|kozmetik|kirtasiye|akvaryum|parti|petshop|evcil|bebek|anne)/;
const GOOD_PATH = /(dekor|ev |mobilya|bahce|yasam)/;

/** Ürünün Trendyol kategori adı ve ürün adıyla platformun yaprak kategorisini bulur; emin değilse null. */
export function pickCategory(leaves: CategoryNode[], productName: string, trendyolCategory: string): CategoryNode | null {
  const usable = leaves.filter((c) => !BAD_PATH.test(norm(c.path)));
  const score = (c: CategoryNode) => (GOOD_PATH.test(`${norm(c.path)} `) ? 0 : 1000) + norm(c.name).length;
  const best = (list: CategoryNode[]) => list.slice().sort((a, b) => score(a) - score(b))[0] ?? null;
  const wanted = norm(trendyolCategory.split('>').pop() ?? '');
  if (wanted) {
    const exact = best(usable.filter((c) => norm(c.name) === wanted));
    if (exact) return exact;
  }
  // Ürün adı önce gelir: "Yapay çiçek … Saksılı" bitkidir, "Beton Saksı" saksıdır
  for (const text of [norm(productName), wanted]) {
    const kind = KINDS.find((k) => k.test.test(text));
    for (const leaf of kind?.leaf ?? []) {
      const hit = best(usable.filter((c) => leaf.test(norm(c.name))));
      if (hit) return hit;
    }
  }
  return null;
}

export function nearestCategories(leaves: CategoryNode[], text: string): string {
  const words = norm(text).split(' ').filter((w) => w.length > 3);
  return leaves.map((c) => ({ c, n: words.filter((w) => norm(c.path).includes(w)).length })).filter((x) => x.n).sort((a, b) => b.n - a.n).slice(0, 4).map((x) => x.c.path).join(' · ');
}

const UNKNOWN = /^(diger|belirtilmemis|belirsiz|yok|standart|tek ebat|tek beden|cok renkli)$/;

/** Zorunlu özellikler (ve varsa renk) ürün metninden doldurulur. Uygun değer yoksa uydurulmaz: "Diğer" yoksa missing'e yazılır. */
export function fillAttributes(attrs: CreateAttr[], input: { text: string; color: string; brand: string; origin: string }) {
  const out: Array<{ attr: CreateAttr; valueId?: string; custom?: string }> = [];
  const missing: string[] = [];
  const text = ` ${norm(input.text)} `;
  for (const attr of attrs) {
    const name = norm(attr.name);
    const isColor = /\b(renk|renk secenegi|web color)\b/.test(name);
    if (!attr.required && !isColor) continue;
    const prefer = isColor ? input.color : /mense|ulke/.test(name) ? input.origin : /^marka/.test(name) ? input.brand : '';
    const exact = prefer ? attr.values.find((v) => norm(v.name) === norm(prefer)) ?? attr.values.find((v) => /^(tr|turkiye)$/.test(norm(v.name)) && /mense|ulke/.test(name)) : undefined;
    // En uzun eşleşen değer ("Koyu Yeşil", "Yeşil"den önce)
    const inText = attr.values.filter((v) => norm(v.name).length > 1 && text.includes(` ${norm(v.name)} `)).sort((a, b) => norm(b.name).length - norm(a.name).length)[0];
    const cm = input.text.match(/(\d{2,3})\s*cm/i)?.[1];
    const size = cm && /boy|olcu|yukseklik|ebat|boyut/.test(name) ? attr.values.find((v) => norm(v.name).replace(/\s/g, '') === `${cm}cm`) : undefined;
    const value = exact ?? size ?? inText ?? attr.values.find((v) => UNKNOWN.test(norm(v.name))) ?? (attr.values.length === 1 ? attr.values[0] : undefined);
    if (value) { out.push({ attr, valueId: value.id }); continue; }
    if (attr.allowCustom) { out.push({ attr, custom: prefer || (cm && /boy|olcu|yukseklik|ebat|boyut/.test(name) ? `${cm} cm` : 'Belirtilmemiş') }); continue; }
    if (attr.required) missing.push(attr.name);
  }
  return { filled: out, missing };
}

/** Gönderilecek görseller: https, yinelenmeyen, en fazla `max` */
export const createImages = (images: unknown, max: number) =>
  Array.from(new Set((Array.isArray(images) ? images : []).map((i) => (typeof i === 'string' ? i : String(i?.url ?? '')))))
    .filter((u) => /^https:\/\//i.test(u)).slice(0, max);
