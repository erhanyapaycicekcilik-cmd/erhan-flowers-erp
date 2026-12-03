import { Body, Controller, Delete, Get, Post, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AuthGuard } from '../auth/auth.guard';
import { OwnerGuard } from '../auth/owner.guard';
import { YoutubeService, YoutubePrivacy } from './services/youtube.service';

// YouTube Shorts otomatik yükleme (Ürün Fiyat Kartı).
// Bağlanma: GET /integrations/gmail/auth?purpose=youtube (Gmail/Drive ile aynı Google uygulaması)
@UseGuards(AuthGuard)
@Controller('integrations/youtube')
export class YoutubeController {
  constructor(private readonly youtube: YoutubeService) {}

  @Get('status')
  status() {
    return this.youtube.status();
  }

  @Delete('connection')
  @UseGuards(OwnerGuard)
  disconnect() {
    return this.youtube.disconnect();
  }

  @Post('upload')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 200 * 1024 * 1024 } }))
  upload(
    @UploadedFile() file: Express.Multer.File,
    @Body() body: { title?: string; description?: string; tags?: string; privacy?: YoutubePrivacy },
  ) {
    return this.youtube.upload({
      data: file?.buffer,
      mime: file?.mimetype || 'video/mp4',
      title: body.title ?? '',
      description: body.description ?? '',
      tags: String(body.tags ?? '').split(/[\s,]+/).filter(Boolean),
      privacy: body.privacy,
    });
  }
}
