import { Inject, Injectable, Optional } from '@nestjs/common';
import { BaseIntegrationAdapter } from './base-adapter';
import { AdapterConnectionResult, ExternalOrder } from './integration-adapter.interface';
import { CategoryNode, CreateAttr, createImages, CreateProductsResult, CreateState, fillAttributes, nearestCategories, pickCategory, ProductCreator } from './listing-create';
import { norm } from './trendyol-catalog';
import { ListingAdapter, ListingCache, ListingChange, ListingChangeKind, listingNumber, listPriceFor, ListingReason, money2, PlatformListing } from './platform-listing';

// Idefix Merchant API
// Siparişler: https://merchantapi.idefix.com/oms/{vendorId}/list-v2
// Stok/Fiyat: https://merchantapi.idefix.com/pim/catalog/{vendorId}/inventory-upload
// Auth: X-API-KEY: base64(apiKey:apiSecret) — developer.idefix.com/authorization
const IDEFIX_API = 'https://merchantapi.idefix.com/pim/catalog';
const IDEFIX_PIM = 'https://merchantapi.idefix.com/pim';
const IDEFIX_OMS_API = 'https://merchantapi.idefix.com/oms';

const CACHE_MS = 6 * 60 * 60 * 1000;
const FAILURES: Record<string, string> = {
  CATEGORY_MANDATORY_ATTRIBUTE_MISSED: 'Kategorinin zorunlu özelliği eksik',
  BRAND_NOT_EXIST: 'Marka İdefix\'te yok',
  PRODUCT_IMAGE_MANDATORY_ONCREATE: 'Ürün görseli zorunlu',
  VENDOR_CATEGORY_ACCESS_DENIED: 'Bu kategoride ürün açma yetkiniz yok (İdefix panelinden istenmeli)',
  BRAND_EXCLUSIVE_NOT_AUTHORIZED: 'Bu marka için yetkiniz yok',
  VENDOR_BRAND_ACCESS_DENIED: 'Marka mağazanıza tanımlı değil (İdefix panelinden istenmeli)',
  VENDOR_ACCESS_DENIED: 'İdefix satıcı hesabı onaylı değil',
  VENDOR_IN_VACATION_MODE: 'İdefix mağazanız tatil modunda',
  BRAND_FAILED_TO_MATCH: 'Ürün İdefix kataloğunda başka markayla kayıtlı',
  CATEGORY_FAILED_TO_MATCH: 'Ürün İdefix kataloğunda başka kategoride kayıtlı',
};

@Injectable()
export class IdefixAdapter extends BaseIntegrationAdapter implements ListingAdapter, ProductCreator {
  // Kategori ağacı ve özellikler mağazadan bağımsız; süreç boyunca 6 saat saklanır
  private static categories: { at: number; leaves: CategoryNode[] } | null = null;
  private static readonly attributes = new Map<string, { at: number; attrs: CreateAttr[] }>();
  private static readonly brands = new Map<string, number>();

  private static readonly listingCache = new ListingCache();

  platform = 'IDEFIX' as const;

  private credentials: Record<string, string>;

  constructor(
    @Optional() @Inject('IDEFIX_RUNTIME_CREDENTIALS') runtimeCredentials?: Record<string, string>,
  ) {
    super();
    this.credentials = runtimeCredentials ?? {};
  }

  private env(key: string): string {
    return (
      this.credentials[key] ||
      this.credentials[`IDEFIX_${key}`] ||
      process.env[`IDEFIX_${key}`] ||
      ''
    );
  }

  private missingKeys(): string[] {
    const missing: string[] = [];
    if (!this.env('API_KEY')) missing.push('IDEFIX_API_KEY');
    if (!this.env('API_SECRET')) missing.push('IDEFIX_API_SECRET');
    if (!this.env('SUPPLIER_ID')) missing.push('IDEFIX_SUPPLIER_ID');
    return missing;
  }

  private apiHeaders(): Record<string, string> {
    const token = Buffer.from(`${this.env('API_KEY')}:${this.env('API_SECRET')}`).toString('base64');
    return {
      'X-API-KEY': token,
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    };
  }

