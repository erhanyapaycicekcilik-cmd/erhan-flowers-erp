'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, RotateCcw, Send } from 'lucide-react';
import { AdminShell } from '@/components/AdminShell';
import { api } from '@/lib/api';

type Row = { key: string; stockCode: string; name: string; active: boolean; platformPrice: number; trendyolPrice: number; platformStock: number; targetStock: number; priceDiff: boolean; stockDiff: boolean };
type Missing = { variantId: number; name: string; barcode: string; modelCode: string | null; price: number; stock: number; inCatalog: boolean; sharedCode: boolean; sentAt: string | null };
type Unmatched = { listingId: string; stockCode: string; price: number; stock: number; reason: 'NOT_IN_ERP' | 'AMBIGUOUS' };
type Platform = 'HEPSIBURADA' | 'N11' | 'TRENDRUM' | 'PAZARAMA' | 'IDEFIX';
type Compare = { store: string; canOpen: boolean; listingCount: number; catalogOk: boolean; sameCount: number; rows: Row[]; missing: Missing[]; unmatched: Unmatched[] };
type PlatformResult = { platform: Platform; state: 'RUNNING' | 'DONE' | 'STOPPED' | 'ERROR'; listingCount: number; priceTotal: number; priceOk: number; openTotal: number; opened: number; rejected: number; waiting: number; note: string; problems: Array<{ reason: string; count: number; example: string }> };
type Job = { results: PlatformResult[]; running: boolean; kind: 'PRICE' | 'STOCK' | 'OPEN' | 'UNDO' | 'ALL' | null; platform: Platform | null; total: number; done: number; ok: number; failed: number; step: string; errors: string[]; finishedAt: string | null };
type Status = { job: Job; undos: Array<{ platform: Platform; at: string; store: string; count: number }>; auto: boolean };
type Tab = 'PRICE' | 'STOCK' | 'OPEN' | 'OTHER';

const PLATFORMS: Record<Platform, string> = { HEPSIBURADA: 'Hepsiburada', N11: 'n11', TRENDRUM: 'Trendrum', PAZARAMA: 'Pazarama', IDEFIX: 'İdefix' };
// Flora'nın mağazası olan pazaryerleri
const FLORA: Platform[] = ['HEPSIBURADA', 'N11', 'TRENDRUM'];
type Summary = Partial<Record<Platform, { count: number; diff: number; down: number; missing: number } | { error: string }>>;
const money = (v: number) => `${Number(v || 0).toLocaleString('tr-TR', { maximumFractionDigits: 2 })} TL`;
const JOB_LABEL = { PRICE: 'Fiyat eşitleme', STOCK: 'Stok eşitleme', OPEN: 'Eksik ürünleri açma', UNDO: 'Fiyatları geri alma', ALL: 'Tüm ilanları açma ve fiyat eşitleme' };
const STATE_LABEL = { RUNNING: 'Devam ediyor', DONE: 'Bitti', STOPPED: 'Durdu', ERROR: 'Okunamadı' };
const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

