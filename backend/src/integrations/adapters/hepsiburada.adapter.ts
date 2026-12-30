import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { HttpMarketplaceOrderAdapter } from './http-marketplace-order.adapter';
import { AdapterConnectionResult, ExternalOrder } from './integration-adapter.interface';
import { fillMandatoryHbAttributes } from './hepsiburada-attributes';

const HB_ORDERS_URL = 'https://oms-external.hepsiburada.com';

/**
 * Paketlenmiş (kargo etiketi yazdırılmış) ama henüz kargoya verilmemiş HB siparişleri: GET /packages/merchantid/{id}.
 * /openorders etiketi yazdırılan siparişi listeden çıkarır; bu liste olmadan sistem onu "kargoya verildi" sanıp
 * personel ekranından düşürüyordu. Dönüş: sipariş no + paket no + satır id'leri; liste alınamazsa null
 * (o turda "listede yok" kararı verilmemeli).
 */
export async function fetchHbPackagedIds(apiBase: string, merchantId: string, headers: Record<string, string>): Promise<string[] | null> {
  const ids = new Set<string>();
  const add = (v: unknown) => { if (v !== undefined && v !== null && String(v).trim()) ids.add(String(v).trim()); };
  const limit = 100;
  try {
    for (let offset = 0; offset < 3000; offset += limit) {
      const url = `${apiBase.replace(/\/+$/, '')}/packages/merchantid/${encodeURIComponent(merchantId)}?offset=${offset}&limit=${limit}`;
      const res = await fetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(20000) });
      if (!res.ok) return null;
      const json = await res.json().catch(() => null) as unknown;
      const obj = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
      const rows = (Array.isArray(json) ? json : Array.isArray(obj.items) ? obj.items : Array.isArray(obj.data) ? obj.data : []) as Array<Record<string, unknown>>;
      for (const r of rows) {
        add(r.orderNumber ?? r.OrderNumber);
        add(r.packageNumber ?? r.PackageNumber);
        const lines = (['items', 'lines', 'lineItems', 'orderLines'].map((k) => r[k]).find(Array.isArray) ?? []) as Array<Record<string, unknown>>;
        for (const l of lines) { add(l.orderNumber); add(l.id); add(l.lineItemId); }
      }
      if (rows.length < limit) break;
    }
    return Array.from(ids);
  } catch {
    return null;
  }
}

const HB_LISTING_URL = 'https://listing-external.hepsiburada.com';

/** Mağazanın Hepsiburada'daki gerçek ilanı (listing API). merchantSku = bizim satıcı stok kodumuz (ilan model koduyla açılır). */
export type HbListing = {
  hepsiburadaSku: string;
  merchantSku: string;
  price: number;
  availableStock: number;
  salable: boolean;
  fulfilledByHb: boolean;
};

export type HbUploadKind = 'price-uploads' | 'stock-uploads';
export type HbUploadError = { hepsiburadaSku: string; merchantSku: string; message: string };

export const hbKey = (value: unknown) => String(value ?? '').trim().toUpperCase();

@Injectable()
export class HepsiburadaAdapter extends HttpMarketplaceOrderAdapter {
  constructor(@Optional() @Inject('HEPSIBURADA_RUNTIME_CREDENTIALS') runtimeCredentials?: Record<string, string>) {
    super({
      platform: 'HEPSIBURADA',
      envPrefix: 'HEPSIBURADA',
      defaultApiUrl: HB_ORDERS_URL,
      defaultOrderPath: '/orders/merchantid/{merchantId}',
      defaultProductPath: '',
      runtimeCredentials,
    });
  }

