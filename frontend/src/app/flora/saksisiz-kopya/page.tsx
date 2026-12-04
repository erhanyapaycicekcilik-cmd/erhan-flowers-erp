'use client';

import { useEffect, useMemo, useState } from 'react';
import { Copy, ImageOff, RefreshCw } from 'lucide-react';
import { AdminShell } from '@/components/AdminShell';
import { api, apiFileUrl } from '@/lib/api';

// Erhan Flowers çok satanlarını Flora Yapay Çiçek'te SAKSISIZ ürün olarak açar.
// Her biri bağımsız yeni Flora ürünü: FL- model kodu, Flora barkodu, "… Saksısız" adı,
// reçete = Erhan reçetesi − saksı kalemleri, fiyat saksısız reçeteden. Fotoğraf kopyalanmaz.

type Row = {
  sourceVariantId: number;
  sourceName: string;
  sourceModelCode: string | null;
  sourceImage: string | null;
  soldQuantity: number;
  orderCount: number;
  erhanPrice: number;
  fullCost: number;
  potCost: number;
  potlessCost: number;
  potItems: string[];
  newName: string;
  floraPrice: number;
  ready: boolean;
  warnings: string[];
  existingCopy: { variantId: number; modelCode: string | null; productName: string; status: string } | null;
};
type Result = { sourceVariantId: number; ok: boolean; skipped?: boolean; modelCode?: string; barcode?: string; productName?: string; price?: number; error?: string; message?: string };