  override async testConnection(): Promise<AdapterConnectionResult> {
    const missing = this.missingKeys();
    if (missing.length) return this.missing(missing);

    try {
      const supplierId = this.env('SUPPLIER_ID');
      // Test OMS (sipariş listesi) — farklı auth deneyerek hata metnini al
      const omsRes = await fetch(`${IDEFIX_OMS_API}/${supplierId}/list-v2?pageSize=1&pageIndex=0`, {
        headers: this.apiHeaders(),
        signal: AbortSignal.timeout(10000),
      });
      const omsBody = await omsRes.text().catch(() => '');

      if (omsRes.ok || omsRes.status === 204) {
        return { ok: true, status: 'CONNECTED', message: 'Idefix OMS bağlantısı başarılı.' };
      }

      // Test PIM (stok/fiyat) — hata mesajı karşılaştırması için
      const pimRes = await fetch(`${IDEFIX_API}/${supplierId}/inventory-upload`, {
        method: 'POST',
        headers: this.apiHeaders(),
        body: JSON.stringify([]),
        signal: AbortSignal.timeout(10000),
      });
      const pimBody = await pimRes.text().catch(() => '');

      if (pimRes.ok || pimRes.status === 204 || pimRes.status === 400) {
        // 400 = boş payload hatası ama auth OK
        return { ok: true, status: 'CONNECTED', message: 'Idefix PIM bağlantısı başarılı.' };
      }

      const errDetail = `OMS HTTP ${omsRes.status}: ${omsBody.slice(0, 150)} | PIM HTTP ${pimRes.status}: ${pimBody.slice(0, 150)}`;
      if (omsRes.status === 401 || omsRes.status === 403) {
        return { ok: false, status: 'MISSING_CREDENTIALS', message: `Idefix kimlik doğrulama başarısız. ${errDetail}` };
      }
      if (omsRes.status < 500) {
        return { ok: true, status: 'CONNECTED', message: `Idefix API erişilebilir. ${errDetail}` };
      }
      return { ok: false, status: 'FAILED', message: `Idefix sunucu hatası. ${errDetail}` };
    } catch (err: unknown) {
      return {
        ok: false,
        status: 'FAILED',
        message: `Idefix API ulaşılamadı: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  override async fetchOrders(): Promise<ExternalOrder[]> {
    const missing = this.missingKeys();
    if (missing.length) return [];

    const supplierId = this.env('SUPPLIER_ID');
    try {
      const res = await fetch(`${IDEFIX_OMS_API}/${supplierId}/list-v2?pageSize=50&pageIndex=0`, {
        headers: this.apiHeaders(),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) return [];

      const data = await res.json() as { data?: unknown[] } | unknown[];
      const items: unknown[] = Array.isArray(data) ? data : ((data as any)?.data ?? []);
      return (items as Record<string, unknown>[]).map((o) => this.mapOrder(o)).filter((o): o is ExternalOrder => o !== null);
    } catch {
      return [];
    }
  }

  // ── Canlı ilanlar + fiyat/stok ────────────────────────────────
  // Liste GET inventory/list, gönderim POST inventory-upload {items:[…]}, sonuç GET inventory-result/{batchRequestId}
  private async request(path: string, init: { method: 'GET' | 'POST'; body?: unknown }): Promise<any> {
    return this.call(`${IDEFIX_API}/${this.env('SUPPLIER_ID')}/${path}`, init);
  }

  private async call(url: string, init: { method: 'GET' | 'POST'; body?: unknown }): Promise<any> {
    const missing = this.missingKeys();
    if (missing.length) throw new Error(`İdefix API bilgileri eksik: ${missing.join(', ')}`);
    const res = await fetch(url, { method: init.method, headers: this.apiHeaders(), body: init.body === undefined ? undefined : JSON.stringify(init.body), signal: AbortSignal.timeout(30000) });
    const text = await res.text();
    if (!res.ok) throw new Error(`İdefix HTTP ${res.status}: ${text.slice(0, 300)}`);
    try { return JSON.parse(text); } catch { throw new Error(`İdefix beklenmeyen yanıt verdi: ${text.slice(0, 200)}`); }
  }

  async fetchListings(maxAgeMs = 0): Promise<PlatformListing[]> {
    return IdefixAdapter.listingCache.get(this.env('SUPPLIER_ID'), maxAgeMs, () => this.loadListings());
  }

  private async loadListings(): Promise<PlatformListing[]> {
    const out = new Map<string, PlatformListing>();
    for (let page = 1; page <= 1000; page += 1) {
      const body = await this.request(`inventory/list?page=${page}&limit=100`, { method: 'GET' });
      const rows = body?.items as Array<Record<string, any>> | undefined;
      if (!Array.isArray(rows)) throw new Error(`İdefix ürün listesi beklenen biçimde gelmedi (alanlar: ${Object.keys(body ?? {}).join(', ') || '-'}).`);
      const before = out.size;
      for (const r of rows) {
        const barcode = String(r.barcode ?? '').trim();
        if (!barcode) continue;
        out.set(barcode, {
          listingId: barcode,
          stockCode: String(r.stockCode ?? '').trim() || barcode,
          barcode,
          price: listingNumber(r.price),
          listPrice: listingNumber(r.comparePrice),
          stock: listingNumber(r.inventoryQuantity),
          stockLocked: false,
        });
      }
      const pages = Number(body.pageCount ?? body.totalPage ?? 0);
      if (!rows.length || out.size === before || (pages > 0 && page >= pages)) {
        if (pages > page) throw new Error(`İdefix ürün listesi eksik geldi (${page} / ${pages} sayfa).`);
        return Array.from(out.values());
      }
    }
    throw new Error('İdefix ürün listesi eksik geldi.');
  }

  private async upload(items: Array<{ barcode: string; price: number; listPrice: number; stock: number }>): Promise<string | null> {
    const body = await this.request('inventory-upload', {
      method: 'POST',
      body: { items: items.map((l) => ({ barcode: l.barcode, price: money2(l.price), comparePrice: listPriceFor(l.price, l.listPrice), inventoryQuantity: Math.max(0, Math.trunc(l.stock)) })) },
    });
    return body?.batchRequestId ? String(body.batchRequestId) : null;
  }

  async uploadChanges(_kind: ListingChangeKind, items: ListingChange[]): Promise<string | null> {
    return this.upload(items.map((l) => ({ ...l, barcode: l.listingId })));
  }

  async uploadReasons(_kind: ListingChangeKind, batchId: string): Promise<ListingReason[]> {
    const body = await this.request(`inventory-result/${encodeURIComponent(batchId)}`, { method: 'GET' });
    return ((body?.items ?? []) as Array<Record<string, any>>)
      .filter((r) => (Array.isArray(r.failureReasons) && r.failureReasons.length) || /declin|fail|error/i.test(String(r.status ?? '')))
      .map((r) => ({ codes: [String(r.barcode ?? '')].filter(Boolean), message: ((Array.isArray(r.failureReasons) ? r.failureReasons : []).map((f: any) => (typeof f === 'string' ? f : f?.message ?? f?.code ?? JSON.stringify(f))).join(', ') || String(r.status)).slice(0, 300) }));
  }

  // ── Yeni ilan açma ────────────────────────────────────────────
  // developer.idefix.com: POST pim/pool/{satıcı}/create {products:[…]} → batchRequestId; sonuç GET pool/{satıcı}/batch-result/{id}.
  // Her ilan kendi başına açılır (productMainId = barkod); aynı model kodu ürünleri varyant olarak birleştirmesin.
  private async leaves(): Promise<CategoryNode[]> {
    const hit = IdefixAdapter.categories;
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.leaves;
    const body = await this.call(`${IDEFIX_PIM}/product-category`, { method: 'GET' });
    const roots = [body, body?.data, body?.categories].find(Array.isArray) as any[] | undefined;
    const leaves: CategoryNode[] = [];
    const walk = (nodes: any[], path: string) => {
      for (const n of nodes) {
        const full = path ? `${path} > ${n.name}` : String(n.name ?? '');
        if (Array.isArray(n.subs) && n.subs.length) walk(n.subs, full);
        else if (n.id) leaves.push({ id: String(n.id), name: String(n.name ?? ''), path: full });
      }
    };
    walk(roots ?? [], '');
    if (!leaves.length) throw new Error('İdefix kategori listesi okunamadı.');
    IdefixAdapter.categories = { at: Date.now(), leaves };
    return leaves;
  }

  private async categoryAttributes(categoryId: string): Promise<CreateAttr[]> {
    const hit = IdefixAdapter.attributes.get(categoryId);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.attrs;
    const body = await this.call(`${IDEFIX_PIM}/category-attribute/${categoryId}`, { method: 'GET' });
    const rows = body?.categoryAttributes ?? body?.data?.categoryAttributes;
    if (!Array.isArray(rows)) throw new Error('İdefix kategori özellikleri okunamadı.');
    const attrs = rows.map((a: any) => ({
      id: String(a.attributeId), name: String(a.attributeTitle ?? ''), required: a.required === true, allowCustom: a.allowCustom === true,
      values: (Array.isArray(a.attributeValues) ? a.attributeValues : []).map((v: any) => ({ id: String(v.id), name: String(v.name ?? '') })),
    }));
    IdefixAdapter.attributes.set(categoryId, { at: Date.now(), attrs });
    return attrs;
  }

  private async brandId(name: string): Promise<number> {
    const cached = IdefixAdapter.brands.get(norm(name));
    if (cached) return cached;
    const body = await this.call(`${IDEFIX_PIM}/brand/by-name?title=${encodeURIComponent(name)}`, { method: 'GET' }).catch((e) => { if (/HTTP 404/.test(String(e))) return null; throw e; });
    const list = ([body, body?.data, body?.items, body?.brands].find(Array.isArray) ?? [body?.data ?? body]) as any[];
    const id = Number(list.find((b) => norm(b?.title ?? b?.name ?? '') === norm(name))?.id);
    if (!id) throw new Error(`"${name}" markası İdefix'te bulunamadı. İdefix satıcı panelinden marka ekletin, sonra tekrar deneyin.`);
    IdefixAdapter.brands.set(norm(name), id);
    return id;
  }

  /** İdefix'e daha önce gönderilmiş (onay bekleyen dahil) ürünler: ikinci kez açılmasın */
  async fetchCatalogCodes(): Promise<Array<{ merchantSku: string; barcode: string }> | null> {
    try {
      const out = new Map<string, { merchantSku: string; barcode: string }>();
      for (let page = 1; page <= 1000; page += 1) {
        const body = await this.call(`${IDEFIX_PIM}/pool/${this.env('SUPPLIER_ID')}/list?page=${page}&limit=100`, { method: 'GET' });
        if (!Array.isArray(body?.products)) return null;
        const before = out.size;
        for (const p of body.products) if (p.barcode) out.set(String(p.barcode), { merchantSku: String(p.vendorStockCode ?? ''), barcode: String(p.barcode) });
        if (body.products.length < 100 || out.size === before) return Array.from(out.values());
      }
      return null;
    } catch {
      return null;
    }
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
        if (!category) throw new Error(`İdefix'te uygun kategori bulunamadı (${p.categoryName || 'kategori yok'}). En yakınlar: ${nearestCategories(leaves, `${p.categoryName ?? ''} ${title}`) || '-'}`);
        const images = createImages(p.images?.length ? p.images : p.imageUrls, 8);
        if (!images.length) throw new Error('Ürün görseli yok.');
        const brand = String(p.brand || 'Erhan Flowers');
        const { filled, missing } = fillAttributes(await this.categoryAttributes(category.id), { text: `${title} ${p.flowerType ?? ''}`, color: String(p.color ?? ''), brand, origin: String(p.origin ?? 'Türkiye') });
        if (missing.length) throw new Error(`İdefix'in istediği bilgi doldurulamadı (${category.path}): ${missing.join(', ')}`);
        const price = money2(Number(p.salePrice ?? 0));
        products.push({
          barcode, title, productMainId: barcode, brandId: await this.brandId(brand), categoryId: Number(category.id),
          inventoryQuantity: Math.max(0, Math.trunc(Number(p.stockQuantity ?? 0))),
          vendorStockCode: String(p.modelCode || barcode), desi: Number(p.desi ?? 1) || 1,
          description: String(p.description || title), price, comparePrice: price, vatRate: Number(p.vatRate ?? 20), deliveryType: 'regular',
          images: images.map((url) => ({ url })),
          attributes: filled.map((f) => ({ attributeId: Number(f.attr.id), attributeValueId: f.valueId ? Number(f.valueId) : null, customAttributeValue: f.custom ?? null })),
        });
        notes.set(barcode, category.path);
      } catch (error) {
        errors.set(barcode, error instanceof Error ? error.message : String(error));
      }
    }
    if (!products.length) return { batchId: null, errors, notes };
    const body = await this.call(`${IDEFIX_PIM}/pool/${this.env('SUPPLIER_ID')}/create`, { method: 'POST', body: { products } });
    return { batchId: body?.batchRequestId ? String(body.batchRequestId) : null, errors, notes };
  }

