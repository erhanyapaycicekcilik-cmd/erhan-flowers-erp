'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Package, Clock, ExternalLink, Video, Printer, ChevronDown, ChevronUp, Phone, MapPin, CheckCircle } from 'lucide-react';
import { AdminShell } from '@/components/AdminShell';
import { api, apiFileUrl, apiBaseUrl, getStoredToken } from '@/lib/api';

type OrderItem = {
  id?: number;
  barcode?: string | null;
  modelCode?: string | null;
  productName?: string | null;
  variationText?: string | null;
  quantity?: number | string | null;
  imagePath?: string | null;
  color?: string | null;
  trendyolUrl?: string | null;
};

type OrderRow = {
  id: number;
  saleNumber: string;
  platform: string;
  status: string;
  customerName: string;
  phone?: string | null;
  city?: string | null;
  district?: string | null;
  fullAddress?: string | null;
  quantity?: number | string | null;
  orderDate?: string | null;
  deliveryDueAt?: string | null;
  cargoProvider?: string | null;
  cargoTrackingNumber?: string | null;
  companyCode?: string | null;
  companyName?: string | null;
  staffNote?: string | null;
  internalNote?: string | null;
  items: OrderItem[];
};

const PLATFORMS = [
  { key: 'all', label: 'Tümü', printKey: 'all' },
  { key: 'TRENDYOL', label: 'Trendyol', printKey: 'TRENDYOL' },
  { key: 'FLORA_TRENDYOL', label: '🌸 Flora Trendyol', printKey: 'FLORA_TRENDYOL' },
  { key: 'N11', label: 'N11', printKey: 'N11' },
  { key: 'HEPSIBURADA', label: 'Hepsiburada', printKey: 'HEPSIBURADA' },
  { key: 'WEB_PHONE', label: '🌐📞 Web & Telefon', printKey: 'WEB_PHONE' },
  { key: 'WEBSITE', label: '🌐 Web Sitesi', printKey: 'WEBSITE' },
  { key: 'WHATSAPP', label: '💬 WhatsApp', printKey: 'WHATSAPP' },
  { key: 'PHONE', label: '📞 Telefon', printKey: 'PHONE' },
  { key: 'STORE', label: '🏪 Dükkan', printKey: 'STORE' },
  { key: 'INSTAGRAM', label: '📷 Instagram', printKey: 'INSTAGRAM' },
];

const RETAIL_CHANNELS = ['STORE', 'PHONE', 'WHATSAPP', 'INSTAGRAM', 'OTHER'];

function matchesPlatform(order: OrderRow, platformKey: string): boolean {
  if (platformKey === 'all') return true;
  if (platformKey === 'FLORA_TRENDYOL') return order.platform === 'TRENDYOL' && order.companyCode === 'FLORA';
  if (platformKey === 'TRENDYOL') return order.platform === 'TRENDYOL' && order.companyCode !== 'FLORA';
  if (platformKey === 'WEB_PHONE') return ['WEBSITE', 'PHONE', 'WHATSAPP', 'INSTAGRAM'].includes(order.platform ?? '');
  return order.platform === platformKey;
}

// Platform kargoya verdi (Trendyol Shipped, HB paketlendi/kargoda, N11 Shipped, web SHIPPED)
const SHIPPED_STATUSES = ['OUT_FOR_DELIVERY', 'SHIPPED'];

const STATUS_TABS = [
  { key: 'all', label: 'Tümü', statuses: [] },
  { key: 'new', label: 'Yeni', statuses: ['CONFIRMED'] },
  { key: 'preparing', label: 'İşleme Alınan', statuses: ['PREPARING', 'IN_PRODUCTION'] },
  { key: 'shipped', label: 'Kargoya Verildi', statuses: SHIPPED_STATUSES },
];

const CATEGORIES = [
  { key: 'all', label: 'Tüm Kategoriler' },
  { key: 'agac', label: 'Ağaç' },
  { key: 'bambu', label: 'Bambu' },
  { key: 'saksi', label: 'Saksı' },
];

const AGAC_KEYWORDS = ['ağaç', 'agac', 'ficus', 'palm', 'benjamın', 'benjamin', 'areka', 'dracaena', 'schefflera', 'kauçuk'];
const BAMBU_KEYWORDS = ['bambu', 'bamboo'];
const SAKSI_KEYWORDS = ['saksı', 'saksi', 'pot', 'saksısı'];

function matchCategory(order: OrderRow, cat: string): boolean {
  if (cat === 'all') return true;
  const text = [
    ...order.items.map((i) => i.productName ?? ''),
    ...order.items.map((i) => i.modelCode ?? ''),
  ].join(' ').toLowerCase();
  if (cat === 'agac') return AGAC_KEYWORDS.some((k) => text.includes(k));
  if (cat === 'bambu') return BAMBU_KEYWORDS.some((k) => text.includes(k));
  if (cat === 'saksi') return SAKSI_KEYWORDS.some((k) => text.includes(k));
  return false;
}

function date(s?: string | null) {
  if (!s) return '-';
  return new Date(s).toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit', year: '2-digit' });
}

function remainingDays(due?: string | null, status?: string) {
  if (!due || status === 'Teslim Edildi' || status === 'İptal Edildi') return null;
  const diff = Math.ceil((new Date(due).getTime() - Date.now()) / 86400000);
  return diff;
}

function useCountdown(due?: string | null, status?: string) {
  const [tick, setTick] = useState(0);
  const ref = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (!due || status === 'Teslim Edildi' || status === 'İptal Edildi') return;
    ref.current = setInterval(() => setTick((t) => t + 1), 1000);
    return () => { if (ref.current) clearInterval(ref.current); };
  }, [due, status]);

  if (!due || status === 'Teslim Edildi' || status === 'İptal Edildi') return null;

  const diffMs = new Date(due).getTime() - Date.now();
  const isLate = diffMs < 0;
  const abs = Math.abs(diffMs);
  const totalSecs = Math.floor(abs / 1000);
  const days = Math.floor(totalSecs / 86400);
  const hours = Math.floor((totalSecs % 86400) / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  const secs = totalSecs % 60;

  const pad = (n: number) => String(n).padStart(2, '0');

  if (days > 0) {
    return { text: `${isLate ? '+' : ''}${days}g ${pad(hours)}s ${pad(mins)}d`, isLate, isUrgent: !isLate && days <= 1 };
  }
  return { text: `${isLate ? '+' : ''}${pad(hours)}:${pad(mins)}:${pad(secs)}`, isLate, isUrgent: !isLate };
}

