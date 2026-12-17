'use client';

import { useState } from 'react';
import { Check, Search } from 'lucide-react';
import { api } from '@/lib/api';

// Platform kategori numarasını bilmeden bulmak: "paravan" yazılır, Trendyol / Hepsiburada / N11'in kendi
// kategori listesinden eşleşenler gelir, "Bunu kullan" seçilen ERP kategorisine kaydeder.
type Item = { id: number; name: string; path: string };
const PLATFORMS = [
  { key: 'TRENDYOL', label: 'Trendyol', field: 'trendyolCategoryId' },
  { key: 'HEPSIBURADA', label: 'Hepsiburada', field: 'hepsiburadaCategoryId' },
  { key: 'N11', label: 'N11', field: 'n11CategoryId' },
] as const;

export function PlatformCategoryFinder({ categoryId, categoryName, current, defaultQuery = '', onSaved }: {
  categoryId: number;
  categoryName: string;
  current: { trendyolCategoryId?: number | null; hepsiburadaCategoryId?: number | null; n11CategoryId?: number | null };
  defaultQuery?: string;
  onSaved: () => void;
}) {
  const [q, setQ] = useState(defaultQuery);
  const [results, setResults] = useState<Record<string, Item[] | string>>({});
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState('');

  async function search() {
    if (q.trim().length < 2) return;
    setBusy(true);
    setSaved('');
    const out: Record<string, Item[] | string> = {};
    await Promise.all(PLATFORMS.map(async (p) => {
      try {
        const r = await api<{ items: Item[] }>(`/integrations/platform-categories/search?platform=${p.key}&q=${encodeURIComponent(q.trim())}`);
        out[p.key] = r.items;
      } catch (e) {
        out[p.key] = (e as Error).message;
      }
    }));
    setResults(out);
    setBusy(false);
  }

  async function use(field: string, label: string, item: Item) {
    await api(`/categories/${categoryId}`, { method: 'PATCH', json: { [field]: item.id } });
    setSaved(`${label}: ${item.path} (${item.id}) → "${categoryName}" kategorisine kaydedildi`);
    onSaved();
  }

  return (
    <div className="mt-2 rounded border border-sky-200 bg-sky-50 p-3 text-sm">
      <div className="mb-2 font-semibold">Kategori numarasını bul — &quot;{categoryName}&quot;</div>
      <div className="flex gap-2">
        <input className="field flex-1" value={q} placeholder="ör. paravan" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void search(); }} />
        <button type="button" className="btn btn-secondary" onClick={search} disabled={busy}><Search size={15} /> {busy ? 'Aranıyor…' : 'Ara'}</button>
      </div>
      {saved && <div className="mt-2 text-emerald-700">✓ {saved}</div>}
      {Object.keys(results).length > 0 && (
        <div className="mt-3 grid gap-3 md:grid-cols-3">
          {PLATFORMS.map((p) => {
            const r = results[p.key];
            const now = current[p.field];
            return (
              <div key={p.key} className="rounded border bg-white p-2">
                <div className="mb-1 font-semibold">{p.label} <span className="text-xs font-normal text-slate-500">şu an: {now ?? 'YOK'}</span></div>
                {typeof r === 'string' ? <div className="text-xs text-red-700">{r}</div>
                  : !r?.length ? <div className="text-xs text-slate-500">Bulunamadı — başka kelime deneyin (ör. &quot;seperatör&quot;, &quot;bölme&quot;)</div>
                  : (
                    <ul className="max-h-64 space-y-1 overflow-y-auto">
                      {r.map((item) => (
                        <li key={item.id} className={`flex items-start gap-2 rounded p-1 text-xs ${now === item.id ? 'bg-emerald-50' : 'hover:bg-slate-50'}`}>
                          <div className="flex-1"><div className="font-medium">{item.name} <span className="text-slate-400">#{item.id}</span></div><div className="text-slate-500">{item.path}</div></div>
                          {now === item.id ? <Check size={14} className="text-emerald-600" />
                            : <button type="button" className="shrink-0 rounded bg-emerald-600 px-2 py-0.5 text-white" onClick={() => use(p.field, p.label, item)}>Bunu kullan</button>}
                        </li>
                      ))}
                    </ul>
                  )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
