'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Eye, Ruler, Save } from 'lucide-react';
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

type Row = {
  size: number;
  leaves: number;
  stemCost: number;
  leafTotal: number;
  cost: number;
  marketplace: number;
  manual: boolean;
  adjusted: boolean;
  state: 'MISSING' | 'EXISTS' | 'DUPLICATE';
  listings: Listing[];
  changePercent: number | null;
  group: { from: number; to: number; anchorSize: number; isAnchor: boolean; anchorVariantId: number | null; anchorModelCode: string | null } | null;
};

type GroupRule = { from: number; to: number; anchorSize: number };
type Group = GroupRule & { anchor: Listing | null; candidates: Listing[]; sizes: number[]; missingSizes: number[] };

type Settings = {
  stemRefLength: number;
  stemRefPrice: number;
  leavesAt50: number;
  leafEveryCm: number;
  leafStepCount: number;
  leafCost: number;
  overhead: number;
  profitMarginPercent: number;
  vatPercent: number;
  shippingCost: number;
  leaves: Record<string, number>;
  prices: Record<string, number>;
  groups: GroupRule[];
};

type Preview = {
  days: number;
  settings: Settings;
  summary: {
    sizes: number; exists: number; missing: number; duplicate: number; listings: number; offGrid: number; unparsed: number;
    priceDropOver10: number; costMissing: boolean; statsOldest: string | null; statsMissing: number; ungroupedSizes: number[];
  };
  rows: Row[];
  offGrid: Listing[];
  unparsed: Listing[];
  excluded: Array<{ variantId: number; productName: string; modelCode: string | null; reason: string }>;
  templates: Listing[];
  groups: Group[];
};

const PLATFORMS = ['TRENDYOL', 'HEPSIBURADA', 'N11', 'TRENDRUM', 'PAZARAMA', 'IDEFIX'];
const SHORT: Record<string, string> = { TRENDYOL: 'TY', HEPSIBURADA: 'HB', N11: 'N11', TRENDRUM: 'TR', PAZARAMA: 'PZ', IDEFIX: 'İD' };

const money = (v: number) => (v > 0 ? `${Number(v).toLocaleString('tr-TR', { maximumFractionDigits: 2 })} ₺` : '—');
const date = (v: string | null) => (v ? new Date(v).toLocaleDateString('tr-TR') : '—');

const FIELDS: Array<[keyof Settings, string]> = [
  ['stemRefLength', 'Referans gövde boyu (cm)'],
  ['stemRefPrice', 'Referans gövde adet maliyeti (₺)'],
  ['leavesAt50', '50 cm\'de yaprak adedi'],
  ['leafEveryCm', 'Her kaç cm\'de'],
  ['leafStepCount', 'Kaç yaprak eklensin'],
  ['leafCost', 'Yaprak başı maliyet (₺)'],
  ['overhead', 'İlan başı genel gider (₺)'],
  ['profitMarginPercent', 'Kâr %'],
  ['vatPercent', 'KDV %'],
  ['shippingCost', 'Kargo (₺)'],
];