// ──────────────────────────────────────────────────────
// Saat 16:00 sesli uyarı hook'u
// ──────────────────────────────────────────────────────
function useUrgentAlarm(orders: OrderRow[]) {
  const firedRef = useRef<string | null>(null);

  useEffect(() => {
    const check = () => {
      const now = new Date();
      const h = now.getHours();
      const m = now.getMinutes();
      const todayKey = now.toDateString();

      // Sadece 16:00 - 16:04 arası tetikle, günde bir kez
      if (h !== 16 || m > 4) return;
      if (firedRef.current === todayKey) return;

      const tomorrow12 = new Date(now);
      tomorrow12.setDate(tomorrow12.getDate() + 1);
      tomorrow12.setHours(12, 0, 0, 0);

      const urgent = orders.filter((o) => {
        if (o.status === 'READY' || o.status === 'COMPLETED' || o.status === 'CANCELLED') return false;
        if (!o.deliveryDueAt) return false;
        return new Date(o.deliveryDueAt).getTime() <= tomorrow12.getTime();
      });

      if (urgent.length === 0) return;
      firedRef.current = todayKey;

      // Ses çal
      try {
        const ctx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
        const beep = (freq: number, start: number, dur: number) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.connect(gain); gain.connect(ctx.destination);
          osc.frequency.value = freq;
          gain.gain.setValueAtTime(0.4, ctx.currentTime + start);
          gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + start + dur);
          osc.start(ctx.currentTime + start);
          osc.stop(ctx.currentTime + start + dur + 0.05);
        };
        beep(880, 0, 0.2); beep(880, 0.25, 0.2); beep(1100, 0.5, 0.4);
      } catch { /* ses desteklenmiyorsa geç */ }

      // Browser bildirimi (izin varsa)
      const msg = `⚠️ ${urgent.length} sipariş bugün veya yarın 12:00'a kadar çıkmalı!`;
      if ('Notification' in window && Notification.permission === 'granted') {
        new Notification('🌸 Erhan Flowers — Acil Sipariş', { body: msg, icon: '/icon-192.png' });
      } else if ('Notification' in window && Notification.permission !== 'denied') {
        void Notification.requestPermission().then((p) => {
          if (p === 'granted') new Notification('🌸 Erhan Flowers — Acil Sipariş', { body: msg, icon: '/icon-192.png' });
        });
      }
    };

    const interval = setInterval(check, 30_000); // 30 saniyede bir kontrol
    check(); // sayfa açılışında da çalıştır
    return () => clearInterval(interval);
  }, [orders]);
}

