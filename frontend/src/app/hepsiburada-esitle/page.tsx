'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, RotateCcw, Send } from 'lucide-react';
import { AdminShell } from '@/components/AdminShell';
import { api } from '@/lib/api';

type Row = { key: string; merchantSku: string; name: string; active: boolean; hbPrice: number; trendyolPrice: number; hbStock: number; targetStock: number; priceDiff: boolean; stockDiff: boolean };
type Missing = { variantId: number; name: string; barcode: string; modelCode: string | null; price: number; stock: number; inCatalog: boolean; sharedCode: boolean; sentAt: string | null };
type Unmatched = { hepsiburadaSku: string; merchantSku: string; price: number; stock: number; reason: 'NOT_IN_ERP' | 'AMBIGUOUS' };
type Compare = { store: string; listingCount: number; catalogOk: boolean; sameCount: number; rows: Row[]; missing: Missing[]; unmatched: Unmatched[] };
type Job = { running: boolean; kind: 'PRICE' | 'STOCK' | 'OPEN' | 'UNDO' | null; total: number; done: number; ok: number; failed: number; step: string; errors: string[]; finishedAt: string | null };
type Status = { job: Job; lastUndo: { at: string; store: string; count: number } | null };
type Tab = 'PRICE' | 'STOCK' | 'OPEN' | 'OTHER';

const money = (v: number) => `${Number(v || 0).toLocaleString('tr-TR', { maximumFractionDigits: 2 })} TL`;
const JOB_LABEL = { PRICE: 'Fiyat eşitleme', STOCK: 'Stok eşitleme', OPEN: 'Eksik ürünleri açma', UNDO: 'Fiyatları geri alma' };
const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

