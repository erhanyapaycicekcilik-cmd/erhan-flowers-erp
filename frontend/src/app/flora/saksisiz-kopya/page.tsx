'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Camera, Copy, ImageOff, RefreshCw, Send, X } from 'lucide-react';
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
  existingCopy: { variantId: number; modelCode: string | null; barcode?: string | null; productName: string; status: string; images?: string[]; stockQuantity?: number; price?: number } | null;
  sourceStock?: number;
};
type StatusRow = { platform: string; ok: boolean; status: string; message?: string; sentAt?: string; batchStatus?: string | null };
type SendResult = { platform: string; ok: boolean; errorMessage?: string; message?: string };
const FLORA_SEND_PLATFORMS = ['TRENDYOL', 'HEPSIBURADA', 'N11', 'TRENDRUM'];
const PLATFORM_LABEL: Record<string, string> = { TRENDYOL: 'Trendyol', TRENDYOL_FLORA: 'Trendyol', HEPSIBURADA: 'Hepsiburada', N11: 'N11', TRENDRUM: 'Trendrum' };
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
  const [busy, setBusy] = useState<Record<number, string>>({});
  const [sendOut, setSendOut] = useState<Record<number, SendResult[] | string>>({});
  const [stockEdit, setStockEdit] = useState<Record<number, string>>({});
  const [statusOut, setStatusOut] = useState<Record<number, StatusRow[] | string>>({});

  async function checkStatus(row: Row) {
    const copy = row.existingCopy;
    if (!copy) return;
    setBusy((b) => ({ ...b, [row.sourceVariantId]: 'Platform sonucu sorgulanıyor…' }));
    try {
      const out = await api<{ platforms: StatusRow[] }>(`/product-center/flora-potless/${copy.variantId}/status`);
      setStatusOut((s) => ({ ...s, [row.sourceVariantId]: out.platforms.length ? out.platforms : 'Bu ürün henüz hiçbir platforma gönderilmemiş.' }));
    } catch (e) {
      setStatusOut((s) => ({ ...s, [row.sourceVariantId]: (e as Error).message }));
    } finally {
      setBusy((b) => { const n = { ...b }; delete n[row.sourceVariantId]; return n; });
    }
  }

  function patchCopy(sourceVariantId: number, images: string[]) {
    setRows((curr) => curr.map((r) => (r.sourceVariantId === sourceVariantId && r.existingCopy ? { ...r, existingCopy: { ...r.existingCopy, images } } : r)));
  }

  // Saksısız fotoğraflar Flora ürününün kendi görsellerine eklenir (Ürün Merkezi ile aynı uç nokta)
  async function uploadPhotos(row: Row, files: FileList | null) {
    const copy = row.existingCopy;
    if (!copy || !files?.length) return;
    setBusy((b) => ({ ...b, [row.sourceVariantId]: 'Fotoğraf yükleniyor…' }));
    let images = copy.images ?? [];
    try {
      const list = Array.from(files).filter((f) => f.type.startsWith('image/')).slice(0, 8);
      // sırayla yükle; ilk seçilen kapak olsun diye tersten (uç nokta yeni görseli başa ekler)
      for (const file of list.reverse()) {
        const data = new FormData();
        data.append('file', file);
        const out = await api<{ variant: { images: unknown } }>(`/production-costs/variants/${copy.variantId}/image`, { method: 'POST', body: data });
        images = Array.isArray(out.variant?.images) ? (out.variant.images as string[]) : images;
        patchCopy(row.sourceVariantId, images);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy((b) => { const n = { ...b }; delete n[row.sourceVariantId]; return n; });
    }
  }

  async function removePhoto(row: Row, imagePath: string) {
    const copy = row.existingCopy;
    if (!copy || !window.confirm('Bu fotoğraf silinsin mi?')) return;
    try {
      const out = await api<{ variant: { images: unknown } }>(`/production-costs/variants/${copy.variantId}/image/delete`, { method: 'POST', json: { imagePath } });
      patchCopy(row.sourceVariantId, Array.isArray(out.variant?.images) ? (out.variant.images as string[]) : []);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function sendToFlora(row: Row) {
    const copy = row.existingCopy;
    if (!copy) return;
    if (!(copy.images ?? []).length) { setError(`${copy.modelCode}: önce saksısız fotoğraf ekleyin.`); return; }
    if (!window.confirm(`${copy.modelCode} Flora Yapay Çiçek mağazasında Trendyol, Hepsiburada, N11 ve Trendrum'a gönderilsin mi?`)) return;
    const stock = Math.trunc(Number(stockEdit[row.sourceVariantId] ?? copy.stockQuantity ?? 0));
    if (!(stock > 0) && !window.confirm('Stok 0 — ürün pazaryerinde açılır ama satışa çıkmaz. Yine de gönderilsin mi?')) return;
    setBusy((b) => ({ ...b, [row.sourceVariantId]: 'Gönderiliyor…' }));
    try {
      if (stock !== (copy.stockQuantity ?? 0)) {
        await api(`/product-center/flora-potless/${copy.variantId}/stock`, { method: 'POST', json: { quantity: stock } });
        setRows((curr) => curr.map((r) => (r.sourceVariantId === row.sourceVariantId && r.existingCopy ? { ...r, existingCopy: { ...r.existingCopy, stockQuantity: stock } } : r)));
      }
      const out = await api<{ results: SendResult[] }>('/publishing/send', { method: 'POST', json: { variantIds: [copy.variantId], platforms: FLORA_SEND_PLATFORMS } });
      setSendOut((s) => ({ ...s, [row.sourceVariantId]: out.results }));
      // Trendyol ürünü sırayla (asenkron) işler; gerçek sonucu birkaç saniye sonra sor
      setTimeout(() => { void checkStatus(row); }, 15000);
    } catch (e) {
      setSendOut((s) => ({ ...s, [row.sourceVariantId]: (e as Error).message }));
    } finally {
      setBusy((b) => { const n = { ...b }; delete n[row.sourceVariantId]; return n; });
    }
  }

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
            <b> Fotoğraf kopyalanmaz</b> — açılan ürünün satırındaki <b>Ekle</b> kutusundan saksısız fotoğrafı yükleyin (soldaki saksılı fotoğraf referans), sonra <b>Flora&apos;ya gönder</b> ile Flora&apos;nın Trendyol, Hepsiburada, N11 ve Trendrum mağazalarına gönderin.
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
            <p className="mt-2 text-xs text-slate-500">Sıradaki adım: aşağıda açılan ürünün satırında <b>Ekle</b> ile saksısız fotoğrafı yükleyin, sonra <b>Flora&apos;ya gönder</b>. Ürünler ERP&apos;de açılır; pazaryerinde görünmeleri için gönderilmeleri gerekir.</p>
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
                        <div className="w-64 space-y-2">
                          <Link href={`/flora/urunler?variantId=${r.existingCopy.variantId}`} className="inline-block rounded bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-800 hover:underline">
                            Açıldı: {r.existingCopy.modelCode} ↗
                          </Link>
                          <div className="flex flex-wrap gap-1">
                            {(r.existingCopy.images ?? []).map((img) => (
                              <div key={img} className="relative">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img src={imgSrc(img)} alt="" className="h-14 w-14 rounded object-cover" />
                                <button type="button" title="Sil" onClick={() => removePhoto(r, img)} className="absolute -right-1 -top-1 rounded-full bg-white p-0.5 text-red-600 shadow">
                                  <X size={12} />
                                </button>
                              </div>
                            ))}
                            <label className="flex h-14 w-14 cursor-pointer flex-col items-center justify-center rounded border-2 border-dashed border-emerald-300 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-50">
                              <Camera size={16} />
                              Ekle
                              <input type="file" accept="image/*" multiple className="hidden" disabled={Boolean(busy[r.sourceVariantId])} onChange={(e) => { void uploadPhotos(r, e.target.files); e.target.value = ''; }} />
                            </label>
                          </div>
                          {!(r.existingCopy.images ?? []).length && <div className="text-amber-700">Saksısız fotoğraf yok — gönderilemez</div>}
                          <label className="flex items-center gap-2 text-slate-600">
                            Stok
                            <input
                              type="number"
                              min={0}
                              className="field w-20 !py-1"
                              value={stockEdit[r.sourceVariantId] ?? String(r.existingCopy.stockQuantity || r.sourceStock || 0)}
                              onChange={(e) => setStockEdit((c) => ({ ...c, [r.sourceVariantId]: e.target.value }))}
                            />
                            <span className="text-[10px] text-slate-400">Erhan stoğu {r.sourceStock ?? 0}</span>
                          </label>
                          <button type="button" className="btn btn-primary !px-2 !py-1 text-xs" disabled={Boolean(busy[r.sourceVariantId]) || !(r.existingCopy.images ?? []).length} onClick={() => sendToFlora(r)}>
                            <Send size={13} /> Flora&apos;ya gönder
                          </button>
                          <button type="button" className="btn btn-secondary ml-1 !px-2 !py-1 text-xs" disabled={Boolean(busy[r.sourceVariantId])} onClick={() => checkStatus(r)}>
                            Sonucu kontrol et
                          </button>
                          {typeof statusOut[r.sourceVariantId] === 'string' && <div className="text-slate-600">{statusOut[r.sourceVariantId] as string}</div>}
                          {Array.isArray(statusOut[r.sourceVariantId]) && (
                            <ul className="space-y-0.5 rounded bg-slate-50 p-1.5">
                              {(statusOut[r.sourceVariantId] as StatusRow[]).map((x) => (
                                <li key={x.platform} className={x.ok ? (x.batchStatus && x.batchStatus !== 'COMPLETED' ? 'text-amber-700' : 'text-emerald-700') : 'text-red-700'}>
                                  <b>{PLATFORM_LABEL[x.platform] ?? x.platform}:</b> {x.message || x.status}
                                </li>
                              ))}
                            </ul>
                          )}
                          {busy[r.sourceVariantId] && <div className="text-slate-500">{busy[r.sourceVariantId]}</div>}
                          {typeof sendOut[r.sourceVariantId] === 'string' && <div className="text-red-700">{sendOut[r.sourceVariantId] as string}</div>}
                          {Array.isArray(sendOut[r.sourceVariantId]) && (
                            <ul className="space-y-0.5">
                              {(sendOut[r.sourceVariantId] as SendResult[]).map((x, i) => (
                                <li key={i} className={x.ok ? 'text-emerald-700' : 'text-red-700'}>
                                  {x.ok ? '✓' : '✗'} {PLATFORM_LABEL[x.platform] ?? x.platform}{!x.ok && x.errorMessage ? `: ${x.errorMessage}` : ''}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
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
