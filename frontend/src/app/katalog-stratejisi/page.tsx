'use client';

import { useMemo, useState } from 'react';
import { ExternalLink, PackageX, RefreshCw, Send, Sparkles, Store, TrendingUp } from 'lucide-react';
import { AdminShell } from '@/components/AdminShell';
import { api, apiFileUrl } from '@/lib/api';

type Tab = 'cleanup' | 'bestsellers' | 'showcase';
type Platform = 'TRENDYOL' | 'N11' | 'HEPSIBURADA';

type CleanupItem = {
  barcode: string;
  title: string;
  stockCode: string | null;
  salePrice: number;
  listPrice: number;
  quantity: number;
  soldQuantity: number;
  orderCount: number;
  productUrl: string | null;
};

type CleanupPreview = {
  companyCode: string;
  days: number;
  minSold: number;
  totalListings: number;
  onSale: number;
  alreadyClosed: number;
  keep: CleanupItem[];
  close: CleanupItem[];
  confirmText: string;
};

type MarketItem = {
  keyword: string;
  rank: number;
  productName: string;
  brand: string | null;
  productUrl: string | null;
  price: number;
  ratingAverage: number | null;
  ratingCount: number;
  favoriteCount: number;
  score: number;
  suggestedPrice: number;
};

type OwnItem = {
  key: string;
  variantId: number | null;
  status: string | null;
  productName: string;
  soldQuantity: number;
  floraSoldQuantity: number;
  orderCount: number;
  currentPrice: number | null;
  cost: number | null;
  floorPrice: number | null;
  competitorPrice: number | null;
  competitorName: string | null;
  competitorUrl: string | null;
  suggestedPrice: number | null;
  imageReady: boolean;
};

type Bestsellers = {
  keywords: string[];
  failedKeywords: string[];
  market: MarketItem[];
  own: OwnItem[];
};

type PublishResult = {
  total: number;
  success: number;
  failed: number;
  results: Array<{ id: number; companyCode: string; platform: string; barcode: string; ok: boolean; errorMessage?: string | null; missingFields?: string[] }>;
};

const STORES = [
  { code: 'ERHAN', label: 'Erhan Flowers' },
  { code: 'FLORA', label: 'Flora Yapay Çiçek' },
];
const PLATFORMS: Array<{ code: Platform; label: string }> = [
  { code: 'TRENDYOL', label: 'Trendyol' },
  { code: 'N11', label: 'N11' },
  { code: 'HEPSIBURADA', label: 'Hepsiburada' },
];

const money = (value: number | null | undefined) =>
  value == null ? '—' : `${Number(value).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺`;

