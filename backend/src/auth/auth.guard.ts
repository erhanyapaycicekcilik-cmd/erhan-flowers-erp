import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';
import { PrismaService } from '../prisma/prisma.service';

/** Personel/yönetici oturum anahtarının türü; site üyelerinde CUSTOMER_TOKEN_TYPE */
export const STAFF_TOKEN_TYPE = 'staff';
export const CUSTOMER_TOKEN_TYPE = 'customer';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { user?: unknown }>();
    const token = request.cookies?.[this.cookieName()] ?? this.getBearerToken(request) ?? this.getQueryToken(request);

    if (!token) {
      throw new UnauthorizedException('Oturum bulunamadı.');
    }

    try {
      const payload = await this.jwt.verifyAsync<{ sub: number; typ?: string; email?: string }>(token);
      // Site üyesi (web_customers) anahtarı ERP'de geçmez. Üye ve personel id'leri çakışabilir:
      // eskiden 1 numaralı üye ERP'ye 1 numaralı kullanıcının (sistem sahibi) yetkisiyle girebiliyordu.
      // typ'siz eski üye anahtarları `email` taşıdığı için tanınır; personel anahtarında email yoktur.
      if (payload.typ ? payload.typ !== STAFF_TOKEN_TYPE : payload.email !== undefined) {
        throw new UnauthorizedException('Oturum geçersiz.');
      }
      const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });

      if (!user || user.status !== 'ACTIVE') {
        throw new UnauthorizedException('Kullanıcı aktif değil.');
      }

      request.user = { id: user.id, name: user.name, email: user.email, role: user.role };
      return true;
    } catch {
      throw new UnauthorizedException('Oturum geçersiz.');
    }
  }

  private getBearerToken(request: Request) {
    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) return null;
    return header.slice(7);
  }

  private getQueryToken(request: Request) {
    const token = request.query?.token;
    return typeof token === 'string' && token.trim() ? token.trim() : null;
  }

  private cookieName() {
    return process.env.AUTH_COOKIE_NAME?.trim() || 'auth_token';
  }
}
