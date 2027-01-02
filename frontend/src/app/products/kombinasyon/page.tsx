'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Eye, Grid3x3, ImagePlus, Plus, Send, Star, Trash2 } from 'lucide-react';
import { AdminShell } from '@/components/AdminShell';
import { api, apiFileUrl } from '@/lib/api';
import { ProductPicker } from '@/components/ProductPicker';
import { PlatformCategoryFinder } from '@/components/PlatformCategoryFinder';
import { canvasToBlob, drawParavanCover } from '@/lib/paravan-cover';

// Kombinasyon ilanları (bambu paravan): saksı boyu × bambu adedi × saksı rengi × bambu boyu.
// Her kombinasyon ayrı ürün / ayrı ilan; maliyet reçeteden otomatik (bambu kartı × adet + saksı kartı + şablonun sarf/işçilik kalemleri).

type StockCard = { id: number; name: string; stockQuantity?: number | string | null; status?: string };
type Category = { id: number; name: string; startCode?: number; trendyolCategoryId?: number | null; hepsiburadaCategoryId?: number | null; n11CategoryId?: number | null };
type PotRow = { length: number; counts: string };
type ColorRow = { name: string; code: string; potCards: Record<string, number> };
type Row = {
  key: string; potLength: number; color: string; count: number; height: number; modelCode: string; productName: string;
  cost: number; price: number; stock: number; bambooUnitCost?: number; potUnitCost?: number; leavesPerBamboo?: number; leafQty?: number; leafUnitCost?: number; leafCost?: number; overhead?: number; shopPrice?: number; sitePrice?: number; warnings: string[]; exists: boolean; variantId: number | null; images?: string[]; colorCode?: string;
};
type Summary = {
  modelCode: string; productName: string; store: string; imageCount: number; images?: string[]; extrasCost: number; extrasItems: string[];
  category: { id: number; name: string; trendyolCategoryId: number | null; hepsiburadaCategoryId: number | null; n11CategoryId: number | null } | null;
};
type Created = { key: string; modelCode: string; variantId?: number; barcode?: string; created: boolean; error?: string };
type SendResult = { id: number; platform: string; ok: boolean; errorMessage?: string | null };

const STORAGE_KEY = 'kombinasyon-ilan-ayar-v1';
const DEFAULT = {
  sourceCode: '',
  baseName: 'Yapay Bambu Paravan Seperatör',
  categoryId: 0,
  pots: [
    { length: 50, counts: '5, 10' },
    { length: 70, counts: '5, 7, 10' },
    { length: 100, counts: '10, 15, 20' },
    { length: 120, counts: '12, 18, 24' },
  ] as PotRow[],
  colors: [
    { name: 'Beyaz', code: 'B', potCards: {} },
    { name: 'Siyah', code: 'S', potCards: {} },
  ] as ColorRow[],
  heights: '100, 120, 140, 160, 180, 200',
  bambooCards: {} as Record<string, number>,
  // Yaprak: bambu başına adet (boya göre; boşsa 100 cm = 12, her 20 cm +2) + tek yaprak stok kartı
  leafCardId: 0,
  leafCost: 0,
  leavesOverride: {} as Record<string, number>,
  // Sabit maliyet listesi (stok kartı fiyatından bağımsız)
  fixedEnabled: true,
  potCosts: { '50': 750, '70': 900, '100': 1250, '120': 1500 } as Record<string, number>,
  bambooBase: 55,
  bambooStep: 5,
  bambooCostOverride: {} as Record<string, number>,
  overhead: 300,
  defaultStock: 10,
};
const PLATFORMS = [
  { key: 'TRENDYOL', label: 'Trendyol' },
  { key: 'HEPSIBURADA', label: 'Hepsiburada' },
  { key: 'N11', label: 'N11' },
  { key: 'TRENDRUM', label: 'Trendrum' },
];
const money = (n: number) => `${Math.round(n || 0).toLocaleString('tr-TR')} TL`;
const nums = (text: string) => text.split(/[\s,;]+/).map((x) => Math.trunc(Number(x))).filter((x) => x > 0);

function CardPicker({ cards, value, onChange, placeholder }: { cards: StockCard[]; value?: number; onChange: (id: number) => void; placeholder: string }) {
  const current = cards.find((c) => c.id === value);
  const [text, setText] = useState(current ? `${current.name} #${current.id}` : '');
  useEffect(() => { if (current) setText(`${current.name} #${current.id}`); }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <input
      className={`field !py-1 text-xs ${value ? 'border-emerald-300' : ''}`}
      list="stock-card-list"
      placeholder={placeholder}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const m = e.target.value.match(/#(\d+)\s*$/);
        onChange(m ? Number(m[1]) : 0);
      }}
    />
  );
}

// Ölçülü kapak görselleri (ilan başına): variantId → görsel yolu. Grup fotoğrafları yüklenirken kapak korunur.
const COVERS_KEY = 'kombinasyon-olculu-kapak';
function readCovers(): Record<string, string> {
  try { return JSON.parse(window.localStorage.getItem(COVERS_KEY) || '{}') as Record<string, string>; } catch { return {}; }
}
function writeCovers(m: Record<string, string>) {
  try { window.localStorage.setItem(COVERS_KEY, JSON.stringify(m)); } catch { /* yok */ }
}

// Ölçülü kapağı çizip ilana yükler; şablonun (referans) görselleri listeden çıkar → her ilan kendi görseliyle gider.
async function makeCovers(targets: Row[], templateImages: string[], progress: (text: string) => void) {
  const tpl = new Set(templateImages);
  const next = { ...readCovers() };
  let ok = 0;
  const errors: string[] = [];
  for (const r of targets) {
    const id = r.variantId!;
    progress(`Ölçülü kapak ${ok + errors.length + 1} / ${targets.length} hazırlanıyor…`);
    try {
      const blob = await canvasToBlob(await drawParavanCover({ count: r.count, height: r.height, potLength: r.potLength, color: r.color, colorCode: r.colorCode }));
      const data = new FormData();
      data.append('file', new File([blob], `olculu-kapak-${id}.jpg`, { type: 'image/jpeg' }));
      const out = await api<{ imagePath: string }>(`/production-costs/variants/${id}/image`, { method: 'POST', body: data });
      const old = next[String(id)];
      const coverSet = new Set(Object.values(next));
      const rest = (r.images ?? []).filter((x) => x !== old && x !== out.imagePath && !tpl.has(x) && !coverSet.has(x));
      await api('/product-center/matrix/images', { method: 'POST', json: { variantIds: [id], images: [out.imagePath, ...rest] } });
      next[String(id)] = out.imagePath;
      writeCovers(next);
      ok += 1;
    } catch (e) { errors.push(`${r.modelCode}: ${(e as Error).message}`); }
  }
  return { ok, errors };
}

