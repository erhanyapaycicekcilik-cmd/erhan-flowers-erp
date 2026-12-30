import { Inject, Injectable, Optional } from '@nestjs/common';
import { AdapterConnectionResult } from './integration-adapter.interface';
import { HttpMarketplaceOrderAdapter } from './http-marketplace-order.adapter';
import { ListingAdapter, ListingCache, ListingChange, ListingChangeKind, listingKey, listingNumber, ListingReason, money2, PlatformListing } from './platform-listing';

@Injectable()
export class N11Adapter extends HttpMarketplaceOrderAdapter implements ListingAdapter {
  private static readonly listingCache = new ListingCache();

  constructor(@Optional() @Inject('N11_RUNTIME_CREDENTIALS') runtimeCredentials?: Record<string, string>) {
    super({
      platform: 'N11',
      envPrefix: 'N11',
      defaultApiUrl: 'https://api.n11.com',
      defaultOrderPath: '/rest/delivery/v1/shipmentPackages',
      defaultProductPath: '/ms/product/tasks/product-create',
      runtimeCredentials,
      // 3 günden eski siparişler kargoya verilince durumu hiç güncellenmiyordu → 10 gün
      defaultLookbackDays: 10,
    });
  }

  /** N11 kategori ağacı → yapraklar (kategori ID bulma ekranı için). GET /cdn/categories */
  async fetchCategories(): Promise<Array<{ id: number; name: string; path: string }>> {
    const appKey = this.env('API_KEY') || this.env('USERNAME');
    const appSecret = this.env('API_SECRET') || this.env('PASSWORD');
    if (!appKey || !appSecret) throw new Error('N11 API bilgileri eksik.');
    const apiUrl = this.env('API_URL') || 'https://api.n11.com';
    const res = await fetch(new URL('/cdn/categories', apiUrl), { headers: { Accept: 'application/json', appkey: appKey, appsecret: appSecret }, signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`N11 kategori listesi alınamadı (HTTP ${res.status}).`);
    const body = (await res.json().catch(() => ({}))) as any;
    const roots: any[] = Array.isArray(body) ? body : Array.isArray(body?.categories) ? body.categories : [];
    const out: Array<{ id: number; name: string; path: string }> = [];
    const walk = (items: any[], trail: string[]) => {
      for (const c of items) {
        const name = String(c?.name ?? '');
        const sub = Array.isArray(c?.subCategories) ? c.subCategories : [];
        const path = [...trail, name];
        if (sub.length) walk(sub, path);
        else if (Number(c?.id)) out.push({ id: Number(c.id), name, path: path.join(' > ') });
      }
    };
    walk(roots, []);
    return out;
  }

  override async pushProduct(payload: unknown): Promise<AdapterConnectionResult> {
    const appKey = this.env('API_KEY') || this.env('USERNAME');
    const appSecret = this.env('API_SECRET') || this.env('PASSWORD');
    if (!appKey || !appSecret) return this.missing(['N11_API_KEY', 'N11_API_SECRET']);

    const p = payload as Record<string, any>;
    const images = this.extractImages(p.images);

    // modelCode: tüm platformlarda aynı (SD-XXXX, YC-XXXX)
    // productMainId = modelCode → N11 gerçek barkodla katalog eşleştirme yapmaz
    // stockCode = modelCode → satıcı stok kodu olarak model kodu
    const modelCode = (p.modelCode || p.barcode || '').toUpperCase();
    // Ürünün ERP kategorisindeki N11 kategori ID'si önce gelir
    const n11CategoryId = Number(p.n11CategoryId || this.env('CATEGORY_ID') || 1000675);
    const preparingDay = Number(this.env('PREPARING_DAY') || 2);
    const shipmentTemplate = this.env('DELIVERY_TEMPLATE_NAME') || 'Sürat Kargo';

    const salePrice = Number(p.salePrice || 0);
    const listPrice = Math.max(Number(p.listPrice || p.salePrice || 0), salePrice);
    const effectiveListPrice = listPrice > salePrice ? listPrice : Math.ceil(salePrice * 1.1);

    const rawTitle = (p.productName || '').slice(0, 150).trim();
    const title = rawTitle.length >= 10 ? rawTitle : `${rawTitle} ${modelCode}`.slice(0, 150).trim();
    const cleanDesc = (p.description || p.productName || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 2000);
    const safeDesc = cleanDesc.length >= 10 ? cleanDesc : `${title} - dekoratif yapay çiçek ürünü.`;

    // N11 REST API: payload.skus wrapper, attribute ID'leri ile
    // Kategori 1000675 (Yapay Çiçek & Kuru Çiçek) attribute ID'leri:
    // 429=Renk, 1275=Çiçek Türü, 1=Marka (hepsi customValue=true)
    const n11Sku: Record<string, any> = {
      title,
      description: safeDesc,
      categoryId: n11CategoryId,
      currencyType: 'TL',
      productMainId: modelCode,
      preparingDay,
      shipmentTemplate,
      stockCode: modelCode,
      quantity: Number(p.stockQuantity ?? 0),
      salePrice,
      listPrice: effectiveListPrice,
      vatRate: 10,
      images: images.slice(0, 8).map((url: string, i: number) => ({ url, order: i + 1 })),
      attributes: [
        { id: 429, customValue: p.color || 'Çok Renkli' },
        { id: 1275, customValue: p.flowerType || 'Yapay Çiçek' },
        { id: 1, customValue: p.brand || 'Erhan Flowers' },
      ],
    };

    const n11Payload = {
      payload: {
        integrator: 'Erhan Flowers ERP',
        skus: [n11Sku],
      },
    };

    const apiUrl = this.env('API_URL') || 'https://api.n11.com';

    try {
      const response = await fetch(new URL('/ms/product/tasks/product-create', apiUrl), {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          appkey: appKey,
          appsecret: appSecret,
          'User-Agent': 'ErhanFlowersERP-N11',
        },
        body: JSON.stringify(n11Payload),
      });

      const responseText = await response.text().catch(() => '');
      let responseJson: any;
      try { responseJson = JSON.parse(responseText); } catch { responseJson = { raw: responseText }; }

      if (response.ok || response.status === 201 || response.status === 202) {
        const taskId: number | null = responseJson?.id ?? null;
        const taskStatus: string = responseJson?.status || '';
        const reasons: string[] = responseJson?.reasons || [];

        if (!taskId) {
          return { ok: true, status: 'CONNECTED', message: `N11 urun gonderimi tamamlandi. Yanit: ${responseText.slice(0, 200)}` };
        }

        // Task durumunu sorgula
        await new Promise((r) => setTimeout(r, 5000));
        try {
          const detailResp = await fetch(new URL('/ms/product/task-details/page-query', apiUrl), {
            method: 'POST',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json', appkey: appKey, appsecret: appSecret },
            body: JSON.stringify({ taskId, pageable: { page: 0, size: 100 } }),
          });
          const detailText = await detailResp.text().catch(() => '');
          let detailJson: any;
          try { detailJson = JSON.parse(detailText); } catch { detailJson = null; }
          const detailStatus: string = detailJson?.status || taskStatus;
          const skus: any[] = detailJson?.skus?.content || [];
          const failed = skus.filter((s: any) => s.status === 'FAIL');
          const succeeded = skus.filter((s: any) => s.status === 'SUCCESS');

          // IN_QUEUE = N11 gorevi kabul etti, isleniyor → basarili say
          if (detailStatus === 'IN_QUEUE' || taskStatus === 'IN_QUEUE') {
            return { ok: true, status: 'CONNECTED', message: `N11 urun N11 kuyruguna alindi (isleniyor). Task ${taskId}`, batchRequestId: String(taskId) };
          }

          if (failed.length > 0) {
            const errs = failed.map((s: any) => (s.reasons || []).join(', ')).join(' | ');
            // "mevcuttur" = ürün zaten N11'de mevcut → başarılı say
            if (errs.includes('mevcuttur') || errs.includes('kullanılmaktadır') || errs.includes('already exists')) {
              return { ok: true, status: 'CONNECTED', message: `N11 urun zaten mevcut (guncelleme yapilmadi). StokKodu: ${modelCode}` };
            }
            return { ok: false, status: 'FAILED', message: `N11 urun hatali. Task ${taskId} | Durum: ${detailStatus} | Hatalar: ${errs}` };
          }
          return { ok: true, status: 'CONNECTED', message: `N11 urun gonderimi basarili. Task ${taskId} | Durum: ${detailStatus} | Basarili: ${succeeded.length || reasons.join(', ')}`, batchRequestId: String(taskId) };
        } catch {
          return { ok: true, status: 'CONNECTED', message: `N11 urun kuyruga alindi. Task ID: ${taskId} | ${reasons.join(', ')}`, batchRequestId: String(taskId) };
        }
      }

      return {
        ok: false,
        status: response.status === 401 || response.status === 403 ? 'MISSING_CREDENTIALS' : 'FAILED',
        message: `N11 urun gonderimi basarisiz. HTTP ${response.status}: ${responseText.slice(0, 600)}`,
      };
    } catch (error) {
      return { ok: false, status: 'FAILED', message: `N11 urun gonderimi basarisiz: ${error instanceof Error ? error.message : String(error)}` };
    }
  }

