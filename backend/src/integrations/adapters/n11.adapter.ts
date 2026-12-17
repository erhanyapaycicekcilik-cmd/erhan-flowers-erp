import { Inject, Injectable, Optional } from '@nestjs/common';
import { AdapterConnectionResult } from './integration-adapter.interface';
import { HttpMarketplaceOrderAdapter } from './http-marketplace-order.adapter';

@Injectable()
export class N11Adapter extends HttpMarketplaceOrderAdapter {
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

  // N11'de fiyat/stok güncelleme için ayrı endpoint yok.
  // product-create endpoint'i mevcut ürünü stockCode ile bulup fiyat/stok günceller.
  // Ürün adı/görseli olmadan sadece fiyat+stok alanlarıyla minimal payload gönderiyoruz.
  override async pushPrice(payload: unknown): Promise<AdapterConnectionResult> {
    const appKey = this.env('API_KEY') || this.env('USERNAME');
    const appSecret = this.env('API_SECRET') || this.env('PASSWORD');
    if (!appKey || !appSecret) return this.missing(['N11_API_KEY', 'N11_API_SECRET']);

    const p = payload as Record<string, unknown>;
    const stockCode = String(p.modelCode ?? p.barcode ?? p.sku ?? '').toUpperCase();
    if (!stockCode) return { ok: false, status: 'FAILED', message: 'N11 pushPrice: modelCode veya barcode zorunludur.' };

    const salePrice = Number(p.salePrice ?? 0);
    const stockQuantity = Math.max(0, Number(p.stockQuantity ?? 0));
    if (!salePrice) return { ok: false, status: 'FAILED', message: 'N11 pushPrice: salePrice zorunludur.' };

    const listPrice = Math.max(Number(p.listPrice ?? salePrice), salePrice);
    const effectiveListPrice = listPrice > salePrice ? listPrice : Math.ceil(salePrice * 1.1);
    const n11CategoryId = Number(this.env('CATEGORY_ID') || 1000675);
    const shipmentTemplate = this.env('DELIVERY_TEMPLATE_NAME') || 'Sürat Kargo';
    const apiUrl = this.env('API_URL') || 'https://api.n11.com';

    const n11Payload = {
      payload: {
        integrator: 'Erhan Flowers ERP',
        skus: [{
          categoryId: n11CategoryId,
          currencyType: 'TL',
          productMainId: stockCode,
          stockCode,
          preparingDay: Number(this.env('PREPARING_DAY') || 2),
          shipmentTemplate,
          quantity: stockQuantity,
          salePrice,
          listPrice: effectiveListPrice,
          vatRate: 10,
          title: String(p.productName || stockCode).slice(0, 150),
          description: String(p.productName || stockCode).slice(0, 500),
          attributes: [],
          images: [],
        }],
      },
    };

    try {
      const response = await fetch(new URL('/ms/product/tasks/product-create', apiUrl), {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', appkey: appKey, appsecret: appSecret, 'User-Agent': 'ErhanFlowersERP-N11' },
        body: JSON.stringify(n11Payload),
      });
      const text = await response.text().catch(() => '');
      let json: any; try { json = JSON.parse(text); } catch { json = null; }
      const taskId = json?.id ?? json?.taskId;

      if (response.ok || response.status === 201 || response.status === 202 || taskId) {
        return { ok: true, status: 'CONNECTED', message: `N11 fiyat/stok guncelleme kuyruga alindi. StokKodu: ${stockCode}${taskId ? ` Task: ${taskId}` : ''}` };
      }
      if (text.includes('mevcuttur') || text.includes('kullanılmaktadır')) {
        return { ok: true, status: 'CONNECTED', message: `N11 fiyat/stok zaten guncel. StokKodu: ${stockCode}` };
      }
      return { ok: false, status: 'FAILED', message: `N11 fiyat/stok guncelleme basarisiz. HTTP ${response.status}: ${text.slice(0, 300)}` };
    } catch (error) {
      return { ok: false, status: 'FAILED', message: `N11 pushPrice hatasi: ${error instanceof Error ? error.message : String(error)}` };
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
