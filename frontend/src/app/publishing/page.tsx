'use client';

import { Fragment, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Download, Eye, FileSpreadsheet, FileText, RefreshCw, Send, Sparkles, TestTube2, XCircle } from 'lucide-react';
import { AdminShell } from '@/components/AdminShell';
import { api } from '@/lib/api';

type Category = {
  id: number;
  name: string;
  trendyolCategoryId: number | null;
  n11CategoryId: number | null;
  hepsiburadaCategoryId: number | null;
  codePrefix?: string;
};

type PublishProduct = {
  id: number;
  barcode: string;
  productName: string;
  modelCode: string | null;
  category: string | null;
  familyName: string | null;
  salePrice: number;
  stockQuantity: number;
  seoApprovalStatus: string;
  trendyolProductUrl: string | null;
  imageCount: number;
  description?: string;
  categoryId?: number | null;
  storeCode?: string;
  trendyolLive?: boolean;
  channels?: Record<string, { state: 'SUCCESS' | 'FAILED'; at: string; message: string | null }>;
  site?: { visible: boolean; reasons: string[] };
  ready: boolean;
  missingFields: string[];
};

type PublishHistory = {
  id: number;
  actionType: 'PREVIEW' | 'TEST_UPDATE' | 'LIVE_SEND';
  status: 'PENDING' | 'READY' | 'SUCCESS' | 'FAILED' | 'BLOCKED';
  missingFields: string[];
  errorMessage: string | null;
  createdAt: string;
  variant: { barcode: string; productName: string; currentModelCode: string | null };
  createdBy: { name: string; email: string };
};

type PreviewData = {
  ready: boolean;
  missingFields: string[];
  payload: Record<string, unknown>;
};

type ExcelExportResult = {
  fileName: string;
  mimeType: string;
  contentBase64: string;
  total: number;
  missingByProduct: Array<{ id: number; productName: string; missingFields: string[] }>;
};

const actionLabels = {
  PREVIEW: 'Ön izleme',
  TEST_UPDATE: 'Test güncellemesi',
  LIVE_SEND: 'Trendyol’a gönder',
};

const statusLabels = {
  PENDING: 'Bekliyor',
  READY: 'Hazır',
  SUCCESS: 'Başarılı',
  FAILED: 'Hatalı',
  BLOCKED: 'Eksik alan',
};

const ALL_MARKETPLACES = ['TRENDYOL', 'HEPSIBURADA', 'N11', 'TRENDRUM', 'PAZARAMA', 'IDEFIX'];
// Flora mağazasının bağlı olduğu pazaryerleri (backend FLORA_PLATFORMS)
const FLORA_MARKETPLACES = ['TRENDYOL', 'HEPSIBURADA', 'N11', 'TRENDRUM'];
const platformOptions = [
  { value: 'ALL', label: 'Tüm pazaryerleri (Trendyol, HB, N11, Trendrum, Pazarama, İdefix)' },
  { value: 'TRENDYOL', label: 'Trendyol' },
  { value: 'HEPSIBURADA', label: 'Hepsiburada' },
  { value: 'N11', label: 'N11' },
  { value: 'TRENDRUM', label: 'Trendrum' },
  { value: 'PAZARAMA', label: 'Pazarama' },
  { value: 'IDEFIX', label: 'İdefix (sadece fiyat/stok)' },
];
const PLATFORM_LABEL: Record<string, string> = { TRENDYOL: 'Trendyol', HEPSIBURADA: 'Hepsiburada', N11: 'N11', TRENDRUM: 'Trendrum', PAZARAMA: 'Pazarama', IDEFIX: 'İdefix', TRENDYOL_FLORA: 'Trendyol (Flora)' };
const PLATFORM_SHORT: Record<string, string> = { TRENDYOL: 'TY', HEPSIBURADA: 'HB', N11: 'N11', TRENDRUM: 'TRM', PAZARAMA: 'PZR', IDEFIX: 'İDF' };