function ListingCell({ l }: { l: Listing }) {
  return (
    <div className="mb-1">
      <Link className="text-emerald-700 underline" href={`/products?variantId=${l.variantId}`} target="_blank">{l.modelCode || l.barcode}</Link>
      <span className={`ml-1 text-xs ${l.status === 'ACTIVE' ? 'text-emerald-600' : 'text-slate-400'}`}>{l.status === 'ACTIVE' ? 'Satışta' : l.status}</span>
      <div className="max-w-[260px] truncate text-xs text-slate-500" title={l.productName}>{l.productName}</div>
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

export default function BambooSeriesPage() {
  const [form, setForm] = useState<Record<string, string>>({});
  const [leaves, setLeaves] = useState<Record<number, string>>({});
  const [prices, setPrices] = useState<Record<number, string>>({});
  const [days, setDays] = useState('90');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState<'' | 'preview' | 'save'>('');
  const [message, setMessage] = useState('');
  const [groups, setGroups] = useState<GroupRule[]>([]);
  const [filter, setFilter] = useState<'ALL' | 'MISSING' | 'EXISTS' | 'DUPLICATE'>('ALL');

  const pricing = () => {
    const out: Record<string, unknown> = {};
    for (const [k] of FIELDS) if (form[k] !== undefined && form[k] !== '') out[k] = form[k];
    out.leaves = Object.fromEntries(Object.entries(leaves).filter(([, v]) => v !== ''));
    out.prices = Object.fromEntries(Object.entries(prices).filter(([, v]) => v !== '' && Number(v) > 0));
    out.groups = groups;
    return out;
  };

  const applySettings = (s: Settings) => {
    setForm(Object.fromEntries(FIELDS.map(([k]) => [k, String(s[k] ?? '')])));
    setLeaves(Object.fromEntries(Object.entries(s.leaves ?? {}).map(([k, v]) => [Number(k), String(v)])));
    setPrices(Object.fromEntries(Object.entries(s.prices ?? {}).map(([k, v]) => [Number(k), String(v)])));
    setGroups(s.groups ?? []);
  };

  async function load(body?: Record<string, unknown>) {
    setBusy('preview');
    setMessage('');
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

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const s = preview?.summary;
  const rows = (preview?.rows ?? []).filter((r) => filter === 'ALL' || r.state === filter);

  return (
    <AdminShell title="Tekli Bambu Boy Serisi">
      <div className="mb-4">
        <h2 className="flex items-center gap-2 text-lg font-bold"><Ruler size={20} /> Tekli Bambu (Saksısız) — 50–250 cm Boy Serisi</h2>
        <p className="text-sm text-slate-500">
          <b>1. adım — sadece okuma.</b> Erhan Flowers&apos;taki tekli saksısız bambu ilanlarını 50, 55 … 250 cm (41 boy) ile eşleştirir;
          eksik boyları, aynı boyda birden fazla ilanı ve maliyetten hesaplanan yeni fiyatı gösterir. Bu ekran ilan açmaz, fiyat göndermez.
          Fiyat = maliyet × (1 + kâr) × (1 + KDV) + kargo, × 1,35, sonu …9. Büyük boy küçük boydan ucuz olamaz.
        </p>
      </div>

      <div className="grid gap-3 rounded-md border border-line bg-white p-4 md:grid-cols-4">
        {FIELDS.map(([key, label]) => (
          <label key={key} className="text-sm">{label}
            <input className="field mt-1" type="number" min={0} value={form[key] ?? ''} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} />
          </label>
        ))}
        <label className="text-sm">Satış dönemi (gün)
          <input className="field mt-1" type="number" min={7} max={365} value={days} onChange={(e) => setDays(e.target.value)} />
        </label>
        <div className="text-xs text-slate-500 md:col-span-4">
          Gövde maliyeti referans gövdeden oranla: ör. 200 cm gövde 14 ₺ ise 160 cm = 14 × 160/200 = 11,20 ₺. Yaprak kademeli artar
          (50 cm&apos;deki adet + her X cm&apos;de Y yaprak); tabloda boy başına değiştirilebilir.
        </div>
        <div className="text-sm md:col-span-4">
          <div className="font-semibold">Trendyol grupları — aralıktaki boylar, o boydaki en çok favori + tavsiye alan ilana varyant olarak eklenir</div>
          {groups.map((g, i) => (
            <div key={i} className="mt-1 flex flex-wrap items-center gap-2">
              <input className="field w-20 !py-1" type="number" value={g.from} onChange={(e) => setGroups((gs) => gs.map((x, j) => (j === i ? { ...x, from: Number(e.target.value) } : x)))} />–
              <input className="field w-20 !py-1" type="number" value={g.to} onChange={(e) => setGroups((gs) => gs.map((x, j) => (j === i ? { ...x, to: Number(e.target.value) } : x)))} /> cm →
              <input className="field w-20 !py-1" type="number" value={g.anchorSize} onChange={(e) => setGroups((gs) => gs.map((x, j) => (j === i ? { ...x, anchorSize: Number(e.target.value) } : x)))} /> cm ilanına
              <button type="button" className="text-xs text-red-600 underline" onClick={() => setGroups((gs) => gs.filter((_, j) => j !== i))}>sil</button>
            </div>
          ))}
          <button type="button" className="mt-1 text-xs text-emerald-700 underline" onClick={() => setGroups((gs) => [...gs, { from: 50, to: 95, anchorSize: 50 }])}>+ grup ekle</button>
        </div>
        <div className="flex flex-wrap gap-2 md:col-span-4">
          <button type="button" className="btn btn-secondary" onClick={() => load(pricing())} disabled={busy !== ''}>
            <Eye size={16} /> {busy === 'preview' ? 'Hesaplanıyor...' : 'Yeniden hesapla'}
          </button>
          <button type="button" className="btn btn-primary" onClick={save} disabled={busy !== ''}>
            <Save size={16} /> {busy === 'save' ? 'Kaydediliyor...' : 'Fiyat ayarlarını kaydet'}
          </button>
        </div>
      </div>

      {message && <div className="mt-3 rounded-md border border-line bg-slate-50 p-3 text-sm">{message}</div>}

      {s && (
        <div className="mt-4 grid gap-2 text-sm md:grid-cols-6">
          <button type="button" onClick={() => setFilter('ALL')} className={`rounded-md border p-3 text-left ${filter === 'ALL' ? 'border-emerald-500' : 'border-line'} bg-white`}><div className="text-xs text-slate-500">Hedef boy</div><div className="text-xl font-bold">{s.sizes}</div></button>
          <button type="button" onClick={() => setFilter('EXISTS')} className={`rounded-md border p-3 text-left ${filter === 'EXISTS' ? 'border-emerald-500' : 'border-line'} bg-white`}><div className="text-xs text-slate-500">Var</div><div className="text-xl font-bold text-emerald-700">{s.exists}</div></button>
          <button type="button" onClick={() => setFilter('MISSING')} className={`rounded-md border p-3 text-left ${filter === 'MISSING' ? 'border-emerald-500' : 'border-line'} bg-white`}><div className="text-xs text-slate-500">Eksik (açılacak)</div><div className="text-xl font-bold text-amber-600">{s.missing}</div></button>
          <button type="button" onClick={() => setFilter('DUPLICATE')} className={`rounded-md border p-3 text-left ${filter === 'DUPLICATE' ? 'border-emerald-500' : 'border-line'} bg-white`}><div className="text-xs text-slate-500">Aynı boyda 2+ ilan</div><div className="text-xl font-bold text-red-600">{s.duplicate}</div></button>
          <div className="rounded-md border border-line bg-white p-3"><div className="text-xs text-slate-500">5&apos;in katı olmayan / boysuz</div><div className="text-xl font-bold">{s.offGrid} / {s.unparsed}</div></div>
          <div className="rounded-md border border-line bg-white p-3"><div className="text-xs text-slate-500">%10+ fiyat düşüşü</div><div className="text-xl font-bold text-red-600">{s.priceDropOver10}</div></div>
        </div>
      )}

      {s?.costMissing && <div className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">Referans gövde maliyeti girilmedi — önerilen fiyatlar hesaplanamaz. Maliyetleri girip &quot;Yeniden hesapla&quot;ya basın.</div>}
      {s && (s.statsMissing > 0 || s.statsOldest) && (
        <div className="mt-3 rounded-md border border-line bg-slate-50 p-3 text-xs text-slate-600">
          Favori/yorum sayıları Trendyol sayfasından ayrıca çekilir — en eski güncelleme: {date(s.statsOldest)}{s.statsMissing ? `, hiç çekilmemiş ${s.statsMissing} ilan` : ''}.
          Şablon seçmeden önce Pazar Zekâsı → Ürün Performansı&apos;ndan senkronu çalıştırın.
        </div>
      )}

      {preview && preview.groups.length > 0 && (
        <div className="mt-4 rounded-md border border-line bg-white p-4">
          <div className="mb-1 font-bold">Trendyol grupları</div>
          <div className="mb-2 text-xs text-slate-500">Kural: o boydaki ilanlardan en çok favori, eşitse en çok değerlendirme (tavsiye) alan ilan grubun ana ilanıdır.</div>
          {preview.groups.map((g) => (
            <div key={`${g.from}-${g.to}`} className="mb-3 border-b pb-2 text-sm">
              <div className="font-semibold">{g.from}–{g.to} cm → {g.anchorSize} cm ilanı</div>
              {g.anchor ? (
                <div className="mt-1 flex flex-wrap items-start gap-4">
                  <ListingCell l={g.anchor} />
                  <span>{g.anchor.favorites} favori · {g.anchor.ratings} değerlendirme · {g.anchor.sold} satış · {g.anchor.imageCount} görsel</span>
                  {g.anchor.trendyolProductUrl && <a className="text-emerald-700 underline" href={g.anchor.trendyolProductUrl} target="_blank" rel="noreferrer">Trendyol&apos;da aç</a>}
                </div>
              ) : <div className="text-red-600">{g.anchorSize} cm tekli bambu ilanı bulunamadı — ana ilan yok.</div>}
              {g.candidates.length > 1 && <div className="mt-1 text-xs text-slate-500">Diğer {g.anchorSize} cm ilanlar: {g.candidates.slice(1).map((c) => `${c.modelCode || c.barcode} (${c.favorites} fav.)`).join(', ')}</div>}
              <div className="mt-1 text-xs">Eksik boylar ({g.missingSizes.length}): {g.missingSizes.join(', ') || '—'}</div>
            </div>
          ))}
          {preview.summary.ungroupedSizes.length > 0 && (
            <div className="text-xs text-amber-700">Gruba girmeyen boylar (ayrı ilan açılır): {preview.summary.ungroupedSizes.join(', ')}</div>
          )}
        </div>
      )}

      {preview && preview.templates.length > 0 && (
        <div className="mt-4 rounded-md border border-line bg-white p-4">
          <div className="mb-1 font-bold">En çok favorili tekli bambu ilanları</div>
          <div className="mb-2 text-xs text-slate-500">Sıra: favori → değerlendirme → satış (son {preview.days} gün). Yeni boylar grubunun ana ilanının görselleriyle açılacak.</div>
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

      {preview && (
        <div className="mt-4 rounded-md border border-line bg-white p-4">
          <div className="mb-2 font-bold">Boy tablosu ({rows.length})</div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-slate-500">
                  <th className="py-2 pr-3">Boy</th><th className="pr-3">Durum</th><th className="pr-3">Trendyol grubu</th><th className="pr-3">Mevcut ilan</th><th className="pr-3">Şu an (TY / HB / N11)</th>
                  <th className="pr-3">Yaprak</th><th className="pr-3">Maliyet</th><th className="pr-3">Önerilen fiyat</th><th className="pr-3">Değişim</th>
                  <th className="pr-3">Satış / Fav.</th><th>Platformlar</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const main = r.listings[0];
                  return (
                    <tr key={r.size} className="border-b align-top">
                      <td className="py-2 pr-3 font-semibold">{r.size} cm</td>
                      <td className="pr-3">
                        {r.state === 'MISSING' && <span className="text-amber-600">Eksik</span>}
                        {r.state === 'EXISTS' && <span className="text-emerald-600">Var</span>}
                        {r.state === 'DUPLICATE' && <span className="text-red-600">{r.listings.length} ilan</span>}
                      </td>
                      <td className="pr-3 whitespace-nowrap text-xs">
                        {!r.group ? <span className="text-slate-400">ayrı ilan</span>
                          : r.group.isAnchor ? <span className="font-semibold">ana ilan ({r.group.anchorSize})</span>
                          : <span>{r.group.anchorSize} cm → {r.group.anchorModelCode ?? <span className="text-red-600">ana ilan yok</span>}</span>}
                      </td>
                      <td className="pr-3">{r.listings.length ? r.listings.map((l) => <ListingCell key={l.variantId} l={l} />) : '—'}</td>
                      <td className="pr-3 whitespace-nowrap">{main ? `${money(main.trendyolSalePrice)} / ${money(main.hepsiburadaSalePrice)} / ${money(main.n11SalePrice)}` : '—'}</td>
                      <td className="pr-3">
                        <input className="field w-16 !py-1" type="number" min={0} placeholder={String(r.leaves)} value={leaves[r.size] ?? ''} onChange={(e) => setLeaves((m) => ({ ...m, [r.size]: e.target.value }))} />
                      </td>
                      <td className="pr-3 whitespace-nowrap" title={`Gövde ${money(r.stemCost)} + yaprak ${money(r.leafTotal)} + gider`}>{money(r.cost)}</td>
                      <td className="pr-3">
                        <input className="field w-24 !py-1" type="number" min={0} placeholder={r.marketplace ? String(r.marketplace) : ''} value={prices[r.size] ?? ''} onChange={(e) => setPrices((m) => ({ ...m, [r.size]: e.target.value }))} />
                        {r.adjusted && <div className="text-[10px] text-amber-600">küçük boydan ucuz çıktı, eşitlendi</div>}
                      </td>
                      <td className={`pr-3 whitespace-nowrap ${r.changePercent != null && r.changePercent < -10 ? 'font-semibold text-red-600' : r.changePercent != null && r.changePercent > 0 ? 'text-emerald-700' : ''}`}>
                        {r.changePercent == null ? '—' : `${r.changePercent > 0 ? '+' : ''}${r.changePercent}%`}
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
            Yaprak / fiyat kutularına yazıp &quot;Yeniden hesapla&quot;ya basın; kalıcı olması için &quot;Fiyat ayarlarını kaydet&quot;. %10&apos;dan fazla düşüş, fiyat koruması nedeniyle 4. adımda ayrıca onay isteyecek.
          </div>
        </div>
      )}

      {preview && (preview.offGrid.length > 0 || preview.unparsed.length > 0) && (
        <div className="mt-4 rounded-md border border-line bg-white p-4">
          <div className="mb-2 font-bold">Serinin dışında kalan tekli bambu ilanları</div>
          <div className="mb-2 text-xs text-slate-500">5&apos;in katı olmayan boylar (ör. 72 cm) veya adında boy okunamayanlar. Bu adımda dokunulmuyor.</div>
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