  private extractImages(images: unknown): string[] {
    if (!Array.isArray(images)) return [];
    return images.map((img) => {
      if (typeof img === 'string') return img;
      if (img && typeof img === 'object') return String((img as any).url ?? (img as any).filePath ?? '');
      return '';
    }).filter((url) => /^https?:\/\//i.test(url));
  }

  // ── Canlı ilanlar + fiyat/stok ────────────────────────────────
  // Liste GET /ms/product-query, güncelleme POST /ms/product/tasks/price-stock-update (stockCode ile, asenkron task).
  // Eskiden fiyat "product-create" ile gönderiliyordu; n11 "stok kodu mevcuttur" deyip fiyatı değiştirmiyor,
  // ERP ise bunu başarılı sayıyordu.

  private async n11Request(path: string, init: { method: 'GET' | 'POST'; body?: unknown }): Promise<any> {
    const appKey = this.env('API_KEY') || this.env('USERNAME');
    const appSecret = this.env('API_SECRET') || this.env('PASSWORD');
    if (!appKey || !appSecret) throw new Error('n11 API bilgileri eksik.');
    const url = new URL(path, this.env('API_URL') || 'https://api.n11.com');
    for (let attempt = 0; ; attempt += 1) {
      const res = await fetch(url, {
        method: init.method,
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', appkey: appKey, appsecret: appSecret, 'User-Agent': 'ErhanFlowersERP-N11' },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(30000),
      });
      if (res.status === 429 && attempt < 4) {
        const seconds = Number(res.headers.get('retry-after'));
        await new Promise((r) => setTimeout(r, Math.min(60, seconds > 0 ? seconds : 10 * (attempt + 1)) * 1000));
        continue;
      }
      const text = await res.text();
      if (!res.ok) throw new Error(`n11 HTTP ${res.status}: ${text.slice(0, 300)}`);
      try { return JSON.parse(text); } catch { throw new Error(`n11 beklenmeyen yanıt verdi: ${text.slice(0, 200)}`); }
    }
  }

  async fetchListings(maxAgeMs = 0): Promise<PlatformListing[]> {
    return N11Adapter.listingCache.get(this.env('API_KEY') || this.env('USERNAME'), maxAgeMs, () => this.loadListings());
  }

  private async loadListings(): Promise<PlatformListing[]> {
    const out = new Map<string, PlatformListing>();
    let read = 0;
    let total: number | null = null;
    for (let page = 0; page < 400; page += 1) {
      const body = await this.n11Request(`/ms/product-query?page=${page}&size=250`, { method: 'GET' });
      const rows = body?.content;
      if (!Array.isArray(rows)) throw new Error('n11 ürün listesi beklenen biçimde gelmedi.');
      if (Number.isFinite(Number(body.totalElements)) && body.totalElements != null) total = Number(body.totalElements);
      read += rows.length;
      for (const r of rows as Array<Record<string, any>>) {
        const stockCode = String(r.stockCode ?? '').trim();
        const listingId = String(r.n11ProductId ?? '').trim();
        if (!stockCode) continue;
        out.set(`${listingId}|${listingKey(stockCode)}`, {
          listingId,
          stockCode,
          barcode: String(r.barcode ?? '').trim(),
          price: listingNumber(r.salePrice),
          listPrice: listingNumber(r.listPrice),
          stock: listingNumber(r.quantity),
          stockLocked: false,
        });
      }
      if (!rows.length || body.last === true || (total !== null ? read >= total : page + 1 >= Number(body.totalPages ?? 0))) break;
    }
    if (total !== null && read < total) throw new Error(`n11 ürün listesi eksik geldi (${read} / ${total}). Biraz sonra tekrar deneyin.`);
    return Array.from(out.values());
  }

  private async submitPriceStock(skus: Array<Record<string, unknown>>): Promise<string> {
    const task = await this.n11Request('/ms/product/tasks/price-stock-update', { method: 'POST', body: { payload: { integrator: 'Erhan Flowers ERP', skus } } });
    if (task?.status === 'REJECT' || task?.id == null) throw new Error(`n11 işlemi reddetti: ${(task?.reasons ?? []).join(', ') || JSON.stringify(task).slice(0, 200)}`);
    return String(task.id);
  }

  // n11 satış ve liste fiyatını birlikte ister, liste fiyatı satıştan düşük olamaz
  private n11Prices(price: number, listPrice: number) {
    const salePrice = money2(price);
    return { salePrice, listPrice: listPrice > salePrice ? money2(listPrice) : Math.ceil(salePrice * 1.1), currencyType: 'TL' };
  }

  async uploadChanges(kind: ListingChangeKind, items: ListingChange[]): Promise<string | null> {
    return this.submitPriceStock(items.map((l) => ({
      stockCode: l.stockCode,
      ...(kind === 'PRICE' ? this.n11Prices(l.price, l.listPrice) : { quantity: Math.max(0, Math.trunc(l.stock)) }),
    })));
  }

  async uploadReasons(_kind: ListingChangeKind, taskId: string): Promise<ListingReason[]> {
    const body = await this.n11Request('/ms/product/task-details/page-query', { method: 'POST', body: { taskId: Number(taskId), pageable: { page: 0, size: 1000 } } });
    return ((body?.skus?.content ?? []) as Array<Record<string, any>>)
      .filter((r) => r.status === 'FAIL')
      .map((r) => ({ codes: [String(r.itemCode ?? r.sku?.stockCode ?? '')].filter(Boolean), message: ((r.reasons ?? []) as string[]).join(', ').slice(0, 300) || 'n11 reddetti' }));
  }

  override async pushPrice(payload: unknown): Promise<AdapterConnectionResult> {
    if (!(this.env('API_KEY') || this.env('USERNAME')) || !(this.env('API_SECRET') || this.env('PASSWORD'))) return this.missing(['N11_API_KEY', 'N11_API_SECRET']);
    const p = payload as Record<string, unknown>;
    const codes = Array.from(new Set((Array.isArray(p.listingCodes) ? p.listingCodes : [p.modelCode, p.barcode, p.sku]).map(listingKey).filter(Boolean)));
    if (!codes.length) return { ok: false, status: 'FAILED', message: 'n11: modelCode veya barcode zorunludur.' };
    const price = Number(p.salePrice ?? 0);
    const hasStock = p.stockQuantity !== undefined && p.stockQuantity !== null;
    if (!(price > 0) && !hasStock) return { ok: false, status: 'FAILED', message: 'n11: fiyat veya stok gerekli.' };

    try {
      const find = (list: PlatformListing[]) => {
        for (const code of codes) {
          const hit = list.find((l) => listingKey(l.stockCode) === code);
          if (hit) return hit;
        }
        return undefined;
      };
      const listing = find(await this.fetchListings(10 * 60_000)) ?? find(await this.fetchListings(2 * 60_000));
      if (!listing) return { ok: false, status: 'FAILED', message: `n11'de bu ürünün ilanı bulunamadı (${codes.slice(0, 3).join(', ')}).` };
      const stock = Math.max(0, Math.trunc(Number(p.stockQuantity ?? 0) || 0));
      const taskId = await this.submitPriceStock([{
        stockCode: listing.stockCode,
        ...(price > 0 ? this.n11Prices(price, Number(p.listPrice ?? 0)) : {}),
        ...(hasStock ? { quantity: stock } : {}),
      }]);
      return { ok: true, status: 'CONNECTED', message: `n11'e gönderildi (${listing.stockCode}).${price > 0 ? ` Fiyat: ${money2(price)} TL` : ''}${hasStock ? ` Stok: ${stock}` : ''} Task: ${taskId}` };
    } catch (error) {
      return { ok: false, status: 'FAILED', message: error instanceof Error ? error.message : String(error) };
    }
  }

  async deleteProduct(stockCode: string): Promise<AdapterConnectionResult> {
    const appKey = this.env('API_KEY') || this.env('USERNAME');
    const appSecret = this.env('API_SECRET') || this.env('PASSWORD');
    if (!appKey || !appSecret) return this.missing(['N11_API_KEY', 'N11_API_SECRET']);
    const apiUrl = this.env('API_URL') || 'https://api.n11.com';
    try {
      const response = await fetch(new URL('/ms/product/tasks/delete-product', apiUrl), {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', appkey: appKey, appsecret: appSecret, 'User-Agent': 'ErhanFlowersERP-N11' },
        body: JSON.stringify({ payload: { stockCode } }),
      });
      if (response.ok) return { ok: true, status: 'CONNECTED', message: `Silindi: ${stockCode}` };
      const txt = await response.text().catch(() => '');
      return { ok: false, status: 'FAILED', message: `HTTP ${response.status}: ${txt.slice(0, 200)}` };
    } catch (e) {
      return { ok: false, status: 'FAILED', message: String(e) };
    }
  }

  async uploadInvoice(params: {
    packageId: string;
    invoiceNumber: string;
    invoiceDate: string; // 'YYYY-MM-DD'
    totalAmount: number;
  }): Promise<AdapterConnectionResult> {
    const appKey = this.env('API_KEY') || this.env('USERNAME');
    const appSecret = this.env('API_SECRET') || this.env('PASSWORD');
    if (!appKey || !appSecret) return this.missing(['N11_API_KEY', 'N11_API_SECRET']);
    const apiUrl = this.env('API_URL') || 'https://api.n11.com';

    try {
      const response = await fetch(new URL(`/rest/delivery/v1/shipmentPackages/${params.packageId}/invoice`, apiUrl), {
        method: 'PUT',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          appkey: appKey,
          appsecret: appSecret,
          'User-Agent': 'ErhanFlowersERP-N11',
        },
        body: JSON.stringify({
          invoiceNumber: params.invoiceNumber,
          invoiceDate: params.invoiceDate,
          invoiceAmount: params.totalAmount,
        }),
      });

      if (response.ok || response.status === 200) {
        return { ok: true, status: 'CONNECTED', message: `N11 fatura yüklendi: ${params.invoiceNumber}` };
      }
      const txt = await response.text().catch(() => '');
      return { ok: false, status: 'FAILED', message: `N11 fatura yükleme HTTP ${response.status}: ${txt.slice(0, 300)}` };
    } catch (e) {
      return { ok: false, status: 'FAILED', message: `N11 fatura yükleme hatası: ${String(e)}` };
    }
  }

  async testConnection(): Promise<AdapterConnectionResult> {
    const appKey = this.env('API_KEY') || this.env('USERNAME');
    const appSecret = this.env('API_SECRET') || this.env('PASSWORD');
    if (!appKey || !appSecret) return this.missing(['N11_API_KEY', 'N11_API_SECRET']);

    const apiUrl = this.env('API_URL') || 'https://api.n11.com';
    const url = new URL('/rest/delivery/v1/shipmentPackages', apiUrl);
    url.searchParams.set('page', '0');
    url.searchParams.set('size', '1');

    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        appkey: appKey,
        appsecret: appSecret,
        'User-Agent': 'ErhanFlowersERP-N11',
      },
    });

    if (response.ok || response.status === 200) {
      return { ok: true, status: 'CONNECTED', message: 'N11 API baglantisi dogrulandi.' };
    }
    const body = await response.text().then((t) => t.slice(0, 300)).catch(() => response.statusText);
    return {
      ok: false,
      status: response.status === 401 || response.status === 403 ? 'MISSING_CREDENTIALS' : 'FAILED',
      message: `N11 API testi basarisiz. HTTP ${response.status}: ${body}`,
    };
  }
}
