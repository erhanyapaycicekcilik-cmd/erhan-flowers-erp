'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Eye, RefreshCw, Ruler, Save } from 'lucide-react';
import { AdminShell } from '@/components/AdminShell';
import { api } from '@/lib/api';

type Listing = {
  variantId: number;
  barcode: string;
  modelCode: string | null;
  productName: string;
  status: string;
  size: number | null;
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
  recipeCost: number | null;
};

type RefPoint = { price: number; count: number; estimated: boolean };

type Row = {
  size: number;
  leaves: number;
  stemCost: number;
  leafTotal: number;
  leafExtra: number;
  cost: number;
  shop: number;
  site: number;
  shipping: number;
  shippingFrom: 'TRENDYOL' | 'TRENDYOL_EST' | 'MANUAL';
  costPrice: number;
  floorPrice: number;
  market: RefPoint | null;
  ours: RefPoint | null;
  source: 'MANUAL' | 'MARKET' | 'OURS' | 'COST';
  marketplace: number;
  floored: boolean;
  adjusted: boolean;
  marginPercent: number | null;
  state: 'MISSING' | 'EXISTS' | 'DUPLICATE' | 'OPENED_BEFORE' | 'CODE_TAKEN';
  willOpen: boolean;
  plannedModelCode: string | null;
  listings: Listing[];
  currentPrice: number;
  changePercent: number | null;
};

type Settings = {
  stemRefLength: number;
  stemRefPrice: number;
  topLeaves: number;
  leafEveryCm: number;
  leafCost: number;
  laborPerLeaf: number;
  overheadPerLeaf: number;
  expensePerLeaf: number;
  commissionPercent: number;
  shippingCost: number;
  shippingSource: 'MANUAL' | 'TRENDYOL';
  profitMarginPercent: number;
  minMarginPercent: number;
  vatPercent: number;
  priceSource: 'AUTO' | 'MARKET' | 'OURS' | 'COST';
  marketOffsetPercent: number;
  oursOffsetPercent: number;
  leaves: Record<string, number>;
  prices: Record<string, number>;
};

type MarketItem = { name: string; brand: string | null; seller: string | null; price: number; size: number; url: string | null; favorites: number };

type Preview = {
  days: number;
  settings: Settings;
  summary: {
    sizes: number; exists: number; missing: number; duplicate: number; blocked: number; listings: number; offGrid: number; unparsed: number;
    priceDropOver10: number; floored: number; costMissing: boolean; statsOldest: string | null; statsMissing: number;
    template: { variantId: number; modelCode: string | null; productName: string; favorites: number; imageCount: number } | null;
  };
  market: { fetchedAt: string; keywords: string[]; failed: string[]; count: number; items: MarketItem[] } | null;
  cargo: { fetchedAt: string; days: number; invoices: number; shipments: number; matched: number; errors: string[] } | null;
  rows: Row[];
  offGrid: Listing[];
  unparsed: Listing[];
  excluded: Array<{ variantId: number; productName: string; modelCode: string | null; reason: string }>;
  templates: Listing[];
};

const PLATFORMS = ['TRENDYOL', 'HEPSIBURADA', 'N11', 'TRENDRUM', 'PAZARAMA', 'IDEFIX'];
const SHORT: Record<string, string> = { TRENDYOL: 'TY', HEPSIBURADA: 'HB', N11: 'N11', TRENDRUM: 'TR', PAZARAMA: 'PZ', IDEFIX: 'İD' };
const SOURCE_LABEL: Record<Row['source'], string> = { MANUAL: 'elle', MARKET: 'piyasa', OURS: 'bizim fiyat', COST: 'maliyet' };

const money = (v: number) => (v > 0 ? `${Number(v).toLocaleString('tr-TR', { maximumFractionDigits: 2 })} ₺` : '—');
const date = (v: string | null) => (v ? new Date(v).toLocaleString('tr-TR') : '—');

