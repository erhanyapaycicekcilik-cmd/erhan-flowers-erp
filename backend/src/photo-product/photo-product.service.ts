import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { GoogleGenAI } from '@google/genai';
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import { join } from 'path';
import { geminiModelCandidates } from '../common/gemini-model';
import {
  PHOTO_COUNT_REFERENCE, PHOTO_PRODUCT_CATEGORIES, PHOTO_PRODUCT_PREFIX, imageExtension, isPhotoProductCode, matchScore, searchTokens,
} from '../common/photo-product';
import { revalidateSite } from '../common/site-revalidate';
import { Prisma } from '../generated/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { StockCardsService } from '../stock-cards/stock-cards.service';

const PHOTO_DIR = 'photo-products';
const PHOTO_PATH = /^\/uploads\/photo-products\/[\w-]+\.(jpg|png|webp)$/;
const AI_TIMEOUT_MS = 25_000;
const MAX_QUANTITY = 100_000;
const ERP_CATEGORY = 'Fotoğrafla Eklenen';

type Suggestion = { name: string; category: string; size: string; color: string; description: string };

@Injectable()
export class PhotoProductService {
  private readonly logger = new Logger(PhotoProductService.name);
  private syncing = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly stockCards: StockCardsService,
  ) {}

  async recognize(file: Express.Multer.File | undefined) {
    const extension = file ? imageExtension(file.buffer) : null;
    if (!file || !extension) throw new BadRequestException('Fotoğraf okunamadı. JPG, PNG veya WEBP yükleyin.');
    const directory = join(process.cwd(), 'uploads', PHOTO_DIR);
    await fs.promises.mkdir(directory, { recursive: true });
    const name = `${Date.now()}-${randomBytes(6).toString('hex')}.${extension}`;
    await fs.promises.writeFile(join(directory, name), file.buffer);

    const mimeType = extension === 'jpg' ? 'image/jpeg' : `image/${extension}`;
    const { suggestion, error } = await this.askAi(file.buffer.toString('base64'), mimeType);
    return {
      photoPath: `/uploads/${PHOTO_DIR}/${name}`,
      suggestion,
      aiError: error,
      candidates: suggestion ? await this.candidates(`${suggestion.name} ${suggestion.size}`, 0.5) : [],
    };
  }

  search(q: string) {
    return this.candidates(q.slice(0, 200), 0.6);
  }

  /** Yapay zekâ cevap vermezse akış durmaz: ad elle yazılır. */
  private async askAi(data: string, mimeType: string): Promise<{ suggestion: Suggestion | null; error: string | null }> {
    const apiKey = this.config.get<string>('GEMINI_API_KEY')?.trim();
    if (!apiKey) return { suggestion: null, error: 'Yapay zekâ anahtarı tanımlı değil; ürün adını elle yazın.' };
    const prompt = [
      'Yapay çiçek, yapay ağaç ve saksı satan bir mağazada çekilmiş ürün fotoğrafı. Ana ürünü tanı.',
      'Sadece JSON döndür: {"name","category","size","color","description"}.',
      'name: kısa Türkçe satış adı (en çok 80 karakter), marka ve ölçü yazma.',
      `category: şunlardan biri: ${PHOTO_PRODUCT_CATEGORIES.join(', ')}.`,
      'size: yalnızca fotoğrafta etiket ya da cetvelle okunuyorsa ölçü (ör. "150 cm"); tahmin etme, okunmuyorsa boş bırak.',
      'color: ana renk. description: fotoğrafta görülenlere dayanan 2-3 cümlelik Türkçe satış açıklaması; ölçü, malzeme, garanti uydurma.',
    ].join('\n');
    const ai = new GoogleGenAI({ apiKey });
    const deadline = Date.now() + AI_TIMEOUT_MS;
    for (const model of geminiModelCandidates(this.config.get<string>('GEMINI_MODEL'))) {
      const remaining = deadline - Date.now();
      if (remaining < 2000) break;
      try {
        const response = await ai.models.generateContent({
          model,
          contents: [{ role: 'user', parts: [{ text: prompt }, { inlineData: { mimeType, data } }] }],
          config: { responseMimeType: 'application/json', abortSignal: AbortSignal.timeout(remaining) },
        });
        const suggestion = this.parseSuggestion(response.text ?? '');
        if (suggestion) return { suggestion, error: null };
      } catch (error) {
        this.logger.warn(`Fotoğraf tanıma başarısız (${model}): ${String((error as Error)?.message ?? error).slice(0, 200)}`);
      }
    }
    return { suggestion: null, error: 'Yapay zekâ fotoğrafı tanıyamadı; ürün adını elle yazın.' };
  }

  private parseSuggestion(text: string): Suggestion | null {
    try {
      const raw = JSON.parse(text.replace(/^```(?:json)?|```$/gm, '').trim());
      const item = (Array.isArray(raw) ? raw[0] : raw) as Record<string, unknown>;
      const field = (key: string, max: number) => (typeof item?.[key] === 'string' ? (item[key] as string).trim().slice(0, max) : '');
      const name = field('name', 120);
      if (!name) return null;
      const category = field('category', 60);
      return {
        name,
        category: PHOTO_PRODUCT_CATEGORIES.includes(category) ? category : '',
        size: field('size', 40),
        color: field('color', 40),
        description: field('description', 1000),
      };
    } catch {
      return null;
    }
  }

  /** Ada göre benzer stok kartları ve ilanlar (görsel karşılaştırma değildir, son kararı kullanıcı verir) */
  private async candidates(text: string, minScore: number) {
    const tokens = searchTokens(text);
    if (!tokens.length) return [];
    const [cards, variants] = await Promise.all([
      this.prisma.stockCard.findMany({
        where: { status: 'ACTIVE' },
        select: { id: true, name: true, sku: true, barcode: true, color: true, size: true, unit: true, stockQuantity: true, imagePath: true },
      }),
      this.prisma.trendyolProductVariant.findMany({
        where: { status: 'ACTIVE' },
        select: { id: true, productName: true, barcode: true, currentModelCode: true, storeCode: true },
      }),
    ]);
    const top = <T extends { score: number }>(rows: T[], limit: number) =>
      rows.filter((r) => r.score >= minScore).sort((a, b) => b.score - a.score).slice(0, limit);
    const topCards = top(cards.map((c) => ({ ...c, score: matchScore(tokens, [c.name, c.size, c.color, c.sku, c.barcode].filter(Boolean).join(' ')) })), 8);
    const topVariants = top(variants.map((v) => ({ ...v, score: matchScore(tokens, [v.productName, v.currentModelCode, v.barcode].filter(Boolean).join(' ')) })), 8);

    const details = await this.prisma.trendyolProductVariant.findMany({
      where: { id: { in: topVariants.map((v) => v.id) } },
      select: { id: true, images: true, barcode: true, currentModelCode: true, supplierStockCode: true, productCostDraft: { select: { items: { select: { stockCardId: true } }, pots: { select: { stockCardId: true } } } } },
    });
    const shownCards = new Set(topCards.map((c) => c.id));
    const listings = [];
    for (const v of topVariants) {
      const detail = details.find((d) => d.id === v.id);
      if (!detail) continue;
      const own = await this.ownCard(this.prisma, detail);
      if (own && shownCards.has(own.id)) continue; // aynı ürün iki kez görünmesin
      const recipe = this.hasRecipe(detail);
      listings.push({
        kind: 'LISTING' as const,
        id: v.id,
        name: v.productName,
        code: v.currentModelCode ?? v.barcode,
        store: v.storeCode,
        quantity: own ? Number(own.stockQuantity) : null,
        unit: own?.unit ?? 'Adet',
        imageUrl: Array.isArray(detail.images) && typeof detail.images[0] === 'string' ? detail.images[0] : null,
        // Reçeteli üründe adet parçalardan hesaplanır; bütün ürün sayılırsa parçalar iki kez sayılmış olur
        countable: Boolean(own) || !recipe,
      });
    }
    return [
      ...topCards.map((c) => ({
        kind: 'CARD' as const, id: c.id, name: c.name, code: c.sku, store: null, quantity: Number(c.stockQuantity), unit: c.unit,
        imageUrl: this.stockCards.publicImagePath(c.imagePath), countable: true,
      })),
      ...listings,
    ];
  }

  private hasRecipe(v: { productCostDraft: { items: Array<{ stockCardId: number | null }>; pots: Array<{ stockCardId: number | null }> } | null }) {
    return [...(v.productCostDraft?.items ?? []), ...(v.productCostDraft?.pots ?? [])].some((r) => r.stockCardId);
  }

  private ownCard(db: Prisma.TransactionClient, v: { barcode: string; currentModelCode: string | null; supplierStockCode: string | null }) {
    // Model kodu birden fazla ilanda ortak olabilir; sadece barkod ve stok kodu kesin kimliktir
    const codes = [v.barcode, v.supplierStockCode].filter(Boolean) as string[];
    return db.stockCard.findFirst({ where: { status: 'ACTIVE', OR: [{ barcode: { in: codes } }, { sku: { in: codes } }] }, orderBy: { id: 'asc' } });
  }

  async count(payload: unknown, userId: number) {
    const body = (payload ?? {}) as Record<string, unknown>;
    const quantity = this.quantity(body.quantity);
    const eventKey = this.eventKey(body.clientRequestId);
    const photoPath = this.photoPath(body.photoPath, false);
    const id = Number(body.id);
    if (!Number.isInteger(id) || id <= 0) throw new BadRequestException('Ürün seçilmedi.');

    const result = await this.once(eventKey, async (tx) => {
      let cardId = id;
      if (body.kind === 'LISTING') {
        const variant = await tx.trendyolProductVariant.findUnique({
          where: { id },
          select: { productName: true, barcode: true, currentModelCode: true, supplierStockCode: true, productCostDraft: { select: { items: { select: { stockCardId: true } }, pots: { select: { stockCardId: true } } } } },
        });
        if (!variant) throw new NotFoundException('İlan bulunamadı.');
        const own = await this.ownCard(tx, variant);
        if (own) cardId = own.id;
        else {
          if (this.hasRecipe(variant)) throw new BadRequestException('Bu ürünün adedi reçetesindeki parçalardan hesaplanıyor. Parçaların (gövde, yaprak, saksı) stok kartlarını sayın.');
          const created = await tx.stockCard.create({
            data: { name: variant.productName, barcode: variant.barcode, oldModelCode: variant.currentModelCode, category: 'Hazır Ürün', unit: 'Adet', stockQuantity: 0, imagePath: photoPath },
          });
          cardId = created.id;
        }
      }
      return this.writeCount(tx, cardId, quantity, eventKey, userId, photoPath);
    });
    if (result.sku && isPhotoProductCode(result.sku)) await this.syncSiteStock();
    return result;
  }

  private async writeCount(tx: Prisma.TransactionClient, cardId: number, quantity: number, eventKey: string, userId: number, photoPath: string | null) {
    await tx.$queryRaw`SELECT id FROM stock_cards WHERE id = ${cardId} FOR UPDATE`;
    const card = await tx.stockCard.findUnique({ where: { id: cardId } });
    if (!card || card.status !== 'ACTIVE') throw new NotFoundException('Stok kartı bulunamadı.');
    const previous = Number(card.stockQuantity);
    await tx.stockCard.update({
      where: { id: cardId },
      data: { stockQuantity: quantity, lastMovementAt: new Date(), ...(photoPath && !card.imagePath ? { imagePath: photoPath } : {}) },
    });
    await tx.stockMovement.create({
      data: {
        stockCardId: cardId,
        type: quantity >= previous ? 'IN' : 'OUT',
        quantity: Math.abs(quantity - previous),
        unit: card.unit,
        previousStock: previous,
        nextStock: quantity,
        reason: 'Fotoğrafla sayım',
        referenceType: PHOTO_COUNT_REFERENCE,
        referenceId: String(cardId),
        eventKey,
        createdById: userId,
      },
    });
    return { ok: true, repeated: false, stockCardId: cardId, sku: card.sku, name: card.name, previous, quantity };
  }

  async create(payload: unknown, userId: number) {
    const body = (payload ?? {}) as Record<string, unknown>;
    const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
    const baseName = text(body.name, 150);
    if (baseName.length < 3) throw new BadRequestException('Ürün adını yazın.');
    const size = text(body.size, 40);
    const color = text(body.color, 40);
    const name = size && !baseName.toLocaleLowerCase('tr-TR').includes(size.toLocaleLowerCase('tr-TR')) ? `${baseName} ${size}` : baseName;
    const quantity = this.quantity(body.quantity);
    const cost = this.money(body.cost, 'Maliyet');
    const price = this.money(body.price, 'Satış fiyatı');
    const publish = body.publish === true;
    const category = text(body.category, 60);
    const photoPath = this.photoPath(body.photoPath, true)!;
    const eventKey = this.eventKey(body.clientRequestId);
    if (!PHOTO_PRODUCT_CATEGORIES.includes(category)) throw new BadRequestException('Kategori seçin.');
    if (publish && !(price > 0)) throw new BadRequestException('Satışa açmak için fiyat yazın.');
    if (publish && quantity < 1) throw new BadRequestException('Satışa açmak için adet en az 1 olmalı.');

    const result = await this.once(eventKey, async (tx) => {
      await tx.$executeRawUnsafe('LOCK TABLE "products", "stock_cards" IN SHARE ROW EXCLUSIVE MODE');
      const sku = await this.nextCode(tx);
      const card = await tx.stockCard.create({
        data: {
          name, sku, category, color: color || null, size: size || null, unit: 'Adet', stockQuantity: 0,
          salePrice: price, purchasePrice: cost, automaticUnitCost: cost, imagePath: photoPath,
        },
      });
      const counted = await this.writeCount(tx, card.id, quantity, eventKey, userId, null);
      if (!publish) return { ...counted, productId: null, siteUrl: null };

      const erpCategory = await tx.category.upsert({
        where: { name: ERP_CATEGORY }, update: {}, create: { name: ERP_CATEGORY, codePrefix: 'FOTO', startCode: 1, currentCode: 1 },
      });
      const product = await tx.product.create({
        data: {
          productName: name, modelCode: sku, categoryId: erpCategory.id, stockQuantity: Math.floor(quantity),
          // Pazaryeri fiyatları bilerek 0: ürün sadece sitede satılır
          sitePrice: price, marketPrice: 0, listPrice: 0, shopPrice: 0, costPrice: cost,
          imageUrls: [this.publicUrl(photoPath)], brand: 'Erhan Flowers', vatRate: 20, colorVariant: color || null,
          productHeight: size || null, catalogCategory: category, description: text(body.description, 3000) || null, status: 'ACTIVE',
        },
      });
      return { ...counted, productId: product.id, siteUrl: this.siteUrl(name) };
    });
    if (publish) void revalidateSite();
    return result;
  }

  /** Aynı isteğin tekrarı (çift dokunma, kopan bağlantı) ikinci kez kayıt açmaz. */
  private async once<T extends object>(eventKey: string, run: (tx: Prisma.TransactionClient) => Promise<T>) {
    const repeated = async () => {
      const movement = await this.prisma.stockMovement.findUnique({ where: { eventKey }, include: { stockCard: true } });
      if (!movement?.stockCard) return null;
      const product = isPhotoProductCode(movement.stockCard.sku) ? await this.prisma.product.findUnique({ where: { modelCode: movement.stockCard.sku! } }) : null;
      return {
        ok: true, repeated: true, stockCardId: movement.stockCard.id, sku: movement.stockCard.sku, name: movement.stockCard.name,
        previous: Number(movement.previousStock), quantity: Number(movement.nextStock),
        productId: product?.id ?? null, siteUrl: product ? this.siteUrl(product.productName) : null,
      };
    };
    const before = await repeated();
    if (before) return before;
    try {
      return await this.prisma.$transaction(run, { timeout: 15_000 }) as T & { sku: string | null };
    } catch (error) {
      if ((error as { code?: string })?.code === 'P2002') {
        const after = await repeated();
        if (after) return after;
      }
      throw error;
    }
  }

  private async nextCode(tx: Prisma.TransactionClient) {
    const [cards, products] = await Promise.all([
      tx.stockCard.findMany({ where: { sku: { startsWith: PHOTO_PRODUCT_PREFIX } }, select: { sku: true } }),
      tx.product.findMany({ where: { modelCode: { startsWith: PHOTO_PRODUCT_PREFIX } }, select: { modelCode: true } }),
    ]);
    const used = [...cards.map((c) => c.sku), ...products.map((p) => p.modelCode)].map((c) => Number(String(c).slice(PHOTO_PRODUCT_PREFIX.length)) || 0);
    return `${PHOTO_PRODUCT_PREFIX}${String(Math.max(0, ...used) + 1).padStart(4, '0')}`;
  }

  /** Bugün (Türkiye saati) fotoğrafla sayılanlar */
  async recent() {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Istanbul' });
    const since = new Date(`${today}T00:00:00+03:00`);
    const where = { referenceType: PHOTO_COUNT_REFERENCE, createdAt: { gte: since } };
    const [total, rows] = await Promise.all([
      this.prisma.stockMovement.count({ where }),
      this.prisma.stockMovement.findMany({ where, orderBy: { id: 'desc' }, take: 30, include: { stockCard: { select: { name: true, sku: true, imagePath: true } } } }),
    ]);
    const skus = rows.map((r) => r.stockCard?.sku).filter((s): s is string => isPhotoProductCode(s));
    const onSite = new Set((await this.prisma.product.findMany({ where: { modelCode: { in: skus }, status: 'ACTIVE', stockQuantity: { gt: 0 } }, select: { modelCode: true } })).map((p) => p.modelCode));
    return {
      total,
      rows: rows.map((r) => ({
        id: r.id, name: r.stockCard?.name ?? '', code: r.stockCard?.sku ?? null, previous: Number(r.previousStock), quantity: Number(r.nextStock),
        imageUrl: this.stockCards.publicImagePath(r.stockCard?.imagePath), onSite: Boolean(r.stockCard?.sku && onSite.has(r.stockCard.sku)), createdAt: r.createdAt,
      })),
    };
  }

  /**
   * Sitedeki adet = stok kartı − hazırlanmayı bekleyen web siparişleri. Dükkanda satılınca ya da sitede sipariş
   * verilince elde kalmayan ürün siteden kendiliğinden düşer. Ödenmemiş (PENDING) sipariş 2 gün yer tutar.
   */
  @Cron(CronExpression.EVERY_MINUTE)
  async syncSiteStock() {
    if (this.syncing) return;
    this.syncing = true;
    try {
      const pattern = `${PHOTO_PRODUCT_PREFIX}%`;
      const changed = await this.prisma.$executeRaw`
        UPDATE products p SET stock_quantity = s.available, updated_at = NOW()
        FROM (
          SELECT pr.id, GREATEST(0, FLOOR(c.stock_quantity) - COALESCE((
            SELECT SUM(i.quantity) FROM web_order_items i JOIN web_orders o ON o.id = i.order_id
            WHERE i.product_id = pr.id::text
              AND (o.status IN ('CONFIRMED', 'PREPARING') OR (o.status = 'PENDING' AND o.created_at > NOW() - INTERVAL '2 days'))
          ), 0))::int AS available
          FROM products pr JOIN stock_cards c ON c.sku = pr.model_code
          WHERE pr.model_code LIKE ${pattern}
        ) s
        WHERE p.id = s.id AND p.stock_quantity <> s.available`;
      if (changed > 0) void revalidateSite();
    } catch (error) {
      this.logger.warn(`Fotoğrafla eklenen ürünlerin site stoğu güncellenemedi: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
    } finally {
      this.syncing = false;
    }
  }

  private quantity(value: unknown): number {
    const n = typeof value === 'number' ? value : NaN;
    if (!Number.isInteger(n) || n < 0 || n > MAX_QUANTITY) throw new BadRequestException('Adet 0 veya daha büyük bir tam sayı olmalı.');
    return n;
  }

  private money(value: unknown, label: string): number {
    if (value === undefined || value === null) return 0;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 10_000_000) throw new BadRequestException(`${label} geçersiz.`);
    return Math.round(value * 100) / 100;
  }

  private eventKey(value: unknown): string {
    const id = String(value ?? '');
    if (!/^[\w-]{8,64}$/.test(id)) throw new BadRequestException('İstek numarası eksik. Sayfayı yenileyin.');
    return `PHOTO_COUNT:${id}`;
  }

  private photoPath(value: unknown, required: boolean): string | null {
    const path = typeof value === 'string' && PHOTO_PATH.test(value) ? value : null;
    if (!path && required) throw new BadRequestException('Önce fotoğraf çekin.');
    return path;
  }

  private publicUrl(path: string) {
    const base = this.config.get<string>('BACKEND_PUBLIC_URL')?.trim() || 'https://api.erhanflowers.com';
    return `${base.replace(/\/+$/, '')}${path}`;
  }

  private siteUrl(name: string) {
    return `https://www.erhanflowers.com/urunler?q=${encodeURIComponent(name)}`;
  }
}
