import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { isSiteOnlyModelCode } from '../common/site-only';
import { normalizeStoreCode, StoreCode } from '../common/store';
import { matchHepsiburada, MatchVariant } from '../common/hepsiburada-match';
import { HbListing, HbUploadKind, hbKey } from '../integrations/adapters/hepsiburada.adapter';
import { IntegrationsService } from '../integrations/integrations.service';
import { PrismaService } from '../prisma/prisma.service';
import { PublishingService } from './publishing.service';

// Hepsiburada = Trendyol: HB'deki canlı ilanlar Trendyol fiyatı/stoğu ile karşılaştırılır, kullanıcının seçtikleri
// eşitlenir, HB'de olmayanlar açılır. Sonuç HB'nin "kabul edildi" cevabından değil, ilan listesi yeniden okunarak doğrulanır.

type Job = {
  running: boolean;
  kind: 'PRICE' | 'STOCK' | 'OPEN' | 'UNDO' | null;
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
type Target = { hepsiburadaSku: string; merchantSku: string; value: number; name: string; variantId: number };
type Undo = { at: string; store: StoreCode; items: Target[] };

const UNDO_KEY = 'hepsiburada_match_undo';
const CHUNK = 500;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const keyOf = (l: { hepsiburadaSku: string; merchantSku: string }) => `${l.hepsiburadaSku}|${l.merchantSku}`;

@Injectable()
export class HepsiburadaMatchService {
  private readonly logger = new Logger(HepsiburadaMatchService.name);
  private job: Job = { running: false, kind: null, store: null, total: 0, done: 0, ok: 0, failed: 0, step: '', errors: [], startedAt: null, finishedAt: null };

  constructor(
    private readonly prisma: PrismaService,
    private readonly integrations: IntegrationsService,
    private readonly publishing: PublishingService,
  ) {}

  async status() {
    const undo = await this.readUndo();
    return { job: this.job, lastUndo: undo ? { at: undo.at, store: undo.store, count: undo.items.length } : null };
  }

  private async load(store: StoreCode) {
    const adapter = await this.integrations.hepsiburadaAdapter(store);
    let listings: HbListing[];
    let catalog: Array<{ merchantSku: string; barcode: string }> | null;
    try {
      [listings, catalog] = await Promise.all([adapter.fetchListings(), adapter.fetchCatalogCodes()]);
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
        // Sıra PublishingService.resolveModelCode ile aynı: ilk kod HB'ye merchantSku olarak giden koddur
        modelCodes: [v.proposedModelCode, v.currentModelCode, v.product?.modelCode, v.supplierStockCode].map((c) => String(c ?? '').trim()).filter(Boolean),
        active: v.status === 'ACTIVE',
        price: Number(v.trendyolSalePrice ?? 0),
        stock: Number(v.stockQuantity ?? 0),
      }))
      .filter((v) => ![v.barcode, ...v.modelCodes].some((c) => isSiteOnlyModelCode(c)));
    return { adapter, listings, catalogOk: catalog !== null, match: matchHepsiburada(listings, mapped, catalog) };
  }

  async compare(storeValue?: string) {
    const store = normalizeStoreCode(storeValue);
    const { listings, catalogOk, match } = await this.load(store);
    // Daha önce ERP'den HB'ye başarıyla gönderilen ama henüz ilanı görünmeyen ürünler işaretlenir
    const sent = match.missing.length
      ? await this.prisma.$queryRaw<Array<{ variantId: number; at: Date }>>`
          SELECT variant_id AS "variantId", MAX(created_at) AS at FROM publishing_logs
          WHERE action_type = 'LIVE_SEND' AND status = 'SUCCESS' AND request_payload->>'platform' = 'HEPSIBURADA'
          GROUP BY variant_id`.catch((e) => { this.logger.warn(`Gönderim kaydı okunamadı: ${String(e)}`); return []; })
      : [];
    const sentAt = new Map(sent.map((s) => [Number(s.variantId), s.at]));
    return {
      store,
      listingCount: listings.length,
      catalogOk,
      sameCount: match.rows.filter((r) => !r.priceDiff && !r.stockDiff).length,
      rows: match.rows.filter((r) => r.priceDiff || r.stockDiff),
      missing: match.missing.map((m) => ({ ...m, sentAt: sentAt.get(m.variantId) ?? null })),
      unmatched: match.unmatched,
    };
  }

  async applyPrices(storeValue: string | undefined, keys: string[]) {
    return this.applyValues('PRICE', normalizeStoreCode(storeValue), keys);
  }

  async applyStocks(storeValue: string | undefined, keys: string[]) {
    return this.applyValues('STOCK', normalizeStoreCode(storeValue), keys);
  }

  private async applyValues(kind: 'PRICE' | 'STOCK', store: StoreCode, keys: string[]) {
    if (!Array.isArray(keys) || !keys.length) throw new BadRequestException('Ürün seçilmedi.');
    this.start(kind, store, keys.length);
    try {
      // Ekrandaki liste eskimiş olabilir: fark HB'den yeniden okunur, artık aynı olanlar gönderilmez
      const { match } = await this.load(store);
      const wanted = new Set(keys.map(String));
      const rows = match.rows.filter((r) => wanted.has(r.key) && (kind === 'PRICE' ? r.priceDiff : r.stockDiff));
      if (!rows.length) throw new BadRequestException('Seçilen ürünlerde fark kalmamış. Listeyi yenileyin.');
      const targets: Target[] = rows.map((r) => ({ hepsiburadaSku: r.hepsiburadaSku, merchantSku: r.merchantSku, name: r.name, variantId: r.variantId, value: kind === 'PRICE' ? r.trendyolPrice : r.targetStock }));
      if (kind === 'PRICE') {
        const undo: Undo = { at: new Date().toISOString(), store, items: rows.filter((r) => r.hbPrice > 0).map((r) => ({ hepsiburadaSku: r.hepsiburadaSku, merchantSku: r.merchantSku, name: r.name, variantId: r.variantId, value: r.hbPrice })) };
        const value = JSON.stringify(undo);
        await this.prisma.appSetting.upsert({ where: { key: UNDO_KEY }, create: { key: UNDO_KEY, value }, update: { value } });
      }
      this.job.total = targets.length;
      this.background(() => this.upload(kind === 'PRICE' ? 'price-uploads' : 'stock-uploads', store, targets));
      return { started: true, count: targets.length };
    } catch (error) {
      this.finish();
      throw error;
    }
  }

  async undoPrices() {
    const undo = await this.readUndo();
    if (!undo?.items.length) throw new BadRequestException('Geri alınacak Hepsiburada fiyat işlemi yok.');
    this.start('UNDO', undo.store, undo.items.length);
    this.background(async () => {
      await this.upload('price-uploads', undo.store, undo.items);
      if (!this.job.failed) await this.prisma.appSetting.delete({ where: { key: UNDO_KEY } }).catch(() => undefined);
    });
    return { started: true, count: undo.items.length };
  }

  async openMissing(storeValue: string | undefined, variantIds: number[], userId: number) {
    const store = normalizeStoreCode(storeValue);
    if (!Array.isArray(variantIds) || !variantIds.length) throw new BadRequestException('Ürün seçilmedi.');
    this.start('OPEN', store, variantIds.length);
    try {
      const { match } = await this.load(store);
      const wanted = new Set(variantIds.map(Number));
      const rows = match.missing.filter((m) => wanted.has(m.variantId) && !m.sharedCode);
      if (!rows.length) throw new BadRequestException('Seçilen ürünler Hepsiburada\'da zaten var veya model kodu başka ürünle ortak.');
      this.job.total = rows.length;
      this.background(async () => {
        for (const row of rows) {
          this.job.step = row.name;
          try {
            // Yeni ilan Trendyol fiyatıyla açılsın (HB fiyat alanında eski değer kalmış olabilir)
            await this.prisma.trendyolProductVariant.update({ where: { id: row.variantId }, data: { hepsiburadaSalePrice: row.price } });
            const res = await this.publishing.send([row.variantId], userId, { platforms: ['HEPSIBURADA'] });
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

  private async upload(kind: HbUploadKind, store: StoreCode, targets: Target[]) {
    const adapter = await this.integrations.hepsiburadaAdapter(store);
    const uploads: string[] = [];
    let sent: Target[] = [];
    for (let i = 0; i < targets.length; i += CHUNK) {
      const chunk = targets.slice(i, i + CHUNK);
      this.job.step = 'Hepsiburada\'ya gönderiliyor';
      try {
        const id = await adapter.uploadListings(kind, chunk);
        if (id) uploads.push(id);
        sent = sent.concat(chunk);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.fail(`${chunk.length} ürün gönderilemedi: ${message}`, chunk.length);
        this.job.done += chunk.length;
      }
    }

    // HB asenkron işler: ilan listesi yeniden okunup gerçekten değişenler sayılır
    let pending = sent;
    const doneBefore = this.job.done;
    let readError = '';
    for (let attempt = 0; attempt < 6 && pending.length; attempt += 1) {
      this.job.step = 'Hepsiburada\'da değişti mi kontrol ediliyor';
      await wait(attempt === 0 ? 8000 : 20000);
      try {
        const live = new Map((await adapter.fetchListings()).map((l) => [keyOf(l), kind === 'price-uploads' ? l.price : l.availableStock]));
        const isDone = (t: Target) => Math.abs((live.get(keyOf(t)) ?? -1) - t.value) < 0.01;
        const confirmed = pending.filter(isDone);
        pending = pending.filter((t) => !isDone(t));
        readError = '';
        if (kind === 'price-uploads') {
          for (const t of confirmed) await this.prisma.trendyolProductVariant.update({ where: { id: t.variantId }, data: { hepsiburadaSalePrice: t.value } }).catch(() => undefined);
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
      const result = await adapter.uploadErrors(kind, id).catch(() => null);
      for (const e of result?.errors ?? []) {
        for (const code of [e.hepsiburadaSku, e.merchantSku]) if (code) reasons.set(hbKey(code), e.message);
        if (!e.hepsiburadaSku && !e.merchantSku) this.note(`Hepsiburada: ${e.message}`);
      }
    }
    for (const t of pending) {
      this.fail(`${t.name} (${t.merchantSku}): ${reasons.get(hbKey(t.hepsiburadaSku)) ?? reasons.get(hbKey(t.merchantSku)) ?? (readError ? `kontrol edilemedi — ${readError}` : 'gönderildi ama Hepsiburada\'da henüz değişmedi; birazdan listeyi yenileyip bakın')}`);
    }
    this.job.done = doneBefore + sent.length;
  }

  private async readUndo(): Promise<Undo | null> {
    const row = await this.prisma.appSetting.findUnique({ where: { key: UNDO_KEY } });
    if (!row) return null;
    try { return JSON.parse(row.value) as Undo; } catch { return null; }
  }

  private start(kind: NonNullable<Job['kind']>, store: StoreCode, total: number) {
    if (this.job.running) throw new BadRequestException('Devam eden bir Hepsiburada işlemi var, bitmesini bekleyin.');
    this.job = { running: true, kind, store, total, done: 0, ok: 0, failed: 0, step: 'Hepsiburada ilanları okunuyor', errors: [], startedAt: new Date().toISOString(), finishedAt: null };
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