  async createState(batchId: string): Promise<CreateState> {
    const body = await this.call(`${IDEFIX_PIM}/pool/${this.env('SUPPLIER_ID')}/batch-result/${encodeURIComponent(batchId)}`, { method: 'GET' });
    const rejected = new Map<string, string>();
    let waiting = 0;
    for (const p of (Array.isArray(body?.products) ? body.products : []) as Array<Record<string, any>>) {
      const reason = Array.isArray(p.failureReasons) ? p.failureReasons.map((f: any) => (typeof f === 'string' ? f : f?.message ?? f?.code ?? JSON.stringify(f))).join(', ') : p.failureReasons ? (typeof p.failureReasons === 'string' ? p.failureReasons : JSON.stringify(p.failureReasons)) : '';
      // Zaten mağazada kayıtlı ürün hata değildir
      if (/PRODUCT_POOL_ALREADY_EXIST/.test(reason)) continue;
      if (reason || /declin|missing_info|fail/i.test(String(p.status ?? ''))) rejected.set(String(p.barcode ?? ''), FAILURES[reason] ?? (reason || String(p.status)));
      if (p.status === 'waiting_vendor_approve') waiting += 1;
    }
    const status = String(body?.status ?? '').toLowerCase();
    if (/fail|cancel/.test(status) && !rejected.size) rejected.set('', `İdefix işlemi: ${body.status}`);
    return { done: /complet|fail|cancel/.test(status), rejected, ...(waiting ? { info: `${waiting} ürün İdefix panelinde sizin onayınızı bekliyor` } : {}) };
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
      if (error) return { ok: false, status: 'FAILED', message: `İdefix: ${error}` };
      return { ok: true, status: 'CONNECTED', message: `İdefix'e yeni ürün gönderildi (${res.notes.get(barcode)}); İdefix onayından sonra satışa çıkar.`, ...(res.batchId ? { batchRequestId: res.batchId } : {}) };
    } catch (error) {
      return { ok: false, status: 'FAILED', message: error instanceof Error ? error.message : String(error) };
    }
  }

  override async pushPrice(payload: unknown): Promise<AdapterConnectionResult> {
    const missing = this.missingKeys();
    if (missing.length) return this.missing(missing);
    const p = payload as Record<string, unknown>;
    const barcode = String(p.barcode ?? p.modelCode ?? '').trim();
    const price = Number(p.salePrice ?? 0);
    if (!barcode) return { ok: false, status: 'FAILED', message: 'İdefix: barcode zorunlu.' };
    if (!(price > 0)) return { ok: false, status: 'FAILED', message: 'İdefix: fiyat zorunlu.' };
    try {
      const id = await this.upload([{ barcode, price, listPrice: Number(p.listPrice ?? 0), stock: Number(p.stockQuantity ?? p.quantity ?? 0) || 0 }]);
      return { ok: true, status: 'CONNECTED', message: `İdefix'e fiyat/stok gönderildi (${barcode}).${id ? ` İşlem: ${id}` : ''}` };
    } catch (error) {
      return { ok: false, status: 'FAILED', message: error instanceof Error ? error.message : String(error) };
    }
  }

  override async pushStock(payload: unknown): Promise<AdapterConnectionResult> {
    return this.pushPrice(payload);
  }

  override async updateOrderStatus(payload: unknown): Promise<AdapterConnectionResult> {
    const missing = this.missingKeys();
    if (missing.length) return this.missing(missing);

    const supplierId = this.env('SUPPLIER_ID');
    const p = payload as Record<string, unknown>;
    const orderId = String(p.externalOrderId ?? p.orderId ?? '');
    if (!orderId) return { ok: false, status: 'FAILED', message: 'Idefix: orderId zorunlu.' };

    try {
      const res = await fetch(`${IDEFIX_API}/sellers/${supplierId}/orders/${orderId}/status`, {
        method: 'PUT',
        headers: this.apiHeaders(),
        body: JSON.stringify({ status: p.status }),
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) return { ok: true, status: 'CONNECTED', message: 'Idefix sipariş durumu güncellendi.' };
      return {
        ok: false,
        status: 'FAILED',
        message: `Idefix sipariş durum güncelleme başarısız. HTTP ${res.status}`,
      };
    } catch (err: unknown) {
      return {
        ok: false,
        status: 'FAILED',
        message: `Idefix sipariş durumu güncellenemedi: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  private mapOrder(o: Record<string, unknown>): ExternalOrder | null {
    const orderId = String(o.id ?? o.orderId ?? o.orderNumber ?? '');
    if (!orderId) return null;

    const statusRaw = String(o.status ?? o.orderStatus ?? '').toUpperCase();
    const statusMap: Record<string, ExternalOrder['status']> = {
      NEW: 'CONFIRMED',
      APPROVED: 'CONFIRMED',
      PREPARING: 'PREPARING',
      SHIPPED: 'OUT_FOR_DELIVERY',
      DELIVERED: 'DELIVERED',
      CANCELLED: 'CANCELLED',
      CANCELED: 'CANCELLED',
    };
    const status = statusMap[statusRaw] ?? 'CONFIRMED';

    const shipAddr = (o.shippingAddress ?? o.deliveryAddress ?? {}) as Record<string, unknown>;
    const customerName = String(
      o.customerContactName ?? o.customerName ?? o.buyerName ??
      shipAddr.fullName ??
      [shipAddr.firstName, shipAddr.lastName].filter(Boolean).join(' ') ??
      ''
    );

    const rawItems = Array.isArray(o.items) ? o.items
      : Array.isArray(o.lines) ? o.lines
      : Array.isArray(o.orderLines) ? o.orderLines
      : Array.isArray(o.orderItems) ? o.orderItems
      : [];

    const items = (rawItems as Record<string, unknown>[]).map((item) => ({
      externalLineId: String(item.id ?? item.lineId ?? ''),
      productName: String(item.productName ?? item.name ?? ''),
      sku: String(item.merchantSku ?? item.sku ?? item.stockCode ?? item.barcode ?? ''),
      barcode: String(item.barcode ?? item.merchantSku ?? item.sku ?? ''),
      quantity: Number(item.totalQuantity ?? item.quantity ?? 1),
      unitPrice: Number(item.discountedPrice ?? item.unitPrice ?? item.price ?? item.salePrice ?? 0),
    }));

    return {
      externalOrderId: orderId,
      platformOrderNumber: String(o.orderNumber ?? orderId),
      platform: 'IDEFIX' as any,
      status,
      externalStatus: statusRaw,
      customerName,
      phone: String(o.customerPhone ?? shipAddr.phone ?? ''),
      city: String(o.city ?? shipAddr.city ?? ''),
      district: String(o.district ?? shipAddr.district ?? ''),
      addressText: String(shipAddr.address ?? shipAddr.fullAddress ?? ''),
      totalAmount: (() => {
        const gross = Number(o.totalPrice ?? o.grandTotal ?? o.totalAmount ?? o.total ?? 0);
        const discount = Number(o.discountAmount ?? o.platformDiscountAmount ?? o.promotionDiscountAmount ?? o.totalDiscountAmount ?? o.campaignDiscountAmount ?? 0);
        return Number(o.discountedTotalPrice ?? (gross > 0 && discount > 0 ? gross - discount : gross));
      })(),
      orderDate: o.orderDate ?? o.createdAt ? new Date(String(o.orderDate ?? o.createdAt)) : undefined,
      items,
    };
  }
}