type ChannelState = 'LIVE' | 'SUCCESS' | 'FAILED' | 'NONE' | 'NA';
/** Ürünün bir platformdaki durumu: LIVE = platformda satışta (Trendyol senkronu), SUCCESS = ERP gönderdi, FAILED = son gönderim hatalı */
function channelState(item: PublishProduct, platform: string): { state: ChannelState; title: string } {
  const isFlora = (item.storeCode ?? 'ERHAN') === 'FLORA';
  if (isFlora && !FLORA_MARKETPLACES.includes(platform)) return { state: 'NA', title: `${PLATFORM_LABEL[platform]}: Flora mağazası bu platforma bağlı değil` };
  if ((item.modelCode ?? '').toUpperCase().startsWith('WEB-')) return { state: 'NA', title: 'Sadece sitede satılan ürün (WEB-)' };
  if (platform === 'TRENDYOL' && item.trendyolLive) return { state: 'LIVE', title: 'Trendyol: satışta' };
  const c = item.channels?.[platform];
  if (!c) return { state: 'NONE', title: `${PLATFORM_LABEL[platform]}: ERP'den hiç gönderilmedi` };
  const when = new Date(c.at).toLocaleString('tr-TR');
  if (c.state === 'SUCCESS') return { state: 'SUCCESS', title: `${PLATFORM_LABEL[platform]}: gönderildi (${when}). Platform onayı ayrıca gerekebilir.` };
  return { state: 'FAILED', title: `${PLATFORM_LABEL[platform]}: son gönderim hatalı (${when}) — ${c.message ?? ''}` };
}
const needsSend = (item: PublishProduct, platform: string) => ['NONE', 'FAILED'].includes(channelState(item, platform).state);
const missingPlatforms = (item: PublishProduct) => ALL_MARKETPLACES.filter((p) => needsSend(item, p));
const CHIP: Record<ChannelState, string> = {
  LIVE: 'bg-emerald-600 text-white',
  SUCCESS: 'bg-emerald-100 text-emerald-800',
  FAILED: 'bg-red-100 text-red-700',
  NONE: 'bg-slate-100 text-slate-400',
  NA: 'bg-white text-slate-300 border border-dashed border-slate-200',
};

