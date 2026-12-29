'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, CheckCircle2, ImageOff, Loader2, Minus, Plus, Search } from 'lucide-react';
import { AdminShell } from '@/components/AdminShell';
import { api, apiFileUrl } from '@/lib/api';

type Candidate = { kind: 'CARD' | 'LISTING'; id: number; name: string; code: string | null; store: string | null; quantity: number | null; unit: string; imageUrl: string | null; countable: boolean };
type Recognized = { photoPath: string; aiError: string | null; suggestion: { name: string; category: string; size: string; color: string; description: string } | null; candidates: Candidate[] };
type Saved = { name: string; sku: string | null; previous: number; quantity: number; productId?: number | null; siteUrl?: string | null };
type Recent = { total: number; rows: { id: number; name: string; code: string | null; previous: number; quantity: number; imageUrl: string | null; onSite: boolean }[] };
type Step = 'photo' | 'match' | 'count' | 'new' | 'done';

// Sitedeki kategori adları (backend common/photo-product.ts ile aynı)
const CATEGORIES = ['Ağaçlar', 'Bambu', 'Yapay Çiçekler', 'Buketler', 'Dikey Bahçeler', 'Sarmaşıklar', 'Bonsai ve Zeytin Ağaçları', 'Saksı Aranjmanları', 'Yapay Bitkiler', 'Kaktüs ve Sazlıklar', 'Saksılar', 'Vazo ve Şamdanlar'];
const EMPTY = { name: '', category: '', size: '', color: '', description: '', price: '', cost: '' };
const MAX_SIDE = 1600;

const newId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
/** "1.250", "1250,50" ve "1250.50" → sayı; boş → 0; geçersiz → NaN */
function parseMoney(text: string) {
  const t = text.replace(/[₺\s]/g, '');
  if (!t) return 0;
  const n = Number(/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(t) ? t.replace(/\./g, '').replace(',', '.') : t.replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? n : NaN;
}
const money = (v: number) => `${v.toLocaleString('tr-TR', { maximumFractionDigits: 2 })} ₺`;

/** Telefon fotoğrafını (HEIC dahil, tarayıcı açabiliyorsa) küçük JPEG'e çevirir: mağaza interneti yavaşsa da hızlı gider */
async function toJpeg(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error('Fotoğraf açılamadı. Tekrar çekin.')); image.src = url; });
    const scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Fotoğraf hazırlanamadı.');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Fotoğraf hazırlanamadı.'))), 'image/jpeg', 0.88));
  } finally {
    URL.revokeObjectURL(url);
  }
}

