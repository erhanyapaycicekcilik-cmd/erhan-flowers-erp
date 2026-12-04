'use client';

import { useEffect, useRef, useState } from 'react';
import { ImageOff, Search, X } from 'lucide-react';
import { api, apiFileUrl } from '@/lib/api';

// Ürün adıyla (veya kodla) arayıp listeden seçme. Seçince model kodu (yoksa barkod) onChange'e gider —
// kullanıcı kod yazmak zorunda kalmaz.
export type PickedProduct = { variantId: number; productName: string; modelCode: string; barcode: string; storeCode?: string; images?: string[] };

const img = (p?: string) => (!p ? '' : /^https?:\/\//i.test(p) ? p : apiFileUrl(p));

export function ProductPicker({ value, onChange, placeholder = 'Ürün adıyla arayın (ör. bambu paravan)' }: {
  value: string;
  onChange: (code: string, product: PickedProduct | null) => void;
  placeholder?: string;
}) {
  const [picked, setPicked] = useState<PickedProduct | null>(null);
  const [term, setTerm] = useState('');
  const [items, setItems] = useState<PickedProduct[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const q = term.trim();
    if (q.length < 2) { setItems([]); return; }
    const t = setTimeout(() => {
      setLoading(true);
      api<PickedProduct[]>(`/product-center/entries?search=${encodeURIComponent(q)}`)
        .then((list) => setItems(list.slice(0, 30)))
        .catch(() => setItems([]))
        .finally(() => setLoading(false));
    }, 300);
    return () => clearTimeout(t);
  }, [term]);

  useEffect(() => {
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  function choose(p: PickedProduct) {
    setPicked(p);
    setOpen(false);
    setTerm('');
    onChange(p.modelCode || p.barcode, p);
  }

  if (value && (picked || value)) {
    return (
      <div className="mt-1 flex items-center gap-2 rounded border border-emerald-300 bg-emerald-50 px-2 py-1.5 text-sm">
        {picked?.images?.[0] ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={img(picked.images[0])} alt="" className="h-9 w-9 rounded object-cover" />
        ) : null}
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{picked?.productName ?? 'Seçili ürün'}</div>
          <div className="text-xs text-slate-600">
            Model kodu <b>{picked?.modelCode || value}</b>{picked?.barcode ? <> · Barkod <b>{picked.barcode}</b></> : null}
            {picked?.storeCode === 'FLORA' ? ' · Flora' : ''}
          </div>
        </div>
        <button type="button" title="Başka ürün seç" className="text-slate-500 hover:text-red-600" onClick={() => { setPicked(null); onChange('', null); }}>
          <X size={16} />
        </button>
      </div>
    );
  }

  return (
    <div ref={box} className="relative mt-1">
      <div className="relative">
        <Search size={15} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" />
        <input className="field !pl-7" value={term} placeholder={placeholder} onFocus={() => setOpen(true)} onChange={(e) => { setTerm(e.target.value); setOpen(true); }} />
      </div>
      {open && term.trim().length >= 2 && (
        <div className="absolute z-30 mt-1 max-h-80 w-full overflow-y-auto rounded border border-line bg-white shadow-lg">
          {loading && <div className="p-2 text-xs text-slate-500">Aranıyor…</div>}
          {!loading && !items.length && <div className="p-2 text-xs text-slate-500">Ürün bulunamadı.</div>}
          {items.map((p) => (
            <button key={p.variantId} type="button" className="flex w-full items-center gap-2 border-b p-2 text-left text-sm hover:bg-emerald-50" onClick={() => choose(p)}>
              {p.images?.[0] ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={img(p.images[0])} alt="" className="h-9 w-9 shrink-0 rounded object-cover" />
              ) : (
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded bg-slate-100"><ImageOff size={14} className="text-slate-400" /></div>
              )}
              <div className="min-w-0">
                <div className="truncate font-medium">{p.productName}</div>
                <div className="text-xs text-slate-500">{p.modelCode || '—'} · {p.barcode}{p.storeCode === 'FLORA' ? ' · Flora' : ''}</div>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