type NumKey = Exclude<keyof Settings, 'priceSource' | 'shippingSource' | 'leaves' | 'prices'>;
const COST_FIELDS: Array<[NumKey, string]> = [
  ['stemRefLength', 'Referans gövde boyu (cm)'],
  ['stemRefPrice', 'Referans gövde adet maliyeti (₺)'],
  ['leafEveryCm', 'Gövdede kaç cm\'de 1 yaprak'],
  ['topLeaves', 'Tepede (ikili) yaprak'],
  ['leafCost', 'Yaprak başı maliyet (₺)'],
  ['laborPerLeaf', 'İşçilik (₺ / yaprak)'],
  ['overheadPerLeaf', 'Genel gider (₺ / yaprak)'],
  ['expensePerLeaf', 'Masraf (₺ / yaprak)'],
  ['shippingCost', 'Kargo (₺) — Trendyol verisi yoksa'],
];
const PRICE_FIELDS: Array<[NumKey, string]> = [
  ['profitMarginPercent', 'Kâr % (dükkan)'],
  ['commissionPercent', 'E-ticaret komisyonu %'],
  ['minMarginPercent', 'En düşük kâr % (alt sınır)'],
  ['vatPercent', 'KDV %'],
  ['marketOffsetPercent', 'Piyasaya göre % (−5 = %5 altı)'],
  ['oursOffsetPercent', 'Mevcut fiyatımıza göre %'],
];

