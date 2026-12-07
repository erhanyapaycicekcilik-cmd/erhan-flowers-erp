'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Eye, RefreshCw, Ruler, Save } from 'lucide-react';
import { AdminShell } from '@/components/AdminShell';
import { api, apiFileUrl } from '@/lib/api';

type Listing = {
  variantId: number;
  barcode: string;
  modelCode: string | null;
  productName: string;
  status: string;
  size: number | null;
  pack: number;
  trendyolSalePrice: number;
  n11SalePrice: number;
  hepsiburadaSalePrice: number;
  stockQuantity: number;
  imageCount: number;
  trendyolProductUrl: string | null;
  sold: number;
  favorites: number;
  ratings: number;
  statsSyncedAt: string | null;
  channels: Record<string, 'SUCCESS' | 'FAILED'>;
};

type RefPoint = { price: number; count: number; estimated: boolean };

type Row = {
  key: string;
  pack: number;
  size: number;
  leaves: number;
  stemCost: number;
  unitCost: number;
  leafTotal: number;
  material: number;
  materialManual: boolean;
  labor: number;
  overhead: number;
  expense: number;
  leafExtra: number;
  cost: number;
  profit: number;
  desi: number;
  shipping: number;
  shippingFrom: 'TRENDYOL' | 'TRENDYOL_EST' | 'TABLE' | 'MANUAL';
  shop: number;
  site: number;
  costPrice: number;
  floorPrice: number;
  market: RefPoint | null;
  ours: RefPoint | null;
  source: 'MANUAL' | 'MARKET' | 'OURS' | 'COST';
  marketplace: number;
  perPiece: number;
  floored: boolean;
  adjusted: boolean;
  marginPercent: number | null;
  state: 'MISSING' | 'EXISTS' | 'DUPLICATE' | 'OPENED_BEFORE' | 'CODE_TAKEN';
  willOpen: boolean;
  plannedModelCode: string | null;
  listings: Listing[];
  priceUpdates: Array<{ variantId: number; modelCode: string | null; status: string; current: number; next: number; changePercent: number | null }>;
  currentPrice: number;
  changePercent: number | null;
};

type Pack = { count: number; boxWidthCm: number; boxHeightCm: number; packLabor: number; packOverhead: number; packExpense: number };

type Settings = {
  stemRefLength: number;
  stemRefPrice: number;
  topLeaves: number;
  leafEveryCm: number;
  leafCost: number;
  laborPerLeaf: number;
  overheadPerLeaf: number;
  expensePerLeaf: number;
  costBasis: 'PACK' | 'LEAF';
  packs: Pack[];
  boxExtraCm: number;
  commissionPercent: number;
  shippingCost: number;
  shippingSource: 'MANUAL' | 'TRENDYOL';
  cargoTable: Record<string, number>;
  profitMarginPercent: number;
  minMarginPercent: number;
  vatPercent: number;
  priceSource: 'AUTO' | 'MARKET' | 'OURS' | 'COST';
  marketOffsetPercent: number;
  oursOffsetPercent: number;
  leaves: Record<string, number>;
  prices: Record<string, number>;
  costs: Record<string, number>;
  templateVariantId: number | null;
};

type MarketItem = { name: string; brand: string | null; seller: string | null; price: number; size: number; pack: number; url: string | null; favorites: number };

type Preview = {
  days: number;
  settings: Settings;
  summary: {
    rows: number; packs: number[]; exists: number; missing: number; duplicate: number; listings: number; seriesListings: number; others: number;
    priceUpdates: number; priceUp: number; priceDropOver10: number; floored: number; statsOldest: string | null; statsMissing: number;
    template: { variantId: number; modelCode: string | null; productName: string; favorites: number; sold: number; imageCount: number; images: string[]; manual: boolean } | null;
    codePattern: string | null;
  };
  market: { fetchedAt: string; keywords: string[]; failed: string[]; count: number; items: MarketItem[] } | null;
  cargo: { fetchedAt: string; days: number; invoices: number; shipments: number; errors: string[]; points: Array<{ x: number; y: number; count: number }> } | null;
  rows: Row[];
  others: Listing[];
  excluded: Array<{ variantId: number; productName: string; modelCode: string | null; reason: string }>;
  templates: Listing[];
};

const PLATFORMS = ['TRENDYOL', 'HEPSIBURADA', 'N11', 'TRENDRUM', 'PAZARAMA', 'IDEFIX'];
const SHORT: Record<string, string> = { TRENDYOL: 'TY', HEPSIBURADA: 'HB', N11: 'N11', TRENDRUM: 'TR', PAZARAMA: 'PZ', IDEFIX: 'İD' };
const SOURCE_LABEL: Record<Row['source'], string> = { MANUAL: 'elle', MARKET: 'piyasa', OURS: 'bizim fiyat', COST: 'maliyet zinciri' };
const CARGO_LABEL: Record<Row['shippingFrom'], string> = { TRENDYOL: 'TY', TRENDYOL_EST: 'TY*', TABLE: 'tarife', MANUAL: 'elle' };

