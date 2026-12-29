import { Body, Controller, Get, Post, Query, Req, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Request } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { OwnerGuard } from '../auth/owner.guard';
import { PhotoProductService } from './photo-product.service';

type AuthenticatedRequest = Request & { user?: { id: number } };

@UseGuards(AuthGuard, OwnerGuard)
@Controller('photo-product')
export class PhotoProductController {
  constructor(private readonly service: PhotoProductService) {}

  /** Fotoğrafı saklar, yapay zekâ ile tanır, ERP'deki benzer kayıtları getirir (stok/fiyat değiştirmez) */
  @Post('recognize')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 15 * 1024 * 1024 } }))
  recognize(@UploadedFile() file: Express.Multer.File | undefined) {
    return this.service.recognize(file);
  }

  @Get('search')
  search(@Query('q') q?: string) {
    return this.service.search(q ?? '');
  }

  @Get('recent')
  recent() {
    return this.service.recent();
  }

  /** Var olan stok kartının / ilanın sayılan adedini yazar */
  @Post('count')
  count(@Body() body: unknown, @Req() request: AuthenticatedRequest) {
    return this.service.count(body, request.user!.id);
  }

  /** Yeni ürün: stok kartı + (publish ise) sitede satış */
  @Post('create')
  create(@Body() body: unknown, @Req() request: AuthenticatedRequest) {
    return this.service.create(body, request.user!.id);
  }
}