function Thumb({ src, size = 'h-16 w-16' }: { src: string | null; size?: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <div className={`${size} flex shrink-0 items-center justify-center rounded-lg border border-line bg-slate-50 text-slate-400`}><ImageOff size={18} /></div>;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={apiFileUrl(src)} alt="" loading="lazy" onError={() => setFailed(true)} className={`${size} shrink-0 rounded-lg border border-line bg-white object-cover`} />;
}

function Quantity({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const n = Number(value) || 0;
  const button = 'flex h-14 w-14 shrink-0 items-center justify-center rounded-xl border border-line bg-white active:bg-slate-100';
  return (
    <div className="flex items-center gap-2">
      <button type="button" aria-label="Azalt" className={button} onClick={() => onChange(String(Math.max(0, n - 1)))}><Minus /></button>
      <input aria-label="Adet" inputMode="numeric" value={value} placeholder="Adet" onFocus={(e) => e.target.select()} onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
        className="h-14 w-full min-w-0 rounded-xl border border-line text-center text-2xl font-bold" />
      <button type="button" aria-label="Arttır" className={button} onClick={() => onChange(String(n + 1))}><Plus /></button>
    </div>
  );
}

export default function PhotoProductPage() {
  const [step, setStep] = useState<Step>('photo');
  const [preview, setPreview] = useState<string | null>(null);
  const [photoPath, setPhotoPath] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [selected, setSelected] = useState<Candidate | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [quantity, setQuantity] = useState('');
  const [query, setQuery] = useState('');
  const [searched, setSearched] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saved, setSaved] = useState<Saved | null>(null);
  const [recent, setRecent] = useState<Recent | null>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  // Aynı kayıt için hep aynı numara: bağlantı kopup tekrar basılırsa ikinci kayıt açılmaz
  const requestId = useRef(newId());

  const loadRecent = useCallback(() => { api<Recent>('/photo-product/recent').then(setRecent).catch(() => undefined); }, []);
  useEffect(() => { loadRecent(); }, [loadRecent]);
  // Sonuç ve hata mesajları üstte: uzun formun altındayken de görünsün
  useEffect(() => { window.scrollTo({ top: 0 }); }, [step, error]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  function restart() {
    setStep('photo'); setPreview(null); setPhotoPath(null); setCandidates([]); setSelected(null); setForm(EMPTY);
    setQuantity(''); setQuery(''); setSearched(false); setError(''); setNotice(''); setSaved(null);
    requestId.current = newId();
  }

  async function takePhoto(file: File | undefined) {
    if (!file) return;
    restart();
    setBusy('Ürün tanınıyor…');
    try {
      const jpeg = await toJpeg(file);
      setPreview(URL.createObjectURL(jpeg));
      const data = new FormData();
      data.append('file', jpeg, 'urun.jpg');
      const result = await api<Recognized>('/photo-product/recognize', { method: 'POST', body: data });
      setPhotoPath(result.photoPath);
      setCandidates(result.candidates);
      if (result.suggestion) {
        setForm({ ...EMPTY, ...result.suggestion });
        setQuery(result.suggestion.name);
        setSearched(true);
      }
      setNotice(result.aiError ?? '');
      setStep('match');
    } catch (e) {
      setPreview(null);
      setError(e instanceof Error ? e.message : 'Fotoğraf gönderilemedi.');
    } finally {
      setBusy('');
    }
  }

  async function search() {
    if (query.trim().length < 2) return;
    setBusy('Aranıyor…'); setError('');
    try {
      setCandidates(await api<Candidate[]>(`/photo-product/search?q=${encodeURIComponent(query.trim())}`));
      setSearched(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Arama yapılamadı.');
    } finally { setBusy(''); }
  }

  function choose(candidate: Candidate) {
    setSelected(candidate); setQuantity(''); setError(''); requestId.current = newId(); setStep('count');
  }

  async function save(path: string, json: Record<string, unknown>) {
    setBusy('Kaydediliyor…'); setError('');
    try {
      setSaved(await api<Saved>(path, { method: 'POST', json: { ...json, photoPath, clientRequestId: requestId.current } }));
      setStep('done');
      loadRecent();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Kaydedilemedi.');
    } finally { setBusy(''); }
  }

  function saveCount() {
    if (quantity === '') { setError('Saydığınız adedi yazın.'); return; }
    void save('/photo-product/count', { kind: selected!.kind, id: selected!.id, quantity: Number(quantity) });
  }

  function saveNew(publish: boolean) {
    const price = parseMoney(form.price);
    const cost = parseMoney(form.cost);
    if (form.name.trim().length < 3) { setError('Ürün adını yazın.'); return; }
    if (!form.category) { setError('Kategori seçin.'); return; }
    if (quantity === '') { setError('Saydığınız adedi yazın.'); return; }
    if (Number.isNaN(price) || Number.isNaN(cost)) { setError('Fiyatı sadece rakamla yazın. Örnek: 1250'); return; }
    if (publish && !(price > 0)) { setError('Satışa açmak için fiyat yazın.'); return; }
    if (publish && Number(quantity) < 1) { setError('Satışa açmak için adet en az 1 olmalı.'); return; }
    if (publish && cost > 0 && price < cost * 1.2 && !window.confirm(`Fiyat (${money(price)}), KDV dahil maliyetin (${money(cost * 1.2)}) altında. Zararına satışa açılsın mı?`)) return;
    if (publish && !window.confirm(`${form.name.trim()}\n${quantity} adet · ${money(price)}\n\nerhanflowers.com'da satışa açılsın mı?`)) return;
    void save('/photo-product/create', { ...form, price, cost, quantity: Number(quantity), publish });
  }

  const set = (key: keyof typeof EMPTY) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const input = 'mt-1 h-12 w-full rounded-lg border border-line bg-white px-3 text-base';
  const primary = 'flex min-h-[56px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 text-lg font-semibold text-white disabled:opacity-50';
  const secondary = 'flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-line bg-white px-4 font-semibold disabled:opacity-50';

  return (
    <AdminShell title="Fotoğrafla Ürün">
      <div className="mx-auto w-full max-w-xl space-y-4 pb-10">
        <p className="text-sm text-slate-600">Ürünü çekin, adedini yazın; isterseniz sitede satışa açın.</p>

        <input ref={cameraRef} data-testid="camera" type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { void takePhoto(e.target.files?.[0]); e.target.value = ''; }} />
        <input ref={galleryRef} type="file" accept="image/*" className="hidden" onChange={(e) => { void takePhoto(e.target.files?.[0]); e.target.value = ''; }} />

        {/* eslint-disable-next-line @next/next/no-img-element */}
        {preview && step !== 'done' && <img src={preview} alt="Çekilen ürün" className="max-h-64 w-full rounded-xl border border-line bg-white object-contain" />}
        {busy && <p role="status" className="flex items-center gap-2 rounded-lg bg-slate-100 p-3 font-medium"><Loader2 className="animate-spin" size={18} /> {busy}</p>}
        {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-800">{error}</p>}
        {notice && step === 'match' && <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{notice}</p>}

        {step === 'photo' && !busy && (
          <div className="space-y-3">
            <button type="button" className={`${primary} min-h-[96px]`} onClick={() => cameraRef.current?.click()}><Camera size={28} /> Fotoğraf çek</button>
            <button type="button" className={secondary} onClick={() => galleryRef.current?.click()}>Galeriden seç</button>
          </div>
        )}

        {step === 'match' && (
          <div className="space-y-3">
            <h2 className="text-lg font-semibold">Bu ürün ERP&apos;de var mı?</h2>
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void search(); }}>
              <input aria-label="Ürün ara" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Ürün adı, kod veya barkod" className="h-12 min-w-0 flex-1 rounded-lg border border-line px-3 text-base" />
              <button type="submit" aria-label="Ara" disabled={Boolean(busy)} className="flex h-12 w-12 items-center justify-center rounded-lg border border-line bg-white"><Search size={20} /></button>
            </form>
            {candidates.map((c) => (
              <button key={`${c.kind}-${c.id}`} type="button" disabled={!c.countable || Boolean(busy)} onClick={() => choose(c)} className="flex w-full items-center gap-3 rounded-xl border border-line bg-white p-3 text-left disabled:opacity-60">
                <Thumb src={c.imageUrl} />
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold">{c.name}</span>
                  <span className="block text-sm text-slate-600">
                    {c.kind === 'CARD' ? 'Stok kartı' : `İlan${c.store === 'FLORA' ? ' · Flora' : ''}`}{c.code ? ` · ${c.code}` : ''}
                  </span>
                  <span className="block text-sm text-slate-600">
                    {!c.countable ? 'Adedi parçalardan hesaplanır; gövde, yaprak ve saksıyı ayrı sayın' : c.quantity === null ? 'Stok kartı yok, sayınca açılır' : `Kayıtlı: ${c.quantity.toLocaleString('tr-TR')} ${c.unit}`}
                  </span>
                </span>
              </button>
            ))}
            {searched && !busy && candidates.length === 0 && <p className="text-sm text-slate-600">Benzer kayıt bulunamadı.</p>}
            <button type="button" className={primary} disabled={Boolean(busy)} onClick={() => { setError(''); setQuantity(''); requestId.current = newId(); setStep('new'); }}><Plus /> Yok, yeni ürün</button>
            <button type="button" className={secondary} onClick={restart}>Baştan çek</button>
          </div>
        )}

        {step === 'count' && selected && (
          <div className="space-y-3">
            <h2 className="text-lg font-semibold">{selected.name}</h2>
            <p className="text-sm text-slate-600">{selected.quantity === null ? 'Bu ürün için stok kartı açılacak.' : `Kayıtlı adet: ${selected.quantity.toLocaleString('tr-TR')} ${selected.unit}`} Saydığınız <b>toplam</b> adedi yazın.</p>
            <Quantity value={quantity} onChange={setQuantity} />
            <button type="button" className={primary} disabled={Boolean(busy)} onClick={saveCount}>Sayımı kaydet</button>
            <button type="button" className={secondary} disabled={Boolean(busy)} onClick={() => { setError(''); setStep('match'); }}>Geri</button>
          </div>
        )}

        {step === 'new' && (
          <div className="space-y-3">
            <label className="block text-sm font-medium">Ürün adı<input value={form.name} onChange={set('name')} maxLength={150} className={input} /></label>
            <label className="block text-sm font-medium">Kategori
              <select value={form.category} onChange={set('category')} className={input}><option value="">Seçin</option>{CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select>
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm font-medium">Boy / ölçü<input value={form.size} onChange={set('size')} placeholder="150 cm" maxLength={40} className={input} /></label>
              <label className="block text-sm font-medium">Renk<input value={form.color} onChange={set('color')} maxLength={40} className={input} /></label>
            </div>
            <div><p className="mb-1 text-sm font-medium">Kaç adet var?</p><Quantity value={quantity} onChange={setQuantity} /></div>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm font-medium">Satış fiyatı (₺)<input value={form.price} onChange={set('price')} inputMode="decimal" className={input} /></label>
              <label className="block text-sm font-medium">Maliyet (KDV hariç)<input value={form.cost} onChange={set('cost')} inputMode="decimal" placeholder="İsteğe bağlı" className={input} /></label>
            </div>
            <label className="block text-sm font-medium">Açıklama<textarea value={form.description} onChange={set('description')} rows={4} maxLength={3000} className="mt-1 w-full rounded-lg border border-line p-3 text-base" /></label>
            <button type="button" className={primary} disabled={Boolean(busy)} onClick={() => saveNew(true)}>Sitede satışa aç</button>
            <button type="button" className={secondary} disabled={Boolean(busy)} onClick={() => saveNew(false)}>Sadece stoğa kaydet</button>
            <button type="button" className="w-full py-2 text-sm underline" disabled={Boolean(busy)} onClick={() => { setError(''); setStep('match'); }}>Geri</button>
            <p className="text-xs text-slate-500">Ürün yalnızca erhanflowers.com&apos;da satılır, pazaryerlerine gitmez. Adet bitince siteden kendiliğinden kalkar.</p>
          </div>
        )}

        {step === 'done' && saved && (
          <div className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
            <p className="flex items-center gap-2 text-lg font-semibold text-emerald-900"><CheckCircle2 /> {saved.productId ? 'Satışa açıldı' : 'Kaydedildi'}</p>
            <p>{saved.name}{saved.sku ? ` · ${saved.sku}` : ''}<br />Adet: {saved.previous.toLocaleString('tr-TR')} → <b>{saved.quantity.toLocaleString('tr-TR')}</b></p>
            {saved.siteUrl && <p className="text-sm">Sitede 1–2 dakika içinde görünür. <a className="font-semibold underline" href={saved.siteUrl} target="_blank" rel="noreferrer">Sitede bak</a></p>}
            <button type="button" className={primary} onClick={() => { restart(); cameraRef.current?.click(); }}><Camera /> Sıradaki ürün</button>
          </div>
        )}

        {recent && recent.total > 0 && (step === 'photo' || step === 'done') && (
          <section className="space-y-2">
            <h2 className="font-semibold">Bugün sayılanlar: {recent.total}</h2>
            {recent.rows.map((r) => (
              <div key={r.id} className="flex items-center gap-3 rounded-lg border border-line bg-white p-2">
                <Thumb src={r.imageUrl} size="h-12 w-12" />
                <span className="min-w-0 flex-1 text-sm"><span className="block truncate font-medium">{r.name}</span><span className="text-slate-600">{r.previous.toLocaleString('tr-TR')} → {r.quantity.toLocaleString('tr-TR')} adet{r.onSite ? ' · sitede satışta' : ''}</span></span>
              </div>
            ))}
          </section>
        )}
      </div>
    </AdminShell>
  );
}