const money = (v: number) => (v > 0 ? `${Number(v).toLocaleString('tr-TR', { maximumFractionDigits: 2 })} ₺` : '—');
const date = (v: string | null) => (v ? new Date(v).toLocaleString('tr-TR') : '—');

type NumKey = Exclude<keyof Settings, 'priceSource' | 'shippingSource' | 'leaves' | 'prices' | 'costs' | 'packs' | 'cargoTable' | 'costBasis'>;
const COST_FIELDS: Array<[NumKey, string]> = [
  ['stemRefLength', 'Referans gövde boyu (cm)'],
  ['stemRefPrice', 'Referans gövde adet maliyeti (₺)'],
  ['leafEveryCm', 'Gövdede kaç cm\'de 1 yaprak'],
  ['topLeaves', 'Tepede (ikili) yaprak'],
  ['leafCost', 'Yaprak başı maliyet (₺)'],
];
const LEAF_EXTRA_FIELDS: Array<[NumKey, string]> = [
  ['laborPerLeaf', 'İşçilik (₺ / yaprak)'],
  ['overheadPerLeaf', 'Genel gider (₺ / yaprak)'],
  ['expensePerLeaf', 'Masraf (₺ / yaprak)'],
];
const PRICE_FIELDS: Array<[NumKey, string]> = [
  ['profitMarginPercent', 'Kâr % (dükkan)'],
  ['commissionPercent', 'E-ticaret komisyonu %'],
  ['vatPercent', 'KDV %'],
  ['minMarginPercent', 'En düşük kâr % (alt sınır)'],
  ['marketOffsetPercent', 'Piyasaya göre % (−5 = %5 altı)'],
  ['oursOffsetPercent', 'Mevcut fiyatımıza göre %'],
];

const STATE: Record<Row['state'], { label: string; cls: string }> = {
  MISSING: { label: 'Eksik — açılacak', cls: 'text-amber-600' },
  EXISTS: { label: 'Var — fiyatı düzeltilecek', cls: 'text-emerald-600' },
  DUPLICATE: { label: '2+ ilan — fiyatları düzeltilecek', cls: 'text-red-600' },
  OPENED_BEFORE: { label: 'Daha önce açıldı — açılmaz', cls: 'text-slate-600' },
  CODE_TAKEN: { label: 'Model kodu kullanımda — açılmaz', cls: 'text-slate-600' },
};

function ListingCell({ l }: { l: Listing }) {
  return (
    <div className="mb-1">
      <Link className="text-emerald-700 underline" href={`/products?variantId=${l.variantId}`} target="_blank">{l.modelCode || l.barcode}</Link>
      <span className={`ml-1 text-xs ${l.status === 'ACTIVE' ? 'text-emerald-600' : 'text-slate-400'}`}>{l.status === 'ACTIVE' ? 'Satışta' : l.status}</span>
      <div className="max-w-[240px] truncate text-xs text-slate-500" title={l.productName}>{l.productName}</div>
    </div>
  );
}

function Channels({ l }: { l: Listing }) {
  return (
    <div className="flex flex-wrap gap-1">
      {PLATFORMS.map((p) => {
        const s = l.channels[p];
        const cls = s === 'SUCCESS' ? 'bg-emerald-100 text-emerald-700' : s === 'FAILED' ? 'bg-red-100 text-red-700' : 'bg-slate-100 text-slate-400';
        return <span key={p} className={`rounded px-1 text-[10px] font-semibold ${cls}`} title={`${p}: ${s === 'SUCCESS' ? 'gönderildi' : s === 'FAILED' ? 'hata' : 'gönderilmedi'}`}>{SHORT[p]}</span>;
      })}
    </div>
  );
}

function Ref({ r }: { r: RefPoint | null }) {
  if (!r) return <>—</>;
  return <span className={r.estimated ? 'italic text-slate-400' : ''} title={r.estimated ? 'Bu boyda veri yok — komşu boylardan tahmin' : `${r.count} ilanın medyanı`}>{money(r.price)}{r.estimated ? '*' : ''}</span>;
}

const cargoTableText = (t: Record<string, number>) => Object.entries(t).sort((a, b) => Number(a[0]) - Number(b[0])).map(([d, v]) => `${d}:${v}`).join(', ');
const parseCargoTable = (text: string) => Object.fromEntries(
  text.split(/[,;\n]+/).map((p) => p.split(/[:=]/).map((x) => x.trim())).filter(([d, v]) => Number(d) > 0 && Number(String(v).replace(',', '.')) > 0)
    .map(([d, v]) => [String(Math.trunc(Number(d))), Number(String(v).replace(',', '.'))]),
);

