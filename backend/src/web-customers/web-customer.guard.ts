import { Injectable, CanActivate, ExecutionContext, UnauthorizedException } from '@nestjs/common'
import { JwtService } from '@nestjs/jwt'
import { CUSTOMER_TOKEN_TYPE } from '../auth/auth.guard'

@Injectable()
export class WebCustomerGuard implements CanActivate {
  constructor(private readonly jwt: JwtService) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest()
    const auth = req.headers['authorization'] as string | undefined
    if (!auth?.startsWith('Bearer ')) throw new UnauthorizedException('Token gerekli')

    try {
      const payload = this.jwt.verify(auth.slice(7))
      // Personel anahtarı üye hesabı açmaz (id'ler çakışabilir); typ'siz eski üye anahtarında email vardır
      if (payload.typ ? payload.typ !== CUSTOMER_TOKEN_TYPE : payload.email === undefined) throw new Error('tür')
      req.customerId = payload.sub
      return true
    } catch {
      throw new UnauthorizedException('Geçersiz token')
    }
  }
}
