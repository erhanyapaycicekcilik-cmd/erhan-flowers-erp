'use client';

import { useEffect, useState } from 'react';
import { Copy, Flame, ImageOff, RefreshCw } from 'lucide-react';
import { AdminShell } from '@/components/AdminShell';
import { api, apiFileUrl } from '@/lib/api';

type PriceStatus = 'OK' | 'FLOOR' | 'NO_ROOM' | 'NO_COST' | 'NO_PRICE';
type Row = {
  variantId: number; store: string; passive: boolean; productName: string; modelCode: string | null; barcode: string; imageUrl: string | null;
  quantity: number; quantitySource: 'RECIPE' | 'CARD' | 'LISTING'; soldQuantity: number; lastSoldAt: string | null;
  cost: number; costDraft: boolean; costSuspicious: boolean; marketPrice: number; sitePrice: number; tiedMoney: number;
  priceStatus: PriceStatus; cashPrice: number | null; cashPriceShipped: number | null; floor: number | null; target: number; profit: number | null;
};
type Products = { days: number; dataSince: string | null; total: number; skippedNew: number; withoutCost: number; rows: Row[] };
type CardRow = {
  id: number; name: string; sku: string | null; category: string | null; unit: string; quantity: number; unitCost: number; value: number;
  lastUsedAt: string | null; productCount: number; imageUrl: string | null;
};
type Cards = { days: number; dataSince: string | null; totalValue: number; deadValue: number; withoutCost: number; total: number; rows: CardRow[] };

const QUICK = [
  ['Tümü', ''],
  ['Ağaçlar', 'ağaç,ağac,ficus,palmiye,areka,zeytin'],
  ['Benjamin', 'benjamin'],
  ['Bambu', 'bambu'],
  ['Seperatör', 'seperatör,separatör,paravan'],
  ['Dikey bahçe', 'dikey bahçe,duvar panel,sarmaşık'],
];
const STORE_LABEL: Record<string, string> = { ERHAN: 'Erhan', FLORA: 'Flora' };
const SOURCE_LABEL = { RECIPE: 'reçeteden yapılabilir', CARD: 'stok kartı', LISTING: 'ilan adedi — sayın' };
const STATUS_NOTE: Record<PriceStatus, string> = {
  OK: '',
  FLOOR: 'İndirim maliyete takıldı, fiyat zararsız sınıra çekildi',
  NO_ROOM: 'Zararsız fiyat site fiyatından yüksek — maliyeti veya fiyatı kontrol edin',
  NO_COST: 'Maliyet girilmemiş — fiyatı kendiniz yazın',
  NO_PRICE: 'Satış fiyatı yok, sadece maliyetten hesaplandı',
};
const DEFAULT_FOOTER = '💵 Nakit / havale / EFT fiyatıdır, KDV dahildir.\n📍 Manavgat – Antalya elden teslim\n📦 Stoklarla sınırlıdır\n📩 Sipariş için DM';

