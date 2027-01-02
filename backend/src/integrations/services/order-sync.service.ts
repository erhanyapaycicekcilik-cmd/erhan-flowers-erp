import { fetchHbPackagedIds } from '../adapters/hepsiburada.adapter';
import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import * as XLSX from 'xlsx';
import { PrismaService } from '../../prisma/prisma.service';
import { Prisma } from '../../generated/prisma-client';
import { AmazonAdapter } from '../adapters/amazon.adapter';
import { CredentialVaultService } from './credential-vault.service';
import { IntegrationsService } from '../integrations.service';
import { KoctasAdapter } from '../adapters/koctas.adapter';

interface TrendyolOrderLine {
  id?: unknown;
  lineItemId?: unknown;
  productName?: unknown;
  name?: unknown;
  merchantSku?: unknown;
  barcode?: unknown;
  quantity?: unknown;
  price?: unknown;
  amount?: unknown;
  images?: Array<{ url?: string } | string>;
  productImage?: unknown;
  imageUrl?: unknown;
}

interface TrendyolOrder {
  orderNumber?: unknown;
  id?: unknown;
  shipmentPackageId?: unknown;
  status?: unknown;
  lines?: TrendyolOrderLine[];
  totalPrice?: unknown;
  grossAmount?: unknown;
  cargoPrice?: unknown;
  shipmentPrice?: unknown;
  cargoTrackingNumber?: unknown;
  cargoProviderName?: unknown;
  orderDate?: unknown;
  createdDate?: unknown;
  shipmentAddress?: { firstName?: unknown; lastName?: unknown; fullName?: unknown };
  invoiceAddress?: { fullName?: unknown };
}

@Injectable()
export class OrderSyncService {
  private readonly logger = new Logger(OrderSyncService.name);
  /** Son Pazarama senkronunun adım adım sonucu (e-Dönüşüm'deki "Pazarama tanı" için) */
  private pazaramaDiag: Record<string, unknown> = {};
  private readonly platform = 'TRENDYOL';
  private readonly lookbackDays = 30;

  constructor(
    private readonly prisma: PrismaService,
    private readonly credentialVault: CredentialVaultService,
    private readonly integrations: IntegrationsService,
  ) {}

  @Cron('*/15 * * * *')
  async syncAllPlatforms() {
    this.logger.log('Tüm platform siparis senkronizasyonu basliyor...');
    const owner = await this.prisma.user.findFirst({ where: { role: 'OWNER' } });
    try { await this.runSync(); } catch (err) {
      this.logger.error('Trendyol sync hatasi', err instanceof Error ? err.message : String(err));
    }
    // Trendyol siparişlerini retail_sales'e de aktar (personel ekranında görünsün)
    if (owner) {
      try { await this.integrations.syncOrders('TRENDYOL', owner.id); } catch (err) {
        this.logger.warn('Trendyol retail_sales sync hatasi: ' + String(err));
      }
    }
    try { await this.runN11Sync(); } catch (err) {
      this.logger.error('N11 sync hatasi', err instanceof Error ? err.message : String(err));
    }
    // N11 siparişlerini retail_sales'e de aktar
    if (owner) {
      try { await this.integrations.syncOrders('N11', owner.id); } catch (err) {
        this.logger.warn('N11 retail_sales sync hatasi: ' + String(err));
      }
    }
    try { await this.runHepsiburadaSync(); } catch (err) {
      this.logger.error('Hepsiburada sync hatasi', err instanceof Error ? err.message : String(err));
    }
    try { await this.runFloraTrendyolSync(); } catch (err) {
      this.logger.error('FLORA Trendyol sync hatasi', err instanceof Error ? err.message : String(err));
    }
    // Flora Trendyol siparişlerini retail_sales'e de aktar (personel ekranında görünsün)
    if (owner) {
      try { await this.integrations.syncOrders('TRENDYOL', owner.id, 'FLORA'); } catch (err) {
        this.logger.warn('FLORA Trendyol retail_sales sync hatasi: ' + String(err));
      }
    }
    try { await this.runFloraN11Sync(); } catch (err) {
      this.logger.error('FLORA N11 sync hatasi', err instanceof Error ? err.message : String(err));
    }
    try { await this.runFloraHepsiburadaSync(); } catch (err) {
      this.logger.error('FLORA Hepsiburada sync hatasi', err instanceof Error ? err.message : String(err));
    }
    try { await this.runFloraTrendrumSync(); } catch (err) {
      this.logger.error('FLORA Trendrum sync hatasi', err instanceof Error ? err.message : String(err));
    }
    try { await this.runTrendrumSync(); } catch (err) {
      this.logger.error('Trendrum sync hatasi', err instanceof Error ? err.message : String(err));
    }
    try { await this.runPazaramaSync(); } catch (err) {
      this.logger.error('Pazarama sync hatasi', err instanceof Error ? err.message : String(err));
    }
    try { await this.runIdefixSync(); } catch (err) {
      this.logger.error('Idefix sync hatasi', err instanceof Error ? err.message : String(err));
    }
    try { await this.runKoctasSync(); } catch (err) {
      this.logger.error('Koctas sync hatasi', err instanceof Error ? err.message : String(err));
    }
    try {
      const amazon = await this.runAmazonSync();
      // Amazon siparişlerini retail_sales'e de aktar (personel ekranında görünsün)
      if (owner && amazon.configured) await this.integrations.syncOrders('AMAZON', owner.id);
    } catch (err) {
      this.logger.error('Amazon sync hatasi', err instanceof Error ? err.message : String(err));
    }
    // Tüm platformlar: 7 günden eski CONFIRMED siparişler → DELIVERED
    // HB openorders'da takılı kalan gerçek eskiler + diğer platformlar
    try {
      const cleaned = await this.prisma.$executeRaw`
        UPDATE retail_sales
        SET status = 'DELIVERED'::"RetailSaleStatus", updated_at = NOW()
        WHERE channel IN ('HEPSIBURADA'::"RetailSaleChannel", 'N11'::"RetailSaleChannel", 'TRENDYOL'::"RetailSaleChannel", 'TRENDYOL_FLORA'::"RetailSaleChannel")
          AND status IN ('CONFIRMED'::"RetailSaleStatus", 'PREPARING'::"RetailSaleStatus", 'IN_PRODUCTION'::"RetailSaleStatus", 'READY'::"RetailSaleStatus")
          AND COALESCE(order_date, created_at) < NOW() - INTERVAL '7 days'
      `;
      if (Number(cleaned) > 0) this.logger.log(`[CRON] ${cleaned} eski marketplace siparisi DELIVERED yapildi.`);
    } catch (err) {
      this.logger.warn('Eski siparis temizleme hatasi: ' + String(err));
    }
  }

  async runSync(): Promise<{ processed: number; newOrders: number; stockDeductions: number }> {
    const credentials = await this.loadCredentials();
    if (!credentials) {
      this.logger.warn('Trendyol credentials bulunamadi, sync atlanıyor.');
      return { processed: 0, newOrders: 0, stockDeductions: 0 };
    }

    const orders = await this.fetchOrders(credentials);
    this.logger.log(`Trendyol'dan ${orders.length} siparis cekildi.`);

    let newOrders = 0;
    let stockDeductions = 0;

    for (const order of orders) {
      const externalOrderId = this.text(order.shipmentPackageId ?? order.orderNumber ?? order.id);
      const orderNumber = this.text(order.orderNumber ?? order.id);
      if (!externalOrderId) continue;

      const existing = await this.prisma.marketplaceOrder.findUnique({
        where: { platform_externalOrderId: { platform: this.platform, externalOrderId } },
      });

      if (existing) {
        // Update status if changed
        const newStatus = this.text(order.status);
        if (newStatus && existing.status !== newStatus) {
          await this.prisma.marketplaceOrder.update({
            where: { id: existing.id },
            data: { status: newStatus, updatedAt: new Date() },
          });
        }
        // Retry stock deduction if it was skipped previously
        if (!existing.stockDeducted) {
          const lines: TrendyolOrderLine[] = Array.isArray(order.lines) ? order.lines : [];
          for (const line of lines) {
            const barcode = line.barcode ? String(line.barcode) : null;
            const sku = line.merchantSku ? String(line.merchantSku) : null;
            const qty = Number(line.quantity ?? 1);
            const orderNumber = this.text(order.orderNumber ?? order.id);
            await this.deductRecipeStock(barcode, sku, qty, existing.id, `TRENDYOL_ORDER_${existing.id}`, `Trendyol siparis: ${orderNumber}`);
          }
          await this.prisma.marketplaceOrder.update({ where: { id: existing.id }, data: { stockDeducted: true } });
        }
        continue;
      }

      // New order — save it
      const lines: TrendyolOrderLine[] = Array.isArray(order.lines) ? order.lines : [];
      const shipmentAddress = (order.shipmentAddress ?? {}) as Record<string, unknown>;
      const invoiceAddress = (order.invoiceAddress ?? {}) as Record<string, unknown>;
      const customerName =
        [shipmentAddress.firstName, shipmentAddress.lastName].filter(Boolean).join(' ') ||
        this.text(shipmentAddress.fullName) ||
        this.text(invoiceAddress.fullName) ||
        '';

      const savedOrder = await this.prisma.marketplaceOrder.create({
        data: {
          platform: this.platform,
          externalOrderId,
          orderNumber,
          status: this.text(order.status) || 'CREATED',
          customerName: customerName || null,
          totalAmount: Number(order.totalPrice ?? order.grossAmount ?? 0),
          cargoAmount: Number(order.cargoPrice ?? order.shipmentPrice ?? 0),
          currency: 'TRY',
          orderDate: this.parseDate(order.orderDate ?? order.createdDate),
          cargoTrackingNumber: order.cargoTrackingNumber ? String(order.cargoTrackingNumber) : null,
          cargoProvider: order.cargoProviderName ? String(order.cargoProviderName) : null,
          rawPayload: order as object,
        },
      });
      newOrders++;

      // Save order items and deduct stock
      for (const line of lines) {
        const barcode = line.barcode ? String(line.barcode) : null;
        const sku = line.merchantSku ? String(line.merchantSku) : null;
        const qty = Number(line.quantity ?? 1);
        const unitPrice = Number(line.price ?? line.amount ?? 0);

        // Find matching stock card: 1) barcode, 2) sku, 3) manual mapping table
        let stockCard: { id: number; stockQuantity: unknown; unit: string } | null = null;
        if (barcode) {
          stockCard = await this.prisma.stockCard.findFirst({
            where: { barcode, status: 'ACTIVE' },
            select: { id: true, stockQuantity: true, unit: true },
          });
        }
        if (!stockCard && sku) {
          stockCard = await this.prisma.stockCard.findFirst({
            where: { sku, status: 'ACTIVE' },
            select: { id: true, stockQuantity: true, unit: true },
          });
        }
        if (!stockCard && sku) {
          const mapping = await this.prisma.$queryRaw<Array<{ stock_card_id: number }>>`
            SELECT stock_card_id FROM marketplace_sku_mappings
            WHERE platform = ${this.platform} AND external_sku = ${sku} LIMIT 1
          `;
          if (mapping.length > 0) {
            stockCard = await this.prisma.stockCard.findFirst({
              where: { id: mapping[0].stock_card_id, status: 'ACTIVE' },
              select: { id: true, stockQuantity: true, unit: true },
            });
          }
        }

        const lineImages = Array.isArray(line.images) ? line.images : [];
        const lineImageUrl = (lineImages[0] && typeof lineImages[0] === 'object' && 'url' in lineImages[0] ? String((lineImages[0] as { url?: string }).url ?? '') : '') ||
          (lineImages[0] && typeof lineImages[0] === 'string' ? lineImages[0] : '') ||
          (line.productImage ? String(line.productImage) : '') ||
          (line.imageUrl ? String(line.imageUrl) : '') || null;

        await this.prisma.marketplaceOrderItem.create({
          data: {
            orderId: savedOrder.id,
            productName: this.text(line.productName ?? line.name) || 'Bilinmeyen Urun',
            sku: sku,
            barcode: barcode,
            quantity: qty,
            unitPrice,
            totalPrice: qty * unitPrice,
            stockCardId: stockCard?.id ?? null,
            productImageUrl: lineImageUrl || null,
          },
        });

        // Deduct stock if stock card found and quantity > 0
        // Check if this SKU has multi-component recipe
        const components = sku ? await this.prisma.$queryRaw<Array<{ stock_card_id: number; quantity: number }>>`
          SELECT stock_card_id, quantity FROM marketplace_sku_components
          WHERE platform = ${this.platform} AND external_sku = ${sku}
        ` : [];

        if (components.length > 0) {
          // Deduct from each component
          for (const comp of components) {
            const compCard = await this.prisma.stockCard.findFirst({ where: { id: comp.stock_card_id }, select: { id: true, stockQuantity: true, unit: true } });
            if (!compCard) continue;
            const deductQty = Number(comp.quantity) * qty;
            const prev = Number(compCard.stockQuantity);
            const next = prev - deductQty;
            const eventKey = `TRENDYOL_ORDER_${savedOrder.id}_SC_${compCard.id}`;
            const exists = await this.prisma.stockMovement.findUnique({ where: { eventKey } });
            if (!exists) {
              await this.prisma.$transaction([
                this.prisma.stockCard.update({ where: { id: compCard.id }, data: { stockQuantity: next, lastMovementAt: new Date() } }),
                this.prisma.stockMovement.create({ data: { stockCardId: compCard.id, type: 'OUT', quantity: -deductQty, unit: compCard.unit, previousStock: prev, nextStock: next, note: `Trendyol siparis: ${orderNumber}`, referenceType: 'MARKETPLACE_ORDER', referenceId: String(savedOrder.id), eventKey } }),
              ]);
              stockDeductions++;
            }
          }
        } else if (stockCard) {
          const prevStock = Number(stockCard.stockQuantity);
          const deductQty = qty;
          const nextStock = prevStock - deductQty;
          const eventKey = `TRENDYOL_ORDER_${savedOrder.id}_SC_${stockCard.id}`;
          const alreadyExists = await this.prisma.stockMovement.findUnique({ where: { eventKey } });
          if (!alreadyExists) {
            await this.prisma.$transaction([
              this.prisma.stockCard.update({ where: { id: stockCard.id }, data: { stockQuantity: nextStock, lastMovementAt: new Date() } }),
              this.prisma.stockMovement.create({ data: { stockCardId: stockCard.id, type: 'OUT', quantity: -deductQty, unit: stockCard.unit, previousStock: prevStock, nextStock, note: `Trendyol siparis: ${orderNumber}`, referenceType: 'MARKETPLACE_ORDER', referenceId: String(savedOrder.id), eventKey } }),
            ]);
            stockDeductions++;
          }
        }

        // Deduct recipe components from stock
        await this.deductRecipeStock(barcode, sku, qty, savedOrder.id, `TRENDYOL_ORDER_${savedOrder.id}`, `Trendyol siparis: ${orderNumber}`);
        // Also deduct Product.stockQuantity by barcode
        if (barcode) {
          await this.deductProductStock(barcode, qty, `TRENDYOL_ORDER_${savedOrder.id}`, `Trendyol siparis: ${orderNumber}`);
        }
      }

      // Mark order as stock deducted
      await this.prisma.marketplaceOrder.update({
        where: { id: savedOrder.id },
        data: { stockDeducted: true },
      });
    }

    // Update last sync time
    await this.prisma.integrationConnection.upsert({
      where: { platform: this.platform },
      update: { lastSyncAt: new Date() },
      create: {
        platform: this.platform,
        displayName: 'Trendyol',
        status: 'CONNECTED',
        lastSyncAt: new Date(),
      },
    });

    const fetchedTyIds = this.candidateIds(orders as unknown as Array<Record<string, unknown>>);
    await this.markMissingAsDelivered('TRENDYOL', fetchedTyIds);

    this.logger.log(`Sync tamamlandi: ${newOrders} yeni siparis, ${stockDeductions} stok dusumu.`);
    return { processed: orders.length, newOrders, stockDeductions };
  }