/** Şablonun referans görseliyle duran (kendi kapağı olmayan) ilanlar */
function rowsNeedingCover(rows: Row[], templateImages: string[]) {
  const tpl = new Set(templateImages);
  const covers = readCovers();
  return rows.filter((r) => r.variantId && (!covers[String(r.variantId)] || (r.images ?? [])[0] !== covers[String(r.variantId)] || (r.images ?? []).some((x) => tpl.has(x))));
}

// Her ilana kendi adet/boy/saksısıyla ölçülü kapak görseli (tarayıcıda çizilir, yapay zekâ yok → adet her zaman doğru).
function MeasuredCovers({ rows, templateImages, onDone }: { rows: Row[]; templateImages: string[]; onDone: () => void }) {
  const list = rows.filter((r) => r.variantId);
  const [previewUrl, setPreviewUrl] = useState('');
  const [pick, setPick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [covers, setCovers] = useState<Record<string, string>>({});
  useEffect(() => { setCovers(readCovers()); }, []);
  const spec = (r: Row) => ({ count: r.count, height: r.height, potLength: r.potLength, color: r.color, colorCode: r.colorCode });
  const sel = list[Math.min(pick, Math.max(0, list.length - 1))];

  useEffect(() => {
    if (!sel) return;
    let alive = true;
    drawParavanCover(spec(sel)).then((c) => { if (alive) setPreviewUrl(c.toDataURL('image/jpeg', 0.8)); }).catch((e) => setProgress((e as Error).message));
    return () => { alive = false; };
  }, [sel?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  async function apply(targets: Row[]) {
    if (!targets.length) return;
    if (!window.confirm(`${targets.length} ilanın ilk görseli ölçülü kapak olacak; şablonun referans görselleri çıkarılır (kendi yüklediğiniz fotoğraflar kalır). Devam?`)) return;
    setBusy(true);
    const { ok, errors } = await makeCovers(targets, templateImages, setProgress);
    setCovers(readCovers());
    setBusy(false);
    setProgress(`${ok} ilana ölçülü kapak yazıldı.${errors.length ? ` Hata: ${errors.slice(0, 3).join('; ')}` : ''} Bitince "Pazaryerlerine gönder"e basın.`);
    onDone();
  }

  const doneCount = list.filter((r) => covers[String(r.variantId)] && (r.images ?? [])[0] === covers[String(r.variantId)]).length;

  return (
    <div className="panel p-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="font-bold">Ölçülü kapak görseli (ilk görsel)</div>
        <span className="text-sm text-slate-600">{doneCount} / {list.length} ilanda var</span>
      </div>
      <p className="mt-1 text-xs text-slate-500">
        Her ilanın ilk görseli kendi bambu adedi, bambu boyu, saksı boyu ve rengiyle ölçülü olarak çizilir (yapay zekâ değil, adet ve ölçüler her zaman doğru).
        Diğer fotoğraflar (yakın çekim, ortam) aşağıdaki &quot;Görseller&quot; bölümünden gruplara bir kez yüklenir; kapak korunur.
      </p>
      <div className="mt-3 flex flex-wrap items-start gap-4">
        {previewUrl
          ? <img src={previewUrl} alt="Önizleme" className="h-64 w-64 rounded border object-contain" /> // eslint-disable-line @next/next/no-img-element
          : <div className="flex h-64 w-64 items-center justify-center rounded border text-sm text-slate-400">Önizleme…</div>}
        <div className="flex min-w-[220px] flex-1 flex-col gap-2">
          <label className="text-xs text-slate-600">Önizlenecek ilan</label>
          <select className="field !py-1 text-sm" value={pick} onChange={(e) => setPick(Number(e.target.value))}>
            {list.map((r, i) => <option key={r.key} value={i}>{r.potLength} cm {r.color} · {r.count} adet · {r.height} cm{covers[String(r.variantId)] ? ' ✓' : ''}</option>)}
          </select>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-primary !py-1 text-sm" disabled={busy || !list.length} onClick={() => apply(list)}>Hepsine ölçülü kapak yap ({list.length})</button>
            <button type="button" className="btn btn-secondary !py-1 text-sm" disabled={busy || !sel} onClick={() => sel && apply([sel])}>Sadece bu ilana</button>
          </div>
          {progress && <div className="rounded bg-slate-50 p-2 text-sm">{progress}</div>}
        </div>
      </div>
    </div>
  );
}

type GroupMode = 'COUNT' | 'COUNT_COLOR' | 'EACH';
const GROUP_MODES: Array<{ key: GroupMode; label: string }> = [
  { key: 'COUNT', label: 'Saksı + bambu adedi (renkler aynı fotoğraf)' },
  { key: 'COUNT_COLOR', label: 'Saksı + bambu adedi + renk' },
  { key: 'EACH', label: 'Her ilan ayrı (bambu boyu dahil)' },
];

// Açılmış kombinasyon ilanlarına grup grup görsel: bir kez yüklenir, gruptaki tüm ilanlara yazılır.
function ImageGroups({ rows, templateImages, onDone }: { rows: Row[]; templateImages: string[]; onDone: () => void }) {
  const [mode, setMode] = useState<GroupMode>('COUNT');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const groups = useMemo(() => {
    const m = new Map<string, { label: string; rows: Row[] }>();
    for (const r of rows.filter((x) => x.variantId)) {
      const key = mode === 'COUNT' ? `${r.potLength}-${r.count}` : mode === 'COUNT_COLOR' ? `${r.potLength}-${r.color}-${r.count}` : r.key;
      const label = mode === 'COUNT' ? `${r.potLength} cm saksı · ${r.count} adet bambu`
        : mode === 'COUNT_COLOR' ? `${r.potLength} cm ${r.color} saksı · ${r.count} adet bambu`
        : `${r.potLength} cm ${r.color} · ${r.count} adet · ${r.height} cm`;
      const g = m.get(key) ?? { label, rows: [] };
      g.rows.push(r);
      m.set(key, g);
    }
    return Array.from(m.entries()).map(([key, g]) => ({ key, ...g }));
  }, [rows, mode]);
  const tpl = new Set(templateImages);
  const covers = typeof window === 'undefined' ? {} : readCovers();
  const coverSet = new Set(Object.values(covers));
  const own = (r: Row) => (r.images ?? []).filter((x) => !tpl.has(x) && !coverSet.has(x));

  async function save(key: string, ids: number[], images: string[]) {
    // İlanın ölçülü kapağı varsa ilk sırada kalır (grup fotoğrafları arkasına eklenir)
    const withCover = ids.filter((id) => covers[String(id)]);
    const plain = ids.filter((id) => !covers[String(id)]);
    if (plain.length) await api('/product-center/matrix/images', { method: 'POST', json: { variantIds: plain, images: images.length ? images : templateImages } }); // hepsi silinirse şablon görseline döner
    for (const id of withCover) await api('/product-center/matrix/images', { method: 'POST', json: { variantIds: [id], images: [covers[String(id)], ...images] } });
    setMsg(`${ids.length} ilanın görseli kaydedildi.`);
    void key;
    onDone();
  }

  async function upload(g: { key: string; rows: Row[] }, files: FileList | null) {
    if (!files?.length) return;
    const ids = g.rows.map((r) => r.variantId!) ;
    setBusy(g.key); setMsg('');
    try {
      const uploaded: string[] = [];
      for (const file of Array.from(files)) {
        const data = new FormData();
        data.append('file', file);
        const out = await api<{ imagePath: string }>(`/production-costs/variants/${ids[0]}/image`, { method: 'POST', body: data });
        uploaded.push(out.imagePath);
      }
      await save(g.key, ids, [...own(g.rows[0]), ...uploaded]);
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(''); }
  }

  async function change(g: { key: string; rows: Row[] }, images: string[]) {
    setBusy(g.key); setMsg('');
    try { await save(g.key, g.rows.map((r) => r.variantId!), images); } catch (e) { setMsg((e as Error).message); } finally { setBusy(''); }
  }

  const done = groups.filter((g) => own(g.rows[0]).length > 0).length;

  return (
    <div className="panel p-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="font-bold">Görseller</div>
        <select className="field !w-auto !py-1 text-sm" value={mode} onChange={(e) => setMode(e.target.value as GroupMode)}>
          {GROUP_MODES.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
        </select>
        <span className="text-sm text-slate-600">{groups.length} grup · <b>{done}</b> tanesine fotoğraf yüklendi</span>
      </div>
      <p className="mt-1 text-xs text-slate-500">
        Her gruba bir kez fotoğraf yükleyin; gruptaki tüm ilanlara yazılır ve şablonun fotoğrafının yerine geçer. İlk fotoğraf kapak olur (★ ile değiştirin).
        Fotoğrafları yükledikten sonra &quot;Pazaryerlerine gönder&quot;e basın (gönderilmiş ilanlar için tekrar gönderin).
      </p>
      {msg && <div className="mt-2 rounded bg-slate-50 p-2 text-sm">{msg}</div>}
      <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {groups.map((g) => {
          const imgs = own(g.rows[0]);
          return (
            <div key={g.key} className={`rounded border p-2 ${imgs.length ? 'border-emerald-300' : 'border-amber-300'}`}>
              <div className="text-sm font-semibold">{g.label}</div>
              <div className="text-xs text-slate-500">{g.rows.length} ilan</div>
              <div className="mt-2 flex flex-wrap gap-2">
                {imgs.length === 0 && <span className="text-xs text-amber-700">Fotoğraf yok — şablonun fotoğrafı kullanılıyor</span>}
                {imgs.map((img, i) => (
                  <div key={img} className="relative">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={apiFileUrl(img)} alt="" className={`h-16 w-16 rounded object-cover ${i === 0 ? 'ring-2 ring-emerald-500' : ''}`} />
                    <button type="button" title="Sil" className="absolute -right-1 -top-1 rounded-full bg-white p-0.5 text-red-600 shadow" disabled={Boolean(busy)} onClick={() => change(g, imgs.filter((x) => x !== img))}><Trash2 size={11} /></button>
                    {i > 0 && <button type="button" title="Kapak yap" className="absolute -left-1 -top-1 rounded-full bg-white p-0.5 text-amber-500 shadow" disabled={Boolean(busy)} onClick={() => change(g, [img, ...imgs.filter((x) => x !== img)])}><Star size={11} /></button>}
                  </div>
                ))}
              </div>
              <label className={`btn btn-secondary mt-2 !py-1 text-xs ${busy ? 'opacity-50' : 'cursor-pointer'}`}>
                <ImagePlus size={13} /> {busy === g.key ? 'Yükleniyor…' : 'Fotoğraf ekle'}
                <input type="file" accept="image/*" multiple className="hidden" disabled={Boolean(busy)} onChange={(e) => { void upload(g, e.target.files); e.target.value = ''; }} />
              </label>
            </div>
          );
        })}
      </div>
    </div>
  );
}

type AiItem = { variantId: number; status: 'NONE' | 'RUNNING' | 'DONE' | 'ERROR'; imagePath?: string | null; error?: string | null };

// Yapay zekâ ile ilan görseli: referans ürün fotoğraflarından her ilanın adet/boy/renk/saksısına göre üretilir; onaylanınca ilana yazılır.
function AiImages({ rows, onDone }: { rows: Row[]; onDone: () => void }) {
  const list = rows.filter((r) => r.variantId);
  const [items, setItems] = useState<Record<number, AiItem>>({});
  const [approved, setApproved] = useState<Record<number, boolean>>({});
  const [note, setNote] = useState('');
  const [style, setStyle] = useState<'NATURAL' | 'STUDIO'>('NATURAL');
  const [queue, setQueue] = useState<number[]>([]);
  const [msg, setMsg] = useState('');
  const [configured, setConfigured] = useState(true);
  const running = Object.values(items).filter((x) => x.status === 'RUNNING').map((x) => x.variantId);

  async function refresh(ids: number[]) {
    if (!ids.length) return;
    try {
      const out = await api<{ configured: boolean; items: AiItem[] }>(`/product-center/matrix/ai-image/status?ids=${ids.join(',')}`);
      setConfigured(out.configured);
      setItems((cur) => { const n = { ...cur }; for (const it of out.items) if (it.status !== 'NONE' || !n[it.variantId]) n[it.variantId] = it; return n; });
    } catch { /* yok */ }
  }
  useEffect(() => { void refresh(list.map((r) => r.variantId!)); }, [rows.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // çalışanları 5 sn'de bir yokla
  useEffect(() => {
    if (!running.length) return;
    const t = setTimeout(() => { void refresh(running); }, 5000);
    return () => clearTimeout(t);
  }, [items]); // eslint-disable-line react-hooks/exhaustive-deps
  // kuyruk: aynı anda en fazla 2 üretim
  useEffect(() => {
    if (!queue.length || running.length >= 2) return;
    const [next, ...rest] = queue;
    setQueue(rest);
    void start(next);
  }, [queue, items]); // eslint-disable-line react-hooks/exhaustive-deps

  async function start(variantId: number) {
    setItems((c) => ({ ...c, [variantId]: { variantId, status: 'RUNNING' } }));
    try { await api('/product-center/matrix/ai-image', { method: 'POST', json: { variantId, note, style } }); }
    catch (e) { setItems((c) => ({ ...c, [variantId]: { variantId, status: 'ERROR', error: (e as Error).message } })); }
  }
  async function approve(variantId: number, imagePath: string) {
    try {
      await api('/product-center/matrix/images', { method: 'POST', json: { variantIds: [variantId], images: [imagePath] } });
      setApproved((c) => ({ ...c, [variantId]: true }));
      setMsg('Görsel ilana yazıldı. Bitince "Pazaryerlerine gönder"e basın.');
      onDone();
    } catch (e) { setMsg((e as Error).message); }
  }
  async function approveAll() {
    const ids = list.map((r) => r.variantId!).filter((id) => items[id]?.status === 'DONE' && items[id]?.imagePath && !approved[id]);
    if (!ids.length || !window.confirm(`${ids.length} görsel ilanlara yazılacak. Bambu sayılarını kontrol ettiniz mi?`)) return;
    for (const id of ids) await approve(id, items[id].imagePath!);
  }
  const done = list.filter((r) => items[r.variantId!]?.status === 'DONE').length;

  return (
    <div className="panel p-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="font-bold">Yapay zekâ ile görsel</div>
        <span className="text-sm text-slate-600">{done} / {list.length} üretildi · {Object.keys(approved).length} onaylandı{running.length ? ` · ${running.length} üretiliyor` : ''}{queue.length ? ` · ${queue.length} sırada` : ''}</span>
        <button type="button" className="btn btn-primary !py-1 text-sm" disabled={!list.length} onClick={() => setQueue(list.map((r) => r.variantId!).filter((id) => items[id]?.status !== 'DONE' && items[id]?.status !== 'RUNNING'))}>Hepsini üret</button>
        <button type="button" className="btn btn-secondary !py-1 text-sm" disabled={!done} onClick={approveAll}>Üretilenlerin hepsini onayla</button>
        {queue.length > 0 && <button type="button" className="btn btn-secondary !py-1 text-sm" onClick={() => setQueue([])}>Sırayı durdur</button>}
      </div>
      {!configured && <div className="mt-2 rounded bg-amber-50 p-2 text-sm text-amber-800">Sunucuda GEMINI_API_KEY (veya OPENAI_API_KEY) tanımlı değil; görsel üretilemez.</div>}
      <p className="mt-1 text-xs text-slate-500">
        Gerçek ürün fotoğraflarınız örnek verilir; her ilan kendi bambu adedi, boyu, saksı boyu ve rengiyle üretilir (bir görsel ~20-60 sn). Yapay zekâ bambu sayısında yanılabilir:
        <b> onaylamadan önce sayın</b>, yanlışsa &quot;Tekrar&quot;a basın. Onaylanan görsel ilanın ana görseli olur.
      </p>
      <div className="mt-2 flex flex-wrap gap-3 text-sm">
        <label className="flex items-center gap-1"><input type="radio" checked={style === 'NATURAL'} onChange={() => setStyle('NATURAL')} /> Doğal mekân (vitrin / ofis camı önünde, gerçek fotoğraf gibi)</label>
        <label className="flex items-center gap-1"><input type="radio" checked={style === 'STUDIO'} onChange={() => setStyle('STUDIO')} /> Stüdyo (düz açık zemin)</label>
      </div>
      <input className="field mt-2 text-sm" placeholder="Ek istek (isteğe bağlı, ör. 'yapraklar daha sık olsun')" value={note} onChange={(e) => setNote(e.target.value)} />
      {msg && <div className="mt-2 rounded bg-slate-50 p-2 text-sm">{msg}</div>}
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {list.map((r) => {
          const it = items[r.variantId!];
          return (
            <div key={r.key} className={`rounded border p-2 text-xs ${approved[r.variantId!] ? 'border-emerald-400 bg-emerald-50' : ''}`}>
              <div className="font-semibold">{r.potLength} cm {r.color} · {r.count} adet · {r.height} cm</div>
              <div className="mt-1 flex h-48 items-center justify-center rounded bg-slate-50">
                {it?.status === 'DONE' && it.imagePath
                  ? <a href={apiFileUrl(it.imagePath)} target="_blank" rel="noreferrer">{/* eslint-disable-next-line @next/next/no-img-element */}<img src={apiFileUrl(it.imagePath)} alt="" className="h-48 w-auto object-contain" /></a>
                  : it?.status === 'RUNNING' ? <span className="text-sky-700">Üretiliyor…</span>
                  : it?.status === 'ERROR' ? <span className="p-2 text-red-700">{it.error}</span>
                  : queue.includes(r.variantId!) ? <span className="text-slate-500">Sırada</span>
                  : <span className="text-slate-400">Henüz üretilmedi</span>}
              </div>
              <div className="mt-1 flex gap-1">
                <button type="button" className="btn btn-secondary !py-0.5 text-xs" disabled={it?.status === 'RUNNING'} onClick={() => start(r.variantId!)}>{it?.status === 'DONE' || it?.status === 'ERROR' ? 'Tekrar' : 'Üret'}</button>
                {it?.status === 'DONE' && it.imagePath && (
                  <button type="button" className="btn btn-primary !py-0.5 text-xs" disabled={approved[r.variantId!]} onClick={() => approve(r.variantId!, it.imagePath!)}>{approved[r.variantId!] ? 'Onaylandı' : 'Onayla'}</button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default function CombinationListingPage() {
  const [cfg, setCfg] = useState(DEFAULT);
  const [cards, setCards] = useState<StockCard[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [preview, setPreview] = useState<{ source: Summary; items: Row[] } | null>(null);
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [created, setCreated] = useState<Created[]>([]);
  const [platforms, setPlatforms] = useState<string[]>(['TRENDYOL', 'HEPSIBURADA', 'N11']);
  const [sendResults, setSendResults] = useState<SendResult[]>([]);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [newCat, setNewCat] = useState('');

  function loadCategories() {
    api<Category[]>('/categories').then(setCategories).catch(() => setCategories([]));
  }

  // ERP'de paravan kategorisi yoksa buradan açılır (model kodları şablondan geldiği için kod serisi önemsiz)
  async function createCategory() {
    const name = newCat.trim();
    if (!name) return;
    try {
      const start = Math.max(9000, ...categories.map((c) => Number(c.startCode) || 0)) + 1000;
      const cat = await api<Category>('/categories', { method: 'POST', json: { name, codePrefix: 'ERH', startCode: start } });
      setNewCat('');
      loadCategories();
      patch({ categoryId: cat.id });
    } catch (e) { setMessage((e as Error).message); }
  }

  useEffect(() => {
    try { const raw = localStorage.getItem(STORAGE_KEY); if (raw) setCfg({ ...DEFAULT, ...JSON.parse(raw) }); } catch { /* yok */ }
    api<StockCard[]>('/stock-cards').then((list) => setCards(list.filter((c) => c.status !== 'PASSIVE'))).catch(() => setCards([]));
    loadCategories();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg)); } catch { /* yok */ } }, [cfg]);

  const heights = useMemo(() => nums(cfg.heights), [cfg.heights]);
  const total = cfg.pots.reduce((n, p) => n + nums(p.counts).length, 0) * cfg.colors.length * heights.length;
  const category = categories.find((c) => c.id === cfg.categoryId);
  // Bambu adet maliyeti: ilk boy = başlangıç fiyatı, her 20 cm için +artış (boy başına elle değiştirilebilir)
  const bambooCosts = useMemo(() => {
    const first = heights.length ? Math.min(...heights) : 0;
    return Object.fromEntries(heights.map((h) => {
      const auto = Number(cfg.bambooBase || 0) + Number(cfg.bambooStep || 0) * Math.round((h - first) / 20);
      const o = cfg.bambooCostOverride?.[String(h)];
      return [String(h), o != null && Number(o) > 0 ? Number(o) : auto];
    }));
  }, [heights, cfg.bambooBase, cfg.bambooStep, cfg.bambooCostOverride]);

  const leaves = useMemo(() => Object.fromEntries(heights.map((h) => {
    const o = cfg.leavesOverride?.[String(h)];
    return [String(h), o != null && Number(o) >= 0 && String(o) !== '' ? Number(o) : Math.max(0, 12 + 2 * Math.round((h - 100) / 20))];
  })), [heights, cfg.leavesOverride]);

  function patch(next: Partial<typeof DEFAULT>) {
    setCfg((c) => ({ ...c, ...next }));
    setPreview(null);
  }

  function body(extra: Record<string, unknown> = {}) {
    return {
      sourceCode: cfg.sourceCode,
      baseName: cfg.baseName,
      categoryId: cfg.categoryId || undefined,
      pots: cfg.pots.map((p) => ({ length: p.length, counts: nums(p.counts) })),
      colors: cfg.colors,
      heights,
      bambooCards: cfg.bambooCards,
      leafCardId: cfg.leafCardId || undefined,
      leaves,
      fixed: cfg.fixedEnabled ? { potCosts: cfg.potCosts, bambooCosts, overhead: cfg.overhead, defaultStock: cfg.defaultStock, leafCost: Number(cfg.leafCost) > 0 ? Number(cfg.leafCost) : undefined } : undefined,
      prices: Object.fromEntries(Object.entries(prices).filter(([, v]) => Number(v) > 0).map(([k, v]) => [k, Number(v)])),
      ...extra,
    };
  }

  async function loadPreview() {
    setBusy('preview'); setMessage(''); setCreated([]); setSendResults([]);
    try {
      const out = await api<{ source: Summary; items: Row[] }>('/product-center/matrix/preview', { method: 'POST', json: body() });
      setPreview(out);
      if (!cfg.categoryId && out.source.category) setCfg((c) => ({ ...c, categoryId: out.source.category!.id }));
    } catch (e) { setMessage((e as Error).message); } finally { setBusy(''); }
  }

  // görsel kaydından sonra önizlemeyi sessizce yenile (mesajları/gönderim sonuçlarını silmeden)
  async function refreshQuiet() {
    try {
      const out = await api<{ source: Summary; items: Row[] }>('/product-center/matrix/preview', { method: 'POST', json: body() });
      setPreview(out);
    } catch { /* yok */ }
  }

  async function updateCosts() {
    const n = preview?.items.filter((r) => r.exists).length ?? 0;
    if (!n) return;
    const keepPrice = !window.confirm(`${n} açılmış ilanın reçetesi (bambu gövde + yaprak + saksı) ve maliyeti güncellenecek.\n\nFiyatlar da yeni maliyete göre güncellensin mi?\nTamam = fiyat da güncellensin · İptal = sadece maliyet/reçete`);
    setBusy('update'); setMessage('');
    try {
      // Küçük parçalar halinde (Cloudflare 100 sn sınırı → tek istekte "Failed to fetch")
      const keys = preview!.items.filter((r) => r.exists).map((r) => r.key);
      const out = { updated: 0, items: [] as Array<{ ok: boolean; modelCode: string; error?: string }> };
      for (let i = 0; i < keys.length; i += 6) {
        const part = keys.slice(i, i + 6);
        setMessage(`Güncelleniyor… ${Math.min(i + part.length, keys.length)} / ${keys.length}`);
        let res: { updated: number; items: Array<{ ok: boolean; modelCode: string; error?: string }> } | null = null;
        for (let attempt = 0; attempt < 2 && !res; attempt += 1) {
          try { res = await api('/product-center/matrix/update-costs', { method: 'POST', json: body({ keepPrice, keys: part }) }); }
          catch (e) { if (attempt === 1) res = { updated: 0, items: part.map((k) => ({ ok: false, modelCode: k, error: (e as Error).message })) }; }
        }
        out.updated += res!.updated;
        out.items.push(...res!.items);
      }
      const bad = out.items.filter((x) => !x.ok);
      setMessage(`${out.updated} ilanın reçetesi/maliyeti güncellendi${keepPrice ? ' (fiyatlar aynı kaldı)' : ' ve fiyatları yenilendi'}.${bad.length ? ` Hata: ${bad.slice(0, 3).map((x) => `${x.modelCode}: ${x.error}`).join('; ')}` : ''}${keepPrice ? '' : ' Pazaryerlerine yeni fiyatı göndermek için "Pazaryerlerine gönder"e basın.'}`);
      await refreshQuiet();
    } catch (e) { setMessage((e as Error).message); } finally { setBusy(''); }
  }

  async function create() {
    if (!preview) return;
    const fresh = preview.items.filter((r) => !r.exists).length;
    if (!window.confirm(`${fresh} yeni ilan açılacak (ayrı barkod + model kodu, reçete otomatik). Devam edilsin mi?`)) return;
    setBusy('create'); setMessage('İlanlar oluşturuluyor… (132 ilan 1-2 dakika sürebilir)');
    try {
      const out = await api<{ items: Created[] }>('/product-center/matrix/create', { method: 'POST', json: body() });
      setCreated(out.items);
      const ok = out.items.filter((r) => r.created).length;
      const bad = out.items.filter((r) => r.error).length;
      setMessage(`${ok} ilan açıldı${bad ? `, ${bad} hata` : ''}. Şimdi platformları seçip "Pazaryerlerine gönder"e basın.`);
      await loadPreview();
    } catch (e) { setMessage((e as Error).message); } finally { setBusy(''); }
  }

  async function send() {
    const ids = (created.length ? created : (preview?.items ?? []).map((r) => ({ variantId: r.variantId ?? undefined }))).map((r) => r.variantId).filter((v): v is number => Boolean(v));
    if (!ids.length || !platforms.length) return;
    const tplImages = preview?.source.images ?? [];
    const needCover = rowsNeedingCover((preview?.items ?? []).filter((r) => r.variantId && ids.includes(r.variantId)), tplImages);
    if (needCover.length) {
      if (!window.confirm(`${needCover.length} ilan hâlâ şablonun referans görseliyle duruyor (hepsine aynı görsel gider).\n\nÖnce bu ilanlara kendi ölçülü kapağı yapılsın mı? (önerilen)\nTamam = kapak yap, sonra gönder · İptal = gönderme`)) return;
      setBusy('send');
      const out = await makeCovers(needCover, tplImages, setMessage);
      if (out.errors.length) { setMessage(`Kapak yapılamadı: ${out.errors.slice(0, 3).join('; ')}`); setBusy(''); return; }
      await refreshQuiet();
    } else if (!window.confirm(`${ids.length} ilan ${platforms.join(', ')} platformlarına gönderilecek. Devam edilsin mi?`)) return;
    setBusy('send'); setSendResults([]);
    const all: SendResult[] = [];
    try {
      // Küçük parçalar (Cloudflare 100 sn sınırı); bir parça hata verirse bir kez tekrar denenir, sonra sıradakine geçilir
      const STEP = 2;
      for (let i = 0; i < ids.length; i += STEP) {
        const part = ids.slice(i, i + STEP);
        setMessage(`Gönderiliyor… ${Math.min(i + STEP, ids.length)} / ${ids.length}`);
        let results: SendResult[] | null = null;
        for (let attempt = 0; attempt < 2 && !results; attempt += 1) {
          try { results = (await api<{ results: SendResult[] }>('/publishing/send', { method: 'POST', json: { variantIds: part, platforms } })).results; }
          catch (e) {
            if (attempt === 1) results = part.flatMap((id) => platforms.map((platform) => ({ id, platform, ok: false, errorMessage: `Bağlantı hatası: ${(e as Error).message} — tekrar gönderin` } as unknown as SendResult)));
          }
        }
        all.push(...results!);
        setSendResults([...all]);
      }
      setMessage(`Gönderim bitti: ${all.filter((r) => r.ok).length} başarılı, ${all.filter((r) => !r.ok).length} hatalı. Trendyol/HB onayı birkaç dakika sürebilir.`);
    } catch (e) { setMessage((e as Error).message); } finally { setBusy(''); }
  }

  const errorsByVariant = useMemo(() => {
    const m = new Map<number, SendResult[]>();
    for (const r of sendResults) m.set(r.id, [...(m.get(r.id) ?? []), r]);
    return m;
  }, [sendResults]);

  return (
    <AdminShell title="Kombinasyon İlan">
      <datalist id="stock-card-list">
        {cards.map((c) => <option key={c.id} value={`${c.name} #${c.id}`}>{`stok ${c.stockQuantity ?? 0}`}</option>)}
      </datalist>
      <div className="space-y-4 p-1">
        <div className="panel p-4">
          <h1 className="flex items-center gap-2 text-xl font-bold"><Grid3x3 size={20} /> Bambu Paravan / Kombinasyon İlan</h1>
          <p className="mt-1 text-sm text-slate-600">
            Saksı boyu × bambu adedi × saksı rengi × bambu boyu kombinasyonlarının her biri <b>ayrı ilan</b> olarak açılır (ayrı barkod ve model kodu, şablon ürünün görseli ve açıklaması).
            Maliyet reçeteden otomatik: <b>bambu kartı × adet + saksı kartı + şablonun sarf/işçilik/paketleme kalemleri</b>; fiyat Ürün Merkezi formülüyle. Stok kartları bir kez seçilir, tarayıcı hatırlar.
          </p>
          <div className="mt-3 grid gap-3 md:grid-cols-3">
            <div className="text-sm">Şablon ürün (görsel + açıklama buradan)
              <ProductPicker value={cfg.sourceCode} onChange={(code) => patch({ sourceCode: code })} />
            </div>
            <label className="text-sm">İlan adı başı
              <input className="field mt-1" value={cfg.baseName} onChange={(e) => patch({ baseName: e.target.value })} />
            </label>
            <label className="text-sm">Kategori (tüm platformlar buna göre)
              <select className="field mt-1" value={cfg.categoryId} onChange={(e) => patch({ categoryId: Number(e.target.value) })}>
                <option value={0}>Şablon ürünün kategorisi</option>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              <span className="mt-1 flex gap-1">
                <input className="field !py-1 text-xs" placeholder="Yoksa yeni kategori adı (ör. Bambu Paravan)" value={newCat} onChange={(e) => setNewCat(e.target.value)} />
                <button type="button" className="btn btn-secondary !py-1 text-xs" onClick={createCategory} disabled={!newCat.trim()}><Plus size={12} /> Ekle</button>
              </span>
              {category && (
                <span className={`mt-1 block text-xs ${category.trendyolCategoryId && category.hepsiburadaCategoryId && category.n11CategoryId ? 'text-emerald-700' : 'text-amber-700'}`}>
                  Trendyol {category.trendyolCategoryId ?? 'YOK'} · HB {category.hepsiburadaCategoryId ?? 'YOK'} · N11 {category.n11CategoryId ?? 'YOK'}
                  {!(category.trendyolCategoryId && category.hepsiburadaCategoryId) && <> — eksik ID&apos;ler <Link className="underline" href="/publishing">Platform Eşitleme</Link> → kategori eşleştirmeden girilir</>}
                </span>
              )}
            </label>
          </div>
          {category && (
            <PlatformCategoryFinder
              categoryId={category.id}
              categoryName={category.name}
              current={category}
              defaultQuery="paravan"
              onSaved={loadCategories}
            />
          )}
        </div>

        <div className="panel p-4">
          <label className="flex items-center gap-2 font-bold">
            <input type="checkbox" checked={cfg.fixedEnabled} onChange={(e) => patch({ fixedEnabled: e.target.checked })} />
            Sabit maliyet listesi kullan (önerilen)
          </label>
          {cfg.fixedEnabled ? (
            <>
              <p className="mt-1 text-sm text-slate-600">
                Maliyet = <b>(bambu gövde fiyatı + yaprak adedi × yaprak fiyatı) × bambu adedi + saksı maliyeti + genel gider</b>. Stok kartı fiyatı değişse de maliyet sabit kalır (reçeteye elle kalem olarak yazılır).
                Saksı maliyetleri aşağıdaki tabloda, bambu fiyatları bambu boylarının yanında.
              </p>
              <div className="mt-2 flex flex-wrap gap-3 text-sm">
                <label>İlk boy bambu gövde (adet, TL)<input className="field mt-1 w-24" type="number" value={cfg.bambooBase} onChange={(e) => patch({ bambooBase: Number(e.target.value) })} /></label>
                <label>Her 20 cm için + (TL)<input className="field mt-1 w-24" type="number" value={cfg.bambooStep} onChange={(e) => patch({ bambooStep: Number(e.target.value) })} /></label>
                <label>Yaprak (adet, TL)<input className={`field mt-1 w-24 ${Number(cfg.leafCost) > 0 || cfg.leafCardId ? '' : 'border-red-400'}`} type="number" step="0.01" value={cfg.leafCost || ''} onChange={(e) => patch({ leafCost: Number(e.target.value) })} /></label>
                <label>Genel gider (ilan başı, TL)<input className="field mt-1 w-28" type="number" value={cfg.overhead} onChange={(e) => patch({ overhead: Number(e.target.value) })} /></label>
                <label>Stok (kart seçilmezse)<input className="field mt-1 w-24" type="number" value={cfg.defaultStock} onChange={(e) => patch({ defaultStock: Number(e.target.value) })} /></label>
              </div>
            </>
          ) : (
            <p className="mt-1 text-sm text-slate-600">Maliyet stok kartlarının birim maliyetinden + şablon reçetenin sarf/işçilik kalemlerinden hesaplanır; her satırda kart seçilmeli.</p>
          )}
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <div className="panel p-4">
            <div className="mb-2 font-bold">Saksı boyları ve bambu adetleri</div>
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-slate-500"><th className="pb-1">Saksı (cm)</th><th>Bambu adetleri</th>{cfg.fixedEnabled && <th>Saksı maliyeti (TL)</th>}{cfg.colors.map((c) => <th key={c.code}>{c.name} saksı kartı</th>)}<th></th></tr></thead>
              <tbody>
                {cfg.pots.map((p, i) => (
                  <tr key={i} className="border-t">
                    <td className="py-1 pr-2"><input className="field w-16 !py-1" type="number" value={p.length} onChange={(e) => patch({ pots: cfg.pots.map((x, j) => (j === i ? { ...x, length: Number(e.target.value) } : x)) })} /></td>
                    <td className="pr-2"><input className="field w-24 !py-1" value={p.counts} onChange={(e) => patch({ pots: cfg.pots.map((x, j) => (j === i ? { ...x, counts: e.target.value } : x)) })} /></td>
                    {cfg.fixedEnabled && (
                      <td className="pr-2"><input className="field w-20 !py-1" type="number" value={cfg.potCosts[String(p.length)] ?? ''} onChange={(e) => patch({ potCosts: { ...cfg.potCosts, [String(p.length)]: Number(e.target.value) } })} /></td>
                    )}
                    {cfg.colors.map((c, ci) => (
                      <td key={c.code} className="pr-2">
                        <CardPicker
                          cards={cards}
                          value={c.potCards[String(p.length)]}
                          placeholder={`${p.length} cm ${c.name.toLowerCase()} saksı${cfg.fixedEnabled ? ' (stok için, isteğe bağlı)' : ''}`}
                          onChange={(id) => patch({ colors: cfg.colors.map((x, k) => (k === ci ? { ...x, potCards: { ...x.potCards, [String(p.length)]: id } } : x)) })}
                        />
                      </td>
                    ))}
                    <td><button type="button" className="text-red-600" onClick={() => patch({ pots: cfg.pots.filter((_, j) => j !== i) })}><Trash2 size={14} /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <button type="button" className="btn btn-secondary mt-2 !py-1 text-xs" onClick={() => patch({ pots: [...cfg.pots, { length: 0, counts: '' }] })}><Plus size={13} /> Saksı boyu ekle</button>
            <div className="mt-3 flex flex-wrap gap-2 text-xs">
              {cfg.colors.map((c, ci) => (
                <span key={ci} className="flex items-center gap-1 rounded border px-2 py-1">
                  <input className="w-16 bg-transparent" value={c.name} onChange={(e) => patch({ colors: cfg.colors.map((x, k) => (k === ci ? { ...x, name: e.target.value } : x)) })} />
                  kod <input className="w-8 bg-transparent font-mono" value={c.code} onChange={(e) => patch({ colors: cfg.colors.map((x, k) => (k === ci ? { ...x, code: e.target.value.toUpperCase().slice(0, 3) } : x)) })} />
                  <button type="button" className="text-red-600" onClick={() => patch({ colors: cfg.colors.filter((_, k) => k !== ci) })}><Trash2 size={12} /></button>
                </span>
              ))}
              <button type="button" className="btn btn-secondary !py-1 text-xs" onClick={() => patch({ colors: [...cfg.colors, { name: 'Gri', code: 'G', potCards: {} }] })}><Plus size={12} /> Renk</button>
            </div>
          </div>

          <div className="panel p-4">
            <div className="mb-2 font-bold">Bambu boyları</div>
            <input className="field mb-2" value={cfg.heights} onChange={(e) => patch({ heights: e.target.value })} />
            <div className="mb-2">
              <CardPicker cards={cards} value={cfg.leafCardId} placeholder={`Bambu yaprağı stok kartı${cfg.fixedEnabled ? ' (stok için, isteğe bağlı)' : ''}`} onChange={(id) => patch({ leafCardId: id })} />
            </div>
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-slate-500"><th className="pb-1">Boy</th>{cfg.fixedEnabled && <th>Gövde (TL)</th>}<th>Yaprak / bambu</th><th>Gövde stok kartı</th></tr></thead>
              <tbody>
                {heights.map((h) => (
                  <tr key={h} className="border-t">
                    <td className="w-20 py-1 font-semibold">{h} cm</td>
                    {cfg.fixedEnabled && (
                      <td className="w-28 pr-2">
                        <input className="field w-24 !py-1" type="number" placeholder={String(bambooCosts[String(h)])} value={cfg.bambooCostOverride?.[String(h)] ?? ''}
                          onChange={(e) => patch({ bambooCostOverride: { ...cfg.bambooCostOverride, [String(h)]: Number(e.target.value) || (undefined as unknown as number) } })} />
                        <div className="text-[11px] text-slate-500">adet {bambooCosts[String(h)]} TL</div>
                      </td>
                    )}
                    <td className="w-24 pr-2">
                      <input className="field w-20 !py-1" type="number" min={0} placeholder={String(leaves[String(h)])} value={cfg.leavesOverride?.[String(h)] ?? ''}
                        onChange={(e) => { const o = { ...cfg.leavesOverride }; if (e.target.value === '') delete o[String(h)]; else o[String(h)] = Number(e.target.value); patch({ leavesOverride: o }); }} />
                      <div className="text-[11px] text-slate-500">{leaves[String(h)]} yaprak</div>
                    </td>
                    <td><CardPicker cards={cards} value={cfg.bambooCards[String(h)]} placeholder={`${h} cm bambu gövde kartı${cfg.fixedEnabled ? ' (stok için, isteğe bağlı)' : ''}`} onChange={(id) => patch({ bambooCards: { ...cfg.bambooCards, [String(h)]: id } })} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-3 rounded bg-slate-50 p-2 text-sm">Toplam <b>{total}</b> ilan</div>
          </div>
        </div>

        <div className="panel flex flex-wrap items-center gap-2 p-4">
          <button type="button" className="btn btn-secondary" onClick={loadPreview} disabled={Boolean(busy) || !cfg.sourceCode}><Eye size={16} /> {busy === 'preview' ? 'Hesaplanıyor…' : 'Önizle (maliyet + fiyat)'}</button>
          <button type="button" className="btn btn-primary" onClick={create} disabled={Boolean(busy) || !preview}><Grid3x3 size={16} /> {busy === 'create' ? 'Oluşturuluyor…' : 'İlanları oluştur'}</button>
          <button type="button" className="btn btn-secondary" onClick={updateCosts} disabled={Boolean(busy) || !preview?.items.some((r) => r.exists)} title="Açılmış ilanların reçetesine bambu gövde + yaprak + saksı kalemlerini yazar">{busy === 'update' ? 'Güncelleniyor…' : 'Açılmış ilanların maliyetini güncelle'}</button>
          <span className="mx-2 h-6 w-px bg-slate-200" />
          {PLATFORMS.map((p) => (
            <label key={p.key} className="flex items-center gap-1 text-sm">
              <input type="checkbox" checked={platforms.includes(p.key)} onChange={(e) => setPlatforms((c) => (e.target.checked ? [...c, p.key] : c.filter((k) => k !== p.key)))} />
              {p.label}
            </label>
          ))}
          <button type="button" className="btn btn-primary" onClick={send} disabled={Boolean(busy) || !(created.some((r) => r.variantId) || preview?.items.some((r) => r.variantId))}><Send size={16} /> {busy === 'send' ? 'Gönderiliyor…' : 'Pazaryerlerine gönder'}</button>
          {message && <div className="w-full rounded bg-slate-50 p-2 text-sm">{message}</div>}
        </div>

        {preview && (
          <div className="panel overflow-x-auto p-4">
            <div className="mb-2 text-sm">
              <b>Şablon:</b> {preview.source.productName} ({preview.source.modelCode}) · {preview.source.store === 'FLORA' ? 'Flora Yapay Çiçek' : 'Erhan Flowers'} · {preview.source.imageCount} görsel ·
              sabit kalemler {money(preview.source.extrasCost)} {preview.source.extrasItems.length ? `(${preview.source.extrasItems.join(', ')})` : '(şablonun reçetesinde sarf/işçilik yok)'}
            </div>
            <table className="min-w-[1000px] w-full text-sm">
              <thead><tr className="border-b text-left text-xs uppercase text-slate-500">
                <th className="py-2 pr-2">Saksı</th><th className="pr-2">Adet</th><th className="pr-2">Bambu</th><th className="pr-2">Model kodu</th><th className="pr-2">İlan adı</th>
                <th className="pr-2 text-right">Maliyet</th><th className="pr-2">Fiyat</th><th className="pr-2 text-right">Stok</th><th>Durum</th>
              </tr></thead>
              <tbody>
                {preview.items.map((r) => {
                  const sent = r.variantId ? errorsByVariant.get(r.variantId) : undefined;
                  return (
                    <tr key={r.key} className="border-b align-top">
                      <td className="py-1 pr-2">{r.potLength} cm {r.color}</td>
                      <td className="pr-2">{r.count}</td>
                      <td className="pr-2">{r.height} cm</td>
                      <td className="pr-2 font-mono text-xs">{r.modelCode}</td>
                      <td className="pr-2 text-xs">{r.productName}</td>
                      <td className="pr-2 text-right" title={`Gövde ${r.bambooUnitCost ?? 0} × ${r.count} + yaprak ${r.leafUnitCost ?? 0} × ${r.leafQty ?? 0} (${r.leavesPerBamboo ?? 0}/bambu) + saksı ${r.potUnitCost ?? 0} + gider ${r.overhead ?? 0}`}>
                        {money(r.cost)}
                        <div className="text-[11px] text-slate-500">{r.bambooUnitCost ?? 0}×{r.count} + yaprak {Math.round(r.leafCost ?? 0)} + {r.potUnitCost ?? 0} + {r.overhead ?? 0}</div>
                        <div className="text-[11px] text-slate-500">{r.leafQty ?? 0} yaprak ({r.leavesPerBamboo ?? 0}×{r.count})</div>
                        {r.shopPrice ? <div className="text-[11px] text-slate-500">dükkan {money(r.shopPrice)}</div> : null}
                      </td>
                      <td className="pr-2">
                        <input className="field w-24 !py-1" type="number" disabled={r.exists} placeholder={String(r.price)} value={prices[r.key] ?? ''} onChange={(e) => setPrices((p) => ({ ...p, [r.key]: e.target.value }))} />
                      </td>
                      <td className="pr-2 text-right">{r.stock}</td>
                      <td className="text-xs">
                        {r.warnings.length ? <span className="text-amber-700">{r.warnings.join('; ')}</span>
                          : r.exists ? <Link className="text-emerald-700 underline" target="_blank" href={`${preview.source.store === 'FLORA' ? '/flora/urunler' : '/products'}?variantId=${r.variantId}`}>Açıldı</Link>
                          : <span className="text-sky-700">Hazır</span>}
                        {sent?.map((x) => <div key={x.platform} className={x.ok ? 'text-emerald-700' : 'text-red-700'}>{x.platform}: {x.ok ? 'gönderildi' : x.errorMessage}</div>)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {preview && preview.items.some((r) => r.variantId) && (
          <MeasuredCovers rows={preview.items} templateImages={preview.source.images ?? []} onDone={() => { void refreshQuiet(); }} />
        )}

        {preview && preview.items.some((r) => r.variantId) && (
          <AiImages rows={preview.items} onDone={() => { void refreshQuiet(); }} />
        )}

        {preview && preview.items.some((r) => r.variantId) && (
          <ImageGroups rows={preview.items} templateImages={preview.source.images ?? []} onDone={() => { void refreshQuiet(); }} />
        )}

        {created.some((r) => r.error) && (
          <div className="panel p-4 text-sm text-red-700">
            {created.filter((r) => r.error).map((r) => <div key={r.key}>{r.modelCode}: {r.error}</div>)}
          </div>
        )}
      </div>
    </AdminShell>
  );
}
