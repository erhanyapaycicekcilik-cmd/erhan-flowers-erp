import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { FLORA_PLATFORMS } from './store';

// Flora Yapay Çiçek mağazası satışa kapatıldı mı (31.12.2026 kararı: sadece Erhan Flowers).
// Kapalıyken Flora'ya fiyat/stok gönderilmez, ürün açılmaz; sipariş, iade ve fatura takibi sürer.
export const FLORA_CLOSURE_KEY = 'flora_closure';
export const FLORA_CLOSED_MESSAGE = 'Flora Yapay Çiçek mağazası satışa kapatıldı; Flora ürünü açılmaz ve pazaryerine gönderilmez.';

export type FloraPlatform = (typeof FLORA_PLATFORMS)[number];
/** Kapatmadan önceki ilan (yeniden açmak için) */
export type FloraListing = { listingId: string; stockCode: string; barcode: string; price: number; listPrice: number; stock: number };
export type FloraPlatformResult = { at: string; total: number; open: number; error: string | null };
export type FloraClosureState = {
  closed: boolean;
  closedAt: string | null;
  snapshot: Partial<Record<FloraPlatform, FloraListing[]>>;
  last: Partial<Record<FloraPlatform, FloraPlatformResult>>;
  /** Siteden kaldırılırken pasife alınan kayıtlar */
  site: { at: string; variantIds: number[]; productIds: number[] } | null;
};

export async function readFloraClosure(prisma: PrismaService): Promise<FloraClosureState> {
  const row = await prisma.appSetting.findUnique({ where: { key: FLORA_CLOSURE_KEY } });
  const empty: FloraClosureState = { closed: false, closedAt: null, snapshot: {}, last: {}, site: null };
  // Kayıt bozuksa hata verir: "açık" sayılıp kapalı mağazaya stok gitmesin
  return row ? { ...empty, ...(JSON.parse(row.value) as Partial<FloraClosureState>) } : empty;
}

export async function assertFloraOpen(prisma: PrismaService) {
  if ((await readFloraClosure(prisma)).closed) throw new BadRequestException(FLORA_CLOSED_MESSAGE);
}