  async getTrendyolCreds(): Promise<Record<string, string> | null> {
    return this.loadCredentials();
  }

  private async loadCredentials(): Promise<Record<string, string> | null> {
    const rows = await this.prisma.$queryRaw<Array<{ credentialType: string; encryptedValue: string; externalAccountId: string | null }>>`
      SELECT cc.credential_type AS "credentialType", cc.encrypted_value AS "encryptedValue",
             ca.external_account_id AS "externalAccountId"
      FROM channel_credentials cc
      JOIN channel_accounts ca ON ca.id = cc.channel_account_id
      JOIN sales_channels sc ON sc.id = ca.sales_channel_id
      JOIN companies co ON co.id = ca.company_id
      WHERE sc.code = 'TRENDYOL' AND ca.is_active = true AND cc.is_active = true AND co.code = 'ERHAN'
      LIMIT 20
    `;

    if (!rows.length) return null;

    const creds: Record<string, string> = {};
    for (const row of rows) {
      try {
        const decrypted = this.credentialVault.decrypt(row.encryptedValue);
        if (row.credentialType === 'API_KEY') creds.API_KEY = decrypted;
        if (row.credentialType === 'API_SECRET') creds.API_SECRET = decrypted;
        if (row.credentialType === 'SUPPLIER_ID') creds.SUPPLIER_ID = decrypted;
      } catch {
        // skip bad credential
      }
    }

    // fallback: use externalAccountId as SUPPLIER_ID
    if (!creds.SUPPLIER_ID && rows[0]?.externalAccountId) {
      creds.SUPPLIER_ID = rows[0].externalAccountId;
    }
    // fallback to env vars
    if (!creds.SUPPLIER_ID) creds.SUPPLIER_ID = process.env.TRENDYOL_SUPPLIER_ID ?? '';
    if (!creds.API_KEY) creds.API_KEY = process.env.TRENDYOL_API_KEY ?? '';
    if (!creds.API_SECRET) creds.API_SECRET = process.env.TRENDYOL_API_SECRET ?? '';
    creds.API_URL = process.env.TRENDYOL_API_URL ?? 'https://api.trendyol.com/sapigw';

    if (!creds.SUPPLIER_ID || !creds.API_KEY || !creds.API_SECRET) return null;
    return creds;
  }

  private async fetchOrders(creds: Record<string, string>): Promise<TrendyolOrder[]> {
    const supplierId = creds.SUPPLIER_ID;
    const apiBase = creds.API_URL.replace(/\/+$/, '');
    const now = Date.now();
    const startDate = now - this.lookbackDays * 24 * 60 * 60 * 1000;

    const auth = Buffer.from(`${creds.API_KEY}:${creds.API_SECRET}`).toString('base64');
    const headers = {
      Authorization: `Basic ${auth}`,
      'User-Agent': `${supplierId} - SelfIntegration`,
      Accept: 'application/json',
    };

    const allOrders: TrendyolOrder[] = [];
    let page = 0;
    let totalPages = 1;

    while (page < totalPages && page < 10) {
      const url = new URL(`${apiBase}/order/sellers/${supplierId}/v2/orders`);
      url.searchParams.set('startDate', String(startDate));
      url.searchParams.set('endDate', String(now));
      url.searchParams.set('orderByField', 'PackageLastModifiedDate');
      url.searchParams.set('orderByDirection', 'DESC');
      url.searchParams.set('page', String(page));
      url.searchParams.set('size', '50');

      const response = await fetch(url.toString(), { method: 'GET', headers });
      if (!response.ok) {
        this.logger.warn(`Trendyol orders API hatasi: HTTP ${response.status}`);
        break;
      }
      const data = (await response.json()) as { content?: TrendyolOrder[]; totalPages?: number };
      if (page === 0) totalPages = Math.min(Number(data.totalPages ?? 1), 10);
      if (Array.isArray(data.content)) allOrders.push(...data.content);
      page++;
    }

    // Tarih filtresinden bağımsız: Created/Picking/Invoiced statüsündeki TÜM açık siparişleri ayrıca çek.
    // Böylece sayfa limiti (10×50=500) veya tarih aralığı dışında kalan eski açık siparişler kaçırılmaz.
    const seenIds = new Set(allOrders.map((o) => String(o.id ?? o.shipmentPackageId ?? '')));
    for (const status of ['Created', 'Picking', 'Invoiced']) {
      let statusPage = 0;
      let statusTotalPages = 1;
      while (statusPage < statusTotalPages && statusPage < 10) {
        const url = new URL(`${apiBase}/order/sellers/${supplierId}/v2/orders`);
        url.searchParams.set('status', status);
        url.searchParams.set('orderByField', 'PackageLastModifiedDate');
        url.searchParams.set('orderByDirection', 'DESC');
        url.searchParams.set('page', String(statusPage));
        url.searchParams.set('size', '50');

        const response = await fetch(url.toString(), { method: 'GET', headers });
        if (!response.ok) break;
        const data = (await response.json()) as { content?: TrendyolOrder[]; totalPages?: number };
        if (statusPage === 0) statusTotalPages = Math.min(Number(data.totalPages ?? 1), 10);
        if (Array.isArray(data.content)) {
          for (const order of data.content) {
            const oid = String(order.id ?? order.shipmentPackageId ?? '');
            if (oid && !seenIds.has(oid)) {
              seenIds.add(oid);
              allOrders.push(order);
            }
          }
        }
        statusPage++;
      }
    }

    return allOrders;
  }

  async getUnmatchedSkus(platform: string): Promise<Array<{ sku: string; barcode: string | null; orderCount: number }>> {
    const rows = await this.prisma.$queryRaw<Array<{ sku: string; barcode: string | null; adet: bigint }>>`
      SELECT moi.sku, moi.barcode, COUNT(*) as adet
      FROM marketplace_order_items moi
      JOIN marketplace_orders mo ON mo.id = moi.order_id
      WHERE mo.platform = ${platform}
        AND moi.stock_card_id IS NULL
        AND moi.sku IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM marketplace_sku_mappings m
          WHERE m.platform = ${platform} AND m.external_sku = moi.sku
        )
      GROUP BY moi.sku, moi.barcode
      ORDER BY adet DESC
    `;
    return rows.map((r) => ({ sku: r.sku, barcode: r.barcode, orderCount: Number(r.adet) }));
  }

  async listSkuMappings(platform: string) {
    const rows = await this.prisma.$queryRaw<Array<{ id: number; external_sku: string; external_barcode: string | null; stock_card_id: number; sku: string; name: string }>>`
      SELECT m.id, m.external_sku, m.external_barcode, m.stock_card_id, sc.sku, sc.name
      FROM marketplace_sku_mappings m
      JOIN stock_cards sc ON sc.id = m.stock_card_id
      WHERE m.platform = ${platform}
      ORDER BY m.id DESC
    `;
    return rows;
  }

  async saveSkuMapping(body: { platform: string; externalSku: string; externalBarcode?: string; stockCardId: number }) {
    await this.prisma.$executeRaw`
      INSERT INTO marketplace_sku_mappings (platform, external_sku, external_barcode, stock_card_id)
      VALUES (${body.platform}, ${body.externalSku}, ${body.externalBarcode ?? null}, ${body.stockCardId})
      ON CONFLICT (platform, external_sku) DO UPDATE SET stock_card_id = ${body.stockCardId}, external_barcode = ${body.externalBarcode ?? null}
    `;
    return { ok: true };
  }

  async runN11Sync(): Promise<{ processed: number; newOrders: number; stockDeductions: number }> {
    const rows = await this.prisma.$queryRaw<Array<{ credentialType: string; encryptedValue: string }>>`
      SELECT cc.credential_type AS "credentialType", cc.encrypted_value AS "encryptedValue"
      FROM channel_credentials cc
      JOIN channel_accounts ca ON ca.id = cc.channel_account_id
      JOIN sales_channels sc ON sc.id = ca.sales_channel_id
      JOIN companies co ON co.id = ca.company_id
      WHERE sc.code = 'N11' AND ca.is_active = true AND cc.is_active = true AND co.code = 'ERHAN' LIMIT 10
    `;
    const creds: Record<string, string> = {
      API_KEY: process.env.N11_API_KEY ?? '',
      API_SECRET: process.env.N11_API_SECRET ?? '',
    };
    for (const row of rows) {
      try {
        const val = this.credentialVault.decrypt(row.encryptedValue);
        if (row.credentialType === 'API_KEY') creds.API_KEY = val;
        if (row.credentialType === 'API_SECRET') creds.API_SECRET = val;
      } catch { /* skip */ }
    }
    if (!creds.API_KEY || !creds.API_SECRET) { this.logger.warn('N11 credentials bulunamadi.'); return { processed: 0, newOrders: 0, stockDeductions: 0 }; }

    const apiBase = (process.env.N11_API_URL ?? 'https://api.n11.com').replace(/\/+$/, '');
    const lookback = Date.now() - this.lookbackDays * 24 * 60 * 60 * 1000;
    const headers = { appkey: creds.API_KEY, appsecret: creds.API_SECRET, Accept: 'application/json', 'User-Agent': 'ErhanFlowersERP-N11' };

    const allOrders: Array<Record<string, unknown>> = [];
    let page = 0;
    while (page < 10) {
      const url = new URL(`${apiBase}/rest/delivery/v1/shipmentPackages`);
      url.searchParams.set('page', String(page));
      url.searchParams.set('size', '50');
      const res = await fetch(url.toString(), { method: 'GET', headers });
      if (!res.ok) { this.logger.warn(`N11 orders API hatasi: HTTP ${res.status}`); break; }
      const data = await res.json() as { content?: Array<Record<string, unknown>>; shipmentPackages?: Array<Record<string, unknown>>; totalCount?: number; pageCount?: number; totalPages?: number };
      const packages = data.content ?? data.shipmentPackages ?? [];
      if (!packages.length) break;
      allOrders.push(...packages);
      const total = data.totalCount ?? data.pageCount ?? 0;
      if (total > 0 && allOrders.length >= total) break;
      page++;
    }

    this.logger.log(`N11'den ${allOrders.length} siparis cekildi.`);
    let newOrders = 0; let stockDeductions = 0;

    for (const order of allOrders) {
      const externalOrderId = String(order.id ?? order.shipmentPackageId ?? '');
      if (!externalOrderId) continue;
      const rawDate = order.lastModifiedDate ?? order.orderDate;
      const orderDate = rawDate ? new Date(typeof rawDate === 'number' ? rawDate : String(rawDate)) : null;
      if (orderDate && orderDate.getTime() < lookback) continue;

      const existing = await this.prisma.marketplaceOrder.findUnique({
        where: { platform_externalOrderId: { platform: 'N11', externalOrderId } },
      });
      if (existing) {
        const newStatus = String(order.shipmentPackageStatus ?? order.status ?? '');
        if (newStatus && existing.status !== newStatus) {
          await this.prisma.marketplaceOrder.update({ where: { id: existing.id }, data: { status: newStatus } });
        }
        continue;
      }

      const lines = Array.isArray(order.lines) ? order.lines as Array<Record<string, unknown>> : (Array.isArray(order.orderItems) ? order.orderItems as Array<Record<string, unknown>> : []);
      const savedOrder = await this.prisma.marketplaceOrder.create({
        data: {
          platform: 'N11',
          externalOrderId,
          orderNumber: String(order.orderNumber ?? externalOrderId),
          status: String(order.shipmentPackageStatus ?? order.status ?? 'CREATED'),
          customerName: String(order.customerfullName ?? (order.billingAddress as Record<string,unknown>)?.fullName ?? order.buyerName ?? ''),
          totalAmount: Number(order.totalAmount ?? order.amount ?? 0),
          cargoAmount: Number(order.cargoAmount ?? 0),
          currency: 'TRY',
          orderDate: orderDate,
          rawPayload: order as object,
        },
      });
      newOrders++;

      for (const line of lines) {
        const sku = (line.stockCode ?? line.productSellerCode ?? line.merchantSku) ? String(line.stockCode ?? line.productSellerCode ?? line.merchantSku) : null;
        const barcode = line.barcode ? String(line.barcode) : null;
        const qty = Number(line.quantity ?? 1);
        const unitPrice = Number(line.price ?? line.unitPrice ?? 0);

        let stockCard: { id: number; stockQuantity: unknown; unit: string; imagePath: string | null } | null = null;
        if (barcode) stockCard = await this.prisma.stockCard.findFirst({ where: { barcode, status: 'ACTIVE' }, select: { id: true, stockQuantity: true, unit: true, imagePath: true } });
        if (!stockCard && sku) stockCard = await this.prisma.stockCard.findFirst({ where: { sku, status: 'ACTIVE' }, select: { id: true, stockQuantity: true, unit: true, imagePath: true } });
        if (!stockCard && sku) {
          const mapping = await this.prisma.$queryRaw<Array<{ stock_card_id: number }>>`SELECT stock_card_id FROM marketplace_sku_mappings WHERE platform = 'N11' AND external_sku = ${sku} LIMIT 1`;
          if (mapping.length > 0) stockCard = await this.prisma.stockCard.findFirst({ where: { id: mapping[0].stock_card_id, status: 'ACTIVE' }, select: { id: true, stockQuantity: true, unit: true, imagePath: true } });
        }

        const n11ImageUrl = (line as Record<string, unknown>).productImage ? String((line as Record<string, unknown>).productImage) :
          ((line as Record<string, unknown>).imageUrl ? String((line as Record<string, unknown>).imageUrl) :
          ((line as Record<string, unknown>).thumbnailUrl ? String((line as Record<string, unknown>).thumbnailUrl) :
          (stockCard?.imagePath ?? null)));

        await this.prisma.marketplaceOrderItem.create({
          data: { orderId: savedOrder.id, productName: String(line.productName ?? 'Bilinmeyen Urun'), sku, barcode, quantity: qty, unitPrice, totalPrice: qty * unitPrice, stockCardId: stockCard?.id ?? null, productImageUrl: n11ImageUrl },
        });

        if (stockCard) {
          const prev = Number(stockCard.stockQuantity);
          const deduct = qty;
          const next = prev - deduct;
          const eventKey = `N11_ORDER_${savedOrder.id}_SC_${stockCard.id}`;
          const exists = await this.prisma.stockMovement.findUnique({ where: { eventKey } });
          if (!exists) {
            await this.prisma.$transaction([
              this.prisma.stockCard.update({ where: { id: stockCard.id }, data: { stockQuantity: next, lastMovementAt: new Date() } }),
              this.prisma.stockMovement.create({ data: { stockCardId: stockCard.id, type: 'OUT', quantity: -deduct, unit: stockCard.unit, previousStock: prev, nextStock: next, note: `N11 siparis: ${savedOrder.orderNumber}`, referenceType: 'MARKETPLACE_ORDER', referenceId: String(savedOrder.id), eventKey } }),
            ]);
            stockDeductions++;
          }
        }

        // Deduct recipe components from stock
        await this.deductRecipeStock(barcode, sku, qty, savedOrder.id, `N11_ORDER_${savedOrder.id}`, `N11 siparis: ${savedOrder.orderNumber}`);
        // Also deduct Product.stockQuantity by barcode
        if (barcode) {
          await this.deductProductStock(barcode, qty, `N11_ORDER_${savedOrder.id}`, `N11 siparis: ${savedOrder.orderNumber}`);
        }
      }
      await this.prisma.marketplaceOrder.update({ where: { id: savedOrder.id }, data: { stockDeducted: true } });
    }

    await this.prisma.integrationConnection.upsert({
      where: { platform: 'N11' },
      update: { lastSyncAt: new Date() },
      create: { platform: 'N11', displayName: 'N11', status: 'CONNECTED', lastSyncAt: new Date() },
    });

    // ERP kaydı paket no (packageNumber) ile tutuluyor; önceden sadece id karşılaştırılıyordu →
    // açık N11 siparişleri "listede yok" sanılıp 1 gün sonra personel ekranından düşüyordu
    const fetchedN11Ids = this.candidateIds(allOrders);
    await this.markMissingAsDelivered('N11', fetchedN11Ids);

    this.logger.log(`N11 sync tamamlandi: ${newOrders} yeni siparis, ${stockDeductions} stok dusumu.`);
    return { processed: allOrders.length, newOrders, stockDeductions };
  }

