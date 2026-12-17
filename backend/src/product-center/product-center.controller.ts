import { BadRequestException, Body, Controller, Get, Param, Patch, Post, Query, Req, Res, UploadedFile, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { Request, Response } from 'express';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

const execFileAsync = promisify(execFile);
import { AuthGuard } from '../auth/auth.guard';
import { OwnerGuard } from '../auth/owner.guard';
import { ProductCenterService } from './product-center.service';
import { BambooSeriesService } from './bamboo-series.service';

type AuthenticatedRequest = Request & { user?: { id: number; role: string } };

@UseGuards(AuthGuard)
@Controller('product-center')
export class ProductCenterController {
  constructor(
    private readonly productCenter: ProductCenterService,
    private readonly bambooSeries: BambooSeriesService,
  ) {}

  // Tekli bambu (saksısız) 50–250 cm boy serisi — sadece okuma + fiyat ayarı
  @Post('bamboo-series/preview')
  @UseGuards(OwnerGuard)
  bambooSeriesPreview(@Body() body: unknown) {
    return this.bambooSeries.preview(body);
  }

  @Post('bamboo-series/market/refresh')
  @UseGuards(OwnerGuard)
  bambooSeriesMarket(@Body() body: unknown) {
    return this.bambooSeries.refreshMarket(body);
  }

  @Post('bamboo-series/cargo/refresh')
  @UseGuards(OwnerGuard)
  bambooSeriesCargo(@Body() body: unknown) {
    return this.bambooSeries.refreshCargo(body);
  }

  @Get('bamboo-series/settings')
  @UseGuards(OwnerGuard)
  bambooSeriesSettings() {
    return this.bambooSeries.getSettings();
  }

  @Post('bamboo-series/settings')
  @UseGuards(OwnerGuard)
  bambooSeriesSaveSettings(@Body() body: unknown) {
    return this.bambooSeries.saveSettings(body);
  }

  @Post('bamboo-series/open')
  @UseGuards(OwnerGuard)
  bambooSeriesOpen(@Body() body: unknown) {
    return this.bambooSeries.open(body);
  }

  @Post('bamboo-series/send-status')
  @UseGuards(OwnerGuard)
  bambooSeriesSendStatus(@Body() body: unknown) {
    return this.bambooSeries.sendStatus(body);
  }

  @Get('bamboo-series/opened')
  @UseGuards(OwnerGuard)
  bambooSeriesOpened(@Query('store') store?: string) {
    return this.bambooSeries.opened(store);
  }

  @Post('bamboo-series/apply-prices')
  @UseGuards(OwnerGuard)
  bambooSeriesApplyPrices(@Body() body: unknown) {
    return this.bambooSeries.applyPrices(body);
  }

  @Post('bamboo-series/images/info')
  @UseGuards(OwnerGuard)
  bambooSeriesImagesInfo(@Body() body: unknown) {
    return this.bambooSeries.imagesInfo(body);
  }

  // Seri için kendi fotoğrafların (ortak görsel / kolaj kaynağı) — Flora'da Erhan fotoğrafı kullanılmaz
  @Post('bamboo-series/images/upload')
  @UseGuards(OwnerGuard)
  @UseInterceptors(FilesInterceptor('files', 10, { limits: { fileSize: 20 * 1024 * 1024 } }))
  bambooSeriesUpload(@Query('store') store: string | undefined, @UploadedFiles() files: Express.Multer.File[]) {
    return this.bambooSeries.uploadImages(store, files ?? []);
  }

  @Post('bamboo-series/images/upload/remove')
  @UseGuards(OwnerGuard)
  bambooSeriesUploadRemove(@Body() body: unknown) {
    return this.bambooSeries.removeUpload(body);
  }

  @Post('bamboo-series/images/reset')
  @UseGuards(OwnerGuard)
  bambooSeriesImagesReset(@Body() body: unknown) {
    return this.bambooSeries.resetImages(body);
  }

  @Post('bamboo-series/collage')
  @UseGuards(OwnerGuard)
  bambooSeriesCollage(@Body() body: unknown) {
    return this.bambooSeries.makeCollage(body);
  }

  @Post('bamboo-series/images')
  @UseGuards(OwnerGuard)
  bambooSeriesApplyImages(@Body() body: unknown) {
    return this.bambooSeries.applyImages(body);
  }

  @Get('entries')
  entries(@Query('search') search?: string, @Query('store') store?: string) {
    return this.productCenter.listEntries(search, store);
  }

  @Get('entries/:id')
  entry(@Param('id') id: string) {
    return this.productCenter.getEntry(Number(id));
  }

  @Post('entries')
  @UseGuards(OwnerGuard)
  upsert(@Body() body: unknown) {
    return this.productCenter.upsertEntry(body as any);
  }

  @Post('entries/identity')
  @UseGuards(OwnerGuard)
  identity(@Body() body: unknown) {
    return this.productCenter.generateEntryIdentity(body as any);
  }

  @Post('entries/:id/passive')
  @UseGuards(OwnerGuard)
  passiveEntry(@Param('id') id: string) {
    return this.productCenter.passiveEntry(Number(id));
  }

  @Post('entries/quick')
  quickSave(@Body() body: unknown) {
    return this.productCenter.quickSaveEntry(body as any);
  }

  @Get('export/excel')
  @UseGuards(OwnerGuard)
  exportExcel() {
    return this.productCenter.exportUnlinkedExcel();
  }

  @Post('import/excel')
  @UseGuards(OwnerGuard)
  @UseInterceptors(FileInterceptor('file'))
  importExcel(@UploadedFile() file: Express.Multer.File) {
    return this.productCenter.importExcel(file);
  }

  @Get('cleanup/auto-stock-cards')
  @UseGuards(OwnerGuard)
  autoStockCards() {
    return this.productCenter.listAutoCreatedStockCardCandidates();
  }

  @Post('cleanup/auto-stock-cards/:id')
  @UseGuards(OwnerGuard)
  cleanupAutoStockCard(@Param('id') id: string, @Body() body: unknown) {
    return this.productCenter.cleanupAutoCreatedStockCard(Number(id), body);
  }

  @Post('size-series/preview')
  @UseGuards(OwnerGuard)
  sizeSeriesPreview(@Body() body: unknown) {
    return this.productCenter.sizeSeries(body, false);
  }

  @Post('size-series')
  @UseGuards(OwnerGuard)
  sizeSeries(@Body() body: unknown) {
    return this.productCenter.sizeSeries(body, true);
  }

  @Post('entries/:id/copy-recipe')
  @UseGuards(OwnerGuard)
  copyRecipe(@Param('id') id: string, @Body() body: unknown, @Req() request: AuthenticatedRequest) {
    return this.productCenter.copyRecipe(Number(id), body, request.user!.role, request.user!.id);
  }

  @Post('entries/:id/shop-card')
  @UseGuards(OwnerGuard)
  shopCard(@Param('id') id: string) {
    return this.productCenter.generateShopCard(Number(id));
  }

  @Post('entries/:id/trendyol-publish')
  @UseGuards(OwnerGuard)
  trendyolPublish(@Param('id') id: string, @Body() body: unknown) {
    const { companyCode = '', ...rest } = (body ?? {}) as Record<string, unknown>;
    return this.productCenter.trendyolPublish(Number(id), rest, String(companyCode ?? ''));
  }

  @Get('trendyol-batch/:batchId')
  @UseGuards(OwnerGuard)
  trendyolBatchStatus(@Param('batchId') batchId: string) {
    return this.productCenter.checkTrendyolBatch(batchId);
  }

  @Get('trendyol-categories')
  @UseGuards(OwnerGuard)
  trendyolCategories() {
    return this.productCenter.trendyolCategories();
  }

  // Ürün düzenleme endpoint'leri
  /**
   * Ürün Fiyat Kartı (Instagram / WhatsApp durum görseli) için ürün fotoğrafını aynı kaynaktan verir.
   * Trendyol CDN gibi dış adresler CORS izni vermediği için tarayıcı tuvale çizemiyor.
   * Sadece bilinen görsel sunucuları (SSRF koruması) ve kendi /uploads, /stock-images yolları.
   */
  @Get('card-image')
  async cardImage(@Query('url') url: string, @Res() res: Response) {
    const raw = String(url ?? '').trim();
    if (!raw) throw new BadRequestException('Görsel adresi gerekli.');
    let target: URL;
    if (raw.startsWith('/')) {
      if (!/^\/(uploads|stock-images)\//.test(raw) || raw.includes('..') || /\/\.personel(\/|$)/i.test(raw)) {
        throw new BadRequestException('Görsel yolu geçersiz.');
      }
      target = new URL(raw, `http://127.0.0.1:${process.env.PORT || 8001}`);
    } else {
      try { target = new URL(raw); } catch { throw new BadRequestException('Görsel adresi geçersiz.'); }
      const host = target.hostname.toLowerCase();
      const allowed = ['dsmcdn.com', 'erhanflowers.com', 'florayapaycicek.com', 'hepsiburada.net', 'n11scdn.com', 'googleusercontent.com'];
      if (target.protocol !== 'https:' || !allowed.some((h) => host === h || host.endsWith(`.${h}`))) {
        throw new BadRequestException('Bu görsel sunucusuna izin verilmiyor.');
      }
    }
    const response = await fetch(target, { signal: AbortSignal.timeout(15000), redirect: 'error' }).catch(() => null);
    const type = response?.headers.get('content-type') ?? '';
    if (!response?.ok || !type.startsWith('image/')) throw new BadRequestException('Görsel alınamadı.');
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > 15 * 1024 * 1024) throw new BadRequestException('Görsel çok büyük.');
    res.setHeader('Content-Type', type);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(buffer);
  }

  /**
   * Ürün Fiyat Kartı videosu (tarayıcıda MediaRecorder ile kaydedilen) → Instagram/TikTok/YouTube/Pinterest uyumlu MP4.
   * Tarayıcı kaydı parçalı (fragmented) MP4/WebM olur: süre bilgisi eksik, kare hızı düzensiz → Instagram videoyu yarıda
   * kesiyordu. ffmpeg: 1080x1920, sabit 30 fps, H.264 High yuv420p, sessiz AAC ses kanalı, moov başta (faststart).
   */
  @Post('reel-normalize')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 80 * 1024 * 1024 } }))
  async reelNormalize(@UploadedFile() file: Express.Multer.File, @Res() res: Response) {
    if (!file?.buffer?.length) throw new BadRequestException('Video dosyası gerekli.');
    const dir = await mkdtemp(join(tmpdir(), 'reel-'));
    try {
      const input = join(dir, 'in');
      const output = join(dir, 'out.mp4');
      await writeFile(input, file.buffer);
      await execFileAsync('ffmpeg', [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-i', input,
        '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100',
        '-map', '0:v:0', '-map', '1:a:0',
        '-vf', 'scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=0x0d1f14,fps=30,format=yuv420p',
        '-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'high', '-level', '4.1', '-crf', '20',
        '-r', '30', '-g', '60',
        '-c:a', 'aac', '-b:a', '128k',
        '-shortest', '-t', '60',
        '-movflags', '+faststart',
        output,
      ], { timeout: 120000, maxBuffer: 10 * 1024 * 1024 });
      const out = await readFile(output);
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Disposition', 'attachment; filename="reel.mp4"');
      res.send(out);
    } catch (err) {
      throw new BadRequestException(`Video dönüştürülemedi: ${(err as Error)?.message?.slice(0, 200) ?? ''}`);
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  // Erhan çok satanlarının Flora'da saksısız kopyası (önizleme + oluştur)
  @Get('flora-potless/preview')
  @UseGuards(OwnerGuard)
  floraPotlessPreview(@Query('days') days?: string, @Query('limit') limit?: string, @Query('variantIds') variantIds?: string) {
    return this.productCenter.floraPotlessPreview({ days, limit, variantIds });
  }

  @Post('flora-potless/create')
  @UseGuards(OwnerGuard)
  floraPotlessCreate(@Body() body: { items?: Array<{ sourceVariantId?: unknown; name?: unknown; price?: unknown }> }) {
    return this.productCenter.floraPotlessCreate(body);
  }

  @Post('matrix/preview')
  @UseGuards(OwnerGuard)
  matrixPreview(@Body() body: unknown) {
    return this.productCenter.matrixPreview(body);
  }

  @Post('matrix/create')
  @UseGuards(OwnerGuard)
  matrixCreate(@Body() body: unknown) {
    return this.productCenter.matrixCreate(body);
  }

  @Post('matrix/update-costs')
  @UseGuards(OwnerGuard)
  matrixUpdateCosts(@Body() body: unknown) {
    return this.productCenter.matrixUpdateCosts(body);
  }

    @Post('matrix/images')
  @UseGuards(OwnerGuard)
  matrixImages(@Body() body: unknown) {
    return this.productCenter.matrixSetImages(body);
  }

  @Post('matrix/ai-image')
  @UseGuards(OwnerGuard)
  matrixAiStart(@Body() body: unknown) {
    return this.productCenter.matrixAiStart(body);
  }

  @Get('matrix/ai-image/status')
  @UseGuards(OwnerGuard)
  matrixAiStatus(@Query('ids') ids: string) {
    return this.productCenter.matrixAiStatus(ids);
  }

  @Get('flora-potless/:variantId/status')
  @UseGuards(OwnerGuard)
  floraPotlessStatus(@Param('variantId') variantId: string) {
    return this.productCenter.floraPotlessStatus(Number(variantId));
  }

  @Post('flora-potless/:variantId/stock')
  @UseGuards(OwnerGuard)
  floraPotlessStock(@Param('variantId') variantId: string, @Body() body: { quantity?: unknown }) {
    return this.productCenter.floraPotlessSetStock(Number(variantId), body?.quantity);
  }

  @Get('variants')
  listVariants(@Query('search') search?: string) {
    return this.productCenter.listVariantsForEdit(search);
  }

  @Post('variants/bulk-category')
  bulkUpdateCategory(@Body() body: { items: { id: number; catalogCategory: string; catalogSubCategory?: string | null }[] }) {
    return this.productCenter.bulkUpdateCategory(body.items);
  }

  @Patch('variants/:id')
  editVariant(@Param('id') id: string, @Body() body: any) {
    return this.productCenter.editVariant(Number(id), body);
  }

  @Get('next-model-code')
  nextModelCodePreview(@Query('shopCategoryId') shopCategoryId?: string, @Query('catalogCategory') catalogCategory?: string) {
    return this.productCenter.previewNextModelCode(shopCategoryId ? Number(shopCategoryId) : undefined, catalogCategory);
  }

  @Get('variants/:id')
  getVariant(@Param('id') id: string) {
    return this.productCenter.getVariantForEdit(Number(id));
  }

  @Post('suggest-name')
  suggestName(@Body() body: { current: string; description: string; category: string }) {
    return this.productCenter.suggestProductName(body.current ?? '', body.description ?? '', body.category ?? '');
  }
}