export default function StaffOrdersPage() {
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [shippedOrders, setShippedOrders] = useState<OrderRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState('');
  const [imageDiag, setImageDiag] = useState('');
  const [platform, setPlatform] = useState('all');
  const [statusTab, setStatusTab] = useState('all');
  const [category, setCategory] = useState('all');
  const [search, setSearch] = useState('');
  const [toastMsg, setToastMsg] = useState('');
  const [loadErrors, setLoadErrors] = useState<string[]>([]);
  const readySectionRef = useRef<HTMLDivElement>(null);

  // Tüm platformlardan (Trendyol Erhan/Flora, Hepsiburada, n11…) siparişleri hemen çek
  async function syncAll() {
    setSyncing(true);
    setSyncMsg('');
    try {
      const result = await api<{ results: Array<{ label: string; ok: boolean; imported: number; message?: string }>; message?: string; imageDiag?: string | null }>('/integrations/orders/sync-all', { method: 'POST' });
      const rows = result.results ?? [];
      const imported = rows.reduce((sum, r) => sum + (r.imported || 0), 0);
      const failed = rows.filter((r) => !r.ok).map((r) => `${r.label}${r.message ? ` (${r.message.slice(0, 80)})` : ''}`);
      setSyncMsg(result.message ?? `Tamamlandı: ${imported} yeni sipariş${failed.length ? ` · hata: ${failed.join(', ')}` : ''}`);
      setImageDiag(result.imageDiag ?? '');
      await load();
    } catch {
      setSyncMsg('Senkronizasyon başarısız, tekrar deneyin');
    } finally {
      setSyncing(false);
    }
  }

  function handleStatusChange(id: number, status: string) {
    if (status === 'DELIVERED' || status === 'COMPLETED' || status === 'CANCELLED') {
      setOrders(prev => prev.filter(o => o.id !== id));
      setToastMsg('📦 Sipariş kargoya verildi, listeden kaldırıldı.');
      setTimeout(() => setToastMsg(''), 4000);
      return;
    }
    setOrders(prev => prev.map(o => o.id === id ? { ...o, status } : o));
    if (status === 'READY') {
      setToastMsg('✅ Sipariş hazır — Kargo Bekleniyor bölümüne taşındı.');
      setTimeout(() => setToastMsg(''), 4000);
      setTimeout(() => readySectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 150);
    }
  }

  const knownIdsRef = useRef<Set<string> | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const since = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
      const errs: string[] = [];
      const safe = <T,>(label: string, p: Promise<T>, fallback: T): Promise<T> =>
        p.catch((e: unknown) => {
          errs.push(`${label}: ${e instanceof Error ? e.message : 'bağlantı hatası'}`);
          return fallback;
        });
      const [erpOrders, webOrders, retailOrders, shippedErp, shippedWeb] = await Promise.all([
        safe('Pazaryeri siparişleri', api<OrderRow[]>('/integrations/orders?limit=200&status=CONFIRMED,PREPARING,IN_PRODUCTION,READY'), [] as OrderRow[]),
        safe('Web siparişleri', api<OrderRow[]>('/integrations/web-orders?limit=200&status=CONFIRMED,PREPARING,READY'), [] as OrderRow[]),
        safe('Dükkan siparişleri', api<OrderRow[]>('/integrations/retail-orders?limit=200&status=PAYMENT_PENDING,CONFIRMED,PREPARING,IN_PRODUCTION,READY'), [] as OrderRow[]),
        // Kargoda: son 10 günün kargoya verilmiş (henüz teslim edilmemiş) siparişleri
        safe('Kargodaki pazaryeri', api<OrderRow[]>(`/integrations/orders?pageSize=300&status=OUT_FOR_DELIVERY&startDate=${since}`), [] as OrderRow[]),
        safe('Kargodaki web', api<OrderRow[]>(`/integrations/web-orders?pageSize=100&status=SHIPPED&startDate=${since}`), [] as OrderRow[]),
      ]);
      setLoadErrors(errs);
      setShippedOrders([
        ...(Array.isArray(shippedErp) ? shippedErp : []),
        ...(Array.isArray(shippedWeb) ? shippedWeb : []),
      ]);
      const combined = [
        ...(Array.isArray(erpOrders) ? erpOrders : []),
        ...(Array.isArray(webOrders) ? webOrders : []),
        ...(Array.isArray(retailOrders) ? retailOrders : []),
      ];
      // Yeni gelen siparişleri bildir (ilk yüklemede değil)
      const ids = new Set(combined.map((o) => `${o.platform}-${o.id}`));
      if (knownIdsRef.current) {
        const fresh = combined.filter((o) => !knownIdsRef.current!.has(`${o.platform}-${o.id}`));
        if (fresh.length) {
          setToastMsg(`🆕 ${fresh.length} yeni sipariş geldi`);
          setTimeout(() => setToastMsg(''), 6000);
        }
      }
      knownIdsRef.current = ids;
      setOrders(combined);
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  // Ekran açıkken 1 dakikada bir ve sekmeye dönünce sessizce yenile — yeni siparişler kendiliğinden düşsün
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load(true); }, 60_000);
    const onVisible = () => { if (document.visibilityState === 'visible') void load(true); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVisible); };
  }, [load]);

  const activeOrders = orders.filter((o) => o.status !== 'READY' && !SHIPPED_STATUSES.includes(o.status));
  const readyOrders = orders.filter((o) => o.status === 'READY');
  const showingShipped = statusTab === 'shipped';
  // Kargoda sekmesinde liste kargodaki siparişlerden, diğerlerinde aktif siparişlerden gelir
  const baseOrders = showingShipped ? shippedOrders : activeOrders;

  // Arama varsa tüm siparişlerde (aktif + hazır + kargoda) arama yap; platform/durum/kategori filtresi uygulanmaz
  const matchesSearch = (o: OrderRow) => {
    if (!search) return true;
    const q = search.toLowerCase();
    return [o.saleNumber, o.customerName, o.phone ?? '', ...o.items.map((i) => i.productName ?? '')].join(' ').toLowerCase().includes(q);
  };

  const allSearchResults = search
    ? [...orders, ...shippedOrders].filter((o, i, arr) => arr.findIndex(x => x.id === o.id) === i).filter(matchesSearch)
    : [];

  const filtered = search ? [] : baseOrders.filter((o) => {
    if (!matchesPlatform(o, platform)) return false;
    if (statusTab !== 'all' && !showingShipped) {
      const tab = STATUS_TABS.find(t => t.key === statusTab);
      if (tab && tab.statuses.length > 0 && !tab.statuses.includes(o.status)) return false;
    }
    if (!matchCategory(o, category)) return false;
    return true;
  });

  const filteredReady = search ? [] : readyOrders.filter((o) => {
    if (!matchesPlatform(o, platform)) return false;
    if (!matchCategory(o, category)) return false;
    return true;
  });

  // Durum sekmesi sayaçları (sadece aktif siparişler)
  const statusCounts = STATUS_TABS.reduce<Record<string, number>>((acc, tab) => {
    if (tab.key === 'all') { acc[tab.key] = activeOrders.length; return acc; }
    if (tab.key === 'shipped') { acc[tab.key] = shippedOrders.length; return acc; }
    acc[tab.key] = activeOrders.filter(o => tab.statuses.includes(o.status)).length;
    return acc;
  }, {});

  // Bugün veya yarın 12:00'a kadar çıkması gereken siparişler
  const tomorrow12 = new Date();
  tomorrow12.setDate(tomorrow12.getDate() + 1);
  tomorrow12.setHours(12, 0, 0, 0);
  const urgentToday = activeOrders.filter((o) => {
    if (!o.deliveryDueAt) return false;
    return new Date(o.deliveryDueAt).getTime() <= tomorrow12.getTime();
  });

  useUrgentAlarm(orders);

  return (
    <AdminShell title="Personel Siparişler">
      <div className="p-4 space-y-4 max-w-7xl mx-auto pb-20">
        {/* Header */}
        <div className="flex items-center justify-between flex-wrap gap-2">
          <h1 className="text-xl font-bold">Siparişler</h1>
          {imageDiag && (
            <div className="w-full order-last rounded-lg border border-slate-200 bg-slate-50 p-2 text-xs text-slate-600 break-words">
              <b>Hepsiburada görsel kontrolü:</b> {imageDiag}
            </div>
          )}
          <div className="flex gap-2 items-center flex-wrap">
            {syncMsg && <span className={`text-xs font-semibold w-full ${syncMsg.includes('hata') ? 'text-amber-700' : 'text-emerald-600'}`}>{syncMsg}</span>}
            <button onClick={() => void load()} disabled={loading} className="btn btn-secondary text-sm">
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Yenile
            </button>
            <button onClick={() => void syncAll()} disabled={syncing} className="btn btn-primary text-sm" title="Tüm platformlardan yeni siparişleri hemen çek">
              <RefreshCw size={14} className={syncing ? 'animate-spin' : ''} /> {syncing ? 'Senkronize ediliyor...' : 'Senkronize Et'}
            </button>
            <a href="/sabah-ciktisi" className="btn btn-primary text-sm">
              <Printer size={15} /> Sabah Çıktısı (A5)
            </a>
          </div>
        </div>

        {/* Çıktı butonları */}
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
          <div className="text-xs font-bold text-slate-500 uppercase tracking-wide">Çıktı Al{platform !== 'all' ? ` — ${PLATFORMS.find(p => p.key === platform)?.label}` : ''}</div>
          <div className="flex gap-2 flex-wrap">
            <button onClick={() => window.open(`/staff/print?cat=agac&platform=${platform}`, '_blank')} className="btn btn-secondary text-sm">
              <Printer size={14} /> 🌳 Ağaç
            </button>
            <button onClick={() => window.open(`/staff/print?cat=saksi&platform=${platform}`, '_blank')} className="btn btn-secondary text-sm">
              <Printer size={14} /> 🪴 Saksı
            </button>
            <button onClick={() => window.open(`/staff/print?cat=bambu&platform=${platform}`, '_blank')} className="btn btn-secondary text-sm">
              <Printer size={14} /> 🎋 Bambu
            </button>
            <button onClick={() => window.open(`/staff/print?cat=seperator&platform=${platform}`, '_blank')} className="btn btn-secondary text-sm">
              <Printer size={14} /> 🪨 Seperatör
            </button>
            <button onClick={() => window.open(`/staff/print?cat=all&platform=${platform}`, '_blank')} className="btn btn-secondary text-sm">
              <Printer size={14} /> Tümü
            </button>
          </div>
        </div>

        {/* Video yükleme başarı toast */}
        {toastMsg && (
          <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[60] bg-emerald-600 text-white text-sm font-semibold px-5 py-3 rounded-2xl shadow-2xl flex items-center gap-2 animate-bounce">
            {toastMsg}
          </div>
        )}

        {/* Yükleme hataları */}
        {loadErrors.length > 0 && (
          <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 flex items-start gap-2 text-xs text-red-700">
            <span className="mt-0.5">⚠️</span>
            <div className="flex-1">
              <span className="font-semibold">Bazı veriler yüklenemedi:</span>
              <ul className="mt-0.5 space-y-0.5">
                {loadErrors.map((e, i) => <li key={i}>{e}</li>)}
              </ul>
            </div>
            <button onClick={() => setLoadErrors([])} className="text-red-400 hover:text-red-600 font-bold text-base leading-none">×</button>
          </div>
        )}

        {/* Bugün/Yarın acil uyarı — kompakt */}
        {urgentToday.length > 0 && (
          <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 flex items-center gap-2 text-xs text-red-700 font-semibold">
            <span>🚨</span>
            <span>{urgentToday.length} sipariş bugün/yarın çıkmalı — kartlarda &quot;ACİL&quot; yazıyor</span>
          </div>
        )}

        {/* Durum sekmeleri */}
        <div className="flex gap-1 flex-wrap border-b border-line pb-3">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.key}
              onClick={() => setStatusTab(tab.key)}
              className={`px-4 py-2 rounded-lg text-sm font-bold transition flex items-center gap-1.5 ${
                statusTab === tab.key ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {tab.label}
              {statusCounts[tab.key] > 0 && (
                <span className={`text-xs font-black px-1.5 py-0.5 rounded-full ${statusTab === tab.key ? 'bg-white/20' : 'bg-slate-200 text-slate-700'}`}>
                  {statusCounts[tab.key]}
                </span>
              )}
            </button>
          ))}
        </div>

        {/* Platform kartları */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {PLATFORMS.map((p) => {
            const count = p.key === 'all'
              ? baseOrders.length
              : baseOrders.filter(o => matchesPlatform(o, p.key)).length;
            if (p.key !== 'all' && count === 0) return null;
            const isActive = platform === p.key;
            return (
              <button
                key={p.key}
                onClick={() => setPlatform(p.key)}
                className={`flex items-center justify-between px-4 py-3 rounded-xl border-2 font-bold text-left transition ${
                  isActive
                    ? 'border-indigo-500 bg-indigo-50 text-indigo-800'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-indigo-300 hover:bg-indigo-50'
                }`}
              >
                <span className="text-sm">{p.label}</span>
                <span className={`text-lg font-black ml-2 ${isActive ? 'text-indigo-600' : 'text-slate-500'}`}>{count}</span>
              </button>
            );
          })}
        </div>

        {/* Kategori + Arama */}
        <div className="flex gap-2 flex-wrap items-center">
          {CATEGORIES.map((c) => (
            <button
              key={c.key}
              onClick={() => setCategory(c.key)}
              className={`px-3 py-1.5 rounded-lg text-sm font-semibold transition ${
                category === c.key ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {c.label}
            </button>
          ))}
          <input
            className="field min-w-0 flex-1 max-w-xs"
            placeholder="Müşteri adı, sipariş no, ürün..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        {/* İstatistik */}
        <div className="text-sm text-slate-500">
          {search ? `${allSearchResults.length} sipariş bulundu` : `${filtered.length} ${showingShipped ? 'kargoya verilmiş' : 'aktif'} sipariş gösteriliyor`}
        </div>

        {/* Arama sonuçları — tüm siparişlerde */}
        {search && (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {allSearchResults.map((order) => (
              <OrderCard key={`${order.platform}-${order.id}`} order={order} onStatusChange={handleStatusChange} category="all" shippedSection={SHIPPED_STATUSES.includes(order.status)} />
            ))}
            {!allSearchResults.length && (
              <div className="col-span-full text-center text-slate-400 py-12">Sipariş bulunamadı</div>
            )}
          </div>
        )}

        {/* Aktif sipariş kartları */}
        {!search && loading ? (
          <div className="text-center text-slate-400 py-12">Yükleniyor...</div>
        ) : !search && (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {filtered.map((order) => (
              <OrderCard key={`${order.platform}-${order.id}`} order={order} onStatusChange={handleStatusChange} category={category} shippedSection={showingShipped} />
            ))}
            {!filtered.length && (
              <div className="col-span-full text-center text-slate-400 py-12">Sipariş bulunamadı</div>
            )}
          </div>
        )}

        {/* Hazır — Kargo Bekleniyor */}
        {!search && !showingShipped && (filteredReady.length > 0 || readyOrders.length > 0) && (
          <section ref={readySectionRef} className="mt-6">
            <div className="flex items-center gap-3 mb-3">
              <div className="h-1 flex-1 bg-emerald-200 rounded-full" />
              <h2 className="text-base font-bold text-emerald-700 flex items-center gap-2">
                <CheckCircle size={18} className="text-emerald-600" />
                Hazır — Kargo Bekleniyor
                <span className="bg-emerald-100 text-emerald-800 text-xs font-black px-2 py-0.5 rounded-full">{filteredReady.length}</span>
              </h2>
              <div className="h-1 flex-1 bg-emerald-200 rounded-full" />
            </div>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {filteredReady.map((order) => (
                <OrderCard key={order.id} order={order} onStatusChange={handleStatusChange} readySection category={category} />
              ))}
            </div>
          </section>
        )}
      </div>

      {/* Sticky alt özet bar — mobilde sabit kalır */}
      <div className="fixed bottom-0 left-0 right-0 z-50 bg-white/95 backdrop-blur border-t border-slate-200 px-4 py-2 flex items-center justify-around shadow-lg safe-area-inset-bottom">
        <div className="flex flex-col items-center">
          <span className="text-lg font-black text-blue-600">{statusCounts['new'] ?? 0}</span>
          <span className="text-[10px] text-slate-500 font-semibold">Yeni</span>
        </div>
        <div className="w-px h-8 bg-slate-200" />
        <div className="flex flex-col items-center">
          <span className="text-lg font-black text-amber-600">{statusCounts['preparing'] ?? 0}</span>
          <span className="text-[10px] text-slate-500 font-semibold">İşlemde</span>
        </div>
        <div className="w-px h-8 bg-slate-200" />
        <div className="flex flex-col items-center">
          <span className="text-lg font-black text-emerald-600">{readyOrders.length}</span>
          <span className="text-[10px] text-slate-500 font-semibold">Hazır</span>
        </div>
        <div className="w-px h-8 bg-slate-200" />
        <button onClick={() => setStatusTab('shipped')} className="flex flex-col items-center">
          <span className="text-lg font-black text-violet-600">{shippedOrders.length}</span>
          <span className="text-[10px] text-slate-500 font-semibold">Kargoya Verildi</span>
        </button>
        <div className="w-px h-8 bg-slate-200" />
        <button onClick={() => void load()} className="flex flex-col items-center text-slate-500 active:text-indigo-600">
          <RefreshCw size={18} className={loading ? 'animate-spin' : ''} />
          <span className="text-[10px] font-semibold">Yenile</span>
        </button>
      </div>
    </AdminShell>
  );
}