const money = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${v.toLocaleString('tr-TR', { maximumFractionDigits: 0 })} ₺`);
const num = (v: number) => v.toLocaleString('tr-TR', { maximumFractionDigits: 2 });
const date = (v: string | null) => (v ? new Date(v).toLocaleDateString('tr-TR', { timeZone: 'Europe/Istanbul' }) : 'hiç');

function Thumb({ src, alt }: { src: string | null; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return <div title="Fotoğraf yok" className="flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-md border border-line bg-slate-50 text-[10px] text-slate-400"><ImageOff size={16} />Çekilecek</div>;
  }
  // eslint-disable-next-line @next/next/no-img-element
  return <a href={apiFileUrl(src)} target="_blank" rel="noreferrer"><img src={apiFileUrl(src)} alt={alt} loading="lazy" onError={() => setFailed(true)} className="h-14 w-14 shrink-0 rounded-md border border-line bg-white object-cover" /></a>;
}

export default function StockMeltPage() {
  const [tab, setTab] = useState<'products' | 'cards'>('products');
  const [days, setDays] = useState('90');
  const [maxSold, setMaxSold] = useState('0');
  const [store, setStore] = useState('ALL');
  const [discount, setDiscount] = useState('20');
  const [minProfit, setMinProfit] = useState('0');
  const [q, setQ] = useState('');
  const [includePassive, setIncludePassive] = useState(false);
  const [products, setProducts] = useState<Products | null>(null);
  const [cards, setCards] = useState<Cards | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [prices, setPrices] = useState<Record<number, string>>({});
  const [footer, setFooter] = useState(DEFAULT_FOOTER);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function load(query = q) {
    setBusy(true);
    setMessage('');
    try {
      const params = new URLSearchParams({ days, maxSold, store, discount, minProfit, q: query, includePassive: includePassive ? '1' : '0' });
      const [p, c] = await Promise.all([api<Products>(`/stock-melt/products?${params}`), api<Cards>(`/stock-melt/cards?${params}`)]);
      setProducts(p);
      setCards(c);
      setSelected(new Set());
      setPrices({});
      setText('');
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Yüklenemedi');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    const saved = localStorage.getItem('stok-eritme-metin-sonu');
    if (saved) setFooter(saved);
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const priceOf = (r: Row) => {
    const typed = prices[r.variantId];
    return typed === undefined ? r.cashPrice ?? 0 : Number(typed.replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.')) || 0;
  };

  function toggle(id: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function makeText() {
    const chosen = (products?.rows ?? []).filter((r) => selected.has(r.variantId));
    if (!chosen.length) return setMessage('Önce ürün seçin.');
    const unpriced = chosen.filter((r) => !(priceOf(r) > 0));
    if (unpriced.length) return setMessage(`Nakit fiyatı yazılmamış ürün var: ${unpriced.map((r) => r.productName).join(', ')}`);
    const losing = chosen.filter((r) => r.floor !== null && priceOf(r) < r.floor);
    if (losing.length && !window.confirm(`Bu ürünlerde fiyat maliyetin altında:\n\n${losing.map((r) => `${r.productName}: ${money(priceOf(r))} (zararsız ${money(r.floor)})`).join('\n')}\n\nYine de metin hazırlansın mı?`)) return;
    const title = chosen.length === 1 ? '🌿 DEPODAN NAKİT FİYATINA' : `🌿 DEPODAN NAKİT FİYATINA — ${chosen.length} ÜRÜN`;
    setText(`${title}\n\n${chosen.map((r) => `✅ ${r.productName}\n${money(priceOf(r))}`).join('\n\n')}\n\n${footer}`);
    localStorage.setItem('stok-eritme-metin-sonu', footer);
    setMessage('');
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setMessage('Metin kopyalandı. Instagram veya WhatsApp\'a yapıştırabilirsiniz.');
    } catch {
      setMessage('Kopyalanamadı — metni elle seçip kopyalayın.');
    }
  }

  const chosen = (products?.rows ?? []).filter((r) => selected.has(r.variantId));
  const dataSince = products?.dataSince ? new Date(products.dataSince) : null;
  const shortHistory = Boolean(products && dataSince && dataSince.getTime() > Date.now() - products.days * 86400000);

  return (
    <AdminShell title="Stok Eritme">
      <div className="mb-4">
        <h2 className="flex items-center gap-2 text-lg font-bold"><Flame size={20} /> Stok Eritme — Nakit Satış</h2>
        <p className="text-sm text-slate-500">Satmayan malları, bağladığı parayı ve zararsız nakit fiyatını gösterir. Bu ekran hiçbir fiyatı değiştirmez, pazaryerine bir şey göndermez.</p>
      </div>

      <form className="grid gap-3 rounded-md border border-line bg-white p-4 text-sm sm:grid-cols-2 lg:grid-cols-6" onSubmit={(e) => { e.preventDefault(); load(); }}>
        <label>Son kaç gün
          <select className="field mt-1" value={days} onChange={(e) => setDays(e.target.value)}>{[30, 60, 90, 180, 365].map((d) => <option key={d} value={d}>{d} gün</option>)}</select>
        </label>
        <label>En fazla satış
          <select className="field mt-1" value={maxSold} onChange={(e) => setMaxSold(e.target.value)}>{[0, 1, 2, 3, 5].map((d) => <option key={d} value={d}>{d === 0 ? 'Hiç satmayan' : `${d} adet ve altı`}</option>)}</select>
        </label>
        <label>Mağaza
          <select className="field mt-1" value={store} onChange={(e) => setStore(e.target.value)}><option value="ALL">Tümü</option><option value="ERHAN">Erhan Flowers</option><option value="FLORA">Flora Yapay Çiçek</option></select>
        </label>
        <label>Site fiyatından indirim %<input className="field mt-1" inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} /></label>
        <label>En az kâr %<input className="field mt-1" inputMode="decimal" value={minProfit} onChange={(e) => setMinProfit(e.target.value)} /></label>
        <label className="flex items-center gap-2 lg:mt-5"><input type="checkbox" checked={includePassive} onChange={(e) => setIncludePassive(e.target.checked)} /> Pasif ilanlar da</label>
        <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-6">
          {QUICK.map(([label, value]) => <button key={label} type="button" disabled={busy} className={`btn ${q === value ? 'btn-primary' : 'btn-secondary'}`} onClick={() => { setQ(value); load(value); }}>{label}</button>)}
          <input className="field min-w-[180px] flex-1" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ürün, kod veya kategori (virgülle birden çok)" />
          <button className="btn btn-primary" type="submit" disabled={busy}><RefreshCw size={16} className={busy ? 'animate-spin' : ''} /> Listele</button>
        </div>
      </form>

      {message && <p role="status" className="mt-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900">{message}</p>}
      {shortHistory && <p className="mt-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900">ERP&apos;deki pazaryeri siparişleri {date(products?.dataSince ?? null)} tarihinde başlıyor. Daha eski satışlar görünmediği için bazı ürünler satmamış gibi çıkabilir.</p>}

      {cards && products && (
        <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            ['Depodaki mal (maliyet)', money(cards.totalValue)],
            [`${cards.days} gündür hareketsiz mal`, money(cards.deadValue)],
            ['Listelenen ilan', String(products.total)],
            ['Maliyeti girilmemiş ilan / kart', `${products.withoutCost} / ${cards.withoutCost}`],
          ].map(([label, value]) => <div key={label} className="rounded-md border border-line bg-white p-3"><p className="text-xs text-slate-500">{label}</p><p className="text-lg font-bold">{value}</p></div>)}
        </div>
      )}

      <div className="mt-4 flex gap-2">
        <button type="button" className={`btn ${tab === 'products' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setTab('products')}>Satılacak ürünler</button>
        <button type="button" className={`btn ${tab === 'cards' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setTab('cards')}>Depodaki hareketsiz mal</button>
      </div>

      {tab === 'products' && products && (
        <>
          <p className="mt-3 text-xs text-slate-500">
            Aynı malzeme birden çok ilanda kullanılabildiği için ürünlerdeki &quot;bağlı para&quot; birbirine eklenmez; gerçek toplam yukarıdaki stok kartı tutarıdır.
            {products.skippedNew > 0 && ` Son ${products.days} günde açılan ${products.skippedNew} ilan listeye alınmadı.`}
          </p>
          <div className="mt-2 overflow-x-auto rounded-md border border-line bg-white">
            <table className="w-full min-w-[900px] text-sm">
              <thead className="bg-slate-50 text-left text-xs text-slate-500"><tr>
                <th className="p-2">Seç</th><th className="p-2">Ürün</th><th className="p-2 text-right">Adet</th><th className="p-2 text-right">Satış</th><th className="p-2 text-right">Bağlı para</th><th className="p-2 text-right">Site fiyatı</th><th className="p-2 text-right">Zararsız en düşük</th><th className="p-2 text-right">Nakit fiyat (elden)</th><th className="p-2 text-right">Kargo bizden</th>
              </tr></thead>
              <tbody>
                {products.rows.map((r) => {
                  const below = r.floor !== null && priceOf(r) > 0 && priceOf(r) < r.floor;
                  return (
                    <tr key={r.variantId} className="border-t border-line align-top">
                      <td className="p-2"><input type="checkbox" aria-label={`${r.productName} seç`} checked={selected.has(r.variantId)} onChange={() => toggle(r.variantId)} /></td>
                      <td className="p-2"><div className="flex gap-2"><Thumb src={r.imageUrl} alt={r.productName} /><div className="min-w-0">
                        <p className="font-medium">{r.productName}</p>
                        <p className="text-xs text-slate-500">{STORE_LABEL[r.store] ?? r.store}{r.passive ? ' · pasif' : ''} · {r.modelCode ?? '—'} · {r.barcode}</p>
                        {STATUS_NOTE[r.priceStatus] && <p className="text-xs text-amber-800">{STATUS_NOTE[r.priceStatus]}</p>}
                        {r.costSuspicious && <p className="text-xs text-red-700">Maliyet çok düşük görünüyor, reçete eksik olabilir</p>}
                        {r.costDraft && <p className="text-xs text-slate-500">Reçete taslak, onaylanmamış</p>}
                      </div></div></td>
                      <td className="p-2 text-right">{r.quantity}<p className={`text-xs ${r.quantitySource === 'LISTING' ? 'text-amber-800' : 'text-slate-500'}`}>{SOURCE_LABEL[r.quantitySource]}</p></td>
                      <td className="p-2 text-right">{num(r.soldQuantity)}<p className="text-xs text-slate-500">son: {date(r.lastSoldAt)}</p></td>
                      <td className="p-2 text-right">{r.cost > 0 ? money(r.tiedMoney) : '—'}</td>
                      <td className="p-2 text-right">{r.sitePrice > 0 ? money(r.sitePrice) : '—'}</td>
                      <td className="p-2 text-right">{money(r.floor)}</td>
                      <td className="p-2 text-right">
                        <input aria-label={`${r.productName} nakit fiyatı`} className={`field w-28 text-right font-semibold ${below ? 'border-red-500 text-red-700' : ''}`} inputMode="decimal" value={prices[r.variantId] ?? (r.cashPrice === null ? '' : String(r.cashPrice))} placeholder="Yazın" onChange={(e) => setPrices((p) => ({ ...p, [r.variantId]: e.target.value }))} />
                        {below ? <p className="text-xs text-red-700">Zararına</p> : r.profit !== null && prices[r.variantId] === undefined ? <p className="text-xs text-slate-500">kalan {money(r.profit)}</p> : null}
                      </td>
                      <td className="p-2 text-right">{r.cashPriceShipped !== null ? money(r.cashPriceShipped) : <span className="text-xs text-slate-500">kargo gideri girilmemiş</span>}</td>
                    </tr>
                  );
                })}
                {!products.rows.length && <tr><td colSpan={9} className="p-4 text-center text-slate-500">Bu ayarlarla satmayan ürün bulunamadı.</td></tr>}
              </tbody>
            </table>
          </div>
          {products.total > products.rows.length && <p className="mt-2 text-xs text-slate-500">İlk {products.rows.length} / {products.total} ürün gösteriliyor, arama ile daraltın.</p>}

          <div className="mt-4 rounded-md border border-line bg-white p-4 text-sm">
            <h3 className="font-bold">Instagram / WhatsApp metni ({chosen.length} ürün seçili)</h3>
            <p className="text-xs text-slate-500">Elden teslim fiyatları yazılır. Kargo sizden olacaksa fiyatı tabloda &quot;Kargo bizden&quot; tutarına çıkarın. Paylaşmadan önce elde olan adedi sayın.</p>
            <label className="mt-2 block">Metnin sonu<textarea className="field mt-1" rows={4} value={footer} onChange={(e) => setFooter(e.target.value)} /></label>
            <button type="button" className="btn btn-primary mt-2" disabled={!chosen.length} onClick={makeText}>Metni hazırla</button>
            {text && <><textarea aria-label="Hazır metin" className="field mt-3" rows={12} value={text} onChange={(e) => setText(e.target.value)} />
              <p className="text-xs text-slate-500">{text.length} / 2.200 karakter{text.length > 2200 ? ' — Instagram sınırını aşıyor, ürün azaltın' : ''}</p>
              <button type="button" className="btn btn-secondary mt-2" onClick={copy}><Copy size={16} /> Kopyala</button></>}
          </div>
        </>
      )}

      {tab === 'cards' && cards && (
        <>
          <p className="mt-3 text-xs text-slate-500">Son {cards.days} günde çıkışı veya satışı olmayan stok kartları. Tutar, KDV hariç alış maliyetidir.</p>
          <div className="mt-2 overflow-x-auto rounded-md border border-line bg-white">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="bg-slate-50 text-left text-xs text-slate-500"><tr><th className="p-2">Stok kartı</th><th className="p-2 text-right">Stok</th><th className="p-2 text-right">Birim maliyet</th><th className="p-2 text-right">Bağlı para</th><th className="p-2 text-right">Son çıkış</th><th className="p-2 text-right">Kullanan ilan</th></tr></thead>
              <tbody>
                {cards.rows.map((r) => (
                  <tr key={r.id} className="border-t border-line align-top">
                    <td className="p-2"><div className="flex gap-2"><Thumb src={r.imageUrl} alt={r.name} /><div><p className="font-medium">{r.name}</p><p className="text-xs text-slate-500">{[r.category, r.sku].filter(Boolean).join(' · ')}</p></div></div></td>
                    <td className="p-2 text-right">{num(r.quantity)} {r.unit}</td>
                    <td className="p-2 text-right">{r.unitCost > 0 ? `${num(r.unitCost)} ₺` : 'girilmemiş'}</td>
                    <td className="p-2 text-right font-semibold">{r.unitCost > 0 ? money(r.value) : '—'}</td>
                    <td className="p-2 text-right">{date(r.lastUsedAt)}</td>
                    <td className="p-2 text-right">{r.productCount || 'yok'}</td>
                  </tr>
                ))}
                {!cards.rows.length && <tr><td colSpan={6} className="p-4 text-center text-slate-500">Hareketsiz stok kartı yok.</td></tr>}
              </tbody>
            </table>
          </div>
          {cards.total > cards.rows.length && <p className="mt-2 text-xs text-slate-500">İlk {cards.rows.length} / {cards.total} kart gösteriliyor.</p>}
        </>
      )}
    </AdminShell>
  );
}
