import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { isSiteOnlyModelCode } from '../common/site-only';
import { normalizeStoreCode, StoreCode } from '../common/store';
import { matchPlatform, MatchVariant } from '../common/platform-match';
import { ListingChange, ListingChangeKind, listingKey, MATCH_PLATFORMS, MatchPlatform, PlatformListing } from '../integrations/adapters/platform-listing';
import { IntegrationsService } from '../integrations/integrations.service';
import { PrismaService } from '../prisma/prisma.service';
import { PublishingService } from './publishing.service';

// Hepsiburada / n11 / Trendrum = Trendyol: platformdaki canlı ilanlar Trendyol fiyatı/stoğu ile karşılaştırılır, kullanıcının seçtikleri
// eşitlenir, platformda olmayanlar açılır. Sonuç platformun "kabul edildi" cevabından değil, ilan listesi yeniden okunarak doğrulanır.

type Job = {
  running: boolean;
  kind: 'PRICE' | 'STOCK' | 'OPEN' | 'UNDO' | null;
  platform: MatchPlatform | null;
  store: StoreCode | null;
  total: number;
  done: number;
  ok: number;
  failed: number;
  step: string;
  errors: string[];
  startedAt: string | null;
  finishedAt: string | null;
};
type Target = ListingChange & { name: string; variantId: number };
type Undo = { at: string; store: StoreCode; items: Target[] };

const LABEL: Record<MatchPlatform, string> = { HEPSIBURADA: 'Hepsiburada', N11: 'n11', TRENDRUM: 'Trendrum' };
const undoKey = (platform: MatchPlatform) => `${platform.toLowerCase()}_match_undo`;
const CHUNK = 500;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const keyOf = (l: { listingId: string; stockCode: string }) => `${l.listingId}|${l.stockCode}`;

@Injectable()
export class PlatformMatchService {
  private readonly logger = new Logger(PlatformMatchService.name);
  private job: Job = { running: false, kind: null, platform: null, store: null, total: 0, done: 0, ok: 0, failed: 0, step: '', errors: [], startedAt: null, finishedAt: null };

  constructor(
    private readonly prisma: PrismaService,
    private readonly integrations: IntegrationsService,
    private readonly publishing: PublishingService,
  ) {}

  async status() {
    const undos = await Promise.all(MATCH_PLATFORMS.map(async (platform) => {
      const undo = await this.readUndo(platform);
      return undo?.items.length ? { platform, at: undo.at, store: undo.store, count: undo.items.length } : null;
    }));
    return { job: this.job, undos: undos.filter(Boolean) };
  }

  private platform(value: unknown): MatchPlatform {
    const text = String(value ?? '').trim().toUpperCase() as MatchPlatform;
    if (!MATCH_PLATFORMS.includes(text)) throw new BadRequestException('Pazaryeri seçilmedi.');
    return text;
  }

  /** Erhan'da Trendrum'a ürün açma kapalıdır (PublishingService.send) → sadece var olan ilanlar eşitlenir */
  private canOpen(platform: MatchPlatform, store: StoreCode) {
    return platform !== 'TRENDRUM' || store === 'FLORA';
  }