const tl = (n: number) => `${Math.round(n || 0).toLocaleString('tr-TR')} TL`;
const imgSrc = (p?: string | null) => (!p ? '' : /^https?:\/\//i.test(p) ? p : apiFileUrl(p));

export default function FloraPotlessCopyPage() {
  const [days, setDays] = useState(90);
  const [limit, setLimit] = useState(60);
  const [rows, setRows] = useState<Row[]>([]);
  const [edits, setEdits] = useState<Record<number, { name: string; price: number }>>({});
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [results, setResults] = useState<Result[] | null>(null);

  async function load() {
    setLoading(true);
    setError('');
    try {
      const data = await api<{ items: Row[] }>(`/product-center/flora-potless/preview?days=${days}&limit=${limit}`);
      setRows(data.items);
      setEdits(Object.fromEntries(data.items.map((r) => [r.sourceVariantId, { name: r.newName, price: r.floraPrice }])));
      setSelected(new Set(data.items.filter((r) => r.ready && !r.existingCopy).map((r) => r.sourceVariantId)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const selectable = useMemo(() => rows.filter((r) => !r.existingCopy && r.floraPrice > 0), [rows]);

  function toggle(id: number) {
    setSelected((curr) => {
      const next = new Set(curr);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  async function create() {
    const items = rows
      .filter((r) => selected.has(r.sourceVariantId) && !r.existingCopy)
      .map((r) => ({ sourceVariantId: r.sourceVariantId, name: edits[r.sourceVariantId]?.name, price: edits[r.sourceVariantId]?.price }));
    if (!items.length) return;
    if (!window.confirm(`${items.length} ürün Flora'da saksısız olarak açılacak (fotoğrafsız, reçete taslak). Devam edilsin mi?`)) return;
    setCreating(true);
    setError('');
    try {
      const out = await api<{ results: Result[] }>('/product-center/flora-potless/create', { method: 'POST', json: { items } });
      setResults(out.results);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCreating(false);
    }
  }

  return (
    <AdminShell title="Flora Saksısız Kopya">
      <div className="space-y-4 p-4 md:p-6">
        <div className="panel p-4">
          <h1 className="text-xl font-bold">Erhan çok satanları → Flora (saksısız)</h1>
          <p className="mt-1 text-sm text-slate-600">
            Seçilen her ürün Flora Yapay Çiçek&apos;te <b>ayrı yeni ürün</b> olarak açılır: kendi FL- model kodu ve barkodu, adı &quot;… Saksısız&quot;,
            reçetesi Erhan reçetesinden saksı kalemleri çıkarılarak, fiyatı saksısız reçeteden (maliyet + %kâr + KDV + kargo + %35) hesaplanır.
            <b> Fotoğraf kopyalanmaz</b> — saksısız çekimi Flora Ürün Yükleme ekranından ekleyip reçeteyi onaylayınca pazaryerine gönderilir.
          </p>
          <div className="mt-3 flex flex-wrap items-end gap-3">
            <label className="text-xs font-semibold text-slate-600">
              Satış dönemi
              <select className="field mt-1 block" value={days} onChange={(e) => setDays(Number(e.target.value))}>
                <option value={30}>Son 30 gün</option>
                <option value={90}>Son 90 gün</option>
                <option value={180}>Son 180 gün</option>
                <option value={365}>Son 1 yıl</option>
              </select>
            </label>
            <label className="text-xs font-semibold text-slate-600">
              En çok satan
              <select className="field mt-1 block" value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
                {[20, 40, 60, 100, 150].map((n) => <option key={n} value={n}>{n} ürün</option>)}
              </select>
            </label>
            <button className="btn btn-secondary" onClick={load} disabled={loading}><RefreshCw size={15} /> {loading ? 'Yükleniyor…' : 'Listele'}</button>
            <div className="ml-auto flex gap-2">
              <button className="btn btn-secondary" onClick={() => setSelected(new Set(selectable.filter((r) => r.ready).map((r) => r.sourceVariantId)))}>Hazırları seç</button>
              <button className="btn btn-secondary" onClick={() => setSelected(new Set())}>Seçimi temizle</button>
              <button className="btn btn-primary" onClick={create} disabled={creating || selected.size === 0}>
                <Copy size={15} /> {creating ? 'Oluşturuluyor…' : `${selected.size} ürünü Flora'da aç`}
              </button>
            </div>
          </div>
          {error && <div className="mt-3 rounded-md bg-red-50 p-3 text-sm text-red-700">{error}</div>}
        </div>

        {results && (
          <div className="panel p-4">
            <div className="font-bold">Sonuç: {results.filter((r) => r.ok && !r.skipped).length} ürün açıldı</div>
            <ul className="mt-2 space-y-1 text-sm">
              {results.map((r) => (
                <li key={r.sourceVariantId} className={r.ok ? 'text-emerald-700' : 'text-red-700'}>
                  {r.ok ? (r.skipped ? `Atlandı: ${r.message} (${r.modelCode})` : `${r.modelCode} · ${r.productName} · ${tl(r.price ?? 0)} · barkod ${r.barcode}`) : `Hata (#${r.sourceVariantId}): ${r.error}`}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-slate-500">Sıradaki adım: Flora → Flora Ürün Yükleme&apos;de model koduyla arayın, saksısız fotoğrafları ekleyin, reçeteyi kontrol edip onaylayın, pazaryerlerine gönderin.</p>
          </div>
        )}

        <div className="panel overflow-x-auto">
          <table className="min-w-[1100px] w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
              <tr>
                <th className="p-2"></th>
                <th className="p-2">Erhan ürünü</th>
                <th className="p-2 text-right">Satış</th>
                <th className="p-2 text-right">Erhan fiyatı</th>
                <th className="p-2">Çıkan saksı</th>
                <th className="p-2 text-right">Maliyet (saksısız)</th>
                <th className="p-2">Flora adı</th>
                <th className="p-2">Flora fiyatı</th>
                <th className="p-2">Durum</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const edit = edits[r.sourceVariantId] ?? { name: r.newName, price: r.floraPrice };
                const disabled = Boolean(r.existingCopy) || !(r.floraPrice > 0);
                return (
                  <tr key={r.sourceVariantId} className="border-t border-line align-top">
                    <td className="p-2">
                      <input type="checkbox" disabled={disabled} checked={selected.has(r.sourceVariantId)} onChange={() => toggle(r.sourceVariantId)} />
                    </td>
                    <td className="p-2">
                      <div className="flex gap-2">
                        {r.sourceImage ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={imgSrc(r.sourceImage)} alt="" className="h-12 w-12 shrink-0 rounded object-cover" />
                        ) : (
                          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded bg-slate-100"><ImageOff size={16} className="text-slate-400" /></div>
                        )}
                        <div>
                          <div className="font-semibold">{r.sourceName}</div>
                          <div className="text-xs text-slate-500">{r.sourceModelCode}</div>
                        </div>
                      </div>
                    </td>
                    <td className="p-2 text-right">{r.soldQuantity} adet<div className="text-xs text-slate-500">{r.orderCount} sipariş</div></td>
                    <td className="p-2 text-right">{tl(r.erhanPrice)}</td>
                    <td className="p-2 text-xs">{r.potItems.length ? r.potItems.join(', ') : '—'}{r.potCost > 0 && <div className="text-slate-500">−{tl(r.potCost)} maliyet</div>}</td>
                    <td className="p-2 text-right">{tl(r.potlessCost)}</td>
                    <td className="p-2">
                      <input
                        className="field w-72"
                        value={edit.name}
                        disabled={disabled}
                        onChange={(e) => setEdits((c) => ({ ...c, [r.sourceVariantId]: { ...edit, name: e.target.value } }))}
                      />
                    </td>
                    <td className="p-2">
                      <input
                        type="number"
                        className="field w-28"
                        value={edit.price}
                        disabled={disabled}
                        onChange={(e) => setEdits((c) => ({ ...c, [r.sourceVariantId]: { ...edit, price: Number(e.target.value) } }))}
                      />
                      {r.erhanPrice > 0 && edit.price > 0 && <div className="mt-0.5 text-xs text-slate-500">Erhan&apos;dan %{Math.round((1 - edit.price / r.erhanPrice) * 100)} ucuz</div>}
                    </td>
                    <td className="p-2 text-xs">
                      {r.existingCopy ? (
                        <span className="rounded bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-800">Açıldı: {r.existingCopy.modelCode}</span>
                      ) : r.warnings.length ? (
                        <ul className="space-y-0.5 text-amber-700">{r.warnings.map((w) => <li key={w}>• {w}</li>)}</ul>
                      ) : (
                        <span className="rounded bg-sky-100 px-2 py-0.5 font-semibold text-sky-800">Hazır</span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {!rows.length && !loading && (
                <tr><td colSpan={9} className="p-6 text-center text-slate-500">Bu dönemde satış bulunamadı.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </AdminShell>
  );
}
