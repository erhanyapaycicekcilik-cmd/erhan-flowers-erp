import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UploadedFile, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { diskStorage, memoryStorage } from 'multer';
import { extname, join } from 'path';
import * as fs from 'fs';
import { Request } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { OwnerGuard } from '../auth/owner.guard';
import { SalesService } from './sales.service';

type AuthenticatedRequest = Request & { user?: { id: number; name: string; email: string; role: string } };

@UseGuards(AuthGuard)
@Controller('sales')
export class SalesController {
  constructor(private readonly sales: SalesService) {}

  @Get('products/gallery')
  productGallery(@Query('q') q = '') {
    return this.sales.productGallery(q);
  }

  @Get('products/search')
  searchProducts(@Query('q') query = '', @Query('category') category = '') {
    return this.sales.searchProducts(query, category);
  }

  @Get('customers/search')
  searchCustomers(@Query('q') query = '', @Query('phone') phone = '') {
    return this.sales.searchCustomers(query || phone);
  }

  @Get('crm/dashboard')
  crmDashboard() { return this.sales.crmDashboard(); }

  @Get('crm/customers')
  crmCustomers(@Query() query: Record<string, string>) { return this.sales.crmCustomers(query); }

  @Get('crm/reports')
  crmReports() { return this.sales.crmReports(); }

  @Get('crm/reminders')
  listReminders() { return this.sales.listReminders(); }

  @Post('crm/reminders')
  createReminder(@Body() body: unknown, @Req() request: AuthenticatedRequest) { return this.sales.createReminder(body, request.user!.id); }

  @Patch('crm/reminders/:id')
  updateReminder(@Param('id') id: string, @Body() body: unknown) { return this.sales.updateReminder(Number(id), body); }

  @Get('crm/sources')
  listSources() { return this.sales.listCustomerSources(); }

  @Post('crm/sources')
  createSource(@Body() body: unknown) { return this.sales.createCustomerSource(body); }

  @Patch('crm/sources/:id')
  updateSource(@Param('id') id: string, @Body() body: unknown) { return this.sales.updateCustomerSource(Number(id), body); }

  @Get('customers/:id')
  getCustomer(@Param('id') id: string) {
    return this.sales.getCustomer(Number(id));
  }

  @Post('customers')
  createCustomer(@Body() body: unknown, @Req() request: AuthenticatedRequest) {
    return this.sales.createCustomer(body, request.user!.id);
  }

  @Get('customer-tags/list')
  listCustomerTags() {
    return this.sales.listCustomerTags();
  }

  @Post('customer-tags')
  createCustomerTag(@Body() body: unknown) {
    return this.sales.createCustomerTag(body);
  }

  @Post('customers/:id/addresses')
  addAddress(@Param('id') id: string, @Body() body: unknown, @Req() request: AuthenticatedRequest) {
    return this.sales.addAddress(Number(id), body, request.user!.id);
  }

  @Post('customers/:id/notes')
  addCustomerNote(@Param('id') id: string, @Body() body: unknown, @Req() request: AuthenticatedRequest) { return this.sales.addCustomerNote(Number(id), body, request.user!.id); }

  @Patch('customers/:id/status')
  updateCustomerStatus(@Param('id') id: string, @Body() body: unknown) { return this.sales.updateCustomerStatus(Number(id), body); }

  @Patch('customers/:id/profile')
  updateCustomerProfile(@Param('id') id: string, @Body() body: unknown) { return this.sales.updateCustomerProfile(Number(id), body); }

  @Post('customers/:id/files')
  addCustomerFile(@Param('id') id: string, @Body() body: unknown, @Req() request: AuthenticatedRequest) { return this.sales.addCustomerFile(Number(id), body, request.user!.id); }

  @Patch('customers/:customerId/addresses/:addressId/default')
  setDefaultAddress(@Param('customerId') customerId: string, @Param('addressId') addressId: string) { return this.sales.setDefaultAddress(Number(customerId), Number(addressId)); }

  @Patch('customer-tags/:id')
  updateCustomerTag(@Param('id') id: string, @Body() body: unknown) { return this.sales.updateCustomerTag(Number(id), body); }

  /** Telefondan "Paylaş → ERP": video/fotoğrafın ekleneceği siparişi ara */
  @Get('share-search')
  shareSearch(@Query('q') q?: string) {
    return this.sales.shareTargetSearch(q ?? '');
  }

  @Get()
  listSales() {
    return this.sales.listSales();
  }

  @Post()
  createSale(@Body() body: unknown, @Req() request: AuthenticatedRequest) {
    return this.sales.createSale(body, request.user!.id);
  }

  @Get('next-number')
  nextSaleNumber() {
    return this.sales.previewNextSaleNumber();
  }

  @Get(':id')
  getSale(@Param('id') id: string) {
    return this.sales.getSale(Number(id));
  }

  @Post(':id/complete')
  completeSale(@Param('id') id: string, @Body() body: { force?: boolean }, @Req() request: AuthenticatedRequest) {
    return this.sales.completeSale(Number(id), request.user!.id, { force: !!body?.force });
  }