  // HepsiburadaAdapter fetchOrders'ı ve testConnection'ı tamamen override eder çünkü
  // base adapter tarihli filtre + sayfalama parametre biçimi HB tarafından desteklenmez
  // ve bağlantı testi farklı bir endpoint'e gider (/openorders olmadan).
  override async testConnection(): Promise<AdapterConnectionResult> {
    const merchantId = this.env('MERCHANT_ID');
    const username = this.env('USERNAME') || this.env('API_KEY') || merchantId;
    const password = this.env('PASSWORD') || this.env('API_SECRET') || this.env('SECRET_KEY');
    if (!merchantId || !username || !password) {
      const missing: string[] = [];
      if (!merchantId) missing.push('HEPSIBURADA_MERCHANT_ID');
      if (!username) missing.push('HEPSIBURADA_USERNAME / HEPSIBURADA_API_KEY');
      if (!password) missing.push('HEPSIBURADA_PASSWORD / HEPSIBURADA_API_SECRET / HEPSIBURADA_SECRET_KEY');
      return this.missing(missing);
    }
    const auth = Buffer.from(`${username}:${password}`).toString('base64');
    const apiBase = (this.env('API_URL') || HB_ORDERS_URL).replace(/\/+$/, '');
    try {
      const res = await fetch(`${apiBase}/orders/merchantid/${encodeURIComponent(merchantId)}/openorders?offset=0&limit=1`, {
        headers: { Accept: 'application/json', Authorization: `Basic ${auth}`, 'User-Agent': this.env('USER_AGENT') || 'ErhanFlowersERP-HB' },
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok || res.status === 204) return { ok: true, status: 'CONNECTED', message: 'Hepsiburada API bağlantısı başarılı.' };
      if (res.status === 401 || res.status === 403) return { ok: false, status: 'MISSING_CREDENTIALS', message: `Hepsiburada kimlik doğrulama başarısız. HTTP ${res.status}` };
      const body = (await res.text().catch(() => '')).slice(0, 200);
      return { ok: false, status: 'FAILED', message: `Hepsiburada API testi başarısız. HTTP ${res.status}: ${body}` };
    } catch (err: unknown) {
      return { ok: false, status: 'FAILED', message: `Hepsiburada API ulaşılamadı: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  /** Son fetchOrders tüm sayfaları hatasız aldı mı? (Eksik listeyle "kargoya verildi" kararı verilmesin) */
  lastFetchComplete = false;
  /** Paketlenmiş ama kargoya verilmemiş siparişlerin kimlikleri (fetchOrders içinde dolar) */
  packagedIds: string[] = [];
  /** Önceden satır id'siyle (ürünsüz) kaydedilmiş HB siparişleri: satır id → sipariş no (çift kayıt temizliği için) */
  regroupedLineIds = new Map<string, string>();

  private isLineShaped(row: Record<string, unknown>): boolean {
    const hasLineArray = ['orderLineList', 'lines', 'items'].some((k) => Array.isArray(row[k]));
    if (hasLineArray) return false;
    return Boolean(row.merchantSKU ?? row.merchantSku ?? row.productImageUrlFormat ?? ((row.name || row.productName) && row.quantity != null));
  }

  override async fetchOrders(): Promise<ExternalOrder[]> {
    this.lastFetchComplete = false;
    const merchantId = this.env('MERCHANT_ID');
    const username = this.env('USERNAME') || this.env('API_KEY') || merchantId;
    const password = this.env('PASSWORD') || this.env('API_SECRET') || this.env('SECRET_KEY');
    if (!merchantId || !username || !password) return [];

    const auth = Buffer.from(`${username}:${password}`).toString('base64');
    const userAgent = this.env('USER_AGENT') || 'ErhanFlowersERP-HB';
    const headers = {
      Accept: 'application/json',
      Authorization: `Basic ${auth}`,
      'User-Agent': userAgent,
    };

    const apiBase = (this.env('API_URL') || HB_ORDERS_URL).replace(/\/+$/, '');
    // HB open orders endpoint — aktif siparişleri döndürür
    const basePath = `/orders/merchantid/${encodeURIComponent(merchantId)}/openorders`;

    const allOrders: ExternalOrder[] = [];
    const rawLines: Record<string, unknown>[] = [];
    const pageSize = 50;
    const maxPages = 10;
    let offset = 0;
    let complete = true;
    let reachedEnd = false;

    for (let page = 0; page < maxPages; page++) {
      const url = new URL(basePath, `${apiBase}/`);
      url.searchParams.set('offset', String(offset));
      url.searchParams.set('limit', String(pageSize));

      const response = await fetch(url.toString(), { method: 'GET', headers });
      if (!response.ok) { complete = false; break; }

      const json = await response.json().catch(() => null) as Record<string, unknown> | null;
      if (!json) { complete = false; break; }

      // HB yanıt formatı: { TotalCount, TotalPage, pageSize, pageIndex, data: [...] }
      const items = Array.isArray(json.data) ? json.data as Record<string, unknown>[]
        : Array.isArray(json.items) ? json.items as Record<string, unknown>[]
        : Array.isArray(json.orders) ? json.orders as Record<string, unknown>[]
        : [];

      if (!items.length) { reachedEnd = true; break; }

      // HB OMS listesi sipariş değil ÜRÜN SATIRI döndürür (id = satır, orderNumber, name, merchantSKU,
      // productImageUrlFormat). Satır biçimindekiler sipariş numarasına göre gruplanır.
      const lineShaped = items.filter((it) => this.isLineShaped(it));
      for (const order of items) {
        if (this.isLineShaped(order)) continue;
        const mapped = this.mapHepsiburadaOrder(order);
        if (mapped) allOrders.push(mapped);
      }
      rawLines.push(...lineShaped);

      const totalCount = Number(json.TotalCount ?? json.totalCount ?? 0);
      offset += pageSize;
      if (totalCount > 0 && offset >= totalCount) { reachedEnd = true; break; }
      if (items.length < pageSize) { reachedEnd = true; break; }
    }
    this.lastFetchComplete = complete && reachedEnd;
    // Etiketi yazdırılmış (paketlenmiş) siparişler de açık sayılır; liste alınamazsa "kargoya verildi" kararı verilmez
    const packaged = await fetchHbPackagedIds(apiBase, merchantId, headers);
    this.packagedIds = packaged ?? [];
    if (packaged === null) this.lastFetchComplete = false;

    // Satır biçimindeki kayıtları sipariş numarasıyla grupla
    this.regroupedLineIds = new Map();
    const groups = new Map<string, Record<string, unknown>[]>();
    for (const line of rawLines) {
      const key = String(line.orderNumber ?? line.orderId ?? line.packageNumber ?? line.id ?? '');
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(line);
      const lineId = String(line.id ?? '');
      if (lineId && lineId !== key) this.regroupedLineIds.set(lineId, key);
    }
    for (const [orderNumber, lines] of groups) {
      const mapped = this.mapHepsiburadaOrder({ ...lines[0], id: orderNumber, orderNumber, orderLineList: lines, totalPrice: undefined, amount: lines.reduce((sum, l) => sum + this.hbPrice(l.totalPrice ?? 0), 0) });
      if (mapped) allOrders.push(mapped);
    }

    // Tekrarlananları kaldır
    const deduped = Array.from(new Map(allOrders.map((o) => [o.externalOrderId, o])).values());

    // Görseli olmayan item'lar için HB listing API'den resim çek
    await this.enrichImagesFromListing(deduped, merchantId, username, password);

    return deduped;
  }

  /**
   * HB iade talepleri (claims): GET oms-external /claims/merchantid/{merchantId}?offset&limit
   * (limit zorunlu). Sipariş API'siyle aynı Basic giriş + User-Agent. Ham kayıt listesi döner.
   */
  async fetchClaims(statuses: string[] = []): Promise<Array<Record<string, unknown>>> {
    const merchantId = this.env('MERCHANT_ID');
    const username = this.env('USERNAME') || this.env('API_KEY') || merchantId;
    const password = this.env('PASSWORD') || this.env('API_SECRET');
    if (!merchantId || !username || !password) throw new Error('Hepsiburada API bilgileri eksik');
    const headers = {
      Accept: 'application/json',
      Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,
      'User-Agent': this.env('USER_AGENT') || 'ErhanFlowersERP-HB',
    };
    const apiBase = (this.env('API_URL') || HB_ORDERS_URL).replace(/\/+$/, '');
    const all: Array<Record<string, unknown>> = [];
    const limit = 100;
    // Durum verilirse /status/{durum} (NewRequest, AwaitingAction, AwaitingPreApproval…) ile sadece o durumdakiler
    for (const status of statuses.length ? statuses : ['']) {
    for (let offset = 0; offset < 2000; offset += limit) {
      const statusPath = status ? `/status/${encodeURIComponent(status)}` : '';
      const url = `${apiBase}/claims/merchantid/${encodeURIComponent(merchantId)}${statusPath}?offset=${offset}&limit=${limit}`;
      const res = await fetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(20000) });
      if (!res.ok) {
        const body = (await res.text().catch(() => '')).slice(0, 160).replace(/\s+/g, ' ');
        throw new Error(`Hepsiburada iade listesi alınamadı. HTTP ${res.status} ${body}`);
      }
      const json = await res.json().catch(() => null) as unknown;
      const obj = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
      const list = (Array.isArray(json) ? json
        : Array.isArray(obj.items) ? obj.items
        : Array.isArray(obj.data) ? obj.data
        : Array.isArray(obj.claims) ? obj.claims : []) as Array<Record<string, unknown>>;
      // Durum alanı yoksa sorgulanan durumu yaz (ekranda doğru bölüme düşsün)
      all.push(...list.map((c) => (status ? { ...c, queriedStatus: status, ...(c.status ? {} : { status }) } : c)));
      const total = Number(obj.totalCount ?? obj.TotalCount ?? 0);
      if (list.length < limit || (total > 0 && offset + limit >= total)) break;
    }
    }
    return all;
  }

  // HB katalog (mpop) görsel haritası — merchantSku/barkod/HB SKU → ilk görsel. Mağaza başına 1 saat önbellek.
  private static readonly hbLog = new Logger('HepsiburadaAdapter');
  /** Son görsel eşleştirme denemesinin özeti (personel ekranında "HB Senkronize Et" sonrası gösterilir) */
  static lastImageDiag = '';
  static clearImageCache() { HepsiburadaAdapter.catalogImageCache.clear(); }
  private static catalogImageCache = new Map<string, { at: number; map: Map<string, string> }>();

  private static normalizeImageUrl(raw: unknown): string | null {
    let url = '';
    if (typeof raw === 'string') url = raw;
    else if (raw && typeof raw === 'object') {
      const o = raw as Record<string, unknown>;
      url = String(o.url ?? o.imageUrl ?? o.link ?? o.src ?? o.path ?? '');
    }
    url = url.trim();
    if (!url) return null;
    if (url.startsWith('//')) url = `https:${url}`;
    // HB görsel adresleri boyut yer tutucusuyla gelir: .../s/49/{size}/1100....jpg → tarayıcıda açılmaz
    url = url.replace(/\{size\}/gi, '500');
    return url.startsWith('http') ? url : null;
  }

  private static firstImage(data: Record<string, unknown>): string | null {
    for (const key of ['images', 'imageList', 'productImages', 'imageUrls']) {
      const arr = data[key];
      if (Array.isArray(arr)) {
        for (const img of arr) {
          const url = HepsiburadaAdapter.normalizeImageUrl(img);
          if (url) return url;
        }
      }
    }
    for (const key of ['imageUrl', 'productImageUrl', 'productImageUrlFormat', 'image', 'mainImage', 'thumbnailUrl', 'Image1']) {
      const url = HepsiburadaAdapter.normalizeImageUrl(data[key]);
      if (url) return url;
    }
    const attrs = data.attributes;
    if (attrs && typeof attrs === 'object' && !Array.isArray(attrs)) {
      const url = HepsiburadaAdapter.normalizeImageUrl((attrs as Record<string, unknown>).Image1);
      if (url) return url;
    }
    return null;
  }

  // HB katalog API'sinden mağazanın tüm ürünlerini çekip kod → görsel haritası kurar
  private async loadCatalogImages(merchantId: string, username: string, password: string): Promise<Map<string, string>> {
    const cached = HepsiburadaAdapter.catalogImageCache.get(merchantId);
    if (cached && Date.now() - cached.at < 60 * 60 * 1000) return cached.map;

    const userAgent = this.env('USER_AGENT') || 'ErhanFlowersERP-HB';
    const apiBase = (this.env('PRODUCT_API_URL') || 'https://mpop.hepsiburada.com').replace(/\/+$/, '');
    const secretKey = this.env('SECRET_KEY');
    // mpop bazı mağazalarda merchantId:secretKey, bazılarında kullanıcı:şifre ile çalışıyor
    const authCandidates = Array.from(new Set([
      ...(secretKey ? [`${merchantId}:${secretKey}`] : []),
      `${username}:${password}`,
      `${merchantId}:${password}`,
    ]));

    const map = new Map<string, string>();
    const notes: string[] = [];
    let productCount = 0;
    let sampleKeys = '';
    const add = (code: unknown, url: string) => {
      const key = String(code ?? '').trim().toUpperCase();
      if (key && !map.has(key)) map.set(key, url);
    };

    for (const cred of authCandidates) {
      const headers = { Accept: 'application/json', Authorization: `Basic ${Buffer.from(cred).toString('base64')}`, 'User-Agent': userAgent };
      let ok = false;
      const size = 1000;
      for (let page = 0; page < 30; page++) {
        const url = `${apiBase}/product/api/products/all-products-of-merchant/${encodeURIComponent(merchantId)}?page=${page}&size=${size}`;
        let json: Record<string, unknown> | null = null;
        try {
          const res = await fetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(20000) });
          if (!res.ok) {
            const body = (await res.text().catch(() => '')).slice(0, 120).replace(/\s+/g, ' ');
            notes.push(`giriş${authCandidates.indexOf(cred) + 1}: HTTP ${res.status} ${body}`);
            HepsiburadaAdapter.hbLog.warn(`HB katalog görsel çağrısı ${res.status} döndü (sayfa ${page}) ${body}`);
            break;
          }
          json = await res.json().catch(() => null) as Record<string, unknown> | null;
        } catch (err) { notes.push(`giriş${authCandidates.indexOf(cred) + 1}: ${(err as Error)?.message ?? 'bağlantı hatası'}`); break; }
        if (!json) { notes.push('yanıt JSON değil'); break; }
        ok = true;
        const list = (Array.isArray(json.data) ? json.data
          : Array.isArray(json.content) ? json.content
          : Array.isArray(json.products) ? json.products
          : Array.isArray(json.items) ? json.items
          : Array.isArray(json) ? json : []) as Record<string, unknown>[];
        if (!list.length) { if (page === 0) notes.push(`ürün listesi boş (alanlar: ${Object.keys(json).slice(0, 12).join(',')})`); break; }
        productCount += list.length;
        if (!sampleKeys) sampleKeys = Object.keys(list[0]).slice(0, 25).join(',');
        for (const p of list) {
          const attrs = (p.attributes && typeof p.attributes === 'object' && !Array.isArray(p.attributes)) ? p.attributes as Record<string, unknown> : {};
          const img = HepsiburadaAdapter.firstImage(p);
          if (!img) continue;
          add(p.merchantSku ?? p.merchantSKU ?? attrs.merchantSku, img);
          add(p.barcode ?? attrs.Barcode, img);
          add(p.hbSku ?? p.hepsiburadaSku ?? p.sku, img);
          add(p.stockCode ?? p.productCode, img);
        }
        const totalPages = Number(json.totalPages ?? json.pageCount ?? 0);
        if (json.last === true || list.length < size || (totalPages > 0 && page + 1 >= totalPages)) break;
      }
      if (ok) break;
    }
    // Hata durumunda boş haritayı kısa süreli tut (her senkronda API'ye yüklenmesin)
    HepsiburadaAdapter.lastImageDiag = `HB katalog: ${productCount} ürün, ${map.size} görselli kod`
      + (notes.length ? ` | ${notes.join(' | ')}` : '')
      + (productCount && !map.size ? ` | ürün alanları: ${sampleKeys}` : '');
    HepsiburadaAdapter.hbLog.log(HepsiburadaAdapter.lastImageDiag);
    HepsiburadaAdapter.catalogImageCache.set(merchantId, { at: map.size ? Date.now() : Date.now() - 50 * 60 * 1000, map });
    return map;
  }

  // Sipariş satırlarında görsel gelmiyor: HB katalog API'sinden SKU/barkodla bul
  private async enrichImagesFromListing(
    orders: ExternalOrder[],
    merchantId: string,
    username: string,
    password: string,
  ): Promise<void> {
    const all = orders.flatMap((o) => o.items);
    const missing = all.filter((item) => !item.imageUrl);
    if (!missing.length) {
      HepsiburadaAdapter.lastImageDiag = `${orders.length} açık sipariş, ${all.length} ürün satırı — hepsinin görseli siparişle geldi`;
      return;
    }
    const map = await this.loadCatalogImages(merchantId, username, password).catch(() => new Map<string, string>());
    const unmatched: string[] = [];
    let matched = 0;
    for (const item of missing) {
      let found = false;
      for (const code of [item.sku, item.barcode, item.modelCode, item.externalVariantId]) {
        const url = code ? map.get(String(code).trim().toUpperCase()) : undefined;
        if (url) { item.imageUrl = url; found = true; break; }
      }
      if (found) matched += 1; else unmatched.push(item.sku || item.barcode || '?');
    }
    HepsiburadaAdapter.lastImageDiag = `${HepsiburadaAdapter.lastImageDiag.split(' || ')[0]} || ${orders.length} açık sipariş, ${all.length} ürün satırı, ${missing.length} görselsiz geldi, ${matched} katalogdan bulundu`
      + (unmatched.length ? `, bulunamayan kodlar: ${Array.from(new Set(unmatched)).slice(0, 5).join(', ')}` : '');
  }

  private mapHepsiburadaOrder(order: Record<string, unknown>): ExternalOrder | null {
    // HB sipariş alanları: id, orderNumber, packageNumber, status, customerName,
    // orderLineList: [{ id, productName, merchantSku, quantity, price, barcode? }]
    const orderId = String(order.id ?? order.packageNumber ?? order.orderNumber ?? '');
    const orderNumber = String(order.orderNumber ?? order.id ?? '');
    if (!orderId) return null;

    const statusRaw = String(order.status ?? order.packageStatus ?? '').toUpperCase();
    const status = this.mapHbStatus(statusRaw);

    const shipAddr = (order.shippingAddress ?? order.deliveryAddress ?? {}) as Record<string, unknown>;
    const customerName = String(
      order.customerName ?? order.buyerName ??
      shipAddr.fullName ?? [shipAddr.firstName, shipAddr.lastName].filter(Boolean).join(' ') ?? ''
    );
    const phone = String(order.customerPhone ?? order.phone ?? shipAddr.phone ?? '');

    const lines = Array.isArray(order.orderLineList) ? order.orderLineList as Record<string, unknown>[]
      : Array.isArray(order.lines) ? order.lines as Record<string, unknown>[]
      : Array.isArray(order.items) ? order.items as Record<string, unknown>[]
      : [];

    return {
      externalOrderId: orderId,
      platformOrderNumber: orderNumber || orderId,
      platform: 'HEPSIBURADA',
      status: status.saleStatus,
      invoiceStatus: status.invoiceStatus,
      externalStatus: statusRaw || undefined,
      unknownStatus: status.unknown,
      customerName,
      phone,
      addressText: String(shipAddr.fullAddress ?? shipAddr.address ?? shipAddr.address1 ?? '') || undefined,
      city: String(shipAddr.city ?? '') || undefined,
      district: String(shipAddr.district ?? shipAddr.town ?? '') || undefined,
      totalAmount: this.hbPrice(order.totalPrice ?? order.amount ?? 0),
      paidAmount: this.hbPrice(order.totalPrice ?? order.amount ?? 0),
      deliveryFee: this.hbPrice(order.cargoPrice ?? order.deliveryFee ?? 0),
      paymentStatus: 'PAID',
      cargoProvider: String(order.cargoCompany ?? order.cargoProviderName ?? '') || undefined,
      cargoTrackingNumber: String(order.trackingNumber ?? order.cargoTrackingNumber ?? '') || undefined,
      orderDate: order.orderDate ? new Date(String(order.orderDate)) : undefined,
      deliveryDueAt: order.dueDate ? new Date(String(order.dueDate)) : undefined,
      items: lines.map((line) => {
        const merchantSku = String(line.merchantSku ?? line.merchantSKU ?? line.supplierStockCode ?? line.sku ?? '');
        // merchantSku hem barcode hem modelCode olarak set ediliyor — hangisi eşleşirse stok düşülsün
        return {
          externalLineId: String(line.id ?? line.lineId ?? '') || undefined,
          externalVariantId: String(line.hepsiburadaSku ?? line.listingId ?? merchantSku) || undefined,
          productName: String(line.productName ?? line.name ?? line.productTitle ?? 'Hepsiburada Ürünü'),
          sku: merchantSku || undefined,
          barcode: String(line.barcode ?? line.ean ?? merchantSku) || undefined,
          modelCode: merchantSku || undefined,
          imageUrl: HepsiburadaAdapter.firstImage(line) ?? HepsiburadaAdapter.normalizeImageUrl(line.img) ?? undefined,
          quantity: Number(line.quantity ?? line.qty ?? 1),
          unitPrice: this.hbPrice(line.price ?? line.unitPrice ?? line.salePrice ?? 0),
        };
      }),
    };
  }

  private mapHbStatus(status: string): { saleStatus?: ExternalOrder['status']; invoiceStatus?: ExternalOrder['invoiceStatus']; unknown: boolean } {
    if (['OPEN', 'NEW', 'CREATED', 'WAITING_FOR_APPROVAL', 'APPROVED', 'WAITING_IN_MERCHANT'].includes(status)) return { saleStatus: 'CONFIRMED', unknown: false };
    if (['PACKING', 'PICKING', 'PREPARING', 'INVOICED', 'WAITING_FOR_SHIPMENT'].includes(status)) return { saleStatus: 'PREPARING', unknown: false };
    if (['SHIPPED', 'CARGO', 'IN_TRANSIT', 'ON_THE_WAY'].includes(status)) return { saleStatus: 'OUT_FOR_DELIVERY', unknown: false };
    if (['DELIVERED', 'COMPLETED'].includes(status)) return { saleStatus: 'DELIVERED', unknown: false };
    if (['CANCELLED', 'CANCELED', 'REJECTED'].includes(status)) return { saleStatus: 'CANCELLED', invoiceStatus: 'CANCELLED', unknown: false };
    if (['RETURNED', 'RETURNING'].includes(status)) return { saleStatus: 'COMPLETED', invoiceStatus: 'RETURNED', unknown: false };
    // HB bazen boş status gönderebilir — OPEN kabul et
    if (!status) return { saleStatus: 'CONFIRMED', unknown: false };
    return { unknown: true };
  }

  private hbPrice(value: unknown): number {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const obj = value as Record<string, unknown>;
      const amount = obj.amount ?? obj.value ?? obj.price;
      if (amount != null) return Number(amount) || 0;
    }
    return Number(value) || 0;
  }

  override async pushProduct(payload: unknown): Promise<AdapterConnectionResult> {
    const merchantId = this.env('MERCHANT_ID');
    const secretKey = this.env('SECRET_KEY') || this.env('PASSWORD') || this.env('API_SECRET');
    const userAgent = this.env('USER_AGENT');
    if (!merchantId || !secretKey) return this.missing(['HEPSIBURADA_MERCHANT_ID', 'HEPSIBURADA_SECRET_KEY']);

    const p = payload as Record<string, any>;
    const images = this.extractImages(p.images);
    const stockCode = (p.modelCode || p.barcode || '').toUpperCase();
    // Ürünün ERP kategorisindeki HB kategori ID'si önce gelir (paravan, saksı vb. ağaç kategorisine gitmesin)
    const hbCategoryId = Number(p.hepsiburadaCategoryId || this.env('CATEGORY_ID') || 60001290);
    const hbProductTypeId = Number(this.env('PRODUCT_TYPE_ID') || p.hepsiburadaProductTypeId || 3210);
    const hbProductPath = this.env('PRODUCT_PATH') || '/product/api/products/import';
    const apiBaseUrl = this.env('PRODUCT_API_URL') || 'https://mpop.hepsiburada.com';
    const height = this.extractHeight(p.productName, p.description);

    // HB katalog ürün JSON: düz alan yapısı (array içinde), fiyat Türkçe virgüllü string
    const salePrice = Number(p.salePrice || 0);
    const priceStr = salePrice.toFixed(2).replace('.', ',');

    // HB doğru format: categoryId + merchant üstte, geri kalan her şey attributes içinde
    const hbAttributes: Record<string, any> = {
      merchantSku: stockCode,
      VaryantGroupID: (p.modelCode || stockCode).toUpperCase(),
      UrunAdi: p.productName || '',
      UrunAciklamasi: (p.description || p.productName || '').replace(/\n/g, '\r\n'),
      Marka: p.brand || 'Erhan Flowers',
      GarantiSuresi: 0,
      kg: String(p.desi || 1),
      tax_vat_rate: '10',
      price: priceStr,
      stock: String(Number(p.stockQuantity ?? 0)),
      renk_variant_property: p.color || 'Çok Renkli',
      ...(p.flowerType ? { 'Çiçek Türü': p.flowerType } : {}),
      ...(height ? { Boy: height } : {}),
      ...(p.barcode ? { Barcode: p.barcode } : {}),
    };
    images.slice(0, 10).forEach((url, i) => { hbAttributes[`Image${i + 1}`] = url; });

    const hbProduct: Record<string, any> = {
      categoryId: hbCategoryId,
      merchant: merchantId,
      attributes: hbAttributes,
    };

    const url = new URL(hbProductPath.startsWith('/') ? hbProductPath : `/${hbProductPath}`, `${apiBaseUrl.replace(/\/+$/, '')}/`);
    url.searchParams.set('merchantId', merchantId);
    const auth = Buffer.from(`${merchantId}:${secretKey}`).toString('base64');

    // Zorunlu kategori özellikleri (ör. "Tipi") boş kalırsa ürün HB'de "Aksiyon Bekleyen"e düşer
    const fill = await fillMandatoryHbAttributes({
      base: apiBaseUrl.replace(/\/+$/, ''),
      categoryId: hbCategoryId,
      headers: { Accept: 'application/json', Authorization: `Basic ${auth}`, 'User-Agent': userAgent || 'ErhanFlowersERP-HB' },
      attributes: hbAttributes,
      text: `${p.productName ?? ''} ${p.categoryName ?? ''}`,
    }).catch(() => ({ filled: [] as string[], missing: [] as string[] }));
    const fillNote = `${fill.filled.length ? ` | Otomatik doldurulan: ${fill.filled.join(', ')}` : ''}${fill.missing.length ? ` | HB panelinde doldurulmali: ${fill.missing.join(', ')}` : ''}`;

    // HB API, ürünleri multipart/form-data ile .json dosyası olarak kabul eder
    const jsonContent = JSON.stringify([hbProduct]);
    const formData = new FormData();
    formData.append('file', new Blob([jsonContent], { type: 'application/json' }), 'products.json');

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: `Basic ${auth}`,
          'User-Agent': userAgent || 'ErhanFlowersERP-HB',
        },
        body: formData,
      });

      const responseText = await response.text().catch(() => '');
      let responseJson: any;
      try { responseJson = JSON.parse(responseText); } catch { responseJson = { raw: responseText }; }

      if (!(response.ok || response.status === 201 || response.status === 202)) {
        return {
          ok: false,
          status: response.status === 401 || response.status === 403 ? 'MISSING_CREDENTIALS' : 'FAILED',
          message: `Hepsiburada urun gonderimi basarisiz. HTTP ${response.status}: ${responseText.slice(0, 500)}`,
        };
      }

      const trackingId: string | null = responseJson?.data?.trackingId || responseJson?.trackingId || null;

      // trackingId ile islem durumunu kontrol et (8 saniye bekle — HB async isleme)
      if (trackingId) {
        await new Promise((r) => setTimeout(r, 8000));
        try {
          const statusUrl = new URL(`/product/api/products/import/${trackingId}`, `${apiBaseUrl.replace(/\/+$/, '')}/`);
          statusUrl.searchParams.set('merchantId', merchantId);
          const statusResp = await fetch(statusUrl, {
            headers: { Accept: 'application/json', Authorization: `Basic ${auth}`, 'User-Agent': userAgent || 'ErhanFlowersERP-HB' },
          });

          // 404 = HB henuz islemiyor, birkaç dakika sonra panelde gorunur
          if (statusResp.status === 404) {
            return { ok: true, status: 'CONNECTED', message: `Hepsiburada dosya kabul edildi ve isleme alindi. TrackingId: ${trackingId} — HB panelinde "Indirme Gecmisi"nden takip edebilirsiniz (1-5 dakika surabilir).${fillNote}` };
          }

          const statusText = await statusResp.text().catch(() => '');
          let statusJson: any;
          try { statusJson = JSON.parse(statusText); } catch { statusJson = null; }

          const statusData = statusJson?.data || statusJson;
          const statusStr: string = String(statusData?.status || statusData?.importStatus || '');
          const errors: string[] = (statusData?.errors ?? statusData?.failedItems ?? []).map?.((e: any) => e?.message || e?.errorMessage || JSON.stringify(e)) || [];
          const failCount: number = Number(statusData?.failedProductCount ?? statusData?.failCount ?? 0);
          const successCount: number = Number(statusData?.successProductCount ?? statusData?.successCount ?? 0);

          if (errors.length > 0 || failCount > 0) {
            return {
              ok: false,
              status: 'FAILED',
              message: `Hepsiburada icerik hatasi (TrackingId: ${trackingId}): Basarili=${successCount}, Basarisiz=${failCount}, Durum=${statusStr} | Hatalar: ${errors.join(' | ') || statusText.slice(0, 400)}${fillNote}`,
            };
          }
          return { ok: true, status: 'CONNECTED', message: `Hepsiburada gonderimi basarili. TrackingId: ${trackingId} | Durum: ${statusStr || 'PROCESSING'} | Basarili urun: ${successCount}${fillNote}` };
        } catch {
          return { ok: true, status: 'CONNECTED', message: `Hepsiburada dosya kabul edildi (TrackingId: ${trackingId}). HB panelinde "Indirme Gecmisi"nden takip edin.` };
        }
      }

      return { ok: true, status: 'CONNECTED', message: `Hepsiburada dosya kabul edildi. Yanit: ${responseText.slice(0, 300)}` };
    } catch (error) {
      return { ok: false, status: 'FAILED', message: `Hepsiburada urun gonderimi basarisiz: ${error instanceof Error ? error.message : String(error)}` };
    }
  }

  /** HB yaprak kategoriler (kategori ID bulma ekranı için). */
  async fetchCategories(): Promise<Array<{ id: number; name: string; path: string }>> {
    const merchantId = this.env('MERCHANT_ID');
    const secretKey = this.env('SECRET_KEY') || this.env('PASSWORD') || this.env('API_SECRET');
    if (!merchantId || !secretKey) throw new Error('Hepsiburada API bilgileri eksik.');
    const base = (this.env('PRODUCT_API_URL') || 'https://mpop.hepsiburada.com').replace(/\/+$/, '');
    const headers = { Accept: 'application/json', Authorization: `Basic ${Buffer.from(`${merchantId}:${secretKey}`).toString('base64')}`, 'User-Agent': this.env('USER_AGENT') || 'ErhanFlowersERP-HB' };
    const out: Array<{ id: number; name: string; path: string }> = [];
    for (let page = 0; page < 20; page += 1) {
      const res = await fetch(`${base}/product/api/categories/get-all-categories?leaf=true&status=ACTIVE&available=true&page=${page}&size=2000&version=1`, { headers, signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`Hepsiburada kategori listesi alınamadı (HTTP ${res.status}).`);
      const body = (await res.json().catch(() => ({}))) as { data?: Array<Record<string, any>>; totalPages?: number; last?: boolean };
      for (const c of body.data ?? []) {
        const id = Number(c.categoryId ?? c.id);
        if (!id) continue;
        const paths = Array.isArray(c.paths) ? c.paths.map(String) : [];
        out.push({ id, name: String(c.displayName ?? c.name ?? ''), path: paths.length ? paths.join(' > ') : String(c.name ?? '') });
      }
      if (body.last || !(body.data ?? []).length || (body.totalPages != null && page + 1 >= body.totalPages)) break;
    }
    return out;
  }

  // ── Listing API (canlı ilanlar, fiyat, stok) ──────────────────────
  // Mağaza başına kısa süreli ilan listesi: toplu fiyat işlemlerinde her ürün için ayrı liste çekilmesin
  private static listingCache = new Map<string, { at: number; promise: Promise<HbListing[]> }>();

  private async listingRequest(path: string, init: { method: 'GET' | 'POST'; body?: unknown }): Promise<unknown> {
    const merchantId = this.env('MERCHANT_ID');
    const username = this.env('USERNAME') || this.env('API_KEY') || merchantId;
    const password = this.env('PASSWORD') || this.env('API_SECRET');
    const secretKey = this.env('SECRET_KEY');
    if (!merchantId || !(password || secretKey)) throw new Error('Hepsiburada API bilgileri eksik (Merchant ID / şifre).');
    // Bazı mağazalarda merchantId:secretKey, bazılarında kullanıcı:şifre ile çalışıyor
    const logins = Array.from(new Set([
      ...(password ? [`${username}:${password}`, `${merchantId}:${password}`] : []),
      ...(secretKey ? [`${merchantId}:${secretKey}`] : []),
    ]));
    let last = '';
    for (const login of logins) {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const res = await fetch(`${HB_LISTING_URL}/listings/merchantid/${encodeURIComponent(merchantId)}${path}`, {
          method: init.method,
          headers: {
            Accept: 'application/json',
            ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            Authorization: `Basic ${Buffer.from(login).toString('base64')}`,
            'User-Agent': this.env('USER_AGENT') || 'ErhanFlowersERP-HB',
          },
          body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
          signal: AbortSignal.timeout(30000),
        });
        if (res.ok) return res.json().catch(() => null);
        last = `HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`;
        if (res.status === 429 && attempt < 3) { await new Promise((r) => setTimeout(r, 2000 * (attempt + 1))); continue; }
        if (res.status === 401 || res.status === 403) break; // sıradaki giriş bilgisini dene
        throw new Error(`Hepsiburada ${last}`);
      }
    }
    throw new Error(`Hepsiburada ${last}`);
  }

  /** Mağazanın tüm ilanları. Liste eksik gelirse hata verir ("listede yok" kararı yanlış verilmesin). */
  async fetchListings(maxAgeMs = 0): Promise<HbListing[]> {
    const key = this.env('MERCHANT_ID');
    const cached = HepsiburadaAdapter.listingCache.get(key);
    if (cached && Date.now() - cached.at <= maxAgeMs) return cached.promise;
    const promise = this.loadListings();
    HepsiburadaAdapter.listingCache.set(key, { at: Date.now(), promise });
    promise.catch(() => {
      if (HepsiburadaAdapter.listingCache.get(key)?.promise === promise) HepsiburadaAdapter.listingCache.delete(key);
    });
    return promise;
  }

  private async loadListings(): Promise<HbListing[]> {
    const bySku = new Map<string, HbListing>();
    let offset = 0;
    let total: number | null = null;
    for (let page = 0; page < 500; page += 1) {
      const body = (await this.listingRequest(`?offset=${offset}&limit=100`, { method: 'GET' })) as Record<string, any> | null;
      const rows = (body?.listings ?? body?.items) as Array<Record<string, any>> | undefined;
      if (!Array.isArray(rows)) throw new Error('Hepsiburada ilan listesi beklenen biçimde gelmedi.');
      const count = Number(body?.totalCount);
      if (Number.isFinite(count) && body?.totalCount != null) total = count;
      const before = bySku.size;
      for (const r of rows) {
        const hepsiburadaSku = String(r.hepsiburadaSku ?? '').trim();
        const merchantSku = String(r.merchantSku ?? '').trim();
        if (!hepsiburadaSku && !merchantSku) continue;
        bySku.set(`${hbKey(hepsiburadaSku)}|${hbKey(merchantSku)}`, {
          hepsiburadaSku,
          merchantSku,
          price: this.listingNumber(r.price),
          availableStock: this.listingNumber(r.availableStock),
          salable: Boolean(r.isSalable ?? r.salable),
          fulfilledByHb: r.isFulfilledByHB === true,
        });
      }
      offset += rows.length;
      if (!rows.length || bySku.size === before || (total !== null && offset >= total)) break;
    }
    if (total !== null && bySku.size < total) throw new Error(`Hepsiburada ilan listesi eksik geldi (${bySku.size} / ${total}). Biraz sonra tekrar deneyin.`);
    return Array.from(bySku.values());
  }

  private listingNumber(value: unknown): number {
    const raw = value && typeof value === 'object' ? ((value as any).amount ?? (value as any).value) : value;
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
    const text = String(raw ?? '').trim();
    return Number(text.includes(',') ? text.replace(/\./g, '').replace(',', '.') : text) || 0;
  }

  /** HB katalog kayıtları (onay bekleyenler dahil): merchantSku → barkod eşlemesi için. Alınamazsa null. */
  async fetchCatalogCodes(): Promise<Array<{ merchantSku: string; barcode: string }> | null> {
    const merchantId = this.env('MERCHANT_ID');
    const username = this.env('USERNAME') || this.env('API_KEY') || merchantId;
    const password = this.env('PASSWORD') || this.env('API_SECRET');
    const secretKey = this.env('SECRET_KEY');
    const base = (this.env('PRODUCT_API_URL') || 'https://mpop.hepsiburada.com').replace(/\/+$/, '');
    const logins = Array.from(new Set([...(secretKey ? [`${merchantId}:${secretKey}`] : []), `${username}:${password}`, `${merchantId}:${password}`]));
    for (const login of logins) {
      const out: Array<{ merchantSku: string; barcode: string }> = [];
      try {
        for (let page = 0; page < 30; page += 1) {
          const res = await fetch(`${base}/product/api/products/all-products-of-merchant/${encodeURIComponent(merchantId)}?page=${page}&size=1000`, {
            headers: { Accept: 'application/json', Authorization: `Basic ${Buffer.from(login).toString('base64')}`, 'User-Agent': this.env('USER_AGENT') || 'ErhanFlowersERP-HB' },
            signal: AbortSignal.timeout(20000),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const json = (await res.json()) as Record<string, any>;
          const list = [json?.data, json?.content, json?.products, json?.items, json].find(Array.isArray) as Array<Record<string, any>> | undefined;
          if (!list) throw new Error('liste yok');
          for (const p of list) {
            const attrs = p.attributes && typeof p.attributes === 'object' && !Array.isArray(p.attributes) ? p.attributes : {};
            const merchantSku = String(p.merchantSku ?? p.merchantSKU ?? attrs.merchantSku ?? '').trim();
            const barcode = String(p.barcode ?? attrs.Barcode ?? '').trim();
            if (merchantSku || barcode) out.push({ merchantSku, barcode });
          }
          const totalPages = Number(json?.totalPages ?? 0);
          if (json?.last === true || (totalPages > 0 ? page + 1 >= totalPages : list.length < 1000)) break;
        }
        return out;
      } catch (error) {
        HepsiburadaAdapter.hbLog.warn(`HB katalog kod listesi alınamadı: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return null;
  }

  /** Toplu fiyat / stok yükler, takip numarasını döndürür (HB asenkron işler: kabul ≠ uygulandı). */
  async uploadListings(kind: HbUploadKind, items: Array<{ hepsiburadaSku: string; merchantSku: string; value: number }>): Promise<string | null> {
    const body = items.map(({ hepsiburadaSku, merchantSku, value }) => ({
      ...(hepsiburadaSku ? { hepsiburadaSku } : {}),
      ...(merchantSku ? { merchantSku } : {}),
      ...(kind === 'price-uploads' ? { price: Math.round(value * 100) / 100 } : { availableStock: Math.max(0, Math.trunc(value)) }),
    }));
    const res = (await this.listingRequest(`/${kind}`, { method: 'POST', body })) as Record<string, any> | null;
    const id = res?.id ?? res?.uploadId ?? res?.data?.id;
    return id ? String(id) : null;
  }

  /** Yükleme sonucundaki satır hataları (fiyat alt/üst sınırı, kilitli ilan vb.). */
  async uploadErrors(kind: HbUploadKind, uploadId: string): Promise<{ status: string; errors: HbUploadError[] }> {
    const raw = (await this.listingRequest(`/${kind}/id/${encodeURIComponent(uploadId)}`, { method: 'GET' })) as Record<string, any> | null;
    const data = (raw?.data && typeof raw.data === 'object' && !Array.isArray(raw.data) ? { ...raw, ...raw.data } : raw ?? {}) as Record<string, any>;
    const rows = [...(Array.isArray(data.errors) ? data.errors : []), ...(Array.isArray(data.priceValidations) ? data.priceValidations : [])] as Array<Record<string, any>>;
    return {
      status: String(data.status ?? ''),
      errors: rows.map((r) => ({
        hepsiburadaSku: String(r?.hepsiburadaSku ?? ''),
        merchantSku: String(r?.merchantSku ?? ''),
        message: String(r?.description ?? r?.message ?? (r?.errors ? JSON.stringify(r.errors) : JSON.stringify(r))).slice(0, 300),
      })),
    };
  }

  // Tek ürün için fiyat + stok güncelleme. İlan önce mağazanın gerçek ilan listesinde bulunur:
  // HB'de ilan kodu (hepsiburadaSku = HBCV…) barkod DEĞİLDİR; eskiden barkod gönderiliyordu, HB isteği kabul edip
  // ürünü bulamadığı için fiyat hiç değişmiyor, ERP ise "güncellendi" diyordu.
  override async pushPrice(payload: unknown): Promise<AdapterConnectionResult> {
    const merchantId = this.env('MERCHANT_ID');
    if (!merchantId || !(this.env('PASSWORD') || this.env('API_SECRET') || this.env('SECRET_KEY'))) return this.missing(['HEPSIBURADA_MERCHANT_ID', 'HEPSIBURADA_SECRET_KEY']);

    const p = payload as Record<string, unknown>;
    const codes = Array.from(new Set(
      [...(Array.isArray(p.hbSkuCandidates) ? p.hbSkuCandidates : [p.modelCode, p.barcode, p.sku]), p.hepsiburadaSku].map(hbKey).filter(Boolean),
    ));
    if (!codes.length) return { ok: false, status: 'FAILED', message: 'hepsiburadaSku, barcode veya modelCode zorunludur.' };

    try {
      const find = (list: HbListing[]) => {
        for (const code of codes) {
          const hit = list.find((l) => hbKey(l.merchantSku) === code || hbKey(l.hepsiburadaSku) === code);
          if (hit) return hit;
        }
        return undefined;
      };
      // Bulunamazsa liste en fazla 2 dakikada bir yenilenir (yeni açılan ilan)
      const listing = find(await this.fetchListings(10 * 60_000)) ?? find(await this.fetchListings(2 * 60_000));
      if (!listing) return { ok: false, status: 'FAILED', message: `Hepsiburada'da bu ürünün ilanı bulunamadı (${codes.slice(0, 3).join(', ')}).` };

      const target = { hepsiburadaSku: listing.hepsiburadaSku, merchantSku: listing.merchantSku };
      const results: string[] = [];
      if (p.stockQuantity !== undefined && p.stockQuantity !== null && !listing.fulfilledByHb) {
        const stock = Math.max(0, Math.trunc(Number(p.stockQuantity) || 0));
        await this.uploadListings('stock-uploads', [{ ...target, value: stock }]);
        listing.availableStock = stock;
        results.push(`Stok: ${stock}`);
      }
      const price = Number(p.salePrice);
      if (p.salePrice !== undefined && price > 0) {
        await this.uploadListings('price-uploads', [{ ...target, value: price }]);
        listing.price = price;
        results.push(`Fiyat: ${price} TL`);
      }
      return { ok: true, status: 'CONNECTED', message: `Hepsiburada'ya gönderildi (${listing.merchantSku}). ${results.join(', ')}` };
    } catch (error) {
      return { ok: false, status: 'FAILED', message: error instanceof Error ? error.message : String(error) };
    }
  }

  private extractHeight(...values: unknown[]): string {
    const text = values.map((v) => String(v ?? '')).join(' ');
    return text.match(/\b\d{2,3}\s*cm\b/i)?.[0] ?? '';
  }

  private extractImages(images: unknown): string[] {
    if (!Array.isArray(images)) return [];
    return images.map((img) => {
      if (typeof img === 'string') return img;
      if (img && typeof img === 'object') return String((img as any).url ?? (img as any).filePath ?? '');
      return '';
    }).filter((url) => /^https?:\/\//i.test(url));
  }

  async deleteListing(sku: string): Promise<AdapterConnectionResult> {
    const merchantId = this.env('MERCHANT_ID');
    const secretKey = this.env('SECRET_KEY') || this.env('PASSWORD') || this.env('API_SECRET');
    if (!merchantId || !secretKey) return this.missing(['HEPSIBURADA_MERCHANT_ID', 'HEPSIBURADA_SECRET_KEY']);
    const auth = Buffer.from(`${merchantId}:${secretKey}`).toString('base64');
    const userAgent = this.env('USER_AGENT') || 'ErhanFlowersERP-HB';
    const listingBase = this.env('LISTING_API_URL') || 'https://listingapi.hepsiburada.com';
    const url = `${listingBase}/listings/merchantid/${encodeURIComponent(merchantId)}/sku/${encodeURIComponent(sku)}`;
    try {
      const response = await fetch(url, {
        method: 'DELETE',
        headers: { Accept: 'application/json', Authorization: `Basic ${auth}`, 'User-Agent': userAgent },
      });
      if (response.ok || response.status === 204) return { ok: true, status: 'CONNECTED', message: `Silindi: ${sku}` };
      const txt = await response.text().catch(() => '');
      return { ok: false, status: 'FAILED', message: `HTTP ${response.status}: ${txt.slice(0, 200)}` };
    } catch (e) {
      return { ok: false, status: 'FAILED', message: String(e) };
    }
  }
}
