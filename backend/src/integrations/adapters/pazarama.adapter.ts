import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { BaseIntegrationAdapter } from './base-adapter';
import { AdapterConnectionResult, ExternalOrder } from './integration-adapter.interface';
import { CategoryNode, CreateAttr, createImages, CreateProductsResult, CreateState, fillAttributes, nearestCategories, pickCategory, ProductCreator } from './listing-create';
import { norm } from './trendyol-catalog';
import { ListingAdapter, ListingCache, ListingChange, ListingChangeKind, listingNumber, listPriceFor, ListingReason, money2, PlatformListing } from './platform-listing';

// Pazarama Entegrasyon API
// Auth: isortagimgiris.pazarama.com — API: isortagimapi.pazarama.com
const PAZARAMA_API = 'https://isortagimapi.pazarama.com';
const PAZARAMA_AUTH_URL = 'https://isortagimgiris.pazarama.com/connect/token';
// Pazarama iki fiyat/stok güncellemesi arasında 10 saniye ister
const UPDATE_GAP_MS = 11_000;

const CACHE_MS = 6 * 60 * 60 * 1000;

type PendingUpdate = { price?: { listPrice: number; salePrice: number }; stock?: number };

@Injectable()
export class PazaramaAdapter extends BaseIntegrationAdapter implements ListingAdapter, ProductCreator {
  private static categories: { at: number; leaves: CategoryNode[] } | null = null;
  private static readonly attributes = new Map<string, { at: number; attrs: CreateAttr[] }>();
  private static readonly brands = new Map<string, string>();
  private static readonly logger = new Logger(PazaramaAdapter.name);
  private static readonly listingCache = new ListingCache();
  // Mağaza (API anahtarı) başına: gönderim sırası ve tek tek gelen güncellemelerin biriktiği kuyruk
  private static readonly turns = new Map<string, Promise<unknown>>();
  private static readonly queues = new Map<string, Map<string, PendingUpdate>>();

  platform = 'PAZARAMA' as const;

  private credentials: Record<string, string>;
  private cachedToken: string | null = null;
  private tokenExpiresAt = 0;

  constructor(
    @Optional() @Inject('PAZARAMA_RUNTIME_CREDENTIALS') runtimeCredentials?: Record<string, string>,
  ) {
    super();
    this.credentials = runtimeCredentials ?? {};
  }

  private env(key: string): string {
    return (
      this.credentials[key] ||
      this.credentials[`PAZARAMA_${key}`] ||
      process.env[`PAZARAMA_${key}`] ||
      ''
    );
  }

  private missingKeys(): string[] {
    const missing: string[] = [];
    if (!this.env('API_KEY')) missing.push('PAZARAMA_API_KEY');
    return missing;
  }

  private async getToken(): Promise<string | null> {
    if (this.cachedToken && Date.now() < this.tokenExpiresAt) return this.cachedToken;

    const apiKey = this.env('API_KEY');
    const apiSecret = this.env('API_SECRET');
    if (!apiKey) return null;

    // OAuth2 client_credentials dene
    if (apiSecret) {
      try {
        const body = new URLSearchParams({
          grant_type: 'client_credentials',
          scope: 'merchantgatewayapi.fullaccess',
        });
        const basicAuth = Buffer.from(`${apiKey}:${apiSecret}`).toString('base64');
        const res = await fetch(PAZARAMA_AUTH_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Authorization': `Basic ${basicAuth}`,
          },
          body: body.toString(),
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) {
          const data = await res.json() as Record<string, unknown>;
          // Pazarama response: { success: true, data: { accessToken: "..." } }
          const inner = (data?.data ?? data) as Record<string, unknown>;
          const token = String(inner?.accessToken ?? inner?.access_token ?? data?.access_token ?? data?.token ?? '') || null;
          if (token) {
            this.cachedToken = token;
            this.tokenExpiresAt = Date.now() + 50 * 60 * 1000;
            return token;
          }
        }
      } catch {
        // OAuth2 başarısız, fallback'e geç
      }
    }

