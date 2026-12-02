import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma-client';
import * as fs from 'fs';
import { extname, join } from 'path';
import { ZipArchive } from 'archiver';
import { Response } from 'express';
import * as XLSX from 'xlsx';
import PDFDocument = require('pdfkit');
import { cleanMojibakeDeep } from '../common/mojibake';
import { PrismaService } from '../prisma/prisma.service';
import { stockImageFallbackRoots, stockImageRoot } from '../stock-image-paths';
import { IntegrationCenterService } from '../integrations/services/integration-center.service';
import { TrendyolAdapter } from '../integrations/adapters/trendyol.adapter';
import { ProductsService } from '../products/products.service';

type StockCardPayload = {
  name?: string;
  sku?: string | null;
  category?: string | null;
  color?: string | null;
  model?: string | null;
  size?: string | null;
  productFamily?: string | null;
  productType?: string | null;
  height?: string | null;
  width?: string | null;
  potType?: string | null;
  potColor?: string | null;
  potSize?: string | null;
  trunkType?: string | null;
  leafFlowerType?: string | null;
  brand?: string | null;
  oldModelCode?: string | null;
  barcode?: string | null;
  salePrice?: number;
  warehouse?: string | null;
  shelfLocation?: string | null;
  shortDescription?: string | null;
  technicalSpecs?: string | null;
  seoTitle?: string | null;
  metaDescription?: string | null;
  imagePath?: string | null;
  description?: string | null;
  criticalStockLevel?: number;
  supplierName?: string | null;
  purchaseUnit?: string;
  purchaseQuantity?: number;
  unit?: string;
  packageContent?: number;
  purchasePrice?: number;
  manualUnitCostEnabled?: boolean;
  manualUnitCost?: number;
  stockQuantity?: number;
  status?: 'ACTIVE' | 'PASSIVE';
};

const stockCardListSelect = {
  id: true,
  name: true,
  sku: true,
  category: true,
  color: true,
  model: true,
  size: true,
  productFamily: true,
  productType: true,
  height: true,
  width: true,
  potType: true,
  potColor: true,
  potSize: true,
  trunkType: true,
  leafFlowerType: true,
  brand: true,
  oldModelCode: true,
  barcode: true,
  salePrice: true,
  warehouse: true,
  shelfLocation: true,
  shortDescription: true,
  technicalSpecs: true,
  seoTitle: true,
  metaDescription: true,
  imagePath: true,
  description: true,
  criticalStockLevel: true,
  supplierName: true,
  lastMovementAt: true,
  purchaseUnit: true,
  purchaseQuantity: true,
  unit: true,
  packageContent: true,
  purchasePrice: true,
  manualUnitCostEnabled: true,
  manualUnitCost: true,
  automaticUnitCost: true,
  stockQuantity: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  images: { orderBy: [{ isMain: 'desc' }, { createdAt: 'asc' }] },
  movements: {
    orderBy: { createdAt: 'desc' },
    take: 1,
    select: {
      id: true,
      stockCardId: true,
      type: true,
      quantity: true,
      unit: true,
      previousStock: true,
      nextStock: true,
      reason: true,
      supplierName: true,
      documentNo: true,
      paymentStatus: true,
      note: true,
      createdAt: true,
    },
  },
  _count: { select: { productCostItems: true, productPotItems: true } },
} satisfies Prisma.StockCardSelect;

@Injectable()
export class StockCardsService {
  private readonly logger = new Logger(StockCardsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly integrationCenter: IntegrationCenterService,
    private readonly products: ProductsService,
  ) {}

  async namesList() {
    return this.prisma.stockCard.findMany({
      where: { status: 'ACTIVE' },
      select: { id: true, name: true, barcode: true, unit: true, purchasePrice: true },
      orderBy: { name: 'asc' },
    });
  }

  async list(userRole?: string, search?: string, limit?: number) {
    const where = search
      ? {
          OR: [
            { name: { contains: search, mode: 'insensitive' as const } },
            { sku: { contains: search, mode: 'insensitive' as const } },
            { barcode: { contains: search, mode: 'insensitive' as const } },
          ],
        }
      : undefined;
    const stockCards = await this.prisma.stockCard.findMany({
      where,
      select: stockCardListSelect,
      orderBy: { createdAt: 'desc' },
      ...(limit ? { take: limit } : {}),
    });

    return stockCards.map((item) => this.serialize(item, userRole));
  }

  private async exportRows() {
    const stockCards = await this.prisma.stockCard.findMany({
      where: { status: 'ACTIVE' },
      select: stockCardListSelect,
      orderBy: { name: 'asc' },
    });
    return stockCards.map((item) => ({
      name: item.name ?? '',
      barcode: item.barcode ?? '',
      sku: item.sku ?? '',
      model: item.model ?? '',
      category: item.category ?? '',
      brand: item.brand ?? '',
      unit: item.unit ?? '',
      unitCost: Number(item.manualUnitCostEnabled ? item.manualUnitCost ?? 0 : item.automaticUnitCost ?? 0),
      salePrice: Number(item.salePrice ?? 0),
      stockQuantity: Number(item.stockQuantity ?? 0),
      criticalStockLevel: Number(item.criticalStockLevel ?? 0),
      warehouse: item.warehouse ?? '',
      shelfLocation: item.shelfLocation ?? '',
      supplierName: item.supplierName ?? '',
    }));
  }