  async runHepsiburadaSync(): Promise<{ processed: number; newOrders: number; stockDeductions: number }> {
    const merchantId = process.env.HEPSIBURADA_MERCHANT_ID ?? '';
    const username = process.env.HEPSIBURADA_USERNAME ?? process.env.HEPSIBURADA_API_KEY ?? '';
    const password = process.env.HEPSIBURADA_PASSWORD ?? process.env.HEPSIBURADA_API_SECRET ?? '';
    if (!merchantId || !username || !password) {
      this.logger.warn('Hepsiburada credentials bulunamadi, sync atlanıyor.');
      return { processed: 0, newOrders: 0, stockDeductions: 0 };
    }

    const apiBase = (process.env.HEPSIBURADA_API_URL ?? 'https://oms-external.hepsiburada.com').replace(/\/+$/, '');
    const auth = Buffer.from(`${username}:${password}`).toString('base64');
    const headers = { Accept: 'application/json', Authorization: `Basic ${auth}`, 'User-Agent': 'ErhanFlowersERP-HB' };
    const lookback = Date.now() - this.lookbackDays * 24 * 60 * 60 * 1000;

    const allOrders: Array<Record<string, unknown>> = [];
    let offset = 0;
    let hbApiSucceeded = false;
    while (offset < 500) {
      // /openorders: sadece aktif (henüz kargoya verilmemiş) siparişler
      // /orders tüm siparişleri döndürür — bu yüzden markMissingAsDelivered çalışmaz
      const url = new URL(`/orders/merchantid/${encodeURIComponent(merchantId)}/openorders`, apiBase);
      url.searchParams.set('offset', String(offset));
      url.searchParams.set('limit', '50');
      const res = await fetch(url.toString(), { method: 'GET', headers });
      if (!res.ok) { this.logger.warn(`Hepsiburada openorders API hatasi: HTTP ${res.status}`); break; }
      hbApiSucceeded = true; // API yanıt verdi (0 sipariş bile olsa bu geçerli sonuç)
      const data = await res.json() as { data?: Array<Record<string, unknown>>; items?: Array<Record<string, unknown>> };
      const items = data.data ?? data.items ?? [];
      if (!Array.isArray(items) || items.length === 0) break;
      allOrders.push(...items);
      if (items.length < 50) break;
      offset += 50;
    }

    this.logger.log(`Hepsiburada'dan ${allOrders.length} siparis cekildi.`);
    let newOrders = 0; let stockDeductions = 0;

    for (const order of allOrders) {
      const externalOrderId = String(order.id ?? order.orderNumber ?? '');
      if (!externalOrderId) continue;
      const rawDate = order.orderDate ?? order.createdAt;
      const orderDate = rawDate ? new Date(String(rawDate)) : null;
      if (orderDate && orderDate.getTime() < lookback) continue;

      const existing = await this.prisma.marketplaceOrder.findUnique({
        where: { platform_externalOrderId: { platform: 'HEPSIBURADA', externalOrderId } },
      });
      if (existing) {
        const newStatus = String(order.status ?? '');
        if (newStatus && existing.status !== newStatus) {
          await this.prisma.marketplaceOrder.update({ where: { id: existing.id }, data: { status: newStatus } });
        }
        // retail_sales içinde de aynı external_order_id ile kayıt varsa status'unu güncelle
        const isDelivered = ['Delivered', 'DELIVERED', 'delivered', 'Shipped', 'SHIPPED'].includes(newStatus);
        const isCancelled = ['Cancelled', 'CANCELLED', 'Returned', 'RETURNED'].includes(newStatus);
        if (isDelivered || isCancelled) {
          await this.prisma.$executeRaw`
            UPDATE retail_sales
            SET status = ${isDelivered ? 'DELIVERED' : 'CANCELLED'}::"RetailSaleStatus", updated_at = NOW()
            WHERE channel = 'HEPSIBURADA'::"RetailSaleChannel"
              AND external_order_id = ${externalOrderId}
              AND status NOT IN ('DELIVERED'::"RetailSaleStatus", 'CANCELLED'::"RetailSaleStatus", 'COMPLETED'::"RetailSaleStatus")
          `;
        }
        continue;
      }

      const lines = Array.isArray(order.lines) ? order.lines as Array<Record<string, unknown>>
        : Array.isArray(order.orderlines) ? order.orderlines as Array<Record<string, unknown>> : [];

      const hbNewStatus = String(order.status ?? 'Created');
      const savedOrder = await this.prisma.marketplaceOrder.create({
        data: {
          platform: 'HEPSIBURADA',
          externalOrderId,
          orderNumber: String(order.orderNumber ?? externalOrderId),
          status: hbNewStatus,
          customerName: String((order.shippingAddress as Record<string,unknown>)?.fullName ?? order.buyerName ?? ''),
          totalAmount: Number(order.totalPrice ?? order.amount ?? 0),
          cargoAmount: Number(order.cargoPrice ?? order.shippingAmount ?? 0),
          currency: 'TRY',
          orderDate,
          rawPayload: order as object,
        },
      });
      newOrders++;

      // retail_sales içinde aynı external_order_id ile kayıt varsa status'unu da güncelle
      const isDeliveredNew = ['Delivered', 'DELIVERED', 'delivered', 'Shipped', 'SHIPPED'].includes(hbNewStatus);
      const isCancelledNew = ['Cancelled', 'CANCELLED', 'Returned', 'RETURNED'].includes(hbNewStatus);
      if (isDeliveredNew || isCancelledNew) {
        await this.prisma.$executeRaw`
          UPDATE retail_sales
          SET status = ${isDeliveredNew ? 'DELIVERED' : 'CANCELLED'}::"RetailSaleStatus", updated_at = NOW()
          WHERE channel = 'HEPSIBURADA'::"RetailSaleChannel"
            AND external_order_id = ${externalOrderId}
            AND status NOT IN ('DELIVERED'::"RetailSaleStatus", 'CANCELLED'::"RetailSaleStatus", 'COMPLETED'::"RetailSaleStatus")
        `;
      }

      for (const line of lines) {
        const sku = line.merchantSku ? String(line.merchantSku) : null;
        const barcode = line.barcode ? String(line.barcode) : null;
        const qty = Number(line.quantity ?? 1);
        const unitPrice = Number(line.price ?? line.salePrice ?? 0);

        let stockCard: { id: number; stockQuantity: unknown; unit: string; imagePath: string | null } | null = null;
        if (barcode) stockCard = await this.prisma.stockCard.findFirst({ where: { barcode, status: 'ACTIVE' }, select: { id: true, stockQuantity: true, unit: true, imagePath: true } });
        if (!stockCard && sku) stockCard = await this.prisma.stockCard.findFirst({ where: { sku, status: 'ACTIVE' }, select: { id: true, stockQuantity: true, unit: true, imagePath: true } });
        if (!stockCard && sku) {
          const mapping = await this.prisma.$queryRaw<Array<{ stock_card_id: number }>>`SELECT stock_card_id FROM marketplace_sku_mappings WHERE platform = 'HEPSIBURADA' AND external_sku = ${sku} LIMIT 1`;
          if (mapping.length > 0) stockCard = await this.prisma.stockCard.findFirst({ where: { id: mapping[0].stock_card_id, status: 'ACTIVE' }, select: { id: true, stockQuantity: true, unit: true, imagePath: true } });
        }

        const hbImageUrl = (line as Record<string, unknown>).imageUrl ? String((line as Record<string, unknown>).imageUrl) :
          ((line as Record<string, unknown>).productImageUrl ? String((line as Record<string, unknown>).productImageUrl) :
          ((line as Record<string, unknown>).productImage ? String((line as Record<string, unknown>).productImage) :
          (stockCard?.imagePath ?? null)));

        await this.prisma.marketplaceOrderItem.create({
          data: { orderId: savedOrder.id, productName: String(line.productName ?? line.name ?? 'Bilinmeyen Urun'), sku, barcode, quantity: qty, unitPrice, totalPrice: qty * unitPrice, stockCardId: stockCard?.id ?? null, productImageUrl: hbImageUrl },
        });

        if (stockCard) {
          const prev = Number(stockCard.stockQuantity);
          const deduct = qty;
          const next = prev - deduct;
          const eventKey = `HB_ORDER_${savedOrder.id}_SC_${stockCard.id}`;
          const exists = await this.prisma.stockMovement.findUnique({ where: { eventKey } });
          if (!exists) {
            await this.prisma.$transaction([
              this.prisma.stockCard.update({ where: { id: stockCard.id }, data: { stockQuantity: next, lastMovementAt: new Date() } }),
              this.prisma.stockMovement.create({ data: { stockCardId: stockCard.id, type: 'OUT', quantity: -deduct, unit: stockCard.unit, previousStock: prev, nextStock: next, note: `Hepsiburada siparis: ${savedOrder.orderNumber}`, referenceType: 'MARKETPLACE_ORDER', referenceId: String(savedOrder.id), eventKey } }),
            ]);
            stockDeductions++;
          }
        }
        // Deduct recipe components from stock
        await this.deductRecipeStock(barcode, sku, qty, savedOrder.id, `HB_ORDER_${savedOrder.id}`, `Hepsiburada siparis: ${savedOrder.orderNumber}`);
      }
      await this.prisma.marketplaceOrder.update({ where: { id: savedOrder.id }, data: { stockDeducted: true } });
    }

    await this.prisma.integrationConnection.upsert({
      where: { platform: 'HEPSIBURADA' },
      update: { lastSyncAt: new Date() },
      create: { platform: 'HEPSIBURADA', displayName: 'Hepsiburada', status: 'CONNECTED', lastSyncAt: new Date() },
    });

    // HB satır listesi: hem satır id'si hem sipariş no "listede var" sayılır (ERP kaydı sipariş no ile tutulur).
    // Paketlenmiş (etiketi yazdırılmış, kargoya verilmemiş) siparişler de açık sayılır; paket listesi alınamazsa temizlik atlanır.
    const hbPackaged = hbApiSucceeded ? await fetchHbPackagedIds(apiBase, merchantId, headers) : null;
    if (hbPackaged === null) hbApiSucceeded = false;
    const fetchedHbIds = Array.from(new Set([
      ...allOrders.flatMap((o) => [o.id, o.orderNumber, o.packageNumber].map((v) => String(v ?? '')).filter(Boolean)),
      ...(hbPackaged ?? []),
    ]));
    await this.markMissingAsDelivered('HEPSIBURADA', fetchedHbIds, hbApiSucceeded);

    // Doğrudan temizleme: external_order_id NULL olan veya API'de görünmeyen 2+ günlük HB siparişleri → DELIVERED
    // markMissingAsDelivered'daki IS NOT NULL filtresi bunları atladığı için ek güvence
    if (hbApiSucceeded) {
      const cleaned = await this.prisma.$executeRaw`
        UPDATE retail_sales
        SET status = 'OUT_FOR_DELIVERY'::"RetailSaleStatus", updated_at = NOW()
        WHERE channel = 'HEPSIBURADA'::"RetailSaleChannel"
          AND status IN ('CONFIRMED'::"RetailSaleStatus", 'PREPARING'::"RetailSaleStatus", 'IN_PRODUCTION'::"RetailSaleStatus", 'READY'::"RetailSaleStatus")
          AND created_at < NOW() - INTERVAL '2 days'
          AND (
            external_order_id IS NULL
            OR external_order_id NOT IN (${fetchedHbIds.length > 0 ? Prisma.join(fetchedHbIds) : Prisma.sql`NULL`})
          )
      `;
      if (cleaned > 0) this.logger.log(`[HEPSIBURADA] ${cleaned} eski siparis DELIVERED yapildi (dogrudan temizleme).`);
    }

    this.logger.log(`Hepsiburada sync tamamlandi: ${newOrders} yeni siparis, ${stockDeductions} stok dusumu.`);
    return { processed: allOrders.length, newOrders, stockDeductions };
  }

  // store: ERHAN = FLORA_ önekli siparişlere dokunmaz; FLORA = sadece FLORA_ önekli marketplace_orders
  // (fetchedIds ham platform id'leridir; FLORA'da önek burada eklenir)
  /**
   * Platformdan gelen siparişin ERP'de kayıtlı olabileceği tüm kimlikleri (paket no, sipariş no, id…).
   * "Listede yok → kargoya verilmiş" kararı tek bir alanla verilirse, ERP başka alanla kaydettiğinde
   * açık sipariş yanlışlıkla ekrandan düşer.
   */
  private candidateIds(rows: Array<Record<string, unknown>>): string[] {
    const keys = ['id', 'shipmentPackageId', 'packageNumber', 'packageId', 'orderNumber', 'orderNo', 'orderId', 'orderCode'];
    const out = new Set<string>();
    for (const r of rows) {
      for (const k of keys) {
        const v = r?.[k];
        if (v !== undefined && v !== null && String(v).trim()) out.add(String(v).trim());
      }
    }
    return Array.from(out);
  }

