'use client';

import { useEffect, useState } from 'react';
import { AdminShell } from '@/components/AdminShell';
import { SUPPLY_CACHE_KEY } from '@/components/SupplyRequestBanner';
import { api } from '@/lib/api';
import type { CurrentUser } from '@/types';

type Status = 'NEW' | 'ORDERED' | 'DONE' | 'REJECTED';
type Row = {
  id: number;
  text: string;
  urgent: boolean;
  status: Status;
  ownerNote: string | null;
  createdById: number | null;
  createdByName: string;
  createdAt: string;
};

const STATUS: Record<Status, { label: string; cls: string }> = {
  NEW: { label: 'Yeni', cls: 'bg-blue-100 text-blue-800' },
  ORDERED: { label: 'Sipariş verildi', cls: 'bg-amber-100 text-amber-800' },
  DONE: { label: 'Alındı', cls: 'bg-green-100 text-green-800' },
  REJECTED: { label: 'Gerek yok', cls: 'bg-slate-200 text-slate-700' },
};

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const dt = (v: string) => new Date(v).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export default function EksiklerPage() {
  return (
    <AdminShell title="Eksikler / İstek Listesi">
      <Eksikler />
    </AdminShell>
  );
}

function Eksikler() {
  const [me, setMe] = useState<CurrentUser | null>(null);
  const [open, setOpen] = useState<Row[]>([]);
  const [closed, setClosed] = useState<Row[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  const [text, setText] = useState('');
  const [urgent, setUrgent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function load() {
    const r = await api<{ open: Row[]; closed: Row[] }>('/supply-requests');
    setOpen(r.open);
    setClosed(r.closed);
    setLoaded(true);
  }

  useEffect(() => {
    api<CurrentUser>('/auth/me').then(setMe).catch(() => null);
    load().catch((e) => setMsg({ ok: false, text: errorText(e) }));
  }, []);

  /** Başarılıysa true: form sadece kayıt gerçekten gittiyse temizlenir */
  async function run(fn: () => Promise<unknown>, okText: string) {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg({ ok: true, text: okText });
      try { sessionStorage.removeItem(SUPPLY_CACHE_KEY); } catch { /* yok */ }
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
      setBusy(false);
      return false;
    }
    await load().catch((e) => setMsg({ ok: false, text: `Kaydedildi ama liste yenilenemedi: ${errorText(e)}` }));
    setBusy(false);
    return true;
  }

  async function send() {
    if (await run(() => api('/supply-requests', { method: 'POST', json: { text, urgent } }), 'İsteğiniz iletildi.')) {
      setText('');
      setUrgent(false);
    }
  }

  const setStatus = (r: Row, status: Status) =>
    run(() => api(`/supply-requests/${r.id}`, { method: 'PATCH', json: { status } }), `"${r.text}" → ${STATUS[status].label}`);

  function reply(r: Row) {
    const ownerNote = window.prompt('Personele cevap / not:', r.ownerNote ?? '');
    if (ownerNote !== null) run(() => api(`/supply-requests/${r.id}`, { method: 'PATCH', json: { ownerNote } }), 'Not kaydedildi.');
  }

  function remove(r: Row) {
    if (window.confirm(`"${r.text}" silinsin mi?`)) run(() => api(`/supply-requests/${r.id}`, { method: 'DELETE' }), 'İstek silindi.');
  }

  const isOwner = me?.role === 'OWNER';

  const renderRow = (r: Row) => {
    const isOpen = r.status === 'NEW' || r.status === 'ORDERED';
    const canDelete = isOwner || (r.status === 'NEW' && r.createdById === me?.id);
    return (
      <li key={r.id} className={`panel p-4 ${r.urgent && isOpen ? 'border-l-4 border-l-red-500' : ''}`}>
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <p className="break-words font-semibold text-ink">{r.text}</p>
            <p className="mt-1 text-xs text-slate-500">{r.createdByName} · {dt(r.createdAt)}</p>
            {r.ownerNote && <p className="mt-2 break-words rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-700">Cevap: {r.ownerNote}</p>}
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS[r.status].cls}`}>{STATUS[r.status].label}</span>
            {r.urgent && <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-700">Acil</span>}
          </div>
        </div>
        {(isOwner || canDelete) && (
          <div className="mt-3 flex flex-wrap gap-2">
            {isOwner && isOpen && (
              <>
                {r.status === 'NEW' && <button className="btn btn-secondary" disabled={busy} onClick={() => setStatus(r, 'ORDERED')}>Sipariş verildi</button>}
                <button className="btn btn-primary" disabled={busy} onClick={() => setStatus(r, 'DONE')}>Alındı</button>
                <button className="btn btn-secondary" disabled={busy} onClick={() => setStatus(r, 'REJECTED')}>Gerek yok</button>
              </>
            )}
            {isOwner && !isOpen && <button className="btn btn-secondary" disabled={busy} onClick={() => setStatus(r, 'NEW')}>Tekrar aç</button>}
            {isOwner && <button className="btn btn-secondary" disabled={busy} onClick={() => reply(r)}>Cevap yaz</button>}
            {canDelete && <button className="btn btn-danger" disabled={busy} onClick={() => remove(r)}>Sil</button>}
          </div>
        )}
      </li>
    );
  };

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <section className="panel space-y-3 p-4">
        <label className="block">
          <span className="label">Ne eksik? (her satıra bir ürün, adediyle)</span>
          <textarea
            className="field mt-1 min-h-28 py-2"
            rows={4}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={'Koli bandı 10 adet\nBeyaz çakıl 2 çuval'}
          />
        </label>
        <div className="flex items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-sm font-medium text-red-700">
            <input type="checkbox" className="h-5 w-5" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} />
            Acil
          </label>
          <button className="btn btn-primary" disabled={busy || !text.trim()} onClick={send}>Gönder</button>
        </div>
      </section>

      {msg && (
        <div role="status" className={`rounded-lg px-4 py-3 text-sm ${msg.ok ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-800'}`}>{msg.text}</div>
      )}

      <section>
        <h2 className="mb-2 text-sm font-bold text-ink">Bekleyen eksikler ({open.length})</h2>
        {loaded && !open.length && <p className="panel p-4 text-sm text-slate-500">Bekleyen eksik yok.</p>}
        <ul className="space-y-3">{open.map(renderRow)}</ul>
      </section>

      {closed.length > 0 && (
        <section>
          <button className="text-sm font-semibold text-slate-600 underline" onClick={() => setShowClosed(!showClosed)}>
            {showClosed ? 'Tamamlananları gizle' : `Tamamlananları göster (${closed.length})`}
          </button>
          {showClosed && <ul className="mt-3 space-y-3">{closed.map(renderRow)}</ul>}
        </section>
      )}
    </div>
  );
}