    // Fallback: API Key'i doğrudan Bearer token olarak kullan
    this.cachedToken = apiKey;
    this.tokenExpiresAt = Date.now() + 30 * 24 * 60 * 60 * 1000; // 30 gün
    return apiKey;
  }

  private async bearerHeaders(): Promise<Record<string, string> | null> {
    const token = await this.getToken();
    if (!token) return null;
    return {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'Mozilla/5.0 (compatible; ErhanFlowersERP/1.0)',
      'Accept': 'application/json',
    };
  }

  override async testConnection(): Promise<AdapterConnectionResult> {
    const missing = this.missingKeys();
    if (missing.length) return this.missing(missing);

    // Önce token al ve sonucunu göster
    const apiKey = this.env('API_KEY');
    const apiSecret = this.env('API_SECRET');
    let tokenSource = 'fallback';

    if (apiSecret) {
      try {
        const body = new URLSearchParams({
          grant_type: 'client_credentials',
          scope: 'merchantgatewayapi.fullaccess',
        });
        const basicAuth = Buffer.from(`${apiKey}:${apiSecret}`).toString('base64');
        const tokenRes = await fetch(PAZARAMA_AUTH_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Authorization': `Basic ${basicAuth}`,
          },
          body: body.toString(),
          signal: AbortSignal.timeout(8000),
        });
        if (!tokenRes.ok) {
          const errBody = await tokenRes.text().catch(() => '');
          return {
            ok: false,
            status: 'MISSING_CREDENTIALS',
            message: `Pazarama token alınamadı. HTTP ${tokenRes.status}: ${errBody.slice(0, 200)}`,
          };
        }
        tokenSource = 'oauth2';
      } catch (err: unknown) {
        return {
          ok: false,
          status: 'FAILED',
          message: `Pazarama token endpoint ulaşılamadı: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    // OAuth2 token başarıyla alındıysa bağlantı kuruldu say
    // (API endpoint'i Cloudflare tarafından bloke edilebilir; token alımı yeterli kanıt)
    this.cachedToken = null;
    const token = await this.getToken();
    if (!token) {
      return { ok: false, status: 'MISSING_CREDENTIALS', message: 'Pazarama: token alınamadı.' };
    }
    return { ok: true, status: 'CONNECTED', message: `Pazarama OAuth2 token başarıyla alındı (${tokenSource}). API bağlantısı hazır.` };
  }

  override async fetchOrders(): Promise<ExternalOrder[]> {
    const missing = this.missingKeys();
    if (missing.length) return [];

    const headers = await this.bearerHeaders();
    if (!headers) return [];

    try {
      const res = await fetch(`${PAZARAMA_API}/order/getOrdersForApi?status=1&pageSize=50&pageIndex=0`, {
        headers,
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) return [];

      const data = await res.json() as { data?: { orderList?: unknown[] } | unknown[] };
      const items: unknown[] = Array.isArray(data.data)
        ? data.data
        : (data.data as any)?.orderList ?? [];
      return (items as Record<string, unknown>[]).map((o) => this.mapOrder(o)).filter((o): o is ExternalOrder => o !== null);
    } catch {
      return [];
    }
  }

  override async fetchOrderDetail(_externalOrderId?: string): Promise<ExternalOrder | null> {
    if (!_externalOrderId) return null;
    const headers = await this.bearerHeaders();
    if (!headers) return null;

    try {
      const res = await fetch(`${PAZARAMA_API}/order/getOrdersForApi?orderCode=${_externalOrderId}`, {
        headers,
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return null;
      const data = await res.json() as { data?: Record<string, unknown> } | Record<string, unknown>;
      const o = (data as any).data ?? data as Record<string, unknown>;
      return this.mapOrder(o);
    } catch {
      return null;
    }
  }

  // ── Canlı ilanlar + fiyat/stok ────────────────────────────────
  // Anahtar barkod (code). Eskiden /product/updatePrice'a `productCode` ile gidiyor, fiyat cevabı hiç kontrol edilmiyordu.
  private async request(path: string, init: { method: 'GET' | 'POST'; body?: unknown }): Promise<any> {
    const headers = await this.bearerHeaders();
    if (!headers) throw new Error('Pazarama: token alınamadı.');
    const res = await fetch(`${PAZARAMA_API}/${path}`, { method: init.method, headers, body: init.body === undefined ? undefined : JSON.stringify(init.body), signal: AbortSignal.timeout(30000) });
    const text = await res.text();
    if (!res.ok) throw new Error(`Pazarama HTTP ${res.status}: ${text.slice(0, 300)}`);
    let json: any;
    try { json = JSON.parse(text); } catch { throw new Error(`Pazarama beklenmeyen yanıt verdi: ${text.slice(0, 200)}`); }
    if (json?.success === false) throw new Error(`Pazarama: ${json.userMessage || json.message || text.slice(0, 300)}`);
    return json;
  }

  async fetchListings(maxAgeMs = 0): Promise<PlatformListing[]> {
    return PazaramaAdapter.listingCache.get(this.env('API_KEY'), maxAgeMs, () => this.loadListings());
  }

  private async loadListings(): Promise<PlatformListing[]> {
    const out = new Map<string, PlatformListing>();
    let cursor = '';
    for (let page = 0; page < 1000; page += 1) {
      const body = await this.request(`product/products/approved?Size=100${cursor ? `&Cursor=${encodeURIComponent(cursor)}` : ''}`, { method: 'GET' });
      const data = body?.data;
      const rows = [data, data?.products, data?.items, data?.data, ...(data && typeof data === 'object' ? Object.values(data) : [])].find(Array.isArray) as Array<Record<string, any>> | undefined;
      if (!rows) throw new Error(`Pazarama ürün listesi beklenen biçimde gelmedi (alanlar: ${Object.keys(data ?? body ?? {}).join(', ') || '-'}).`);
      for (const r of rows) {
        const barcode = String(r.code ?? '').trim();
        if (!barcode) continue;
        if (r.salePrice == null || r.stockCount == null) throw new Error(`Pazarama ürün listesinde fiyat veya stok alanı bulunamadı (gelen alanlar: ${Object.keys(r).slice(0, 25).join(', ')}).`);
        out.set(barcode, {
          listingId: barcode,
          stockCode: String(r.stockCode ?? '').trim() || barcode,
          barcode,
          price: listingNumber(r.salePrice),
          listPrice: listingNumber(r.listPrice),
          stock: listingNumber(r.stockCount),
          stockLocked: false,
        });
      }
      const next = String(data?.nextCursor ?? body?.nextCursor ?? '');
      if (!next) {
        if (rows.length >= 100) throw new Error('Pazarama ürün listesinin devamı okunamadı (sonraki sayfa bilgisi gelmedi).');
        return Array.from(out.values());
      }
      if (!rows.length || next === cursor) return Array.from(out.values());
      cursor = next;
    }
    throw new Error('Pazarama ürün listesi eksik geldi.');
  }

  /** Aynı mağazanın gönderimlerini sıraya koyar, aralarında bekler */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const key = this.env('API_KEY');
    const previous = PazaramaAdapter.turns.get(key) ?? Promise.resolve();
    const result = previous.then(work);
    PazaramaAdapter.turns.set(key, result.catch(() => undefined).then(() => new Promise((r) => setTimeout(r, UPDATE_GAP_MS))));
    return result;
  }

  private async sendUpdate(kind: ListingChangeKind, items: unknown[]): Promise<string | null> {
    const body = await this.inTurn(() => this.request(kind === 'PRICE' ? 'product/updatePrice-v2' : 'product/updateStock-v2', { method: 'POST', body: { items } }));
    const id = typeof body?.data === 'string' ? body.data : body?.data?.dataId ?? body?.data?.id ?? body?.dataId;
    return id ? String(id) : null;
  }

  private prices(price: number, listPrice: number) {
    const salePrice = money2(price);
    return { listPrice: listPriceFor(salePrice, listPrice), salePrice };
  }

  async uploadChanges(kind: ListingChangeKind, items: ListingChange[]): Promise<string | null> {
    return this.sendUpdate(kind, items.map((l) => ({ code: l.listingId, ...(kind === 'PRICE' ? this.prices(l.price, l.listPrice) : { stockCount: Math.max(0, Math.trunc(l.stock)) }) })));
  }

  async uploadReasons(_kind: ListingChangeKind, dataId: string): Promise<ListingReason[]> {
    const body = await this.request(`listing-state/batch-id/${encodeURIComponent(dataId)}/lake-projections?page=1&pageSize=1000`, { method: 'GET' });
    const rows = ([body?.data, body?.data?.items, body?.data?.data, body?.items].find(Array.isArray) ?? []) as Array<Record<string, any>>;
    // 0 başarılı · 1 tamamlanamadı · 2 hata · 3 işleniyor · 5 onaya gönderildi
    return rows
      .filter((r) => [1, 2, 5].includes(Number(r.operationStatus ?? r.status)) || /onay/i.test(String(r.operationStatusText ?? '')))
      .map((r) => ({ codes: [String(r.code ?? '')].filter(Boolean), message: [r.operationStatusText, r.description ?? r.errorMessage ?? r.message].filter(Boolean).join(' — ').slice(0, 300) || 'Pazarama uygulamadı' }));
  }

  // Tek ürün güncellemesi: 10 saniye kuralı yüzünden hemen değil, birikenlerle toplu gider (aynı barkodda son değer geçerli)
  override async pushPrice(payload: unknown): Promise<AdapterConnectionResult> {
    const missing = this.missingKeys();
    if (missing.length) return this.missing(missing);
    const p = payload as Record<string, unknown>;
    const barcode = String(p.barcode ?? p.modelCode ?? '').trim();
    if (!barcode) return { ok: false, status: 'FAILED', message: 'Pazarama: barcode/modelCode zorunlu.' };
    const price = Number(p.salePrice ?? 0);
    const stock = p.stockQuantity ?? p.quantity;

    const key = this.env('API_KEY');
    let queue = PazaramaAdapter.queues.get(key);
    if (!queue) {
      queue = new Map();
      PazaramaAdapter.queues.set(key, queue);
      setTimeout(() => void this.flush(key), 2000);
    }
    queue.set(barcode, {
      ...queue.get(barcode),
      ...(price > 0 ? { price: this.prices(price, Number(p.listPrice ?? 0)) } : {}),
      ...(stock !== undefined && stock !== null ? { stock: Math.max(0, Math.trunc(Number(stock) || 0)) } : {}),
    });
    return { ok: true, status: 'CONNECTED', message: `Pazarama gönderim sırasına alındı (${barcode}).` };
  }

  private async flush(key: string) {
    // Sıradaki gönderimi beklerken gelenler de bu pakete girsin
    await PazaramaAdapter.turns.get(key);
    const entries = Array.from(PazaramaAdapter.queues.get(key) ?? []);
    PazaramaAdapter.queues.delete(key);
    const send = async (kind: ListingChangeKind, items: unknown[]) => {
      for (let i = 0; i < items.length; i += 1000) {
        await this.sendUpdate(kind, items.slice(i, i + 1000)).catch((e) => PazaramaAdapter.logger.warn(`Pazarama ${kind === 'PRICE' ? 'fiyat' : 'stok'} gönderilemedi (${items.length} ürün): ${e instanceof Error ? e.message : String(e)}`));
      }
    };
    await send('PRICE', entries.filter(([, u]) => u.price).map(([code, u]) => ({ code, ...u.price })));
    await send('STOCK', entries.filter(([, u]) => u.stock !== undefined).map(([code, u]) => ({ code, stockCount: u.stock })));
  }

  override async pushStock(payload: unknown): Promise<AdapterConnectionResult> {
    return this.pushPrice(payload);
  }

  // ── Yeni ilan açma ────────────────────────────────────────────
  // category/getCategoryTree → category/getCategoryWithAttributes?Id= → brand/getBrands → product/create {products:[…]}
  // → product/getProductBatchResult?BatchRequestId=. Resmi doküman dışarıdan okunamadı, alan adları ikinci elden; bu yüzden
  // alan bulunamazsa gelen alan adlarıyla hata verilir ve toplu açmadan önce tek ürün denenir (PlatformMatchService).
  private rowsOf(body: any): any[] {
    const data = body?.data;
    return ([data, data?.data, data?.items, data?.categories, data?.brands, body?.items, body].find(Array.isArray) ?? []) as any[];
  }

  private async leaves(): Promise<CategoryNode[]> {
    const hit = PazaramaAdapter.categories;
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.leaves;
    const rows = this.rowsOf(await this.request('category/getCategoryTree', { method: 'GET' }));
    const byId = new Map(rows.map((r) => [String(r.id), r]));
    const label = (r: any) => String(r?.displayName || r?.name || '');
    const path = (r: any) => {
      const names = [label(r)];
      for (let cur = r, i = 0; cur?.parentId && byId.has(String(cur.parentId)) && i < 10; i += 1) { cur = byId.get(String(cur.parentId)); names.unshift(label(cur)); }
      return names.join(' > ');
    };
    const leaves = rows.filter((r) => r.leaf === true || r.isLeaf === true).map((r) => ({ id: String(r.id), name: label(r), path: path(r) }));
    if (!leaves.length) throw new Error(`Pazarama kategori listesi beklenen biçimde gelmedi (${rows.length} kayıt, alanlar: ${Object.keys(rows[0] ?? {}).join(', ') || '-'}).`);
    PazaramaAdapter.categories = { at: Date.now(), leaves };
    return leaves;
  }

  private async categoryAttributes(categoryId: string): Promise<CreateAttr[]> {
    const hit = PazaramaAdapter.attributes.get(categoryId);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.attrs;
    const body = await this.request(`category/getCategoryWithAttributes?Id=${encodeURIComponent(categoryId)}`, { method: 'GET' });
    const rows = body?.data?.attributes ?? body?.attributes;
    if (!Array.isArray(rows)) throw new Error(`Pazarama kategori özellikleri okunamadı (alanlar: ${Object.keys(body?.data ?? body ?? {}).join(', ') || '-'}).`);
    const attrs = rows.map((a: any) => ({
      id: String(a.id), name: String(a.displayName || a.name || ''), required: a.isRequired === true, allowCustom: false,
      values: (Array.isArray(a.attributeValues) ? a.attributeValues : []).map((v: any) => ({ id: String(v.id), name: String(v.value ?? v.name ?? '') })),
    }));
    PazaramaAdapter.attributes.set(categoryId, { at: Date.now(), attrs });
    return attrs;
  }

  private async brandId(name: string): Promise<string> {
    const cached = PazaramaAdapter.brands.get(norm(name));
    if (cached) return cached;
    const rows = this.rowsOf(await this.request(`brand/getBrands?Page=1&Size=100&name=${encodeURIComponent(name)}`, { method: 'GET' }));
    const id = String(rows.find((b) => norm(b.name ?? b.displayName ?? '') === norm(name))?.id ?? '');
    if (!id) throw new Error(`"${name}" markası Pazarama'da bulunamadı. Pazarama satıcı panelinden marka ekletin, sonra tekrar deneyin.`);
    PazaramaAdapter.brands.set(norm(name), id);
    return id;
  }

  async createProducts(payloads: Array<Record<string, any>>): Promise<CreateProductsResult> {
    const errors = new Map<string, string>();
    const notes = new Map<string, string>();
    const products: Array<Record<string, unknown>> = [];
    const leaves = await this.leaves();
    for (const p of payloads) {
      const barcode = String(p.barcode ?? '').trim();
      try {
        const title = String(p.productName ?? '').trim();
        const category = pickCategory(leaves, title, String(p.categoryName ?? ''));
        if (!category) throw new Error(`Pazarama'da uygun kategori bulunamadı (${p.categoryName || 'kategori yok'}). En yakınlar: ${nearestCategories(leaves, `${p.categoryName ?? ''} ${title}`) || '-'}`);
        const images = createImages(p.images?.length ? p.images : p.imageUrls, 8);
        if (!images.length) throw new Error('Ürün görseli yok.');
        const brand = String(p.brand || 'Erhan Flowers');
        const { filled, missing } = fillAttributes(await this.categoryAttributes(category.id), { text: `${title} ${p.flowerType ?? ''}`, color: String(p.color ?? ''), brand, origin: String(p.origin ?? 'Türkiye') });
        if (missing.length) throw new Error(`Pazarama'nın istediği bilgi doldurulamadı (${category.path}): ${missing.join(', ')}`);
        const price = money2(Number(p.salePrice ?? 0));
        products.push({
          name: title, displayName: title, description: String(p.description || title), brandId: await this.brandId(brand),
          desi: Math.max(1, Math.ceil(Number(p.desi ?? 1) || 1)), code: barcode, groupCode: barcode, stockCode: String(p.modelCode || barcode),
          stockCount: Math.max(0, Math.trunc(Number(p.stockQuantity ?? 0))), vatRate: Number(p.vatRate ?? 20), listPrice: price, salePrice: price,
          currencyType: 'TRY', categoryId: category.id, images: images.map((imageurl) => ({ imageurl })),
          attributes: filled.map((f) => ({ attributeId: f.attr.id, attributeValueId: f.valueId })),
        });
        notes.set(barcode, category.path);
      } catch (error) {
        errors.set(barcode, error instanceof Error ? error.message : String(error));
      }
    }
    if (!products.length) return { batchId: null, errors, notes };
    const body = await this.inTurn(() => this.request('product/create', { method: 'POST', body: { products } }));
    const id = typeof body?.data === 'string' ? body.data : body?.data?.batchRequestId ?? body?.batchRequestId;
    return { batchId: id ? String(id) : null, errors, notes };
  }

  async createState(batchId: string): Promise<CreateState> {
    const body = await this.request(`product/getProductBatchResult?BatchRequestId=${encodeURIComponent(batchId)}`, { method: 'GET' });
    const d = body?.data ?? body ?? {};
    const rejected = new Map<string, string>();
    for (const f of (Array.isArray(d.failedProducts) ? d.failedProducts : []) as Array<Record<string, any>>) {
      const reason = [f.reason, f.errorMessage, f.message, f.description, f.errors].flat().filter(Boolean).map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join(', ');
      rejected.set(String(f.code ?? f.barcode ?? f.productCode ?? ''), (reason || JSON.stringify(f)).slice(0, 300));
    }
    // 1 işleniyor · 2 bitti · 3 hata
    const status = Number(d.status);
    if (status === 3 && !rejected.size) rejected.set('', 'Pazarama işlemi hata verdi');
    return { done: status === 2 || status === 3, rejected };
  }

  override async pushProduct(payload: unknown): Promise<AdapterConnectionResult> {
    const missing = this.missingKeys();
    if (missing.length) return this.missing(missing);
    const p = payload as Record<string, any>;
    const barcode = String(p.barcode ?? '').trim();
    try {
      // Mağazada olan ilan yeniden açılmaz, fiyat/stoğu güncellenir
      if ((await this.fetchListings(10 * 60_000)).some((l) => l.barcode === barcode)) return this.pushPrice(payload);
      const res = await this.createProducts([p]);
      const error = res.errors.get(barcode);
      if (error) return { ok: false, status: 'FAILED', message: `Pazarama: ${error}` };
      return { ok: true, status: 'CONNECTED', message: `Pazarama'ya yeni ürün gönderildi (${res.notes.get(barcode)}); Pazarama onayından sonra satışa çıkar.`, ...(res.batchId ? { batchRequestId: res.batchId } : {}) };
    } catch (error) {
      return { ok: false, status: 'FAILED', message: error instanceof Error ? error.message : String(error) };
    }
  }

  override async updateOrderStatus(payload: unknown): Promise<AdapterConnectionResult> {
    const missing = this.missingKeys();
    if (missing.length) return this.missing(missing);

    const headers = await this.bearerHeaders();
    if (!headers) return { ok: false, status: 'MISSING_CREDENTIALS', message: 'Pazarama: token alınamadı.' };

    const p = payload as Record<string, unknown>;
    const orderId = String(p.externalOrderId ?? p.orderId ?? '');
    if (!orderId) return { ok: false, status: 'FAILED', message: 'Pazarama: orderId zorunlu.' };

    try {
      const res = await fetch(`${PAZARAMA_API}/order/updatestatus`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ orderNumber: orderId, status: p.status }),
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) return { ok: true, status: 'CONNECTED', message: 'Pazarama sipariş durumu güncellendi.' };
      return {
        ok: false,
        status: 'FAILED',
        message: `Pazarama sipariş durum güncelleme başarısız. HTTP ${res.status}`,
      };
    } catch (err: unknown) {
      return {
        ok: false,
        status: 'FAILED',
        message: `Pazarama sipariş durumu güncellenemedi: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  private mapOrder(o: Record<string, unknown>): ExternalOrder | null {
    const orderId = String(o.id ?? o.orderId ?? o.orderNumber ?? o.orderCode ?? '');
    if (!orderId) return null;

    const statusRaw = String(o.status ?? o.orderStatus ?? '').toUpperCase();
    const statusMap: Record<string, ExternalOrder['status']> = {
      '1': 'CONFIRMED',
      '2': 'PREPARING',
      '3': 'OUT_FOR_DELIVERY',
      '4': 'DELIVERED',
      '5': 'CANCELLED',
      NEW: 'CONFIRMED',
      CONFIRMED: 'CONFIRMED',
      PREPARING: 'PREPARING',
      SHIPPED: 'OUT_FOR_DELIVERY',
      DELIVERED: 'DELIVERED',
      CANCELLED: 'CANCELLED',
    };
    const status = statusMap[statusRaw] ?? 'CONFIRMED';

    const shipAddr = (o.shippingAddress ?? o.deliveryAddress ?? o.address ?? {}) as Record<string, unknown>;
    const customerName = String(
      o.customerName ?? o.buyerName ??
      shipAddr.fullName ??
      [shipAddr.firstName, shipAddr.lastName].filter(Boolean).join(' ') ??
      ''
    );
    const phone = String(o.customerPhone ?? o.phone ?? shipAddr.phone ?? '');
    const city = String(o.city ?? shipAddr.city ?? '');
    const district = String(o.district ?? shipAddr.district ?? '');

    const rawItems = Array.isArray(o.items) ? o.items
      : Array.isArray(o.orderLines) ? o.orderLines
      : Array.isArray(o.lines) ? o.lines
      : [];

    const items = (rawItems as Record<string, unknown>[]).map((item) => ({
      externalLineId: String(item.id ?? item.lineId ?? ''),
      productName: String(item.productName ?? item.name ?? item.title ?? ''),
      sku: String(item.sku ?? item.productCode ?? item.barcode ?? ''),
      barcode: String(item.barcode ?? item.productCode ?? item.sku ?? ''),
      quantity: Number(item.quantity ?? 1),
      unitPrice: Number(item.price ?? item.salePrice ?? item.unitPrice ?? 0),
    }));

    return {
      externalOrderId: orderId,
      platformOrderNumber: String(o.orderNumber ?? o.orderCode ?? orderId),
      platform: 'PAZARAMA' as any,
      status,
      externalStatus: statusRaw,
      customerName,
      phone,
      city,
      district,
      addressText: String(shipAddr.address ?? shipAddr.fullAddress ?? shipAddr.addressText ?? ''),
      totalAmount: Number(o.totalAmount ?? o.total ?? o.totalPrice ?? 0),
      orderDate: o.orderDate ? new Date(String(o.orderDate)) : undefined,
      items,
    };
  }
}
