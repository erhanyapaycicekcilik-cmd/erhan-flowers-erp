import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

type YoutubeTokens = { access_token?: string; refresh_token?: string; expiry_date?: number; channelId?: string; channelTitle?: string };

export type YoutubePrivacy = 'public' | 'unlisted' | 'private';

// YouTube Shorts otomatik yükleme (Ürün Fiyat Kartı videosu).
// Google bağlantısı Gmail/Drive ile aynı OAuth uygulamasını kullanır (GMAIL_CLIENT_ID/SECRET/REDIRECT_URI, state=youtube).
// Kapsam: youtube.upload (video yükleme) + youtube.readonly (kanal adını göstermek için).
// Token: app_settings.YOUTUBE_TOKENS. 9:16 ve 60 sn altı video YouTube'da otomatik Shorts olur.
// Not: Google'ın denetiminden (audit) geçmemiş API projelerinden yüklenen videoları YouTube "özel" olarak kilitler.
@Injectable()
export class YoutubeService {
  private readonly logger = new Logger(YoutubeService.name);
  private readonly clientId = process.env.GMAIL_CLIENT_ID ?? '';
  private readonly clientSecret = process.env.GMAIL_CLIENT_SECRET ?? '';
  private readonly redirectUri = process.env.GMAIL_REDIRECT_URI ?? '';

  constructor(private readonly prisma: PrismaService) {}