  @Post(':id/cancel')
  cancelSale(@Param('id') id: string, @Body() body: { reason?: string }, @Req() request: AuthenticatedRequest) {
    return this.sales.cancelSale(Number(id), body.reason ?? '', request.user!.id);
  }

  /** Tamamlanmış dükkan satışını geri al (stok + kasa geri, satış iptal). Sadece OWNER */
  @Post(':id/void')
  @UseGuards(OwnerGuard)
  voidSale(@Param('id') id: string, @Body() body: { reason?: string }, @Req() request: AuthenticatedRequest) {
    return this.sales.voidCompletedSale(Number(id), body?.reason ?? '', request.user!.id);
  }

  @Post(':id/status')
  updateStatus(@Param('id') id: string, @Body() body: unknown, @Req() request: AuthenticatedRequest) {
    return this.sales.updateStatus(Number(id), body, request.user!.id);
  }

  @Post(':id/proof-photo')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: (_req, _file, cb) => {
          const dest = join(process.cwd(), 'uploads', 'proof-photos');
          fs.mkdirSync(dest, { recursive: true });
          cb(null, dest);
        },
        filename: (_req, file, cb) => {
          cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${extname(file.originalname)}`);
        },
      }),
      limits: { fileSize: 200 * 1024 * 1024 },
    }),
  )
  uploadProofPhoto(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
    @Req() request: AuthenticatedRequest,
    @Query('photoType') photoType?: string,
  ) {
    return this.sales.saveProofPhotoAndMarkReady(Number(id), file, request.user!.id, photoType);
  }

  @Post(':id/proof-photos')
  @UseInterceptors(
    FilesInterceptor('files', 10, {
      storage: diskStorage({
        destination: (_req, _file, cb) => {
          const dest = join(process.cwd(), 'uploads', 'proof-photos');
          fs.mkdirSync(dest, { recursive: true });
          cb(null, dest);
        },
        filename: (_req, file, cb) => {
          cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${extname(file.originalname)}`);
        },
      }),
      limits: { fileSize: 200 * 1024 * 1024 },
    }),
  )
  async uploadProofPhotos(
    @Param('id') id: string,
    @UploadedFiles() files: Express.Multer.File[],
    @Req() request: AuthenticatedRequest,
    @Query('photoType') photoType?: string,
    @Query('keepStatus') keepStatus?: string,
  ) {
    if (!files?.length) throw new BadRequestException('Dosya gelmedi');
    const results = [];
    for (const file of files) {
      const result = await this.sales.saveProofPhotoAndMarkReady(Number(id), file, request.user!.id, photoType, { keepStatus: keepStatus === '1' });
      results.push(result);
    }
    return { uploaded: results.length, results };
  }

  /**
   * Büyük kanıt videosu parça parça (Cloudflare 100 MB istek sınırı: telefon videoları tek seferde reddediliyordu).
   * 1) /proof-chunks/part ile parçalar (≤ 60 MB) → uploads/tmp-chunks/<uploadId>/<index>
   * 2) /proof-chunks/assemble ile birleştirilir ve normal kanıt akışına (kaydet + Hazır) verilir.
   */
  @Post('proof-chunks/part')
  @UseInterceptors(FileInterceptor('chunk', { storage: memoryStorage(), limits: { fileSize: 60 * 1024 * 1024 } }))
  async uploadProofChunk(@UploadedFile() chunk: Express.Multer.File, @Body() body: { uploadId?: string; index?: string }) {
    const uploadId = String(body?.uploadId ?? '');
    const index = Number(body?.index);
    if (!/^[A-Za-z0-9-]{8,64}$/.test(uploadId)) throw new BadRequestException('Geçersiz yükleme kimliği.');
    if (!Number.isInteger(index) || index < 0 || index > 200) throw new BadRequestException('Geçersiz parça sırası.');
    if (!chunk?.buffer?.length) throw new BadRequestException('Parça boş geldi.');
    const dir = join(process.cwd(), 'uploads', 'tmp-chunks', uploadId);
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(join(dir, String(index).padStart(4, '0')), chunk.buffer);
    return { ok: true, index };
  }

  @Post('proof-chunks/assemble')
  async completeProofUpload(
    @Body() body: { uploadId?: string; total?: number; filename?: string; orderId?: number; web?: boolean; photoType?: string; keepStatus?: boolean },
    @Req() request: AuthenticatedRequest,
  ) {
    const uploadId = String(body?.uploadId ?? '');
    const total = Number(body?.total);
    const orderId = Number(body?.orderId);
    if (!/^[A-Za-z0-9-]{8,64}$/.test(uploadId)) throw new BadRequestException('Geçersiz yükleme kimliği.');
    if (!Number.isInteger(total) || total < 1 || total > 200) throw new BadRequestException('Geçersiz parça sayısı.');
    if (!orderId) throw new BadRequestException('Sipariş belirtilmedi.');
    const dir = join(process.cwd(), 'uploads', 'tmp-chunks', uploadId);
    const parts = Array.from({ length: total }, (_, i) => join(dir, String(i).padStart(4, '0')));
    const missing = parts.filter((p) => !fs.existsSync(p)).length;
    if (missing) throw new BadRequestException(`${missing} parça eksik geldi; videoyu tekrar gönderin.`);

    const destDir = join(process.cwd(), 'uploads', 'proof-photos');
    await fs.promises.mkdir(destDir, { recursive: true });
    const ext = (extname(String(body?.filename ?? '')) || '.mp4').toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 6) || '.mp4';
    const filename = `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
    const target = join(destDir, filename);
    const out = fs.createWriteStream(target);
    try {
      for (const part of parts) {
        await new Promise<void>((resolve, reject) => {
          const rs = fs.createReadStream(part);
          rs.on('error', reject);
          rs.on('end', () => resolve());
          rs.pipe(out, { end: false });
        });
      }
    } finally {
      await new Promise<void>((resolve) => out.end(() => resolve()));
      await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
    // Yarım kalmış eski yüklemeleri temizle (1 günden eski)
    const tmpRoot = join(process.cwd(), 'uploads', 'tmp-chunks');
    for (const d of await fs.promises.readdir(tmpRoot).catch(() => [] as string[])) {
      const st = await fs.promises.stat(join(tmpRoot, d)).catch(() => null);
      if (st && Date.now() - st.mtimeMs > 86400000) await fs.promises.rm(join(tmpRoot, d), { recursive: true, force: true }).catch(() => undefined);
    }

    const file = { filename, path: target };
    const result = body?.web
      ? await this.sales.saveWebOrderProofAndMarkReady(orderId, file, request.user!.id, body?.photoType, { keepStatus: !!body?.keepStatus })
      : await this.sales.saveProofPhotoAndMarkReady(orderId, file, request.user!.id, body?.photoType, { keepStatus: !!body?.keepStatus });
    return { uploaded: 1, results: [result] };
  }

  /** Web sitesi siparişi (web_orders.id) için kanıt videosu/fotoğrafı */
  @Post('web-orders/:id/proof-photos')
  @UseInterceptors(
    FilesInterceptor('files', 10, {
      storage: diskStorage({
        destination: (_req, _file, cb) => {
          const dest = join(process.cwd(), 'uploads', 'proof-photos');
          fs.mkdirSync(dest, { recursive: true });
          cb(null, dest);
        },
        filename: (_req, file, cb) => {
          cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${extname(file.originalname)}`);
        },
      }),
      limits: { fileSize: 200 * 1024 * 1024 },
    }),
  )
  async uploadWebOrderProofPhotos(
    @Param('id') id: string,
    @UploadedFiles() files: Express.Multer.File[],
    @Req() request: AuthenticatedRequest,
    @Query('photoType') photoType?: string,
    @Query('keepStatus') keepStatus?: string,
  ) {
    if (!files?.length) throw new BadRequestException('Dosya gelmedi');
    const results = [];
    for (const file of files) {
      results.push(await this.sales.saveWebOrderProofAndMarkReady(Number(id), file, request.user!.id, photoType, { keepStatus: keepStatus === '1' }));
    }
    return { uploaded: results.length, results };
  }

  @Post(':id/payments')
  addPayment(@Param('id') id: string, @Body() body: unknown, @Req() request: AuthenticatedRequest) {
    return this.sales.addPayment(Number(id), body, request.user!.id);
  }

  @Patch(':id/staff-note')
  updateStaffNote(@Param('id') id: string, @Body() body: { note: string }) {
    return this.sales.updateStaffNote(Number(id), body.note ?? '');
  }

  @Get(':id/print/address-label')
  addressLabel(@Param('id') id: string, @Query('preview') preview: string | undefined, @Req() request: AuthenticatedRequest) {
    return this.sales.printData(Number(id), 'ADDRESS_LABEL_10X15', request.user!.id, { recordPrint: preview !== '1' });
  }

  @Get(':id/print/delivery-form')
  deliveryForm(@Param('id') id: string, @Query('preview') preview: string | undefined, @Req() request: AuthenticatedRequest) {
    return this.sales.printData(Number(id), 'DELIVERY_FORM_A5', request.user!.id, { recordPrint: preview !== '1' });
  }

  @Get(':id/print/order-form')
  orderForm(@Param('id') id: string, @Query('preview') preview: string | undefined, @Req() request: AuthenticatedRequest) {
    return this.sales.printData(Number(id), 'ORDER_FORM_A4', request.user!.id, { recordPrint: preview !== '1' });
  }

  @Get('proof-photos/archive')
  proofPhotoArchive(@Query() query: { customerName?: string; saleNumber?: string; productName?: string; barcode?: string; channel?: string; dateFrom?: string; dateTo?: string; limit?: string }) {
    return this.sales.searchProofPhotoArchive({ ...query, limit: query.limit ? Number(query.limit) : undefined });
  }

  @Delete('proof-photos/:photoId')
  deleteProofPhoto(@Param('photoId') photoId: string) {
    return this.sales.deleteProofPhoto(Number(photoId));
  }

}
