'use client';

import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { AdminShell } from '@/components/AdminShell';
import { api } from '@/lib/api';

type Platform = { platform: string; label: string; last: { at: string; total: number; open: number; error: string | null } | null; saved: number };
type Status = {
  job: { running: boolean; kind: string | null; steps: Record<string, string>; errors: string[]; finishedAt: string | null };
  closed: boolean;
  closedAt: string | null;
  platforms: Platform[];
  site: { removedAt: string | null; products: string[] };
};

const time = (v: string) => new Date(v).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export default function FloraClosePage() {
  const [data, setData] = useState<Status | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  async function load() {
    try {
      const s = await api<Status>('/flora-closure/status');
      setData(s);
      if (!s.job.running && timer.current) { clearInterval(timer.current); timer.current = null; }
      if (s.job.running && !timer.current) timer.current = setInterval(load, 3000);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Durum alınamadı.');
    }
  }
  useEffect(() => {
    load();
    return () => { if (timer.current) clearInterval(timer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function run(path: string, question?: string) {
    if (question && !window.confirm(question)) return;
    setBusy(true);
    setMessage('');
    try {
      await api(`/flora-closure/${path}`, { method: 'POST' });
      await load();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'İşlem başlatılamadı.');
    } finally {
      setBusy(false);
    }
  }

  const running = Boolean(data?.job.running);
  const disabled = busy || running || !data;
  const open = data?.platforms.reduce((t, p) => t + (p.last?.open ?? 0), 0) ?? 0;
  const unknown = data?.platforms.filter((p) => !p.last || p.last.error).map((p) => p.label) ?? [];

  return (
    <AdminShell title="Flora Mağazasını Kapat">
      <div className="max-w-4xl space-y-4 text-sm">
        <section className="rounded-lg border bg-white p-4">
          <h2 className="text-lg font-semibold">
            {!data ? 'Yükleniyor…' : !data.closed ? 'Flora satışta' : open > 0 ? `Flora kapatıldı, ${open} ilan hâlâ açık` : unknown.length ? `Flora kapatıldı, ${unknown.join(', ')} kontrol edilemedi` : 'Flora satışa kapalı'}
          </h2>
          <p className="mt-1 text-slate-600">
            İlanların stoğu 0 yapılır, ilanlar silinmez. Yeni Flora ürünü açılmaz. Sipariş, iade ve fatura takibi aynen sürer.
            Kapalıyken her sabah 06.10&apos;da yeniden kontrol edilir.
          </p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {data?.platforms.map((p) => (
              <div key={p.platform} className="rounded border p-3">
                <div className="font-medium">{p.label}</div>
                {running && data.job.steps[p.platform] ? (
                  <div className="mt-1 text-slate-600">{data.job.steps[p.platform]}</div>
                ) : !p.last ? (
                  <div className="mt-1 text-slate-500">Henüz bakılmadı</div>
                ) : p.last.error ? (
                  <div className="mt-1 break-words text-red-700">{p.last.error}</div>
                ) : (
                  <div className="mt-1"><b className="text-xl">{p.last.open}</b> ilan satışta <span className="text-slate-500">/ {p.last.total}</span></div>
                )}
                {p.last && <div className="mt-1 text-xs text-slate-500">{time(p.last.at)}</div>}
              </div>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button disabled={disabled} onClick={() => run('close', 'Flora Yapay Çiçek ilanları Trendyol, Hepsiburada, n11 ve Trendrum\'da satışa kapatılacak. Onaylıyor musunuz?')} className="rounded bg-red-700 px-4 py-2 font-medium text-white disabled:opacity-50">
              {data?.closed ? 'Açık kalanları kapat' : 'Dört mağazayı satışa kapat'}
            </button>
            <button disabled={disabled} onClick={() => run('check')} className="inline-flex items-center gap-2 rounded border px-4 py-2 disabled:opacity-50">
              <RefreshCw className={`h-4 w-4 ${running ? 'animate-spin' : ''}`} /> Kaç ilan açık, bak
            </button>
            {data?.closed && (
              <button disabled={disabled} onClick={() => run('reopen', 'Flora ilanları kapatmadan önceki stoklarıyla yeniden satışa açılacak. Onaylıyor musunuz?')} className="rounded border px-4 py-2 disabled:opacity-50">
                Kapatmayı geri al
              </button>
            )}
          </div>
          {message && <p className="mt-3 text-red-700">{message}</p>}
          {!!data?.job.errors.length && (
            <ul className="mt-3 list-disc space-y-1 break-words pl-5 text-red-700">
              {data.job.errors.map((e, i) => <li key={i}>{e}</li>)}
            </ul>
          )}
        </section>

        <section className="rounded-lg border bg-white p-4">
          <h2 className="text-lg font-semibold">erhanflowers.com</h2>
          {data?.site.removedAt ? (
            <p className="mt-1 text-slate-600">Flora ürünleri siteden kaldırıldı ({time(data.site.removedAt)}).</p>
          ) : (
            <p className="mt-1 text-slate-600">
              Sitede {data?.site.products.length ?? 0} Flora ürünü satılıyor. Erhan Flowers karşılıklarını açmadan kaldırırsanız bu ürünler sitede hiç kalmaz.
            </p>
          )}
          {!!data?.site.products.length && (
            <details className="mt-2">
              <summary className="cursor-pointer">Ürünleri göster</summary>
              <ul className="mt-2 list-disc pl-5 text-slate-600">{data.site.products.map((n, i) => <li key={i}>{n}</li>)}</ul>
            </details>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            {!!data?.site.products.length && (
              <button disabled={disabled || !data.closed} onClick={() => run('site/remove', `${data.site.products.length} Flora ürünü erhanflowers.com'dan kaldırılacak. Onaylıyor musunuz?`)} className="rounded border border-red-700 px-4 py-2 text-red-700 disabled:opacity-50">
                Flora ürünlerini siteden kaldır
              </button>
            )}
            {data?.site.removedAt && (
              <button disabled={disabled} onClick={() => run('site/restore')} className="rounded border px-4 py-2 disabled:opacity-50">Siteye geri koy</button>
            )}
          </div>
          {data && !data.closed && <p className="mt-2 text-xs text-slate-500">Önce dört mağazayı kapatın.</p>}
        </section>
      </div>
    </AdminShell>
  );
}