  getAuthUrl(): string {
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly',
      access_type: 'offline',
      prompt: 'consent select_account',
      state: 'youtube',
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  async exchangeCode(code: string): Promise<boolean> {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: this.clientId, client_secret: this.clientSecret, redirect_uri: this.redirectUri, grant_type: 'authorization_code' }),
    });
    if (!res.ok) {
      this.logger.error(`YouTube token alınamadı: ${await res.text()}`);
      return false;
    }
    const tokens = (await res.json()) as YoutubeTokens & { expires_in?: number };
    const previous = await this.loadTokens();
    const channel = await this.fetchChannel(tokens.access_token ?? '').catch(() => null);
    await this.saveSetting('YOUTUBE_TOKENS', JSON.stringify({
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token ?? previous?.refresh_token,
      expiry_date: Date.now() + (tokens.expires_in ?? 3600) * 1000,
      channelId: channel?.id ?? previous?.channelId,
      channelTitle: channel?.title ?? previous?.channelTitle,
    }));
    this.logger.log(`YouTube bağlandı: ${channel?.title ?? '?'}`);
    return true;
  }

  async status() {
    const tokens = await this.loadTokens();
    return {
      connected: Boolean(tokens?.refresh_token),
      channelTitle: tokens?.channelTitle ?? null,
      channelUrl: tokens?.channelId ? `https://www.youtube.com/channel/${tokens.channelId}` : null,
    };
  }

  async disconnect() {
    await this.saveSetting('YOUTUBE_TOKENS', '');
    return { ok: true };
  }

  /** Videoyu kanala yükler (resumable upload). */
  async upload(input: { data: Buffer; mime: string; title: string; description: string; tags?: string[]; privacy?: YoutubePrivacy }) {
    const token = await this.accessToken();
    if (!token) throw new BadRequestException('YouTube bağlı değil. Önce "YouTube\'u bağla" ile kanalınızı bağlayın.');
    if (!input.data?.length) throw new BadRequestException('Video dosyası boş.');

    const title = (input.title || 'Erhan Flowers').replace(/[<>]/g, '').slice(0, 100);
    const description = (input.description || '').replace(/[<>]/g, '').slice(0, 4900);
    const tags = (input.tags ?? []).map((t) => t.replace(/^#/, '').trim()).filter(Boolean).slice(0, 15);
    const privacy: YoutubePrivacy = ['public', 'unlisted', 'private'].includes(input.privacy ?? '') ? input.privacy! : 'public';

    const init = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': input.mime || 'video/mp4',
        'X-Upload-Content-Length': String(input.data.length),
      },
      body: JSON.stringify({
        snippet: { title, description, tags, categoryId: '26', defaultLanguage: 'tr', defaultAudioLanguage: 'tr' },
        status: { privacyStatus: privacy, selfDeclaredMadeForKids: false, embeddable: true },
      }),
    });
    if (!init.ok) throw new BadRequestException(this.hint(await init.text()));
    const location = init.headers.get('location');
    if (!location) throw new BadRequestException('YouTube yükleme adresi alınamadı.');

    const put = await fetch(location, {
      method: 'PUT',
      headers: { 'Content-Type': input.mime || 'video/mp4' },
      body: new Uint8Array(input.data),
    });
    const text = await put.text();
    if (!put.ok) throw new BadRequestException(this.hint(text));
    const video = JSON.parse(text) as { id?: string; status?: { privacyStatus?: string; uploadStatus?: string } };
    if (!video.id) throw new BadRequestException('YouTube video kimliği dönmedi.');
    this.logger.log(`YouTube'a yüklendi: ${video.id} (${title})`);
    return {
      ok: true,
      videoId: video.id,
      url: `https://www.youtube.com/shorts/${video.id}`,
      studioUrl: `https://studio.youtube.com/video/${video.id}/edit`,
      privacy: video.status?.privacyStatus ?? privacy,
    };
  }

  private async fetchChannel(token: string) {
    const res = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return null;
    const data = (await res.json()) as { items?: Array<{ id: string; snippet?: { title?: string } }> };
    const item = data.items?.[0];
    return item ? { id: item.id, title: item.snippet?.title ?? '' } : null;
  }

  private hint(raw: string) {
    if (/has not been used|is disabled|accessNotConfigured|SERVICE_DISABLED/i.test(raw)) {
      return "Google Cloud projesinde 'YouTube Data API v3' kapalı. console.cloud.google.com → APIs & Services → Library → YouTube Data API v3 → Enable, birkaç dakika sonra tekrar deneyin.";
    }
    if (/youtubeSignupRequired/i.test(raw)) return 'Bağlanan Google hesabının YouTube kanalı yok. youtube.com\'da kanal açıp tekrar bağlayın.';
    if (/quotaExceeded|uploadLimitExceeded/i.test(raw)) return 'YouTube günlük yükleme kotası doldu; yarın tekrar deneyin.';
    if (/insufficient|scope|invalid_grant|401|unauthorized/i.test(raw)) return 'YouTube izni geçersiz; "YouTube\'u bağla" ile yeniden bağlanın.';
    try {
      const msg = (JSON.parse(raw) as { error?: { message?: string } }).error?.message;
      if (msg) return `YouTube: ${msg}`.slice(0, 300);
    } catch { /* düz metin */ }
    return `YouTube yükleme hatası: ${raw.slice(0, 250)}`;
  }

  private async accessToken(): Promise<string | null> {
    const tokens = await this.loadTokens();
    if (!tokens?.refresh_token) return null;
    if (tokens.access_token && tokens.expiry_date && tokens.expiry_date > Date.now() + 60_000) return tokens.access_token;
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ refresh_token: tokens.refresh_token, client_id: this.clientId, client_secret: this.clientSecret, grant_type: 'refresh_token' }),
    }).catch(() => null);
    if (!res || !res.ok) {
      this.logger.warn(`YouTube token yenilenemedi${res ? `: HTTP ${res.status}` : ''}`);
      return null;
    }
    const data = (await res.json()) as { access_token: string; expires_in?: number };
    await this.saveSetting('YOUTUBE_TOKENS', JSON.stringify({ ...tokens, access_token: data.access_token, expiry_date: Date.now() + (data.expires_in ?? 3600) * 1000 }));
    return data.access_token;
  }

  private async loadTokens(): Promise<YoutubeTokens | null> {
    const rows = await this.prisma.$queryRaw<Array<{ value: string }>>`SELECT value FROM app_settings WHERE key = 'YOUTUBE_TOKENS' LIMIT 1`;
    const raw = rows[0]?.value ?? '';
    try { return raw ? (JSON.parse(raw) as YoutubeTokens) : null; } catch { return null; }
  }

  private async saveSetting(key: string, value: string) {
    await this.prisma.$executeRaw`
      INSERT INTO app_settings (key, value, updated_at) VALUES (${key}, ${value}, NOW())
      ON CONFLICT (key) DO UPDATE SET value = ${value}, updated_at = NOW()
    `;
  }
}