  private async load(platform: MatchPlatform, store: StoreCode) {
    const adapter = await this.integrations.listingAdapter(platform, store);
    let listings: PlatformListing[];
    let catalog: Array<{ merchantSku: string; barcode: string }> | null;
    try {
      [listings, catalog] = await Promise.all([adapter.fetchListings(), adapter.fetchCatalogCodes ? adapter.fetchCatalogCodes() : []]);
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : String(error));
    }
    const variants = await this.prisma.trendyolProductVariant.findMany({
      where: { storeCode: store },
      select: {
        id: true, productName: true, barcode: true, proposedModelCode: true, currentModelCode: true, supplierStockCode: true,
        status: true, trendyolSalePrice: true, stockQuantity: true, product: { select: { modelCode: true, trendyolBarcode: true } },
      },
      orderBy: { productName: 'asc' },
    });
    const mapped: MatchVariant[] = variants
      .map((v) => ({
        id: v.id,
        name: v.productName,
        barcode: v.barcode,
        trendyolBarcode: v.product?.trendyolBarcode ?? null,
        // Sıra PublishingService.resolveModelCode ile aynı: ilk kod platforma stok kodu olarak giden koddur
        modelCodes: [v.proposedModelCode, v.currentModelCode, v.product?.modelCode, v.supplierStockCode].map((c) => String(c ?? '').trim()).filter(Boolean),
        active: v.status === 'ACTIVE',
        price: Number(v.trendyolSalePrice ?? 0),
        stock: Number(v.stockQuantity ?? 0),
      }))
      .filter((v) => ![v.barcode, ...v.modelCodes].some((c) => isSiteOnlyModelCode(c)));
    return { listings, catalogOk: catalog !== null, match: matchPlatform(listings, mapped, catalog) };
  }

  async compare(platformValue: string, storeValue?: string) {
    const platform = this.platform(platformValue);
    const store = normalizeStoreCode(storeValue);
    const { listings, catalogOk, match } = await this.load(platform, store);
    // Daha önce ERP'den platforma başarıyla gönderilen ama henüz ilanı görünmeyen ürünler işaretlenir
    const sent = match.missing.length
      ? await this.prisma.$queryRaw<Array<{ variantId: number; at: Date }>>`
          SELECT variant_id AS "variantId", MAX(created_at) AS at FROM publishing_logs
          WHERE action_type = 'LIVE_SEND' AND status = 'SUCCESS' AND request_payload->>'platform' = ${platform}
          GROUP BY variant_id`.catch((e) => { this.logger.warn(`Gönderim kaydı okunamadı: ${String(e)}`); return []; })
      : [];
    const sentAt = new Map(sent.map((s) => [Number(s.variantId), s.at]));
    return {
      platform,
      store,
      canOpen: this.canOpen(platform, store),
      listingCount: listings.length,
      catalogOk,
      sameCount: match.rows.filter((r) => !r.priceDiff && !r.stockDiff).length,
      rows: match.rows.filter((r) => r.priceDiff || r.stockDiff),
      missing: match.missing.map((m) => ({ ...m, sentAt: sentAt.get(m.variantId) ?? null })),
      unmatched: match.unmatched,
    };
  }

  async applyPrices(platform: string, storeValue: string | undefined, keys: string[]) {
    return this.applyValues('PRICE', this.platform(platform), normalizeStoreCode(storeValue), keys);
  }

  async applyStocks(platform: string, storeValue: string | undefined, keys: string[]) {
    return this.applyValues('STOCK', this.platform(platform), normalizeStoreCode(storeValue), keys);
  }

  private async applyValues(kind: ListingChangeKind, platform: MatchPlatform, store: StoreCode, keys: string[]) {
    if (!Array.isArray(keys) || !keys.length) throw new BadRequestException('Ürün seçilmedi.');
    this.start(kind, platform, store, keys.length);
    try {
      // Ekrandaki liste eskimiş olabilir: fark platformdan yeniden okunur, artık aynı olanlar gönderilmez
      const { match } = await this.load(platform, store);
      const wanted = new Set(keys.map(String));
      const rows = match.rows.filter((r) => wanted.has(r.key) && (kind === 'PRICE' ? r.priceDiff : r.stockDiff));
      if (!rows.length) throw new BadRequestException('Seçilen ürünlerde fark kalmamış. Listeyi yenileyin.');
      const current = (r: (typeof rows)[number]): Target => ({ listingId: r.listingId, stockCode: r.stockCode, barcode: r.barcode, price: r.platformPrice, listPrice: r.platformListPrice, stock: r.platformStock, name: r.name, variantId: r.variantId });
      const targets = rows.map((r) => (kind === 'PRICE' ? { ...current(r), price: r.trendyolPrice, listPrice: 0 } : { ...current(r), stock: r.targetStock }));
      if (kind === 'PRICE') {
        const undo: Undo = { at: new Date().toISOString(), store, items: rows.filter((r) => r.platformPrice > 0).map(current) };
        const value = JSON.stringify(undo);
        await this.prisma.appSetting.upsert({ where: { key: undoKey(platform) }, create: { key: undoKey(platform), value }, update: { value } });
      }
      this.job.total = targets.length;
      this.background(() => this.upload(kind, platform, store, targets));
      return { started: true, count: targets.length };
    } catch (error) {
      this.finish();
      throw error;
    }
  }

  async undoPrices(platformValue: string) {
    const platform = this.platform(platformValue);
    const undo = await this.readUndo(platform);
    if (!undo?.items.length) throw new BadRequestException('Geri alınacak fiyat işlemi yok.');
    this.start('UNDO', platform, undo.store, undo.items.length);
    this.background(async () => {
      // Trendrum fiyatı stokla birlikte ister → eski değil, şu anki stok gönderilsin
      const live = new Map((await (await this.integrations.listingAdapter(platform, undo.store)).fetchListings()).map((l) => [keyOf(l), l]));
      const items = undo.items.filter((t) => live.has(keyOf(t))).map((t) => ({ ...t, stock: live.get(keyOf(t))!.stock }));
      this.job.total = items.length;
      await this.upload('PRICE', platform, undo.store, items);
      if (!this.job.failed) await this.prisma.appSetting.delete({ where: { key: undoKey(platform) } }).catch(() => undefined);
    });
    return { started: true, count: undo.items.length };
  }

  async openMissing(platformValue: string, storeValue: string | undefined, variantIds: number[], userId: number) {
    const platform = this.platform(platformValue);
    const store = normalizeStoreCode(storeValue);
    if (!this.canOpen(platform, store)) throw new BadRequestException('Erhan Flowers için Trendrum\'a buradan ürün açılmaz.');
    if (!Array.isArray(variantIds) || !variantIds.length) throw new BadRequestException('Ürün seçilmedi.');
    this.start('OPEN', platform, store, variantIds.length);
    try {
      const { match } = await this.load(platform, store);
      const wanted = new Set(variantIds.map(Number));
      const rows = match.missing.filter((m) => wanted.has(m.variantId) && !m.sharedCode);
      if (!rows.length) throw new BadRequestException(`Seçilen ürünler ${LABEL[platform]} mağazanızda zaten var veya model kodu başka ürünle ortak.`);
      this.job.total = rows.length;
      this.background(async () => {
        for (const row of rows) {
          this.job.step = row.name;
          try {
            // Yeni ilan Trendyol fiyatıyla açılsın (platform fiyat alanında eski değer kalmış olabilir)
            await this.integrations.rememberPlatformPrice(platform, row.variantId, row.price);
            const res = await this.publishing.send([row.variantId], userId, { platforms: [platform], trendyolPrice: true });
            const bad = res.results.find((r) => !r.ok) as { errorMessage?: string | null } | undefined;
            if (bad || !res.results.length) this.fail(`${row.name}: ${bad?.errorMessage ?? 'gönderilemedi'}`);
            else this.job.ok += 1;
          } catch (error) {
            this.fail(`${row.name}: ${error instanceof Error ? error.message : String(error)}`);
          }
          this.job.done += 1;
        }
      });
      return { started: true, count: rows.length };
    } catch (error) {
      this.finish();
      throw error;
    }
  }

  private async upload(kind: ListingChangeKind, platform: MatchPlatform, store: StoreCode, targets: Target[]) {
    const adapter = await this.integrations.listingAdapter(platform, store);
    const uploads: string[] = [];
    let sent: Target[] = [];
    for (let i = 0; i < targets.length; i += CHUNK) {
      const chunk = targets.slice(i, i + CHUNK);
      this.job.step = `${LABEL[platform]} mağazasına gönderiliyor`;
      try {
        const id = await adapter.uploadChanges(kind, chunk);
        if (id) uploads.push(id);
        sent = sent.concat(chunk);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.fail(`${chunk.length} ürün gönderilemedi: ${message}`, chunk.length);
        this.job.done += chunk.length;
      }
    }

    // Platformlar asenkron işler: ilan listesi yeniden okunup gerçekten değişenler sayılır
    let pending = sent;
    const doneBefore = this.job.done;
    let readError = '';
    for (let attempt = 0; attempt < 9 && pending.length; attempt += 1) {
      this.job.step = `${LABEL[platform]} fiyat/stoğu değişti mi kontrol ediliyor`;
      await wait(attempt === 0 ? 8000 : 20000);
      try {
        const live = new Map((await adapter.fetchListings()).map((l) => [keyOf(l), kind === 'PRICE' ? l.price : l.stock]));
        const isDone = (t: Target) => Math.abs((live.get(keyOf(t)) ?? -1) - (kind === 'PRICE' ? t.price : t.stock)) < 0.01;
        const confirmed = pending.filter(isDone);
        pending = pending.filter((t) => !isDone(t));
        readError = '';
        if (kind === 'PRICE') {
          for (const t of confirmed) await this.integrations.rememberPlatformPrice(platform, t.variantId, t.price);
        }
        this.job.ok += confirmed.length;
        this.job.done = doneBefore + (sent.length - pending.length);
      } catch (error) {
        readError = error instanceof Error ? error.message : String(error);
      }
    }
    if (!pending.length) return;

    const reasons = new Map<string, string>();
    for (const id of uploads) {
      for (const e of await adapter.uploadReasons(kind, id).catch(() => [])) {
        for (const code of e.codes) reasons.set(listingKey(code), e.message);
        if (!e.codes.length) this.note(`${LABEL[platform]}: ${e.message}`);
      }
    }
    for (const t of pending) {
      this.fail(`${t.name} (${t.stockCode}): ${reasons.get(listingKey(t.listingId)) ?? reasons.get(listingKey(t.stockCode)) ?? (readError ? `kontrol edilemedi — ${readError}` : `gönderildi ama ${LABEL[platform]} mağazasında henüz değişmedi; birazdan listeyi yenileyip bakın`)}`);
    }
    this.job.done = doneBefore + sent.length;
  }

  private async readUndo(platform: MatchPlatform): Promise<Undo | null> {
    const row = await this.prisma.appSetting.findUnique({ where: { key: undoKey(platform) } });
    if (!row) return null;
    try {
      const undo = JSON.parse(row.value) as Undo;
      // İlk sürümün (sadece Hepsiburada) kaydı: hepsiburadaSku / merchantSku / value
      const items = (undo.items as Array<Target & { hepsiburadaSku?: string; merchantSku?: string; value?: number }>)
        .map((t) => ({ ...t, listingId: t.listingId ?? t.hepsiburadaSku ?? '', stockCode: t.stockCode ?? t.merchantSku ?? '', price: t.price ?? t.value ?? 0, listPrice: t.listPrice ?? 0 }));
      return { ...undo, items };
    } catch {
      return null;
    }
  }

  private start(kind: NonNullable<Job['kind']>, platform: MatchPlatform, store: StoreCode, total: number) {
    if (this.job.running) throw new BadRequestException('Devam eden bir eşitleme işlemi var, bitmesini bekleyin.');
    this.job = { running: true, kind, platform, store, total, done: 0, ok: 0, failed: 0, step: `${LABEL[platform]} ilanları okunuyor`, errors: [], startedAt: new Date().toISOString(), finishedAt: null };
  }

  private background(work: () => Promise<void>) {
    setImmediate(() => {
      work()
        .catch((e) => this.fail(e instanceof Error ? e.message : String(e)))
        .finally(() => this.finish());
    });
  }

  private finish() {
    this.job.running = false;
    this.job.step = '';
    this.job.finishedAt = new Date().toISOString();
  }

  private fail(message: string, count = 1) {
    this.job.failed += count;
    this.note(message);
  }

  private note(message: string) {
    if (this.job.errors.length < 100) this.job.errors.push(message);
  }
}
