'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Eye, RefreshCw, Ruler, Save } from 'lucide-react';
import { AdminShell } from '@/components/AdminShell';
import { api, apiFileUrl } from '@/lib/api';
import { bambooCoverBlob, drawBambooPackCover } from '@/lib/bamboo-pack-cover';

type SendStatusPlatform = { platform: string; ok: boolean; state: string; message?: string };
type SendStatusRow = { variantId: number; key: string; modelCode: string | null; pack: number; size: number; platforms: SendStatusPlatform[] };
type Listing = {
  variantId: number;
  barcode: string;
  modelCode: string | null;
  productName: string;
  status: string;
  size: number | null;
  pack: number;
  trendyolSalePrice: number;
  n11SalePrice: number;
  hepsiburadaSalePrice: number;
  stockQuantity: number;
  imageCount: number;
  trendyolProductUrl: string | null;
  sold: number;
  favorites: number;
  ratings: number;
  statsSyncedAt: string | null;
  channels: Record<string, 'SUCCESS' | 'FAILED'>;
  assigned?: string | null;
  reason?: string;
  suggestion?: string | null;
  image?: string | null;
};

type RefPoint = { price: number; count: number; estimated: boolean };

type Row = {
  key: string;
  pack: number;
  size: number;
  leaves: number;
  stemCost: number;
  unitCost: number;
  leafTotal: number;
  material: number;
  materialManual: boolean;
  labor: number;
  overhead: number;
  expense: number;
  leafExtra: number;
  cost: number;
  profit: number;
  desi: number;
  shipping: number;
  shippingFrom: 'TRENDYOL' | 'TRENDYOL_EST' | 'TABLE' | 'MANUAL';
  shop: number;
  site: number;
  costPrice: number;
  floorPrice: number;
  market: RefPoint | null;
  ours: RefPoint | null;
  source: 'MANUAL' | 'MARKET' | 'OURS' | 'COST';
  marketplace: number;
  perPiece: number;
  floored: boolean;
  adjusted: boolean;
  marginPercent: number | null;
  state: 'MISSING' | 'EXISTS' | 'DUPLICATE' | 'OPENED_BEFORE' | 'CODE_TAKEN';
  willOpen: boolean;
  plannedModelCode: string | null;
  listings: Listing[];
  priceUpdates: Array<{ variantId: number; modelCode: string | null; status: string; current: number; next: number; changePercent: number | null }>;
  currentPrice: number;
  changePercent: number | null;
};

/** Ocak 2027 tek fiyat listesi (kullanıcı onayı 02.01.2027): her pazaryerinde bu fiyat, site = %25 altı. Sadece Erhan. */
const PRICE_LIST_2027_01: Record<string, number> = {
  '10-50': 719, '10-60': 799, '10-70': 869, '10-80': 939, '10-90': 1019, '10-100': 1079, '10-110': 1149,
  '10-120': 1219, '10-130': 1319, '10-140': 1479, '10-150': 1649, '10-160': 1699, '10-170': 1749, '10-180': 1799,
  '10-190': 1849, '10-200': 1899, '10-210': 1999, '10-220': 2099, '10-230': 2199, '10-240': 2299, '10-250': 2399,
  '5-50': 449, '5-60': 499, '5-70': 539, '5-80': 579, '5-90': 619, '5-100': 649, '5-110': 689,
  '5-120': 729, '5-130': 789, '5-140': 879, '5-150': 969, '5-160': 999, '5-170': 1029, '5-180': 1059,
  '5-190': 1089, '5-200': 1129, '5-210': 1189, '5-220': 1249, '5-230': 1309, '5-240': 1369, '5-250': 1429,
};

type Pack = { count: number; boxWidthCm: number; boxHeightCm: number; packLabor: number; packOverhead: number; packExpense: number };

type Settings = {
  stemRefLength: number;
  stemRefPrice: number;
  topLeaves: number;
  leafEveryCm: number;
  leafCost: number;
  laborPerLeaf: number;
  overheadPerLeaf: number;
  expensePerLeaf: number;
  costBasis: 'PACK' | 'LEAF';
  packs: Pack[];
  boxExtraCm: number;
  commissionPercent: number;
  shippingCost: number;
  shippingSource: 'MANUAL' | 'TRENDYOL';
  cargoTable: Record<string, number>;
  profitMarginPercent: number;
  minMarginPercent: number;
  vatPercent: number;
  priceSource: 'AUTO' | 'MARKET' | 'OURS' | 'COST';
  marketOffsetPercent: number;
  oursOffsetPercent: number;
  leaves: Record<string, number>;
  prices: Record<string, number>;
  costs: Record<string, number>;
  templateVariantId: number | null;
  floraTemplateVariantId?: number | null;
  assign: Record<string, string>;
  notBamboo: number[];
};

type MarketItem = { name: string; brand: string | null; seller: string | null; price: number; size: number; pack: number; url: string | null; favorites: number };

type Preview = {
  days: number;
  settings: Settings;
  summary: {
    rows: number; packs: number[]; exists: number; missing: number; duplicate: number; listings: number; seriesListings: number; others: number;
    priceUpdates: number; priceUp: number; priceDropOver10: number; floored: number; statsOldest: string | null; statsMissing: number;
    template: { variantId: number; modelCode: string | null; productName: string; favorites: number; sold: number; imageCount: number; images: string[]; manual: boolean } | null;
    codePattern: string | null;
  };
  market: { fetchedAt: string; keywords: string[]; failed: string[]; count: number; items: MarketItem[] } | null;
  cargo: { fetchedAt: string; days: number; invoices: number; shipments: number; errors: string[]; points: Array<{ x: number; y: number; count: number }> } | null;
  rows: Row[];
  others: Listing[];
  excluded: Array<{ variantId: number; productName: string; modelCode: string | null; reason: string; manual?: boolean; image?: string | null }>;
  templates: Listing[];
};

const SIZES = Array.from({ length: 21 }, (_, i) => 50 + i * 10);
const PLATFORMS = ['TRENDYOL', 'HEPSIBURADA', 'N11', 'TRENDRUM', 'PAZARAMA', 'IDEFIX'];
const SHORT: Record<string, string> = { TRENDYOL: 'TY', HEPSIBURADA: 'HB', N11: 'N11', TRENDRUM: 'TR', PAZARAMA: 'PZ', IDEFIX: 'İD' };
const SOURCE_LABEL: Record<Row['source'], string> = { MANUAL: 'elle', MARKET: 'piyasa', OURS: 'bizim fiyat', COST: 'maliyet zinciri' };
const CARGO_LABEL: Record<Row['shippingFrom'], string> = { TRENDYOL: 'TY', TRENDYOL_EST: 'TY*', TABLE: 'tarife', MANUAL: 'elle' };

const money = (v: number) => (v > 0 ? `${Number(v).toLocaleString('tr-TR', { maximumFractionDigits: 2 })} ₺` : '—');
const date = (v: string | null) => (v ? new Date(v).toLocaleString('tr-TR') : '—');

type NumKey = Exclude<keyof Settings, 'priceSource' | 'shippingSource' | 'leaves' | 'prices' | 'costs' | 'packs' | 'cargoTable' | 'costBasis'>;
const COST_FIELDS: Array<[NumKey, string]> = [
  ['stemRefLength', 'Referans gövde boyu (cm)'],
  ['stemRefPrice', 'Referans gövde adet maliyeti (₺)'],
  ['leafEveryCm', 'Gövdede kaç cm\'de 1 yaprak'],
  ['topLeaves', 'Tepede (ikili) yaprak'],
  ['leafCost', 'Yaprak başı maliyet (₺)'],
];
const LEAF_EXTRA_FIELDS: Array<[NumKey, string]> = [
  ['laborPerLeaf', 'İşçilik (₺ / yaprak)'],
  ['overheadPerLeaf', 'Genel gider (₺ / yaprak)'],
  ['expensePerLeaf', 'Masraf (₺ / yaprak)'],
];
const PRICE_FIELDS: Array<[NumKey, string]> = [
  ['profitMarginPercent', 'Kâr % (dükkan)'],
  ['commissionPercent', 'E-ticaret komisyonu %'],
  ['vatPercent', 'KDV %'],
  ['minMarginPercent', 'En düşük kâr % (alt sınır)'],
  ['marketOffsetPercent', 'Piyasaya göre % (−5 = %5 altı)'],
  ['oursOffsetPercent', 'Mevcut fiyatımıza göre %'],
];

const STATE: Record<Row['state'], { label: string; cls: string }> = {
  MISSING: { label: 'Eksik — açılacak', cls: 'text-amber-600' },
  EXISTS: { label: 'Var — fiyatı düzeltilecek', cls: 'text-emerald-600' },
  DUPLICATE: { label: '2+ ilan — fiyatları düzeltilecek', cls: 'text-red-600' },
  OPENED_BEFORE: { label: 'Daha önce açıldı — açılmaz', cls: 'text-slate-600' },
  CODE_TAKEN: { label: 'Model kodu kullanımda — açılmaz', cls: 'text-slate-600' },
};

function ListingCell({ l }: { l: Listing }) {
  return (
    <div className="mb-1">
      <Link className="text-emerald-700 underline" href={`/products?variantId=${l.variantId}`} target="_blank">{l.modelCode || l.barcode}</Link>
      <span className={`ml-1 text-xs ${l.status === 'ACTIVE' ? 'text-emerald-600' : 'text-slate-400'}`}>{l.status === 'ACTIVE' ? 'Satışta' : l.status}</span>
      <div className="max-w-[240px] truncate text-xs text-slate-500" title={l.productName}>{l.productName}</div>
    </div>
  );
}

function Channels({ l }: { l: Listing }) {
  return (
    <div className="flex flex-wrap gap-1">
      {PLATFORMS.map((p) => {
        const s = l.channels[p];
        const cls = s === 'SUCCESS' ? 'bg-emerald-100 text-emerald-700' : s === 'FAILED' ? 'bg-red-100 text-red-700' : 'bg-slate-100 text-slate-400';
        return <span key={p} className={`rounded px-1 text-[10px] font-semibold ${cls}`} title={`${p}: ${s === 'SUCCESS' ? 'gönderildi' : s === 'FAILED' ? 'hata' : 'gönderilmedi'}`}>{SHORT[p]}</span>;
      })}
    </div>
  );
}

function Ref({ r }: { r: RefPoint | null }) {
  if (!r) return <>—</>;
  return <span className={r.estimated ? 'italic text-slate-400' : ''} title={r.estimated ? 'Bu boyda veri yok — komşu boylardan tahmin' : `${r.count} ilanın medyanı`}>{money(r.price)}{r.estimated ? '*' : ''}</span>;
}

const cargoTableText = (t: Record<string, number>) => Object.entries(t).sort((a, b) => Number(a[0]) - Number(b[0])).map(([d, v]) => `${d}:${v}`).join(', ');
const parseCargoTable = (text: string) => Object.fromEntries(
  text.split(/[,;\n]+/).map((p) => p.split(/[:=]/).map((x) => x.trim())).filter(([d, v]) => Number(d) > 0 && Number(String(v).replace(',', '.')) > 0)
    .map(([d, v]) => [String(Math.trunc(Number(d))), Number(String(v).replace(',', '.'))]),
);

type OpenedItem = { key: string; pack: number; size: number; variantId: number; modelCode: string | null; productName: string; barcode: string; status: string; price: number; images: string[]; hasCover: boolean };
type BulkStatus = { running: boolean; total: number; done: number; ok: number; failed: number; errors: string[] };
type SendResult = { id: number; platform: string; ok: boolean; errorMessage?: string };
const SEND_PLATFORMS: Record<Store, string[]> = { ERHAN: ['TRENDYOL', 'HEPSIBURADA', 'N11'], FLORA: ['TRENDYOL', 'HEPSIBURADA', 'N11', 'TRENDRUM'] };
type Store = 'ERHAN' | 'FLORA';
const STORE_NAME: Record<Store, string> = { ERHAN: 'Erhan Flowers', FLORA: 'Flora Yapay Çiçek' };
type ImagesInfo = {
  candidates: Array<{ variantId: number; modelCode: string | null; productName: string; sold: number; image: string; images: string[] }>;
  templateImages: string[];
  uploads?: string[];
  collage: string | null;
  collageSources: number[];
  common: string[];
  appliedAt: string | null;
  existing: Array<{ variantId: number; pack: number; size: number; modelCode: string | null; status: string }>;
};