  private async markMissingAsDelivered(platform: string, fetchedIds: string[], forceCleanup = false, store: 'ERHAN' | 'FLORA' = 'ERHAN'): Promise<void> {
    // fetchedIds boşsa ve API başarılı değilse temizleme yapma (API hatası olabilir)
    if (fetchedIds.length === 0 && !forceCleanup) return;
    if (store === 'FLORA') {
      const floraIds = new Set(fetchedIds.map((id) => `FLORA_${id}`));
      const stale = await this.prisma.$queryRaw<Array<{ id: number; external_order_id: string }>>`
        SELECT id, external_order_id FROM marketplace_orders
        WHERE platform = ${platform}
          AND external_order_id LIKE 'FLORA\\_%'
          AND status NOT IN ('Delivered', 'DELIVERED', 'Cancelled', 'CANCELLED', 'Returned', 'RETURNED')
          AND created_at < NOW() - INTERVAL '2 days'
      `;
      for (const order of stale) {
        if (floraIds.has(order.external_order_id)) continue;
        await this.prisma.$executeRaw`UPDATE marketplace_orders SET status = 'Delivered', updated_at = NOW() WHERE id = ${order.id}`;
      }
      return;
    }
    // retail_sales: OUT_FOR_DELIVERY → DELIVERED
    const transitSales = await this.prisma.$queryRaw<Array<{ id: number; external_order_id: string }>>`
      SELECT id, external_order_id FROM retail_sales
      WHERE channel = ${platform}::"RetailSaleChannel"
        AND status = 'OUT_FOR_DELIVERY'::"RetailSaleStatus"
        AND external_order_id IS NOT NULL
        -- Kargoya verilen sipariş en az 3 gün "Kargoda" görünür (platform daha önce teslim derse o kapatır)
        AND updated_at < NOW() - INTERVAL '3 days'
    `;
    for (const sale of transitSales) {
      if (!fetchedIds.includes(sale.external_order_id)) {
        await this.prisma.$executeRaw`
          UPDATE retail_sales SET status = 'DELIVERED'::"RetailSaleStatus", updated_at = NOW() WHERE id = ${sale.id}
        `;
        this.logger.log(`[${platform}] Siparis #${sale.id} (${sale.external_order_id}) API'de gorünmuyor → DELIVERED olarak isaratlendi.`);
      }
    }
    // retail_sales: CONFIRMED / PREPARING → API'de görünmüyorsa DELIVERED say (kargoya verildi demek)
    // Trendyol için de aynı mantık geçerli; eski CANCELLED mantığı siparişleri yanlış kapatıyordu
    const staleSales = await this.prisma.$queryRaw<Array<{ id: number; external_order_id: string }>>`
      SELECT id, external_order_id FROM retail_sales
      WHERE channel = ${platform}::"RetailSaleChannel"
        AND status IN ('CONFIRMED'::"RetailSaleStatus", 'PREPARING'::"RetailSaleStatus", 'IN_PRODUCTION'::"RetailSaleStatus", 'READY'::"RetailSaleStatus")
        AND external_order_id IS NOT NULL
        AND created_at < NOW() - INTERVAL '1 days'
    `;
    for (const sale of staleSales) {
      if (!fetchedIds.includes(sale.external_order_id)) {
        await this.prisma.$executeRaw`
          UPDATE retail_sales SET status = 'OUT_FOR_DELIVERY'::"RetailSaleStatus", updated_at = NOW() WHERE id = ${sale.id}
        `;
        this.logger.log(`[${platform}] Siparis #${sale.id} (${sale.external_order_id}) API'de yok → kargoda (OUT_FOR_DELIVERY) yapildi.`);
      }
    }
    // marketplace_orders: 2 günden eski ve API'de görünmeyenleri DELIVERED yap
    const staleOrders = await this.prisma.$queryRaw<Array<{ id: number; external_order_id: string }>>`
      SELECT id, external_order_id FROM marketplace_orders
      WHERE platform = ${platform}
        AND status NOT IN ('Delivered', 'DELIVERED', 'Cancelled', 'CANCELLED', 'Returned', 'RETURNED')
        AND external_order_id IS NOT NULL
        AND external_order_id NOT LIKE 'FLORA\\_%'
        AND created_at < NOW() - INTERVAL '2 days'
    `;
    for (const order of staleOrders) {
      if (!fetchedIds.includes(order.external_order_id)) {
        await this.prisma.$executeRaw`
          UPDATE marketplace_orders SET status = 'Delivered', updated_at = NOW() WHERE id = ${order.id}
        `;
        this.logger.log(`[${platform}] Marketplace siparis #${order.id} (${order.external_order_id}) API'de yok → Delivered olarak isaratlendi.`);
      }
    }
  }

  async listSkuComponents(platform: string, sku: string) {
    return this.prisma.$queryRaw<Array<{ id: number; stock_card_id: number; quantity: number; sku: string; name: string; unit: string }>>`
      SELECT c.id, c.stock_card_id, c.quantity, sc.sku, sc.name, sc.unit
      FROM marketplace_sku_components c
      JOIN stock_cards sc ON sc.id = c.stock_card_id
      WHERE c.platform = ${platform} AND c.external_sku = ${sku}
      ORDER BY c.id
    `;
  }

  async saveSkuComponent(body: { platform: string; externalSku: string; stockCardId: number; quantity: number }) {
    await this.prisma.$executeRaw`
      INSERT INTO marketplace_sku_components (platform, external_sku, stock_card_id, quantity)
      VALUES (${body.platform}, ${body.externalSku}, ${body.stockCardId}, ${body.quantity})
      ON CONFLICT (platform, external_sku, stock_card_id) DO UPDATE SET quantity = ${body.quantity}
    `;
    return { ok: true };
  }

  async deleteSkuComponent(body: { platform: string; externalSku: string; stockCardId: number }) {
    await this.prisma.$executeRaw`
      DELETE FROM marketplace_sku_components
      WHERE platform = ${body.platform} AND external_sku = ${body.externalSku} AND stock_card_id = ${body.stockCardId}
    `;
    return { ok: true };
  }

  async getAllMappingsWithComponents(platform: string) {
    const unmatched = await this.getUnmatchedSkus(platform);
    const mappings = await this.listSkuMappings(platform);
    const components = await this.prisma.$queryRaw<Array<{ external_sku: string; stock_card_id: number; quantity: number; sku: string; name: string; unit: string }>>`
      SELECT c.external_sku, c.stock_card_id, c.quantity, sc.sku, sc.name, sc.unit
      FROM marketplace_sku_components c
      JOIN stock_cards sc ON sc.id = c.stock_card_id
      WHERE c.platform = ${platform}
      ORDER BY c.external_sku, c.id
    `;
    // Group components by sku
    const componentMap: Record<string, typeof components> = {};
    for (const c of components) {
      if (!componentMap[c.external_sku]) componentMap[c.external_sku] = [];
      componentMap[c.external_sku].push(c);
    }
    // All SKUs that appear in orders
    const allSkus = await this.prisma.$queryRaw<Array<{ sku: string; barcode: string | null; orderCount: bigint }>>`
      SELECT moi.sku, moi.barcode, COUNT(*) as orderCount
      FROM marketplace_order_items moi
      JOIN marketplace_orders mo ON mo.id = moi.order_id
      WHERE mo.platform = ${platform} AND moi.sku IS NOT NULL
      GROUP BY moi.sku, moi.barcode ORDER BY orderCount DESC
    `;
    return allSkus.map(s => ({
      sku: s.sku,
      barcode: s.barcode,
      orderCount: Number(s.orderCount),
      components: componentMap[s.sku] ?? [],
      singleMapping: mappings.find(m => m.external_sku === s.sku) ?? null,
    }));
  }

  async applyRetroactiveMappings(): Promise<{ updated: number }> {
    // Update existing order items that were unmatched but now have a mapping
    const result = await this.prisma.$executeRaw`
      UPDATE marketplace_order_items moi
      SET stock_card_id = m.stock_card_id
      FROM marketplace_sku_mappings m
      JOIN marketplace_orders mo ON mo.id = moi.order_id
      WHERE mo.platform = m.platform
        AND moi.sku = m.external_sku
        AND moi.stock_card_id IS NULL
    `;
    return { updated: Number(result) };
  }

  async exportSkuMappingTemplate(platform: string): Promise<Buffer> {
    // Tüm eşleştirilmemiş ve eşleştirilmiş SKU'ları al
    const rows = await this.getAllMappingsWithComponents(platform);

    // ERP stok kartlarını al
    const stockCards = await this.prisma.stockCard.findMany({
      where: { status: 'ACTIVE' },
      select: { id: true, sku: true, name: true, unit: true, stockQuantity: true },
      orderBy: { name: 'asc' },
    });

    // Ana sayfa: SKU listesi
    const skuData = rows.map((row) => ({
      'Pazaryeri SKU': row.sku,
      'Barkod': row.barcode ?? '',
      'Sipariş Sayısı': row.orderCount,
      'Eşleşme Durumu': (row.components.length > 0 || row.singleMapping) ? 'Eşleştirildi' : 'Bekliyor',
      'Mevcut Eşleşme (Stok Kodu)': row.singleMapping?.sku ?? row.components.map((c) => c.sku).join(', '),
      'ERP Stok Kodu (Doldur)': '',
      'Adet (Doldur)': 1,
    }));

    // Referans sayfa: stok kartları listesi
    const scData = stockCards.map((sc) => ({
      'Stok Kodu': sc.sku,
      'Ürün Adı': sc.name,
      'Birim': sc.unit,
      'Stok': sc.stockQuantity,
    }));

    const wb = XLSX.utils.book_new();
    const ws1 = XLSX.utils.json_to_sheet(skuData);
    const ws2 = XLSX.utils.json_to_sheet(scData);
    XLSX.utils.book_append_sheet(wb, ws1, 'SKU Eşleştirme');
    XLSX.utils.book_append_sheet(wb, ws2, 'ERP Stok Kartları');

    // Sütun genişlikleri
    ws1['!cols'] = [{ wch: 30 }, { wch: 20 }, { wch: 12 }, { wch: 16 }, { wch: 30 }, { wch: 25 }, { wch: 10 }];
    ws2['!cols'] = [{ wch: 20 }, { wch: 40 }, { wch: 10 }, { wch: 10 }];

    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    return buf;
  }

  async importSkuMappingExcel(platform: string, file: Express.Multer.File | undefined) {
    if (!file) return { ok: false, matched: 0, skipped: 0, errors: [] as string[], message: 'Dosya seçilmedi.' };

    const wb = XLSX.read(file.buffer, { type: 'buffer' });
    const ws = wb.Sheets['SKU Eşleştirme'];
    if (!ws) return { ok: false, matched: 0, skipped: 0, errors: [] as string[], message: '"SKU Eşleştirme" sayfası bulunamadı.' };

    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws);

    let matched = 0;
    let skipped = 0;
    const errors: string[] = [];

    for (const row of rows) {
      const externalSku = String(row['Pazaryeri SKU'] ?? '').trim();
      const erpSku = String(row['ERP Stok Kodu (Doldur)'] ?? '').trim();
      const qty = Number(row['Adet (Doldur)'] ?? 1) || 1;

      if (!externalSku || !erpSku) { skipped++; continue; }

      const stockCard = await this.prisma.stockCard.findFirst({ where: { sku: erpSku } });
      if (!stockCard) {
        errors.push(`${externalSku}: "${erpSku}" stok kodu bulunamadı`);
        skipped++;
        continue;
      }

      // Upsert: varsa güncelle, yoksa ekle
      await this.prisma.$executeRaw`
        INSERT INTO marketplace_sku_components (platform, external_sku, stock_card_id, quantity, created_at, updated_at)
        VALUES (${platform}, ${externalSku}, ${stockCard.id}, ${qty}, NOW(), NOW())
        ON CONFLICT (platform, external_sku, stock_card_id) DO UPDATE SET quantity = ${qty}, updated_at = NOW()
      `;
      matched++;
    }

