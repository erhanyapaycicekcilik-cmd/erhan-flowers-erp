'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ClipboardList } from 'lucide-react';
import { api } from '@/lib/api';

type Summary = { newCount: number; urgentCount: number };

export const SUPPLY_CACHE_KEY = 'supply-request-summary';

/** Sadece OWNER: personelin yazdığı, henüz bakılmamış eksikler. */
export function SupplyRequestBanner() {
  const [s, setS] = useState<Summary | null>(null);

  useEffect(() => {
    try {
      const c = sessionStorage.getItem(SUPPLY_CACHE_KEY);
      if (c) {
        const { t, v } = JSON.parse(c);
        if (Date.now() - t < 2 * 60000) { setS(v); return; }
      }
    } catch { /* yok */ }
    api<Summary>('/supply-requests/summary')
      .then((v) => {
        setS(v);
        try { sessionStorage.setItem(SUPPLY_CACHE_KEY, JSON.stringify({ t: Date.now(), v })); } catch { /* yok */ }
      })
      .catch(() => null);
  }, []);

  if (!s?.newCount) return null;

  return (
    <div className={`mb-4 flex items-center gap-3 rounded-xl border px-4 py-3 text-sm ${s.urgentCount ? 'border-red-300 bg-red-50 text-red-800' : 'border-blue-300 bg-blue-50 text-blue-800'}`}>
      <ClipboardList size={18} className="shrink-0" />
      <span className="flex-1 font-medium">
        Personelden {s.newCount} yeni eksik / istek{s.urgentCount ? ` (${s.urgentCount} acil)` : ''}
      </span>
      <Link href="/eksikler" className="shrink-0 rounded-lg bg-white/80 px-3 py-1 text-xs font-semibold hover:bg-white">Görüntüle</Link>
    </div>
  );
}
