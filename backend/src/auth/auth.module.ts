import { randomBytes } from 'crypto';
import { Logger, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AdminController } from './admin.controller';
import { AdminGuard } from './admin.guard';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { PrismaModule } from '../prisma/prisma.module';

// Koddaki varsayılan anahtar herkesçe bilinebilir. Canlıda JWT_SECRET yoksa geçici rastgele anahtar kullanılır:
// sistem çalışır ama her yeniden başlatmada herkes tekrar giriş yapar (sahte oturum üretilemez).
function jwtSecret(configured?: string): string {
  const value = (configured ?? '').trim();
  if (process.env.NODE_ENV !== 'production') return value || 'local-dev-secret';
  if (value && value !== 'local-dev-secret') return value;
  new Logger('AuthModule').error('JWT_SECRET tanımlı değil! Geçici anahtar kullanılıyor; backend/.env.production dosyasına JWT_SECRET ekleyin.');
  return randomBytes(48).toString('hex');
}

@Module({
  imports: [
    PrismaModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: jwtSecret(config.get<string>('JWT_SECRET')),
        signOptions: { expiresIn: '30d' },
      }),
    }),
  ],
  controllers: [AuthController, AdminController],
  providers: [AuthService, AuthGuard, AdminGuard],
  exports: [AuthService, AuthGuard, JwtModule],
})
export class AuthModule {}
