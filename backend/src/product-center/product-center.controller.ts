import { BadRequestException, Body, Controller, Get, Param, Patch, Post, Query, Req, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Request, Response } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { OwnerGuard } from '../auth/owner.guard';
import { ProductCenterService } from './product-center.service';

type AuthenticatedRequest = Request & { user?: { id: number; role: string } };

@UseGuards(AuthGuard)
@Controller('product-center')
export class ProductCenterController {
  constructor(private readonly productCenter: ProductCenterService) {}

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