export default function PlatformMatchPage() {
  const [platform, setPlatform] = useState<Platform>('HEPSIBURADA');
  const [summary, setSummary] = useState<Summary | null>(null);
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
  const label = PLATFORMS[platform];
  const undo = status?.undos.find((u) => u.platform === platform && u.store === store);
  const platforms = (Object.keys(PLATFORMS) as Platform[]).filter((p) => store !== 'FLORA' || FLORA.includes(p));
  const results = Object.values(summary ?? {});
  const diffTotal = results.reduce((t, r) => t + ('diff' in r ? r.diff : 0), 0);
  const downTotal = results.reduce((t, r) => t + ('diff' in r ? r.down : 0), 0);
  const missingTotal = results.reduce((t, r) => t + ('diff' in r ? r.missing : 0), 0);

  async function loadStatus() {
    try {
      const s = await api<Status>('/platform-match/status');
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
    if (next === 'OPEN' && d.canOpen) return new Set(d.missing.filter((m) => !m.sharedCode && !m.inCatalog && !m.sentAt).map((m) => String(m.variantId)));
    return new Set<string>();
  }
  function openTab(next: Tab) { setTab(next); setSelected(defaults(next)); }

  async function compare() {
    setLoading(true);
    setMessage('');
    setData(null);
    try {
      const d = await api<Compare>(`/platform-match/compare?platform=${platform}&store=${store}`);
      setData(d);
      setSelected(defaults(tab, d));
    } catch (e) {
      setMessage(errorText(e, 'Karşılaştırma alınamadı'));
    } finally {
      setLoading(false);
    }
  }

  // Pazaryerleri sırayla okunur; biri okunamazsa nedeni yazılır, diğerleri devam eder
  async function compareAll() {
    setLoading(true);
    setMessage('');
    setData(null);
    setSummary({});
    for (const p of platforms) {
      let result: Summary[Platform];
      try {
        const d = await api<Compare>(`/platform-match/compare?platform=${p}&store=${store}`);
        const diff = d.rows.filter((r) => r.priceDiff);
        result = { count: d.listingCount, diff: diff.length, down: diff.filter((r) => r.trendyolPrice < r.platformPrice).length, missing: d.missing.filter((m) => !m.sharedCode && !m.inCatalog).length };
      } catch (e) {
        result = { error: errorText(e, 'Okunamadı') };
      }
      setSummary((cur) => ({ ...cur, [p]: result }));
    }
    setLoading(false);
  }

  async function toggleAuto(enabled: boolean) {
    if (enabled && !window.confirm('Her gece 05:40\'ta tüm pazaryerlerinde fiyatı farklı ilanlar Trendyol fiyatına getirilecek (Erhan ve Flora). Onaylıyor musunuz?')) return;
    try {
      await api('/platform-match/auto', { method: 'POST', json: { enabled } });
      await loadStatus();
    } catch (e) {
      setMessage(errorText(e, 'Ayar kaydedilemedi'));
    }
  }

  async function start(path: string, json: unknown, question: string) {
    if (!window.confirm(question)) return;
    setLoading(true);
    setMessage('');
    try {
      const r = await api<{ count?: number }>(path, { method: 'POST', json });
      setMessage(`${r.count ? `${r.count} ürün için işlem` : 'İşlem'} başladı. Bitince listeyi yenileyin.`);
      setData(null);
      setSummary(null);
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
      const down = lists.PRICE.filter((r) => selected.has(r.key) && r.trendyolPrice < r.platformPrice).length;
      start('/platform-match/prices', { platform, store, keys: [...selected] }, `${n} ürünün ${label} fiyatı Trendyol fiyatına eşitlenecek (${down} ürün ucuzlayacak, ${n - down} ürün pahalanacak). Onaylıyor musunuz?`);
    } else if (tab === 'STOCK') {
      const closing = lists.STOCK.filter((r) => selected.has(r.key) && r.targetStock === 0).length;
      start('/platform-match/stocks', { platform, store, keys: [...selected] }, `${n} ürünün ${label} stoğu Trendyol ile eşitlenecek (${closing} ürün satışa kapanacak). Onaylıyor musunuz?`);
    } else if (tab === 'OPEN') {
      start('/platform-match/open', { platform, store, variantIds: [...selected].map(Number) }, `${n} ürün ${label} mağazanıza yeni ürün olarak gönderilecek. Onaylıyor musunuz?`);
    }
  }

  const toggle = (key: string) => setSelected((cur) => { const next = new Set(cur); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const check = (key: string, disabled = false) => <input type="checkbox" checked={selected.has(key)} disabled={disabled} onChange={() => toggle(key)} />;
  const allKeys = tab === 'OPEN' ? !data?.canOpen ? [] : lists.OPEN.filter((m) => !m.sharedCode).map((m) => String(m.variantId)) : tab === 'OTHER' ? [] : lists[tab].map((r) => r.key);

  return (
    <AdminShell title="Pazaryerleri = Trendyol">
      <p className="mb-4 text-sm text-slate-500">
        Seçtiğiniz pazaryerindeki ilanlarınızı canlı okur, Trendyol fiyat ve stoğuyla karşılaştırır. Siz onaylamadan hiçbir şey göndermez.
        {store === 'ERHAN' ? ' Trendyol bilgileri 2 saatte bir yenilenir.' : ' Flora için ERP\'de kayıtlı Trendyol fiyatı kullanılır.'}
      </p>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        {(['ERHAN', 'FLORA'] as const).map((s) => (
          <button key={s} type="button" className={`btn ${store === s ? 'btn-primary' : 'btn-secondary'}`} disabled={loading || running} onClick={() => { setStore(s); setSummary(null); if (s === 'FLORA' && !FLORA.includes(platform)) setPlatform('HEPSIBURADA'); setData(null); setSelected(new Set()); }}>
            {s === 'ERHAN' ? 'Erhan Flowers' : 'Flora Yapay Çiçek'}
          </button>
        ))}
      </div>

      <div className="mb-3 rounded-md border border-line bg-white p-4">
        <h2 className="mb-1 font-semibold">Tüm ilanlar tüm pazaryerlerinde, aynı fiyat</h2>
        <p className="mb-3 text-sm text-slate-500">Önce karşılaştırın; sonra tek düğmeyle Trendyol&apos;daki ilanlar eksik olduğu mağazalarda açılır, fiyatı farklı olanlar Trendyol fiyatına gelir. Tekrar basarsanız sadece kalanlar gönderilir.</p>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-primary" onClick={compareAll} disabled={loading || running}>
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} /> Hepsini karşılaştır
          </button>
          {summary && !loading && diffTotal > 0 && (
            <button type="button" className="btn btn-primary" disabled={running} onClick={() => start('/platform-match/prices-all', { store }, `${diffTotal} ilanın fiyatı Trendyol fiyatına eşitlenecek (${downTotal} ilan ucuzlayacak, ${diffTotal - downTotal} ilan pahalanacak). Onaylıyor musunuz?`)}>
              <Send size={16} /> Fiyatı farklı {diffTotal} ilanı eşitle
            </button>
          )}
          {store === 'ERHAN' && summary && !loading && (diffTotal > 0 || missingTotal > 0) && (
            <button type="button" className="btn btn-primary" disabled={running} onClick={() => start('/platform-match/everything', {}, `${missingTotal} eksik ilan açılacak, ${diffTotal} ilanın fiyatı Trendyol fiyatına getirilecek (${downTotal} ilan ucuzlayacak). İşlem uzun sürebilir, sayfayı kapatabilirsiniz. Onaylıyor musunuz?`)}>
              <Send size={16} /> Tüm ilanları aç ve fiyatları eşitle
            </button>
          )}
          <label className="ml-auto flex items-center gap-2 text-sm">
            <input type="checkbox" checked={Boolean(status?.auto)} onChange={(e) => toggleAuto(e.target.checked)} />
            Her gece kendiliğinden eşitle
          </label>
        </div>
        {status?.auto && <p className="mt-2 text-xs text-slate-500">%30&apos;dan büyük düşüşler gece gönderilmez, elle bakmanız için burada yazılır.</p>}
        {summary && (
          <table className="mt-3 w-full text-sm">
            <thead className="bg-slate-50 text-left"><tr><th className="p-2">Pazaryeri</th><th className="p-2 text-right">İlan</th><th className="p-2 text-right">Fiyatı farklı</th><th className="p-2 text-right">Ucuzlayacak</th><th className="p-2 text-right">Pahalanacak</th><th className="p-2 text-right">Eksik ilan</th></tr></thead>
            <tbody>
              {platforms.map((p) => {
                const r = summary[p];
                return (
                  <tr key={p} className="border-t border-line">
                    <td className="p-2 font-medium">{PLATFORMS[p]}</td>
                    {!r ? <td className="p-2 text-slate-500" colSpan={5}>Okunuyor…</td>
                      : 'error' in r ? <td className="p-2 text-red-700" colSpan={5}>{r.error}</td>
                      : <><td className="p-2 text-right">{r.count}</td><td className="p-2 text-right font-semibold">{r.diff}</td><td className="p-2 text-right">{r.down}</td><td className="p-2 text-right">{r.diff - r.down}</td><td className="p-2 text-right font-semibold">{r.missing}</td></>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {store === 'ERHAN' && <p className="mt-3 text-xs text-slate-500">Amazon, Koçtaş, PTT AVM ve Teklikle bu listede yok: bu mağazaların bağlantı bilgileri girilip ürün açma bağlantısı kurulunca eklenecek.</p>}
      </div>

      <h2 className="mb-2 font-semibold">Tek pazaryerini ürün ürün incele</h2>
      <div className="mb-2 flex flex-wrap items-center gap-2 rounded-md border border-line bg-white p-4">
        {platforms.map((p) => (
          <button key={p} type="button" className={`btn ${platform === p ? 'btn-primary' : 'btn-secondary'}`} disabled={loading || running} onClick={() => { setPlatform(p); setData(null); setSelected(new Set()); setMessage(''); }}>
            {PLATFORMS[p]}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-white p-4">
        <button type="button" className="btn btn-primary" onClick={() => compare()} disabled={loading || running}>
          <RefreshCw size={16} className={loading ? 'animate-spin' : ''} /> {loading ? 'Okunuyor…' : 'Karşılaştır'}
        </button>
        {undo && !running && (
          <button type="button" className="btn btn-secondary" disabled={loading} onClick={() => start('/platform-match/undo-prices', { platform, store }, `${undo.count} ürünün ${label} fiyatı eşitlemeden önceki haline dönecek. Onaylıyor musunuz?`)}>
            <RotateCcw size={16} /> Son fiyat eşitlemeyi geri al ({label}, {undo.store === 'FLORA' ? 'Flora' : 'Erhan'}, {undo.count} ürün, {new Date(undo.at).toLocaleString('tr-TR')})
          </button>
        )}
      </div>

      {message && <p className="mt-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900">{message}</p>}

      {job?.kind && (job.running || job.finishedAt) && (
        <div className="mt-3 rounded-md border border-line bg-white p-4 text-sm">
          <p className="font-semibold">
            {job.platform ? `${PLATFORMS[job.platform]} — ` : ''}{JOB_LABEL[job.kind]} {job.running ? 'devam ediyor' : 'bitti'}: {job.done} / {job.total}
            {' · '}<span className="text-green-700">{job.ok} {job.kind === 'OPEN' ? 'gönderildi' : 'doğrulandı'}</span>
            {job.failed > 0 && <>{' · '}<span className="text-red-700">{job.failed} olmadı</span></>}
          </p>
          {job.running && <p className="text-slate-500">{job.step}</p>}
          {job.running && job.kind === 'ALL' && <button type="button" className="btn btn-secondary mt-2" onClick={() => api('/platform-match/stop', { method: 'POST', json: {} }).then(() => setMessage('Durduruluyor; eldeki ürün bitince duracak.')).catch((e) => setMessage(errorText(e, 'Durdurulamadı')))}>Durdur</button>}
          <div className="mt-2 h-2 w-full overflow-hidden rounded bg-slate-100">
            <div className="h-2 bg-green-600" style={{ width: `${job.total ? Math.round((job.done / job.total) * 100) : 0}%` }} />
          </div>
          {job.kind === 'ALL' && (job.results ?? []).map((r) => (
            <div key={r.platform} className="mt-2 border-t border-line pt-2">
              <p><b>{PLATFORMS[r.platform]}</b> — <span className={r.state === 'DONE' ? 'text-green-700' : r.state === 'RUNNING' ? '' : 'text-red-700'}>{STATE_LABEL[r.state]}</span>
                {r.state !== 'ERROR' && <> · {r.listingCount} ilan vardı · fiyatı düzelen {r.priceOk}/{r.priceTotal} · yeni gönderilen {r.opened}/{r.openTotal}{r.rejected > 0 && ` · açılamayan ${r.rejected}`}{r.waiting > 0 && ` · pazaryeri onayında ${r.waiting}`}</>}
              </p>
              {r.note && <p className="text-amber-800">{r.note}</p>}
              {r.problems.length > 0 && <ul className="list-disc pl-5 text-xs text-slate-600">{r.problems.map((p) => <li key={p.reason}>{p.count} ürün: {p.reason} (örnek: {p.example})</li>)}</ul>}
            </div>
          ))}
          {!job.running && (job.kind === 'OPEN' || job.kind === 'ALL') && <p className="mt-2 text-slate-500">Yeni ürünler pazaryerinin onayından sonra satışa çıkar.</p>}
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
          <p className="border-b border-line p-3 text-sm">{label} mağazanızda <b>{data.listingCount}</b> ilan var, <b>{data.sameCount}</b> tanesi Trendyol ile aynı.</p>
          <div className="flex flex-wrap gap-2 border-b border-line p-3">
            {([['PRICE', `Fiyatı farklı (${lists.PRICE.length})`], ['STOCK', `Stoğu farklı (${lists.STOCK.length})`], ['OPEN', `${label} mağazasında yok (${lists.OPEN.length})`], ['OTHER', `Eşleşmeyen (${data.unmatched.length})`]] as Array<[Tab, string]>).map(([key, label]) => (
              <button key={key} type="button" className={`btn ${tab === key ? 'btn-primary' : 'btn-secondary'}`} onClick={() => openTab(key)}>{label}</button>
            ))}
          </div>
          {tab === 'OPEN' && !data.catalogOk && <p className="bg-amber-50 p-3 text-sm text-amber-900">{label} ürün kataloğu okunamadı. Onay bekleyen veya farklı kodla açılmış ürünler de burada görünebilir; göndermeden önce {label} panelinden kontrol edin.</p>}
          {tab === 'OPEN' && !data.canOpen && <p className="bg-amber-50 p-3 text-sm text-amber-900">{label} mağazasına bu ekrandan ürün açılmaz; bu liste sadece bilgi içindir.</p>}
          {tab === 'STOCK' && <p className="p-3 text-sm text-slate-500">Trendyol&apos;da kapalı olan ürünlerin hedef stoğu 0&apos;dır.</p>}
          {tab === 'OTHER' && <p className="p-3 text-sm text-slate-500">Bu ilanların kodu ERP&apos;deki tek bir ürünle eşleşmedi, bu yüzden dokunulmaz.</p>}
          {tab !== 'OTHER' && allKeys.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 border-b border-line p-3 text-sm">
              <button type="button" className="btn btn-primary" onClick={apply} disabled={loading || running || !selected.size}>
                <Send size={16} /> {tab === 'PRICE' ? `${selected.size} ürünün fiyatını eşitle` : tab === 'STOCK' ? `${selected.size} ürünün stoğunu eşitle` : `${selected.size} ürünü ${label} mağazasında aç`}
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => setSelected(new Set(allKeys))}>Tümünü seç</button>
              <button type="button" className="btn btn-secondary" onClick={() => setSelected(new Set())}>Hiçbirini seçme</button>
            </div>
          )}
          <div className="max-h-[65vh] overflow-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-slate-50 text-left">
                <tr>
                  <th className="p-2" /><th className="p-2">{tab === 'OTHER' ? `${label} kodu` : 'Ürün'}</th><th className="p-2">Stok kodu</th>
                  {tab === 'PRICE' && <><th className="p-2 text-right">{label}</th><th className="p-2 text-right">Trendyol</th><th className="p-2 text-right">Fark</th></>}
                  {tab === 'STOCK' && <><th className="p-2 text-right">{label}</th><th className="p-2 text-right">Trendyol</th></>}
                  {(tab === 'OPEN' || tab === 'OTHER') && <><th className="p-2 text-right">Fiyat</th><th className="p-2 text-right">Stok</th><th className="p-2">Not</th></>}
                </tr>
              </thead>
              <tbody>
                {tab === 'PRICE' && lists.PRICE.map((r) => (
                  <tr key={r.key} className="border-t border-line">
                    <td className="p-2">{check(r.key)}</td><td className="p-2">{r.name}</td><td className="p-2 text-slate-500">{r.stockCode}</td>
                    <td className="p-2 text-right">{money(r.platformPrice)}</td><td className="p-2 text-right font-semibold">{money(r.trendyolPrice)}</td>
                    <td className={`p-2 text-right ${r.trendyolPrice > r.platformPrice ? 'text-green-700' : 'text-red-700'}`}>{r.trendyolPrice > r.platformPrice ? '+' : ''}{money(r.trendyolPrice - r.platformPrice)}</td>
                  </tr>
                ))}
                {tab === 'STOCK' && lists.STOCK.map((r) => (
                  <tr key={r.key} className="border-t border-line">
                    <td className="p-2">{check(r.key)}</td><td className="p-2">{r.name}</td><td className="p-2 text-slate-500">{r.stockCode}</td>
                    <td className="p-2 text-right">{r.platformStock}</td><td className="p-2 text-right font-semibold">{r.active ? r.targetStock : 'Kapalı → 0'}</td>
                  </tr>
                ))}
                {tab === 'OPEN' && lists.OPEN.map((m) => (
                  <tr key={m.variantId} className="border-t border-line">
                    <td className="p-2">{check(String(m.variantId), m.sharedCode || !data.canOpen)}</td><td className="p-2">{m.name}</td><td className="p-2 text-slate-500">{m.modelCode ?? m.barcode}</td>
                    <td className="p-2 text-right">{money(m.price)}</td><td className="p-2 text-right">{m.stock}</td>
                    <td className="p-2 text-xs text-amber-800">{m.sharedCode ? 'Model kodu başka ürünle ortak, önce kodu değiştirin' : m.inCatalog ? "Pazaryerinde kaydı var, satış ilanı yok (onay bekliyor olabilir)" : m.sentAt ? `${new Date(m.sentAt).toLocaleDateString('tr-TR')} tarihinde gönderilmiş, ilanı görünmüyor` : ''}</td>
                  </tr>
                ))}
                {tab === 'OTHER' && data.unmatched.map((u) => (
                  <tr key={`${u.listingId}|${u.stockCode}`} className="border-t border-line">
                    <td className="p-2" /><td className="p-2">{u.listingId}</td><td className="p-2 text-slate-500">{u.stockCode}</td>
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
