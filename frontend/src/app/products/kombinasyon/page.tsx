'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Eye, Grid3x3, Plus, Send, Trash2 } from 'lucide-react';
import { AdminShell } from '@/components/AdminShell';
import { api } from '@/lib/api';
import { ProductPicker } from '@/components/ProductPicker';
import { PlatformCategoryFinder } from '@/components/PlatformCategoryFinder';

// Kombinasyon ilanları (bambu paravan): saksı boyu × bambu adedi × saksı rengi × bambu boyu.
// Her kombinasyon ayrı ürün / ayrı ilan; maliyet reçeteden otomatik (bambu kartı × adet + saksı kartı + şablonun sarf/işçilik kalemleri).

type StockCard = { id: number; name: string; stockQuantity?: number | string | null; status?: string };
type Category = { id: number; name: string; startCode?: number; trendyolCategoryId?: number | null; hepsiburadaCategoryId?: number | null; n11CategoryId?: number | null };
type PotRow = { length: number; counts: string };
type ColorRow = { name: string; code: string; potCards: Record<string, number> };
type Row = {
  key: string; potLength: number; color: string; count: number; height: number; modelCode: string; productName: string;
  cost: number; price: number; stock: number; bambooUnitCost?: number; potUnitCost?: number; overhead?: number; shopPrice?: number; sitePrice?: number; warnings: string[]; exists: boolean; variantId: number | null;
};
type Summary = {
  modelCode: string; productName: string; store: string; imageCount: number; extrasCost: number; extrasItems: string[];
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
      fixed: cfg.fixedEnabled ? { potCosts: cfg.potCosts, bambooCosts, overhead: cfg.overhead, defaultStock: cfg.defaultStock } : undefined,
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
    if (!window.confirm(`${ids.length} ilan ${platforms.join(', ')} platformlarına gönderilecek. Devam edilsin mi?`)) return;
    setBusy('send'); setSendResults([]);
    const all: SendResult[] = [];
    try {
      for (let i = 0; i < ids.length; i += 10) {
        setMessage(`Gönderiliyor… ${Math.min(i + 10, ids.length)} / ${ids.length}`);
        const out = await api<{ results: SendResult[] }>('/publishing/send', { method: 'POST', json: { variantIds: ids.slice(i, i + 10), platforms } });
        all.push(...out.results);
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
                Maliyet = <b>bambu adet fiyatı × bambu adedi + saksı maliyeti + genel gider</b>. Stok kartı fiyatı değişse de maliyet sabit kalır (reçeteye elle kalem olarak yazılır).
                Saksı maliyetleri aşağıdaki tabloda, bambu fiyatları bambu boylarının yanında.
              </p>
              <div className="mt-2 flex flex-wrap gap-3 text-sm">
                <label>İlk boy bambu (adet, TL)<input className="field mt-1 w-24" type="number" value={cfg.bambooBase} onChange={(e) => patch({ bambooBase: Number(e.target.value) })} /></label>
                <label>Her 20 cm için + (TL)<input className="field mt-1 w-24" type="number" value={cfg.bambooStep} onChange={(e) => patch({ bambooStep: Number(e.target.value) })} /></label>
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
            <table className="w-full text-sm">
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
                    <td><CardPicker cards={cards} value={cfg.bambooCards[String(h)]} placeholder={`${h} cm bambu stok kartı${cfg.fixedEnabled ? ' (stok için, isteğe bağlı)' : ''}`} onChange={(id) => patch({ bambooCards: { ...cfg.bambooCards, [String(h)]: id } })} /></td>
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
                      <td className="pr-2 text-right" title={`Bambu ${r.bambooUnitCost ?? 0} × ${r.count} + saksı ${r.potUnitCost ?? 0} + gider ${r.overhead ?? 0}`}>
                        {money(r.cost)}
                        <div className="text-[11px] text-slate-500">{r.bambooUnitCost ?? 0}×{r.count} + {r.potUnitCost ?? 0} + {r.overhead ?? 0}</div>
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

        {created.some((r) => r.error) && (
          <div className="panel p-4 text-sm text-red-700">
            {created.filter((r) => r.error).map((r) => <div key={r.key}>{r.modelCode}: {r.error}</div>)}
          </div>
        )}
      </div>
    </AdminShell>
  );
}