export default function CatalogStrategyPage() {
  const [tab, setTab] = useState<Tab>('cleanup');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  return (
    <AdminShell title="Katalog Stratejisi">
      <div className="mb-4">
        <h2 className="text-lg font-bold">Katalog Stratejisi</h2>
        <p className="text-sm text-slate-500">
          Satmayan ürünleri tüm pazaryerlerinde satışa kapat, en çok satanları uygun fiyatla Erhan Flowers ve Flora mağazalarına aynı anda aç.
        </p>
      </div>

      <div className="mb-4 flex flex-wrap gap-2">
        <TabButton active={tab === 'cleanup'} onClick={() => setTab('cleanup')} icon={<PackageX size={15} />} label="1. Satmayanları Kapat" />
        <TabButton active={tab === 'bestsellers'} onClick={() => setTab('bestsellers')} icon={<TrendingUp size={15} />} label="2. En Çok Satanlar → İki Mağazaya Aç" />
        <TabButton active={tab === 'showcase'} onClick={() => setTab('showcase')} icon={<Sparkles size={15} />} label="3. Mağaza Vitrini (Trendyol · HB · N11)" />
      </div>

      {message && <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 whitespace-pre-line">{message}</div>}
      {error && <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 whitespace-pre-line">{error}</div>}

      {tab === 'showcase' ? (
        <ShowcasePanel onError={(text) => { setMessage(''); setError(text); }} />
      ) : tab === 'cleanup' ? (
        <CleanupPanel onMessage={(text) => { setError(''); setMessage(text); }} onError={(text) => { setMessage(''); setError(text); }} />
      ) : (
        <BestsellerPanel onMessage={(text) => { setError(''); setMessage(text); }} onError={(text) => { setMessage(''); setError(text); }} />
      )}
    </AdminShell>
  );
}

function TabButton({ active, onClick, icon, label }: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string }) {
  return (
    <button
      onClick={onClick}
      className={`flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-semibold ${active ? 'bg-slate-900 text-white' : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}`}
    >
      {icon} {label}
    </button>
  );
}

function PlatformPicker({ value, onChange }: { value: Platform[]; onChange: (value: Platform[]) => void }) {
  return (
    <div className="flex flex-wrap gap-3 text-sm">
      {PLATFORMS.map((platform) => (
        <label key={platform.code} className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={value.includes(platform.code)}
            onChange={(event) => onChange(event.target.checked ? [...value, platform.code] : value.filter((item) => item !== platform.code))}
          />
          {platform.label}
        </label>
      ))}
    </div>
  );
}

// ---------------- 1) Satmayanları kapat ----------------

function CleanupPanel({ onMessage, onError }: { onMessage: (text: string) => void; onError: (text: string) => void }) {
  const [company, setCompany] = useState('ERHAN');
  const [days, setDays] = useState(90);
  const [minSold, setMinSold] = useState(1);
  const [preview, setPreview] = useState<CleanupPreview | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [platforms, setPlatforms] = useState<Platform[]>(['TRENDYOL', 'N11', 'HEPSIBURADA']);
  const [confirmText, setConfirmText] = useState('');
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);

  async function loadPreview() {
    setLoading(true);
    setPreview(null);
    try {
      const data = await api<CleanupPreview>(`/catalog-strategy/cleanup/preview?company=${company}&days=${days}&minSold=${minSold}`);
      setPreview(data);
      setSelected(data.close.map((item) => item.barcode));
      setConfirmText('');
      onMessage(`${data.onSale} ürün satışta: ${data.keep.length} ürün son ${data.days} günde satmış (kalacak), ${data.close.length} ürün satmamış (kapatılacak).`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Önizleme alınamadı.');
    } finally {
      setLoading(false);
    }
  }

  async function apply() {
    if (!preview) return;
    const items = preview.close.filter((item) => selected.includes(item.barcode));
    if (items.length === 0) return onError('Kapatılacak ürün seçilmedi.');
    setApplying(true);
    try {
      const result = await api<{ requested: number; passivated: number; results: Array<{ platform: string; ok: boolean; message: string }> }>(
        '/catalog-strategy/cleanup/apply',
        {
          method: 'POST',
          json: {
            companyCode: preview.companyCode,
            platforms,
            confirmText,
            items: items.map((item) => ({ barcode: item.barcode, stockCode: item.stockCode, salePrice: item.salePrice, listPrice: item.listPrice })),
          },
        },
      );
      const lines = result.results.map((item) => `${item.ok ? '✓' : '✗'} ${item.platform}: ${item.message}`);
      onMessage(`${result.requested} ürün için satışa kapatma gönderildi. ERP'de pasife alınan: ${result.passivated}.\n${lines.join('\n')}`);
      setConfirmText('');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Kapatma işlemi yapılamadı.');
    } finally {
      setApplying(false);
    }
  }

  const allSelected = preview != null && preview.close.length > 0 && selected.length === preview.close.length;

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            <span className="mb-1 block text-slate-500">Mağaza</span>
            <select className="rounded-lg border border-slate-300 px-3 py-2" value={company} onChange={(event) => setCompany(event.target.value)}>
              {STORES.map((store) => <option key={store.code} value={store.code}>{store.label}</option>)}
            </select>
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-slate-500">Son kaç gün</span>
            <input type="number" min={7} max={365} className="w-24 rounded-lg border border-slate-300 px-3 py-2" value={days} onChange={(event) => setDays(Number(event.target.value))} />
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-slate-500">En az satış adedi</span>
            <input type="number" min={1} className="w-24 rounded-lg border border-slate-300 px-3 py-2" value={minSold} onChange={(event) => setMinSold(Number(event.target.value))} />
          </label>
          <button onClick={loadPreview} disabled={loading} className="flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} /> {loading ? 'Trendyol ürünleri okunuyor…' : 'Analiz Et'}
          </button>
        </div>
        <p className="mt-3 text-xs text-slate-500">
          Ürünler silinmez: stok 0 yapılarak satışa kapatılır, yorum/puan geçmişi korunur. Kapatılan ürünler ERP'de pasife alınır ve ürün kaydı sırasında tekrar satışa açılmaz.
        </p>
      </div>

      {preview && (
        <>
          <div className="grid gap-3 sm:grid-cols-4">
            <Stat label="Trendyol'daki ürün" value={preview.totalListings} />
            <Stat label="Satışta (stoklu)" value={preview.onSale} />
            <Stat label="Kalacak (çok satan)" value={preview.keep.length} tone="green" />
            <Stat label="Kapatılacak" value={preview.close.length} tone="red" />
          </div>

          <div className="rounded-xl border border-red-200 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-red-100 px-4 py-3">
              <h3 className="font-semibold text-red-700">Satışa kapatılacaklar ({selected.length}/{preview.close.length} seçili)</h3>
              <button className="text-sm text-slate-600 underline" onClick={() => setSelected(allSelected ? [] : preview.close.map((item) => item.barcode))}>
                {allSelected ? 'Seçimi kaldır' : 'Tümünü seç'}
              </button>
            </div>
            <div className="max-h-[420px] overflow-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500">
                  <tr><th className="p-2" /><th className="p-2">Ürün</th><th className="p-2">Barkod</th><th className="p-2 text-right">Fiyat</th><th className="p-2 text-right">Stok</th></tr>
                </thead>
                <tbody>
                  {preview.close.map((item) => (
                    <tr key={item.barcode} className="border-t border-slate-100">
                      <td className="p-2">
                        <input type="checkbox" checked={selected.includes(item.barcode)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, item.barcode] : current.filter((value) => value !== item.barcode))} />
                      </td>
                      <td className="p-2">{item.title}</td>
                      <td className="p-2 font-mono text-xs">{item.barcode}</td>
                      <td className="p-2 text-right">{money(item.salePrice)}</td>
                      <td className="p-2 text-right">{item.quantity}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="space-y-3 border-t border-red-100 p-4">
              <PlatformPicker value={platforms} onChange={setPlatforms} />
              <div className="flex flex-wrap items-center gap-3">
                <input
                  className="w-56 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  placeholder={`Onay için "${preview.confirmText}" yazın`}
                  value={confirmText}
                  onChange={(event) => setConfirmText(event.target.value)}
                />
                <button
                  onClick={apply}
                  disabled={applying || confirmText.trim().toUpperCase() !== preview.confirmText || selected.length === 0 || platforms.length === 0}
                  className="flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-40"
                >
                  <PackageX size={15} /> {applying ? 'Kapatılıyor…' : `${selected.length} ürünü satışa kapat`}
                </button>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-emerald-200 bg-white">
            <h3 className="border-b border-emerald-100 px-4 py-3 font-semibold text-emerald-700">Satışta kalacak çok satanlar ({preview.keep.length})</h3>
            <div className="max-h-[320px] overflow-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500">
                  <tr><th className="p-2">Ürün</th><th className="p-2 text-right">Satış adedi</th><th className="p-2 text-right">Sipariş</th><th className="p-2 text-right">Fiyat</th></tr>
                </thead>
                <tbody>
                  {preview.keep.map((item) => (
                    <tr key={item.barcode} className="border-t border-slate-100">
                      <td className="p-2">{item.title}</td>
                      <td className="p-2 text-right font-semibold">{item.soldQuantity}</td>
                      <td className="p-2 text-right">{item.orderCount}</td>
                      <td className="p-2 text-right">{money(item.salePrice)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: 'green' | 'red' }) {
  const color = tone === 'green' ? 'text-emerald-700' : tone === 'red' ? 'text-red-700' : 'text-slate-900';
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="text-xs text-slate-500">{label}</div>
      <div className={`text-2xl font-bold ${color}`}>{value.toLocaleString('tr-TR')}</div>
    </div>
  );
}

// ---------------- 2) En çok satanlar + iki mağazaya aç ----------------

function BestsellerPanel({ onMessage, onError }: { onMessage: (text: string) => void; onError: (text: string) => void }) {
  const [keywords, setKeywords] = useState('');
  const [discountPercent, setDiscountPercent] = useState(5);
  const [minMarginPercent, setMinMarginPercent] = useState(25);
  const [data, setData] = useState<Bestsellers | null>(null);
  const [loading, setLoading] = useState(false);
  const [prices, setPrices] = useState<Record<number, string>>({});
  const [selected, setSelected] = useState<number[]>([]);
  const [stores, setStores] = useState({ ERHAN: true, FLORA: true });
  const [floraPrefix, setFloraPrefix] = useState('FL-');
  const [floraPricePercent, setFloraPricePercent] = useState(-3);
  const [platforms, setPlatforms] = useState<Platform[]>(['TRENDYOL']);
  const [publishing, setPublishing] = useState(false);
  const [publishResult, setPublishResult] = useState<PublishResult | null>(null);

  async function load() {
    setLoading(true);
    try {
      const params = new URLSearchParams({ keywords, discountPercent: String(discountPercent), minMarginPercent: String(minMarginPercent) });
      const result = await api<Bestsellers>(`/catalog-strategy/bestsellers?${params}`);
      setData(result);
      const initial: Record<number, string> = {};
      for (const item of result.own) if (item.variantId && item.suggestedPrice) initial[item.variantId] = String(item.suggestedPrice);
      setPrices(initial);
      setSelected([]);
      onMessage(`${result.keywords.length} anahtar kelimede ${result.market.length} pazar ürünü, ${result.own.length} kendi çok satanımız bulundu.${result.failedKeywords.length ? `\nTrendyol'dan okunamayan: ${result.failedKeywords.join(', ')}` : ''}`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Analiz yapılamadı.');
    } finally {
      setLoading(false);
    }
  }

  const publishable = useMemo(() => (data?.own ?? []).filter((item) => item.variantId != null), [data]);

  async function publish() {
    const chosenStores = [
      stores.ERHAN ? { companyCode: 'ERHAN', barcodePrefix: '', priceMultiplier: 1 } : null,
      stores.FLORA ? { companyCode: 'FLORA', barcodePrefix: floraPrefix, priceMultiplier: 1 + floraPricePercent / 100 } : null,
    ].filter(Boolean);
    if (chosenStores.length === 0) return onError('En az bir mağaza seçin.');
    if (selected.length === 0) return onError('Ürün seçin.');
    setPublishing(true);
    setPublishResult(null);
    try {
      const result = await api<PublishResult>('/catalog-strategy/publish', {
        method: 'POST',
        json: {
          items: selected.map((variantId) => ({ variantId, salePrice: Number(prices[variantId] || 0) })),
          stores: chosenStores,
          platforms,
        },
      });
      setPublishResult(result);
      onMessage(`${result.success} gönderim başarılı, ${result.failed} başarısız. Trendyol gönderimleri kuyrukta işlenir; birkaç dakika içinde mağazada görünür.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gönderim yapılamadı.');
    } finally {
      setPublishing(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="min-w-[260px] flex-1 text-sm">
            <span className="mb-1 block text-slate-500">Anahtar kelimeler (virgülle; boşsa Pazar Analizi listesi)</span>
            <input className="w-full rounded-lg border border-slate-300 px-3 py-2" placeholder="yapay çiçek, yapay ağaç, yapay orkide" value={keywords} onChange={(event) => setKeywords(event.target.value)} />
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-slate-500">Rakipten ucuz (%)</span>
            <input type="number" min={0} max={50} className="w-24 rounded-lg border border-slate-300 px-3 py-2" value={discountPercent} onChange={(event) => setDiscountPercent(Number(event.target.value))} />
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-slate-500">Min. kâr marjı (%)</span>
            <input type="number" min={0} className="w-24 rounded-lg border border-slate-300 px-3 py-2" value={minMarginPercent} onChange={(event) => setMinMarginPercent(Number(event.target.value))} />
          </label>
          <button onClick={load} disabled={loading} className="flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} /> {loading ? 'Pazar taranıyor…' : 'En Çok Satanları Bul'}
          </button>
        </div>
        <p className="mt-3 text-xs text-slate-500">
          Önerilen fiyat = benzer rakip fiyatı − %{discountPercent}; ama maliyet + %{minMarginPercent} kâr + komisyonun altına inmez (taban fiyat).
        </p>
      </div>

      {data && (
        <>
          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
              <h3 className="font-semibold">Bizim çok satanlarımız — iki mağazaya aç</h3>
              <button className="text-sm text-slate-600 underline" onClick={() => setSelected(selected.length === publishable.length ? [] : publishable.map((item) => item.variantId!))}>
                {selected.length === publishable.length && publishable.length > 0 ? 'Seçimi kaldır' : 'Tümünü seç'}
              </button>
            </div>
            <div className="max-h-[460px] overflow-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500">
                  <tr>
                    <th className="p-2" />
                    <th className="p-2">Ürün</th>
                    <th className="p-2 text-right">Satış (Flora)</th>
                    <th className="p-2 text-right">Maliyet</th>
                    <th className="p-2 text-right">Taban</th>
                    <th className="p-2 text-right">Rakip</th>
                    <th className="p-2 text-right">Şu anki</th>
                    <th className="p-2 text-right">Yeni fiyat</th>
                  </tr>
                </thead>
                <tbody>
                  {data.own.map((item) => {
                    const id = item.variantId;
                    const price = id ? Number(prices[id] || 0) : 0;
                    const belowFloor = item.floorPrice != null && price > 0 && price < item.floorPrice;
                    return (
                      <tr key={item.key} className="border-t border-slate-100">
                        <td className="p-2">
                          {id ? (
                            <input type="checkbox" checked={selected.includes(id)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, id] : current.filter((value) => value !== id))} />
                          ) : (
                            <span title="ERP'de ürün kartı yok" className="text-xs text-slate-400">—</span>
                          )}
                        </td>
                        <td className="p-2">
                          <div>{item.productName}</div>
                          <div className="text-xs text-slate-400">
                            {item.key}
                            {item.status === 'PASSIVE' && <span className="ml-2 rounded bg-amber-100 px-1.5 text-amber-700">kapalı</span>}
                            {!item.imageReady && id && <span className="ml-2 rounded bg-red-100 px-1.5 text-red-700">görsel yok</span>}
                          </div>
                        </td>
                        <td className="p-2 text-right font-semibold">{item.soldQuantity} <span className="font-normal text-slate-400">({item.floraSoldQuantity})</span></td>
                        <td className="p-2 text-right">{money(item.cost)}</td>
                        <td className="p-2 text-right">{money(item.floorPrice)}</td>
                        <td className="p-2 text-right">
                          {item.competitorUrl ? (
                            <a href={item.competitorUrl} target="_blank" rel="noreferrer" title={item.competitorName ?? ''} className="text-blue-600 underline">{money(item.competitorPrice)}</a>
                          ) : money(item.competitorPrice)}
                        </td>
                        <td className="p-2 text-right">{money(item.currentPrice)}</td>
                        <td className="p-2 text-right">
                          {id ? (
                            <input
                              type="number"
                              step="0.01"
                              className={`w-28 rounded border px-2 py-1 text-right ${belowFloor ? 'border-red-400 bg-red-50' : 'border-slate-300'}`}
                              value={prices[id] ?? ''}
                              onChange={(event) => setPrices((current) => ({ ...current, [id]: event.target.value }))}
                              title={belowFloor ? 'Taban fiyatın altında — zarar riski' : ''}
                            />
                          ) : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="space-y-3 border-t border-slate-100 p-4">
              <div className="flex flex-wrap items-center gap-4 text-sm">
                <span className="flex items-center gap-1 font-semibold"><Store size={15} /> Mağazalar:</span>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={stores.ERHAN} onChange={(event) => setStores((current) => ({ ...current, ERHAN: event.target.checked }))} /> Erhan Flowers
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={stores.FLORA} onChange={(event) => setStores((current) => ({ ...current, FLORA: event.target.checked }))} /> Flora
                </label>
                <label className="flex items-center gap-1.5">
                  Flora model kodu ön eki
                  <input className="w-20 rounded border border-slate-300 px-2 py-1 font-mono" value={floraPrefix} onChange={(event) => setFloraPrefix(event.target.value.toUpperCase())} />
                </label>
                <label className="flex items-center gap-1.5">
                  fiyat farkı %
                  <input type="number" min={-30} max={30} className="w-20 rounded border border-slate-300 px-2 py-1" value={floraPricePercent} onChange={(event) => setFloraPricePercent(Number(event.target.value))} />
                </label>
              </div>
              <PlatformPicker value={platforms} onChange={setPlatforms} />
              <button
                onClick={publish}
                disabled={publishing || selected.length === 0 || platforms.length === 0}
                className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
              >
                <Send size={15} /> {publishing ? 'Gönderiliyor…' : `${selected.length} ürünü seçili mağazalara aç`}
              </button>
              {publishResult && publishResult.failed > 0 && (
                <ul className="space-y-1 text-xs text-red-700">
                  {publishResult.results.filter((item) => !item.ok).slice(0, 30).map((item, index) => (
                    <li key={index}>
                      {item.companyCode} / {item.platform} / {item.barcode}: {item.missingFields?.length ? `Eksik: ${item.missingFields.join(', ')}` : item.errorMessage}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white">
            <h3 className="border-b border-slate-100 px-4 py-3 font-semibold">Trendyol'da en çok satan / değerlendirilen rakip ürünler</h3>
            <p className="px-4 pt-3 text-xs text-slate-500">
              Bu ürünler bizde yoksa: üretip/tedarik edip ERP'de ürün kartı açın (kendi fotoğrafınızla), sonra yukarıdan iki mağazaya açın. Rakip görsel ve metinleri kopyalanmamalı.
            </p>
            <div className="max-h-[460px] overflow-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500">
                  <tr>
                    <th className="p-2">Ürün</th>
                    <th className="p-2">Kelime</th>
                    <th className="p-2 text-right">Değerlendirme</th>
                    <th className="p-2 text-right">Favori</th>
                    <th className="p-2 text-right">Rakip fiyat</th>
                    <th className="p-2 text-right">Bizim öneri</th>
                  </tr>
                </thead>
                <tbody>
                  {data.market.map((item, index) => (
                    <tr key={`${item.productUrl}-${index}`} className="border-t border-slate-100">
                      <td className="p-2">
                        {item.productUrl ? (
                          <a href={item.productUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:underline">
                            {item.productName} <ExternalLink size={12} />
                          </a>
                        ) : item.productName}
                        {item.brand && <div className="text-xs text-slate-400">{item.brand}</div>}
                      </td>
                      <td className="p-2 text-xs text-slate-500">{item.keyword} #{item.rank}</td>
                      <td className="p-2 text-right">{item.ratingCount.toLocaleString('tr-TR')}{item.ratingAverage ? ` (${item.ratingAverage.toFixed(1)}★)` : ''}</td>
                      <td className="p-2 text-right">{item.favoriteCount.toLocaleString('tr-TR')}</td>
                      <td className="p-2 text-right">{money(item.price)}</td>
                      <td className="p-2 text-right font-semibold text-emerald-700">{money(item.suggestedPrice)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

type ShowcaseItem = {
  variantId: number;
  barcode: string;
  modelCode: string | null;
  productName: string;
  category: string | null;
  price: number;
  stock: number;
  productUrl: string | null;
  image: string | null;
  soldQuantity: number;
  orderCount: number;
  ratingAverage: number | null;
  ratingCount: number;
  favoriteCount: number;
};

type ShowcaseResult = {
  platform: string;
  companyCode: string;
  days: number;
  totalActive: number;
  themes: Array<{ code: string; label: string; keywords: string[] }>;
  theme: { code: string; label: string; keywords: string[] };
  sections: { bestsellers: ShowcaseItem[]; topRated: ShowcaseItem[]; mostFavorited: ShowcaseItem[]; themed: ShowcaseItem[] };
};

const SHOWCASE_THEME_OPTIONS = [
  { code: 'YILBASI', label: 'Yılbaşı / Yeni Yıl' },
  { code: 'SEVGILILER', label: 'Sevgililer Günü' },
  { code: 'ANNELER', label: 'Anneler Günü' },
  { code: 'BAHAR', label: 'Bahar / Yaz' },
  { code: 'SALON', label: 'Salon & Ofis Ağaçları' },
  { code: 'ORKIDE', label: 'Orkideler' },
];

const SHOWCASE_PLATFORMS: Record<string, { label: string; panel: string; path: string; url: string }> = {
  TRENDYOL: { label: 'Trendyol', panel: 'partner.trendyol.com', path: 'Mağazam → Mağaza Sayfası / Dekorasyon', url: 'https://partner.trendyol.com' },
  HEPSIBURADA: { label: 'Hepsiburada', panel: 'merchant.hepsiburada.com', path: 'Mağazam → Mağaza Sayfası / Vitrin Düzenleme', url: 'https://merchant.hepsiburada.com' },
  N11: { label: 'n11', panel: 'so.n11.com', path: 'Mağaza Yönetimi → Mağaza Vitrini / Mağaza Tasarımı', url: 'https://so.n11.com' },
};

function ShowcasePanel({ onError }: { onError: (text: string) => void }) {
  const [platform, setPlatform] = useState('TRENDYOL');
  const [company, setCompany] = useState('ERHAN');
  const [days, setDays] = useState(90);
  const [limit, setLimit] = useState(20);
  const [minRating, setMinRating] = useState(4.5);
  const [theme, setTheme] = useState('YILBASI');
  const [keywords, setKeywords] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ShowcaseResult | null>(null);
  const [copied, setCopied] = useState('');

  async function load() {
    setLoading(true);
    try {
      const params = new URLSearchParams({ platform, company, days: String(days), limit: String(limit), minRating: String(minRating), theme });
      if (keywords.trim()) params.set('keywords', keywords.trim());
      setResult(await api<ShowcaseResult>(`/catalog-strategy/showcase?${params.toString()}`));
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Vitrin listesi alınamadı.');
    } finally {
      setLoading(false);
    }
  }

  async function copy(label: string, items: ShowcaseItem[]) {
    const text = items.map((item) => item.barcode).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied(''), 2500);
    } catch {
      window.prompt('Barkodları kopyalayın:', text.replace(/\n/g, ', '));
    }
  }

  function downloadCsv() {
    if (!result) return;
    const rows = [['Bölüm', 'Sıra', 'Barkod', 'Model Kodu', 'Ürün', 'Fiyat', 'Stok', 'Satış', 'Puan', 'Değerlendirme', 'Favori', 'Trendyol Linki']];
    const add = (label: string, items: ShowcaseItem[]) => items.forEach((item, index) => rows.push([
      label, String(index + 1), item.barcode, item.modelCode ?? '', item.productName, String(item.price), String(item.stock), String(item.soldQuantity),
      item.ratingAverage == null ? '' : String(item.ratingAverage), String(item.ratingCount), String(item.favoriteCount), item.productUrl ?? '',
    ]));
    add('Çok Satanlar', result.sections.bestsellers);
    add('Yüksek Puanlılar', result.sections.topRated);
    add('En Çok Favorilenenler', result.sections.mostFavorited);
    add(result.theme.label, result.sections.themed);
    const csv = rows.map((row) => row.map((cell) => `"${cell.replace(/"/g, '""')}"`).join(';')).join('\n');
    const url = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${result.platform.toLowerCase()}-vitrin-${result.companyCode.toLowerCase()}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const sections = result ? [
    { key: 'best', title: '🔥 Çok Satanlar', note: `Son ${result.days} günün ${SHOWCASE_PLATFORMS[result.platform]?.label ?? ''} satış adedine göre`, items: result.sections.bestsellers },
    { key: 'rated', title: '⭐ 5 Yıldızlı / Yüksek Puanlılar', note: `Trendyol puanı ${minRating} ve üstü, en az birkaç değerlendirme (aynı ürün diğer platformlarda da iyi gider)`, items: result.sections.topRated },
    { key: 'fav', title: '❤️ En Çok Favorilenenler', note: 'Trendyol favori sayısına göre', items: result.sections.mostFavorited },
    { key: 'theme', title: `🎄 ${result.theme.label}`, note: `Anahtar kelimeler: ${result.theme.keywords.map((k) => k.trim()).join(', ')}`, items: result.sections.themed },
  ] : [];

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        Trendyol, Hepsiburada ve n11 mağaza sayfası tasarımını API ile değiştirmeye izin vermiyor. Bu ekran vitrine konacak ürünleri seçer;
        sonra <a className="font-semibold underline" href={SHOWCASE_PLATFORMS[platform].url} target="_blank" rel="noreferrer">{SHOWCASE_PLATFORMS[platform].panel}</a>
        {' → '}<b>{SHOWCASE_PLATFORMS[platform].path}</b> bölümünde her vitrin bölümüne bu ürünleri ekleyin (barkodları kopyala düğmesiyle alabilirsiniz).
        Üç platformda da aynı bölümleri kurmak için platformu değiştirip tekrar &quot;Vitrini Hazırla&quot;ya basın.
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            <span className="mb-1 block text-slate-500">Platform</span>
            <select className="rounded-lg border border-slate-300 px-3 py-2" value={platform} onChange={(event) => { setPlatform(event.target.value); setResult(null); }}>
              {Object.entries(SHOWCASE_PLATFORMS).map(([code, item]) => <option key={code} value={code}>{item.label}</option>)}
            </select>
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-slate-500">Mağaza</span>
            <select className="rounded-lg border border-slate-300 px-3 py-2" value={company} onChange={(event) => setCompany(event.target.value)}>
              <option value="ERHAN">Erhan Flowers</option>
              <option value="FLORA">Flora Yapay Çiçek</option>
            </select>
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-slate-500">Tema</span>
            <select className="rounded-lg border border-slate-300 px-3 py-2" value={theme} onChange={(event) => setTheme(event.target.value)}>
              {SHOWCASE_THEME_OPTIONS.map((option) => <option key={option.code} value={option.code}>{option.label}</option>)}
            </select>
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-slate-500">Özel tema kelimeleri (virgülle, isteğe bağlı)</span>
            <input className="w-64 rounded-lg border border-slate-300 px-3 py-2" placeholder="ör. çam, kozalak, kırmızı" value={keywords} onChange={(event) => setKeywords(event.target.value)} />
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-slate-500">Son kaç gün</span>
            <input type="number" min={7} max={365} className="w-20 rounded-lg border border-slate-300 px-3 py-2" value={days} onChange={(event) => setDays(Number(event.target.value))} />
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-slate-500">Bölüm başı ürün</span>
            <input type="number" min={5} max={60} className="w-20 rounded-lg border border-slate-300 px-3 py-2" value={limit} onChange={(event) => setLimit(Number(event.target.value))} />
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-slate-500">En az puan</span>
            <input type="number" min={0} max={5} step={0.1} className="w-20 rounded-lg border border-slate-300 px-3 py-2" value={minRating} onChange={(event) => setMinRating(Number(event.target.value))} />
          </label>
          <button onClick={load} disabled={loading} className="flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} /> Vitrini Hazırla
          </button>
          {result && (
            <button onClick={downloadCsv} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              Excel (CSV) indir
            </button>
          )}
        </div>
        {result && <p className="mt-3 text-xs text-slate-500">Satışta ve stokta olan {result.totalActive} ilan tarandı.</p>}
      </div>

      {sections.map((section) => (
        <div key={section.key} className="rounded-xl border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
            <div>
              <h3 className="font-semibold">{section.title} ({section.items.length})</h3>
              <p className="text-xs text-slate-500">{section.note}</p>
            </div>
            {section.items.length > 0 && (
              <button onClick={() => copy(section.key, section.items)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                {copied === section.key ? 'Kopyalandı ✓' : 'Barkodları kopyala'}
              </button>
            )}
          </div>
          {section.items.length === 0 ? (
            <p className="px-4 py-6 text-sm text-slate-500">Bu bölüme uyan ürün bulunamadı.</p>
          ) : (
            <div className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5">
              {section.items.map((item, index) => (
                <div key={item.variantId} className="flex flex-col overflow-hidden rounded-lg border border-slate-200">
                  <div className="relative aspect-square bg-slate-50">
                    {item.image ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={apiFileUrl(item.image)} alt={item.productName} className="h-full w-full object-contain" loading="lazy" />
                    ) : (
                      <div className="flex h-full items-center justify-center text-xs text-slate-400">Görsel yok</div>
                    )}
                    <span className="absolute left-2 top-2 rounded bg-slate-900/80 px-1.5 py-0.5 text-xs font-bold text-white">{index + 1}</span>
                  </div>
                  <div className="flex flex-1 flex-col gap-1 p-2 text-xs">
                    <div className="line-clamp-2 font-medium text-slate-800">{item.productName}</div>
                    <div className="text-slate-500">{item.modelCode ?? '—'} · {item.barcode}</div>
                    <div className="font-semibold">{money(item.price)} <span className="font-normal text-slate-500">· stok {item.stock}</span></div>
                    <div className="text-slate-600">
                      {item.soldQuantity > 0 && <span>🛒 {item.soldQuantity} satış · </span>}
                      {item.ratingAverage != null && item.ratingCount > 0 && <span>⭐ {item.ratingAverage.toFixed(1)} ({item.ratingCount}) · </span>}
                      <span>❤️ {item.favoriteCount}</span>
                    </div>
                    {item.productUrl && (
                      <a href={item.productUrl} target="_blank" rel="noreferrer" className="mt-auto flex items-center gap-1 text-orange-600 hover:underline">
                        Trendyol&apos;da gör <ExternalLink size={12} />
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