/** Sunucu hız sınırı (dakikada 30 istek): "Too Many Requests" gelirse bekleyip tekrar dener. */
async function apiRetry<T>(path: string, init: Parameters<typeof api>[1], onWait?: (sec: number) => void): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try { return await api<T>(path, init); }
    catch (e) {
      if (attempt >= 5 || !/too many|429|throttl/i.test((e as Error).message)) throw e;
      const sec = 20 + attempt * 10;
      onWait?.(sec);
      await new Promise((r) => setTimeout(r, sec * 1000));
    }
  }
}

/** 4. Uygula: eksikleri aç → ölçülü kapak → pazaryerine gönder · var olanların fiyatını düzelt. */
function ApplyPanel({ store, missing, priceUpdates, manualKeys, days, saveSettings, savePriceList, reload }: { store: Store; missing: number; priceUpdates: number; manualKeys: string[]; days: number; saveSettings: () => Promise<void>; savePriceList: () => Promise<void>; reload: () => Promise<void> }) {
  const [onlyManual, setOnlyManual] = useState(true);
  const manualCount = manualKeys.length;
  const limitToList = onlyManual && manualCount > 0;
  const platforms = SEND_PLATFORMS[store];
  const [opened, setOpened] = useState<OpenedItem[]>([]);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [sendStatus, setSendStatus] = useState<SendStatusRow[] | null>(null);
  const [skipPlats, setSkipPlats] = useState<string[]>([]);
  const [bulk, setBulk] = useState<BulkStatus | null>(null);
  const [info, setInfo] = useState<ImagesInfo | null>(null);
  const [pick, setPick] = useState<number[]>([]);
  const [includeExisting, setIncludeExisting] = useState(false);
  const [appliedIds, setAppliedIds] = useState<number[]>([]);
  const [commonFrom, setCommonFrom] = useState<number | null>(null);
  const [upPick, setUpPick] = useState<string[]>([]);
  // Kendi kapakların: dosya → boy (addan tahmin, elle değişir), hangi pakete uygulanacağı
  const [coverFiles, setCoverFiles] = useState<Array<{ file: File; url: string; size: number | null }>>([]);
  const [withCollage, setWithCollage] = useState(false); // yüklenen fotoğraflarla birlikte kolaj 2. görsel olsun mu
  const [coverPack, setCoverPack] = useState<'ALL' | '5' | '10'>('10'); // yüklenen fotoğraflardan seçilenler (sırasıyla)

  const loadOpened = async () => {
    try { setOpened((await api<{ items: OpenedItem[] }>(`/product-center/bamboo-series/opened?store=${store}`)).items); } catch { /* ilk açılışta boş */ }
  };
  const loadInfo = async () => {
    try {
      const r = await api<ImagesInfo>('/product-center/bamboo-series/images/info', { method: 'POST', json: { days, store } });
      setInfo(r);
      setPick((p) => (p.length ? p : r.collageSources.length ? r.collageSources : r.candidates.slice(0, 4).map((c) => c.variantId)));
    } catch { /* bilgi alınamadı */ }
  };
  useEffect(() => { void loadOpened(); void loadInfo(); }, []);

  async function openMissing() {
    const what = limitToList ? `Fiyat listesindeki ${manualCount} satırdan eksik olanlar` : `${missing} eksik ilan`;
    if (!window.confirm(`${STORE_NAME[store]}: ${what} açılacak (sadece ERP'de, pazaryerine henüz gitmez). Devam edilsin mi?`)) return;
    setBusy('open'); setErrors([]); setNote('Fiyat ayarları kaydediliyor ve ilanlar açılıyor…');
    try {
      await saveSettings();
      const r = await api<{ created: unknown[]; errors: string[] }>('/product-center/bamboo-series/open', { method: 'POST', json: { days, store, ...(limitToList ? { keys: manualKeys } : {}) } });
      setErrors(r.errors);
      setNote(`${r.created.length} ilan açıldı${r.errors.length ? `, ${r.errors.length} hata` : ''}. Sıradaki adım: Ölçülü kapakları yap.`);
      await loadOpened();
      await reload();
    } catch (e) { setNote((e as Error).message); } finally { setBusy(''); }
  }

  async function makeCovers() {
    const targets = opened.filter((o) => !o.hasCover);
    if (!targets.length) { setNote('Tüm açılan ilanların kapağı zaten var.'); return; }
    setBusy('cover'); setErrors([]);
    const { ok, errs } = await drawCovers(targets);
    setErrors(errs);
    setNote(`${ok} ilana ölçülü kapak eklendi (ilk görsel).${errs.length ? ` ${errs.length} hata.` : ''} Sıradaki adım: Kolaj ve ortak görseller.`);
    await loadOpened();
    setBusy('');
  }

  async function drawCovers(targets: OpenedItem[], prefix = '') {
    const errs: string[] = [];
    const failedIds: number[] = [];
    const covers: Record<string, string> = {};
    let ok = 0;
    for (const o of targets) {
      setNote(`${prefix}Ölçülü kapak ${ok + errs.length + 1} / ${targets.length} (${o.size} cm, ${o.pack} adet)…`);
      try {
        const blob = await bambooCoverBlob(await drawBambooPackCover({ size: o.size, pack: o.pack, theme: store }));
        const data = new FormData();
        data.append('file', new File([blob], `bambu-${o.size}-${o.pack}.jpg`, { type: 'image/jpeg' }));
        const out = await apiRetry<{ imagePath: string }>(`/production-costs/variants/${o.variantId}/image`, { method: 'POST', body: data }, (sec) => setNote(`Sunucu yoğun, ${sec} sn bekleniyor, sonra devam…`));
        covers[String(o.variantId)] = out.imagePath;
        ok += 1;
      } catch (e) { errs.push(`${o.modelCode ?? o.key}: ${(e as Error).message}`); failedIds.push(o.variantId); }
    }
    // Kapaklar kaydedilir; ortak görseller (kolaj) uygulandıysa kapak + ortak liste yeniden yazılır
    if (ok) {
      try {
        await apiRetry('/product-center/bamboo-series/images', { method: 'POST', json: info?.common.length ? { store, covers, variantIds: Object.keys(covers).map(Number) } : { store, covers, recordOnly: true } });
      } catch (e) { errs.push(`Kapak kaydı: ${(e as Error).message}`); }
    }
    return { ok, errs, failedIds };
  }

  function pickCoverFiles(files: FileList | null) {
    if (!files?.length) return;
    const next = Array.from(files).map((file) => {
      const nums = (file.name.match(/\d{2,3}/g) ?? []).map(Number).filter((n) => n >= 50 && n <= 250 && n % 10 === 0);
      return { file, url: URL.createObjectURL(file), size: nums[0] ?? null };
    });
    setCoverFiles((c) => [...c, ...next]);
  }

  /**
   * Tek düğme (sadece Erhan): liste fiyatlarını kaydet → eksikleri aç → kapaksızlara ölçülü kapak → var olanların fiyatı
   * → sadece gitmemiş platformlara gönder. Yarıda kalırsa tekrar basılır: yapılmış adımlar atlanır, ilan ikinci kez açılmaz.
   */
  async function runAll() {
    const keys = Object.keys(PRICE_LIST_2027_01);
    if (!window.confirm(`Listedeki ${keys.length} bambu paketinin eksik ilanları açılacak ve ${platforms.join(', ')} hesaplarına gönderilecek. Satışta olanların fiyatı da bağlı tüm pazaryerlerinde listeye çekilecek. Devam edilsin mi?`)) return;
    setBusy('all'); setErrors([]); setSendStatus(null);
    const errs: string[] = [];
    const summary: string[] = [];
    const wait = (sec: number) => setNote(`Sunucu yoğun, ${sec} sn bekleniyor, sonra devam…`);
    const post = <T,>(path: string, json: unknown) => apiRetry<T>(path, { method: 'POST', json }, wait);
    try {
      setNote('1/5 Fiyat listesi kaydediliyor…');
      await savePriceList();
      const plan = await post<Preview>('/product-center/bamboo-series/preview', { days, store });
      const listed = plan.rows.filter((r) => keys.includes(r.key));
      const wrong = listed.filter((r) => r.marketplace !== PRICE_LIST_2027_01[r.key]);
      if (wrong.length || listed.length !== keys.length) throw new Error(`Fiyat listesi kaydedilemedi (${wrong.length || keys.length - listed.length} satır farklı). Hiçbir şey açılmadı.`);

      const toOpen = listed.filter((r) => r.willOpen).map((r) => r.key);
      let created = 0;
      for (let i = 0; i < toOpen.length; i += 8) {
        setNote(`2/5 İlanlar açılıyor… ${i} / ${toOpen.length}`);
        const out = await post<{ created: unknown[]; errors: string[] }>('/product-center/bamboo-series/open', { days, store, keys: toOpen.slice(i, i + 8) });
        created += out.created.length;
        errs.push(...out.errors);
      }
      summary.push(`${created} yeni ilan açıldı`);
      // Satırın ilanı var ama satışta değil: açılmaz (mükerrer olmasın), fiyatı da gitmez → kullanıcıya söylenir
      for (const r of listed) {
        if (r.state === 'CODE_TAKEN') errs.push(`${r.size} cm ${r.pack}'li: model kodu başka kayıtta, ilan açılmadı`);
        else if (r.state === 'OPENED_BEFORE') errs.push(`${r.size} cm ${r.pack}'li: daha önce açılmış ama adı/eşleşmesi değişmiş, kontrol edin`);
        else if (r.listings.length && !r.listings.some((l) => l.status === 'ACTIVE')) errs.push(`${r.size} cm ${r.pack}'li: ilanı var ama satışta değil (${r.listings[0].modelCode || r.listings[0].barcode})`);
      }

      const items = (await apiRetry<{ items: OpenedItem[] }>(`/product-center/bamboo-series/opened?store=${store}`, {}, wait)).items.filter((o) => o.status === 'ACTIVE');
      const cover = await drawCovers(items.filter((o) => !o.hasCover), '3/5 ');
      errs.push(...cover.errs);
      if (cover.ok) summary.push(`${cover.ok} ölçülü kapak yapıldı`);

      // Fiyat gönderimden ÖNCE: eski fiyatla açılmış ilan pazaryerine eski fiyatla gitmesin
      if (listed.some((r) => r.priceUpdates.some((u) => u.status === 'ACTIVE' && Math.abs(u.next - u.current) >= 1))) {
        setNote('4/5 Satıştaki ilanların fiyatı düzeltiliyor…');
        await post('/product-center/bamboo-series/apply-prices', { days, store, onlyManual: true });
        for (;;) {
          await new Promise((res) => setTimeout(res, 4000));
          const st = await apiRetry<BulkStatus>('/products/bulk-price/status', {}, wait);
          setNote(`4/5 Satıştaki ilanların fiyatı: ${st.done} / ${st.total}`);
          if (!st.running) { summary.push(`${st.ok} ilanın fiyatı güncellendi`); errs.push(...(st.errors ?? [])); break; }
        }
      }

      setNote('5/5 Gönderilecek ilanlar hazırlanıyor…');
      const noCover = new Set(cover.failedIds);
      const before = (await post<{ rows: SendStatusRow[] }>('/product-center/bamboo-series/send-status', { store })).rows;
      const jobs = items.filter((o) => !noCover.has(o.variantId)).flatMap((o) => {
        const sent = before.find((x) => x.variantId === o.variantId)?.platforms ?? [];
        const plats = platforms.filter((p) => { const st = sent.find((x) => x.platform === p); return !st || st.state === 'FAILED' || st.state === 'REJECTED'; });
        return plats.length ? [{ o, plats }] : [];
      });
      let ok = 0;
      let bad = 0;
      for (const [i, { o, plats }] of jobs.entries()) {
        setNote(`5/5 Pazaryerlerine gönderiliyor… ${i + 1} / ${jobs.length} (${o.size} cm, ${o.pack}'li)`);
        try {
          const { results } = await post<{ results: SendResult[] }>('/publishing/send', { variantIds: [o.variantId], platforms: plats });
          for (const x of results) { if (x.ok) ok += 1; else { bad += 1; errs.push(`${o.modelCode ?? o.key} · ${x.platform}: ${x.errorMessage ?? 'hata'}`); } }
        } catch (e) { bad += plats.length; errs.push(`${o.modelCode ?? o.key}: ${(e as Error).message}`); }
      }
      summary.push(`${ok} gönderim başarılı${bad ? `, ${bad} hatalı` : ''}`);
      setNote(`Bitti: ${summary.join(' · ')}. Pazaryeri onayı birkaç saat sürebilir; sonucu "Gönderim sonucunu kontrol et" ile gör.${errs.length ? ' Kırmızı listeye bak; düğmeye tekrar basınca sadece eksik kalanlar denenir.' : ''}`);
    } catch (e) {
      setNote(`Yarıda kaldı: ${(e as Error).message}${summary.length ? ` (Yapılanlar: ${summary.join(' · ')})` : ''} — düğmeye tekrar bas, kaldığı yerden devam eder.`);
    } finally {
      setErrors(errs);
      await loadOpened();
      await reload();
      setBusy('');
    }
  }

  async function uploadOwnCovers() {
    const jobs = coverFiles.flatMap((f) => (f.size == null ? [] : opened.filter((o) => o.size === f.size && (coverPack === 'ALL' || String(o.pack) === coverPack)).map((o) => ({ f, o }))));
    const noSize = coverFiles.filter((f) => f.size == null).length;
    if (noSize) { setNote(`${noSize} fotoğrafın boyu seçilmedi — her fotoğrafın altından boyunu seçin.`); return; }
    if (!jobs.length) { setNote('Bu boylarda açılmış ilan yok (önce A adımı).'); return; }
    if (!window.confirm(`${jobs.length} ilanın 1. görseli (kapak) yüklediğin fotoğrafla değişecek. Devam edilsin mi?`)) return;
    setBusy('owncover'); setErrors([]);
    const errs: string[] = [];
    const covers: Record<string, string> = {};
    let ok = 0;
    for (const { f, o } of jobs) {
      setNote(`Kapak yükleniyor ${ok + errs.length + 1} / ${jobs.length} (${o.size} cm, ${o.pack}'li)…`);
      try {
        const data = new FormData();
        data.append('file', f.file, f.file.name);
        const out = await apiRetry<{ imagePath: string }>(`/production-costs/variants/${o.variantId}/image`, { method: 'POST', body: data }, (sec) => setNote(`Sunucu yoğun, ${sec} sn bekleniyor, sonra devam…`));
        covers[String(o.variantId)] = out.imagePath;
        ok += 1;
      } catch (e) { errs.push(`${o.modelCode ?? o.key}: ${(e as Error).message}`); }
    }
    if (ok) {
      try {
        await api('/product-center/bamboo-series/images', { method: 'POST', json: info?.common.length ? { store, covers, variantIds: Object.keys(covers).map(Number) } : { store, covers, recordOnly: true } });
      } catch (e) { errs.push(`Kapak kaydı: ${(e as Error).message}`); }
    }
    setErrors(errs);
    setNote(`${ok} ilana kendi kapağın yüklendi (1. görsel).${errs.length ? ` ${errs.length} hata.` : ''} Kalan boylar için B adımı çizilmiş kapak yapar.`);
    setCoverFiles([]);
    await loadOpened();
    setBusy('');
  }

  async function resetImages() {
    const n = opened.length + (includeExisting ? info?.existing.length ?? 0 : 0);
    if (!window.confirm(`${STORE_NAME[store]}: bu serideki ${n} ilanın TÜM görselleri silinecek (kapaklar + ortak fotoğraflar). Sonra B2/B ve C ile baştan yükleyeceksin. Pazaryerine bir şey gitmez. Devam edilsin mi?`)) return;
    setBusy('reset'); setErrors([]);
    try {
      const r = await api<{ cleared: number }>('/product-center/bamboo-series/images/reset', { method: 'POST', json: { store, includeExisting, days } });
      setUpPick([]); setWithCollage(false);
      setNote(`${r.cleared} ilanın görselleri silindi. Şimdi: B2 (kendi kapakların) → B (kalanlar) → C (ortak fotoğraflar) → D (gönder).`);
      await loadOpened(); await loadInfo();
    } catch (e) { setNote((e as Error).message); } finally { setBusy(''); }
  }

  // Tek ilana kendi kapağını yükle (1. görsel olur)
  async function uploadOneCover(o: OpenedItem, file: File | undefined) {
    if (!file) return;
    setBusy('owncover'); setErrors([]); setNote(`${o.size} cm ${o.pack}'li kapak yükleniyor…`);
    try {
      const data = new FormData();
      data.append('file', file, file.name);
      const out = await apiRetry<{ imagePath: string }>(`/production-costs/variants/${o.variantId}/image`, { method: 'POST', body: data }, (sec) => setNote(`Sunucu yoğun, ${sec} sn bekleniyor…`));
      const covers = { [String(o.variantId)]: out.imagePath };
      await api('/product-center/bamboo-series/images', { method: 'POST', json: info?.common.length ? { store, covers, variantIds: [o.variantId] } : { store, covers, recordOnly: true } });
      setNote(`${o.modelCode ?? o.key}: kapak yüklendi.`);
      await loadOpened();
    } catch (e) { setNote((e as Error).message); } finally { setBusy(''); }
  }

  async function checkSendStatus() {
    setBusy('status'); setNote('Pazaryeri sonuçları sorgulanıyor (Trendyol onayı dahil)…');
    try {
      const r = await api<{ rows: SendStatusRow[] }>('/product-center/bamboo-series/send-status', { method: 'POST', json: { store } });
      setSendStatus(r.rows);
      setNote('');
    } catch (e) { setNote((e as Error).message); } finally { setBusy(''); }
  }

  // only: sadece bu ilanlar; perItem: ilan başına sadece bu platformlar (tekrar gönderimde gidenlere tekrar gitmesin)
  async function sendAll(only?: number[], perItem?: Record<number, string[]>) {
    const ids = only ?? Array.from(new Set([...opened.map((o) => o.variantId), ...appliedIds]));
    if (!ids.length) return;
    const noCover = opened.filter((o) => ids.includes(o.variantId) && !o.hasCover).length;
    if (noCover && !window.confirm(`${noCover} ilanın ölçülü kapağı yok. Yine de gönderilsin mi?`)) return;
    const platSummary = perItem ? 'sadece gitmediği platformlar' : platforms.join(', ');
    if (!noCover && !window.confirm(`${ids.length} ilan ${STORE_NAME[store]} hesaplarına (${platSummary}) gönderilecek. Devam edilsin mi?`)) return;
    setBusy('send'); setErrors([]);
    const all: SendResult[] = [];
    // Tek tek gönderilir: 2'şerli istek 4 platformla Cloudflare'in 100 sn sınırını aşıp yarıda kalabiliyordu
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i];
      const plats = perItem?.[id] ?? platforms;
      if (!plats.length) continue;
      setNote(`Gönderiliyor… ${i + 1} / ${ids.length}`);
      let results: SendResult[] | null = null;
      for (let attempt = 0; attempt < 2 && !results; attempt += 1) {
        try { results = (await apiRetry<{ results: SendResult[] }>('/publishing/send', { method: 'POST', json: { variantIds: [id], platforms: plats } }, (sec) => setNote(`Sunucu yoğun, ${sec} sn bekleniyor, sonra devam…`))).results; }
        catch (e) { if (attempt === 1) results = plats.map((platform) => ({ id, platform, ok: false, errorMessage: `Bağlantı hatası: ${(e as Error).message}` })); }
      }
      all.push(...results!);
    }
    const bad = all.filter((r) => !r.ok);
    const code = new Map<number, string>([...(info?.existing ?? []).map((x) => [x.variantId, x.modelCode ?? `${x.pack}-${x.size}`] as [number, string]), ...opened.map((o) => [o.variantId, o.modelCode ?? o.key] as [number, string])]);
    setErrors(bad.map((r) => `${code.get(r.id) ?? r.id} · ${r.platform}: ${r.errorMessage ?? 'hata'}`));
    setBusy('');
    if (sendStatus) await checkSendStatus();
    setNote(`Gönderim bitti: ${all.length - bad.length} başarılı, ${bad.length} hatalı. Trendyol/HB onayı birkaç dakika sürebilir; sonucu "Gönderim sonucunu kontrol et" ile görün.`);
  }

  async function makeCollage(fromUploads = false) {
    setBusy('collage'); setErrors([]); setNote('Kolaj hazırlanıyor…');
    try {
      const json = fromUploads ? { images: upPick.slice(0, 4), store } : { variantIds: pick, store };
      const r = await api<{ imagePath: string }>('/product-center/bamboo-series/collage', { method: 'POST', json });
      setNote('Kolaj hazır. Aşağıdaki sırayı kontrol edip "Görselleri uygula"ya basın.');
      setInfo((i) => (i ? { ...i, collage: r.imagePath, collageSources: fromUploads ? [] : pick } : i));
      if (fromUploads) setWithCollage(true);
    } catch (e) { setNote((e as Error).message); } finally { setBusy(''); }
  }

  async function uploadPhotos(files: FileList | null) {
    if (!files?.length) return;
    setBusy('upload'); setErrors([]); setNote(`${files.length} fotoğraf yükleniyor…`);
    try {
      const data = new FormData();
      Array.from(files).slice(0, 10).forEach((f) => data.append('files', f));
      const r = await api<{ uploads: string[]; added: string[] }>(`/product-center/bamboo-series/images/upload?store=${store}`, { method: 'POST', body: data });
      setInfo((i) => (i ? { ...i, uploads: r.uploads } : i));
      setUpPick((p) => Array.from(new Set([...p, ...r.added])).slice(0, 5));
      setNote(`${r.added.length} fotoğraf yüklendi. Kolaj için 2–4 tanesini seçili bırakıp "Fotoğraflardan kolaj yap"a basın (isteğe bağlı), sonra "Görselleri uygula".`);
    } catch (e) { setNote((e as Error).message); } finally { setBusy(''); }
  }

  async function removePhoto(path: string) {
    try {
      const r = await api<{ uploads: string[] }>('/product-center/bamboo-series/images/upload/remove', { method: 'POST', json: { store, path } });
      setInfo((i) => (i ? { ...i, uploads: r.uploads } : i));
      setUpPick((p) => p.filter((x) => x !== path));
    } catch (e) { setNote((e as Error).message); }
  }

  // Ortak görseller (2. görselden sonrası): kendi fotoğrafların seçiliyse onlar (+ varsa kolaj),
  // değilse kolaj + seçilen bambu ilanının görselleri (varsayılan: kolajın 1. karesi)
  const useUploads = upPick.length > 0;
  const commonSource = info?.candidates.find((c) => c.variantId === (commonFrom ?? pick[0])) ?? null;
  const commonList = useUploads
    ? Array.from(new Set([...(withCollage && info?.collage ? [info.collage] : []), ...upPick])).slice(0, 5)
    : info?.collage ? Array.from(new Set([info.collage, ...(commonSource?.images ?? [])])).slice(0, 5) : [];

  async function applyImages() {
    const n = opened.length + (includeExisting ? info?.existing.length ?? 0 : 0);
    if (!window.confirm(`${n} ilanın görselleri değişecek: 1. görsel kendi kapağı, sonrası herkeste aynı (${commonList.length} görsel). Pazaryerine henüz gitmez. Devam edilsin mi?`)) return;
    setBusy('images'); setErrors([]);
    try {
      const r = await api<{ updated: number; variantIds: number[] }>('/product-center/bamboo-series/images', { method: 'POST', json: { common: commonList, includeExisting, days, store } });
      setAppliedIds(r.variantIds);
      setNote(`${r.updated} ilanın görselleri güncellendi. Sıradaki adım: Pazaryerlerine gönder.`);
      await loadOpened(); await loadInfo();
    } catch (e) { setNote((e as Error).message); } finally { setBusy(''); }
  }

  async function applyPrices() {
    const scope = onlyManual && manualCount > 0 ? `Sadece elle fiyat yazılan ${manualCount} satırın ilanları` : `${priceUpdates} var olan ilanın tamamı`;
    if (!window.confirm(`${scope} tablodaki "yeni fiyat"a çekilecek ve pazaryerlerine gönderilecek. Toplu Zam ekranından geri alınabilir. Devam edilsin mi?`)) return;
    setBusy('price'); setErrors([]); setNote('Fiyatlar güncelleniyor…');
    try {
      await saveSettings();
      await api('/product-center/bamboo-series/apply-prices', { method: 'POST', json: { days, store, onlyManual: limitToList } });
      for (;;) {
        await new Promise((r) => setTimeout(r, 2000));
        const st = await api<BulkStatus>('/products/bulk-price/status');
        setBulk(st);
        setNote(`Fiyat gönderimi: ${st.done} / ${st.total} (${st.ok} başarılı, ${st.failed} hatalı)`);
        if (!st.running) { setErrors(st.errors ?? []); break; }
      }
      setNote((n) => `${n} — bitti. Geri almak için: Ürünler → Toplu Zam / İndirim → "Son işlemi geri al".`);
      await reload();
    } catch (e) { setNote((e as Error).message); } finally { setBusy(''); }
  }

  const covered = opened.filter((o) => o.hasCover).length;
  const step = 'rounded-md border border-line bg-white p-3';
  return (
    <div className="mt-4 rounded-md border-2 border-emerald-600 bg-emerald-50/40 p-4 text-sm">
      <div className={`mb-2 rounded-md px-3 py-2 text-base font-bold text-white ${store === 'FLORA' ? 'bg-pink-600' : 'bg-emerald-700'}`}>
        Şu an çalışılan mağaza: {STORE_NAME[store]} {store === 'FLORA' ? '' : '— Flora için sayfanın en üstünden "Flora Yapay Çiçek"e bas'}
      </div>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <div className="text-base font-bold">4. Uygula — sırayla basın</div>
        {opened.length > 0 && (
          <button type="button" className="rounded-md border border-red-600 px-3 py-1 text-sm font-semibold text-red-700 hover:bg-red-50" disabled={!!busy} onClick={() => void resetImages()}>
            {busy === 'reset' ? 'Siliniyor…' : 'Tüm görselleri sil, baştan yükle'}
          </button>
        )}
      </div>
      {store === 'ERHAN' && (
        <div className="mb-3 rounded-md border-2 border-amber-500 bg-amber-50 p-3">
          <div className="font-bold">Hepsini tek seferde yap</div>
          <div className="my-1 text-xs text-slate-600">50–250 cm, 5&apos;li ve 10&apos;lu 42 paket: eksik ilanları açar, ölçülü kapağını yapar, {platforms.join(', ')} hesaplarına gönderir ve satıştakilerin fiyatını listeye çeker. Site %25 altında kalır. Bitene kadar bu sayfayı kapatma.</div>
          <button type="button" className="btn btn-primary w-full" disabled={!!busy} onClick={() => void runAll()}>{busy === 'all' ? 'Yapılıyor…' : 'Hepsini aç ve aynı fiyatla gönder'}</button>
          {busy === 'all' && note && <div className="mt-2 font-medium">{note}</div>}
        </div>
      )}
      <div className="mb-3 text-xs text-slate-600">Adım adım yapmak istersen: önce yukarıdaki ayarlarla tablodaki fiyatları kontrol edin. Butonlar fiyat ayarlarını da kaydeder.</div>
      <div className="grid gap-3 md:grid-cols-4">
        <div className={step}>
          <div className="font-semibold">A) Eksik ilanları aç</div>
          <div className="my-1 text-xs text-slate-500">{missing} eksik boy × paket. Sadece ERP&apos;de açılır.</div>
          {manualCount > 0 && (
            <label className="mb-1 flex items-center gap-1 text-xs"><input type="checkbox" checked={onlyManual} onChange={(e) => setOnlyManual(e.target.checked)} /> Sadece fiyat listesindeki ({manualCount} satır) eksikler</label>
          )}
          <button type="button" className="btn btn-primary w-full !py-1 text-sm" disabled={!!busy || missing === 0} onClick={() => void openMissing()}>{busy === 'open' ? 'Açılıyor…' : limitToList ? 'Listedeki eksikleri aç' : `${missing} ilanı aç`}</button>
        </div>
        <div className={step}>
          <div className="font-semibold">B) Ölçülü kapakları yap</div>
          <div className="my-1 text-xs text-slate-500">Açılan {opened.length} ilan, {covered} tanesinin kapağı var. Her boya ayrı ölçülü görsel.</div>
          <button type="button" className="btn btn-primary w-full !py-1 text-sm" disabled={!!busy || opened.length === covered} onClick={() => void makeCovers()}>{busy === 'cover' ? 'Hazırlanıyor…' : `${opened.length - covered} kapak yap`}</button>
        </div>
        <div className={step}>
          <div className="font-semibold">D) Pazaryerlerine gönder</div>
          <div className="my-1 text-xs text-slate-500">Açılan {opened.length} ilan{appliedIds.length ? ' + görseli değişenler' : ''} → {platforms.join(', ')}.</div>
          <button type="button" className="btn btn-primary w-full !py-1 text-sm" disabled={!!busy || opened.length === 0} onClick={() => void sendAll()}>{busy === 'send' ? 'Gönderiliyor…' : `${new Set([...opened.map((o) => o.variantId), ...appliedIds]).size} ilanı gönder`}</button>
          <button type="button" className="btn mt-1 w-full !py-1 text-sm" disabled={!!busy || opened.length === 0} onClick={() => void checkSendStatus()}>{busy === 'status' ? 'Sorgulanıyor…' : 'Gönderim sonucunu kontrol et'}</button>
        </div>
        <div className={step}>
          <div className="font-semibold">E) Var olanların fiyatını düzelt</div>
          <div className="my-1 text-xs text-slate-500">{priceUpdates} aktif ilan yeni fiyata çekilir ve gönderilir (geri alınabilir).</div>
          {manualCount > 0 && (
            <label className="mb-1 flex items-center gap-1 text-xs"><input type="checkbox" checked={onlyManual} onChange={(e) => setOnlyManual(e.target.checked)} /> Sadece elle fiyat yazılan {manualCount} satır (A ve E adımları; diğer boy/paketlere dokunma)</label>
          )}
          <button type="button" className="btn btn-primary w-full !py-1 text-sm" disabled={!!busy || priceUpdates === 0} onClick={() => void applyPrices()}>{busy === 'price' ? (bulk ? `${bulk.done} / ${bulk.total}` : 'Başlıyor…') : `${priceUpdates} fiyatı güncelle`}</button>
        </div>
      </div>
      <div className={`${step} mt-3`}>
        <div className="font-semibold">B2) Kendi kapaklarını yükle (boya göre) — isteğe bağlı, B yerine</div>
        <div className="my-1 text-xs text-slate-500">Hazır ölçülü fotoğrafların varsa (ör. &quot;210 cm&quot; yazan) seç: dosya adındaki boy otomatik okunur, okunamazsa altından seç. O boydaki ilanların 1. görseli bu fotoğraf olur. Fotoğrafta kaç bambu varsa ona uygun paketi seç.</div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="btn btn-primary inline-block cursor-pointer !py-1 text-sm">
            Kapak fotoğrafı seç
            <input type="file" accept="image/jpeg,image/png,image/webp" multiple className="hidden" disabled={!!busy} onChange={(e) => { pickCoverFiles(e.target.files); e.target.value = ''; }} />
          </label>
          <label className="text-xs">Uygulanacak paket:{' '}
            <select className="field !inline-block !w-auto !py-0.5 text-xs" value={coverPack} onChange={(e) => setCoverPack(e.target.value as 'ALL' | '5' | '10')}>
              <option value="10">Sadece 10&apos;lu</option>
              <option value="5">Sadece 5&apos;li</option>
              <option value="ALL">İkisi de</option>
            </select>
          </label>
          {coverFiles.length > 0 && <button type="button" className="btn btn-primary !py-1 text-sm" disabled={!!busy} onClick={() => void uploadOwnCovers()}>{busy === 'owncover' ? 'Yükleniyor…' : `${coverFiles.length} kapağı ilanlara yükle`}</button>}
          {coverFiles.length > 0 && <button type="button" className="text-xs text-red-600 underline" onClick={() => setCoverFiles([])}>temizle</button>}
        </div>
        {coverFiles.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2">
            {coverFiles.map((f, i) => (
              <div key={f.url} className="text-center text-[11px]">
                <img src={f.url} alt="" className="h-24 w-24 rounded border border-line object-cover" />
                <select className="field !inline-block !w-auto !py-0 text-[11px]" value={f.size ?? ''} onChange={(e) => setCoverFiles((c) => c.map((x, j) => (j === i ? { ...x, size: e.target.value ? Number(e.target.value) : null } : x)))}>
                  <option value="">boy?</option>
                  {Array.from({ length: 21 }, (_, k) => 50 + k * 10).map((n) => <option key={n} value={n}>{n} cm</option>)}
                </select>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className={`${step} mt-3`}>
        <div className="font-semibold">C) Ortak görseller — 2., 3., 4. görsel</div>
        <div className="my-1 text-xs text-slate-500">
          Her ilanda <b>1. görsel kendi ölçülü kapağı</b>; 2. görselden sonrası <b>herkeste aynı</b>. Aşağıdan kendi fotoğraflarını yükle, sırayla seç, &quot;Görselleri uygula&quot;ya bas.
        </div>
        {!info ? <div className="text-xs text-slate-400">Yükleniyor…</div> : (
          <>
            <div className="mb-3 rounded border border-dashed border-pink-400 bg-pink-50/40 p-2">
              <div className="text-sm font-semibold">Kendi fotoğrafların {store === 'FLORA' ? '(Flora için önerilen — Erhan fotoğrafı kullanma)' : ''}</div>
              <div className="mb-1 text-xs text-slate-500">Bambu fotoğraflarını yükle (en fazla 10 tane bir seferde). Seçili olanlar her ilanda kapaktan sonra <b>aynı sırayla</b> görünür (en fazla 5). Fotoğrafa basınca seçilir / seçim kalkar.</div>
              <label className="btn btn-primary inline-block cursor-pointer !py-1 text-sm">
                {busy === 'upload' ? 'Yükleniyor…' : 'Fotoğraf yükle'}
                <input type="file" accept="image/jpeg,image/png,image/webp" multiple className="hidden" disabled={!!busy} onChange={(e) => { void uploadPhotos(e.target.files); e.target.value = ''; }} />
              </label>
              {(info.uploads ?? []).length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {(info.uploads ?? []).map((u) => {
                    const idx = upPick.indexOf(u);
                    return (
                      <div key={u} className="relative text-center text-[11px]">
                        <button type="button" onClick={() => setUpPick((p) => (idx >= 0 ? p.filter((x) => x !== u) : p.length >= 5 ? p : [...p, u]))}
                          className={`block rounded border p-0.5 ${idx >= 0 ? 'border-pink-600 ring-2 ring-pink-500' : 'border-line opacity-60'}`}>
                          <img src={apiFileUrl(u)} alt="" className="h-24 w-24 object-cover" />
                        </button>
                        <div>{idx >= 0 ? `${idx + 1}. seçili` : 'seçili değil'}</div>
                        <button type="button" className="absolute right-0 top-0 rounded bg-white/90 px-1 text-red-600" title="Listeden kaldır" onClick={() => void removePhoto(u)}>×</button>
                      </div>
                    );
                  })}
                </div>
              )}
              {upPick.length > 0 && info.collage && (
                <label className="mt-2 flex items-center gap-1 text-xs">
                  <input type="checkbox" checked={withCollage} onChange={(e) => setWithCollage(e.target.checked)} />
                  Kolajı da ekle (2. görsel kolaj olur, seçtiğin fotoğraflar 3. sıradan başlar)
                </label>
              )}
              {upPick.length >= 2 && (
                <button type="button" className="btn mt-2 !py-1 text-sm" disabled={!!busy} onClick={() => void makeCollage(true)}>{busy === 'collage' ? 'Hazırlanıyor…' : `Fotoğraflardan kolaj yap (ilk ${Math.min(4, upPick.length)}) — isteğe bağlı`}</button>
              )}
            </div>
            {info.candidates.length > 0 && (
            <details className="mt-1">
              <summary className="cursor-pointer text-xs font-semibold text-slate-600">İsteğe bağlı: mağazanın çok satan ilanlarından kolaj yap ({info.candidates.length} ilan) — kendi fotoğraflarını kullanıyorsan açma</summary>
            <div className="mt-2 grid grid-cols-3 gap-2 md:grid-cols-6">
              {info.candidates.map((c) => {
                const on = pick.includes(c.variantId);
                return (
                  <button key={c.variantId} type="button" onClick={() => setPick((p) => (on ? p.filter((x) => x !== c.variantId) : p.length >= 4 ? p : [...p, c.variantId]))}
                    className={`rounded border p-1 text-left text-[11px] ${on ? 'border-emerald-600 ring-2 ring-emerald-500' : 'border-line opacity-70'}`}>
                    <img src={apiFileUrl(c.image)} alt="" className="h-24 w-full object-cover" />
                    <div className="line-clamp-2">{c.productName}</div>
                    <div className="font-semibold">{c.sold} satış {on ? `· ${pick.indexOf(c.variantId) + 1}. kare` : ''}</div>
                  </button>
                );
              })}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button type="button" className="btn btn-primary !py-1 text-sm" disabled={!!busy || pick.length < 2} onClick={() => void makeCollage()}>{busy === 'collage' ? 'Hazırlanıyor…' : `Kolajı yap (${pick.length} ilan)`}</button>
            </div>
            </details>
            )}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1 text-xs">
                <input type="checkbox" checked={includeExisting} onChange={(e) => setIncludeExisting(e.target.checked)} />
                Var olan {info.existing.length} seri ilanına da uygula (onların 1. görseli kendi görseli kalır)
              </label>
            </div>
            {commonList.length > 0 && (
              <div className="mt-2">
                {!useUploads && <label className="mb-1 block text-xs">3. görselden sonrası şu ilanın görselleri:{' '}
                  <select className="field !inline-block !w-auto !py-0.5 text-xs" value={commonSource?.variantId ?? ''} onChange={(e) => setCommonFrom(Number(e.target.value))}>
                    {info.candidates.map((c) => <option key={c.variantId} value={c.variantId}>{c.productName} ({c.images.length} görsel)</option>)}
                  </select>
                </label>}
                <div className="text-xs text-slate-500">Her ilanda görsel sırası:</div>
                <div className="mt-1 flex flex-wrap items-end gap-2">
                  <div className="flex h-24 w-24 items-center justify-center rounded border border-dashed border-emerald-600 text-center text-[11px]">1. kendi ölçülü kapağı</div>
                  {commonList.map((img, i) => (
                    <div key={img} className="text-center text-[11px]"><img src={apiFileUrl(img)} alt="" className="h-24 w-24 rounded border border-line object-cover" />{i + 2}. {img === info.collage ? 'kolaj' : 'ortak'}</div>
                  ))}
                </div>
                <button type="button" className="btn btn-primary mt-2 !py-1 text-sm" disabled={!!busy || (opened.length === 0 && !includeExisting)} onClick={() => void applyImages()}>{busy === 'images' ? 'Uygulanıyor…' : 'Görselleri uygula'}</button>
                {info.appliedAt && <span className="ml-2 text-xs text-slate-500">Son uygulama: {new Date(info.appliedAt).toLocaleString('tr-TR')}</span>}
              </div>
            )}
          </>
        )}
      </div>
      {note && <div className="mt-3 rounded-md bg-white p-2 font-medium">{note}</div>}
      {sendStatus && (() => {
        const failed = (st?: SendStatusPlatform) => !st || st.state === 'FAILED' || st.state === 'REJECTED';
        const usePlats = platforms.filter((p) => !skipPlats.includes(p));
        const perItem: Record<number, string[]> = {};
        for (const r of sendStatus) {
          const miss = usePlats.filter((p) => failed(r.platforms.find((x) => x.platform === p)));
          if (miss.length) perItem[r.variantId] = miss;
        }
        const retry = Object.keys(perItem).map(Number);
        const label: Record<string, string> = { DONE: 'tamam', PENDING: 'Trendyol işliyor', SENT: 'gönderildi', REJECTED: 'reddedildi', FAILED: 'hata' };
        return (
          <div className="mt-3 rounded-md border border-line p-2">
            <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
              <b>Gönderim sonucu</b>
              <span className="text-xs text-slate-500">&quot;tamam&quot; = Trendyol kabul etti (onay/yayın birkaç saat sürebilir). Kırmızılar gitmedi; nedeni yanında.</span>
              <button type="button" className="btn btn-primary !py-1 text-sm" disabled={!!busy || retry.length === 0} onClick={() => void sendAll(retry, perItem)}>Sadece gitmeyenleri tekrar gönder ({retry.length})</button>
              <span className="text-xs">Dahil:</span>
              {platforms.map((p) => (
                <label key={p} className="flex items-center gap-1 text-xs">
                  <input type="checkbox" checked={!skipPlats.includes(p)} onChange={(e) => setSkipPlats((x) => (e.target.checked ? x.filter((y) => y !== p) : [...x, p]))} />{p}
                </label>
              ))}
            </div>
            <div className="max-h-96 overflow-auto">
              <table className="w-full text-xs">
                <thead><tr className="text-left text-slate-500"><th className="pr-2">İlan</th>{platforms.map((p) => <th key={p} className="pr-2">{p}</th>)}</tr></thead>
                <tbody>
                  {sendStatus.map((r) => (
                    <tr key={r.variantId} className="border-t border-line align-top">
                      <td className="pr-2 font-semibold">{r.modelCode ?? r.key}</td>
                      {platforms.map((p) => {
                        const st = r.platforms.find((x) => x.platform === p);
                        return (
                          <td key={p} className={`pr-2 ${!st ? 'text-slate-400' : failed(st) ? 'text-red-700' : st.state === 'PENDING' ? 'text-amber-700' : 'text-emerald-700'}`}>
                            {!st ? 'gönderilmedi' : label[st.state] ?? st.state}
                            {st && failed(st) && st.message ? <div className="max-w-xs text-[11px]">{st.message}</div> : null}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}
      {errors.length > 0 && <ul className="mt-2 max-h-40 overflow-auto rounded-md bg-red-50 p-2 text-xs text-red-700">{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>}
      {opened.length > 0 && (
        <details className="mt-3" open>
          <summary className="cursor-pointer text-xs font-semibold">Bu seriden açılan ilanlar ({opened.length}) — her ilanın kapağını tek tek &quot;Kapak yükle&quot; ile değiştirebilirsin</summary>
          <div className="mt-2 grid grid-cols-3 gap-2 md:grid-cols-8">
            {opened.map((o) => (
              <div key={o.key} className="rounded border border-line bg-white p-1 text-center text-[11px]">
                {o.images[0] ? <img src={apiFileUrl(o.images[0])} alt="" className="mx-auto h-20 w-20 object-cover" /> : <div className="h-20" />}
                <div className="font-semibold">{o.size} cm · {o.pack}&apos;li</div>
                <div className={o.hasCover ? 'text-emerald-700' : 'text-amber-600'}>{o.hasCover ? 'kapak var' : 'kapak yok'}</div>
                <div>{money(o.price)}</div>
                <label className={`mt-1 block cursor-pointer rounded bg-emerald-700 px-1 py-0.5 text-white ${busy ? 'opacity-50' : ''}`}>
                  Kapak yükle
                  <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" disabled={!!busy} onChange={(e) => { void uploadOneCover(o, e.target.files?.[0]); e.target.value = ''; }} />
                </label>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

export default function BambooSeriesPage() {
  const [form, setForm] = useState<Record<string, string>>({});
  const [priceSource, setPriceSource] = useState<Settings['priceSource']>('COST');
  const [shippingSource, setShippingSource] = useState<Settings['shippingSource']>('TRENDYOL');
  const [packs, setPacks] = useState<Pack[]>([]);
  const [costBasis, setCostBasis] = useState<Settings['costBasis']>('PACK');
  const [costs, setCosts] = useState<Record<string, string>>({});
  const [store, setStore] = useState<Store>('ERHAN');
  const [erhanTemplateId, setErhanTemplateId] = useState<number | null>(null);
  const [floraTemplateId, setFloraTemplateId] = useState<number | null>(null);
  const templateVariantId = store === 'FLORA' ? floraTemplateId : erhanTemplateId;
  const tplKey = store === 'FLORA' ? 'floraTemplateVariantId' : 'templateVariantId';
  const setTemplateVariantId = (id: number | null) => (store === 'FLORA' ? setFloraTemplateId(id) : setErhanTemplateId(id));
  const [assign, setAssign] = useState<Record<string, string>>({});
  const [notBamboo, setNotBamboo] = useState<number[]>([]);
  const [picks, setPicks] = useState<Record<number, { pack: string; size: string }>>({});
  const [boxExtraCm, setBoxExtraCm] = useState('5');
  const [shippingCost, setShippingCost] = useState('');
  const [cargoText, setCargoText] = useState('');
  const [leaves, setLeaves] = useState<Record<number, string>>({});
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [days, setDays] = useState('90');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState<'' | 'preview' | 'save' | 'market' | 'cargo'>('');
  const [message, setMessage] = useState('');
  const [packTab, setPackTab] = useState<number | null>(null);
  const [filter, setFilter] = useState<'ALL' | 'OPEN' | 'UPDATE'>('ALL');
  const [full, setFull] = useState(false);

  const pricing = () => {
    const out: Record<string, unknown> = { priceSource, shippingSource, costBasis, templateVariantId: erhanTemplateId, floraTemplateVariantId: floraTemplateId, assign, notBamboo, packs, boxExtraCm, shippingCost, cargoTable: parseCargoTable(cargoText) };
    for (const [k] of [...COST_FIELDS, ...LEAF_EXTRA_FIELDS, ...PRICE_FIELDS]) if (form[k] !== undefined && form[k] !== '') out[k] = form[k];
    out.leaves = Object.fromEntries(Object.entries(leaves).filter(([, v]) => v !== ''));
    out.prices = Object.fromEntries(Object.entries(prices).filter(([, v]) => v !== '' && Number(v) > 0));
    out.costs = Object.fromEntries(Object.entries(costs).filter(([, v]) => v !== '' && Number(v) > 0));
    return out;
  };

  const applySettings = (s: Settings) => {
    setForm(Object.fromEntries([...COST_FIELDS, ...LEAF_EXTRA_FIELDS, ...PRICE_FIELDS].map(([k]) => [k, String(s[k] ?? '')])));
    setPriceSource(s.priceSource ?? 'COST');
    setShippingSource(s.shippingSource ?? 'TRENDYOL');
    setPacks(s.packs ?? []);
    setCostBasis(s.costBasis ?? 'PACK');
    setErhanTemplateId(s.templateVariantId ?? null);
    setFloraTemplateId(s.floraTemplateVariantId ?? null);
    setAssign(s.assign ?? {});
    setNotBamboo(s.notBamboo ?? []);
    setCosts(Object.fromEntries(Object.entries(s.costs ?? {}).map(([k, v]) => [k, String(v)])));
    setBoxExtraCm(String(s.boxExtraCm ?? 5));
    setShippingCost(String(s.shippingCost ?? ''));
    setCargoText(cargoTableText(s.cargoTable ?? {}));
    setLeaves(Object.fromEntries(Object.entries(s.leaves ?? {}).map(([k, v]) => [Number(k), String(v)])));
    setPrices(Object.fromEntries(Object.entries(s.prices ?? {}).map(([k, v]) => [k, String(v)])));
  };

  async function load(body?: Record<string, unknown>, storeArg: Store = store) {
    setBusy('preview');
    try {
      const result = await api<Preview>('/product-center/bamboo-series/preview', { method: 'POST', json: { days: Number(days) || 90, store: storeArg, ...(body ? { pricing: body } : {}) } });
      setPreview(result);
      if (!body) applySettings(result.settings);
      setPackTab((t) => (t && result.summary.packs.includes(t) ? t : result.summary.packs[result.summary.packs.length - 1] ?? null));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Önizleme alınamadı.');
    } finally {
      setBusy('');
    }
  }

  async function save() {
    setBusy('save');
    try {
      const saved = await api<Settings>('/product-center/bamboo-series/settings', { method: 'POST', json: pricing() });
      applySettings(saved);
      setMessage('Fiyat ayarları kaydedildi. (İlanlara henüz hiçbir şey gönderilmedi.)');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Kaydedilemedi.');
    } finally {
      setBusy('');
    }
  }

  async function refreshMarket() {
    setBusy('market');
    setMessage('Trendyol aramasından piyasa fiyatları çekiliyor (yaklaşık 15–30 sn)...');
    try {
      const r = await api<{ count: number; failed: string[] }>('/product-center/bamboo-series/market/refresh', { method: 'POST', json: {} });
      setMessage(`Piyasa: ${r.count} bambu ilanı bulundu${r.failed.length ? ` — sonuç gelmeyen aramalar: ${r.failed.join(', ')}` : ''}.`);
      setBusy('');
      await load(pricing());
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Piyasa fiyatları çekilemedi.');
      setBusy('');
    }
  }

  async function refreshCargo() {
    setBusy('cargo');
    setMessage('Trendyol kargo faturaları okunuyor (son 90 gün, birkaç dakika sürebilir)...');
    try {
      const r = await api<{ invoices: number; shipments: number; desiPoints: number; errors: string[] }>('/product-center/bamboo-series/cargo/refresh', { method: 'POST', json: { days: 90 } });
      setMessage(`Kargo: ${r.invoices} fatura, ${r.shipments} gönderi, ${r.desiPoints} farklı desi.${r.errors.length ? ` Hata: ${r.errors[0]}` : ''}`);
      setBusy('');
      await load(pricing());
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Kargo verisi çekilemedi.');
      setBusy('');
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const s = preview?.summary;
  const rows = (preview?.rows ?? []).filter((r) => (packTab == null || r.pack === packTab) && (filter === 'ALL' || (filter === 'OPEN' ? r.willOpen : r.priceUpdates.length > 0)));
  const setAssignment = (variantId: number, value: string | null) => {
    const next = { ...assign };
    if (value) next[String(variantId)] = value; else delete next[String(variantId)];
    setAssign(next);
    void load({ ...pricing(), assign: next });
  };
  // "Bambu değil" (areka vb.): hemen kaydedilir; ilan seriye, şablona ve kolaja girmez
  const markNotBamboo = async (variantId: number, value: boolean) => {
    const next = value ? Array.from(new Set([...notBamboo, variantId])) : notBamboo.filter((x) => x !== variantId);
    setNotBamboo(next);
    const body = { ...pricing(), notBamboo: next, ...(value && templateVariantId === variantId ? { [tplKey]: null } : {}) };
    try { await api('/product-center/bamboo-series/settings', { method: 'POST', json: body }); } catch (e) { setMessage((e as Error).message); }
    await load(body);
  };
  const updatePack = (i: number, patch: Partial<Pack>) => setPacks((ps) => ps.map((p, j) => (j === i ? { ...p, ...patch } : p)));

  return (
    <AdminShell title="Bambu Paket Boy Serisi">
      <div className="mb-4">
        <h2 className="flex items-center gap-2 text-lg font-bold"><Ruler size={20} /> Bambu Paket Serisi — 50–250 cm, 10&apos;ar cm · 5&apos;li ve 10&apos;lu</h2>
        <p className="text-sm text-slate-500">
          <b>Önizleme — hiçbir şey göndermez.</b> {STORE_NAME[store]}&apos;taki bambu paket ilanlarını (adında &quot;10 Adet&quot;, &quot;5&apos;li&quot; vb.) boy × paket ile eşleştirir.
          <b> Eksik</b> olanlar açılacak, <b>var olanların</b> fiyatı aynı formülle düzeltilecek; var olan / daha önce açılmış / kodu kullanımda olan satır bir daha açılmaz.
        </p>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2 rounded-md border border-line bg-white p-3">
        <span className="text-sm font-semibold">Mağaza:</span>
        {(['ERHAN', 'FLORA'] as Store[]).map((st) => (
          <button key={st} type="button" disabled={busy !== ''}
            className={`rounded-md border px-3 py-1.5 text-sm ${store === st ? (st === 'FLORA' ? 'border-pink-600 bg-pink-600 text-white' : 'border-emerald-700 bg-emerald-700 text-white') : 'border-line bg-white'}`}
            onClick={() => { if (st !== store) { setStore(st); setPreview(null); void load(pricing(), st); } }}>{STORE_NAME[st]}</button>
        ))}
        {store === 'FLORA' && (
          <span className="text-xs text-slate-600">
            Flora serisi ayrı ilanlar: kod <b>FL-BMB-&lt;boy&gt;-&lt;paket&gt;</b>, Flora barkodu, marka Flora Yapay Çiçek, farklı ad/açıklama. <b>Erhan fotoğrafı kopyalanmaz</b> — kapak (B) ve Flora ilanlarından kolaj (C) ile görsellenir.
            Gönderim Flora hesaplarına: Trendyol, Hepsiburada, N11 ve Trendrum'a aynı anda. Fiyat ayarları iki mağazada ortak.
          </span>
        )}
      </div>

      <div className="rounded-md border border-line bg-white p-4">
        <div className="mb-2 font-semibold">1. Paket giderleri</div>
        <table className="text-sm">
          <thead>
            <tr className="text-left text-xs text-slate-500">
              <th className="pb-1 pr-4">Paket</th>
              {costBasis === 'PACK' && <><th className="pb-1 pr-3">İşçilik ₺</th><th className="pb-1 pr-3">Genel gider ₺</th><th className="pb-1 pr-3">Masraf ₺</th><th className="pb-1 pr-3">Toplam gider</th></>}
              <th className="pb-1 pr-3">Koli kesiti (cm)</th>
            </tr>
          </thead>
          <tbody>
            {packs.map((p, i) => (
              <tr key={i}>
                <td className="py-1 pr-4 font-semibold">{p.count}&apos;li</td>
                {costBasis === 'PACK' && (<>
                  <td className="py-1 pr-3"><input className="field !w-20 !py-1" type="number" min={0} value={p.packLabor} onChange={(e) => updatePack(i, { packLabor: Number(e.target.value) })} /></td>
                  <td className="py-1 pr-3"><input className="field !w-20 !py-1" type="number" min={0} value={p.packOverhead} onChange={(e) => updatePack(i, { packOverhead: Number(e.target.value) })} /></td>
                  <td className="py-1 pr-3"><input className="field !w-20 !py-1" type="number" min={0} value={p.packExpense} onChange={(e) => updatePack(i, { packExpense: Number(e.target.value) })} /></td>
                  <td className="py-1 pr-3 font-semibold">{money((Number(p.packLabor) || 0) + (Number(p.packOverhead) || 0) + (Number(p.packExpense) || 0))}</td>
                </>)}
                <td className="py-1 pr-3 whitespace-nowrap">
                  <input className="field !inline-block !w-16 !py-1" type="number" min={1} value={p.boxWidthCm} onChange={(e) => updatePack(i, { boxWidthCm: Number(e.target.value) })} /> ×{' '}
                  <input className="field !inline-block !w-16 !py-1" type="number" min={1} value={p.boxHeightCm} onChange={(e) => updatePack(i, { boxHeightCm: Number(e.target.value) })} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="mb-2 mt-4 font-semibold">2. Kâr ve kesintiler</div>
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <label className="flex items-center gap-2">Kâr % <input className="field !w-20 !py-1" type="number" value={form['profitMarginPercent'] ?? ''} onChange={(e) => setForm((f) => ({ ...f, profitMarginPercent: e.target.value }))} /></label>
          <label className="flex items-center gap-2">Komisyon % <input className="field !w-20 !py-1" type="number" value={form['commissionPercent'] ?? ''} onChange={(e) => setForm((f) => ({ ...f, commissionPercent: e.target.value }))} /></label>
          <label className="flex items-center gap-2">KDV % <input className="field !w-20 !py-1" type="number" value={form['vatPercent'] ?? ''} onChange={(e) => setForm((f) => ({ ...f, vatPercent: e.target.value }))} /></label>
        </div>

        <div className="mb-2 mt-4 font-semibold">3. Kargo</div>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <select className="field !w-auto !py-1" value={shippingSource} onChange={(e) => setShippingSource(e.target.value as Settings['shippingSource'])}>
            <option value="TRENDYOL">Trendyol kargo faturalarından</option>
            <option value="MANUAL">Elle tarife</option>
          </select>
          {shippingSource === 'TRENDYOL' && (
            <button type="button" className="btn btn-secondary !py-1" onClick={refreshCargo} disabled={busy !== ''}>
              <RefreshCw size={14} /> {busy === 'cargo' ? 'Okunuyor...' : 'Kargo verisini çek'}
            </button>
          )}
          {shippingSource === 'TRENDYOL' && (preview?.cargo?.points.length
            ? <span className="text-xs text-emerald-700">Çekildi: {preview.cargo.shipments} gönderi ({date(preview.cargo.fetchedAt)})</span>
            : <span className="text-xs text-amber-700">Henüz veri yok — aşağıdaki elle tarife kullanılır.</span>)}
        </div>
        {(shippingSource === 'MANUAL' || !preview?.cargo?.points.length) && (
          <label className="mt-2 block text-sm">Desi:₺ tarifesi (ör. 5:120, 14:190, 25:300)
            <input className="field mt-1 !w-96 max-w-full" value={cargoText} onChange={(e) => setCargoText(e.target.value)} placeholder="5:120, 14:190, 25:300" />
          </label>
        )}

        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className="btn btn-secondary" onClick={() => load(pricing())} disabled={busy !== ''}>
            <Eye size={16} /> {busy === 'preview' ? 'Hesaplanıyor...' : 'Hesapla'}
          </button>
          <button type="button" className="btn btn-primary" onClick={save} disabled={busy !== ''}>
            <Save size={16} /> {busy === 'save' ? 'Kaydediliyor...' : 'Ayarları kaydet'}
          </button>
        </div>

        <details className="mt-4 rounded-md border border-line p-3">
          <summary className="cursor-pointer text-sm font-semibold text-slate-600">Gelişmiş ayarlar (malzeme, yaprak, fiyat kaynağı, piyasa)</summary>
          <div className="mt-3 grid gap-3 md:grid-cols-5">
            {COST_FIELDS.map(([key, label]) => (
              <label key={key} className="text-sm">{label}
                <input className="field mt-1" type="number" min={0} value={form[key] ?? ''} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} />
              </label>
            ))}
          </div>
          <div className="mt-1 text-xs text-slate-500">Gövde 200 cm 14 ₺ oranlı; yaprak gövdede her 10 cm&apos;de 1 + tepede 2 (100 cm = 12). Malzeme tabloda satır satır elle de yazılabilir.</div>
          <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
            Giderler:
            <select className="field !w-auto !py-1" value={costBasis} onChange={(e) => setCostBasis(e.target.value as Settings['costBasis'])}>
              <option value="PACK">Paket başına sabit tutar</option>
              <option value="LEAF">Yaprak başına (eski)</option>
            </select>
            {costBasis === 'LEAF' && LEAF_EXTRA_FIELDS.map(([key, label]) => (
              <label key={key} className="flex items-center gap-2">{label}
                <input className="field !w-20 !py-1" type="number" min={0} value={form[key] ?? ''} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} />
              </label>
            ))}
          </div>
          <div className="mt-3 grid gap-3 md:grid-cols-4">
            <label className="text-sm">Fiyat neye göre?
              <select className="field mt-1" value={priceSource} onChange={(e) => setPriceSource(e.target.value as Settings['priceSource'])}>
                <option value="COST">Maliyet zinciri (dükkan → site → e-ticaret)</option>
                <option value="AUTO">Otomatik: piyasa → bizim fiyat → maliyet</option>
                <option value="MARKET">Piyasa fiyatı</option>
                <option value="OURS">Bizim mevcut fiyatımız</option>
              </select>
            </label>
            {PRICE_FIELDS.filter(([k]) => !['profitMarginPercent', 'commissionPercent', 'vatPercent'].includes(k)).map(([key, label]) => (
              <label key={key} className="text-sm">{label}
                <input className="field mt-1" type="number" value={form[key] ?? ''} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} />
              </label>
            ))}
            <label className="text-sm">Koli boyu = bambu boyu + (cm)
              <input className="field mt-1" type="number" min={0} value={boxExtraCm} onChange={(e) => setBoxExtraCm(e.target.value)} />
            </label>
            <label className="text-sm">Tarife yoksa tek kargo tutarı (₺)
              <input className="field mt-1" type="number" min={0} value={shippingCost} onChange={(e) => setShippingCost(e.target.value)} />
            </label>
            <label className="text-sm">Satış dönemi (gün)
              <input className="field mt-1" type="number" min={7} max={365} value={days} onChange={(e) => setDays(e.target.value)} />
            </label>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
            <button type="button" className="btn btn-secondary !py-1" onClick={refreshMarket} disabled={busy !== ''}>
              <RefreshCw size={14} /> {busy === 'market' ? 'Çekiliyor...' : 'Piyasa fiyatlarını çek (Trendyol)'}
            </button>
            <button type="button" className="text-xs text-emerald-700 underline" onClick={() => setPacks((ps) => [...ps, { count: 3, boxWidthCm: 12, boxHeightCm: 12, packLabor: 0, packOverhead: 0, packExpense: 0 }])}>+ paket ekle</button>
            {packs.length > 1 && <button type="button" className="text-xs text-red-600 underline" onClick={() => setPacks((ps) => ps.slice(0, -1))}>son paketi sil</button>}
          </div>
          <div className="mt-2 text-xs text-slate-500">
            Dükkan = maliyet × (1 + kâr) × (1 + KDV) · Site = (dükkan − KDV + kargo) + KDV · E-ticaret = (site − KDV) × (1 + komisyon) + KDV, sonu …9.
          </div>
        </details>
      </div>

      {message && <div className="mt-3 rounded-md border border-line bg-slate-50 p-3 text-sm">{message}</div>}

      {store === 'ERHAN' && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
          <span><b>Ocak 2027 tek fiyat listesi</b> (50–250 cm, 10&apos;lu ve 5&apos;li, 42 satır): her pazaryerinde aynı fiyat, site %25 altı.</span>
          <button type="button" className="btn !py-1 text-sm" onClick={() => { setPrices((m) => ({ ...m, ...Object.fromEntries(Object.entries(PRICE_LIST_2027_01).map(([k, v]) => [k, String(v)])) })); setMessage('Ocak 2027 fiyatları tabloya yazıldı. Kontrol et, sonra E) adımında "Sadece elle fiyat yazılan satırlar" işaretliyken fiyatları güncelle.'); }}>Fiyatları tabloya doldur</button>
        </div>
      )}

      {s && <ApplyPanel key={store} store={store} missing={s.missing} priceUpdates={s.priceUpdates} manualKeys={Object.entries(prices).filter(([, v]) => Number(v) > 0).map(([k]) => k)} days={Number(days) || 90} saveSettings={async () => { await api('/product-center/bamboo-series/settings', { method: 'POST', json: pricing() }); }} savePriceList={async () => {
        const body = pricing();
        await api('/product-center/bamboo-series/settings', { method: 'POST', json: { ...body, prices: { ...(body.prices as Record<string, string>), ...PRICE_LIST_2027_01 } } });
      }} reload={() => load()} />}

      {s && (
        <div className="mt-4 grid gap-2 text-sm md:grid-cols-5">
          <button type="button" onClick={() => setFilter('OPEN')} className={`rounded-md border p-3 text-left ${filter === 'OPEN' ? 'border-emerald-500' : 'border-line'} bg-white`}><div className="text-xs text-slate-500">Eksik — açılacak</div><div className="text-xl font-bold text-amber-600">{s.missing}</div></button>
          <button type="button" onClick={() => setFilter('UPDATE')} className={`rounded-md border p-3 text-left ${filter === 'UPDATE' ? 'border-emerald-500' : 'border-line'} bg-white`}><div className="text-xs text-slate-500">Fiyatı düzeltilecek ilan</div><div className="text-xl font-bold text-emerald-700">{s.priceUpdates}</div></button>
          <div className="rounded-md border border-line bg-white p-3"><div className="text-xs text-slate-500">Zam / %10+ indirim</div><div className="text-xl font-bold">{s.priceUp} / <span className="text-red-600">{s.priceDropOver10}</span></div></div>
          {s.duplicate > 0 && <div className="rounded-md border border-line bg-white p-3"><div className="text-xs text-slate-500">Aynı satırda 2+ ilan</div><div className="text-xl font-bold text-red-600">{s.duplicate}</div></div>}
          <button type="button" onClick={() => setFilter('ALL')} className={`rounded-md border p-3 text-left ${filter === 'ALL' ? 'border-emerald-500' : 'border-line'} bg-white`}><div className="text-xs text-slate-500">Seri dışı bambu ilanı</div><div className="text-xl font-bold">{s.others}</div></button>
        </div>
      )}

      {preview && !preview.market && <div className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">Piyasa fiyatı henüz çekilmedi — &quot;Piyasa fiyatlarını çek&quot;e basın.</div>}
      {s && (
        <div className="mt-3 rounded-md border border-line bg-slate-50 p-3 text-xs text-slate-600">
          {s.template
            ? <>Eksik ilanlar <b>{s.template.modelCode}</b> — {s.template.productName} ({s.template.sold} satış, {s.template.favorites} favori, {s.template.imageCount} görsel{s.template.manual ? ', elle seçildi' : ', en çok satan tekli bambu'}) ilanının görselleriyle, model kodu <b>{s.codePattern}</b> ile açılacak. Her boya ayrıca ölçülü kapak eklenecek. </>
            : <>Görsel şablonu olacak bambu ilanı bulunamadı. </>}
          {s.template && s.template.images.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {s.template.images.slice(0, 8).map((src, i) => (
                <a key={i} href={apiFileUrl(src)} target="_blank" rel="noreferrer">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={apiFileUrl(src)} alt={`Şablon görseli ${i + 1}`} className="h-20 w-20 rounded border border-line bg-white object-contain" />
                </a>
              ))}
            </div>
          )}
          Favori sayıları en eski güncelleme: {date(s.statsOldest)}{s.statsMissing ? `, hiç çekilmemiş ${s.statsMissing} ilan` : ''} — Pazar Zekâsı → Ürün Performansı&apos;ndan senkronlayın.
        </div>
      )}

      {preview && (
        <div className="mt-4 rounded-md border border-line bg-white p-4">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            {s?.packs.map((p) => (
              <button key={p} type="button" onClick={() => setPackTab(p)} className={`rounded-md border px-3 py-1 text-sm font-semibold ${packTab === p ? 'border-emerald-500 bg-emerald-50' : 'border-line'}`}>{p}&apos;li paket</button>
            ))}
            <span className="ml-2 text-xs text-slate-500">{rows.length} satır{filter !== 'ALL' ? ` · filtre: ${filter === 'OPEN' ? 'açılacaklar' : 'fiyatı düzeltilecekler'}` : ''}</span>
            {filter !== 'ALL' && <button type="button" className="text-xs text-emerald-700 underline" onClick={() => setFilter('ALL')}>hepsini göster</button>}
            <label className="ml-auto flex items-center gap-1 text-xs text-slate-600"><input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} /> Tüm sütunlar (yaprak, dükkan, site, piyasa…)</label>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-slate-500">
                  <th className="py-2 pr-3">Boy</th><th className="pr-3">Durum</th><th className="pr-3">İlan</th>
                  {full && <th className="pr-3">Yaprak</th>}
                  <th className="pr-3">Maliyet</th>
                  {full && <><th className="pr-3">Malzeme (elle)</th><th className="pr-3">+ Kâr</th></>}
                  <th className="pr-3">Kargo</th>
                  {full && <><th className="pr-3">Dükkan</th><th className="pr-3">Site</th><th className="pr-3">E-ticaret (maliyetten)</th><th className="pr-3">Bizim</th><th className="pr-3">Piyasa</th></>}
                  <th className="pr-3">Yeni fiyat</th>
                  {full && <th className="pr-3">Adet başı</th>}
                  <th className="pr-3">Kâr</th><th className="pr-3">Şu an → yeni</th>
                  {full && <th>Platformlar</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const main = r.listings[0];
                  return (
                    <tr key={r.key} className={`border-b align-top ${r.willOpen ? 'bg-amber-50/40' : ''}`}>
                      <td className="py-2 pr-3 font-semibold">{r.size} cm</td>
                      <td className={`pr-3 text-xs ${STATE[r.state].cls}`}>{STATE[r.state].label}</td>
                      <td className="pr-3">{r.listings.length ? r.listings.map((l) => (
                        <div key={l.variantId}>
                          <ListingCell l={l} />
                          <div className="-mt-1 mb-1 text-[10px]">
                            {l.assigned ? <span className="mr-2 text-sky-700">elle eşleştirildi</span> : null}
                            <button type="button" className="text-red-600 underline" disabled={busy !== ''} onClick={() => setAssignment(l.variantId, 'OUT')}>plandan çıkar</button>
                            {l.assigned ? <button type="button" className="ml-2 text-slate-500 underline" disabled={busy !== ''} onClick={() => setAssignment(l.variantId, null)}>eşleştirmeyi kaldır</button> : null}
                          </div>
                        </div>
                      )) : r.plannedModelCode ? <span className="text-xs text-slate-500">yeni: {r.plannedModelCode}</span> : '—'}</td>
                      {full && (
                        <td className="pr-3">
                          <input className="field !w-16 !py-1" type="number" min={0} placeholder={String(r.leaves)} value={leaves[r.size] ?? ''} onChange={(e) => setLeaves((m) => ({ ...m, [r.size]: e.target.value }))} />
                        </td>
                      )}
                      <td className="pr-3 whitespace-nowrap" title={`Malzeme ${money(r.material)} (bambu başı ${money(r.unitCost)} × ${r.pack}) + işçilik ${money(r.labor)} + genel gider ${money(r.overhead)} + masraf ${money(r.expense)}`}>
                        <span className="font-semibold">{money(r.cost)}</span>
                        <div className="text-[10px] text-slate-400">malzeme {money(r.material)} + gider {money(r.leafExtra)}</div>
                      </td>
                      {full && (<>
                        <td className="pr-3">
                          <input className="field !w-24 !py-1" type="number" min={0} placeholder={String(r.material)} value={costs[r.key] ?? ''} onChange={(e) => setCosts((m) => ({ ...m, [r.key]: e.target.value }))} />
                        </td>
                        <td className="pr-3 whitespace-nowrap">{money(r.profit)}</td>
                      </>)}
                      <td className="pr-3 whitespace-nowrap">{money(r.shipping)}<div className="text-[10px] text-slate-500">{r.desi} desi · {CARGO_LABEL[r.shippingFrom]}</div></td>
                      {full && (<>
                        <td className="pr-3 whitespace-nowrap">{money(r.shop)}</td>
                        <td className="pr-3 whitespace-nowrap">{money(r.site)}</td>
                        <td className="pr-3 whitespace-nowrap">{money(r.costPrice)}<div className="text-[10px] text-slate-400">alt sınır {money(r.floorPrice)}</div></td>
                        <td className="pr-3 whitespace-nowrap"><Ref r={r.ours} /></td>
                        <td className="pr-3 whitespace-nowrap"><Ref r={r.market} /></td>
                      </>)}
                      <td className="pr-3">
                        <input className="field !w-24 !py-1 font-semibold" type="number" min={0} placeholder={r.marketplace ? String(r.marketplace) : ''} value={prices[r.key] ?? ''} onChange={(e) => setPrices((m) => ({ ...m, [r.key]: e.target.value }))} />
                        <div className="text-[10px] text-slate-500">{SOURCE_LABEL[r.source]}{r.floored ? ' · alt sınıra çekildi' : ''}{r.adjusted ? ' · küçük boya eşitlendi' : ''}</div>
                      </td>
                      {full && <td className="pr-3 whitespace-nowrap">{money(r.perPiece)}</td>}
                      <td className={`pr-3 whitespace-nowrap ${r.marginPercent != null && r.marginPercent < 20 ? 'text-red-600' : ''}`}>{r.marginPercent == null ? '—' : `%${r.marginPercent}`}</td>
                      <td className="pr-3 whitespace-nowrap text-xs">
                        {r.priceUpdates.length ? r.priceUpdates.map((u) => (
                          <div key={u.variantId} className={u.changePercent != null && u.changePercent < -10 ? 'font-semibold text-red-600' : u.changePercent != null && u.changePercent > 0 ? 'text-emerald-700' : ''}>
                            {money(u.current)} → {money(u.next)}{u.changePercent == null ? '' : ` (${u.changePercent > 0 ? '+' : ''}${u.changePercent}%)`}
                          </div>
                        )) : '—'}
                      </td>
                      {full && <td>{main ? <Channels l={main} /> : '—'}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="mt-2 text-xs text-slate-500">
            Kâr = yeni fiyattan KDV, komisyon ve kargo ayrıldıktan sonra paket maliyetine göre. Fiyat kutusuna yazıp &quot;Hesapla&quot;; kalıcı olması için &quot;Ayarları kaydet&quot;.
            %10&apos;dan fazla indirim fiyat koruması nedeniyle gönderimde ayrıca onay isteyecek.
          </div>
        </div>
      )}

      {preview?.market && (
        <details className="mt-4 rounded-md border border-line bg-white p-4 text-sm">
          <summary className="cursor-pointer font-bold">Piyasa verisi — {preview.market.count} rakip ilan · {date(preview.market.fetchedAt)}</summary>
          <div className="mt-1 text-xs text-slate-500">Aramalar: {preview.market.keywords.join(', ')}. Saksılı, paravan ve Erhan mağazası hariç. Karşılaştırmada sadece aynı paket adedi kullanılır.</div>
          <table className="mt-2 w-full text-sm">
            <tbody>
              {preview.market.items.map((m, i) => (
                <tr key={i} className="border-b">
                  <td className="py-1 pr-3 font-semibold">{m.size} cm · {m.pack} adet</td>
                  <td className="pr-3">{money(m.price)}</td>
                  <td className="pr-3">{m.url ? <a className="text-emerald-700 underline" href={m.url} target="_blank" rel="noreferrer">{m.name}</a> : m.name}</td>
                  <td className="pr-3 text-xs text-slate-500">{m.brand ?? m.seller ?? ''}</td>
                  <td className="text-xs text-slate-500">{m.favorites} fav.</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}

      {preview?.cargo && preview.cargo.points.length > 0 && (
        <details className="mt-4 rounded-md border border-line bg-white p-4 text-sm">
          <summary className="cursor-pointer font-bold">Trendyol kargo: desi → ₺ ({preview.cargo.shipments} gönderi, son {preview.cargo.days} gün)</summary>
          <div className="mt-2 flex flex-wrap gap-2">
            {preview.cargo.points.map((p) => <span key={p.x} className="rounded border border-line px-2 py-1 text-xs">{p.x} desi: {money(p.y)} <span className="text-slate-400">({p.count})</span></span>)}
          </div>
        </details>
      )}

      {preview && preview.templates.length > 0 && (
        <div className="mt-4 rounded-md border border-line bg-white p-4">
          <div className="mb-1 font-bold">Tekli bambu ilanları (1 adet) — görsel şablonu</div>
          <div className="mb-2 rounded bg-amber-50 p-2 text-xs text-amber-800">
            Tekli = adında paket adedi yazmayan bambu ilanı (ör. &quot;140 cm Yapay Bambu&quot;). Fotoğrafına bakın: gövdesi ve yaprağı bambu değilse (areka, palmiye…) <b>Bambu değil</b>&apos;e basın —
            o ilan seriye, şablona ve kolaja bir daha girmez (geri almak için aşağıdaki &quot;Seriye girmeyen&quot; listesi). Doğru bambuyu <b>Şablon yap</b> ile seçin.
          </div>
          <div className="mb-2 text-xs text-slate-500">
            Sıra: görseli olan → satış (son {preview.days} gün) → favori → değerlendirme. Yeşil satır şablondur; başkasını seçmek için &quot;Şablon yap&quot;, kalıcı olması için &quot;Ayarları kaydet&quot;.
            {templateVariantId ? <> <button type="button" className="text-emerald-700 underline" onClick={() => { setTemplateVariantId(null); void load({ ...pricing(), [tplKey]: null }); }}>Otomatiğe dön</button></> : null}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-slate-500"><th className="py-2 pr-3">Fotoğraf</th><th className="pr-3">İlan</th><th className="pr-3">Boy</th><th className="pr-3">Paket</th><th className="pr-3">Satış</th><th className="pr-3">Favori</th><th className="pr-3">Yorum</th><th className="pr-3">Görsel</th><th className="pr-3">Trendyol</th><th></th></tr></thead>
              <tbody>
                {preview.templates.map((l) => (
                  <tr key={l.variantId} className={`border-b align-top ${l.variantId === s?.template?.variantId ? 'bg-emerald-50' : ''}`}>
                    <td className="py-2 pr-3">{l.image ? <img src={apiFileUrl(l.image)} alt="" className="h-20 w-20 rounded border border-line object-cover" /> : <div className="h-20 w-20 rounded border border-dashed border-line" />}</td>
                    <td className="py-2 pr-3"><ListingCell l={l} /></td>
                    <td className="pr-3">{l.size ? `${l.size} cm` : '—'}</td>
                    <td className="pr-3">{l.pack} adet</td>
                    <td className="pr-3">{l.sold}</td>
                    <td className="pr-3">{l.favorites}</td>
                    <td className="pr-3">{l.ratings}</td>
                    <td className="pr-3">{l.imageCount}</td>
                    <td className="pr-3">{l.trendyolProductUrl ? <a className="text-emerald-700 underline" href={l.trendyolProductUrl} target="_blank" rel="noreferrer">aç</a> : '—'}</td>
                    <td>
                      {l.variantId === s?.template?.variantId ? <span className="text-xs font-semibold text-emerald-700">şablon</span> : (
                        <button type="button" className="text-xs text-emerald-700 underline" disabled={busy !== '' || l.imageCount === 0}
                          onClick={() => { setTemplateVariantId(l.variantId); void load({ ...pricing(), [tplKey]: l.variantId }); }}>Şablon yap</button>
                      )}
                      <button type="button" className="mt-1 block text-xs text-red-600 underline" disabled={busy !== ''} onClick={() => void markNotBamboo(l.variantId, true)}>Bambu değil</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {preview && preview.others.length > 0 && (
        <div className="mt-4 rounded-md border border-sky-300 bg-white p-4 text-sm">
          <div className="font-bold">Plana dahil edilmemiş bambu ilanları ({preview.others.length}) — mevcut ilanları tespit et</div>
          <div className="mb-2 text-xs text-slate-500">
            Adından paket adedi veya boy okunamayan ilanlar burada. Seri ilanıysa paketi ve boyu seçip <b>Plana dahil et</b>: o satırın &quot;var olan ilanı&quot; olur,
            o satır için yeni ilan açılmaz, fiyatı formülle düzeltilir. Tekli ağaç gibi seri olmayanlara dokunmayın. Kalıcı olması için &quot;Ayarları kaydet&quot;.
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-slate-500"><th className="py-2 pr-3">İlan</th><th className="pr-3">Neden dışarıda</th><th className="pr-3">Fiyat</th><th className="pr-3">Satış</th><th className="pr-3">Paket</th><th className="pr-3">Boy</th><th></th></tr></thead>
              <tbody>
                {preview.others.map((l) => {
                  const [sp, sz] = (l.suggestion ?? '').split('-');
                  const pick = picks[l.variantId] ?? { pack: sp ?? '', size: sz ?? '' };
                  const setPick = (patch: Partial<{ pack: string; size: string }>) => setPicks((m) => ({ ...m, [l.variantId]: { ...pick, ...patch } }));
                  return (
                    <tr key={l.variantId} className="border-b align-top">
                      <td className="py-2 pr-3"><ListingCell l={l} /></td>
                      <td className="pr-3 text-xs text-slate-600">{l.reason}</td>
                      <td className="pr-3 whitespace-nowrap">{money(l.trendyolSalePrice)}</td>
                      <td className="pr-3">{l.sold}</td>
                      <td className="pr-3">
                        <select className="field !w-24 !py-1" value={pick.pack} onChange={(e) => setPick({ pack: e.target.value })}>
                          <option value="">—</option>
                          {(s?.packs ?? []).map((p) => <option key={p} value={p}>{p}&apos;li</option>)}
                        </select>
                      </td>
                      <td className="pr-3">
                        <select className="field !w-24 !py-1" value={pick.size} onChange={(e) => setPick({ size: e.target.value })}>
                          <option value="">—</option>
                          {SIZES.map((z) => <option key={z} value={z}>{z} cm</option>)}
                        </select>
                      </td>
                      <td className="whitespace-nowrap">
                        {l.assigned === 'OUT' ? (
                          <button type="button" className="text-xs text-emerald-700 underline" disabled={busy !== ''} onClick={() => setAssignment(l.variantId, null)}>plana geri al</button>
                        ) : (
                          <button type="button" className="btn btn-secondary !px-2 !py-1 text-xs" disabled={busy !== '' || !pick.pack || !pick.size} onClick={() => setAssignment(l.variantId, `${pick.pack}-${pick.size}`)}>Plana dahil et</button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {preview && preview.excluded.length > 0 && (
        <details className="mt-4 rounded-md border border-line bg-white p-4 text-sm">
          <summary className="cursor-pointer font-bold">Seriye girmeyen bambu ilanları ({preview.excluded.length}) — saksılı, paravan vb.</summary>
          <ul className="mt-2 space-y-1">
            {preview.excluded.map((x) => (
              <li key={x.variantId}><span className="text-slate-400">[{x.reason}]</span> {x.modelCode ?? ''} — {x.productName}
                {x.manual && <button type="button" className="ml-2 text-xs text-emerald-700 underline" onClick={() => void markNotBamboo(x.variantId, false)}>geri al (bambu)</button>}</li>
            ))}
          </ul>
        </details>
      )}
    </AdminShell>
  );
}
