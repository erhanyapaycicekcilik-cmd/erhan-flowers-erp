import { Body, Controller, Get, Param, Patch, Post, Put, Query, Req, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { Request } from 'express';
import { memoryStorage } from 'multer';
import { AuthGuard } from '../auth/auth.guard';
import { OwnerGuard } from '../auth/owner.guard';
import { IntegrationCenterService } from './services/integration-center.service';
import { IntegrationsService } from './integrations.service';
import { OrderSyncService } from './services/order-sync.service';
import { GmailOrderService } from './services/gmail-order.service';
import { HepsiburadaSyncService, HbStockItem, HbPriceItem } from './services/hepsiburada-sync.service';
import { HepsiburadaAdapter } from './adapters/hepsiburada.adapter';

type AuthenticatedRequest = Request & { user?: { id: number; role: string } };

@UseGuards(AuthGuard)
@Controller('integrations')
export class IntegrationsController {
  constructor(
    private readonly integrations: IntegrationsService,
    private readonly integrationCenter: IntegrationCenterService,
    private readonly orderSync: OrderSyncService,
    private readonly gmailOrder: GmailOrderService,
    private readonly hbSync: HepsiburadaSyncService,
  ) {}

  @Get('connections')
  connections() {
    return this.integrations.listConnections();
  }

  @Get('ticimax')
  ticimaxSettings(@Query('tenant') tenant?: string) {
    return this.integrations.getTicimaxSettings(tenant);
  }

  @Put('ticimax')
  @UseGuards(OwnerGuard)
  saveTicimaxSettings(@Body() body: unknown) {
    return this.integrations.saveTicimaxSettings(body as Record<string, unknown>);
  }

  @Post('ticimax/test')
  @UseGuards(OwnerGuard)
  testTicimaxSettings(@Body() body: { tenant?: string }) {
    return this.integrations.testTicimaxSettings(body?.tenant);
  }

  @Post('connections/:platform/test')
  @UseGuards(OwnerGuard)
  test(@Param('platform') platform: string) {
    return this.integrations.testConnection(platform);
  }

  // Personel ekranı: tüm platformlardan hemen sipariş çek (personel de kullanabilir)
  @Post('orders/sync-all')
  async syncAllOrders(@Req() request: AuthenticatedRequest) {
    HepsiburadaAdapter.clearImageCache();
    HepsiburadaAdapter.lastImageDiag = '';
    const out = await this.integrations.syncAllForStaff(request.user!.id);
    return { ...out, imageDiag: HepsiburadaAdapter.lastImageDiag || null };
  }

  @Post('orders/:platform/sync')
  @UseGuards(OwnerGuard)
  syncOrders(@Param('platform') platform: string, @Req() request: AuthenticatedRequest) {
    // Idefix / Pazarama kendi senkronunu kullanır (Entegrasyon sayfasındaki buton). Önceden bu adres
    // iki ayrı metoda bağlıydı; ikincisi hiç çalışmıyordu.
    const p = platform.toUpperCase();
    if (p === 'IDEFIX') return this.orderSync.runIdefixSync();
    if (p === 'PAZARAMA') return this.orderSync.runPazaramaSync();
    return this.integrations.syncOrders(platform, request.user!.id);
  }

  @Post('orders/:platform/excel-import')
  @UseGuards(OwnerGuard)
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 12 * 1024 * 1024 } }))
  importOrderExcel(@Param('platform') platform: string, @UploadedFile() file: Express.Multer.File | undefined, @Req() request: AuthenticatedRequest) {
    return this.integrations.importOrderExcel(platform, file, request.user!.id);
  }

  @Get('orders/summary')
  orderSummary(@Query('platform') platform?: string) {
    return this.integrations.orderSummary(platform);
  }

  @Post('orders/:platform/package-status')
  @UseGuards(OwnerGuard)
  updatePackageStatus(@Param('platform') platform: string, @Body() body: { shipmentPackageId?: string; status?: string; lines?: Array<{ lineId: number; quantity: number }>; trackingNumber?: string; cargoProviderId?: number }) {
    return this.integrations.updatePackageStatus(platform, body);
  }

  @Get('products/:platform/panel-link/:barcode')
  @UseGuards(OwnerGuard)
  getSellerPanelLink(@Param('platform') platform: string, @Param('barcode') barcode: string) {
    return this.integrations.getSellerPanelLink(platform, barcode);
  }

  @Post('trendyol/save-token')
  @UseGuards(OwnerGuard)
  async saveTrendyolToken(@Body() body: { company?: string; token?: string }) {
    const saved = await this.integrationCenter.saveTrendyolToken(body?.company, body?.token);
    return { saved, diagnose: await this.integrations.diagnoseTrendyolStore(body?.company) };
  }

  @Get('trendyol/diagnose')
  @UseGuards(OwnerGuard)
  diagnoseTrendyol(@Query('company') company?: string) {
    return this.integrations.diagnoseTrendyolStore(company);
  }

  @Get('platform-categories/search')
  @UseGuards(OwnerGuard)
  searchPlatformCategories(@Query('platform') platform: string, @Query('q') q: string) {
    return this.integrations.searchPlatformCategories(platform, q);
  }

  @Get('products/:platform/batch-status/:batchRequestId')
  @UseGuards(OwnerGuard)
  checkBatchStatus(@Param('platform') platform: string, @Param('batchRequestId') batchRequestId: string, @Query('company') company?: string) {
    return this.integrations.checkBatchStatus(platform, batchRequestId, company);
  }

  @Post('products/:platform/price')
  @UseGuards(OwnerGuard)
  pushPrice(@Param('platform') platform: string, @Body() body: { barcode?: string; salePrice?: number; listPrice?: number; stockQuantity?: number }) {
    return this.integrations.pushPrice(platform, body);
  }

  @Get('orders')
  orders(@Query() query: Record<string, string>) {
    return this.integrations.listOrders(query);
  }

  @Get('marketplace-orders')
  marketplaceOrders(@Query() query: Record<string, string>) {
    return this.integrations.listMarketplaceOrders(query);
  }

  @UseGuards(OwnerGuard)
  @Patch('marketplace-orders/:id/total-amount')
  updateMarketplaceOrderAmount(
    @Param('id') id: string,
    @Body() body: { totalAmount: number },
  ) {
    return this.integrations.updateMarketplaceOrderAmount(Number(id), body.totalAmount);
  }

  @Get('retail-orders')
  retailOrders(@Query() query: Record<string, string>) {
    return this.integrations.listRetailOrders(query);
  }

  @Get('web-orders')
  webOrders(@Query() query: Record<string, string>) {
    return this.integrations.listWebOrders(query);
  }

  @Get('web-orders/:id/print')
  webOrderPrint(@Param('id') id: string) {
    return this.integrations.webOrderPrintData(Number(id));
  }

  @Get('operations')
  operations() {
    return this.integrations.operationsSummary();
  }

  @Get('history')
  history() {
    return this.integrations.listLogs();
  }

  @Get('errors')
  errors() {
    return this.integrations.listLogs('FAILED');
  }

  @Get('channels')
  channels() {
    return this.integrationCenter.listChannels();
  }

  @Get('accounts')
  accounts() {
    return this.integrationCenter.listAccounts();
  }

  @Get('platform-settings')
  platformSettings(@Query('company') company?: string) {
    return this.integrationCenter.listPlatformSettings(company || 'ERHAN');
  }

  @Put('platform-settings/:platform')
  @UseGuards(OwnerGuard)
  savePlatformSettings(@Param('platform') platform: string, @Query('company') company: string, @Body() body: unknown) {
    return this.integrationCenter.savePlatformSettings({ ...(body as Record<string, unknown>), platform, companyCode: company || 'ERHAN' });
  }

  @Post('platform-settings/analyze-screenshot')
  @UseGuards(OwnerGuard)
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } }))
  analyzeScreenshot(@UploadedFile() file?: Express.Multer.File) {
    return this.integrationCenter.analyzeCredentialScreenshot(file);
  }

  @Post('accounts')
  @UseGuards(OwnerGuard)
  createAccount(@Body() body: unknown) {
    return this.integrationCenter.createAccount(body as Record<string, unknown>);
  }

  @Patch('accounts/:id')
  @UseGuards(OwnerGuard)
  updateAccount(@Param('id') id: string, @Body() body: unknown) {
    return this.integrationCenter.updateAccount(Number(id), body as Record<string, unknown>);
  }

  @Post('accounts/:id/credentials')
  @UseGuards(OwnerGuard)
  addCredential(@Param('id') id: string, @Body() body: unknown) {
    return this.integrationCenter.addCredential(Number(id), body as Record<string, unknown>);
  }

  @Post('accounts/:id/test')
  @UseGuards(OwnerGuard)
  testAccount(@Param('id') id: string) {
    return this.integrationCenter.testAccount(Number(id));
  }

  @Get('product-mappings')
  productMappings() {
    return this.integrationCenter.listProductMappings();
  }

  @Post('product-mappings')
  @UseGuards(OwnerGuard)
  createProductMapping(@Body() body: unknown) {
    return this.integrationCenter.createProductMapping(body as Record<string, unknown>);
  }

  @Post('dry-run/product')
  @UseGuards(OwnerGuard)
  dryRunProduct(@Body() body: unknown, @Req() request: AuthenticatedRequest) {
    return this.integrationCenter.dryRunProduct(body as Record<string, unknown>, request.user!.id);
  }

  @Get('sync-jobs')
  syncJobs() {
    return this.integrationCenter.listSyncJobs();
  }

  @Get('sync-jobs/:id')
  syncJob(@Param('id') id: string) {
    return this.integrationCenter.getSyncJob(Number(id));
  }

  @Post('orders/sync')
  @UseGuards(OwnerGuard)
  triggerOrderSync() {
    return this.orderSync.runSync();
  }

  @Get('sku-mappings/unmatched')
  unmatchedSkus(@Query('platform') platform?: string) {
    return this.orderSync.getUnmatchedSkus(platform ?? 'TRENDYOL');
  }

  @Get('sku-mappings')
  listSkuMappings(@Query('platform') platform?: string) {
    return this.orderSync.listSkuMappings(platform ?? 'TRENDYOL');
  }

  @Post('sku-mappings')
  @UseGuards(OwnerGuard)
  saveSkuMapping(@Body() body: { platform: string; externalSku: string; externalBarcode?: string; stockCardId: number }) {
    return this.orderSync.saveSkuMapping(body);
  }

  @Post('sku-mappings/apply-retroactive')
  @UseGuards(OwnerGuard)
  applyRetroactiveMappings() {
    return this.orderSync.applyRetroactiveMappings();
  }

  @Get('sku-components')
  listSkuComponents(@Query('platform') platform: string, @Query('sku') sku: string) {
    return this.orderSync.listSkuComponents(platform ?? 'TRENDYOL', sku);
  }

  @Post('sku-components')
  @UseGuards(OwnerGuard)
  saveSkuComponent(@Body() body: { platform: string; externalSku: string; stockCardId: number; quantity: number }) {
    return this.orderSync.saveSkuComponent(body);
  }

  @Post('sku-components/delete')
  @UseGuards(OwnerGuard)
  deleteSkuComponent(@Body() body: { platform: string; externalSku: string; stockCardId: number }) {
    return this.orderSync.deleteSkuComponent(body);
  }

  @Get('sku-mappings/all')
  allSkuMappings(@Query('platform') platform?: string) {
    return this.orderSync.getAllMappingsWithComponents(platform ?? 'TRENDYOL');
  }

  @Get('sku-mappings/excel-template')
  @UseGuards(OwnerGuard)
  async skuMappingExcelTemplate(@Query('platform') platform: string = 'TRENDYOL', @Res() res: Response) {
    const buffer = await this.orderSync.exportSkuMappingTemplate(platform);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${platform.toLowerCase()}-sku-eslestirme.xlsx"`);
    res.send(buffer);
  }

  @Post('sku-mappings/excel-import')
  @UseGuards(OwnerGuard)
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage() }))
  importSkuMappingExcel(@Query('platform') platform: string = 'TRENDYOL', @UploadedFile() file: Express.Multer.File | undefined) {
    return this.orderSync.importSkuMappingExcel(platform, file);
  }

  // ── Hepsiburada API ────────────────────────────────────────────────────────

  @Get('hepsiburada/status')
  hbStatus() {
    return this.hbSync.getStatus();
  }

  @Post('hepsiburada/test')
  @UseGuards(OwnerGuard)
  hbTest() {
    return this.hbSync.testConnection();
  }

  @Post('hepsiburada/sync-orders')
  @UseGuards(OwnerGuard)
  async hbSyncOrders(@Req() request: AuthenticatedRequest) {
    const result = await this.orderSync.runHepsiburadaSync();
    // Personel ekranı retail_sales'ten okur: adapter senkronunu da çalıştır (görseller burada yazılır), görsel önbelleğini tazele
    HepsiburadaAdapter.clearImageCache();
    HepsiburadaAdapter.lastImageDiag = '';
    const screen = await this.integrations.syncOrders('HEPSIBURADA', request.user!.id).catch((e: Error) => ({ ok: false, message: e?.message ?? 'hata' }));
    return {
      ok: true,
      newOrders: result.newOrders,
      message: `${result.newOrders} yeni sipariş, ${result.stockDeductions} stok düşümü.`,
      screenSync: (screen as { message?: string }).message ?? null,
      imageDiag: HepsiburadaAdapter.lastImageDiag || 'görsel sorgusu çalışmadı (açık sipariş yok ya da API bilgisi eksik)',
    };
  }

  @Post('hepsiburada/push-stock')
  @UseGuards(OwnerGuard)
  hbPushStock(@Body() body: { items?: HbStockItem[] }) {
    if (body.items?.length) return this.hbSync.pushStock(body.items);
    return this.hbSync.pushAllStockFromERP();
  }

  @Post('hepsiburada/push-prices')
  @UseGuards(OwnerGuard)
  hbPushPrices(@Body() body: { items?: HbPriceItem[] }) {
    if (body.items?.length) return this.hbSync.pushPrice(body.items);
    return this.hbSync.pushAllPricesFromERP();
  }

  @Get('hepsiburada/listings')
  @UseGuards(OwnerGuard)
  hbListings(@Query('offset') offset?: string, @Query('limit') limit?: string) {
    return this.hbSync.getListings(Number(offset ?? 0), Number(limit ?? 50));
  }

  @Post('trendyol/sync-stock-cards')
  @UseGuards(OwnerGuard)
  syncTrendyolStockCards() {
    return this.integrations.syncTrendyolStockCards();
  }

  @Post('sync-all-from-trendyol')
  @UseGuards(OwnerGuard)
  syncAllFromTrendyol(@Body() body: { debug?: boolean } = {}) {
    return this.integrationCenter.syncAllFromTrendyol(body?.debug ?? false);
  }

  @Post('pazarama/sync-from-trendyol')
  @UseGuards(OwnerGuard)
  syncTrendyolToPazarama(@Body() body: { debug?: boolean } = {}) {
    return this.integrationCenter.syncTrendyolToPazarama(body?.debug ?? false);
  }

  @Post('idefix/sync-from-trendyol')
  @UseGuards(OwnerGuard)
  syncTrendyolToIdefix(@Body() body: { debug?: boolean } = {}) {
    return this.integrationCenter.syncTrendyolToIdefix(body?.debug ?? false);
  }

  @Post('n11/sync-from-trendyol')
  @UseGuards(OwnerGuard)
  syncToN11(@Body() body: { debug?: boolean } = {}) {
    return this.integrationCenter.syncToN11(body?.debug ?? false);
  }

  @Post('hepsiburada/sync-from-trendyol')
  @UseGuards(OwnerGuard)
  syncToHepsiburada(@Body() body: { debug?: boolean } = {}) {
    return this.integrationCenter.syncToHepsiburada(body?.debug ?? false);
  }

  @Post(':platform/delete-all')
  @UseGuards(OwnerGuard)
  deleteAllProducts(@Param('platform') platform: string) {
    const p = platform.toUpperCase();
    if (p !== 'N11' && p !== 'HEPSIBURADA') throw new Error('Sadece N11 ve HEPSIBURADA destekleniyor.');
    return this.integrations.deleteAllProducts(p as 'N11' | 'HEPSIBURADA');
  }

  @Get('debug/idefix-raw')
  @UseGuards(OwnerGuard)
  async idefixRaw() {
    return this.orderSync.getIdefixDebugRaw();
  }

  @Post('pazarama/diagnose')
  @UseGuards(OwnerGuard)
  diagnosePazarama() {
    return this.orderSync.diagnosePazarama();
  }

  @Get('debug/pazarama-raw')
  @UseGuards(OwnerGuard)
  async pazaramaRaw() {
    return this.orderSync.getPazaramaDebugRaw();
  }

}