function staffStatusLabel(status: string) {
  return ({ PAYMENT_PENDING: 'Ödeme Bekliyor', CONFIRMED: 'Yeni', PREPARING: 'İşleme Alındı', IN_PRODUCTION: 'İşleme Alındı', READY: 'Hazır', OUT_FOR_DELIVERY: '🚚 Kargoya Verildi', SHIPPED: '🚚 Kargoya Verildi', DELIVERED: 'Teslim Edildi' } as Record<string, string>)[status] ?? status;
}

function itemImageSrc(item: OrderItem): string | null {
  if (!item.imagePath) return null;
  return item.imagePath.startsWith('http') ? item.imagePath : apiFileUrl(item.imagePath);
}

function OrderCard({ order, onStatusChange, readySection, shippedSection, category }: { order: OrderRow; onStatusChange: (id: number, status: string) => void; readySection?: boolean; shippedSection?: boolean; category?: string }) {
  const countdown = useCountdown(order.deliveryDueAt, order.status);
  const isLate = countdown?.isLate ?? false;
  const isUrgent = countdown?.isUrgent ?? false;

  // Seçili kategoriye uyan ürünün index'ini bul
  const categoryStartIdx = useMemo(() => {
    if (!category || category === 'all') return 0;
    const keywords = category === 'agac' ? AGAC_KEYWORDS : category === 'bambu' ? BAMBU_KEYWORDS : category === 'saksi' ? SAKSI_KEYWORDS : [];
    if (!keywords.length) return 0;
    const items = order.items.filter((i) => i.imagePath);
    const idx = items.findIndex((i) => keywords.some((kw) => (i.productName ?? '').toLowerCase().includes(kw)));
    return idx >= 0 ? idx : 0;
  }, [category, order.items]);

  const [activeIdx, setActiveIdx] = useState(0);
  const [showDetails, setShowDetails] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [markingDelivered, setMarkingDelivered] = useState(false);
  const [staffNote, setStaffNote] = useState(order.staffNote ?? '');
  const [savingNote, setSavingNote] = useState(false);
  // barcode → resolved image URL (from DB or catalog fallback)
  const [resolvedImgs, setResolvedImgs] = useState<Record<string, string>>({});
  const videoRef = useRef<HTMLInputElement>(null);

  // Açılmayan (kırık) görsel adresleri — bunlar atlanır, katalogdan yedek aranır
  const [brokenSrcs, setBrokenSrcs] = useState<Set<string>>(new Set());
  const markBroken = (src: string | null) => {
    if (!src) return;
    setBrokenSrcs((prev) => (prev.has(src) ? prev : new Set(prev).add(src)));
  };

  // Her item için görsel çöz: DB'de varsa kullan, yoksa (veya açılmıyorsa) barcode + modelCode ikisini de dene
  useEffect(() => {
    const items = order.items.filter((i) => {
      const own = itemImageSrc(i);
      return (!own || brokenSrcs.has(own)) && (i.barcode || i.modelCode);
    });
    if (!items.length) return;

    const fetchImg = (param: string): Promise<string | null> =>
      fetch(`${apiBaseUrl}/public/catalog/products?${param}&limit=1`)
        .then((r) => r.json())
        .then((data: { products?: Array<{ mainImage?: string | null }> }) => {
          const img = data?.products?.[0]?.mainImage;
          if (!img) return null;
          return img.startsWith('http') ? img : `${apiBaseUrl}/${img.replace(/^\//, '')}`;
        })
        .catch(() => null);

    Promise.all(
      items.map(async (i) => {
        const key = i.barcode || i.modelCode!;
        // barcode ve modelCode her ikisini de paralel dene, ilk geleni al
        const candidates: Promise<string | null>[] = [];
        if (i.barcode) candidates.push(fetchImg(`barcode=${encodeURIComponent(i.barcode)}`));
        if (i.modelCode) candidates.push(fetchImg(`modelCode=${encodeURIComponent(i.modelCode)}`));
        const results = await Promise.all(candidates);
        const url = results.find(Boolean) ?? null;
        return url ? [key, url] as [string, string] : null;
      })
    ).then((results) => {
      const map: Record<string, string> = {};
      results.forEach((r) => { if (r) map[r[0]] = r[1]; });
      if (Object.keys(map).length) setResolvedImgs((prev) => ({ ...prev, ...map }));
    });
  }, [order.id, brokenSrcs.size]); // eslint-disable-line react-hooks/exhaustive-deps

  // Tüm item'lar için görsel kaynağı: DB → catalog fallback (barkod veya modelCode ile)
  function resolveItemSrc(item: OrderItem): string | null {
    const own = itemImageSrc(item);
    if (own && !brokenSrcs.has(own)) return own;
    const key = item.barcode || item.modelCode;
    if (key && resolvedImgs[key] && !brokenSrcs.has(resolvedImgs[key])) return resolvedImgs[key];
    return null;
  }

  // Görsel olan item'lar (DB veya fallback)
  const itemsWithSrc = order.items.map((item) => ({ item, src: resolveItemSrc(item) })).filter((x) => x.src);

  // Kategori filtresi varsa o kategorideki item'dan başla
  const startIdx = useMemo(() => {
    if (!category || category === 'all' || !itemsWithSrc.length) return 0;
    const keywords = category === 'agac' ? AGAC_KEYWORDS : category === 'bambu' ? BAMBU_KEYWORDS : category === 'saksi' ? SAKSI_KEYWORDS : [];
    const idx = itemsWithSrc.findIndex(({ item }) => keywords.some((kw) => (item.productName ?? '').toLowerCase().includes(kw)));
    return idx >= 0 ? idx : 0;
  }, [category, itemsWithSrc.length]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setActiveIdx(startIdx); }, [startIdx]);

  const clampedIdx = Math.min(activeIdx, Math.max(0, itemsWithSrc.length - 1));
  const activeEntry = itemsWithSrc[clampedIdx];
  const displaySrc = activeEntry?.src ?? null;
  const activeItem = activeEntry?.item ?? order.items[0];


  const trendyolUrl =
    activeItem?.trendyolUrl ??
    order.items.find((i) => i.trendyolUrl)?.trendyolUrl ??
    null;

  const isReady = order.status === 'READY' || order.status === 'Kargoya Hazır';

  const isWebOrder = order.platform === 'WEBSITE';
  const isRetailOrder = RETAIL_CHANNELS.includes(order.platform);
  const [uploadPct, setUploadPct] = useState<number | null>(null);

  async function setOrderStatus(status: 'READY' | 'DELIVERED' | 'PREPARING' | 'CONFIRMED', note: string) {
    if (isWebOrder) {
      await api(`/web-orders/${order.id}/status`, { method: 'PATCH', json: { status } });
    } else {
      await api(`/sales/${order.id}/status`, { method: 'POST', json: { status, note } });
    }
  }

  // Tek istekle gönderilebilecek en büyük toplam boyut (Cloudflare 100 MB istek sınırı, pay bırakıldı)
  const SINGLE_UPLOAD_MAX = 80 * 1024 * 1024;
  const CHUNK_SIZE = 40 * 1024 * 1024;

  function postForm(url: string, form: FormData, onProgress?: (loaded: number) => void): Promise<void> {
    const token = getStoredToken();
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      xhr.withCredentials = true;
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      xhr.upload.onprogress = (ev) => { if (ev.lengthComputable && onProgress) onProgress(ev.loaded); };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) return resolve();
        let msg = `Sunucu hatası (${xhr.status})`;
        if (xhr.status === 413) msg = 'Dosya sunucu sınırını aştı.';
        else if (xhr.status === 401) msg = 'Oturum süresi dolmuş, tekrar giriş yapın.';
        else {
          try { const body = JSON.parse(xhr.responseText); if (body?.message) msg = String(body.message); } catch { /* yoksay */ }
        }
        reject(new Error(msg));
      };
      xhr.onerror = () => reject(new Error('Bağlantı koptu. İnternet bağlantısını kontrol edin.'));
      xhr.ontimeout = () => reject(new Error('Yükleme zaman aşımına uğradı.'));
      xhr.send(form);
    });
  }

  function postJson(url: string, json: unknown): Promise<void> {
    return api(url.replace(apiBaseUrl, ''), { method: 'POST', json }).then(() => undefined);
  }

  // Büyük video: 40 MB'lık parçalar → sunucuda birleştirilir (tek istekte 100 MB üstü Cloudflare'de reddediliyordu)
  async function uploadChunked(file: File, doneBytes: number, totalBytes: number) {
    const uploadId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const total = Math.ceil(file.size / CHUNK_SIZE);
    for (let i = 0; i < total; i++) {
      const part = file.slice(i * CHUNK_SIZE, Math.min(file.size, (i + 1) * CHUNK_SIZE));
      const form = new FormData();
      form.append('uploadId', uploadId);
      form.append('index', String(i));
      form.append('chunk', part, `${file.name}.part${i}`);
      // Parça hata verirse 2 kez daha dene (zayıf mobil bağlantı)
      for (let attempt = 1; ; attempt++) {
        try {
          await postForm(`${apiBaseUrl}/sales/proof-chunks/part`, form, (loaded) => {
            setUploadPct(Math.min(99, Math.round(((doneBytes + i * CHUNK_SIZE + loaded) / totalBytes) * 100)));
          });
          break;
        } catch (err) {
          if (attempt >= 3) throw err;
        }
      }
    }
    await postJson(`${apiBaseUrl}/sales/proof-chunks/assemble`, {
      uploadId, total, filename: file.name, orderId: order.id, web: isWebOrder, photoType: 'PACKAGE',
    });
  }

  async function uploadProofFiles(files: File[]): Promise<void> {
    const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
    if (totalBytes > SINGLE_UPLOAD_MAX) {
      let done = 0;
      for (const f of files) {
        if (f.size > SINGLE_UPLOAD_MAX) {
          await uploadChunked(f, done, totalBytes);
        } else {
          await uploadSingle([f]);
        }
        done += f.size;
        setUploadPct(Math.round((done / totalBytes) * 100));
      }
      return;
    }
    return uploadSingle(files);
  }

  function uploadSingle(files: File[]): Promise<void> {
    const form = new FormData();
    files.forEach((f) => form.append('files', f));
    const url = isWebOrder
      ? `${apiBaseUrl}/sales/web-orders/${order.id}/proof-photos?photoType=PACKAGE`
      : `${apiBaseUrl}/sales/${order.id}/proof-photos?photoType=PACKAGE`;
    const token = getStoredToken();
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      xhr.withCredentials = true;
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) setUploadPct(Math.round((ev.loaded / ev.total) * 100));
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) return resolve();
        let msg = `Sunucu hatası (${xhr.status})`;
        if (xhr.status === 413) msg = 'Video sunucu sınırını aştı; tekrar deneyin (büyük videolar parça parça gönderilir).';
        else if (xhr.status === 401) msg = 'Oturum süresi dolmuş, tekrar giriş yapın.';
        else {
          try { const body = JSON.parse(xhr.responseText); if (body?.message) msg = String(body.message); } catch { /* yoksay */ }
        }
        reject(new Error(msg));
      };
      xhr.onerror = () => reject(new Error('Bağlantı koptu. İnternet bağlantısını kontrol edin.'));
      xhr.ontimeout = () => reject(new Error('Yükleme zaman aşımına uğradı.'));
      xhr.send(form);
    });
  }

  async function markReadyWithPhotos(files: File[]) {
    setUploading(true);
    setUploadPct(0);
    try {
      // Yükleme bitene kadar bekle — önceden arka planda gidiyordu, hata olursa sessizce kayboluyordu
      for (let attempt = 1; ; attempt++) {
        try {
          await uploadProofFiles(files);
          break;
        } catch (error) {
          const msg = error instanceof Error ? error.message : 'Bilinmeyen hata';
          if (!confirm(`❌ Video kaydedilemedi: ${msg}\n\nTekrar denensin mi? (Deneme ${attempt})`)) return;
          setUploadPct(0);
        }
      }
      onStatusChange(order.id, 'READY');
    } finally {
      if (videoRef.current) videoRef.current.value = '';
      setUploading(false);
      setUploadPct(null);
    }
  }

  async function markProcessing() {
    setUploading(true);
    try {
      await setOrderStatus('PREPARING', 'İşleme alındı.');
      onStatusChange(order.id, 'PREPARING');
    } catch {
      alert('İşlem başarısız, tekrar deneyin.');
    } finally {
      setUploading(false);
    }
  }

  async function markReadyWithoutPhoto() {
    if (!confirm('Fotoğrafsız olarak hazır işaretlensin mi?')) return;
    setUploading(true);
    try {
      await setOrderStatus('READY', 'Ürün hazırlandı.');
      onStatusChange(order.id, 'READY');
    } catch {
      alert('İşlem başarısız, tekrar deneyin.');
    } finally {
      setUploading(false);
    }
  }

  async function handlePhoto(e: React.ChangeEvent<HTMLInputElement>) {
    // FileList, input temizlenince boşalır — önce diziye kopyala
    const files = e.target.files ? Array.from(e.target.files) : [];
    if (files.length === 0) return;
    await markReadyWithPhotos(files);
  }

  async function markDelivered() {
    if (!confirm('Bu sipariş kargoya verildi olarak işaretlensin mi? Listeden kalkacak.')) return;
    setMarkingDelivered(true);
    try {
      await setOrderStatus('DELIVERED', 'Kargoya verildi.');
      onStatusChange(order.id, 'DELIVERED');
    } catch {
      alert('İşlem başarısız, tekrar deneyin.');
    } finally {
      setMarkingDelivered(false);
    }
  }

  async function saveStaffNote() {
    if (savingNote || isWebOrder) return;
    setSavingNote(true);
    try {
      await api(`/sales/${order.id}/staff-note`, { method: 'PATCH', json: { note: staffNote } });
    } catch { /* ignore */ } finally {
      setSavingNote(false);
    }
  }

  function handlePrint() {
    const win = window.open('', '_blank', 'width=480,height=720');
    if (!win) { alert('Açılır pencere engellendi, tarayıcıda izin verin.'); return; }
    const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
    const logo = `${window.location.origin}/logo-erhan-flowers.png`;
    const itemsHtml = order.items.map(item => `
      <li><b>${esc(item.productName)}</b>${item.color ? ` · ${esc(item.color)}` : ''}${item.variationText ? ` · ${esc(item.variationText)}` : ''}
      <b> × ${esc(item.quantity ?? 1)}</b></li>`).join('');
    const place = [order.district, order.city].filter(Boolean).join(' / ');
    const fmt = (d?: string | null) => (d ? new Date(d).toLocaleDateString('tr-TR') : '-');
    win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(order.saleNumber)}</title>
      <style>
        @page{size:100mm 150mm;margin:5mm}
        *{box-sizing:border-box}body{font-family:Arial,sans-serif;font-size:12.5px;margin:0;color:#111}
        .head{display:flex;align-items:center;gap:10px;border-bottom:2px solid #1f5d3f;padding-bottom:6px;margin-bottom:8px}
        .head img{width:70px;height:70px;object-fit:contain}
        .firm{font-size:11px;line-height:1.35}.firm b{font-size:14px;color:#1f5d3f}
        .box{border:2px solid #000;border-radius:4px;padding:7px 8px;margin-bottom:7px}
        .lbl{font-size:9.5px;color:#555;text-transform:uppercase;letter-spacing:.5px;margin-bottom:2px}
        .big{font-size:16px;font-weight:bold}.no{font-size:15px;font-weight:bold;letter-spacing:.5px}
        ul{margin:4px 0 0 16px;padding:0}li{margin-bottom:3px}
        .foot{text-align:center;font-size:10.5px;color:#333;margin-top:6px}
      </style></head><body>
      <div class="head"><img src="${logo}" alt="Erhan Flowers"/>
        <div class="firm"><b>Erhan Flowers</b><br/>Yapay Ağaç &amp; Çiçek<br/>Sarılar Mah. Cumhuriyet Cad. 2038 Sk. No:52/1/2<br/>Manavgat / Antalya · 0544 654 62 20</div></div>
      <div class="box"><div class="lbl">Alıcı</div>
        <div class="big">${esc(order.customerName)}</div>
        ${order.phone ? `<div>${esc(order.phone)}</div>` : ''}
        ${order.fullAddress ? `<div style="margin-top:4px">${esc(order.fullAddress)}</div>` : ''}
        ${place ? `<div class="big" style="margin-top:2px">${esc(place)}</div>` : ''}</div>
      <div class="box"><div class="lbl">Sipariş</div>
        <div class="no">${esc(order.saleNumber)}</div>
        <div>Tarih: ${fmt(order.orderDate)}${order.deliveryDueAt ? ` · Son çıkış: ${fmt(order.deliveryDueAt)}` : ''}${order.cargoProvider ? ` · Kargo: ${esc(order.cargoProvider)}` : ''}</div>
        <ul>${itemsHtml}</ul></div>
      <div class="foot">Bizi tercih ettiğiniz için teşekkür ederiz 🌿<br/><b>www.erhanflowers.com</b> · Instagram @erhanflowers</div>
      <script>var i=document.querySelector('img');function p(){window.print()}window.onload=function(){if(i&&!i.complete){i.onload=p;i.onerror=p}else p()}</script>
      </body></html>`);
    win.document.close();
  }

  return (
    <div className={`panel overflow-hidden flex flex-col ${readySection ? 'border-emerald-400 border-2 bg-emerald-50/30' : isLate ? 'border-red-400 border-2' : isUrgent ? 'border-orange-400 border-2' : isReady ? 'border-green-400 border-2' : ''}`}>

      {/* Ana görsel */}
      <div className="relative bg-slate-100" style={{ aspectRatio: '1/1' }}>
        {displaySrc ? (
          <img src={displaySrc} alt="" className="w-full h-full object-cover" onError={() => markBroken(displaySrc)} />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-slate-300">
            <Package size={56} />
          </div>
        )}
        <span className={`absolute top-2 left-2 text-xs font-bold px-2 py-1 rounded-full ${
          readySection ? 'bg-emerald-600 text-white' :
          isReady ? 'bg-green-500 text-white' :
          order.status === 'CONFIRMED' ? 'bg-blue-500 text-white' :
          ['PREPARING', 'IN_PRODUCTION'].includes(order.status) ? 'bg-amber-500 text-white' :
          SHIPPED_STATUSES.includes(order.status) ? 'bg-violet-600 text-white' :
          'bg-slate-500 text-white'
        }`}>{readySection ? '📦 Kargo Bekleniyor' : isReady ? 'Hazır' : staffStatusLabel(order.status)}</span>

        {order.platform === 'TRENDYOL' && trendyolUrl && (
          <a href={trendyolUrl} target="_blank" rel="noopener noreferrer"
            className="absolute top-2 right-2 bg-orange-500 text-white rounded-full p-1.5 shadow hover:bg-orange-600 transition"
            title="Trendyol'da görüntüle">
            <ExternalLink size={14} />
          </a>
        )}
        {(order.platform === 'WEBSITE' || order.companyCode === 'FLORA') && (
          <span className="absolute bottom-2 left-2 text-[10px] font-bold px-2 py-0.5 rounded-full bg-purple-600 text-white shadow">
            🌐 Web Sitesi
          </span>
        )}
        {order.platform === 'WHATSAPP' && (
          <span className="absolute bottom-2 left-2 text-[10px] font-bold px-2 py-0.5 rounded-full bg-green-600 text-white shadow">💬 WhatsApp</span>
        )}
        {order.platform === 'PHONE' && (
          <span className="absolute bottom-2 left-2 text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-600 text-white shadow">📞 Telefon</span>
        )}
        {order.platform === 'INSTAGRAM' && (
          <span className="absolute bottom-2 left-2 text-[10px] font-bold px-2 py-0.5 rounded-full bg-pink-600 text-white shadow">📷 Instagram</span>
        )}
        {order.platform === 'STORE' && (
          <span className="absolute bottom-2 left-2 text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-700 text-white shadow">🏪 Dükkan</span>
        )}
      </div>

      {/* Çoklu ürün galerisi */}
      {itemsWithSrc.length > 1 && (
        <div className="flex gap-1 px-2 pt-2 flex-wrap">
          {itemsWithSrc.map(({ item, src }, i) => (
            <button key={i} onClick={() => setActiveIdx(i)}
              className={`w-12 h-12 rounded border-2 overflow-hidden shrink-0 ${i === clampedIdx ? 'border-indigo-500' : 'border-transparent'}`}>
              <img src={src!} alt={item.productName ?? ''} className="w-full h-full object-cover" onError={() => markBroken(src)} />
            </button>
          ))}
        </div>
      )}

      {/* Canlı sayaç */}
      {countdown && (
        <div className={`mx-2 mt-2 rounded-lg px-3 py-2 flex items-center gap-2 ${
          isLate ? 'bg-red-100 text-red-700' : isUrgent ? 'bg-orange-100 text-orange-700' : 'bg-slate-100 text-slate-600'
        }`}>
          <Clock size={14} className="shrink-0" />
          <span className="font-mono font-bold text-sm tracking-wider flex-1">{countdown.text}</span>
          {isLate && <span className="text-xs font-bold text-red-700">GECİKMELİ</span>}
          {!isLate && isUrgent && <span className="text-xs font-bold text-orange-700">ACİL</span>}
        </div>
      )}

      {/* Ürünler */}
      <div className="p-3 flex-1 space-y-1">
        <div className="font-black text-base">{order.saleNumber}</div>

        {order.items.map((item, i) => (
          <div key={i} className="text-sm font-semibold text-ink leading-snug">
            {item.productName ?? 'Ürün bilgisi yok'}
            {(item.color || item.variationText) && (
              <span className="text-xs font-normal text-slate-500 ml-1">
                {[item.color, item.variationText].filter(Boolean).join(' · ')}
              </span>
            )}
            {Number(item.quantity) > 1 && (
              <span className="text-xs font-bold text-indigo-600 ml-1">×{item.quantity}</span>
            )}
            {order.platform === 'TRENDYOL' && item.trendyolUrl && (
              <a href={item.trendyolUrl}
                target="_blank" rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 ml-1 text-orange-500 hover:text-orange-700 text-xs"
                title="Trendyol'da gör">
                <ExternalLink size={11} />
              </a>
            )}
          </div>
        ))}

        {/* Özet müşteri bilgisi */}
        <div className="border-t border-line pt-2 mt-2 text-xs text-slate-500 space-y-0.5">
          <div><span className="font-medium text-ink">{order.customerName}</span>
            {order.phone && <span className="ml-1 text-slate-400">· {order.phone}</span>}
          </div>
          <div>{[order.city, order.district].filter(Boolean).join(' / ')}</div>
          {order.orderDate && <div>Sipariş: {date(order.orderDate)}</div>}
          {order.deliveryDueAt && <div className="text-slate-400">Son çıkış: {date(order.deliveryDueAt)}</div>}
          {order.cargoProvider && <div>Kargo: {order.cargoProvider}</div>}
          {/ALICI ÖDEMELİ/i.test(order.internalNote ?? '') && (
            <div className="mt-1 inline-block rounded bg-amber-100 px-2 py-0.5 text-[11px] font-black text-amber-800">📦 KARGO ALICI ÖDEMELİ</div>
          )}
          {order.cargoTrackingNumber && <div>Takip no: <span className="font-mono">{order.cargoTrackingNumber}</span></div>}
        </div>

        {/* Genişletilebilir detay */}
        <button onClick={() => setShowDetails(v => !v)}
          className="flex items-center gap-1 text-xs text-indigo-600 hover:text-indigo-800 mt-1">
          {showDetails ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          {showDetails ? 'Gizle' : 'Adres & Detay'}
        </button>
        {showDetails && (
          <div className="bg-slate-50 rounded-lg p-3 text-xs space-y-1.5 text-slate-700">
            {order.phone && (
              <div className="flex items-start gap-1.5">
                <Phone size={12} className="mt-0.5 shrink-0 text-slate-400" />
                <a href={`tel:${order.phone}`} className="text-blue-600 underline">{order.phone}</a>
              </div>
            )}
            {order.fullAddress && (
              <div className="flex items-start gap-1.5">
                <MapPin size={12} className="mt-0.5 shrink-0 text-slate-400" />
                <span>{order.fullAddress}</span>
              </div>
            )}
            {order.items.map((item, i) => (
              item.barcode ? (
                <div key={i} className="text-slate-400">Barkod: {item.barcode}</div>
              ) : null
            ))}
            {/* Personel notu (web siparişlerinde retail_sales kaydı yok) */}
            {!isWebOrder && <div className="pt-1">
              <textarea
                value={staffNote}
                onChange={(e) => setStaffNote(e.target.value)}
                onBlur={() => void saveStaffNote()}
                placeholder="Personel notu ekle..."
                rows={2}
                className="w-full text-xs rounded border border-slate-300 p-2 resize-none focus:outline-none focus:border-indigo-400"
              />
              {savingNote && <span className="text-[10px] text-slate-400">Kaydediliyor...</span>}
            </div>}
          </div>
        )}

        {/* Alt butonlar */}
        <div className="flex gap-2 pt-2">
          <button onClick={handlePrint}
            className="flex-1 flex items-center justify-center gap-1 text-xs px-2 py-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 transition">
            <Printer size={13} /> Yazdır
          </button>

          {/* Kameradan direkt video çekimi */}
          <input ref={videoRef} type="file" accept="video/*" capture="environment" className="hidden" onChange={handlePhoto} />
          {shippedSection ? null : isReady ? (
            <>
              <button onClick={() => void markDelivered()} disabled={markingDelivered}
                className="flex-1 flex items-center justify-center gap-1 text-xs px-2 py-2 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 transition disabled:opacity-60 font-bold">
                <CheckCircle size={13} /> {markingDelivered ? '…' : '✓ Kargoya Verildi'}
              </button>
              <button onClick={() => videoRef.current?.click()} disabled={uploading}
                title="Ek video çek"
                className="flex items-center justify-center gap-1 text-xs px-2 py-2 rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-100 transition disabled:opacity-60">
                <Video size={13} /> {uploading ? (uploadPct !== null ? `%${uploadPct}` : '…') : 'Video'}
              </button>
            </>
          ) : (
            <>
              {order.status === 'CONFIRMED' && (
                <button onClick={() => void markProcessing()} disabled={uploading}
                  title="İşleme al"
                  className="flex items-center justify-center gap-1 text-xs px-2 py-2 rounded-lg border border-amber-300 text-amber-700 bg-amber-50 hover:bg-amber-100 transition font-bold">
                  İşleme Al
                </button>
              )}
              <button onClick={() => void markReadyWithoutPhoto()} disabled={uploading}
                title="Videosuz hazır yap"
                className="flex items-center justify-center p-2 rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-100 transition">
                <CheckCircle size={15} />
              </button>
              <button onClick={() => videoRef.current?.click()} disabled={uploading}
                className="flex-1 flex items-center justify-center gap-1 text-sm px-3 py-2 rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition disabled:opacity-60 font-bold">
                <Video size={14} /> {uploading ? (uploadPct !== null ? (uploadPct >= 100 ? 'Kaydediliyor…' : `Yükleniyor %${uploadPct}`) : 'Yükleniyor...') : '🎥 Video Çek + Hazır'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