export default function PublishingPage() {
  const [products, setProducts] = useState<PublishProduct[]>([]);
  const [history, setHistory] = useState<PublishHistory[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [search, setSearch] = useState('');
  const [onlyReady, setOnlyReady] = useState(false);
  const [onlyMissing, setOnlyMissing] = useState(true);
  const [showCount, setShowCount] = useState(150);
  const [syncBusy, setSyncBusy] = useState(false);
  const [excelPlatform, setExcelPlatform] = useState('ALL');
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [message, setMessage] = useState('');
  const [categoryInputs, setCategoryInputs] = useState<Record<number, string>>({});
  // Ürün açıklaması düzenleyici (satır altında açılır)
  const [descOpen, setDescOpen] = useState<number | null>(null);
  const [descDraft, setDescDraft] = useState<Record<number, string>>({});
  const [descBusy, setDescBusy] = useState<number | 'bulk' | null>(null);
  const [modelDraft, setModelDraft] = useState<Record<number, string>>({});
  const [codeCategory, setCodeCategory] = useState<Record<number, string>>({});

  // Kategorinin kod planından sıradaki model kodu (Ürün Merkezi ile aynı plan)
  async function generateModelCode(item: PublishProduct) {
    const categoryId = Number(codeCategory[item.id] ?? item.categoryId ?? 0);
    if (!categoryId) { setMessage('Önce kategori seçin.'); return; }
    try {
      const r = await api<{ modelCode: string }>(`/publishing/products/${item.id}/model-code/generate`, { method: 'POST', json: { categoryId } });
      setProducts((prev) => prev.map((p) => {
        if (p.id !== item.id) return p;
        const missingFields = p.missingFields.filter((f) => f !== 'Model kodu');
        return { ...p, modelCode: r.modelCode, missingFields, ready: missingFields.length === 0 };
      }));
      setMessage(`✅ Plandan model kodu verildi: ${r.modelCode}`);
    } catch (err) {
      setMessage(`❌ Model kodu verilemedi: ${err instanceof Error ? err.message : ''}`);
    }
  }

  // "Model kodu" eksik üründe satırdan model kodu kaydet
  async function saveModelCode(id: number) {
    const modelCode = (modelDraft[id] ?? '').trim();
    if (!modelCode) return;
    try {
      const r = await api<{ modelCode: string }>(`/publishing/products/${id}/model-code`, { method: 'PUT', json: { modelCode } });
      setProducts((prev) => prev.map((p) => {
        if (p.id !== id) return p;
        const missingFields = p.missingFields.filter((f) => f !== 'Model kodu');
        return { ...p, modelCode: r.modelCode, missingFields, ready: missingFields.length === 0 };
      }));
      setMessage(`✅ Model kodu kaydedildi: ${r.modelCode}`);
    } catch (err) {
      setMessage(`❌ Model kodu kaydedilemedi: ${err instanceof Error ? err.message : ''}`);
    }
  }

  async function load() {
    const [productData, historyData, categoryData] = await Promise.all([
      api<PublishProduct[]>('/publishing/products'),
      api<PublishHistory[]>('/publishing/history'),
      api<Category[]>('/categories'),
    ]);
    setProducts(productData);
    setHistory(historyData);
    setCategories(categoryData);
    setCategoryInputs(Object.fromEntries(categoryData.flatMap((c) => [
      [`${c.id}_trendyol`, String(c.trendyolCategoryId ?? '')],
      [`${c.id}_n11`, String(c.n11CategoryId ?? '')],
      [`${c.id}_hb`, String(c.hepsiburadaCategoryId ?? '')],
    ])));
  }

  useEffect(() => {
    load().catch((error) => setMessage(error.message));
  }, []);

  const visibleProducts = useMemo(() => {
    const needle = normalize(search);
    return products.filter((item) => {
      const text = normalize(`${item.barcode} ${item.productName} ${item.modelCode ?? ''} ${item.category ?? ''}`);
      const missing = missingPlatforms(item).length > 0 || (item.site ? !item.site.visible : false);
      return (!onlyReady || item.ready) && (!onlyMissing || missing) && (!needle || text.includes(needle));
    });
  }, [products, search, onlyReady, onlyMissing]);

  // Seçili ürünleri sadece eksik/hatalı oldukları platformlara gönder (ürün başına)
  async function syncSelectedToMissing() {
    const chosen = products.filter((p) => selected.includes(p.id));
    const plan = chosen.map((p) => ({ p, platforms: missingPlatforms(p) })).filter((x) => x.platforms.length > 0);
    if (!plan.length) { setMessage('Seçili ürünler tüm platformlarda gönderilmiş/satışta görünüyor.'); return; }
    const notReady = plan.filter((x) => !x.p.ready);
    if (notReady.length && !window.confirm(`${notReady.length} üründe eksik alan var (açıklama, model kodu, görsel…); bunlar gönderilemez. Diğerleriyle devam edilsin mi?`)) return;
    setSyncBusy(true);
    let ok = 0;
    let fail = 0;
    const lines: string[] = [];
    for (const [i, { p, platforms }] of plan.filter((x) => x.p.ready).entries()) {
      setMessage(`Eşitleniyor… ${i + 1} / ${plan.filter((x) => x.p.ready).length}: ${p.productName} → ${platforms.map((x) => PLATFORM_LABEL[x]).join(', ')}`);
      try {
        const r = await api<{ success: number; failed: number; results?: Array<{ platform: string; ok: boolean; errorMessage?: string | null }> }>('/publishing/send', { method: 'POST', json: { variantIds: [p.id], platforms } });
        ok += r.success;
        fail += r.failed;
        for (const x of (r.results ?? []).filter((x) => !x.ok)) lines.push(`• ${p.productName} → ${PLATFORM_LABEL[x.platform] ?? x.platform}: ${String(x.errorMessage ?? 'hata').slice(0, 140)}`);
      } catch (err) {
        fail += platforms.length;
        lines.push(`• ${p.productName}: ${err instanceof Error ? err.message : 'hata'}`);
      }
    }
    setSyncBusy(false);
    setMessage([`Eşitleme bitti. Başarılı gönderim: ${ok}, Hatalı: ${fail}`, ...lines].join('\n'));
    await load();
  }

  function toggle(id: number) {
    setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  }

  function selectVisible() {
    setSelected(visibleProducts.map((item) => item.id));
  }

  function selectReadyVisible() {
    setSelected(visibleProducts.filter((item) => item.ready).map((item) => item.id));
  }

  async function createPreview(id: number) {
    const data = await api<PreviewData>(`/publishing/products/${id}/preview`);
    setPreview(data);
    setMessage(data.ready ? 'Ürün Trendyol gönderimi için hazır.' : 'Eksik alanlar var. Önce bu alanları tamamlayın.');
    await load();
  }

  async function testUpdate(id: number) {
    const result = await api<any>(`/publishing/products/${id}/test-update`, { method: 'POST' });
    setMessage(result.ok ? 'Test güncellemesi başarılı.' : result.errorMessage ?? 'Test güncellemesi yapılamadı.');
    await load();
  }

  async function sendSelected() {
    const platforms = excelPlatform === 'ALL' ? ALL_MARKETPLACES : [excelPlatform];
    setMessage(`Gönderiliyor: ${platforms.map((p) => PLATFORM_LABEL[p] ?? p).join(', ')}…`);
    try {
      const result = await api<{ success: number; failed: number; results?: Array<{ id: number; platform: string; ok: boolean; errorMessage?: string | null }> }>('/publishing/send', { method: 'POST', json: { variantIds: selected, platforms } });
      const nameOf = (id: number) => products.find((p) => p.id === id)?.productName ?? `#${id}`;
      const failures = (result.results ?? []).filter((r) => !r.ok)
        .map((r) => `• ${nameOf(r.id)} → ${PLATFORM_LABEL[r.platform] ?? r.platform}: ${String(r.errorMessage ?? 'hata').slice(0, 160)}`);
      setMessage([`Gönderim tamamlandı. Başarılı: ${result.success}, Hatalı: ${result.failed}`, ...failures].join('\n'));
    } catch (err) {
      setMessage(`❌ Gönderilemedi: ${err instanceof Error ? err.message : ''}`);
    }
    await load();
  }

  const hasDescription = (item: PublishProduct) => (item.description ?? '').trim().length >= 20;

  function applyDescription(id: number, description: string) {
    setProducts((prev) => prev.map((p) => {
      if (p.id !== id) return p;
      const missingFields = p.missingFields.filter((f) => f !== 'Uzun açıklama');
      return { ...p, description, missingFields, ready: missingFields.length === 0 };
    }));
    setDescDraft((prev) => ({ ...prev, [id]: description }));
  }

  async function generateDescription(id: number) {
    setDescBusy(id);
    try {
      const r = await api<{ description: string; source?: 'GEMINI' | 'LOCAL'; geminiError?: string | null }>(`/publishing/products/${id}/description/generate`, { method: 'POST' });
      applyDescription(id, r.description);
      setMessage(r.source === 'LOCAL'
        ? `⚠️ Gemini cevap vermedi; standart açıklama oluşturulup kaydedildi (düzenleyebilirsiniz). Gemini hatası: ${r.geminiError ?? '-'}`
        : '✅ Gemini açıklamayı oluşturdu ve kaydetti. İsterseniz düzenleyip tekrar kaydedebilirsiniz.');
    } catch (err) {
      setMessage(`❌ Açıklama oluşturulamadı: ${err instanceof Error ? err.message : 'Gemini cevap vermedi'}`);
    } finally {
      setDescBusy(null);
    }
  }

  async function saveDescription(id: number) {
    const description = (descDraft[id] ?? '').trim();
    if (description.length < 20) { setMessage('Açıklama en az 20 karakter olmalı.'); return; }
    setDescBusy(id);
    try {
      await api(`/publishing/products/${id}/description`, { method: 'PUT', json: { description } });
      applyDescription(id, description);
      setMessage('✅ Açıklama kaydedildi.');
    } catch (err) {
      setMessage(`❌ Kaydedilemedi: ${err instanceof Error ? err.message : ''}`);
    } finally {
      setDescBusy(null);
    }
  }

  // Seçili ürünlerden açıklaması eksik olanlara sırayla Gemini ile açıklama
  async function bulkGenerateDescriptions() {
    const targets = products.filter((p) => selected.includes(p.id) && !hasDescription(p));
    if (!targets.length) { setMessage('Seçili ürünlerin hepsinde açıklama var.'); return; }
    setDescBusy('bulk');
    let ok = 0;
    let local = 0;
    let geminiError = '';
    const failed: string[] = [];
    for (const [i, p] of targets.entries()) {
      setMessage(`Açıklama oluşturuluyor… ${i + 1} / ${targets.length}`);
      try {
        const r = await api<{ description: string; source?: 'GEMINI' | 'LOCAL'; geminiError?: string | null }>(`/publishing/products/${p.id}/description/generate`, { method: 'POST' });
        applyDescription(p.id, r.description);
        ok += 1;
        if (r.source === 'LOCAL') { local += 1; geminiError = r.geminiError ?? geminiError; }
      } catch (err) {
        failed.push(`${p.barcode} (${err instanceof Error ? err.message : 'hata'})`);
      }
    }
    setDescBusy(null);
    setMessage([
      `✅ ${ok} ürüne açıklama oluşturuldu.`,
      local ? `⚠️ ${local} tanesinde Gemini cevap vermedi, standart açıklama yazıldı (Gemini hatası: ${geminiError || '-'}).` : '',
      failed.length ? `❌ Oluşturulamayan: ${failed.join(', ')}` : '',
    ].filter(Boolean).join(' '));
  }

  async function bulkGenerateSeo() {
    setMessage('Tüm ürünlere SEO içerik üretiliyor, lütfen bekleyin...');
    try {
      const result = await api<{ updatedCount: number; approvedCount: number }>('/seo-products/bulk-generate-all', { method: 'POST', json: { onlyMissing: true } });
      setMessage(`✅ SEO üretimi tamamlandı. ${result.approvedCount} ürün "Hazır Onay" durumuna geçirildi.`);
      await load();
    } catch (err: any) {
      setMessage(`❌ SEO üretimi hatası: ${err.message}`);
    }
  }

  async function saveCategoryId(categoryId: number) {
    const tVal = categoryInputs[`${categoryId}_trendyol`] ?? '';
    const n11Val = categoryInputs[`${categoryId}_n11`] ?? '';
    const hbVal = categoryInputs[`${categoryId}_hb`] ?? '';
    const trendyolCategoryId = tVal.trim() === '' ? null : Number(tVal);
    const n11CategoryId = n11Val.trim() === '' ? null : Number(n11Val);
    const hepsiburadaCategoryId = hbVal.trim() === '' ? null : Number(hbVal);
    if ((trendyolCategoryId !== null && isNaN(trendyolCategoryId)) ||
        (n11CategoryId !== null && isNaN(n11CategoryId)) ||
        (hepsiburadaCategoryId !== null && isNaN(hepsiburadaCategoryId))) {
      setMessage('Kategori ID sayı olmalıdır.');
      return;
    }
    await api(`/categories/${categoryId}`, { method: 'PATCH', json: { trendyolCategoryId, n11CategoryId, hepsiburadaCategoryId } });
    setMessage('Kategori ID\'leri kaydedildi ✓');
    await load();
  }

  async function exportExcel(ids: number[], label: string) {
    const variantIds = Array.from(new Set(ids.filter(Boolean)));
    if (!variantIds.length) {
      setMessage('Excel için önce ürün seçin veya listede ürün bırakacak bir filtre uygulayın.');
      return;
    }
    const result = await api<ExcelExportResult>('/publishing/excel-export', {
      method: 'POST',
      json: { variantIds, platform: excelPlatform === 'ALL' ? 'TRENDYOL' : excelPlatform },
    });
    downloadBase64File(result);
    const blocked = result.missingByProduct.filter((item) => item.missingFields.length > 0).length;
    setMessage(`${label} Excel hazırlandı. Ürün: ${result.total}, eksik alan uyarısı olan: ${blocked}.`);
    await load();
  }

  return (
    <AdminShell title="Platform Eşitleme">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold">Platform Eşitleme</h2>
          <p className="text-sm text-slate-500">Her ürün Trendyol, Hepsiburada, N11, Trendrum, Pazarama, İdefix ve sitede olmalı. Eksik/hatalı platformları gör, tek tıkla eşitle.</p>
          <p className="mt-1 flex flex-wrap gap-1 text-[11px]">
            <span className={`rounded px-1.5 py-0.5 ${CHIP.LIVE}`}>Satışta</span>
            <span className={`rounded px-1.5 py-0.5 ${CHIP.SUCCESS}`}>Gönderildi</span>
            <span className={`rounded px-1.5 py-0.5 ${CHIP.FAILED}`}>Hata</span>
            <span className={`rounded px-1.5 py-0.5 ${CHIP.NONE}`}>Gönderilmedi</span>
            <span className={`rounded px-1.5 py-0.5 ${CHIP.NA}`}>Geçerli değil</span>
          </p>
        </div>
        <div className="flex gap-2">
          <button
            className="flex items-center gap-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white px-4 py-2 text-sm font-semibold"
            onClick={bulkGenerateSeo}
          >
            <Send size={15} /> Tüm Ürünlere SEO Üret
          </button>
          <button className="btn btn-secondary" onClick={load}>
            <RefreshCw size={17} />
            Yenile
          </button>
        </div>
      </div>

      {message && <div className={`mb-4 whitespace-pre-line rounded-md px-3 py-2 text-sm ${/❌|Hatalı: [1-9]/.test(message) ? "bg-amber-50 text-amber-900" : "bg-emerald-50 text-emerald-700"}`}>{message}</div>}

      <section className="mb-4 grid gap-3 md:grid-cols-4">
        <SummaryCard label="Toplam ürün" value={products.length} />
        <SummaryCard label="Hazır ürün" value={products.filter((item) => item.ready).length} />
        <SummaryCard label="Eksik ürün" value={products.filter((item) => !item.ready).length} />
        <SummaryCard label="Seçili ürün" value={selected.length} />
      </section>

      <section className="panel mb-4 p-4">
        <div className="grid gap-3 lg:grid-cols-[1fr_auto_auto_auto]">
          <input className="field" placeholder="Barkod, ürün adı, model veya kategori ara" value={search} onChange={(event) => setSearch(event.target.value)} />
          <label className="flex items-center gap-2 rounded-md border border-line px-3 py-2 text-sm font-semibold">
            <input type="checkbox" checked={onlyReady} onChange={(event) => setOnlyReady(event.target.checked)} />
            Sadece hazır ürünler
          </label>
          <label className="flex items-center gap-2 rounded-md border border-line px-3 py-2 text-sm font-semibold">
            <input type="checkbox" checked={onlyMissing} onChange={(event) => setOnlyMissing(event.target.checked)} />
            Sadece eksik platformu olanlar
          </label>
          <button className="btn btn-primary" type="button" onClick={() => void syncSelectedToMissing()} disabled={selected.length === 0 || syncBusy}>
            <RefreshCw size={17} className={syncBusy ? 'animate-spin' : ''} />
            {syncBusy ? 'Eşitleniyor…' : 'Seçilileri Eksik Platformlara Gönder'}
          </button>
          <select className="field min-w-44" value={excelPlatform} onChange={(event) => setExcelPlatform(event.target.value)}>
            {platformOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
          <button className="btn btn-primary" onClick={sendSelected} disabled={selected.length === 0}>
            <Send size={17} />
            Entegrasyonla Gönder
          </button>
          <button className="btn btn-secondary" type="button" onClick={() => void bulkGenerateDescriptions()} disabled={selected.length === 0 || descBusy !== null} title="Seçili ürünlerden açıklaması olmayanlara Gemini ile açıklama oluşturur">
            <Sparkles size={17} />
            {descBusy === 'bulk' ? 'Oluşturuluyor…' : 'Seçililere Gemini Açıklama'}
          </button>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button className="btn btn-secondary" type="button" onClick={selectVisible} disabled={!visibleProducts.length}>
            <CheckCircle2 size={16} />
            Listedekileri Seç
          </button>
          <button className="btn btn-secondary" type="button" onClick={selectReadyVisible} disabled={!visibleProducts.some((item) => item.ready)}>
            <CheckCircle2 size={16} />
            Hazırları Seç
          </button>
          <button className="btn btn-secondary" type="button" onClick={() => exportExcel(selected, 'Seçili ürünler')} disabled={!selected.length}>
            <FileSpreadsheet size={16} />
            Seçili Excel
          </button>
          <button className="btn btn-secondary" type="button" onClick={() => exportExcel(visibleProducts.map((item) => item.id), 'Listedeki ürünler')} disabled={!visibleProducts.length}>
            <Download size={16} />
            Liste Excel
          </button>
          <button className="btn btn-secondary" type="button" onClick={() => exportExcel(visibleProducts.filter((item) => item.ready).map((item) => item.id), 'Hazır ürünler')} disabled={!visibleProducts.some((item) => item.ready)}>
            <Download size={16} />
            Hazır Excel
          </button>
        </div>
      </section>

      <section className="panel mb-6 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1450px] text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Seç</th>
                <th className="px-4 py-3">Durum</th>
                <th className="px-4 py-3">Barkod</th>
                <th className="px-4 py-3">Ürün</th>
                <th className="px-4 py-3">Model</th>
                <th className="px-4 py-3">Kategori</th>
                <th className="px-4 py-3">Fiyat</th>
                <th className="px-4 py-3">Stok</th>
                <th className="px-4 py-3">Platformlar</th>
                <th className="px-4 py-3">Eksik Alanlar</th>
                <th className="px-4 py-3">İşlem</th>
              </tr>
            </thead>
            <tbody>
              {visibleProducts.slice(0, showCount).map((item) => (
                <Fragment key={item.id}>
                <tr className="border-t border-line align-top">
                  <td className="px-4 py-3">
                    <button className="btn btn-secondary min-h-9 px-3" onClick={() => toggle(item.id)}>
                      {selected.includes(item.id) ? 'Seçili' : 'Seç'}
                    </button>
                  </td>
                  <td className="px-4 py-3">{item.ready ? <ReadyBadge /> : <MissingBadge />}</td>
                  <td className="px-4 py-3">{item.barcode}</td>
                  <td className="px-4 py-3 font-semibold">{item.productName}</td>
                  <td className="px-4 py-3">{item.modelCode ?? '-'}</td>
                  <td className="px-4 py-3">{item.category ?? '-'}</td>
                  <td className="px-4 py-3">{Number(item.salePrice || 0).toLocaleString('tr-TR')} TL</td>
                  <td className="px-4 py-3">{item.stockQuantity}</td>
                  <td className="px-4 py-3">
                    <div className="grid w-52 grid-cols-4 gap-1">
                      {ALL_MARKETPLACES.map((p) => {
                        const st = channelState(item, p);
                        return <span key={p} title={st.title} className={`rounded px-1 py-0.5 text-center text-[10px] font-bold ${CHIP[st.state]}`}>{PLATFORM_SHORT[p]}{st.state === 'FAILED' ? ' !' : ''}</span>;
                      })}
                      <span
                        title={item.site?.visible ? 'Sitede görünüyor' : `Sitede yok: ${(item.site?.reasons ?? []).join(', ')}`}
                        className={`col-span-2 rounded px-1 py-0.5 text-center text-[10px] font-bold ${item.site?.visible ? CHIP.LIVE : CHIP.FAILED}`}
                      >
                        SİTE{item.site?.visible ? '' : ' ✕'}
                      </span>
                    </div>
                    {!item.site?.visible && (item.site?.reasons?.length ?? 0) > 0 && (
                      <div className="mt-1 w-52 text-[10px] leading-tight text-red-600">Site: {item.site!.reasons.join(', ')}</div>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {item.missingFields.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {item.missingFields.map((field) => <span key={field} className="rounded-full bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-700">{field}</span>)}
                      </div>
                    ) : '-'}
                    {item.missingFields.includes('Model kodu') && (
                      <div className="mt-2 space-y-1">
                        <div className="flex gap-1">
                          <select
                            className="field h-9 max-w-44 px-2 text-xs"
                            value={codeCategory[item.id] ?? (item.categoryId ? String(item.categoryId) : '')}
                            onChange={(e) => setCodeCategory((prev) => ({ ...prev, [item.id]: e.target.value }))}
                          >
                            <option value="">Kategori seçin</option>
                            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}{c.codePrefix ? ` (${c.codePrefix}-)` : ''}</option>)}
                          </select>
                          <button className="btn btn-primary min-h-9 px-2 text-xs" onClick={() => void generateModelCode(item)}>Plandan Kod Ver</button>
                        </div>
                        <details className="text-xs text-slate-500">
                          <summary className="cursor-pointer">Elle yaz</summary>
                          <div className="mt-1 flex gap-1">
                            <input
                              className="field h-9 w-32 px-2 text-xs"
                              placeholder="ör. SKS-8"
                              value={modelDraft[item.id] ?? ''}
                              onChange={(e) => setModelDraft((prev) => ({ ...prev, [item.id]: e.target.value }))}
                            />
                            <button className="btn btn-secondary min-h-9 px-2 text-xs" onClick={() => void saveModelCode(item.id)}>Kaydet</button>
                          </div>
                        </details>
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-2">
                      <button className="btn btn-secondary min-h-9 px-3" onClick={() => createPreview(item.id)}>
                        <Eye size={15} />
                        Ön İzleme
                      </button>
                      <button className="btn btn-secondary min-h-9 px-3" onClick={() => testUpdate(item.id)}>
                        <TestTube2 size={15} />
                        Test Güncellemesi
                      </button>
                      <button
                        className={`btn min-h-9 px-3 ${hasDescription(item) ? 'btn-secondary' : 'border border-amber-400 bg-amber-50 text-amber-800'}`}
                        onClick={() => {
                          setDescOpen(descOpen === item.id ? null : item.id);
                          setDescDraft((prev) => (item.id in prev ? prev : { ...prev, [item.id]: item.description ?? '' }));
                        }}
                      >
                        <FileText size={15} />
                        {hasDescription(item) ? 'Açıklama' : 'Açıklama Ekle'}
                      </button>
                    </div>
                  </td>
                </tr>
                {descOpen === item.id && (
                  <tr className="bg-slate-50">
                    <td colSpan={11} className="px-4 py-3">
                      <div className="max-w-4xl space-y-2">
                        <div className="text-xs font-semibold uppercase text-slate-500">Ürün açıklaması — {item.productName}</div>
                        <textarea
                          className="field min-h-40 w-full"
                          value={descDraft[item.id] ?? ''}
                          onChange={(e) => setDescDraft((prev) => ({ ...prev, [item.id]: e.target.value }))}
                          placeholder="Açıklama yok. Gemini ile oluşturun ya da elle yazın (en az 20 karakter)."
                        />
                        <div className="flex flex-wrap gap-2">
                          <button className="btn btn-primary min-h-9 px-3" onClick={() => void generateDescription(item.id)} disabled={descBusy !== null}>
                            <Sparkles size={15} />
                            {descBusy === item.id ? 'Gemini yazıyor…' : 'Gemini ile Oluştur'}
                          </button>
                          <button className="btn btn-secondary min-h-9 px-3" onClick={() => void saveDescription(item.id)} disabled={descBusy !== null}>
                            Kaydet
                          </button>
                          <span className="self-center text-xs text-slate-500">{(descDraft[item.id] ?? '').trim().length} karakter · Gemini ile oluşturulan açıklama otomatik kaydedilir</span>
                        </div>
                      </div>
                    </td>
                  </tr>
                )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-line px-4 py-3 text-sm text-slate-500">
          <span>{Math.min(showCount, visibleProducts.length)} / {visibleProducts.length} ürün gösteriliyor</span>
          {visibleProducts.length > showCount && (
            <button className="btn btn-secondary" onClick={() => setShowCount((n) => n + 150)}>Daha fazla göster</button>
          )}
        </div>
      </section>

      {preview && (
        <section className="panel mb-6 p-4">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h3 className="font-bold">Ön İzleme</h3>
            {preview.ready ? <ReadyBadge /> : <MissingBadge />}
          </div>
          {preview.missingFields.length > 0 && (
            <div className="mb-3 rounded-md bg-amber-50 p-3 text-sm text-amber-800">
              Eksik alanlar: {preview.missingFields.join(', ')}
            </div>
          )}
          <pre className="max-h-96 overflow-auto rounded-md bg-slate-50 p-3 text-xs">{JSON.stringify(preview.payload, null, 2)}</pre>
        </section>
      )}

      <section className="panel mb-6 p-4">
        <h3 className="mb-3 font-bold">Kategori Platform ID Ayarları</h3>
        <p className="mb-4 text-sm text-slate-500">Her kategoriye karşılık gelen platform kategori numaralarını girin. Trendyol: Yapay Çiçek/Ağaç → 2995 | N11: Yapay Çiçek → 1000675 | HB: Yapay Çiçek → 60001290</p>
        <div className="space-y-3">
          {categories.map((cat) => (
            <div key={cat.id} className="flex flex-wrap items-center gap-3 rounded-md border border-line p-3">
              <span className="w-40 text-sm font-semibold">{cat.name}</span>
              <div className="flex items-center gap-1">
                <span className="text-xs text-slate-400 w-20">Trendyol ID</span>
                <input className="field w-28" type="number" placeholder="ör. 2995"
                  value={categoryInputs[`${cat.id}_trendyol`] ?? ''}
                  onChange={(e) => setCategoryInputs((prev) => ({ ...prev, [`${cat.id}_trendyol`]: e.target.value }))} />
              </div>
              <div className="flex items-center gap-1">
                <span className="text-xs text-slate-400 w-20">N11 ID</span>
                <input className="field w-28" type="number" placeholder="ör. 1000675"
                  value={categoryInputs[`${cat.id}_n11`] ?? ''}
                  onChange={(e) => setCategoryInputs((prev) => ({ ...prev, [`${cat.id}_n11`]: e.target.value }))} />
              </div>
              <div className="flex items-center gap-1">
                <span className="text-xs text-slate-400 w-20">HB ID</span>
                <input className="field w-28" type="number" placeholder="ör. 60001290"
                  value={categoryInputs[`${cat.id}_hb`] ?? ''}
                  onChange={(e) => setCategoryInputs((prev) => ({ ...prev, [`${cat.id}_hb`]: e.target.value }))} />
              </div>
              <button className="btn btn-primary px-3 py-1.5 text-sm" onClick={() => saveCategoryId(cat.id)}>Kaydet</button>
            </div>
          ))}
        </div>
      </section>

      <section className="panel overflow-hidden">
        <div className="border-b border-line px-5 py-4">
          <h3 className="font-bold">Güncelleme Geçmişi</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1100px] text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Tarih</th>
                <th className="px-4 py-3">İşlem</th>
                <th className="px-4 py-3">Durum</th>
                <th className="px-4 py-3">Ürün</th>
                <th className="px-4 py-3">Eksik/Hata</th>
                <th className="px-4 py-3">Kullanıcı</th>
              </tr>
            </thead>
            <tbody>
              {history.map((item) => (
                <tr key={item.id} className="border-t border-line align-top">
                  <td className="px-4 py-3">{new Date(item.createdAt).toLocaleString('tr-TR')}</td>
                  <td className="px-4 py-3">{actionLabels[item.actionType]}</td>
                  <td className="px-4 py-3">{statusLabels[item.status]}</td>
                  <td className="px-4 py-3">
                    <div className="font-semibold">{item.variant.productName}</div>
                    <div className="text-xs text-slate-500">{item.variant.barcode} · {item.variant.currentModelCode ?? '-'}</div>
                  </td>
                  <td className="px-4 py-3">{item.errorMessage ?? item.missingFields.join(', ') ?? '-'}</td>
                  <td className="px-4 py-3">{item.createdBy.name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </AdminShell>
  );
}

function SummaryCard({ label, value }: { label: string; value: number }) {
  return <div className="panel p-4"><div className="text-sm text-slate-500">{label}</div><div className="mt-1 text-2xl font-bold">{value}</div></div>;
}

function ReadyBadge() {
  return <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700"><CheckCircle2 size={14} /> Hazır</span>;
}

function MissingBadge() {
  return <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-700"><XCircle size={14} /> Eksik</span>;
}

function downloadBase64File(result: ExcelExportResult) {
  const binary = atob(result.contentBase64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  const blob = new Blob([bytes], { type: result.mimeType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = result.fileName || `urunler-${new Date().toISOString().slice(0, 10)}.xlsx`;
  link.click();
  URL.revokeObjectURL(link.href);
}

function normalize(value: string) {
  return value
    .toLocaleLowerCase('tr-TR')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c');
}