export default function HepsiburadaMatchPage() {
  const [store, setStore] = useState<'ERHAN' | 'FLORA'>('ERHAN');
  const [data, setData] = useState<Compare | null>(null);
  const [tab, setTab] = useState<Tab>('PRICE');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState<Status | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const job = status?.job;
  const running = Boolean(job?.running);

  async function loadStatus() {
    try {
      const s = await api<Status>('/hepsiburada-match/status');
      setStatus(s);
      if (!s.job.running && timer.current) { clearInterval(timer.current); timer.current = null; }
      return s;
    } catch {
      return null;
    }
  }
  function poll() {
    if (timer.current) clearInterval(timer.current);
    timer.current = setInterval(loadStatus, 3000);
  }
  useEffect(() => {
    loadStatus().then((s) => { if (s?.job.running) poll(); });
    return () => { if (timer.current) clearInterval(timer.current); };
  }, []);

  const lists = useMemo(() => ({
    PRICE: data?.rows.filter((r) => r.priceDiff) ?? [],
    STOCK: data?.rows.filter((r) => r.stockDiff) ?? [],
    OPEN: data?.missing ?? [],
  }), [data]);

  // Açılışta güvenli seçim: ortak kodlu, HB'de kaydı olan veya daha önce gönderilmiş ürün işaretsiz gelir
  function defaults(next: Tab, d: Compare | null = data) {
    if (!d) return new Set<string>();
    if (next === 'PRICE') return new Set(d.rows.filter((r) => r.priceDiff).map((r) => r.key));
    if (next === 'STOCK') return new Set(d.rows.filter((r) => r.stockDiff).map((r) => r.key));
    if (next === 'OPEN') return new Set(d.missing.filter((m) => !m.sharedCode && !m.inCatalog && !m.sentAt).map((m) => String(m.variantId)));
    return new Set<string>();
  }
  function openTab(next: Tab) { setTab(next); setSelected(defaults(next)); }

  async function compare(target = store) {
    setLoading(true);
    setMessage('');
    setData(null);
    try {
      const d = await api<Compare>(`/hepsiburada-match/compare?store=${target}`);
      setData(d);
      setSelected(defaults(tab, d));
    } catch (e) {
      setMessage(errorText(e, 'Karşılaştırma alınamadı'));
    } finally {
      setLoading(false);
    }
  }

  async function start(path: string, json: unknown, question: string) {
    if (!window.confirm(question)) return;
    setLoading(true);
    setMessage('');
    try {
      const r = await api<{ count: number }>(path, { method: 'POST', json });
      setMessage(`${r.count} ürün için işlem başladı. Bitince listeyi yenileyin.`);
      setData(null);
      await loadStatus();
      poll();
    } catch (e) {
      setMessage(errorText(e, 'İşlem başlatılamadı'));
    } finally {
      setLoading(false);
    }
  }

  function apply() {
    const n = selected.size;
    if (tab === 'PRICE') {
      const down = lists.PRICE.filter((r) => selected.has(r.key) && r.trendyolPrice < r.hbPrice).length;
      start('/hepsiburada-match/prices', { store, keys: [...selected] }, `${n} ürünün Hepsiburada fiyatı Trendyol fiyatına eşitlenecek (${down} ürün ucuzlayacak, ${n - down} ürün pahalanacak). Onaylıyor musunuz?`);
    } else if (tab === 'STOCK') {
      const closing = lists.STOCK.filter((r) => selected.has(r.key) && r.targetStock === 0).length;
      start('/hepsiburada-match/stocks', { store, keys: [...selected] }, `${n} ürünün Hepsiburada stoğu Trendyol ile eşitlenecek (${closing} ürün satışa kapanacak). Onaylıyor musunuz?`);
    } else if (tab === 'OPEN') {
      start('/hepsiburada-match/open', { store, variantIds: [...selected].map(Number) }, `${n} ürün Hepsiburada'ya yeni ürün olarak gönderilecek. Onaylıyor musunuz?`);
    }
  }

  const toggle = (key: string) => setSelected((cur) => { const next = new Set(cur); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const check = (key: string, disabled = false) => <input type="checkbox" checked={selected.has(key)} disabled={disabled} onChange={() => toggle(key)} />;
  const allKeys = tab === 'OPEN' ? lists.OPEN.filter((m) => !m.sharedCode).map((m) => String(m.variantId)) : tab === 'OTHER' ? [] : lists[tab].map((r) => r.key);

  return (
    <AdminShell title="Hepsiburada = Trendyol">
      <p className="mb-4 text-sm text-slate-500">
        Hepsiburada&apos;daki ilanlarınızı canlı okur, Trendyol fiyat ve stoğuyla karşılaştırır. Siz onaylamadan hiçbir şey göndermez.
        {store === 'ERHAN' ? ' Trendyol bilgileri 2 saatte bir yenilenir.' : ' Flora için ERP\'de kayıtlı Trendyol fiyatı kullanılır.'}
      </p>

      <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-white p-4">
        {(['ERHAN', 'FLORA'] as const).map((s) => (
          <button key={s} type="button" className={`btn ${store === s ? 'btn-primary' : 'btn-secondary'}`} disabled={loading || running} onClick={() => { setStore(s); setData(null); setSelected(new Set()); }}>
            {s === 'ERHAN' ? 'Erhan Flowers' : 'Flora Yapay Çiçek'}
          </button>
        ))}
        <button type="button" className="btn btn-primary" onClick={() => compare()} disabled={loading || running}>
          <RefreshCw size={16} className={loading ? 'animate-spin' : ''} /> {loading ? 'Okunuyor…' : 'Karşılaştır'}
        </button>
        {status?.lastUndo && !running && (
          <button type="button" className="btn btn-secondary" disabled={loading} onClick={() => start('/hepsiburada-match/undo-prices', {}, `${status.lastUndo!.count} ürünün Hepsiburada fiyatı eşitlemeden önceki haline dönecek. Onaylıyor musunuz?`)}>
            <RotateCcw size={16} /> Son fiyat eşitlemeyi geri al ({status.lastUndo.count} ürün, {new Date(status.lastUndo.at).toLocaleString('tr-TR')})
          </button>
        )}
      </div>

      {message && <p className="mt-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900">{message}</p>}

      {job?.kind && (job.running || job.finishedAt) && (
        <div className="mt-3 rounded-md border border-line bg-white p-4 text-sm">
          <p className="font-semibold">
            {JOB_LABEL[job.kind]} {job.running ? 'devam ediyor' : 'bitti'}: {job.done} / {job.total}
            {' · '}<span className="text-green-700">{job.ok} {job.kind === 'OPEN' ? 'gönderildi' : 'doğrulandı'}</span>
            {job.failed > 0 && <>{' · '}<span className="text-red-700">{job.failed} olmadı</span></>}
          </p>
          {job.running && <p className="text-slate-500">{job.step}</p>}
          <div className="mt-2 h-2 w-full overflow-hidden rounded bg-slate-100">
            <div className="h-2 bg-green-600" style={{ width: `${job.total ? Math.round((job.done / job.total) * 100) : 0}%` }} />
          </div>
          {!job.running && job.kind === 'OPEN' && <p className="mt-2 text-slate-500">Yeni ürünler Hepsiburada onayından sonra satışa çıkar.</p>}
          {job.errors.length > 0 && (
            <details className="mt-2" open={!job.running}>
              <summary className="cursor-pointer text-red-700">Olmayanlar ve nedenleri ({job.errors.length})</summary>
              <ul className="mt-1 list-disc pl-5 text-xs text-slate-600">{job.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
            </details>
          )}
        </div>
      )}

      {data && (
        <div className="mt-4 rounded-md border border-line bg-white">
          <p className="border-b border-line p-3 text-sm">Hepsiburada&apos;da <b>{data.listingCount}</b> ilan var, <b>{data.sameCount}</b> tanesi Trendyol ile aynı.</p>
          <div className="flex flex-wrap gap-2 border-b border-line p-3">
            {([['PRICE', `Fiyatı farklı (${lists.PRICE.length})`], ['STOCK', `Stoğu farklı (${lists.STOCK.length})`], ['OPEN', `Hepsiburada'da yok (${lists.OPEN.length})`], ['OTHER', `Eşleşmeyen (${data.unmatched.length})`]] as Array<[Tab, string]>).map(([key, label]) => (
              <button key={key} type="button" className={`btn ${tab === key ? 'btn-primary' : 'btn-secondary'}`} onClick={() => openTab(key)}>{label}</button>
            ))}
          </div>
          {tab === 'OPEN' && !data.catalogOk && <p className="bg-amber-50 p-3 text-sm text-amber-900">Hepsiburada ürün kataloğu okunamadı. Onay bekleyen veya farklı kodla açılmış ürünler de burada görünebilir; göndermeden önce Hepsiburada panelinden kontrol edin.</p>}
          {tab === 'STOCK' && <p className="p-3 text-sm text-slate-500">Trendyol&apos;da kapalı olan ürünlerin hedef stoğu 0&apos;dır.</p>}
          {tab === 'OTHER' && <p className="p-3 text-sm text-slate-500">Bu ilanların kodu ERP&apos;deki tek bir ürünle eşleşmedi, bu yüzden dokunulmaz.</p>}
          {tab !== 'OTHER' && allKeys.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 border-b border-line p-3 text-sm">
              <button type="button" className="btn btn-primary" onClick={apply} disabled={loading || running || !selected.size}>
                <Send size={16} /> {tab === 'PRICE' ? `${selected.size} ürünün fiyatını eşitle` : tab === 'STOCK' ? `${selected.size} ürünün stoğunu eşitle` : `${selected.size} ürünü Hepsiburada'da aç`}
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => setSelected(new Set(allKeys))}>Tümünü seç</button>
              <button type="button" className="btn btn-secondary" onClick={() => setSelected(new Set())}>Hiçbirini seçme</button>
            </div>
          )}
          <div className="max-h-[65vh] overflow-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-slate-50 text-left">
                <tr>
                  <th className="p-2" /><th className="p-2">{tab === 'OTHER' ? 'Hepsiburada kodu' : 'Ürün'}</th><th className="p-2">Stok kodu</th>
                  {tab === 'PRICE' && <><th className="p-2 text-right">Hepsiburada</th><th className="p-2 text-right">Trendyol</th><th className="p-2 text-right">Fark</th></>}
                  {tab === 'STOCK' && <><th className="p-2 text-right">Hepsiburada</th><th className="p-2 text-right">Trendyol</th></>}
                  {(tab === 'OPEN' || tab === 'OTHER') && <><th className="p-2 text-right">Fiyat</th><th className="p-2 text-right">Stok</th><th className="p-2">Not</th></>}
                </tr>
              </thead>
              <tbody>
                {tab === 'PRICE' && lists.PRICE.map((r) => (
                  <tr key={r.key} className="border-t border-line">
                    <td className="p-2">{check(r.key)}</td><td className="p-2">{r.name}</td><td className="p-2 text-slate-500">{r.merchantSku}</td>
                    <td className="p-2 text-right">{money(r.hbPrice)}</td><td className="p-2 text-right font-semibold">{money(r.trendyolPrice)}</td>
                    <td className={`p-2 text-right ${r.trendyolPrice > r.hbPrice ? 'text-green-700' : 'text-red-700'}`}>{r.trendyolPrice > r.hbPrice ? '+' : ''}{money(r.trendyolPrice - r.hbPrice)}</td>
                  </tr>
                ))}
                {tab === 'STOCK' && lists.STOCK.map((r) => (
                  <tr key={r.key} className="border-t border-line">
                    <td className="p-2">{check(r.key)}</td><td className="p-2">{r.name}</td><td className="p-2 text-slate-500">{r.merchantSku}</td>
                    <td className="p-2 text-right">{r.hbStock}</td><td className="p-2 text-right font-semibold">{r.active ? r.targetStock : 'Kapalı → 0'}</td>
                  </tr>
                ))}
                {tab === 'OPEN' && lists.OPEN.map((m) => (
                  <tr key={m.variantId} className="border-t border-line">
                    <td className="p-2">{check(String(m.variantId), m.sharedCode)}</td><td className="p-2">{m.name}</td><td className="p-2 text-slate-500">{m.modelCode ?? m.barcode}</td>
                    <td className="p-2 text-right">{money(m.price)}</td><td className="p-2 text-right">{m.stock}</td>
                    <td className="p-2 text-xs text-amber-800">{m.sharedCode ? 'Model kodu başka ürünle ortak, önce kodu değiştirin' : m.inCatalog ? "Hepsiburada'da kaydı var, satış ilanı yok (onay bekliyor olabilir)" : m.sentAt ? `${new Date(m.sentAt).toLocaleDateString('tr-TR')} tarihinde gönderilmiş, ilanı görünmüyor` : ''}</td>
                  </tr>
                ))}
                {tab === 'OTHER' && data.unmatched.map((u) => (
                  <tr key={`${u.hepsiburadaSku}|${u.merchantSku}`} className="border-t border-line">
                    <td className="p-2" /><td className="p-2">{u.hepsiburadaSku}</td><td className="p-2 text-slate-500">{u.merchantSku}</td>
                    <td className="p-2 text-right">{money(u.price)}</td><td className="p-2 text-right">{u.stock}</td>
                    <td className="p-2 text-xs text-amber-800">{u.reason === 'AMBIGUOUS' ? 'Bu kod birden fazla üründe var' : "ERP'de bu kodla ürün yok"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {(tab === 'OTHER' ? data.unmatched.length : lists[tab].length) === 0 && <p className="p-4 text-sm text-slate-500">Bu bölümde ürün yok.</p>}
          </div>
        </div>
      )}
    </AdminShell>
  );
}