const STATE: Record<Row['state'], { label: string; cls: string }> = {
  MISSING: { label: 'Eksik — açılacak', cls: 'text-amber-600' },
  EXISTS: { label: 'Var — açılmaz', cls: 'text-emerald-600' },
  DUPLICATE: { label: 'Aynı boyda 2+ ilan — açılmaz', cls: 'text-red-600' },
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

export default function BambooSeriesPage() {
  const [form, setForm] = useState<Record<string, string>>({});
  const [priceSource, setPriceSource] = useState<Settings['priceSource']>('COST');
  const [shippingSource, setShippingSource] = useState<Settings['shippingSource']>('TRENDYOL');
  const [leaves, setLeaves] = useState<Record<number, string>>({});
  const [prices, setPrices] = useState<Record<number, string>>({});
  const [days, setDays] = useState('90');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState<'' | 'preview' | 'save' | 'market' | 'cargo'>('');
  const [message, setMessage] = useState('');
  const [filter, setFilter] = useState<'ALL' | 'OPEN' | 'CLOSED' | 'DUPLICATE'>('ALL');

  const pricing = () => {
    const out: Record<string, unknown> = { priceSource, shippingSource };
    for (const [k] of [...COST_FIELDS, ...PRICE_FIELDS]) if (form[k] !== undefined && form[k] !== '') out[k] = form[k];
    out.leaves = Object.fromEntries(Object.entries(leaves).filter(([, v]) => v !== ''));
    out.prices = Object.fromEntries(Object.entries(prices).filter(([, v]) => v !== '' && Number(v) > 0));
    return out;
  };

  const applySettings = (s: Settings) => {
    setForm(Object.fromEntries([...COST_FIELDS, ...PRICE_FIELDS].map(([k]) => [k, String(s[k] ?? '')])));
    setPriceSource(s.priceSource ?? 'COST');
    setShippingSource(s.shippingSource ?? 'TRENDYOL');
    setLeaves(Object.fromEntries(Object.entries(s.leaves ?? {}).map(([k, v]) => [Number(k), String(v)])));
    setPrices(Object.fromEntries(Object.entries(s.prices ?? {}).map(([k, v]) => [Number(k), String(v)])));
  };

  async function load(body?: Record<string, unknown>) {
    setBusy('preview');
    try {
      const result = await api<Preview>('/product-center/bamboo-series/preview', { method: 'POST', json: { days: Number(days) || 90, ...(body ? { pricing: body } : {}) } });
      setPreview(result);
      if (!body) applySettings(result.settings);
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
      setMessage(`Piyasa: ${r.count} tekli bambu ilanı bulundu${r.failed.length ? ` — sonuç gelmeyen aramalar: ${r.failed.join(', ')}` : ''}.`);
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
      const r = await api<{ invoices: number; shipments: number; matched: number; errors: string[] }>('/product-center/bamboo-series/cargo/refresh', { method: 'POST', json: { days: 90 } });
      setMessage(`Kargo: ${r.invoices} fatura, ${r.shipments} gönderi; ${r.matched} tanesi tek adet tekli bambu siparişiyle eşleşti.${r.errors.length ? ` Hata: ${r.errors[0]}` : ''}`);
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
  const rows = (preview?.rows ?? []).filter((r) => filter === 'ALL' || (filter === 'OPEN' ? r.willOpen : filter === 'CLOSED' ? !r.willOpen : r.state === 'DUPLICATE'));
  const card = (key: typeof filter, label: string, value: number, cls = '') => (
    <button type="button" onClick={() => setFilter(key)} className={`rounded-md border p-3 text-left ${filter === key ? 'border-emerald-500' : 'border-line'} bg-white`}>
      <div className="text-xs text-slate-500">{label}</div><div className={`text-xl font-bold ${cls}`}>{value}</div>
    </button>
  );

  return (
    <AdminShell title="Tekli Bambu Boy Serisi">
      <div className="mb-4">
        <h2 className="flex items-center gap-2 text-lg font-bold"><Ruler size={20} /> Tekli Bambu (Saksısız) — 50–250 cm, 10&apos;ar cm</h2>
        <p className="text-sm text-slate-500">
          <b>1. adım — sadece okuma.</b> Erhan Flowers&apos;taki tekli saksısız bambu ilanlarını 50, 60 … 250 cm (21 boy, her boy ayrı ilan) ile eşleştirir.
          Fiyat; maliyet (gövde + yaprak + işçilik + paketleme, kargo), bizim mevcut fiyatlarımız ve piyasa fiyatına bakılarak önerilir. Bu ekran ilan açmaz, fiyat göndermez.
          <b> Var olan / daha önce açılmış / model kodu kullanımda olan boy bir daha açılmaz.</b>
        </p>
      </div>

      <div className="rounded-md border border-line bg-white p-4">
        <div className="mb-2 font-semibold">Maliyet</div>
        <div className="grid gap-3 md:grid-cols-5">
          {COST_FIELDS.map(([key, label]) => (
            <label key={key} className="text-sm">{label}
              <input className="field mt-1" type="number" min={0} value={form[key] ?? ''} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} />
            </label>
          ))}
        </div>
        <div className="mt-1 text-xs text-slate-500">
          Gövde referanstan oranla: 200 cm 14 ₺ → 100 cm yarım gövde 7 ₺, 160 cm 11,20 ₺ (gövde 10 cm kısa kesilir, tepe yaprağı tamamlar).
          Yaprak: gövdede her 10 cm&apos;de 1 tekli + tepede 2 ikili → 100 cm = 12. Maliyet = gövde + yaprak × (yaprak fiyatı + işçilik + genel gider + masraf).
          <br /><b>Dükkan</b> = maliyet × (1 + kâr) × (1 + KDV) · <b>Site</b> = (dükkan − KDV + kargo) + KDV · <b>E-ticaret</b> = (site − KDV) × (1 + komisyon) + KDV, sonu …9 — pazaryerine bu fiyat gider.
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
          <label className="flex items-center gap-2">Kargo:
            <select className="field !py-1" value={shippingSource} onChange={(e) => setShippingSource(e.target.value as Settings['shippingSource'])}>
              <option value="TRENDYOL">Trendyol kargo faturasından (boy bazında)</option>
              <option value="MANUAL">Elle girilen tek tutar</option>
            </select>
          </label>
          <button type="button" className="btn btn-secondary !py-1" onClick={refreshCargo} disabled={busy !== ''}>
            <RefreshCw size={14} /> {busy === 'cargo' ? 'Okunuyor...' : 'Kargo maliyetlerini çek (Trendyol)'}
          </button>
          {preview?.cargo
            ? <span className="text-xs text-slate-500">Son çekim {date(preview.cargo.fetchedAt)} · {preview.cargo.matched} bambu gönderisi / {preview.cargo.shipments} gönderi</span>
            : <span className="text-xs text-amber-700">Henüz çekilmedi — çekilene kadar elle girilen kargo kullanılır.</span>}
        </div>

        <div className="mb-2 mt-4 font-semibold">Fiyat</div>
        <div className="grid gap-3 md:grid-cols-5">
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
          Öneri hiçbir zaman &quot;en düşük kâr&quot; fiyatının altına inmez; büyük boy küçük boydan ucuz olamaz. Veri olmayan boylarda referans komşu boylardan tahmin edilir (*).
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className="btn btn-secondary" onClick={() => load(pricing())} disabled={busy !== ''}>
            <Eye size={16} /> {busy === 'preview' ? 'Hesaplanıyor...' : 'Yeniden hesapla'}
          </button>
          <button type="button" className="btn btn-secondary" onClick={refreshMarket} disabled={busy !== ''}>
            <RefreshCw size={16} /> {busy === 'market' ? 'Çekiliyor...' : 'Piyasa fiyatlarını çek (Trendyol)'}
          </button>
          <button type="button" className="btn btn-primary" onClick={save} disabled={busy !== ''}>
            <Save size={16} /> {busy === 'save' ? 'Kaydediliyor...' : 'Fiyat ayarlarını kaydet'}
          </button>
        </div>
      </div>

      {message && <div className="mt-3 rounded-md border border-line bg-slate-50 p-3 text-sm">{message}</div>}

      {s && (
        <div className="mt-4 grid gap-2 text-sm md:grid-cols-6">
          {card('ALL', 'Hedef boy', s.sizes)}
          {card('CLOSED', 'Var / açılmaz', s.exists, 'text-emerald-700')}
          {card('OPEN', 'Eksik — açılacak', s.missing, 'text-amber-600')}
          {card('DUPLICATE', 'Aynı boyda 2+ ilan', s.duplicate, 'text-red-600')}
          <div className="rounded-md border border-line bg-white p-3"><div className="text-xs text-slate-500">Seri dışı boy / boysuz</div><div className="text-xl font-bold">{s.offGrid} / {s.unparsed}</div></div>
          <div className="rounded-md border border-line bg-white p-3"><div className="text-xs text-slate-500">%10+ fiyat düşüşü</div><div className="text-xl font-bold text-red-600">{s.priceDropOver10}</div></div>
        </div>
      )}

      {s?.costMissing && <div className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">Referans gövde maliyeti girilmedi — maliyetten fiyat ve alt sınır hesaplanamaz. Maliyetleri girip &quot;Yeniden hesapla&quot;ya basın.</div>}
      {preview && !preview.market && <div className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">Piyasa fiyatı henüz çekilmedi — &quot;Piyasa fiyatlarını çek&quot;e basın. O zamana kadar otomatik mod bizim fiyatlarımıza / maliyete bakar.</div>}
      {s && (
        <div className="mt-3 rounded-md border border-line bg-slate-50 p-3 text-xs text-slate-600">
          {s.template
            ? <>Eksik boylar <b>{s.template.modelCode}</b> ({s.template.favorites} favori, {s.template.imageCount} görsel) ilanının görselleriyle, model kodu <b>{s.template.modelCode?.replace(/-\d{2,3}$/, '')}-&lt;boy&gt;</b> ile açılacak (2. adım). </>
            : <>Görsel şablonu olacak tekli bambu ilanı bulunamadı. </>}
          Favori sayıları en eski güncelleme: {date(s.statsOldest)}{s.statsMissing ? `, hiç çekilmemiş ${s.statsMissing} ilan` : ''} — Pazar Zekâsı → Ürün Performansı&apos;ndan senkronlayın.
        </div>
      )}

      {preview && (
        <div className="mt-4 rounded-md border border-line bg-white p-4">
          <div className="mb-2 font-bold">Boy tablosu ({rows.length})</div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-slate-500">
                  <th className="py-2 pr-3">Boy</th><th className="pr-3">Durum</th><th className="pr-3">İlan</th><th className="pr-3">Yaprak</th>
                  <th className="pr-3">Maliyet</th><th className="pr-3">Dükkan</th><th className="pr-3">Site</th><th className="pr-3">E-ticaret (maliyetten)</th><th className="pr-3">Bizim</th><th className="pr-3">Piyasa</th>
                  <th className="pr-3">Öneri</th><th className="pr-3">Kâr</th><th className="pr-3">Şu an TY → değişim</th><th className="pr-3">Satış / Fav.</th><th>Platformlar</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const main = r.listings[0];
                  return (
                    <tr key={r.size} className={`border-b align-top ${r.willOpen ? 'bg-amber-50/40' : ''}`}>
                      <td className="py-2 pr-3 font-semibold">{r.size} cm</td>
                      <td className={`pr-3 text-xs ${STATE[r.state].cls}`}>{STATE[r.state].label}</td>
                      <td className="pr-3">{r.listings.length ? r.listings.map((l) => <ListingCell key={l.variantId} l={l} />) : r.plannedModelCode ? <span className="text-xs text-slate-500">yeni: {r.plannedModelCode}</span> : '—'}</td>
                      <td className="pr-3">
                        <input className="field w-16 !py-1" type="number" min={0} placeholder={String(r.leaves)} value={leaves[r.size] ?? ''} onChange={(e) => setLeaves((m) => ({ ...m, [r.size]: e.target.value }))} />
                      </td>
                      <td className="pr-3 whitespace-nowrap" title={`Gövde ${money(r.stemCost)} + ${r.leaves} yaprak ${money(r.leafTotal)} + işçilik/gider/masraf ${money(r.leafExtra)}`}>
                        {money(r.cost)}
                        <div className={`text-[10px] ${r.shippingFrom === 'MANUAL' ? 'text-slate-400' : 'text-slate-500'}`}>
                          + kargo {money(r.shipping)}{r.shippingFrom === 'TRENDYOL' ? ' (TY)' : r.shippingFrom === 'TRENDYOL_EST' ? ' (TY*)' : ''}
                        </div>
                      </td>
                      <td className="pr-3 whitespace-nowrap">{money(r.shop)}</td>
                      <td className="pr-3 whitespace-nowrap">{money(r.site)}</td>
                      <td className="pr-3 whitespace-nowrap font-semibold">{money(r.costPrice)}<div className="text-[10px] font-normal text-slate-400">alt sınır {money(r.floorPrice)}</div></td>
                      <td className="pr-3 whitespace-nowrap"><Ref r={r.ours} /></td>
                      <td className="pr-3 whitespace-nowrap"><Ref r={r.market} /></td>
                      <td className="pr-3">
                        <input className="field w-24 !py-1" type="number" min={0} placeholder={r.marketplace ? String(r.marketplace) : ''} value={prices[r.size] ?? ''} onChange={(e) => setPrices((m) => ({ ...m, [r.size]: e.target.value }))} />
                        <div className="text-[10px] text-slate-500">
                          {SOURCE_LABEL[r.source]}{r.floored ? ' · alt sınıra çekildi' : ''}{r.adjusted ? ' · küçük boya eşitlendi' : ''}
                        </div>
                      </td>
                      <td className={`pr-3 whitespace-nowrap ${r.marginPercent != null && r.marginPercent < 20 ? 'text-red-600' : ''}`}>{r.marginPercent == null ? '—' : `%${r.marginPercent}`}</td>
                      <td className={`pr-3 whitespace-nowrap ${r.changePercent != null && r.changePercent < -10 ? 'font-semibold text-red-600' : r.changePercent != null && r.changePercent > 0 ? 'text-emerald-700' : ''}`}>
                        {money(r.currentPrice)}{r.changePercent == null ? '' : ` → ${r.changePercent > 0 ? '+' : ''}${r.changePercent}%`}
                      </td>
                      <td className="pr-3">{main ? `${main.sold} / ${main.favorites}` : '—'}</td>
                      <td>{main ? <Channels l={main} /> : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="mt-2 text-xs text-slate-500">
            Kâr = önerilen fiyattan KDV, komisyon ve kargo ayrıldıktan sonra maliyete göre. Yaprak / fiyat kutularına yazıp &quot;Yeniden hesapla&quot;; kalıcı olması için &quot;Fiyat ayarlarını kaydet&quot;.
            %10&apos;dan fazla düşüş fiyat koruması nedeniyle fiyat revizyonu adımında ayrıca onay isteyecek.
          </div>
        </div>
      )}

      {preview?.market && (
        <details className="mt-4 rounded-md border border-line bg-white p-4 text-sm">
          <summary className="cursor-pointer font-bold">Piyasa verisi — {preview.market.count} rakip ilan · {date(preview.market.fetchedAt)}</summary>
          <div className="mt-1 text-xs text-slate-500">Aramalar: {preview.market.keywords.join(', ')}. Saksılı, paravan ve çoklu bambu ilanları ile Erhan mağazası hariç.</div>
          <table className="mt-2 w-full text-sm">
            <tbody>
              {preview.market.items.map((m, i) => (
                <tr key={i} className="border-b">
                  <td className="py-1 pr-3 font-semibold">{m.size} cm</td>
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

      {preview && preview.templates.length > 0 && (
        <div className="mt-4 rounded-md border border-line bg-white p-4">
          <div className="mb-1 font-bold">En çok favorili tekli bambu ilanları</div>
          <div className="mb-2 text-xs text-slate-500">Sıra: favori → değerlendirme → satış (son {preview.days} gün). En üstteki, eksik boyların görsel şablonu olur.</div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-slate-500"><th className="py-2 pr-3">İlan</th><th className="pr-3">Boy</th><th className="pr-3">Satış</th><th className="pr-3">Favori</th><th className="pr-3">Yorum</th><th className="pr-3">Görsel</th><th>Trendyol</th></tr></thead>
              <tbody>
                {preview.templates.map((l, i) => (
                  <tr key={l.variantId} className={`border-b align-top ${i === 0 ? 'bg-emerald-50' : ''}`}>
                    <td className="py-2 pr-3"><ListingCell l={l} /></td>
                    <td className="pr-3">{l.size ? `${l.size} cm` : '—'}</td>
                    <td className="pr-3">{l.sold}</td>
                    <td className="pr-3">{l.favorites}</td>
                    <td className="pr-3">{l.ratings}</td>
                    <td className="pr-3">{l.imageCount}</td>
                    <td>{l.trendyolProductUrl ? <a className="text-emerald-700 underline" href={l.trendyolProductUrl} target="_blank" rel="noreferrer">aç</a> : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {preview && (preview.offGrid.length > 0 || preview.unparsed.length > 0) && (
        <div className="mt-4 rounded-md border border-line bg-white p-4">
          <div className="mb-2 font-bold">Serinin dışında kalan tekli bambu ilanları</div>
          <div className="mb-2 text-xs text-slate-500">10&apos;un katı olmayan boylar (ör. 75 cm) veya adında boy okunamayanlar. Dokunulmaz, açılmaz; fiyatları &quot;Bizim&quot; referansına dahildir.</div>
          <table className="w-full text-sm">
            <tbody>
              {[...preview.offGrid, ...preview.unparsed].map((l) => (
                <tr key={l.variantId} className="border-b align-top">
                  <td className="py-2 pr-3 font-semibold">{l.size ? `${l.size} cm` : 'boy yok'}</td>
                  <td className="pr-3"><ListingCell l={l} /></td>
                  <td className="pr-3">{money(l.trendyolSalePrice)}</td>
                  <td className="pr-3">{l.sold} satış / {l.favorites} fav.</td>
                  <td><Channels l={l} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {preview && preview.excluded.length > 0 && (
        <details className="mt-4 rounded-md border border-line bg-white p-4 text-sm">
          <summary className="cursor-pointer font-bold">Tekli sayılmayan saksısız bambu ilanları ({preview.excluded.length})</summary>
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