export default function BambooSeriesPage() {
  const [form, setForm] = useState<Record<string, string>>({});
  const [priceSource, setPriceSource] = useState<Settings['priceSource']>('COST');
  const [shippingSource, setShippingSource] = useState<Settings['shippingSource']>('TRENDYOL');
  const [packs, setPacks] = useState<Pack[]>([]);
  const [costBasis, setCostBasis] = useState<Settings['costBasis']>('PACK');
  const [costs, setCosts] = useState<Record<string, string>>({});
  const [templateVariantId, setTemplateVariantId] = useState<number | null>(null);
  const [boxExtraCm, setBoxExtraCm] = useState('5');
  const [shippingCost, setShippingCost] = useState('');
  const [cargoText, setCargoText] = useState('');
  const [leaves, setLeaves] = useState<Record<number, string>>({});
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [days, setDays] = useState('90');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState<'' | 'preview' | 'save' | 'market' | 'cargo'>('');
  const [message, setMessage] = useState('');
  const [packTab, setPackTab] = useState<number | null>(null);
  const [filter, setFilter] = useState<'ALL' | 'OPEN' | 'UPDATE'>('ALL');

  const pricing = () => {
    const out: Record<string, unknown> = { priceSource, shippingSource, costBasis, templateVariantId, packs, boxExtraCm, shippingCost, cargoTable: parseCargoTable(cargoText) };
    for (const [k] of [...COST_FIELDS, ...LEAF_EXTRA_FIELDS, ...PRICE_FIELDS]) if (form[k] !== undefined && form[k] !== '') out[k] = form[k];
    out.leaves = Object.fromEntries(Object.entries(leaves).filter(([, v]) => v !== ''));
    out.prices = Object.fromEntries(Object.entries(prices).filter(([, v]) => v !== '' && Number(v) > 0));
    out.costs = Object.fromEntries(Object.entries(costs).filter(([, v]) => v !== '' && Number(v) > 0));
    return out;
  };

  const applySettings = (s: Settings) => {
    setForm(Object.fromEntries([...COST_FIELDS, ...LEAF_EXTRA_FIELDS, ...PRICE_FIELDS].map(([k]) => [k, String(s[k] ?? '')])));
    setPriceSource(s.priceSource ?? 'COST');
    setShippingSource(s.shippingSource ?? 'TRENDYOL');
    setPacks(s.packs ?? []);
    setCostBasis(s.costBasis ?? 'PACK');
    setTemplateVariantId(s.templateVariantId ?? null);
    setCosts(Object.fromEntries(Object.entries(s.costs ?? {}).map(([k, v]) => [k, String(v)])));
    setBoxExtraCm(String(s.boxExtraCm ?? 5));
    setShippingCost(String(s.shippingCost ?? ''));
    setCargoText(cargoTableText(s.cargoTable ?? {}));
    setLeaves(Object.fromEntries(Object.entries(s.leaves ?? {}).map(([k, v]) => [Number(k), String(v)])));
    setPrices(Object.fromEntries(Object.entries(s.prices ?? {}).map(([k, v]) => [k, String(v)])));
  };

  async function load(body?: Record<string, unknown>) {
    setBusy('preview');
    try {
      const result = await api<Preview>('/product-center/bamboo-series/preview', { method: 'POST', json: { days: Number(days) || 90, ...(body ? { pricing: body } : {}) } });
      setPreview(result);
      if (!body) applySettings(result.settings);
      setPackTab((t) => (t && result.summary.packs.includes(t) ? t : result.summary.packs[result.summary.packs.length - 1] ?? null));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Önizleme alınamadı.');
    } finally {
      setBusy('');
    }
  }

  async function save() {
    setBusy('save');
    try {
      const saved = await api<Settings>('/product-center/bamboo-series/settings', { method: 'POST', json: pricing() });
      applySettings(saved);
      setMessage('Fiyat ayarları kaydedildi. (İlanlara henüz hiçbir şey gönderilmedi.)');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Kaydedilemedi.');
    } finally {
      setBusy('');
    }
  }

  async function refreshMarket() {
    setBusy('market');
    setMessage('Trendyol aramasından piyasa fiyatları çekiliyor (yaklaşık 15–30 sn)...');
    try {
      const r = await api<{ count: number; failed: string[] }>('/product-center/bamboo-series/market/refresh', { method: 'POST', json: {} });
      setMessage(`Piyasa: ${r.count} bambu ilanı bulundu${r.failed.length ? ` — sonuç gelmeyen aramalar: ${r.failed.join(', ')}` : ''}.`);
      setBusy('');
      await load(pricing());
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Piyasa fiyatları çekilemedi.');
      setBusy('');
    }
  }

  async function refreshCargo() {
    setBusy('cargo');
    setMessage('Trendyol kargo faturaları okunuyor (son 90 gün, birkaç dakika sürebilir)...');
    try {
      const r = await api<{ invoices: number; shipments: number; desiPoints: number; errors: string[] }>('/product-center/bamboo-series/cargo/refresh', { method: 'POST', json: { days: 90 } });
      setMessage(`Kargo: ${r.invoices} fatura, ${r.shipments} gönderi, ${r.desiPoints} farklı desi.${r.errors.length ? ` Hata: ${r.errors[0]}` : ''}`);
      setBusy('');
      await load(pricing());
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Kargo verisi çekilemedi.');
      setBusy('');
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const s = preview?.summary;
  const rows = (preview?.rows ?? []).filter((r) => (packTab == null || r.pack === packTab) && (filter === 'ALL' || (filter === 'OPEN' ? r.willOpen : r.priceUpdates.length > 0)));
  const updatePack = (i: number, patch: Partial<Pack>) => setPacks((ps) => ps.map((p, j) => (j === i ? { ...p, ...patch } : p)));

  return (
    <AdminShell title="Bambu Paket Boy Serisi">
      <div className="mb-4">
        <h2 className="flex items-center gap-2 text-lg font-bold"><Ruler size={20} /> Bambu Paket Serisi — 50–250 cm, 10&apos;ar cm · 5&apos;li ve 10&apos;lu</h2>
        <p className="text-sm text-slate-500">
          <b>Önizleme — hiçbir şey göndermez.</b> Erhan Flowers&apos;taki bambu paket ilanlarını (adında &quot;10 Adet&quot;, &quot;5&apos;li&quot; vb.) boy × paket ile eşleştirir.
          <b> Eksik</b> olanlar açılacak, <b>var olanların</b> fiyatı aynı formülle düzeltilecek; var olan / daha önce açılmış / kodu kullanımda olan satır bir daha açılmaz.
        </p>
      </div>

      <div className="rounded-md border border-line bg-white p-4">
        <div className="mb-2 font-semibold">Malzeme (bambu başı)</div>
        <div className="grid gap-3 md:grid-cols-4">
          {COST_FIELDS.map(([key, label]) => (
            <label key={key} className="text-sm">{label}
              <input className="field mt-1" type="number" min={0} value={form[key] ?? ''} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} />
            </label>
          ))}
        </div>
        <div className="mt-1 text-xs text-slate-500">
          Gövde referanstan oranla (200 cm 14 ₺ → 100 cm 7 ₺). Yaprak: gövdede her 10 cm&apos;de 1 + tepede 2 → 100 cm = 12.
          Paket malzemesi = adet × (gövde + yaprak × yaprak fiyatı); tabloda satır satır elle de yazılabilir.
        </div>

        <div className="mb-2 mt-4 flex flex-wrap items-center gap-3 font-semibold">
          İşçilik / genel gider / masraf
          <select className="field !py-1 w-auto text-sm font-normal" value={costBasis} onChange={(e) => setCostBasis(e.target.value as Settings['costBasis'])}>
            <option value="PACK">Paket başına sabit tutar</option>
            <option value="LEAF">Yaprak başına (eski)</option>
          </select>
        </div>
        {costBasis === 'LEAF' && (
          <div className="mb-2 grid gap-3 md:grid-cols-4">
            {LEAF_EXTRA_FIELDS.map(([key, label]) => (
              <label key={key} className="text-sm">{label}
                <input className="field mt-1" type="number" min={0} value={form[key] ?? ''} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} />
              </label>
            ))}
          </div>
        )}
        <div className="text-xs text-slate-500">
          Paket maliyeti = malzeme + işçilik + genel gider + masraf → üstüne kâr % (dükkan) → kargo (site) → komisyon (e-ticaret).
        </div>

        <div className="mb-2 mt-4 font-semibold">Paketler, paket giderleri ve koli</div>
        <div className="space-y-2 text-sm">
          {packs.map((p, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <input className="field w-16 !py-1" type="number" min={1} value={p.count} onChange={(e) => updatePack(i, { count: Number(e.target.value) })} /> adet ·
              koli kesiti <input className="field w-16 !py-1" type="number" min={1} value={p.boxWidthCm} onChange={(e) => updatePack(i, { boxWidthCm: Number(e.target.value) })} /> ×
              <input className="field w-16 !py-1" type="number" min={1} value={p.boxHeightCm} onChange={(e) => updatePack(i, { boxHeightCm: Number(e.target.value) })} /> cm ·
              {costBasis === 'PACK' && (<>
                işçilik <input className="field w-20 !py-1" type="number" min={0} value={p.packLabor} onChange={(e) => updatePack(i, { packLabor: Number(e.target.value) })} /> ₺ ·
                genel gider <input className="field w-20 !py-1" type="number" min={0} value={p.packOverhead} onChange={(e) => updatePack(i, { packOverhead: Number(e.target.value) })} /> ₺ ·
                masraf <input className="field w-20 !py-1" type="number" min={0} value={p.packExpense} onChange={(e) => updatePack(i, { packExpense: Number(e.target.value) })} /> ₺
              </>)}
              <button type="button" className="text-xs text-red-600 underline" onClick={() => setPacks((ps) => ps.filter((_, j) => j !== i))}>sil</button>
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="text-xs text-emerald-700 underline" onClick={() => setPacks((ps) => [...ps, { count: 3, boxWidthCm: 12, boxHeightCm: 12, packLabor: 0, packOverhead: 0, packExpense: 0 }])}>+ paket ekle</button>
            <span className="ml-4">Koli boyu = bambu boyu + <input className="field inline w-16 !py-1" type="number" min={0} value={boxExtraCm} onChange={(e) => setBoxExtraCm(e.target.value)} /> cm</span>
            <span className="text-xs text-slate-500">Desi = boy × en × yükseklik ÷ 3000 (10&apos;lu 180 cm: 185 × 20 × 20 ÷ 3000 ≈ 25)</span>
          </div>
        </div>

        <div className="mb-2 mt-4 font-semibold">Kargo (desiden)</div>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <select className="field !py-1 w-auto" value={shippingSource} onChange={(e) => setShippingSource(e.target.value as Settings['shippingSource'])}>
            <option value="TRENDYOL">Trendyol kargo faturalarından (desi → ₺)</option>
            <option value="MANUAL">Elle tarife</option>
          </select>
          <button type="button" className="btn btn-secondary !py-1" onClick={refreshCargo} disabled={busy !== ''}>
            <RefreshCw size={14} /> {busy === 'cargo' ? 'Okunuyor...' : 'Kargo verisini çek (Trendyol)'}
          </button>
          {preview?.cargo
            ? <span className="text-xs text-slate-500">Son çekim {date(preview.cargo.fetchedAt)} · {preview.cargo.shipments} gönderi · {preview.cargo.points.length} desi</span>
            : <span className="text-xs text-amber-700">Henüz çekilmedi — elle tarife kullanılır.</span>}
        </div>
        <div className="mt-2 grid gap-3 text-sm md:grid-cols-3">
          <label className="md:col-span-2">Elle desi tarifesi (desi:₺, virgülle — ör. 5:120, 15:200, 25:300)
            <input className="field mt-1" value={cargoText} onChange={(e) => setCargoText(e.target.value)} placeholder="5:120, 15:200, 25:300" />
          </label>
          <label>Tarife de yoksa tek tutar (₺)
            <input className="field mt-1" type="number" min={0} value={shippingCost} onChange={(e) => setShippingCost(e.target.value)} />
          </label>
        </div>

        <div className="mb-2 mt-4 font-semibold">Fiyat</div>
        <div className="grid gap-3 md:grid-cols-4">
          <label className="text-sm">Fiyat neye göre?
            <select className="field mt-1" value={priceSource} onChange={(e) => setPriceSource(e.target.value as Settings['priceSource'])}>
              <option value="COST">Maliyet zinciri (dükkan → site → e-ticaret)</option>
              <option value="AUTO">Otomatik: piyasa → bizim fiyat → maliyet</option>
              <option value="MARKET">Piyasa fiyatı</option>
              <option value="OURS">Bizim mevcut fiyatımız</option>
            </select>
          </label>
          {PRICE_FIELDS.map(([key, label]) => (
            <label key={key} className="text-sm">{label}
              <input className="field mt-1" type="number" value={form[key] ?? ''} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} />
            </label>
          ))}
          <label className="text-sm">Satış dönemi (gün)
            <input className="field mt-1" type="number" min={7} max={365} value={days} onChange={(e) => setDays(e.target.value)} />
          </label>
        </div>
        <div className="mt-1 text-xs text-slate-500">
          <b>Dükkan</b> = maliyet × (1 + kâr) × (1 + KDV) · <b>Site</b> = (dükkan − KDV + kargo) + KDV · <b>E-ticaret</b> = (site − KDV) × (1 + komisyon) + KDV, sonu …9 — pazaryerine bu gider.
          Öneri &quot;en düşük kâr&quot;ın altına inmez; aynı pakette büyük boy küçükten ucuz olamaz.
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className="btn btn-secondary" onClick={() => load(pricing())} disabled={busy !== ''}>
            <Eye size={16} /> {busy === 'preview' ? 'Hesaplanıyor...' : 'Yeniden hesapla'}
          </button>
          <button type="button" className="btn btn-secondary" onClick={refreshMarket} disabled={busy !== ''}>
            <RefreshCw size={16} /> {busy === 'market' ? 'Çekiliyor...' : 'Piyasa fiyatlarını çek (Trendyol)'}
          </button>
          <button type="button" className="btn btn-primary" onClick={save} disabled={busy !== ''}>
            <Save size={16} /> {busy === 'save' ? 'Kaydediliyor...' : 'Ayarları kaydet'}
          </button>
        </div>
      </div>

      {message && <div className="mt-3 rounded-md border border-line bg-slate-50 p-3 text-sm">{message}</div>}

      {s && (
        <div className="mt-4 grid gap-2 text-sm md:grid-cols-6">
          <div className="rounded-md border border-line bg-white p-3"><div className="text-xs text-slate-500">Hedef ilan (paket × boy)</div><div className="text-xl font-bold">{s.rows}</div></div>
          <button type="button" onClick={() => setFilter('OPEN')} className={`rounded-md border p-3 text-left ${filter === 'OPEN' ? 'border-emerald-500' : 'border-line'} bg-white`}><div className="text-xs text-slate-500">Eksik — açılacak</div><div className="text-xl font-bold text-amber-600">{s.missing}</div></button>
          <button type="button" onClick={() => setFilter('UPDATE')} className={`rounded-md border p-3 text-left ${filter === 'UPDATE' ? 'border-emerald-500' : 'border-line'} bg-white`}><div className="text-xs text-slate-500">Fiyatı düzeltilecek ilan</div><div className="text-xl font-bold text-emerald-700">{s.priceUpdates}</div></button>
          <div className="rounded-md border border-line bg-white p-3"><div className="text-xs text-slate-500">Zam / %10+ indirim</div><div className="text-xl font-bold">{s.priceUp} / <span className="text-red-600">{s.priceDropOver10}</span></div></div>
          <div className="rounded-md border border-line bg-white p-3"><div className="text-xs text-slate-500">Aynı satırda 2+ ilan</div><div className="text-xl font-bold text-red-600">{s.duplicate}</div></div>
          <button type="button" onClick={() => setFilter('ALL')} className={`rounded-md border p-3 text-left ${filter === 'ALL' ? 'border-emerald-500' : 'border-line'} bg-white`}><div className="text-xs text-slate-500">Seri dışı bambu ilanı</div><div className="text-xl font-bold">{s.others}</div></button>
        </div>
      )}

      {preview && !preview.market && <div className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">Piyasa fiyatı henüz çekilmedi — &quot;Piyasa fiyatlarını çek&quot;e basın.</div>}
      {s && (
        <div className="mt-3 rounded-md border border-line bg-slate-50 p-3 text-xs text-slate-600">
          {s.template
            ? <>Eksik ilanlar <b>{s.template.modelCode}</b> — {s.template.productName} ({s.template.sold} satış, {s.template.favorites} favori, {s.template.imageCount} görsel{s.template.manual ? ', elle seçildi' : ', en çok satan tekli bambu'}) ilanının görselleriyle, model kodu <b>{s.codePattern}</b> ile açılacak. Her boya ayrıca ölçülü kapak eklenecek. </>
            : <>Görsel şablonu olacak bambu ilanı bulunamadı. </>}
          {s.template && s.template.images.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {s.template.images.slice(0, 8).map((src, i) => (
                <a key={i} href={apiFileUrl(src)} target="_blank" rel="noreferrer">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={apiFileUrl(src)} alt={`Şablon görseli ${i + 1}`} className="h-20 w-20 rounded border border-line bg-white object-contain" />
                </a>
              ))}
            </div>
          )}
          Favori sayıları en eski güncelleme: {date(s.statsOldest)}{s.statsMissing ? `, hiç çekilmemiş ${s.statsMissing} ilan` : ''} — Pazar Zekâsı → Ürün Performansı&apos;ndan senkronlayın.
        </div>
      )}

      {preview && (
        <div className="mt-4 rounded-md border border-line bg-white p-4">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            {s?.packs.map((p) => (
              <button key={p} type="button" onClick={() => setPackTab(p)} className={`rounded-md border px-3 py-1 text-sm font-semibold ${packTab === p ? 'border-emerald-500 bg-emerald-50' : 'border-line'}`}>{p}&apos;li paket</button>
            ))}
            <span className="ml-2 text-xs text-slate-500">{rows.length} satır{filter !== 'ALL' ? ` · filtre: ${filter === 'OPEN' ? 'açılacaklar' : 'fiyatı düzeltilecekler'}` : ''}</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-slate-500">
                  <th className="py-2 pr-3">Boy</th><th className="pr-3">Durum</th><th className="pr-3">İlan</th><th className="pr-3">Yaprak</th>
                  <th className="pr-3">Malzeme</th><th className="pr-3">+ Gider</th><th className="pr-3">= Maliyet</th><th className="pr-3">+ Kâr</th>
                  <th className="pr-3">Desi / kargo</th><th className="pr-3">Dükkan</th><th className="pr-3">Site</th>
                  <th className="pr-3">E-ticaret (maliyetten)</th><th className="pr-3">Bizim</th><th className="pr-3">Piyasa</th>
                  <th className="pr-3">Yeni fiyat</th><th className="pr-3">Adet başı</th><th className="pr-3">Kâr</th><th className="pr-3">Şu an → değişim</th><th>Platformlar</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const main = r.listings[0];
                  return (
                    <tr key={r.key} className={`border-b align-top ${r.willOpen ? 'bg-amber-50/40' : ''}`}>
                      <td className="py-2 pr-3 font-semibold">{r.size} cm</td>
                      <td className={`pr-3 text-xs ${STATE[r.state].cls}`}>{STATE[r.state].label}</td>
                      <td className="pr-3">{r.listings.length ? r.listings.map((l) => <ListingCell key={l.variantId} l={l} />) : r.plannedModelCode ? <span className="text-xs text-slate-500">yeni: {r.plannedModelCode}</span> : '—'}</td>
                      <td className="pr-3">
                        <input className="field w-16 !py-1" type="number" min={0} placeholder={String(r.leaves)} value={leaves[r.size] ?? ''} onChange={(e) => setLeaves((m) => ({ ...m, [r.size]: e.target.value }))} />
                      </td>
                      <td className="pr-3" title={`Bambu başı ${money(r.unitCost)} (gövde ${money(r.stemCost)} + ${r.leaves} yaprak) × ${r.pack}`}>
                        <input className="field w-24 !py-1" type="number" min={0} placeholder={String(r.material)} value={costs[r.key] ?? ''} onChange={(e) => setCosts((m) => ({ ...m, [r.key]: e.target.value }))} />
                        <div className="text-[10px] text-slate-400">{r.materialManual ? 'elle' : `bambu başı ${money(r.unitCost)}`}</div>
                      </td>
                      <td className="pr-3 whitespace-nowrap text-xs" title={`İşçilik ${money(r.labor)} + genel gider ${money(r.overhead)} + masraf ${money(r.expense)}`}>
                        {money(r.leafExtra)}<div className="text-[10px] text-slate-400">{money(r.labor)} / {money(r.overhead)} / {money(r.expense)}</div>
                      </td>
                      <td className="pr-3 whitespace-nowrap font-semibold">{money(r.cost)}</td>
                      <td className="pr-3 whitespace-nowrap">{money(r.profit)}<div className="text-[10px] text-slate-400">%{preview.settings.profitMarginPercent}</div></td>
                      <td className="pr-3 whitespace-nowrap">{r.desi} desi<div className="text-[10px] text-slate-500">{money(r.shipping)} ({CARGO_LABEL[r.shippingFrom]})</div></td>
                      <td className="pr-3 whitespace-nowrap">{money(r.shop)}</td>
                      <td className="pr-3 whitespace-nowrap">{money(r.site)}</td>
                      <td className="pr-3 whitespace-nowrap">{money(r.costPrice)}<div className="text-[10px] text-slate-400">alt sınır {money(r.floorPrice)}</div></td>
                      <td className="pr-3 whitespace-nowrap"><Ref r={r.ours} /></td>
                      <td className="pr-3 whitespace-nowrap"><Ref r={r.market} /></td>
                      <td className="pr-3">
                        <input className="field w-24 !py-1 font-semibold" type="number" min={0} placeholder={r.marketplace ? String(r.marketplace) : ''} value={prices[r.key] ?? ''} onChange={(e) => setPrices((m) => ({ ...m, [r.key]: e.target.value }))} />
                        <div className="text-[10px] text-slate-500">{SOURCE_LABEL[r.source]}{r.floored ? ' · alt sınıra çekildi' : ''}{r.adjusted ? ' · küçük boya eşitlendi' : ''}</div>
                      </td>
                      <td className="pr-3 whitespace-nowrap">{money(r.perPiece)}</td>
                      <td className={`pr-3 whitespace-nowrap ${r.marginPercent != null && r.marginPercent < 20 ? 'text-red-600' : ''}`}>{r.marginPercent == null ? '—' : `%${r.marginPercent}`}</td>
                      <td className="pr-3 whitespace-nowrap text-xs">
                        {r.priceUpdates.length ? r.priceUpdates.map((u) => (
                          <div key={u.variantId} className={u.changePercent != null && u.changePercent < -10 ? 'font-semibold text-red-600' : u.changePercent != null && u.changePercent > 0 ? 'text-emerald-700' : ''}>
                            {money(u.current)} → {money(u.next)}{u.changePercent == null ? '' : ` (${u.changePercent > 0 ? '+' : ''}${u.changePercent}%)`}
                          </div>
                        )) : '—'}
                      </td>
                      <td>{main ? <Channels l={main} /> : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="mt-2 text-xs text-slate-500">
            Kâr = yeni fiyattan KDV, komisyon ve kargo ayrıldıktan sonra paket maliyetine göre. Malzeme / yaprak / fiyat kutularına yazıp &quot;Yeniden hesapla&quot;; kalıcı olması için &quot;Ayarları kaydet&quot;.
            %10&apos;dan fazla indirim fiyat koruması nedeniyle gönderimde ayrıca onay isteyecek.
          </div>
        </div>
      )}

      {preview?.market && (
        <details className="mt-4 rounded-md border border-line bg-white p-4 text-sm">
          <summary className="cursor-pointer font-bold">Piyasa verisi — {preview.market.count} rakip ilan · {date(preview.market.fetchedAt)}</summary>
          <div className="mt-1 text-xs text-slate-500">Aramalar: {preview.market.keywords.join(', ')}. Saksılı, paravan ve Erhan mağazası hariç. Karşılaştırmada sadece aynı paket adedi kullanılır.</div>
          <table className="mt-2 w-full text-sm">
            <tbody>
              {preview.market.items.map((m, i) => (
                <tr key={i} className="border-b">
                  <td className="py-1 pr-3 font-semibold">{m.size} cm · {m.pack} adet</td>
                  <td className="pr-3">{money(m.price)}</td>
                  <td className="pr-3">{m.url ? <a className="text-emerald-700 underline" href={m.url} target="_blank" rel="noreferrer">{m.name}</a> : m.name}</td>
                  <td className="pr-3 text-xs text-slate-500">{m.brand ?? m.seller ?? ''}</td>
                  <td className="text-xs text-slate-500">{m.favorites} fav.</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}

      {preview?.cargo && preview.cargo.points.length > 0 && (
        <details className="mt-4 rounded-md border border-line bg-white p-4 text-sm">
          <summary className="cursor-pointer font-bold">Trendyol kargo: desi → ₺ ({preview.cargo.shipments} gönderi, son {preview.cargo.days} gün)</summary>
          <div className="mt-2 flex flex-wrap gap-2">
            {preview.cargo.points.map((p) => <span key={p.x} className="rounded border border-line px-2 py-1 text-xs">{p.x} desi: {money(p.y)} <span className="text-slate-400">({p.count})</span></span>)}
          </div>
        </details>
      )}

      {preview && preview.templates.length > 0 && (
        <div className="mt-4 rounded-md border border-line bg-white p-4">
          <div className="mb-1 font-bold">En çok satan tekli bambu ilanları — görsel şablonu</div>
          <div className="mb-2 text-xs text-slate-500">
            Sıra: görseli olan → satış (son {preview.days} gün) → favori → değerlendirme. Yeşil satır şablondur; başkasını seçmek için &quot;Şablon yap&quot;, kalıcı olması için &quot;Ayarları kaydet&quot;.
            {templateVariantId ? <> <button type="button" className="text-emerald-700 underline" onClick={() => { setTemplateVariantId(null); void load({ ...pricing(), templateVariantId: null }); }}>Otomatiğe dön</button></> : null}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-slate-500"><th className="py-2 pr-3">İlan</th><th className="pr-3">Boy</th><th className="pr-3">Paket</th><th className="pr-3">Satış</th><th className="pr-3">Favori</th><th className="pr-3">Yorum</th><th className="pr-3">Görsel</th><th className="pr-3">Trendyol</th><th></th></tr></thead>
              <tbody>
                {preview.templates.map((l) => (
                  <tr key={l.variantId} className={`border-b align-top ${l.variantId === s?.template?.variantId ? 'bg-emerald-50' : ''}`}>
                    <td className="py-2 pr-3"><ListingCell l={l} /></td>
                    <td className="pr-3">{l.size ? `${l.size} cm` : '—'}</td>
                    <td className="pr-3">{l.pack} adet</td>
                    <td className="pr-3">{l.sold}</td>
                    <td className="pr-3">{l.favorites}</td>
                    <td className="pr-3">{l.ratings}</td>
                    <td className="pr-3">{l.imageCount}</td>
                    <td className="pr-3">{l.trendyolProductUrl ? <a className="text-emerald-700 underline" href={l.trendyolProductUrl} target="_blank" rel="noreferrer">aç</a> : '—'}</td>
                    <td>
                      {l.variantId === s?.template?.variantId ? <span className="text-xs font-semibold text-emerald-700">şablon</span> : (
                        <button type="button" className="text-xs text-emerald-700 underline" disabled={busy !== '' || l.imageCount === 0}
                          onClick={() => { setTemplateVariantId(l.variantId); void load({ ...pricing(), templateVariantId: l.variantId }); }}>Şablon yap</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {preview && preview.others.length > 0 && (
        <details className="mt-4 rounded-md border border-line bg-white p-4 text-sm">
          <summary className="cursor-pointer font-bold">Seri dışı bambu ilanları ({preview.others.length}) — tekli, başka paket adedi veya 10&apos;un katı olmayan boy; dokunulmaz</summary>
          <table className="mt-2 w-full text-sm">
            <tbody>
              {preview.others.map((l) => (
                <tr key={l.variantId} className="border-b align-top">
                  <td className="py-2 pr-3 font-semibold">{l.size ? `${l.size} cm` : 'boy yok'} · {l.pack} adet</td>
                  <td className="pr-3"><ListingCell l={l} /></td>
                  <td className="pr-3">{money(l.trendyolSalePrice)}</td>
                  <td className="pr-3">{l.sold} satış / {l.favorites} fav.</td>
                  <td><Channels l={l} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}

      {preview && preview.excluded.length > 0 && (
        <details className="mt-4 rounded-md border border-line bg-white p-4 text-sm">
          <summary className="cursor-pointer font-bold">Seriye girmeyen bambu ilanları ({preview.excluded.length}) — saksılı, paravan vb.</summary>
          <ul className="mt-2 space-y-1">
            {preview.excluded.map((x) => (
              <li key={x.variantId}><span className="text-slate-400">[{x.reason}]</span> {x.modelCode ?? ''} — {x.productName}</li>
            ))}
          </ul>
        </details>
      )}
    </AdminShell>
  );
}