  async exportExcel() {
    const rows = await this.exportRows();
    const header = ['Ürün Adı', 'Barkod', 'Stok Kodu', 'Model', 'Kategori', 'Marka', 'Birim', 'Maliyet Fiyatı (TL)', 'Satış Fiyatı (TL)', 'Stok Miktarı', 'Kritik Stok', 'Depo', 'Raf', 'Tedarikçi'];
    const data = rows.map((r) => [r.name, r.barcode, r.sku, r.model, r.category, r.brand, r.unit, r.unitCost, r.salePrice, r.stockQuantity, r.criticalStockLevel, r.warehouse, r.shelfLocation, r.supplierName]);
    const sheet = XLSX.utils.aoa_to_sheet([header, ...data]);
    sheet['!cols'] = [{ wch: 40 }, { wch: 16 }, { wch: 14 }, { wch: 14 }, { wch: 16 }, { wch: 14 }, { wch: 8 }, { wch: 16 }, { wch: 14 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 10 }, { wch: 16 }];
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, 'Stok Listesi');
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
    const date = new Date().toISOString().slice(0, 10);
    return {
      fileName: `Erhan-Flowers-Stok-Listesi-${date}.xlsx`,
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      contentBase64: buffer.toString('base64'),
      total: rows.length,
    };
  }

  async exportPdf(): Promise<{ fileName: string; mimeType: string; contentBase64: string }> {
    const rows = await this.exportRows();
    const columns: Array<{ key: keyof Awaited<ReturnType<StockCardsService['exportRows']>>[number]; label: string; width: number; align?: 'left' | 'right' }> = [
      { key: 'name', label: 'Ürün Adı', width: 155 },
      { key: 'barcode', label: 'Barkod', width: 75 },
      { key: 'sku', label: 'Stok Kodu', width: 55 },
      { key: 'category', label: 'Kategori', width: 60 },
      { key: 'unit', label: 'Birim', width: 32 },
      { key: 'unitCost', label: 'Maliyet (TL)', width: 55, align: 'right' },
      { key: 'salePrice', label: 'Satış (TL)', width: 55, align: 'right' },
      { key: 'stockQuantity', label: 'Stok', width: 45, align: 'right' },
    ];

    const buffer = await new Promise<Buffer>((resolve, reject) => {
      const doc = new PDFDocument({ size: 'A4', margin: 24, layout: 'landscape' });
      const chunks: Buffer[] = [];
      doc.on('data', (chunk) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const regularFont = 'C:/Windows/Fonts/arial.ttf';
      const boldFont = 'C:/Windows/Fonts/arialbd.ttf';
      if (fs.existsSync(regularFont)) doc.registerFont('Regular', regularFont);
      if (fs.existsSync(boldFont)) doc.registerFont('Bold', boldFont);
      const regular = fs.existsSync(regularFont) ? 'Regular' : 'Helvetica';
      const bold = fs.existsSync(boldFont) ? 'Bold' : 'Helvetica-Bold';

      const margin = 24;
      const pageWidth = doc.page.width;
      const pageHeight = doc.page.height;
      const tableLeft = margin;
      const tableWidth = pageWidth - margin * 2;
      const rowHeight = 20;

      const drawHeader = () => {
        doc.fontSize(14).font(bold).fillColor('#111827').text('Erhan Flowers - Stok Listesi', margin, margin);
        doc.fontSize(8).font(regular).fillColor('#64748B').text(new Date().toLocaleDateString('tr-TR'), margin, margin + 18);
        let y = margin + 36;
        let x = tableLeft;
        doc.rect(tableLeft, y, tableWidth, rowHeight).fill('#111827');
        for (const col of columns) {
          doc.fontSize(8.5).font(bold).fillColor('#FFFFFF').text(col.label, x + 4, y + 6, { width: col.width - 8, align: col.align ?? 'left' });
          x += col.width;
        }
        return y + rowHeight;
      };

      let y = drawHeader();
      rows.forEach((row, index) => {
        if (y + rowHeight > pageHeight - margin) {
          doc.addPage();
          y = drawHeader();
        }
        if (index % 2 === 1) doc.rect(tableLeft, y, tableWidth, rowHeight).fill('#F8FAFC');
        let x = tableLeft;
        for (const col of columns) {
          const raw = row[col.key];
          const value = col.key === 'salePrice' || col.key === 'unitCost'
            ? Number(raw).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
            : String(raw ?? '');
          doc.fontSize(8).font(regular).fillColor('#111827').text(value, x + 4, y + 6, { width: col.width - 8, align: col.align ?? 'left', ellipsis: true });
          x += col.width;
        }
        y += rowHeight;
      });

      doc.end();
    });

    const date = new Date().toISOString().slice(0, 10);
    return {
      fileName: `Erhan-Flowers-Stok-Listesi-${date}.pdf`,
      mimeType: 'application/pdf',
      contentBase64: buffer.toString('base64'),
    };
  }

  async exportImagesZip(res: Response) {
    const cards = await this.prisma.stockCard.findMany({
      select: {
        id: true,
        sku: true,
        imagePath: true,
        images: { orderBy: [{ isMain: 'desc' }, { id: 'asc' }], take: 1 },
      },
    });

    const date = new Date().toISOString().slice(0, 10);
    res.set({
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="stok-resimleri-${date}.zip"`,
    });

    const archive = new ZipArchive();
    archive.pipe(res);

    for (const card of cards) {
      const img = card.images[0] ?? null;
      let diskPath: string | null = null;

      if (img) {
        diskPath = join(img.folderName, img.fileName);
      } else if (card.imagePath) {
        diskPath = this.publicPathToDisk(card.imagePath);
      }

      if (!diskPath || !fs.existsSync(diskPath)) continue;
      const ext = extname(diskPath);
      const safeName = (card.sku ?? String(card.id)).replace(/[/\\:*?"<>|]/g, '_');
      archive.file(diskPath, { name: `${safeName}${ext}` });
    }

    await archive.finalize();
  }

  private publicPathToDisk(publicPath: string): string | null {
    const normalized = publicPath.replace(/\\/g, '/');
    const prefix = '/stock-images/';
    if (!normalized.startsWith(prefix)) return null;
    const relative = normalized.slice(prefix.length);
    return join(stockImageRoot(), '..', relative);
  }

  async create(payload: unknown) {
    const data = this.normalize(payload);

    if (!data.name || !data.unit) {
      throw new BadRequestException('Stok adı ve birim zorunludur.');
    }
    if (!data.category) {
      throw new BadRequestException('Stok kategorisi zorunludur.');
    }
    if (this.isStoneStock(data)) {
      const candidates = await this.prisma.stockCard.findMany({
        where: {
          status: 'ACTIVE',
          OR: [
            { category: { not: null } },
            { productType: { not: null } },
            { name: { not: '' } },
          ],
        },
        select: { id: true, name: true, category: true, productFamily: true, productType: true },
      });
      const normalizedName = this.normalizeText(data.name);
      const duplicate = candidates.find((item) => this.isStoneText(this.normalizeText(`${item.category ?? ''} ${item.productFamily ?? ''} ${item.productType ?? ''} ${item.name ?? ''}`)) && this.normalizeText(item.name) === normalizedName);
      if (duplicate) {
        throw new BadRequestException('Bu taş stok kartı zaten var. Lütfen mevcut stok kartını seçin.');
      }
    }

    try {
      const stockCard = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('LOCK TABLE "stock_cards" IN SHARE ROW EXCLUSIVE MODE');
        const identity = await this.ensureStockIdentity(tx, data);
        const automaticUnitCost = this.calculateUnitCost(data.purchasePrice, data.packageContent, data.manualUnitCostEnabled, data.manualUnitCost);

        return tx.stockCard.create({
          data: {
            name: data.name!,
            sku: identity.sku,
            category: data.category,
            color: data.color,
            model: identity.model,
            size: data.size,
            productFamily: data.productFamily,
            productType: data.productType,
            height: data.height,
            width: data.width,
            potType: data.potType,
            potColor: data.potColor,
            potSize: data.potSize,
            trunkType: data.trunkType,
            leafFlowerType: data.leafFlowerType,
            brand: data.brand,
            oldModelCode: data.oldModelCode,
            barcode: identity.barcode,
            salePrice: data.salePrice ?? 0,
            warehouse: data.warehouse,
            shelfLocation: data.shelfLocation,
            shortDescription: data.shortDescription,
            technicalSpecs: data.technicalSpecs,
            seoTitle: data.seoTitle,
            metaDescription: data.metaDescription,
            imagePath: data.imagePath,
            description: data.description,
            criticalStockLevel: data.criticalStockLevel ?? 0,
            supplierName: data.supplierName,
            purchaseUnit: data.purchaseUnit ?? data.unit!,
            purchaseQuantity: data.purchaseQuantity ?? 1,
            unit: data.unit!,
            packageContent: data.packageContent ?? 1,
            purchasePrice: data.purchasePrice ?? 0,
            manualUnitCostEnabled: data.manualUnitCostEnabled ?? false,
            manualUnitCost: data.manualUnitCost ?? 0,
            automaticUnitCost,
            stockQuantity: data.stockQuantity ?? 0,
            status: data.status ?? 'ACTIVE',
          },
        });
      });
      this.ensureStockImageFolder(stockCard);

      return this.serialize(stockCard);
    } catch (error) {
      this.handleUniqueError(error);
    }
  }

  async syncPlatforms(id: number) {
    await this.products.broadcastStockCardUpdate([id]);
  }

  async update(id: number, payload: unknown) {
    const data = this.normalize(payload);
    const body = (payload ?? {}) as Record<string, unknown>;

    try {
      const existing = await this.prisma.stockCard.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException('Stok kartı bulunamadı.');
      if (this.hasField(body, 'category') && !data.category) {
        throw new BadRequestException('Stok kategorisi zorunludur.');
      }
      const automaticUnitCost = this.calculateUnitCost(
        data.purchasePrice ?? (existing ? Number(existing.purchasePrice) : undefined),
        data.packageContent ?? (existing ? Number(existing.packageContent) : undefined),
        data.manualUnitCostEnabled ?? (existing ? Boolean(existing.manualUnitCostEnabled) : undefined),
        data.manualUnitCost ?? (existing ? Number(existing.manualUnitCost) : undefined),
      );
      const updateData: Prisma.StockCardUpdateInput = {
        ...(this.hasField(body, 'name') ? { name: data.name } : {}),
        ...(this.hasField(body, 'sku') ? { sku: data.sku } : {}),
        ...(this.hasField(body, 'category') ? { category: data.category } : {}),
        ...(this.hasField(body, 'color') ? { color: data.color } : {}),
        ...(this.hasField(body, 'model') ? { model: data.model } : {}),
        ...(this.hasField(body, 'size') ? { size: data.size } : {}),
        ...(this.hasField(body, 'productFamily', 'product_family') ? { productFamily: data.productFamily } : {}),
        ...(this.hasField(body, 'productType', 'product_type') ? { productType: data.productType } : {}),
        ...(this.hasField(body, 'height') ? { height: data.height } : {}),
        ...(this.hasField(body, 'width') ? { width: data.width } : {}),
        ...(this.hasField(body, 'potType', 'pot_type') ? { potType: data.potType } : {}),
        ...(this.hasField(body, 'potColor', 'pot_color') ? { potColor: data.potColor } : {}),
        ...(this.hasField(body, 'potSize', 'pot_size') ? { potSize: data.potSize } : {}),
        ...(this.hasField(body, 'trunkType', 'trunk_type') ? { trunkType: data.trunkType } : {}),
        ...(this.hasField(body, 'leafFlowerType', 'leaf_flower_type') ? { leafFlowerType: data.leafFlowerType } : {}),
        ...(this.hasField(body, 'brand') ? { brand: data.brand } : {}),
        ...(this.hasField(body, 'oldModelCode', 'old_model_code') ? { oldModelCode: data.oldModelCode } : {}),
        ...(this.hasField(body, 'barcode') ? { barcode: data.barcode } : {}),
        ...(this.hasField(body, 'salePrice', 'sale_price') ? { salePrice: data.salePrice } : {}),
        ...(this.hasField(body, 'warehouse') ? { warehouse: data.warehouse } : {}),
        ...(this.hasField(body, 'shelfLocation', 'shelf_location') ? { shelfLocation: data.shelfLocation } : {}),
        ...(this.hasField(body, 'shortDescription', 'short_description') ? { shortDescription: data.shortDescription } : {}),
        ...(this.hasField(body, 'technicalSpecs', 'technical_specs') ? { technicalSpecs: data.technicalSpecs } : {}),
        ...(this.hasField(body, 'seoTitle', 'seo_title') ? { seoTitle: data.seoTitle } : {}),
        ...(this.hasField(body, 'metaDescription', 'meta_description') ? { metaDescription: data.metaDescription } : {}),
        ...(this.hasField(body, 'imagePath', 'image_path') ? { imagePath: data.imagePath } : {}),
        ...(this.hasField(body, 'description') ? { description: data.description } : {}),
        ...(this.hasField(body, 'criticalStockLevel', 'critical_stock_level') ? { criticalStockLevel: data.criticalStockLevel } : {}),
        ...(this.hasField(body, 'supplierName', 'supplier_name') ? { supplierName: data.supplierName } : {}),
        ...(this.hasField(body, 'purchaseUnit', 'purchase_unit') ? { purchaseUnit: data.purchaseUnit } : {}),
        ...(this.hasField(body, 'purchaseQuantity', 'purchase_quantity') ? { purchaseQuantity: data.purchaseQuantity } : {}),
        ...(this.hasField(body, 'unit') ? { unit: data.unit } : {}),
        ...(this.hasField(body, 'packageContent', 'package_content') ? { packageContent: data.packageContent } : {}),
        ...(this.hasField(body, 'purchasePrice', 'purchase_price') ? { purchasePrice: data.purchasePrice } : {}),
        ...(this.hasField(body, 'manualUnitCostEnabled', 'manual_unit_cost_enabled') ? { manualUnitCostEnabled: data.manualUnitCostEnabled } : {}),
        ...(this.hasField(body, 'manualUnitCost', 'manual_unit_cost') ? { manualUnitCost: data.manualUnitCost } : {}),
        ...(automaticUnitCost !== undefined ? { automaticUnitCost } : {}),
        ...(this.hasField(body, 'stockQuantity', 'stock_quantity') ? { stockQuantity: data.stockQuantity } : {}),
        ...(this.hasField(body, 'status') ? { status: this.isProtectedCompositeStockCard(existing) && data.status === 'PASSIVE' ? 'ACTIVE' : data.status } : {}),
      };
      const stockCard = await this.prisma.stockCard.update({
        where: { id },
        data: updateData,
      });

      const priceOrStockChanged = ['stockQuantity', 'salePrice', 'purchasePrice'].some(
        (k) => (updateData as Record<string, unknown>)[k] !== undefined,
      );
      if (priceOrStockChanged) {
        this.products.broadcastStockCardUpdate([id]).catch(() => undefined);
      }

      const purchasePriceChanged = (updateData as Record<string, unknown>)['purchasePrice'] !== undefined
        || (updateData as Record<string, unknown>)['manualUnitCost'] !== undefined
        || (updateData as Record<string, unknown>)['manualUnitCostEnabled'] !== undefined
        || (updateData as Record<string, unknown>)['packageContent'] !== undefined;
      if (purchasePriceChanged) {
        this.propagatePriceToLinkedCostDrafts(id, stockCard).catch((err) =>
          this.logger.warn(`Maliyet yayını hatası (stok kartı ${id}): ${String(err)}`),
        );
      }

      return this.serialize(stockCard);
    } catch (error) {
      this.handleUniqueError(error);
    }
  }

  async uploadImage(id: number, file: Express.Multer.File | undefined, makeMain = false) {
    if (!file) throw new BadRequestException('Görsel yüklenemedi.');
    if (!file.mimetype.startsWith('image/')) throw new BadRequestException('Sadece görsel dosyası yüklenebilir.');
    const existing = await this.ensureStockCard(id);
    const folderName = this.stockImageFolderName(existing);
    const fileBaseName = this.safeLegacyPathSegment(String(existing.name ?? 'stok'));
    const extension = extname(file.originalname) || '.jpg';
    const destination = join(stockImageRoot(), folderName);
    const existingImageCount = await this.prisma.stockCardImage.count({ where: { stockCardId: id } });
    const finalFileName = `${fileBaseName}-${existingImageCount + 1}${extension.toLowerCase()}`;
    const finalPath = join(destination, finalFileName);
    fs.mkdirSync(destination, { recursive: true });
    fs.copyFileSync(file.path, finalPath);
    fs.unlinkSync(file.path);
    const publicPath = `/stock-images/${folderName}/${finalFileName}`;
    const folderLabel = destination;

    const shouldMakeMain = makeMain || (!existing.imagePath && existingImageCount === 0);
    const stockCard = await this.prisma.$transaction(async (tx) => {
      if (shouldMakeMain) {
        await tx.stockCardImage.updateMany({
          where: { stockCardId: id, isMain: true },
          data: { isMain: false },
        });
      }

      const updatedStockCard = await tx.stockCard.update({
        where: { id },
        data: {
          imagePath: shouldMakeMain ? publicPath : existing.imagePath ?? publicPath,
        },
      });

      await tx.stockCardImage.create({
        data: {
          stockCardId: id,
          fileName: finalFileName,
          filePath: publicPath,
          folderName: folderLabel,
          fileType: file.mimetype,
          isMain: shouldMakeMain,
        },
      });

      await tx.mediaFile.create({
        data: {
          productId: null,
          fileName: finalFileName,
          filePath: publicPath,
          folderName: folderLabel,
          fileType: file.mimetype,
        },
      });

      return updatedStockCard;
    });

    const updatedStockCard = await this.prisma.stockCard.findUnique({
      where: { id: stockCard.id },
      include: {
        images: { orderBy: [{ isMain: 'desc' }, { createdAt: 'asc' }] },
        movements: { orderBy: { createdAt: 'desc' }, take: 1 },
        _count: { select: { productCostItems: true, productPotItems: true } },
      },
    });

    return this.serialize(updatedStockCard ?? stockCard);
  }

  async bulkUploadImages(files: Express.Multer.File[]) {
    const allCards = await this.prisma.stockCard.findMany({
      where: { status: 'ACTIVE' },
      select: { id: true, name: true, sku: true, barcode: true, model: true, oldModelCode: true, imagePath: true },
    });

    // Build lookup: code → stockCard
    const lookup = new Map<string, (typeof allCards)[0]>();
    for (const sc of allCards) {
      for (const field of [sc.sku, sc.barcode, sc.model, sc.oldModelCode]) {
        if (field) lookup.set(field.trim().toLowerCase(), sc);
      }
    }

    const matched: string[] = [];
    const unmatched: string[] = [];

    for (const file of files) {
      const basename = file.originalname.replace(/\.[^.]+$/, '').trim();
      const sc = lookup.get(basename.toLowerCase());

      if (!sc) {
        unmatched.push(file.originalname);
        fs.unlinkSync(file.path);
        continue;
      }

      const folderName = this.stockImageFolderName(sc as Record<string, unknown>);
      const destination = join(stockImageRoot(), folderName);
      fs.mkdirSync(destination, { recursive: true });
      const extension = extname(file.originalname).toLowerCase() || '.jpg';
      const safeName = this.safeLegacyPathSegment(String(sc.name ?? 'stok'));
      const finalFileName = `${safeName}-bulk${extension}`;
      const finalPath = join(destination, finalFileName);
      fs.copyFileSync(file.path, finalPath);
      fs.unlinkSync(file.path);
      const publicPath = `/stock-images/${folderName}/${finalFileName}`;

      await this.prisma.stockCard.update({
        where: { id: sc.id },
        data: { imagePath: publicPath },
      });

      const existing = await this.prisma.stockCardImage.findFirst({ where: { stockCardId: sc.id, fileName: finalFileName } });
      if (!existing) {
        await this.prisma.stockCardImage.create({
          data: { stockCardId: sc.id, fileName: finalFileName, filePath: publicPath, folderName: destination, fileType: file.mimetype, isMain: true },
        });
      } else {
        await this.prisma.stockCardImage.update({ where: { id: existing.id }, data: { filePath: publicPath, isMain: true } });
      }

      matched.push(file.originalname);
    }

    return { matched: matched.length, unmatched: unmatched.length, matchedFiles: matched, unmatchedFiles: unmatched };
  }

  async setMainImage(id: number, imageId: number) {
    const image = await this.prisma.stockCardImage.findFirst({
      where: { id: imageId, stockCardId: id },
    });
    if (!image) throw new NotFoundException('Stok görseli bulunamadı.');

    const stockCard = await this.prisma.$transaction(async (tx) => {
      await tx.stockCardImage.updateMany({
        where: { stockCardId: id, isMain: true },
        data: { isMain: false },
      });
      await tx.stockCardImage.update({
        where: { id: imageId },
        data: { isMain: true },
      });
      return tx.stockCard.update({
        where: { id },
        data: { imagePath: image.filePath },
        include: {
          images: { orderBy: [{ isMain: 'desc' }, { createdAt: 'asc' }] },
          movements: { orderBy: { createdAt: 'desc' }, take: 1 },
          _count: { select: { productCostItems: true, productPotItems: true } },
        },
      });
    });

    return this.serialize(stockCard);
  }

  async addMovement(id: number, payload: unknown, userRole?: string) {
    const body = (payload ?? {}) as Record<string, unknown>;
    const type = this.optionalString(body.type) === 'OUT' ? 'OUT' : 'IN';
    if (userRole === 'STAFF' && type === 'OUT') {
      throw new BadRequestException('Personel sadece stok giri?i yapabilir.');
    }
    const quantity = this.roundQuantity(this.optionalNumber(body.quantity) ?? 0);
    if (quantity <= 0) throw new BadRequestException('Miktar sıfırdan büyük olmalıdır.');

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM stock_cards WHERE id = ${id} FOR UPDATE`;
      const stockCard = await tx.stockCard.findUnique({ where: { id } });
      if (!stockCard) throw new NotFoundException('Stok kart? bulunamad?.');

      const previousStock = this.roundQuantity(Number(stockCard.stockQuantity));
      const nextStock = this.roundQuantity(type === 'IN' ? previousStock + quantity : previousStock - quantity);
      if (nextStock < 0) throw new BadRequestException('Stok sıfırın altına düşemez.');

      const purchasePrice = this.optionalNumber(body.purchasePrice);
      const packageContent = Number(stockCard.packageContent) > 0 ? Number(stockCard.packageContent) : 1;
      const updateData: Prisma.StockCardUpdateInput = {
        stockQuantity: nextStock,
        lastMovementAt: new Date(),
        supplierName: this.optionalString(body.supplierName) ?? stockCard.supplierName,
      };
      if (type === 'IN' && purchasePrice !== undefined) {
        updateData.purchasePrice = purchasePrice;
        updateData.automaticUnitCost = this.calculateUnitCost(
          purchasePrice,
          packageContent,
          Boolean(stockCard.manualUnitCostEnabled),
          Number(stockCard.manualUnitCost),
        ) ?? 0;
      }

      const saved = await tx.stockCard.update({ where: { id }, data: updateData });
      await tx.stockMovement.create({
        data: {
          stockCardId: id,
          type,
          quantity,
          unit: stockCard.unit,
          previousStock,
          nextStock,
          reason: this.optionalString(body.reason),
          supplierName: this.optionalString(body.supplierName),
          documentNo: this.optionalString(body.documentNo),
          paymentStatus: this.optionalString(body.paymentStatus),
          note: this.optionalString(body.note),
        },
      });

      return saved;
    });

    this.products.broadcastStockCardUpdate([id]).catch((err) =>
      this.logger.warn(`Stok hareketi sonrası platform yayını hatası: ${String(err)}`),
    );

    return this.serialize(updated, userRole);
  }

  async listMovementsReport(query: Record<string, string>, userRole?: string) {
    if (userRole !== 'OWNER') throw new BadRequestException('Bu raporu sadece sistem sahibi görebilir.');

    const dateFrom = query.dateFrom ? new Date(query.dateFrom) : new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const dateTo = query.dateTo ? new Date(query.dateTo + 'T23:59:59') : new Date();
    const typeFilter = query.type && query.type !== 'all' ? query.type : null;
    const limit = Math.min(Number(query.limit ?? 200), 500);

    const base = `
      SELECT
        sm.id,
        sm.type,
        sm.quantity::float AS "quantity",
        sm.unit,
        sm.previous_stock::float AS "previousStock",
        sm.next_stock::float AS "nextStock",
        COALESCE(sm.note, sm.reason) AS reason,
        sm.reference_type AS "referenceType",
        sm.reference_id AS "referenceId",
        sm.created_at AS "createdAt",
        COALESCE(sc.name, p.product_name, tv.product_name) AS "itemName",
        COALESCE(sc.barcode, p.barcode, tv.barcode) AS "barcode",
        sc.id AS "stockCardId",
        p.id AS "productId",
        rs.sale_number AS "saleNumber",
        rc.name AS "customerName",
        rs.channel AS "channel",
        u.name AS "createdByName"
      FROM stock_movements sm
      LEFT JOIN stock_cards sc ON sc.id = sm.stock_card_id
      LEFT JOIN products p ON p.id = sm.product_id
      LEFT JOIN trendyol_product_variants tv ON tv.id = sm.variant_id
      LEFT JOIN retail_sales rs ON sm.reference_type IN ('SALE','RETAIL_SALE') AND sm.reference_id ~ '^[0-9]+$' AND rs.id = CASE WHEN sm.reference_id ~ '^[0-9]+$' THEN sm.reference_id::bigint ELSE NULL END
      LEFT JOIN retail_customers rc ON rc.id = rs.customer_id
      LEFT JOIN users u ON u.id = sm.created_by_id
    `;

    let rows: Array<Record<string, unknown>>;
    if (typeFilter) {
      rows = await this.prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(
        base + ` WHERE sm.created_at BETWEEN $1 AND $2 AND sm.type = $3 ORDER BY sm.created_at DESC LIMIT $4`,
        dateFrom, dateTo, typeFilter, limit,
      );
    } else {
      rows = await this.prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(
        base + ` WHERE sm.created_at BETWEEN $1 AND $2 ORDER BY sm.created_at DESC LIMIT $3`,
        dateFrom, dateTo, limit,
      );
    }

    return rows;
  }

  async listMovements(id: number, userRole?: string) {
    if (userRole !== 'OWNER') {
      throw new BadRequestException('Stok hareket geçmişini sadece sistem sahibi görebilir.');
    }
    await this.ensureStockCard(id);
    const movements = await this.prisma.stockMovement.findMany({
      where: { stockCardId: id },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    return movements.map((item) => ({
      ...item,
      quantity: Number(item.quantity),
      previousStock: Number(item.previousStock),
      nextStock: Number(item.nextStock),
    }));
  }

  async remove(id: number, hardDelete = false) {
    const stockCard = await this.ensureStockCard(id);
    if (this.isProtectedCompositeStockCard(stockCard)) {
      throw new BadRequestException('Ağaç gövde kritik üretim stok kartıdır; pasife alınamaz veya silinemez.');
    }
    if (hardDelete) {
      if (!this.isTestStockCard(stockCard)) {
        throw new BadRequestException('Kalıcı silme sadece deneme/test stok kartları için yapılabilir. Gerçek stok kartları pasife alınır.');
      }

      await this.prisma.$transaction(async (tx) => {
        await tx.stockMovement.deleteMany({ where: { stockCardId: id } });
        await tx.stockCountItem.deleteMany({ where: { stockCardId: id } });
        await tx.stockUsageLog.deleteMany({ where: { stockCardId: id } });
        await tx.stockCardImage.deleteMany({ where: { stockCardId: id } });
        await tx.productCostItem.updateMany({ where: { stockCardId: id }, data: { stockCardId: null } });
        await tx.productPotItem.updateMany({ where: { stockCardId: id }, data: { stockCardId: null } });
        await tx.productionPotOption.updateMany({ where: { stockCardId: id }, data: { stockCardId: null } });
        await tx.productionTemplateComponent.updateMany({ where: { stockCardId: id }, data: { stockCardId: null } });
        await tx.recipeItem.deleteMany({ where: { stockCardId: id } });
        await tx.stockCard.delete({ where: { id } });
      });

      return { ok: true, deleted: true };
    }

    return this.serialize(await this.prisma.stockCard.update({
      where: { id },
      data: { status: 'PASSIVE' },
    }));
  }

  async trendyolCategories() {
    const credentials = await this.integrationCenter.runtimeCredentials('TRENDYOL');
    const adapter = new TrendyolAdapter(credentials);
    return adapter.fetchCategories();
  }

  async trendyolPublish(id: number, body: unknown, companyCode = 'ERHAN') {
    try {
      return await this.trendyolPublishInner(id, body, companyCode);
    } catch (error) {
      // Doğrulama hataları (400/404) olduğu gibi gitsin; beklenmeyen hata "Internal server error" yerine sebebiyle dönsün
      if (error instanceof BadRequestException || error instanceof NotFoundException) throw error;
      const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      this.logger.error(`Trendyol gönderimi başarısız (stok kartı ${id}, ${companyCode}): ${message}`, error instanceof Error ? error.stack : undefined);
      return { ok: false, status: 'FAILED', message: `Trendyol gönderimi sırasında hata: ${message.slice(0, 500)}` };
    }
  }

  private async trendyolPublishInner(id: number, body: unknown, companyCode: string) {
    // Ek görseller de gönderilsin (önceden sadece imagePath okunuyordu; görseli ek görsellerde olan kart görselsiz gidiyordu)
    const stockCard = await this.prisma.stockCard.findUnique({ where: { id }, include: { images: true } });
    if (!stockCard) throw new NotFoundException('Stok kartı bulunamadı.');
    const data = (body ?? {}) as Record<string, unknown>;

    const barcode = String(data.barcode ?? stockCard.barcode ?? '').trim();
    if (!barcode) throw new BadRequestException('Trendyol gönderimi için barkod zorunludur.');

    const categoryId = Number(data.categoryId);
    if (!categoryId) throw new BadRequestException('Trendyol kategori ID zorunludur.');

    const salePrice = Number(data.salePrice ?? stockCard.salePrice ?? 0);
    if (!salePrice) throw new BadRequestException('Satış fiyatı sıfır olamaz.');

    const images = this.buildPublicImageUrls(stockCard);
    if (!images.length) throw new BadRequestException('Trendyol en az 1 ürün görseli istiyor. Stok kartına görsel ekleyip tekrar deneyin.');
    const description = String(data.description ?? stockCard.description ?? stockCard.shortDescription ?? '').trim();
    if (description.length < 20) {
      throw new BadRequestException('Trendyol için ürün açıklaması zorunlu (en az 20 karakter). Açıklama alanını doldurup tekrar gönderin.');
    }

    const payload = {
      barcode,
      productName: String(data.productName ?? stockCard.name ?? '').trim(),
      modelCode: String(data.modelCode ?? stockCard.model ?? stockCard.sku ?? barcode).trim(),
      categoryId,
      stockQuantity: Number(stockCard.stockQuantity ?? 0),
      salePrice,
      listPrice: Number(data.listPrice ?? salePrice),
      description,
      color: String(data.color ?? stockCard.color ?? 'Çok Renkli').trim(),
      flowerType: String(data.flowerType ?? stockCard.leafFlowerType ?? '').trim(),
      vatRate: Number(data.vatRate ?? 20),
      desi: Number(data.desi ?? 1),
      images,
    };

    // Barkod veya model kodu kaydedilmemişse veritabanına yaz
    if (!stockCard.barcode || !stockCard.model) {
      await this.prisma.stockCard.update({
        where: { id },
        data: {
          ...(stockCard.barcode ? {} : { barcode }),
          ...(stockCard.model ? {} : { model: payload.modelCode }),
        },
      });
    }


    const credentials = await this.integrationCenter.runtimeCredentials('TRENDYOL', companyCode);
    const adapter = new TrendyolAdapter(credentials);
    return adapter.pushProduct(payload);
  }

  private buildPublicImageUrls(stockCard: { images?: Array<{ filePath: string; isMain: boolean }> | null; imagePath?: string | null }): string[] {
    const baseUrl = (process.env.PUBLIC_BASE_URL ?? process.env.NEXT_PUBLIC_API_BASE_URL ?? 'https://api.erhanflowers.com').replace(/\/+$/, '');
    const images = [...(stockCard.images ?? [])].sort((a, b) => Number(b.isMain) - Number(a.isMain));
    const paths: string[] = images.map((img) => img.filePath);
    if (stockCard.imagePath && !paths.includes(stockCard.imagePath)) paths.unshift(stockCard.imagePath);
    return paths
      .filter(Boolean)
      .map((p) => (p.startsWith('http') ? p : `${baseUrl}/uploads/${p.replace(/^\//, '')}`));
  }

  private normalize(payload: unknown): StockCardPayload {
    const body = (payload ?? {}) as Record<string, unknown>;
    return {
      name: this.optionalString(body.name),
      sku: this.optionalString(body.sku) || null,
      category: this.optionalString(body.category) || null,
      color: this.optionalString(body.color) || null,
      model: this.optionalString(body.model) || null,
      size: this.optionalString(body.size) || null,
      productFamily: this.optionalString(body.productFamily ?? body.product_family) || null,
      productType: this.optionalString(body.productType ?? body.product_type) || null,
      height: this.optionalString(body.height) || null,
      width: this.optionalString(body.width) || null,
      potType: this.optionalString(body.potType ?? body.pot_type) || null,
      potColor: this.optionalString(body.potColor ?? body.pot_color) || null,
      potSize: this.optionalString(body.potSize ?? body.pot_size) || null,
      trunkType: this.optionalString(body.trunkType ?? body.trunk_type) || null,
      leafFlowerType: this.optionalString(body.leafFlowerType ?? body.leaf_flower_type) || null,
      brand: this.optionalString(body.brand) || null,
      oldModelCode: this.optionalString(body.oldModelCode ?? body.old_model_code) || null,
      barcode: this.optionalString(body.barcode) || null,
      salePrice: this.optionalNumber(body.salePrice ?? body.sale_price),
      warehouse: this.optionalString(body.warehouse) || null,
      shelfLocation: this.optionalString(body.shelfLocation ?? body.shelf_location) || null,
      shortDescription: this.optionalString(body.shortDescription ?? body.short_description) || null,
      technicalSpecs: this.optionalString(body.technicalSpecs ?? body.technical_specs) || null,
      seoTitle: this.optionalString(body.seoTitle ?? body.seo_title) || null,
      metaDescription: this.optionalString(body.metaDescription ?? body.meta_description) || null,
      imagePath: this.optionalString(body.imagePath ?? body.image_path) || null,
      description: this.optionalString(body.description) || null,
      criticalStockLevel: this.optionalNumber(body.criticalStockLevel ?? body.critical_stock_level),
      supplierName: this.optionalString(body.supplierName ?? body.supplier_name) || null,
      purchaseUnit: this.optionalString(body.purchaseUnit ?? body.purchase_unit),
      purchaseQuantity: this.optionalNumber(body.purchaseQuantity ?? body.purchase_quantity),
      unit: this.optionalString(body.unit),
      packageContent: this.optionalNumber(body.packageContent ?? body.package_content),
      purchasePrice: this.optionalNumber(body.purchasePrice ?? body.purchase_price),
      manualUnitCostEnabled: this.optionalBoolean(body.manualUnitCostEnabled ?? body.manual_unit_cost_enabled),
      manualUnitCost: this.optionalNumber(body.manualUnitCost ?? body.manual_unit_cost),
      stockQuantity: this.optionalNumber(body.stockQuantity ?? body.stock_quantity),
      status: body.status === 'PASSIVE' ? 'PASSIVE' : body.status === 'ACTIVE' ? 'ACTIVE' : undefined,
    };
  }

  private optionalString(value: unknown) {
    if (value === undefined || value === null) return undefined;
    return String(value).trim();
  }

  private optionalNumber(value: unknown) {
    if (value === undefined || value === null || value === '') return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }

  private optionalBoolean(value: unknown) {
    if (value === undefined || value === null || value === '') return undefined;
    return value === true || value === 'true' || value === '1' || value === 1;
  }

  private hasField(body: Record<string, unknown>, ...keys: string[]) {
    return keys.some((key) => Object.prototype.hasOwnProperty.call(body, key));
  }

  private async ensureStockIdentity(tx: any, data: StockCardPayload) {
    const sku = data.sku || await this.nextSku(tx, data);
    const model = data.model && !/^STOK-\d+$/i.test(data.model) ? data.model : await this.nextStockModel(tx);
    const barcode = data.barcode || await this.nextStockBarcode(tx);

    if (!sku || !model || !barcode) {
      throw new BadRequestException('Stok kodu, model kodu ve barkod olusmadan stok karti kaydedilemez.');
    }

    const duplicate = await tx.stockCard.findFirst({
      where: { OR: [{ sku }, { model }, { barcode }] },
      select: { id: true, sku: true, model: true, barcode: true },
    });
    if (duplicate) {
      throw new BadRequestException('Stok kodu, model kodu veya barkod baska bir stok kartinda kullaniliyor.');
    }

    return { sku, model, barcode };
  }

  private async nextSku(tx: any, data: StockCardPayload) {
    const prefix = this.stockCodePrefix(data);
    if (!prefix) {
      throw new BadRequestException('Bu ürün tipi için stok kodu ön eki tanımlı değil. Lütfen kategori ve ürün tipini seçin.');
    }

    const existing = await tx.stockCard.findMany({
      where: { sku: { startsWith: `${prefix}-` } },
      select: { sku: true },
    });
    const maxFromDb = existing.reduce((max: number, item: { sku: string | null }) => {
      const match = String(item.sku ?? '').match(new RegExp(`^${prefix}-(\\d{4,})$`));
      return match ? Math.max(max, Number(match[1])) : max;
    }, 0);
    const maxFromFolders = this.maxFolderSequence(prefix);
    const next = Math.max(maxFromDb, maxFromFolders) + 1;
    return `${prefix}-${String(next).padStart(4, '0')}`;
  }

  private async nextStockModel(tx: any) {
    const existing = await tx.stockCard.findMany({
      where: { model: { startsWith: 'STK-' } },
      select: { model: true },
    });
    const max = existing.reduce((current: number, item: { model: string | null }) => {
      const match = String(item.model ?? '').match(/^STK-(\d{6})$/);
      return match ? Math.max(current, Number(match[1])) : current;
    }, 0);
    return `STK-${String(max + 1).padStart(6, '0')}`;
  }

  private async nextStockBarcode(tx: any) {
    const existing = await tx.stockCard.findMany({
      where: { barcode: { not: null } },
      select: { barcode: true },
    });
    const maxFromDb = existing.reduce((current: number, item: { barcode: string | null }) => {
      const value = Number(item.barcode);
      return Number.isFinite(value) ? Math.max(current, value) : current;
    }, 869900000000000);
    const maxFromFolders = this.maxFolderBarcode();
    return String(Math.max(maxFromDb, maxFromFolders) + 1);
  }

  private stockCodePrefix(data: StockCardPayload) {
    const text = this.normalizeText(`${data.category ?? ''} ${data.productFamily ?? ''} ${data.productType ?? ''} ${data.name ?? ''}`);
    if (this.isStoneText(text)) return 'TAS';
    if ((text.includes('separator') || text.includes('seperator')) && text.includes('saksi')) return 'SEP';
    if (text.includes('mdf') && text.includes('saksi')) return 'MDF';
    if (text.includes('metal') && text.includes('saksi')) return 'MSK';
    if ((text.includes('plastik') || text.includes('lale') || text.includes('lotus')) && text.includes('saksi')) return 'PSK';
    if (text.includes('saksi')) return 'MSK';
    if (text.includes('bambu') && text.includes('govde')) return 'BMG';
    if (text.includes('govde')) return 'GOV';
    if (text.includes('sarmas') || text.includes('cit')) return 'SRM';
    if (text.includes('yaprak')) return 'YAP';
    if (text.includes('demet') || text.includes('cicek') || text.includes('gul') || text.includes('sakayik')) return 'DMT';
    if (text.includes('silikon') || text.includes('yardimci') || /\blif\w*/.test(text)) return 'YRD';
    return 'STK';
  }

  private isStoneStock(data: StockCardPayload) {
    return this.isStoneText(this.normalizeText(`${data.category ?? ''} ${data.productFamily ?? ''} ${data.productType ?? ''} ${data.name ?? ''}`));
  }

  private isStoneText(text: string) {
    return (
      text.includes('tas') ||
      text.includes('dolomit') ||
      text.includes('cakil') ||
      text.includes('dere tasi') ||
      text.includes('mermer kirigi') ||
      text.includes('dekoratif tas')
    );
  }

  private maxFolderSequence(prefix: string) {
    return this.stockImageFolders().reduce((max, name) => {
      const match = name.match(new RegExp(`^${prefix}-(\\d{4,})_`));
      return match ? Math.max(max, Number(match[1])) : max;
    }, 0);
  }

  private maxFolderBarcode() {
    return this.stockImageFolders().reduce((max, name) => {
      const match = name.match(/^[A-Z]{2,5}-\d{4,}_(\d{13,15})_/);
      return match ? Math.max(max, Number(match[1])) : max;
    }, 869900000000000);
  }

  private stockImageFolders() {
    const roots = [stockImageRoot(), ...stockImageFallbackRoots()];
    return roots.flatMap((root) => {
      if (!fs.existsSync(root)) return [];
      return fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    });
  }

  private normalizeText(value: string) {
    return value
      .toLocaleLowerCase('tr-TR')
      .replaceAll('\u0131', 'i')
      .replaceAll('\u011f', 'g')
      .replaceAll('\u00fc', 'u')
      .replaceAll('\u015f', 's')
      .replaceAll('\u00f6', 'o')
      .replaceAll('\u00e7', 'c')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
  }

  // Diğer servislerin (ör. Ortak Stok) stok kartı görselini ekrandaki ile aynı adrese çevirmesi için
  publicImagePath(path?: unknown) {
    return this.normalizePublicImagePath(path) ?? null;
  }

  private normalizePublicImagePath(path?: unknown) {
    const value = this.optionalString(path);
    if (!value) return value;
    if (/^https?:\/\//i.test(value)) return value;

    const stockRoot = stockImageRoot();
    const normalizedValue = value.replace(/\\/g, '/');
    const normalizedStockRoot = stockRoot.replace(/\\/g, '/').replace(/\/+$/g, '');
    if (normalizedValue.toLocaleLowerCase('tr-TR').startsWith(normalizedStockRoot.toLocaleLowerCase('tr-TR'))) {
      const relative = normalizedValue.slice(normalizedStockRoot.length).replace(/^\/+/g, '');
      return `/stock-images/${relative}`;
    }

    if (normalizedValue.startsWith('/uploads/stock-cards/legacy/')) {
      const resolved = this.resolveLegacyUploadPath(value);
      if (resolved) return resolved;
    }

    if (normalizedValue.startsWith('/uploads/stock-cards/')) {
      return normalizedValue.replace(/^\/uploads\/stock-cards\//, '/stock-images/stock-cards/');
    }

    return value;
  }

  private resolveLegacyUploadPath(publicPath: string) {
    const prefix = '/uploads/stock-cards/legacy/';
    const relative = publicPath.slice(prefix.length);
    const [folderName, ...fileParts] = relative.split('/');
    const fileName = fileParts.join('/');
    if (!folderName || !fileName) return null;

    const directPath = join(process.cwd(), 'uploads', 'stock-cards', 'legacy', folderName, fileName);
    if (fs.existsSync(directPath)) return `/stock-images/stock-cards/legacy/${folderName}/${fileName}`;

    const skuPrefix = folderName.split('_')[0];
    if (!skuPrefix) return null;
    const legacyRoots = [
      { root: join(process.cwd(), 'uploads', 'stock-cards', 'legacy'), publicPrefix: '/stock-images/stock-cards/legacy' },
      ...stockImageFallbackRoots().map((root) => ({ root, publicPrefix: '/stock-images' })),
    ];

    for (const { root: legacyRoot, publicPrefix } of legacyRoots) {
      if (!fs.existsSync(legacyRoot)) continue;
      const matchingFolder = fs
        .readdirSync(legacyRoot, { withFileTypes: true })
        .find((entry) => entry.isDirectory() && entry.name.toLocaleLowerCase('tr-TR').startsWith(`${skuPrefix.toLocaleLowerCase('tr-TR')}_`));
      if (!matchingFolder) continue;

      const matchedPath = join(legacyRoot, matchingFolder.name, fileName);
      if (fs.existsSync(matchedPath)) return `${publicPrefix}/${matchingFolder.name}/${fileName}`;
    }

    return null;
  }

  private stockImageFolderName(stockCard: Record<string, unknown>) {
    const parts = [stockCard.sku, stockCard.barcode, stockCard.name]
      .map((value) => this.optionalString(value))
      .filter((value, index, all): value is string => Boolean(value) && all.indexOf(value) === index);

    return this.safeLegacyPathSegment(parts.join('_') || `STOK_${stockCard.id ?? ''}`);
  }

  private ensureStockImageFolder(stockCard: Record<string, unknown>) {
    const folderName = this.stockImageFolderName(stockCard);
    const destination = join(stockImageRoot(), folderName);
    fs.mkdirSync(destination, { recursive: true });
    return destination;
  }

  private safeLegacyPathSegment(value: string) {
    const cleaned = value
      .toLocaleUpperCase('tr-TR')
      .replaceAll('\u0130', 'I')
      .replaceAll('\u0131', 'I')
      .replaceAll('\u011e', 'G')
      .replaceAll('\u011f', 'G')
      .replaceAll('\u00dc', 'U')
      .replaceAll('\u00fc', 'U')
      .replaceAll('\u015e', 'S')
      .replaceAll('\u015f', 'S')
      .replaceAll('\u00d6', 'O')
      .replaceAll('\u00f6', 'O')
      .replaceAll('\u00c7', 'C')
      .replaceAll('\u00e7', 'C')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '');

    return cleaned || 'STOK_KARTI';
  }

  private safePathSegment(value: string) {
    const cleaned = value
      .toLocaleLowerCase('tr-TR')
      .replaceAll('\u0131', 'i')
      .replaceAll('\u011f', 'g')
      .replaceAll('\u00fc', 'u')
      .replaceAll('\u015f', 's')
      .replaceAll('\u00f6', 'o')
      .replaceAll('\u00e7', 'c')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return cleaned || 'stok-karti';
  }

  private calculateUnitCost(purchasePrice?: number, packageContent?: number, manualEnabled?: boolean, manualUnitCost?: number) {
    if (manualEnabled) return Math.round((manualUnitCost ?? 0) * 10000) / 10000;
    if (purchasePrice === undefined && packageContent === undefined) return undefined;
    const price = purchasePrice ?? 0;
    const content = packageContent && packageContent > 0 ? packageContent : 1;
    return Math.round((price / content) * 10000) / 10000;
  }

  private roundQuantity(value: number) {
    return Math.round((Number(value) + Number.EPSILON) * 1000) / 1000;
  }

  private async propagatePriceToLinkedCostDrafts(stockCardId: number, updatedStockCard: { purchasePrice: Prisma.Decimal; packageContent: Prisma.Decimal; automaticUnitCost: Prisma.Decimal; manualUnitCostEnabled?: boolean; manualUnitCost?: Prisma.Decimal }) {
    // Bu stok kartını kullanan onaylı maliyet taslakları
    const drafts = await this.prisma.productCostDraft.findMany({
      where: {
        status: 'APPROVED',
        OR: [
          { items: { some: { stockCardId, source: { not: 'MANUAL' } } } },
          { pots: { some: { stockCardId, source: { not: 'MANUAL' } } } },
        ],
      },
      include: {
        variant: { select: { id: true, barcode: true, currentModelCode: true, stockQuantity: true, product: { select: { barcode: true, trendyolBarcode: true, modelCode: true } } } },
        items: { include: { stockCard: { select: { id: true, purchasePrice: true, packageContent: true, automaticUnitCost: true, manualUnitCostEnabled: true, manualUnitCost: true } } } },
        pots: { include: { stockCard: { select: { id: true, purchasePrice: true, packageContent: true, automaticUnitCost: true, manualUnitCostEnabled: true, manualUnitCost: true } } } },
      },
    });

    if (drafts.length === 0) return;
    this.logger.log(`Stok kartı ${stockCardId} fiyat değişikliği → ${drafts.length} onaylı taslak güncelleniyor`);

    const newUnitCost = Number(updatedStockCard.manualUnitCostEnabled)
      ? Number(updatedStockCard.manualUnitCost ?? 0)
      : (() => {
          const stored = Number(updatedStockCard.automaticUnitCost);
          if (stored > 0) return stored;
          const pkg = Number(updatedStockCard.packageContent);
          const price = Number(updatedStockCard.purchasePrice);
          return price > 0 && pkg > 0 ? price / pkg : 0;
        })();

    for (const draft of drafts) {
      const round = (v: number) => Math.round(v * 100) / 100;

      const stockUnitCostOf = (sc: { purchasePrice: Prisma.Decimal; packageContent: Prisma.Decimal; automaticUnitCost: Prisma.Decimal; manualUnitCostEnabled?: boolean | null; manualUnitCost?: Prisma.Decimal | null } | null, cardId: number) => {
        if (!sc) return 0;
        if (cardId === stockCardId) return newUnitCost;
        if (sc.manualUnitCostEnabled) return Number(sc.manualUnitCost ?? 0);
        const stored = Number(sc.automaticUnitCost);
        if (stored > 0) return stored;
        const pkg = Number(sc.packageContent);
        const price = Number(sc.purchasePrice);
        return price > 0 && pkg > 0 ? price / pkg : 0;
      };

      const totalCost = round(
        (draft.items ?? []).reduce((sum, item) => {
          if (item.isActive === false) return sum;
          const unitCost = item.source === 'MANUAL' ? Number(item.manualUnitCost ?? 0) : stockUnitCostOf(item.stockCard as any, item.stockCardId ?? 0);
          return sum + Number(item.quantity ?? 0) * unitCost;
        }, 0) +
        (draft.pots ?? []).reduce((sum, item) => {
          const unitCost = item.source === 'MANUAL' ? Number(item.manualUnitCost ?? 0) : stockUnitCostOf(item.stockCard as any, item.stockCardId ?? 0);
          return sum + Number(item.quantity ?? 0) * unitCost;
        }, 0),
      );

      const vatPercent = Number(draft.vatPercent ?? 20);
      const marginPercent = Number(draft.profitMarginPercent ?? 45);
      const vatIncludedCost = totalCost * (1 + vatPercent / 100);
      const newSalePrice = round(vatIncludedCost * (1 + marginPercent / 100));

      await this.prisma.productCostDraft.update({
        where: { id: draft.id },
        data: { salePrice: newSalePrice },
      });

      const variant = draft.variant;
      if (!variant) continue;

      const broadcastBarcode = variant.product?.barcode ?? variant.barcode;
      const broadcastModel = variant.product?.modelCode ?? variant.currentModelCode;
      if (!broadcastBarcode && !broadcastModel) continue;

      await this.products.broadcastPriceStockPublic({
        barcode: broadcastBarcode,
        modelCode: broadcastModel,
        marketPrice: newSalePrice,
        stockQuantity: Number(variant.stockQuantity ?? 0),
      }).catch((err) => this.logger.warn(`Platform yayın hatası (variant ${variant.id}): ${String(err)}`));

      this.logger.log(`Variant ${variant.id} (${broadcastBarcode ?? broadcastModel}): yeni satış fiyatı ${newSalePrice} TL → platformlara gönderildi`);
    }
  }

  private serialize(stockCard: {
    purchasePrice: Prisma.Decimal;
    purchaseUnit?: string;
    purchaseQuantity?: Prisma.Decimal;
    packageContent: Prisma.Decimal;
    manualUnitCostEnabled?: boolean;
    manualUnitCost?: Prisma.Decimal;
    automaticUnitCost: Prisma.Decimal;
    stockQuantity: Prisma.Decimal;
    criticalStockLevel?: Prisma.Decimal;
    salePrice?: Prisma.Decimal;
  } & Record<string, unknown>, userRole?: string) {
    const images = Array.isArray(stockCard.images)
      ? stockCard.images.map((image) => ({
          ...(image as Record<string, unknown>),
          filePath: this.normalizePublicImagePath((image as Record<string, unknown>).filePath),
        }))
      : stockCard.images;
    const imagePath = this.normalizePublicImagePath(stockCard.imagePath);

    if (userRole === 'STAFF') {
      return cleanMojibakeDeep({
        ...stockCard,
        imagePath,
        images,
        purchasePrice: Number(stockCard.purchasePrice),
        purchaseUnit: stockCard.purchaseUnit ?? stockCard.unit,
        purchaseQuantity: Number(stockCard.purchaseQuantity ?? 1),
        packageContent: Number(stockCard.packageContent),
        manualUnitCostEnabled: Boolean(stockCard.manualUnitCostEnabled),
        manualUnitCost: Number(stockCard.manualUnitCost ?? 0),
        automaticUnitCost: Number(stockCard.automaticUnitCost),
        salePrice: Number(stockCard.salePrice ?? 0),
        stockQuantity: null,
        criticalStockLevel: null,
        lastMovementAt: null,
        movements: undefined,
      });
    }

    return cleanMojibakeDeep({
      ...stockCard,
      imagePath,
      images,
      purchasePrice: Number(stockCard.purchasePrice),
      purchaseUnit: stockCard.purchaseUnit ?? stockCard.unit,
      purchaseQuantity: Number(stockCard.purchaseQuantity ?? 1),
      packageContent: Number(stockCard.packageContent),
      manualUnitCostEnabled: Boolean(stockCard.manualUnitCostEnabled),
      manualUnitCost: Number(stockCard.manualUnitCost ?? 0),
      automaticUnitCost: Number(stockCard.automaticUnitCost),
      salePrice: Number(stockCard.salePrice ?? 0),
      stockQuantity: Number(stockCard.stockQuantity),
      criticalStockLevel: Number(stockCard.criticalStockLevel ?? 0),
    });
  }

  private async ensureStockCard(id: number) {
    const stockCard = await this.prisma.stockCard.findUnique({ where: { id } });
    if (!stockCard) throw new NotFoundException('Stok kartı bulunamadı.');
    return stockCard;
  }

  private isTestStockCard(stockCard: { name: string; sku?: string | null; category?: string | null; description?: string | null }) {
    const text = normalize(`${stockCard.name} ${stockCard.sku ?? ''} ${stockCard.category ?? ''} ${stockCard.description ?? ''}`);
    return text.includes('test') || text.includes('deneme');
  }

  private isProtectedCompositeStockCard(stockCard: { id: number; name: string; category?: string | null }) {
    const text = normalize(`${stockCard.name} ${stockCard.category ?? ''}`);
    return stockCard.id === 234 || (text.includes('agac govde') && text.includes('agac govdeleri'));
  }

  async mergeStockCards(sourceId: number, targetId: number) {
    if (sourceId === targetId) throw new BadRequestException('Kaynak ve hedef aynı olamaz.');
    return this.prisma.$transaction(async (tx) => {
      const [source, target] = await Promise.all([
        tx.stockCard.findUnique({ where: { id: sourceId } }),
        tx.stockCard.findUnique({ where: { id: targetId } }),
      ]);
      if (!source) throw new NotFoundException(`Kaynak stok kartı bulunamadı: ${sourceId}`);
      if (!target) throw new NotFoundException(`Hedef stok kartı bulunamadı: ${targetId}`);

      // Tüm referans tabloları kaynaktan hedefe taşı
      await tx.$executeRaw`UPDATE recipe_items SET stock_card_id = ${targetId} WHERE stock_card_id = ${sourceId}`;
      await tx.$executeRaw`UPDATE production_template_components SET stock_card_id = ${targetId} WHERE stock_card_id = ${sourceId}`;
      await tx.$executeRaw`UPDATE production_pot_options SET stock_card_id = ${targetId} WHERE stock_card_id = ${sourceId}`;
      await tx.$executeRaw`UPDATE stock_movements SET stock_card_id = ${targetId} WHERE stock_card_id = ${sourceId}`;
      await tx.$executeRaw`UPDATE stock_usage_logs SET stock_card_id = ${targetId} WHERE stock_card_id = ${sourceId}`;
      await tx.$executeRaw`UPDATE stock_count_items SET stock_card_id = ${targetId} WHERE stock_card_id = ${sourceId}`;
      await tx.$executeRaw`UPDATE retail_sale_items SET stock_card_id = ${targetId} WHERE stock_card_id = ${sourceId}`;
      await tx.$executeRaw`UPDATE product_cost_items SET stock_card_id = ${targetId} WHERE stock_card_id = ${sourceId}`;
      await tx.$executeRaw`UPDATE stock_reservations SET stock_card_id = ${targetId} WHERE stock_card_id = ${sourceId}`;
      await tx.$executeRaw`UPDATE bambu_cost_rules SET leaf_stock_card_id = ${targetId} WHERE leaf_stock_card_id = ${sourceId}`;
      await tx.$executeRaw`UPDATE bambu_cost_rules SET trunk_stock_card_id = ${targetId} WHERE trunk_stock_card_id = ${sourceId}`;
      await tx.$executeRaw`UPDATE product_pot_items SET stock_card_id = ${targetId} WHERE stock_card_id = ${sourceId}`;
      await tx.$executeRaw`UPDATE knowledge_rules SET stock_card_id = ${targetId} WHERE stock_card_id = ${sourceId}`;
      await tx.$executeRaw`UPDATE knowledge_recipe_items SET stock_card_id = ${targetId} WHERE stock_card_id = ${sourceId}`;
      await tx.$executeRaw`UPDATE knowledge_pot_profiles SET stock_card_id = ${targetId} WHERE stock_card_id = ${sourceId}`;

      // Stok miktarlarını hedefte topla
      const newQty = Number(target.stockQuantity) + Number(source.stockQuantity);
      await tx.$executeRaw`UPDATE stock_cards SET stock_quantity = ${newQty}, updated_at = NOW() WHERE id = ${targetId}`;

      // Kaynağın resimlerini sil, sonra kaynağı sil
      await tx.$executeRaw`DELETE FROM stock_card_images WHERE stock_card_id = ${sourceId}`;
      await tx.$executeRaw`DELETE FROM stock_cards WHERE id = ${sourceId}`;

      return tx.stockCard.findUnique({ where: { id: targetId } });
    });
  }

  async getCardsWithoutDriveFolder() {
    return this.prisma.stockCard.findMany({
      where: { status: 'ACTIVE', driveFolderId: null },
      select: {
        id: true,
        name: true,
        sku: true,
        imagePath: true,
        images: { select: { filePath: true, folderName: true, fileName: true }, take: 1 },
      },
      orderBy: { createdAt: 'asc' },
      take: 50,
    });
  }

  async setDriveFolderId(cardId: number, folderId: string) {
    return this.prisma.stockCard.update({
      where: { id: cardId },
      data: { driveFolderId: folderId },
      select: { id: true, driveFolderId: true },
    });
  }

  private handleUniqueError(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new BadRequestException('Bu stok kodu zaten kullanılıyor.');
    }
    throw error;
  }
}

function normalize(value: string) {
  return value.toLocaleLowerCase('tr-TR').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}