    return {
      ok: true,
      matched,
      skipped,
      errors,
      message: `${matched} SKU eşleştirildi, ${skipped} satır atlandı${errors.length ? `, ${errors.length} hata` : ''}.`,
    };
  }

  private async deductRecipeStock(barcode: string | null, sku: string | null, orderQty: number, orderId: number, orderPrefix: string, note: string): Promise<void> {
    // 1) Yeni ProductRecipe sisteminden reçete satırlarını bul (barcode veya modelCode üzerinden Product eşleştir)
    let newRecipeLines: Array<{ stockCardId: number; quantity: unknown; stockCard: { name: string; unit: string } }> = [];
    if (barcode || sku) {
      const product = await this.prisma.product.findFirst({
        where: {
          OR: [
            ...(barcode ? [{ barcode }, { trendyolBarcode: barcode }] : []),
            ...(sku ? [{ modelCode: sku }] : []),
          ],
        },
        select: {
          recipe: {
            select: {
              items: {
                select: { stockCardId: true, quantity: true, stockCard: { select: { name: true, unit: true } } },
              },
            },
          },
        },
      });
      if (product?.recipe?.items?.length) {
        newRecipeLines = product.recipe.items.filter((i) => i.stockCardId);
      }
    }

    // 2) Eski productCostDraft sisteminden de al (geriye dönük uyumluluk)
    let variant = barcode
      ? await this.prisma.trendyolProductVariant.findFirst({ where: { barcode }, select: { id: true } })
      : null;
    if (!variant && sku) {
      variant = await this.prisma.trendyolProductVariant.findFirst({ where: { OR: [{ proposedModelCode: sku }, { currentModelCode: sku }] }, select: { id: true } });
    }

    let legacyLines: Array<{ stockCardId: number; quantity: unknown; name: string }> = [];
    if (variant) {
      const draft = await this.prisma.productCostDraft.findUnique({
        where: { variantId: variant.id },
        select: {
          items: { select: { stockCardId: true, quantity: true, name: true } },
          pots: { select: { stockCardId: true, quantity: true, name: true } },
        },
      });
      if (draft) {
        legacyLines = [
          ...draft.items.filter((i) => i.stockCardId),
          ...draft.pots.filter((p) => p.stockCardId),
        ] as Array<{ stockCardId: number; quantity: unknown; name: string }>;
      }
    }

    // Yeni reçete varsa onu kullan, yoksa eskiye bak
    const useNew = newRecipeLines.length > 0;
    const allLines: Array<{ stockCardId: number; quantity: unknown; lineName: string }> = useNew
      ? newRecipeLines.map((l) => ({ stockCardId: l.stockCardId, quantity: l.quantity, lineName: l.stockCard.name }))
      : legacyLines.map((l) => ({ stockCardId: l.stockCardId, quantity: l.quantity, lineName: l.name }));

    for (const line of allLines) {
      const deductQty = Number(line.quantity) * orderQty;
      if (deductQty <= 0) continue;
      const card = await this.prisma.stockCard.findUnique({
        where: { id: line.stockCardId },
        select: { id: true, stockQuantity: true, unit: true },
      });
      if (!card) continue;
      const eventKey = `${orderPrefix}_RECIPE_SC_${card.id}`;
      const exists = await this.prisma.stockMovement.findUnique({ where: { eventKey } });
      if (exists) continue;
      const prev = Number(card.stockQuantity);
      const next = prev - deductQty;
      await this.prisma.$transaction([
        this.prisma.stockCard.update({ where: { id: card.id }, data: { stockQuantity: next, lastMovementAt: new Date() } }),
        this.prisma.stockMovement.create({
          data: {
            stockCardId: card.id,
            type: 'OUT',
            quantity: -deductQty,
            unit: card.unit,
            previousStock: prev,
            nextStock: next,
            note: `${note} - ${line.lineName}`,
            referenceType: 'MARKETPLACE_ORDER',
            referenceId: String(orderId),
            eventKey,
          },
        }),
      ]);
    }
  }

  private async deductProductStock(barcode: string, qty: number, orderPrefix: string, note: string): Promise<void> {
    const product = await this.prisma.product.findFirst({
      where: { barcode },
      select: { id: true, stockQuantity: true },
    });
    if (!product) return;
    const eventKey = `${orderPrefix}_PRODUCT_${product.id}`;
    const exists = await this.prisma.stockMovement.findUnique({ where: { eventKey } });
    if (exists) return;
    const prev = Number(product.stockQuantity);
    const next = Math.max(0, prev - qty);
    await this.prisma.$transaction([
      this.prisma.product.update({ where: { id: product.id }, data: { stockQuantity: next } }),
      this.prisma.stockMovement.create({
        data: {
          productId: product.id,
          type: 'OUT',
          quantity: -(prev - next),
          unit: 'ADET',
          previousStock: prev,
          nextStock: next,
          note,
          referenceType: 'MARKETPLACE_ORDER',
          referenceId: orderPrefix,
          eventKey,
        },
      }),
    ]);
  }

  private text(value: unknown): string {
    return String(value ?? '').trim();
  }

  private parseDate(value: unknown): Date | null {
    const text = this.text(value);
    if (!text) return null;
    const parsed = /^\d+$/.test(text) ? new Date(Number(text)) : new Date(text);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  private async loadFloraCredentials(platform: 'TRENDYOL' | 'N11' | 'HEPSIBURADA' | 'TRENDRUM'): Promise<Record<string, string> | null> {
    const rows = await this.prisma.$queryRaw<Array<{ credentialType: string; encryptedValue: string; externalAccountId: string | null }>>`
      SELECT cc.credential_type AS "credentialType", cc.encrypted_value AS "encryptedValue",
             ca.external_account_id AS "externalAccountId"
      FROM channel_credentials cc
      JOIN channel_accounts ca ON ca.id = cc.channel_account_id
      JOIN sales_channels sc ON sc.id = ca.sales_channel_id
      JOIN companies co ON co.id = ca.company_id
      WHERE sc.code = ${platform} AND ca.is_active = true AND cc.is_active = true AND co.code = 'FLORA'
      LIMIT 20
    `;
    if (!rows.length) return null;
    const creds: Record<string, string> = {};
    for (const row of rows) {
      try {
        const val = this.credentialVault.decrypt(row.encryptedValue);
        if (row.credentialType === 'API_KEY') creds.API_KEY = val;
        if (row.credentialType === 'API_SECRET') creds.API_SECRET = val;
        if (row.credentialType === 'SUPPLIER_ID') creds.SUPPLIER_ID = val;
        if (!creds[row.credentialType]) creds[row.credentialType] = val;
        // HB User-Agent (entegratör kullanıcı adı) 'OTHER' tipiyle saklanır
        if (row.credentialType === 'OTHER' && platform === 'HEPSIBURADA' && !creds.USER_AGENT) creds.USER_AGENT = val;
      } catch { /* skip */ }
    }
    if (!creds.SUPPLIER_ID && rows[0]?.externalAccountId) creds.SUPPLIER_ID = rows[0].externalAccountId;
    return creds;
  }

  async runFloraTrendyolSync(): Promise<{ processed: number; newOrders: number }> {
    const creds = await this.loadFloraCredentials('TRENDYOL');
    if (!creds || !creds.SUPPLIER_ID || !creds.API_KEY || !creds.API_SECRET) {
      this.logger.warn('FLORA Trendyol credentials bulunamadi, sync atlanıyor.');
      return { processed: 0, newOrders: 0 };
    }

    const apiBase = (process.env.TRENDYOL_API_URL ?? 'https://api.trendyol.com/sapigw').replace(/\/+$/, '');
    const now = Date.now();
    const startDate = now - this.lookbackDays * 24 * 60 * 60 * 1000;
    const auth = Buffer.from(`${creds.API_KEY}:${creds.API_SECRET}`).toString('base64');
    const headers = { Authorization: `Basic ${auth}`, 'User-Agent': `${creds.SUPPLIER_ID} - SelfIntegration`, Accept: 'application/json' };

    const allOrders: TrendyolOrder[] = [];
    let page = 0; let totalPages = 1;
    while (page < totalPages && page < 10) {
      const url = new URL(`${apiBase}/order/sellers/${creds.SUPPLIER_ID}/v2/orders`);
      url.searchParams.set('startDate', String(startDate));
      url.searchParams.set('endDate', String(now));
      url.searchParams.set('orderByField', 'PackageLastModifiedDate');
      url.searchParams.set('orderByDirection', 'DESC');
      url.searchParams.set('page', String(page));
      url.searchParams.set('size', '50');
      const response = await fetch(url.toString(), { method: 'GET', headers });
      if (!response.ok) { this.logger.warn(`FLORA Trendyol orders API hatasi: HTTP ${response.status}`); break; }
      const data = (await response.json()) as { content?: TrendyolOrder[]; totalPages?: number };
      if (page === 0) totalPages = Math.min(Number(data.totalPages ?? 1), 10);
      if (Array.isArray(data.content)) allOrders.push(...data.content);
      page++;
    }

    this.logger.log(`FLORA Trendyol'dan ${allOrders.length} siparis cekildi.`);
    let newOrders = 0;

    for (const order of allOrders) {
      const externalOrderId = this.text(order.shipmentPackageId ?? order.orderNumber ?? order.id);
      if (!externalOrderId) continue;
      const existing = await this.prisma.marketplaceOrder.findUnique({
        where: { platform_externalOrderId: { platform: 'TRENDYOL', externalOrderId: `FLORA_${externalOrderId}` } },
      });
      if (existing) {
        const newStatus = this.text(order.status);
        if (newStatus && existing.status !== newStatus) {
          await this.prisma.marketplaceOrder.update({ where: { id: existing.id }, data: { status: newStatus } });
        }
        continue;
      }

      const shipmentAddress = (order.shipmentAddress ?? {}) as Record<string, unknown>;
      const invoiceAddress = (order.invoiceAddress ?? {}) as Record<string, unknown>;
      const customerName = [shipmentAddress.firstName, shipmentAddress.lastName].filter(Boolean).join(' ') ||
        this.text(shipmentAddress.fullName) || this.text(invoiceAddress.fullName) || '';
      const floraOrderNumber = this.text(order.orderNumber ?? order.id);

      const savedFloraOrder = await this.prisma.marketplaceOrder.create({
        data: {
          platform: 'TRENDYOL',
          externalOrderId: `FLORA_${externalOrderId}`,
          orderNumber: floraOrderNumber,
          status: this.text(order.status) || 'CREATED',
          customerName: customerName || null,
          totalAmount: Number(order.totalPrice ?? order.grossAmount ?? 0),
          cargoAmount: Number(order.cargoPrice ?? order.shipmentPrice ?? 0),
          currency: 'TRY',
          orderDate: this.parseDate(order.orderDate ?? order.createdDate),
          cargoTrackingNumber: order.cargoTrackingNumber ? String(order.cargoTrackingNumber) : null,
          cargoProvider: order.cargoProviderName ? String(order.cargoProviderName) : null,
          rawPayload: { ...order as object, _company: 'FLORA' },
          stockDeducted: false,
        },
      });
      newOrders++;

      // Stok düşümü — aynı depo, ERHAN ile aynı stok kartları kullanılır
      const floraLines: TrendyolOrderLine[] = Array.isArray(order.lines) ? order.lines : [];
      for (const line of floraLines) {
        const barcode = line.barcode ? String(line.barcode) : null;
        const sku = line.merchantSku ? String(line.merchantSku) : null;
        const qty = Number(line.quantity ?? 1);
        const unitPrice = Number((line as Record<string, unknown>).price ?? (line as Record<string, unknown>).amount ?? 0);
        const floraLineImages = Array.isArray(line.images) ? line.images : [];
        const floraLineImageUrl = (floraLineImages[0] && typeof floraLineImages[0] === 'object' && 'url' in floraLineImages[0] ? String((floraLineImages[0] as { url?: string }).url ?? '') : '') ||
          (floraLineImages[0] && typeof floraLineImages[0] === 'string' ? floraLineImages[0] : '') ||
          (line.productImage ? String(line.productImage) : '') ||
          (line.imageUrl ? String(line.imageUrl) : '') || null;

        let stockCard: { id: number; stockQuantity: unknown; unit: string } | null = null;
        if (barcode) stockCard = await this.prisma.stockCard.findFirst({ where: { barcode, status: 'ACTIVE' }, select: { id: true, stockQuantity: true, unit: true } });
        if (!stockCard && sku) stockCard = await this.prisma.stockCard.findFirst({ where: { sku, status: 'ACTIVE' }, select: { id: true, stockQuantity: true, unit: true } });

        await this.prisma.marketplaceOrderItem.create({
          data: {
            orderId: savedFloraOrder.id,
            productName: String((line as Record<string, unknown>).productName ?? (line as Record<string, unknown>).name ?? 'Bilinmeyen Urun'),
            sku, barcode, quantity: qty, unitPrice, totalPrice: qty * unitPrice,
            stockCardId: stockCard?.id ?? null,
            productImageUrl: floraLineImageUrl,
          },
        }).catch(() => { /* item zaten varsa atla */ });

        const components = sku ? await this.prisma.$queryRaw<Array<{ stock_card_id: number; quantity: number }>>`
          SELECT stock_card_id, quantity FROM marketplace_sku_components
          WHERE platform = 'TRENDYOL' AND external_sku = ${sku}
        ` : [];

        if (components.length > 0) {
          for (const comp of components) {
            const compCard = await this.prisma.stockCard.findFirst({ where: { id: comp.stock_card_id }, select: { id: true, stockQuantity: true, unit: true } });
            if (!compCard) continue;
            const deductQty = Number(comp.quantity) * qty;
            const prev = Number(compCard.stockQuantity);
            const next = prev - deductQty;
            const eventKey = `FLORA_TRENDYOL_ORDER_${savedFloraOrder.id}_SC_${compCard.id}`;
            const exists = await this.prisma.stockMovement.findUnique({ where: { eventKey } });
            if (!exists) {
              await this.prisma.$transaction([
                this.prisma.stockCard.update({ where: { id: compCard.id }, data: { stockQuantity: next, lastMovementAt: new Date() } }),
                this.prisma.stockMovement.create({ data: { stockCardId: compCard.id, type: 'OUT', quantity: -deductQty, unit: compCard.unit, previousStock: prev, nextStock: next, note: `Flora Trendyol siparis: ${floraOrderNumber}`, referenceType: 'MARKETPLACE_ORDER', referenceId: String(savedFloraOrder.id), eventKey } }),
              ]);
            }
          }
        } else if (stockCard) {
          const prevStock = Number(stockCard.stockQuantity);
          const deductQty = qty;
          const nextStock = prevStock - deductQty;
          const eventKey = `FLORA_TRENDYOL_ORDER_${savedFloraOrder.id}_SC_${stockCard.id}`;
          const alreadyExists = await this.prisma.stockMovement.findUnique({ where: { eventKey } });
          if (!alreadyExists) {
            await this.prisma.$transaction([
              this.prisma.stockCard.update({ where: { id: stockCard.id }, data: { stockQuantity: nextStock, lastMovementAt: new Date() } }),
              this.prisma.stockMovement.create({ data: { stockCardId: stockCard.id, type: 'OUT', quantity: -deductQty, unit: stockCard.unit, previousStock: prevStock, nextStock, note: `Flora Trendyol siparis: ${floraOrderNumber}`, referenceType: 'MARKETPLACE_ORDER', referenceId: String(savedFloraOrder.id), eventKey } }),
            ]);
          }
        }

        await this.deductRecipeStock(barcode, sku, qty, savedFloraOrder.id, `FLORA_TRENDYOL_ORDER_${savedFloraOrder.id}`, `Flora Trendyol siparis: ${floraOrderNumber}`);
        if (barcode) await this.deductProductStock(barcode, qty, `FLORA_TRENDYOL_ORDER_${savedFloraOrder.id}`, `Flora Trendyol siparis: ${floraOrderNumber}`);
      }

      await this.prisma.marketplaceOrder.update({ where: { id: savedFloraOrder.id }, data: { stockDeducted: true } });
    }

    this.logger.log(`FLORA Trendyol sync tamamlandi: ${newOrders} yeni siparis.`);
    return { processed: allOrders.length, newOrders };
  }

  async runFloraN11Sync(): Promise<{ processed: number; newOrders: number }> {
    const creds = await this.loadFloraCredentials('N11');
    if (!creds || !creds.API_KEY || !creds.API_SECRET) {
      this.logger.warn('FLORA N11 credentials bulunamadi, sync atlanıyor.');
      return { processed: 0, newOrders: 0 };
    }

    const apiBase = (process.env.N11_API_URL ?? 'https://api.n11.com').replace(/\/+$/, '');
    const lookback = Date.now() - this.lookbackDays * 24 * 60 * 60 * 1000;
    const headers = { appkey: creds.API_KEY, appsecret: creds.API_SECRET, Accept: 'application/json', 'User-Agent': 'FloraERP-N11' };

    const allOrders: Array<Record<string, unknown>> = [];
    let page = 0;
    while (page < 10) {
      const url = new URL(`${apiBase}/rest/delivery/v1/shipmentPackages`);
      url.searchParams.set('page', String(page)); url.searchParams.set('size', '50');
      const res = await fetch(url.toString(), { method: 'GET', headers });
      if (!res.ok) { this.logger.warn(`FLORA N11 orders API hatasi: HTTP ${res.status}`); break; }
      const data = await res.json() as { content?: Array<Record<string, unknown>>; shipmentPackages?: Array<Record<string, unknown>>; totalCount?: number };
      const packages = data.content ?? data.shipmentPackages ?? [];
      if (!packages.length) break;
      allOrders.push(...packages);
      const total = data.totalCount ?? 0;
      if (total > 0 && allOrders.length >= total) break;
      page++;
    }

    this.logger.log(`FLORA N11'den ${allOrders.length} siparis cekildi.`);
    let newOrders = 0;

    for (const order of allOrders) {
      const externalOrderId = String(order.id ?? order.shipmentPackageId ?? '');
      if (!externalOrderId) continue;
      const rawDate = order.lastModifiedDate ?? order.orderDate;
      const orderDate = rawDate ? new Date(typeof rawDate === 'number' ? rawDate : String(rawDate)) : null;
      if (orderDate && orderDate.getTime() < lookback) continue;

      const existing = await this.prisma.marketplaceOrder.findUnique({
        where: { platform_externalOrderId: { platform: 'N11', externalOrderId: `FLORA_${externalOrderId}` } },
      });
      if (existing) {
        const newStatus = String(order.shipmentPackageStatus ?? order.status ?? '');
        if (newStatus && existing.status !== newStatus) {
          await this.prisma.marketplaceOrder.update({ where: { id: existing.id }, data: { status: newStatus } });
        }
        continue;
      }

      await this.prisma.marketplaceOrder.create({
        data: {
          platform: 'N11',
          externalOrderId: `FLORA_${externalOrderId}`,
          orderNumber: String(order.orderNumber ?? externalOrderId),
          status: String(order.shipmentPackageStatus ?? order.status ?? 'CREATED'),
          customerName: String(order.customerfullName ?? (order.billingAddress as Record<string,unknown>)?.fullName ?? ''),
          totalAmount: Number(order.totalAmount ?? order.amount ?? 0),
          cargoAmount: Number(order.cargoAmount ?? 0),
          currency: 'TRY',
          orderDate: orderDate,
          rawPayload: { ...order as object, _company: 'FLORA' },
          stockDeducted: true,
        },
      });
      newOrders++;
    }

    this.logger.log(`FLORA N11 sync tamamlandi: ${newOrders} yeni siparis.`);
    return { processed: allOrders.length, newOrders };
  }

  // ── Flora Yapay Çiçek: Hepsiburada siparişleri ─────────────────────────
  // Flora'nın kendi HB hesabı (Entegrasyon → Flora → Hepsiburada). Kayıt: marketplace_orders,
  // external_order_id = FLORA_<id> (Erhan siparişleriyle karışmaz). Erhan .env bilgisine DÜŞMEZ.
  async runFloraHepsiburadaSync(): Promise<{ processed: number; newOrders: number }> {
    const creds = await this.loadFloraCredentials('HEPSIBURADA');
    const merchantId = creds?.MERCHANT_ID || creds?.SUPPLIER_ID || '';
    const username = creds?.USERNAME || creds?.API_KEY || merchantId;
    const password = creds?.PASSWORD || creds?.API_SECRET || '';
    if (!creds || !merchantId || !password) return { processed: 0, newOrders: 0 };

    const apiBase = (process.env.HEPSIBURADA_API_URL ?? 'https://oms-external.hepsiburada.com').replace(/\/+$/, '');
    const auth = Buffer.from(`${username}:${password}`).toString('base64');
    const headers = { Accept: 'application/json', Authorization: `Basic ${auth}`, 'User-Agent': creds.USER_AGENT || process.env.HEPSIBURADA_USER_AGENT || 'erhanflowers_dev' };
    const lookback = Date.now() - this.lookbackDays * 24 * 60 * 60 * 1000;

    const allOrders: Array<Record<string, unknown>> = [];
    let offset = 0;
    let hbOk = false;
    while (offset < 500) {
      const url = new URL(`/orders/merchantid/${encodeURIComponent(merchantId)}/openorders`, apiBase);
      url.searchParams.set('offset', String(offset));
      url.searchParams.set('limit', '50');
      const res = await fetch(url.toString(), { method: 'GET', headers });
      if (!res.ok) { this.logger.warn(`FLORA Hepsiburada openorders API hatasi: HTTP ${res.status}`); break; }
      hbOk = true;
      const data = await res.json() as { data?: Array<Record<string, unknown>>; items?: Array<Record<string, unknown>> };
      const items = data.data ?? data.items ?? [];
      if (!Array.isArray(items) || items.length === 0) break;
      allOrders.push(...items);
      if (items.length < 50) break;
      offset += 50;
    }

    let newOrders = 0;
    for (const order of allOrders) {
      const id = String(order.id ?? order.orderNumber ?? '');
      if (!id) continue;
      const rawDate = order.orderDate ?? order.createdAt;
      const orderDate = rawDate ? new Date(String(rawDate)) : null;
      if (orderDate && orderDate.getTime() < lookback) continue;
      const externalOrderId = `FLORA_${id}`;
      const status = String(order.status ?? 'Created');

      const existing = await this.prisma.marketplaceOrder.findUnique({
        where: { platform_externalOrderId: { platform: 'HEPSIBURADA', externalOrderId } },
      });
      if (existing) {
        if (status && existing.status !== status) await this.prisma.marketplaceOrder.update({ where: { id: existing.id }, data: { status } });
        continue;
      }

      const lines = Array.isArray(order.lines) ? order.lines as Array<Record<string, unknown>>
        : Array.isArray(order.orderlines) ? order.orderlines as Array<Record<string, unknown>> : [];
      const saved = await this.prisma.marketplaceOrder.create({
        data: {
          platform: 'HEPSIBURADA',
          externalOrderId,
          orderNumber: String(order.orderNumber ?? id),
          status,
          customerName: String((order.shippingAddress as Record<string, unknown>)?.fullName ?? order.buyerName ?? ''),
          totalAmount: Number(order.totalPrice ?? order.amount ?? 0),
          cargoAmount: Number(order.cargoPrice ?? order.shippingAmount ?? 0),
          currency: 'TRY',
          orderDate,
          rawPayload: { ...order as object, _company: 'FLORA' },
          stockDeducted: true,
        },
      });
      newOrders++;
      for (const line of lines) {
        const qty = Number(line.quantity ?? 1);
        const unitPrice = Number(line.price ?? line.salePrice ?? 0);
        const barcode = line.barcode ? String(line.barcode) : null;
        await this.prisma.marketplaceOrderItem.create({
          data: {
            orderId: saved.id,
            productName: String(line.productName ?? line.name ?? 'Bilinmeyen Urun'),
            sku: line.merchantSku ? String(line.merchantSku) : null,
            barcode,
            quantity: qty,
            unitPrice,
            totalPrice: qty * unitPrice,
            productImageUrl: line.imageUrl ? String(line.imageUrl) : line.productImageUrl ? String(line.productImageUrl) : null,
          },
        });
        // Flora ürününün kendi stoğu (Erhan stok kartlarına dokunmaz)
        if (barcode) await this.deductFloraProductStock(barcode, qty, `FLORA_HB_ORDER_${saved.id}`, `Flora Hepsiburada siparis: ${saved.orderNumber}`);
      }
    }
    const floraPackaged = hbOk ? await fetchHbPackagedIds(apiBase, merchantId, headers) : null;
    if (hbOk && floraPackaged !== null) {
      const ids = Array.from(new Set([
        ...allOrders.flatMap((o) => [o.id, o.orderNumber, o.packageNumber].map((v) => String(v ?? '')).filter(Boolean)),
        ...floraPackaged,
      ]));
      await this.markMissingAsDelivered('HEPSIBURADA', ids, true, 'FLORA');
    }
    if (allOrders.length || newOrders) this.logger.log(`FLORA Hepsiburada: ${allOrders.length} siparis, ${newOrders} yeni.`);
    return { processed: allOrders.length, newOrders };
  }

  // ── Flora Yapay Çiçek: Trendrum siparişleri ────────────────────────────
  async runFloraTrendrumSync(): Promise<{ processed: number; newOrders: number }> {
    const creds = await this.loadFloraCredentials('TRENDRUM');
    if (!creds?.API_KEY || !creds?.API_SECRET) return { processed: 0, newOrders: 0 };

    const apiBase = (process.env.TRENDRUM_API_URL ?? 'https://api.trendruum.com/api/v1/integration').replace(/\/+$/, '');
    const auth = Buffer.from(`${creds.API_KEY}:${creds.API_SECRET}`).toString('base64');
    const headers = { Accept: 'application/json', Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' };
    const lookback = Date.now() - this.lookbackDays * 24 * 60 * 60 * 1000;

    const allOrders: Array<Record<string, unknown>> = [];
    let page = 0;
    while (page < 10) {
      const res = await fetch(`${apiBase}/orders?status=OPEN&page=${page}&size=50`, { headers }).catch(() => null);
      if (!res || !res.ok) break;
      const data = await res.json() as { content?: Array<Record<string, unknown>>; orders?: Array<Record<string, unknown>> };
      const items = data.content ?? data.orders ?? [];
      if (!Array.isArray(items) || items.length === 0) break;
      allOrders.push(...items);
      if (items.length < 50) break;
      page++;
    }

    let newOrders = 0;
    for (const order of allOrders) {
      const id = String(order.id ?? order.orderId ?? order.orderNumber ?? '');
      if (!id) continue;
      const rawDate = order.orderDate ?? order.createdAt;
      const orderDate = rawDate ? new Date(String(rawDate)) : null;
      if (orderDate && orderDate.getTime() < lookback) continue;
      const externalOrderId = `FLORA_${id}`;
      const status = String(order.status ?? 'NEW');
      const existing = await this.prisma.marketplaceOrder.findUnique({
        where: { platform_externalOrderId: { platform: 'TRENDRUM', externalOrderId } },
      });
      if (existing) {
        if (status && existing.status !== status) await this.prisma.marketplaceOrder.update({ where: { id: existing.id }, data: { status } });
        continue;
      }
      await this.prisma.marketplaceOrder.create({
        data: {
          platform: 'TRENDRUM',
          externalOrderId,
          orderNumber: String(order.orderNumber ?? id),
          status,
          customerName: String((order.shippingAddress as Record<string, unknown>)?.fullName ?? order.customerName ?? ''),
          totalAmount: Number(order.totalAmount ?? order.total ?? 0),
          cargoAmount: 0,
          currency: 'TRY',
          orderDate,
          rawPayload: { ...order as object, _company: 'FLORA' },
          stockDeducted: true,
        },
      });
      newOrders++;
    }
    await this.markMissingAsDelivered('TRENDRUM', this.candidateIds(allOrders), false, 'FLORA');
    if (allOrders.length || newOrders) this.logger.log(`FLORA Trendrum: ${allOrders.length} siparis, ${newOrders} yeni.`);
    return { processed: allOrders.length, newOrders };
  }

  // Flora siparişi sadece Flora mağazasının ürün stoğunu düşer
  private async deductFloraProductStock(barcode: string, qty: number, orderPrefix: string, note: string): Promise<void> {
    const product = await this.prisma.product.findFirst({ where: { barcode, storeCode: 'FLORA' }, select: { id: true } });
    if (!product) return;
    await this.deductProductStock(barcode, qty, orderPrefix, note);
  }

  async runTrendrumSync(): Promise<{ processed: number; newOrders: number }> {
    const apiKey = process.env.TRENDRUM_API_KEY ?? '';
    const apiSecret = process.env.TRENDRUM_API_SECRET ?? '';

    // DB'den de dene
    let resolvedKey = apiKey;
    let resolvedSecret = apiSecret;
    if (!resolvedKey || !resolvedSecret) {
      try {
        const rows = await this.prisma.$queryRaw<Array<{ credentialType: string; encryptedValue: string }>>`
          SELECT cc.credential_type AS "credentialType", cc.encrypted_value AS "encryptedValue"
          FROM channel_credentials cc
          JOIN channel_accounts ca ON cc.channel_account_id = ca.id
          JOIN sales_channels sc ON ca.sales_channel_id = sc.id
          JOIN companies co ON ca.company_id = co.id
          WHERE sc.code = 'TRENDRUM' AND co.code = 'ERHAN' AND ca.is_active = true AND cc.is_active = true
        `;
        const vals: Record<string, string> = {};
        for (const row of rows) {
          try { vals[row.credentialType] = this.credentialVault.decrypt(row.encryptedValue); } catch { /* skip */ }
        }
        resolvedKey = vals['API_KEY'] || resolvedKey;
        resolvedSecret = vals['API_SECRET'] || resolvedSecret;
      } catch { /* skip */ }
    }

    if (!resolvedKey || !resolvedSecret) {
      this.logger.warn('Trendrum credentials bulunamadi, sync atlanıyor.');
      return { processed: 0, newOrders: 0 };
    }

    const apiBase = (process.env.TRENDRUM_API_URL ?? 'https://api.trendruum.com/api/v1/integration').replace(/\/+$/, '');
    const auth = Buffer.from(`${resolvedKey}:${resolvedSecret}`).toString('base64');
    const headers = { Accept: 'application/json', Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' };
    const lookback = Date.now() - this.lookbackDays * 24 * 60 * 60 * 1000;

    const allOrders: Array<Record<string, unknown>> = [];
    let page = 0;
    while (page < 10) {
      const url = `${apiBase}/orders?status=OPEN&page=${page}&size=50`;
      const res = await fetch(url, { headers }).catch(() => null);
      if (!res || !res.ok) break;
      const data = await res.json() as { content?: Array<Record<string, unknown>>; orders?: Array<Record<string, unknown>> };
      const items = data.content ?? data.orders ?? [];
      if (!Array.isArray(items) || items.length === 0) break;
      allOrders.push(...items);
      if (items.length < 50) break;
      page++;
    }

    this.logger.log(`Trendrum'dan ${allOrders.length} siparis cekildi.`);
    let newOrders = 0;

    for (const order of allOrders) {
      const externalOrderId = String(order.id ?? order.orderId ?? order.orderNumber ?? '');
      if (!externalOrderId) continue;
      const rawDate = order.orderDate ?? order.createdAt;
      const orderDate = rawDate ? new Date(String(rawDate)) : null;
      if (orderDate && orderDate.getTime() < lookback) continue;

      const existing = await this.prisma.marketplaceOrder.findUnique({
        where: { platform_externalOrderId: { platform: 'TRENDRUM', externalOrderId } },
      });
      if (existing) {
        const newStatus = String(order.status ?? '');
        if (newStatus && existing.status !== newStatus) {
          await this.prisma.marketplaceOrder.update({ where: { id: existing.id }, data: { status: newStatus } });
        }
        continue;
      }

      await this.prisma.marketplaceOrder.create({
        data: {
          platform: 'TRENDRUM',
          externalOrderId,
          orderNumber: String(order.orderNumber ?? externalOrderId),
          status: String(order.status ?? 'NEW'),
          customerName: String((order.shippingAddress as Record<string,unknown>)?.fullName ?? order.customerName ?? ''),
          totalAmount: Number(order.totalAmount ?? order.total ?? 0),
          cargoAmount: 0,
          currency: 'TRY',
          orderDate,
          rawPayload: order as object,
        },
      });
      newOrders++;
    }

    await this.markMissingAsDelivered('TRENDRUM', this.candidateIds(allOrders));

    this.logger.log(`Trendrum sync tamamlandi: ${newOrders} yeni siparis.`);
    return { processed: allOrders.length, newOrders };
  }

  async runPazaramaSync(): Promise<{ processed: number; newOrders: number }> {
    const diag: Record<string, unknown> = { at: new Date().toISOString(), get: [] as string[], post: [] as string[] };
    this.pazaramaDiag = diag;
    // Bilgiler: önce Entegrasyon Merkezi (veritabanı), sonra .env — ikisi farklıysa ikisi de denenir
    const sources: Array<{ name: string; key: string; secret: string }> = [];
    try {
      const rows = await this.prisma.$queryRaw<Array<{ credentialType: string; encryptedValue: string }>>`
        SELECT cc.credential_type AS "credentialType", cc.encrypted_value AS "encryptedValue"
        FROM channel_credentials cc
        JOIN channel_accounts ca ON cc.channel_account_id = ca.id
        JOIN sales_channels sc ON ca.sales_channel_id = sc.id
        JOIN companies co ON ca.company_id = co.id
        WHERE sc.code = 'PAZARAMA' AND co.code = 'ERHAN' AND ca.is_active = true AND cc.is_active = true
      `;
      const vals: Record<string, string> = {};
      for (const row of rows) {
        try { vals[row.credentialType] = this.credentialVault.decrypt(row.encryptedValue).trim(); } catch { /* skip */ }
      }
      diag.dbFields = Object.keys(vals);
      const k = vals['API_KEY'] || vals['PAZARAMA_API_KEY'] || vals['CLIENT_ID'] || '';
      const sec = vals['API_SECRET'] || vals['PAZARAMA_API_SECRET'] || vals['CLIENT_SECRET'] || '';
      if (k && sec) sources.push({ name: 'Entegrasyon Merkezi', key: k, secret: sec });
    } catch (err) { diag.dbError = err instanceof Error ? err.message : String(err); }
    const envKey = (process.env.PAZARAMA_API_KEY ?? '').trim();
    const envSecret = (process.env.PAZARAMA_API_SECRET ?? '').trim();
    if (envKey && envSecret && !sources.some((x) => x.key === envKey && x.secret === envSecret)) {
      sources.push({ name: '.env', key: envKey, secret: envSecret });
    }

    if (!sources.length) {
      this.logger.warn('Pazarama credentials bulunamadi, sync atlanıyor.');
      diag.error = 'Pazarama API anahtarı/şifresi bulunamadı (Entegrasyon Merkezi → Pazarama: API_KEY + API_SECRET)';
      return { processed: 0, newOrders: 0 };
    }

    const PAZARAMA_AUTH_URL = 'https://isortagimgiris.pazarama.com/connect/token';
    const PAZARAMA_API = 'https://isortagimapi.pazarama.com';
    let token: string | null = null;
    const tokenTries: string[] = [];
    const mask = (v: string) => `${v.length} karakter, ${v.slice(0, 2)}…${v.slice(-2)}`;
    // Pazarama'nın resmi yöntemi Basic Auth; bazı hesaplarda bilgiler form gövdesinde istenebiliyor → ikisi de denenir
    const methods: Array<{ name: string; build: (k: string, sec: string) => { headers: Record<string, string>; body: string } }> = [
      {
        name: 'Basic',
        build: (k, sec) => ({
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${Buffer.from(`${k}:${sec}`).toString('base64')}` },
          body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'merchantgatewayapi.fullaccess' }).toString(),
        }),
      },
      {
        name: 'form',
        build: (k, sec) => ({
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'merchantgatewayapi.fullaccess', client_id: k, client_secret: sec }).toString(),
        }),
      },
    ];
    outer: for (const src of sources) {
      for (const m of methods) {
        const label = `${src.name} / ${m.name} (anahtar ${mask(src.key)}, şifre ${mask(src.secret)})`;
        try {
          const req = m.build(src.key, src.secret);
          const tokenRes = await fetch(PAZARAMA_AUTH_URL, { method: 'POST', headers: { Accept: 'application/json', ...req.headers }, body: req.body, signal: AbortSignal.timeout(15000) });
          const text = await tokenRes.text().catch(() => '');
          if (tokenRes.ok) {
            let tokenData: Record<string, unknown> = {};
            try { tokenData = JSON.parse(text) as Record<string, unknown>; } catch { /* boş */ }
            const inner = (tokenData?.data ?? tokenData) as Record<string, unknown>;
            token = String(inner?.accessToken ?? inner?.access_token ?? tokenData?.access_token ?? tokenData?.token ?? '') || null;
            tokenTries.push(`${label}: HTTP 200${token ? ', giriş başarılı' : `, cevapta token yok: ${text.slice(0, 200)}`}`);
          } else {
            tokenTries.push(`${label}: HTTP ${tokenRes.status} ${text.slice(0, 200)}`);
            this.logger.warn(`Pazarama token HTTP ${tokenRes.status}: ${text.slice(0, 200)}`);
          }
        } catch (err) {
          tokenTries.push(`${label}: bağlantı hatası ${err instanceof Error ? err.message : String(err)}`);
        }
        if (token) break outer;
      }
    }
    diag.token = tokenTries;

    if (!token) {
      this.logger.warn('Pazarama token alınamadı, sync atlanıyor.');
      diag.error = 'Pazarama giriş (token) alınamadı — ayrıntı "token" satırlarında';
      return { processed: 0, newOrders: 0 };
    }

    const headers = { Accept: 'application/json', Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    // Pazarama: fatura için 90 gün geri (30 gün, kasım siparişlerini dışarıda bırakıyordu)
    const lookback = Date.now() - 90 * 24 * 60 * 60 * 1000;

    const allOrders: Array<Record<string, unknown>> = [];
    // Tüm durumları çek: 1=Alındı, 2=Hazırlanıyor, 3=Kargoya Verildi, 4=Teslim Edildi, 5=İptal
    for (const statusCode of [1, 2, 3, 4, 5]) {
      let page = 0;
      while (page < 10) {
        const url = `${PAZARAMA_API}/order/getOrdersForApi?status=${statusCode}&pageSize=50&pageIndex=${page}`;
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) }).catch((e) => { (diag.get as string[]).push(`durum ${statusCode}: ${e instanceof Error ? e.message : e}`); return null; });
        if (!res) break;
        if (!res.ok) { (diag.get as string[]).push(`durum ${statusCode}: HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 150)}`); break; }
        const data = await res.json().catch(() => ({})) as { data?: { orderList?: Array<Record<string, unknown>> } | Array<Record<string, unknown>> };
        if (page === 0) (diag.get as string[]).push(`durum ${statusCode}: HTTP 200, ${Array.isArray(data.data) ? data.data.length : ((data.data as any)?.orderList?.length ?? 'liste yok: ' + JSON.stringify(data).slice(0, 120))}`);
        const items: Array<Record<string, unknown>> = Array.isArray(data.data)
          ? data.data
          : (data.data as any)?.orderList ?? [];
        if (!Array.isArray(items) || items.length === 0) break;
        allOrders.push(...items);
        if (items.length < 50) break;
        page++;
      }
    }

    // Pazarama sipariş listesi resmi olarak POST + tarih aralığı ile çalışır; GET boş/hatalı dönerse bu yol denenir
    if (allOrders.length === 0) {
      const fmt = (d: Date) => d.toISOString().slice(0, 10);
      let lastErr = '';
      for (let end = Date.now(); end > lookback; end -= 14 * 24 * 60 * 60 * 1000) {
        const start = Math.max(lookback, end - 14 * 24 * 60 * 60 * 1000);
        for (let pageNumber = 1; pageNumber <= 20; pageNumber++) {
          const res = await fetch(`${PAZARAMA_API}/order/getOrdersForApi`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ pageSize: 100, pageNumber, startDate: fmt(new Date(start)), endDate: fmt(new Date(end + 24 * 60 * 60 * 1000)) }),
            signal: AbortSignal.timeout(20000),
          }).catch((e) => { lastErr = e instanceof Error ? e.message : String(e); return null; });
          if (!res || !res.ok) {
            if (res) lastErr = `HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`;
            (diag.post as string[]).push(`${fmt(new Date(start))}: ${lastErr}`);
            break;
          }
          const data = await res.json().catch(() => ({})) as Record<string, unknown>;
          if (pageNumber === 1) (diag.post as string[]).push(`${fmt(new Date(start))}: HTTP 200, ${JSON.stringify(data).slice(0, 120)}`);
          const d = data.data as unknown;
          const items: Array<Record<string, unknown>> = Array.isArray(d) ? d as Array<Record<string, unknown>>
            : Array.isArray((d as any)?.orderList) ? (d as any).orderList
            : Array.isArray((d as any)?.items) ? (d as any).items : [];
          if (items.length === 0) break;
          allOrders.push(...items);
          if (items.length < 100) break;
        }
      }
      if (allOrders.length === 0 && lastErr) this.logger.warn(`Pazarama sipariş listesi alınamadı: ${lastErr}`);
    }

    this.logger.log(`Pazarama'dan ${allOrders.length} siparis cekildi.`);
    diag.fetched = allOrders.length;
    if (allOrders[0]) diag.sampleKeys = Object.keys(allOrders[0]).slice(0, 40);
    // Tutarlar sayı ya da { value } nesnesi olarak gelebilir
    const amt = (...vals: unknown[]): number => {
      for (const v of vals) {
        const x = v && typeof v === 'object' ? ((v as any).value ?? (v as any).amount) : v;
        const n = Number(typeof x === 'string' ? x.replace(',', '.') : x);
        if (x != null && x !== '' && Number.isFinite(n)) return n;
      }
      return 0;
    };
    let newOrders = 0;

    for (const order of allOrders) {
      const externalOrderId = String(order.orderId ?? order.id ?? order.orderNumber ?? order.orderCode ?? '');
      if (!externalOrderId) continue;
      const rawDate = order.orderDate ?? order.createdAt;
      const orderDate = rawDate ? new Date(String(rawDate)) : null;
      if (orderDate && orderDate.getTime() < lookback) continue;

      const existing = await this.prisma.marketplaceOrder.findUnique({
        where: { platform_externalOrderId: { platform: 'PAZARAMA', externalOrderId } },
        include: { items: { take: 1 } },
      });
      const pazaramaStatusMap: Record<string, string> = {
        '1': 'CONFIRMED', '2': 'PREPARING', '3': 'OUT_FOR_DELIVERY', '4': 'DELIVERED', '5': 'CANCELLED',
      };
      const rawStatusCode = String(order.orderStatus ?? order.status ?? '');
      const erpStatus = pazaramaStatusMap[rawStatusCode] ?? 'CONFIRMED';

      if (existing) {
        const needsRebuild = Number(existing.totalAmount) === 0 && existing.items.length === 0;
        if (!needsRebuild) {
          const fixedTotal = amt(order.orderAmount, order.totalAmount, order.totalPrice, order.total, order.netTotal);
          const data: Record<string, unknown> = {};
          if (erpStatus && existing.status !== erpStatus) data.status = erpStatus;
          // Eskiden tutarı 0 kaydedilen siparişler (tutar nesne olarak geliyordu) düzeltilir → fatura listesine düşer
          if (Number(existing.totalAmount) === 0 && fixedTotal > 0) { data.totalAmount = fixedTotal; data.rawPayload = order as object; }
          // Ham sipariş güncel tutulur (fatura tutarı/indirimler buradan okunur)
          if (!data.rawPayload && JSON.stringify(existing.rawPayload ?? null) !== JSON.stringify(order)) data.rawPayload = order as object;
          if (Object.keys(data).length) {
            await this.prisma.marketplaceOrder.update({ where: { id: existing.id }, data });
          }
          continue;
        }
        await this.prisma.marketplaceOrder.delete({ where: { id: existing.id } });
      }

      const shipAddr = (order.shippingAddress ?? order.deliveryAddress ?? order.address ?? {}) as Record<string, unknown>;
      const customerName = String(
        order.customerName ?? order.buyerName ??
        shipAddr.fullName ?? shipAddr.name ??
        [shipAddr.firstName, shipAddr.lastName].filter(Boolean).join(' ') ?? ''
      );

      const pazaramaLines = Array.isArray(order.items) ? order.items as Array<Record<string, unknown>>
        : Array.isArray(order.orderLines) ? order.orderLines as Array<Record<string, unknown>>
        : Array.isArray(order.lines) ? order.lines as Array<Record<string, unknown>>
        : Array.isArray(order.products) ? order.products as Array<Record<string, unknown>>
        : [];

      const savedPazaramaOrder = await this.prisma.marketplaceOrder.create({
        data: {
          platform: 'PAZARAMA',
          externalOrderId,
          orderNumber: String(order.orderNumber ?? order.orderCode ?? externalOrderId),
          status: erpStatus,
          customerName,
          totalAmount: amt(order.orderAmount, order.totalAmount, order.totalPrice, order.total, order.netTotal),
          cargoAmount: amt(order.shippingAmount, order.cargoAmount),
          currency: 'TRY',
          orderDate,
          rawPayload: order as object,
        },
      });
      newOrders++;

      for (const line of pazaramaLines) {
        const sku = line.sku ?? line.productCode ?? line.barcode ?? null;
        const barcode = line.barcode ?? line.productCode ?? null;
        const qty = Number(line.quantity ?? line.count ?? 1);
        const unitPrice = amt(line.salePrice, line.price, line.unitPrice, line.listPrice);

        let stockCard: { id: number; imagePath: string | null } | null = null;
        if (barcode) stockCard = await this.prisma.stockCard.findFirst({ where: { barcode: String(barcode), status: 'ACTIVE' }, select: { id: true, imagePath: true } });
        if (!stockCard && sku) stockCard = await this.prisma.stockCard.findFirst({ where: { sku: String(sku), status: 'ACTIVE' }, select: { id: true, imagePath: true } });

        await this.prisma.marketplaceOrderItem.create({
          data: {
            orderId: savedPazaramaOrder.id,
            productName: String(line.productName ?? line.name ?? line.title ?? (line.product as any)?.name ?? 'Bilinmeyen Ürün'),
            sku: sku ? String(sku) : null,
            barcode: barcode ? String(barcode) : null,
            quantity: qty,
            unitPrice,
            totalPrice: qty * unitPrice,
            stockCardId: stockCard?.id ?? null,
            productImageUrl: line.imageUrl ? String(line.imageUrl) : (line.image ? String(line.image) : (stockCard?.imagePath ?? null)),
          },
        });
      }
    }

    await this.markMissingAsDelivered('PAZARAMA', this.candidateIds(allOrders));

    this.logger.log(`Pazarama sync tamamlandi: ${newOrders} yeni siparis.`);
    return { processed: allOrders.length, newOrders };
  }

  async runIdefixSync(): Promise<{ processed: number; newOrders: number }> {
    let apiKey = process.env.IDEFIX_API_KEY ?? '';
    let apiSecret = process.env.IDEFIX_API_SECRET ?? '';
    let supplierId = process.env.IDEFIX_SUPPLIER_ID ?? '';

    if (!apiKey || !apiSecret || !supplierId) {
      try {
        const rows = await this.prisma.$queryRaw<Array<{ credentialType: string; encryptedValue: string }>>`
          SELECT cc.credential_type AS "credentialType", cc.encrypted_value AS "encryptedValue"
          FROM channel_credentials cc
          JOIN channel_accounts ca ON cc.channel_account_id = ca.id
          JOIN sales_channels sc ON ca.sales_channel_id = sc.id
          JOIN companies co ON ca.company_id = co.id
          WHERE sc.code = 'IDEFIX' AND co.code = 'ERHAN' AND ca.is_active = true AND cc.is_active = true
        `;
        const vals: Record<string, string> = {};
        for (const row of rows) {
          try { vals[row.credentialType] = this.credentialVault.decrypt(row.encryptedValue); } catch { /* skip */ }
        }
        apiKey = vals['API_KEY'] || apiKey;
        apiSecret = vals['API_SECRET'] || apiSecret;
        supplierId = vals['SUPPLIER_ID'] || supplierId;
      } catch { /* skip */ }
    }

    if (!apiKey || !apiSecret || !supplierId) {
      this.logger.warn('Idefix credentials bulunamadi, sync atlanıyor.');
      return { processed: 0, newOrders: 0 };
    }

    const omsBase = 'https://merchantapi.idefix.com/oms';
    const token = Buffer.from(`${apiKey}:${apiSecret}`).toString('base64');
    const headers = { 'X-API-KEY': token, Accept: 'application/json', 'Content-Type': 'application/json' };
    const lookback = Date.now() - this.lookbackDays * 24 * 60 * 60 * 1000;

    const allOrders: Array<Record<string, unknown>> = [];
    let pageIndex = 0;
    while (pageIndex < 10) {
      const url = `${omsBase}/${supplierId}/list-v2?pageSize=50&pageIndex=${pageIndex}`;
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) }).catch(() => null);
      if (!res || !res.ok) break;
      const data = await res.json() as { data?: Array<Record<string, unknown>>; items?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>;
      const items: Array<Record<string, unknown>> = Array.isArray(data) ? data : ((data as any)?.data ?? (data as any)?.items ?? []);
      if (!Array.isArray(items) || items.length === 0) break;
      allOrders.push(...items);
      if (items.length < 50) break;
      pageIndex++;
    }

    this.logger.log(`Idefix'ten ${allOrders.length} siparis cekildi.`);
    let newOrders = 0;

    for (const order of allOrders) {
      const externalOrderId = String(order.id ?? order.orderId ?? order.orderNumber ?? '');
      if (!externalOrderId) continue;
      const rawDate = order.orderDate ?? order.createdAt;
      const orderDate = rawDate ? new Date(String(rawDate)) : null;
      if (orderDate && orderDate.getTime() < lookback) continue;

      const existing = await this.prisma.marketplaceOrder.findUnique({
        where: { platform_externalOrderId: { platform: 'IDEFIX', externalOrderId } },
        include: { items: { take: 1 } },
      });
      if (existing) {
        const newStatus = String(order.status ?? '');
        const needsRebuild = Number(existing.totalAmount) === 0 && existing.items.length === 0;
        if (!needsRebuild) {
          if (newStatus && existing.status !== newStatus) {
            await this.prisma.marketplaceOrder.update({ where: { id: existing.id }, data: { status: newStatus } });
          }
          continue;
        }
        // Tutar 0 ve ürün yok → sil ve yeniden oluştur
        await this.prisma.marketplaceOrder.delete({ where: { id: existing.id } });
      }

      const shipAddr = (order.shippingAddress ?? order.deliveryAddress ?? {}) as Record<string, unknown>;
      const customerName = String(
        order.customerContactName ?? order.customerName ?? order.buyerName ??
        shipAddr.fullName ??
        [shipAddr.firstName, shipAddr.lastName].filter(Boolean).join(' ') ?? ''
      );

      const lines = Array.isArray(order.items) ? order.items as Array<Record<string, unknown>>
        : Array.isArray(order.lines) ? order.lines as Array<Record<string, unknown>>
        : Array.isArray(order.orderLines) ? order.orderLines as Array<Record<string, unknown>>
        : Array.isArray(order.orderItems) ? order.orderItems as Array<Record<string, unknown>>
        : [];

      // Idefix: indirim düşülmüş tutarı hesapla
      const idefixGross = Number(order.totalPrice ?? order.grandTotal ?? order.totalAmount ?? order.total ?? 0);
      const idefixDiscount = Number(order.discountAmount ?? order.platformDiscountAmount ?? order.promotionDiscountAmount ?? order.totalDiscountAmount ?? order.campaignDiscountAmount ?? 0);
      const idefixTotal = Number(order.discountedTotalPrice ?? (idefixGross > 0 && idefixDiscount > 0 ? idefixGross - idefixDiscount : idefixGross));

      const savedIdefixOrder = await this.prisma.marketplaceOrder.create({
        data: {
          platform: 'IDEFIX',
          externalOrderId,
          orderNumber: String(order.orderNumber ?? externalOrderId),
          status: String(order.status ?? 'New'),
          customerName,
          totalAmount: idefixTotal,
          cargoAmount: Number(order.shippingAmount ?? order.cargoAmount ?? 0),
          currency: 'TRY',
          orderDate,
          rawPayload: order as object,
        },
      });
      newOrders++;

      for (const line of lines) {
        const sku = line.merchantSku ?? line.stockCode ?? line.sku ?? line.productSellerCode ?? null;
        const barcode = line.barcode ?? null;
        const qty = Number(line.totalQuantity ?? line.quantity ?? 1);
        const unitPrice = Number(line.discountedPrice ?? line.unitPrice ?? line.price ?? line.salePrice ?? 0);

        let stockCard: { id: number; stockQuantity: unknown; unit: string; imagePath: string | null } | null = null;
        if (barcode) stockCard = await this.prisma.stockCard.findFirst({ where: { barcode: String(barcode), status: 'ACTIVE' }, select: { id: true, stockQuantity: true, unit: true, imagePath: true } });
        if (!stockCard && sku) stockCard = await this.prisma.stockCard.findFirst({ where: { sku: String(sku), status: 'ACTIVE' }, select: { id: true, stockQuantity: true, unit: true, imagePath: true } });

        await this.prisma.marketplaceOrderItem.create({
          data: {
            orderId: savedIdefixOrder.id,
            productName: String(line.productName ?? line.name ?? 'Bilinmeyen Ürün'),
            sku: sku ? String(sku) : null,
            barcode: barcode ? String(barcode) : null,
            quantity: qty,
            unitPrice,
            totalPrice: qty * unitPrice,
            stockCardId: stockCard?.id ?? null,
            productImageUrl: line.image ? String(line.image).replace('{size}', '200x200') : (line.imageUrl ? String(line.imageUrl) : (line.productImage ? String(line.productImage) : (stockCard?.imagePath ?? null))),
          },
        });
      }
    }

    await this.markMissingAsDelivered('IDEFIX', this.candidateIds(allOrders));

    this.logger.log(`Idefix sync tamamlandi: ${newOrders} yeni siparis.`);
    return { processed: allOrders.length, newOrders };
  }

  async getIdefixDebugRaw(): Promise<unknown> {
    return this.prisma.marketplaceOrder.findFirst({
      where: { platform: 'IDEFIX' },
      select: { externalOrderId: true, totalAmount: true, rawPayload: true },
    });
  }

  /** Pazarama siparişleri neden gelmiyor: senkronu çalıştırır, adımları + veritabanındaki durumu döndürür */
  async diagnosePazarama(): Promise<Record<string, unknown>> {
    let result: unknown = null;
    try { result = await this.runPazaramaSync(); } catch (err) { this.pazaramaDiag.error = err instanceof Error ? err.message : String(err); }
    const since = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    const [total, zeroAmount, noDate, recent, byStatus] = await Promise.all([
      this.prisma.marketplaceOrder.count({ where: { platform: 'PAZARAMA' } }),
      this.prisma.marketplaceOrder.count({ where: { platform: 'PAZARAMA', totalAmount: { lte: 0 } } }),
      this.prisma.marketplaceOrder.count({ where: { platform: 'PAZARAMA', orderDate: null } }),
      this.prisma.marketplaceOrder.count({ where: { platform: 'PAZARAMA', OR: [{ orderDate: { gte: since } }, { orderDate: null, createdAt: { gte: since } }] } }),
      this.prisma.marketplaceOrder.groupBy({ by: ['status'], where: { platform: 'PAZARAMA' }, _count: { _all: true } }),
    ]);
    return {
      sync: result,
      steps: this.pazaramaDiag,
      database: { total, zeroAmount, noDate, last90Days: recent, byStatus: byStatus.map((b) => `${b.status}: ${b._count._all}`) },
    };
  }

  async getPazaramaDebugRaw(): Promise<unknown> {
    return this.prisma.marketplaceOrder.findFirst({
      where: { platform: 'PAZARAMA' },
      select: { externalOrderId: true, totalAmount: true, rawPayload: true },
    });
  }

  /** Koçtaş Satış Ortağım (Mirakl): son 14 günde güncellenen siparişleri marketplace_orders'a yazar, durumları günceller */
  async runKoctasSync(): Promise<{ configured: boolean; processed: number; newOrders: number }> {
    const creds: Record<string, string> = {};
    try {
      const rows = await this.prisma.$queryRaw<Array<{ credentialType: string; encryptedValue: string }>>`
        SELECT cc.credential_type AS "credentialType", cc.encrypted_value AS "encryptedValue"
        FROM channel_credentials cc
        JOIN channel_accounts ca ON cc.channel_account_id = ca.id
        JOIN sales_channels sc ON ca.sales_channel_id = sc.id
        JOIN companies co ON ca.company_id = co.id
        WHERE sc.code = 'KOCTAS' AND co.code = 'ERHAN' AND ca.is_active = true AND cc.is_active = true
      `;
      for (const row of rows) {
        try { creds[row.credentialType] = this.credentialVault.decrypt(row.encryptedValue); } catch { /* skip */ }
      }
    } catch { /* skip */ }
    if (!creds.API_KEY && !process.env.KOCTAS_API_KEY) return { configured: false, processed: 0, newOrders: 0 };

    const adapter = new KoctasAdapter(creds);
    const orders = await adapter.fetchRawOrders(14);
    let newOrders = 0;
    for (const order of orders) {
      const externalOrderId = String(order.order_id ?? '');
      if (!externalOrderId) continue;
      const state = String(order.order_state ?? '');
      const existing = await this.prisma.marketplaceOrder.findUnique({
        where: { platform_externalOrderId: { platform: 'KOCTAS', externalOrderId } },
      });
      if (existing) {
        if (state && existing.status !== state) {
          await this.prisma.marketplaceOrder.update({ where: { id: existing.id }, data: { status: state, rawPayload: order as object } });
        }
        continue;
      }
      const customer = (order.customer ?? {}) as Record<string, any>;
      const ship = (customer.shipping_address ?? {}) as Record<string, any>;
      await this.prisma.marketplaceOrder.create({
        data: {
          platform: 'KOCTAS',
          externalOrderId,
          orderNumber: String(order.commercial_id ?? externalOrderId),
          status: state || 'WAITING_ACCEPTANCE',
          customerName: [ship.firstname ?? customer.firstname, ship.lastname ?? customer.lastname].filter(Boolean).join(' '),
          totalAmount: Number(order.total_price ?? order.price ?? 0),
          cargoAmount: Number(order.shipping_price ?? 0),
          currency: String(order.currency_iso_code ?? 'TRY'),
          orderDate: order.created_date ? new Date(String(order.created_date)) : null,
          rawPayload: order as object,
        },
      });
      newOrders++;
    }
    if (newOrders > 0) this.logger.log(`Koctas sync: ${newOrders} yeni siparis (${orders.length} incelendi).`);
    return { configured: true, processed: orders.length, newOrders };
  }

  async runAmazonSync(): Promise<{ configured: boolean; processed: number; newOrders: number }> {
    const creds: Record<string, string> = {};
    try {
      const rows = await this.prisma.$queryRaw<Array<{ credentialType: string; encryptedValue: string }>>`
        SELECT cc.credential_type AS "credentialType", cc.encrypted_value AS "encryptedValue"
        FROM channel_credentials cc
        JOIN channel_accounts ca ON cc.channel_account_id = ca.id
        JOIN sales_channels sc ON ca.sales_channel_id = sc.id
        JOIN companies co ON ca.company_id = co.id
        WHERE sc.code = 'AMAZON' AND co.code = 'ERHAN' AND ca.is_active = true AND cc.is_active = true
      `;
      for (const row of rows) {
        try { creds[row.credentialType] = this.credentialVault.decrypt(row.encryptedValue); } catch { /* skip */ }
      }
    } catch { /* skip */ }

    const adapter = new AmazonAdapter(creds);
    const test = await adapter.testConnection();
    if (test.status === 'MISSING_CREDENTIALS' && test.missingKeys?.length) {
      // API bilgisi girilmemiş — sessizce atla
      return { configured: false, processed: 0, newOrders: 0 };
    }
    if (!test.ok) {
      this.logger.warn(`Amazon baglantisi basarisiz: ${test.message}`);
      return { configured: false, processed: 0, newOrders: 0 };
    }

    const rawOrders = await adapter.fetchRawOrders(this.lookbackDays);
    this.logger.log(`Amazon'dan ${rawOrders.length} siparis cekildi.`);
    let newOrders = 0;

    for (const { order, items } of rawOrders) {
      const externalOrderId = String(order.AmazonOrderId ?? '');
      if (!externalOrderId) continue;
      const status = String(order.OrderStatus ?? '');
      const existing = await this.prisma.marketplaceOrder.findUnique({
        where: { platform_externalOrderId: { platform: 'AMAZON', externalOrderId } },
      });
      if (existing) {
        if (status && existing.status !== status) {
          await this.prisma.marketplaceOrder.update({ where: { id: existing.id }, data: { status } });
        }
        continue;
      }
      const shipping = items.reduce((sum, i) => sum + Number(i.ShippingPrice?.Amount ?? 0), 0);
      const saved = await this.prisma.marketplaceOrder.create({
        data: {
          platform: 'AMAZON',
          externalOrderId,
          orderNumber: externalOrderId,
          status: status || 'Pending',
          customerName: String(order.ShippingAddress?.Name ?? order.BuyerInfo?.BuyerName ?? 'Amazon Müşterisi'),
          totalAmount: Number(order.OrderTotal?.Amount ?? 0),
          cargoAmount: shipping,
          currency: String(order.OrderTotal?.CurrencyCode ?? 'TRY'),
          orderDate: order.PurchaseDate ? new Date(String(order.PurchaseDate)) : null,
          rawPayload: { ...order, OrderItems: items } as object,
        },
      });
      newOrders++;

      // Kalemler satış analizleri (katalog stratejisi, maliyet) için. Stok düşümü retail_sales aktarımında yapılır.
      for (const item of items) {
        const sku = item.SellerSKU ? String(item.SellerSKU) : null;
        const qty = Number(item.QuantityOrdered ?? 1) || 1;
        const lineTotal = Number(item.ItemPrice?.Amount ?? 0);
        let stockCardId: number | null = null;
        if (sku) {
          const card = await this.prisma.stockCard.findFirst({ where: { OR: [{ barcode: sku }, { sku }], status: 'ACTIVE' }, select: { id: true } });
          stockCardId = card?.id ?? null;
        }
        await this.prisma.marketplaceOrderItem.create({
          data: {
            orderId: saved.id,
            productName: String(item.Title ?? sku ?? 'Amazon ürünü'),
            sku,
            barcode: sku,
            quantity: qty,
            unitPrice: Math.round((lineTotal / qty) * 100) / 100,
            totalPrice: lineTotal,
            stockCardId,
          },
        });
      }
    }

    this.logger.log(`Amazon sync tamamlandi: ${newOrders} yeni siparis.`);
    return { configured: true, processed: rawOrders.length, newOrders };
  }
}
