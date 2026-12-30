import { Inject, Injectable, Optional } from '@nestjs/common';
import { BaseIntegrationAdapter } from './base-adapter';
import { AdapterConnectionResult, ExternalOrder } from './integration-adapter.interface';
import { ListingAdapter, ListingCache, ListingChange, ListingChangeKind, listingNumber, listPriceFor, ListingReason, money2, PlatformListing } from './platform-listing';

// Idefix Merchant API
// Siparişler: https://merchantapi.idefix.com/oms/{vendorId}/list-v2
// Stok/Fiyat: https://merchantapi.idefix.com/pim/catalog/{vendorId}/inventory-upload
// Auth: X-API-KEY: base64(apiKey:apiSecret) — developer.idefix.com/authorization
const IDEFIX_API = 'https://merchantapi.idefix.com/pim/catalog';
const IDEFIX_OMS_API = 'https://merchantapi.idefix.com/oms';

@Injectable()
export class IdefixAdapter extends BaseIntegrationAdapter implements ListingAdapter {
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
    const missing = this.missingKeys();
    if (missing.length) throw new Error(`İdefix API bilgileri eksik: ${missing.join(', ')}`);
    const res = await fetch(`${IDEFIX_API}/${this.env('SUPPLIER_ID')}/${path}`, { method: init.method, headers: this.apiHeaders(), body: init.body === undefined ? undefined : JSON.stringify(init.body), signal: AbortSignal.timeout(30000) });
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
