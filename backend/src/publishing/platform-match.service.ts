import { assertFloraOpen, readFloraClosure } from '../common/flora-closure';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { isSiteOnlyModelCode } from '../common/site-only';
import { FLORA_PLATFORMS, normalizeStoreCode, StoreCode } from '../common/store';
import { matchPlatform, MatchRow, MatchVariant, MissingRow } from '../common/platform-match';
import { ListingChange, ListingChangeKind, listingKey, MATCH_PLATFORMS, MatchPlatform, PlatformListing } from '../integrations/adapters/platform-listing';
import { ProductCreator } from '../integrations/adapters/listing-create';
import { IntegrationsService } from '../integrations/integrations.service';
import { PrismaService } from '../prisma/prisma.service';
import { PublishingService } from './publishing.service';

// Hepsiburada / n11 / Trendrum = Trendyol: platformdaki canlı ilanlar Trendyol fiyatı/stoğu ile karşılaştırılır, kullanıcının seçtikleri
// eşitlenir, platformda olmayanlar açılır. Sonuç platformun "kabul edildi" cevabından değil, ilan listesi yeniden okunarak doğrulanır.

type Job = {
  running: boolean;
  kind: 'PRICE' | 'STOCK' | 'OPEN' | 'UNDO' | 'ALL' | null;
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
  /** Sadece ALL: pazaryeri başına sonuç */
  results: PlatformResult[];
};
/** problems: neden → kaç ürün + örnek ürün adı */
type PlatformResult = {
  platform: MatchPlatform; state: 'RUNNING' | 'DONE' | 'STOPPED' | 'ERROR'; listingCount: number; priceTotal: number; priceOk: number;
  openTotal: number; opened: number; rejected: number; waiting: number; note: string; problems: Array<{ reason: string; count: number; example: string }>;
};
type Target = ListingChange & { name: string; variantId: number };
type Undo = { at: string; store: StoreCode; items: Target[] };

const LABEL: Record<MatchPlatform, string> = { HEPSIBURADA: 'Hepsiburada', N11: 'n11', TRENDRUM: 'Trendrum', PAZARAMA: 'Pazarama', IDEFIX: 'İdefix' };
const AUTO_KEY = 'platform_match_auto';
// Gece eşitlemesinde bundan büyük düşüş gönderilmez, elle bakılması için yazılır
const AUTO_MAX_DROP = 0.3;
const undoKey = (platform: MatchPlatform, store: StoreCode) => `${platform.toLowerCase()}_match_undo${store === 'FLORA' ? '_flora' : ''}`;
const CHUNK = 500;
/** Gönderildiği halde ilanı görünmeyen ürün bu süre dolmadan yeniden gönderilmez */
const RESEND_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const OPEN_BATCH = 50;
const POLL_MS = 15_000;
const TRIAL_WAIT_MS = 10 * 60_000;
type Trial = { ok: boolean; batchId?: string };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const keyOf = (l: { listingId: string; stockCode: string }) => `${l.listingId}|${l.stockCode}`;

@Injectable()
export class PlatformMatchService {
  private readonly logger = new Logger(PlatformMatchService.name);
  private job: Job = { running: false, kind: null, platform: null, store: null, total: 0, done: 0, ok: 0, failed: 0, step: '', errors: [], startedAt: null, finishedAt: null, results: [] };

  private stopAsked = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly integrations: IntegrationsService,
    private readonly publishing: PublishingService,
  ) {}

  async status() {
    const undos = await Promise.all((['ERHAN', 'FLORA'] as const).flatMap((store) => MATCH_PLATFORMS.map(async (platform) => {
      const undo = await this.readUndo(platform, store);
      return undo?.items.length ? { platform, at: undo.at, store, count: undo.items.length } : null;
    })));
    return { job: this.job, undos: undos.filter(Boolean), auto: await this.autoEnabled() };
  }

  private platform(value: unknown): MatchPlatform {
    const text = String(value ?? '').trim().toUpperCase() as MatchPlatform;
    if (!MATCH_PLATFORMS.includes(text)) throw new BadRequestException('Pazaryeri seçilmedi.');
    return text;
  }

  private canOpen(platform: MatchPlatform, store: StoreCode) {
    return store === 'ERHAN' || platform === 'HEPSIBURADA' || platform === 'N11' || platform === 'TRENDRUM';
  }

  /** Bu platformlarda ilan barkodla açılır → ortak model kodu başka ürünün üzerine yazmaz */
  private byBarcode(platform: MatchPlatform) {
    return platform === 'PAZARAMA' || platform === 'IDEFIX';
  }

  private storePlatforms(store: StoreCode): MatchPlatform[] {
    return MATCH_PLATFORMS.filter((p) => store !== 'FLORA' || (FLORA_PLATFORMS as readonly string[]).includes(p));
  }

  private async autoEnabled() {
    return (await this.prisma.appSetting.findUnique({ where: { key: AUTO_KEY } }))?.value === 'ON';
  }

  async setAuto(enabled: boolean) {
    const value = enabled ? 'ON' : 'OFF';
    await this.prisma.appSetting.upsert({ where: { key: AUTO_KEY }, create: { key: AUTO_KEY, value }, update: { value } });
    return { auto: enabled };
  }

  // Trendyol senkronundan sonra, gece bir kez (varsayılan kapalı)
  @Cron('40 5 * * *', { timeZone: 'Europe/Istanbul' })
  async nightly() {
    if (!(await this.autoEnabled()) || this.job.running) return;
    for (const store of ['ERHAN', 'FLORA'] as const) {
      if (store === 'FLORA' && (await readFloraClosure(this.prisma)).closed) continue;
      this.start('PRICE', this.storePlatforms(store)[0], store, 0);
      try {
        await this.syncAll(store, AUTO_MAX_DROP);
      } catch (error) {
        this.fail(error instanceof Error ? error.message : String(error));
      } finally {
        this.finish();
      }
      this.logger.log(`Gece fiyat eşitlemesi ${store}: ${this.job.ok} tamam, ${this.job.failed} olmadı. ${this.job.errors.slice(0, 5).join(' | ')}`);
    }
  }

  /** Mağazanın tüm pazaryerlerinde fiyatı farklı ilanları Trendyol fiyatına getirir */
  async applyAllPrices(storeValue?: string) {
    const store = normalizeStoreCode(storeValue);
    if (store === 'FLORA') await assertFloraOpen(this.prisma);
    this.start('PRICE', this.storePlatforms(store)[0], store, 0);
    this.background(() => this.syncAll(store));
    return { started: true };
  }

  private async syncAll(store: StoreCode, maxDrop = 1) {
    for (const platform of this.storePlatforms(store)) {
      this.job.platform = platform;
      this.job.step = `${LABEL[platform]} ilanları okunuyor`;
      try {
        const { match } = await this.load(platform, store);
        const different = match.rows.filter((r) => r.priceDiff);
        const rows = different.filter((r) => r.trendyolPrice >= r.platformPrice * (1 - maxDrop));
        for (const r of different) if (!rows.includes(r)) this.note(`${LABEL[platform]} — ${r.name}: ${r.platformPrice} TL → ${r.trendyolPrice} TL büyük düşüş, otomatik gönderilmedi`);
        if (!rows.length) continue;
        this.job.total += rows.length;
        await this.upload('PRICE', platform, store, await this.targets('PRICE', platform, store, rows));
      } catch (error) {
        // Bir pazaryeri okunamazsa diğerleri devam eder
        this.fail(`${LABEL[platform]}: ${error instanceof Error ? error.message : String(error)}`, 0);
      }
    }
  }

  private async targets(kind: ListingChangeKind, platform: MatchPlatform, store: StoreCode, rows: MatchRow[]): Promise<Target[]> {
    const current = (r: MatchRow): Target => ({ listingId: r.listingId, stockCode: r.stockCode, barcode: r.barcode, price: r.platformPrice, listPrice: r.platformListPrice, stock: r.platformStock, name: r.name, variantId: r.variantId });
    if (kind === 'STOCK') return rows.map((r) => ({ ...current(r), stock: r.targetStock }));
    const undo: Undo = { at: new Date().toISOString(), store, items: rows.filter((r) => r.platformPrice > 0).map(current) };
    const value = JSON.stringify(undo);
    await this.prisma.appSetting.upsert({ where: { key: undoKey(platform, store) }, create: { key: undoKey(platform, store), value }, update: { value } });
    return rows.map((r) => ({ ...current(r), price: r.trendyolPrice, listPrice: 0 }));
  }

  private async load(platform: MatchPlatform, store: StoreCode) {
    if (!this.storePlatforms(store).includes(platform)) throw new BadRequestException(`Flora Yapay Çiçek için ${LABEL[platform]} tanımlı değil.`);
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
    const match = matchPlatform(listings, mapped, catalog);
    // Platform fiyatı başka birimde (kuruş) veya yanlış alandan okunuyorsa toplu yanlış fiyat gitmesin
    const ratios = match.rows.filter((r) => r.active && r.platformPrice > 0 && r.trendyolPrice > 0).map((r) => r.platformPrice / r.trendyolPrice).sort((a, b) => a - b);
    const median = ratios[Math.floor(ratios.length / 2)] ?? 1;
    if (median > 10 || median < 0.1) throw new BadRequestException(`${LABEL[platform]} fiyatları Trendyol'un yaklaşık ${median.toFixed(2)} katı görünüyor; fiyat birimi farklı olabilir. Güvenlik için işlem yapılmadı.`);
    return { listings, catalogOk: catalog !== null, match };
  }

  async compare(platformValue: string, storeValue?: string) {
    const platform = this.platform(platformValue);
    const store = normalizeStoreCode(storeValue);
    const { listings, catalogOk, match } = await this.load(platform, store);
    // Daha önce ERP'den platforma başarıyla gönderilen ama henüz ilanı görünmeyen ürünler işaretlenir
    const sentAt = match.missing.length ? await this.sentAt(platform) : new Map<number, Date>();
    return {
      platform,
      store,
      canOpen: this.canOpen(platform, store),
      listingCount: listings.length,
      catalogOk,
      sameCount: match.rows.filter((r) => !r.priceDiff && !r.stockDiff).length,
      rows: match.rows.filter((r) => r.priceDiff || r.stockDiff),
      missing: match.missing.map((m) => ({ ...m, sharedCode: m.sharedCode && !this.byBarcode(platform), sentAt: sentAt.get(m.variantId) ?? null })),
      unmatched: match.unmatched,
    };
  }

  private async sentAt(platform: MatchPlatform) {
    const sent = await this.prisma.$queryRaw<Array<{ variantId: number; at: Date }>>`
      SELECT variant_id AS "variantId", MAX(created_at) AS at FROM publishing_logs
      WHERE action_type = 'LIVE_SEND' AND status = 'SUCCESS' AND request_payload->>'platform' = ${platform}
      GROUP BY variant_id`.catch((e) => { this.logger.warn(`Gönderim kaydı okunamadı: ${String(e)}`); return []; });
    return new Map(sent.map((s) => [Number(s.variantId), s.at]));
  }

  // ── Tüm ilanlar tüm pazaryerlerinde, aynı fiyat (kullanıcı kararı, 02.01.2027) ──
  // Her pazaryeri için sırayla: fiyatı farklı ilanlar Trendyol fiyatına, mağazada olmayanlar yeni ilan. Tekrar basınca sadece
  // kalanlar gider: ilanı olan, platformda kaydı olan ve son 7 günde gönderilmiş ürün yeniden açılmaz.
  async applyEverything(userId: number) {
    this.start('ALL', MATCH_PLATFORMS[0], 'ERHAN', 0);
    this.background(async () => {
      for (const platform of this.storePlatforms('ERHAN')) {
        if (this.stopAsked) break;
        const result: PlatformResult = { platform, state: 'RUNNING', listingCount: 0, priceTotal: 0, priceOk: 0, openTotal: 0, opened: 0, rejected: 0, waiting: 0, note: '', problems: [] };
        this.job.results.push(result);
        this.job.platform = platform;
        this.job.step = `${LABEL[platform]} ilanları okunuyor`;
        try {
          await this.completePlatform(platform, result, userId);
          if (result.state === 'RUNNING') result.state = this.stopAsked ? 'STOPPED' : 'DONE';
        } catch (error) {
          // Bir pazaryerindeki hata diğerlerini durdurmaz
          result.state = 'ERROR';
          result.note = error instanceof Error ? error.message : String(error);
        }
      }
    });
    return { started: true };
  }

  stop() {
    if (this.job.running && this.job.kind === 'ALL') this.stopAsked = true;
    return { ok: true };
  }

  private async completePlatform(platform: MatchPlatform, result: PlatformResult, userId: number) {
    const { listings, match, catalogOk } = await this.load(platform, 'ERHAN');
    result.listingCount = listings.length;

    const prices = match.rows.filter((r) => r.priceDiff);
    if (prices.length) {
      result.priceTotal = prices.length;
      this.job.total += prices.length;
      const before = this.job.ok;
      await this.upload('PRICE', platform, 'ERHAN', await this.targets('PRICE', platform, 'ERHAN', prices));
      result.priceOk = this.job.ok - before;
    }
    if (this.stopAsked) return;

    const sentAt = await this.sentAt(platform);
    const recent = Date.now() - RESEND_AFTER_MS;
    const problem = (reason: string, name: string) => {
      const same = result.problems.find((p) => p.reason === reason);
      if (same) same.count += 1;
      else if (result.problems.length < 30) result.problems.push({ reason, count: 1, example: name });
    };
    // İdefix'te onay bekleyenleri ancak bu liste gösterir; okunamadıysa aynı ürünü ikinci kez göndermemek için açılmaz
    if (!catalogOk && platform === 'IDEFIX') { result.state = 'STOPPED'; result.note = 'Onay bekleyen ürünlerin listesi okunamadı; aynı ürün ikinci kez gitmesin diye yeni ilan açılmadı.'; return; }
    const rows: MissingRow[] = [];
    for (const m of match.missing) {
      const at = sentAt.get(m.variantId);
      if (m.inCatalog || (at && new Date(at).getTime() > recent)) result.waiting += 1;
      else if (m.sharedCode && !this.byBarcode(platform)) problem('Model kodu başka bir ürünle aynı; kodu değiştirilmeden açılamaz', m.name);
      else rows.push(m);
    }
    result.openTotal = rows.length;
    this.job.total += rows.length;
    if (!rows.length) return;
    const bad = (row: MissingRow, reason: string) => { result.rejected += 1; this.job.failed += 1; problem(reason, row.name); };
    if (this.byBarcode(platform)) await this.openInBatches(platform, rows, userId, result, bad);
    else await this.openOneByOne(platform, rows, userId, result, bad);
  }

  private async openOneByOne(platform: MatchPlatform, rows: MissingRow[], userId: number, result: PlatformResult, bad: (row: MissingRow, reason: string) => void) {
    let streak = 0;
    for (const row of rows) {
      if (this.stopAsked) return;
      this.job.step = `${LABEL[platform]}: ${row.name}`;
      if (!(await this.publishing.hasPlatformCategory(row.variantId, platform))) {
        this.job.done += 1;
        bad(row, `${LABEL[platform]} kategori numarası girilmemiş (Kategoriler sayfasından girin)`);
        continue;
      }
      const error = await this.openOne(platform, row, userId);
      this.job.done += 1;
      if (!error) { streak = 0; result.opened += 1; this.job.ok += 1; continue; }
      bad(row, error);
      streak += 1;
      if (streak >= 8) {
        result.state = 'STOPPED';
        result.note = `Arka arkaya ${streak} ürün açılamadı, kalan ${rows.length - result.opened - result.rejected} ürün gönderilmedi. Nedeni aşağıda.`;
        return;
      }
    }
  }

  /** Hata metni ya da null */
  private async openOne(platform: MatchPlatform, row: MissingRow, userId: number): Promise<string | null> {
    try {
      // Yeni ilan Trendyol fiyatıyla açılsın (platform fiyat alanında eski değer kalmış olabilir)
      await this.integrations.rememberPlatformPrice(platform, row.variantId, row.price);
      const res = await this.publishing.send([row.variantId], userId, { platforms: [platform] });
      const failed = res.results.find((r) => !r.ok) as { errorMessage?: string | null } | undefined;
      return failed || !res.results.length ? failed?.errorMessage ?? 'gönderilemedi' : null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  // Pazarama / İdefix: önce tek ürün denenir, platform kabul edince kalanlar paketlerle gider.
  private async openInBatches(platform: MatchPlatform, rows: MissingRow[], userId: number, result: PlatformResult, bad: (row: MissingRow, reason: string) => void) {
    const key = `market_open_trial_${platform.toLowerCase()}`;
    const save = (value: Trial) => this.prisma.appSetting.upsert({ where: { key }, create: { key, value: JSON.stringify(value) }, update: { value: JSON.stringify(value) } });
    const halt = (note: string) => { result.state = 'STOPPED'; result.note = note; };
    const queue = rows.slice();
    const pending: Array<{ batchId: string; adapter: ProductCreator; rows: MissingRow[]; logs: Map<number, number> }> = [];

    const send = async (chunk: MissingRow[]) => {
      const res = await this.publishing.openBatch(platform, chunk.map((r) => r.variantId), userId);
      for (const row of chunk) { const e = res.errors.get(row.variantId); if (e) { bad(row, e); this.job.done += 1; } }
      const sent = chunk.filter((r) => res.sent.includes(r.variantId));
      if (sent.length && res.batchId) pending.push({ batchId: res.batchId, adapter: res.adapter, rows: sent, logs: res.logs });
      else { result.opened += sent.length; this.job.ok += sent.length; this.job.done += sent.length; }
      return { sent, batchId: res.batchId, error: chunk.length === 1 ? res.errors.get(chunk[0].variantId) : undefined };
    };
    // Paketin sonucu: reddedilenler yazılır ve yeniden gönderilebilir olur. Süre dolarsa false (platform hâlâ işliyor)
    const settle = async (batch: (typeof pending)[number], maxMs: number) => {
      for (let waited = 0; ; waited += POLL_MS) {
        const state = await batch.adapter.createState(batch.batchId);
        if (state.done) {
          const all = state.rejected.get('');
          for (const row of batch.rows) {
            const reason = state.rejected.get(row.barcode) ?? all;
            if (reason) { bad(row, reason); const log = batch.logs.get(row.variantId); if (log) await this.publishing.rejectOpened(log, reason); } else { result.opened += 1; this.job.ok += 1; }
            this.job.done += 1;
          }
          if (state.info) result.note = state.info;
          return true;
        }
        if (waited >= maxMs || this.stopAsked) return false;
        await wait(POLL_MS);
      }
    };

    const trial = await this.readTrial(key);
    if (!trial?.ok) {
      this.job.step = `${LABEL[platform]}: önce tek ürün deneniyor`;
      if (trial?.batchId) {
        // Önceki denemenin sonucu bekleniyordu
        const res = await (await this.publishing.productCreator(platform)).createState(trial.batchId);
        if (!res.done) return halt('Deneme ürünü hâlâ pazaryerinin işlem sırasında. Biraz sonra tekrar basın.');
        if (!res.rejected.size) await save({ ok: true });
        else {
          await save({ ok: false });
          for (const reason of res.rejected.values()) return halt(`Deneme ürünü reddedildi: ${reason}`);
        }
      }
      if (!(await this.readTrial(key))?.ok) {
        for (let attempt = 0; ; attempt += 1) {
          const row = queue.shift();
          if (!row) return;
          const before = result.opened;
          const sent = await send([row]);
          if (sent.error) { if (attempt >= 4) return halt(`İlk ${attempt + 1} ürün hazırlanamadı, kalanlar gönderilmedi. Nedeni aşağıda.`); continue; }
          if (!sent.batchId) return halt('Pazaryeri işlem numarası vermedi; deneme ürününü satıcı panelinden kontrol edin.');
          await save({ ok: false, batchId: sent.batchId });
          const batch = pending.shift()!;
          if (!(await settle(batch, TRIAL_WAIT_MS))) { result.waiting += 1; this.job.done += 1; return halt('Deneme ürünü gönderildi, pazaryeri hâlâ işliyor. Biraz sonra tekrar basın; kabul edilince kalanlar gider.'); }
          if (result.opened === before) { await save({ ok: false }); return halt('Deneme ürünü reddedildi, kalanlar gönderilmedi. Nedeni aşağıda.'); }
          await save({ ok: true });
          break;
        }
      }
    }

    while (queue.length && !this.stopAsked) {
      const chunk = queue.splice(0, OPEN_BATCH);
      this.job.step = `${LABEL[platform]}: ${rows.length - queue.length} / ${rows.length} yeni ilan gönderiliyor`;
      await send(chunk);
    }
    this.job.step = `${LABEL[platform]}: gönderilen ilanların sonucu bekleniyor`;
    for (const batch of pending) {
      const ok = await settle(batch, 3 * 60_000).catch((e) => { result.note = `Sonuç okunamadı: ${e instanceof Error ? e.message : String(e)}`; return false; });
      if (!ok) { result.waiting += batch.rows.length; this.job.done += batch.rows.length; }
    }
  }

  private async readTrial(key: string): Promise<Trial | null> {
    const row = await this.prisma.appSetting.findUnique({ where: { key } });
    try { return row ? (JSON.parse(row.value) as Trial) : null; } catch { return null; }
  }

  async applyPrices(platform: string, storeValue: string | undefined, keys: string[]) {
    return this.applyValues('PRICE', this.platform(platform), normalizeStoreCode(storeValue), keys);
  }

  async applyStocks(platform: string, storeValue: string | undefined, keys: string[]) {
    return this.applyValues('STOCK', this.platform(platform), normalizeStoreCode(storeValue), keys);
  }

  private async applyValues(kind: ListingChangeKind, platform: MatchPlatform, store: StoreCode, keys: string[]) {
    if (!Array.isArray(keys) || !keys.length) throw new BadRequestException('Ürün seçilmedi.');
    if (store === 'FLORA') await assertFloraOpen(this.prisma);
    this.start(kind, platform, store, keys.length);
    try {
      // Ekrandaki liste eskimiş olabilir: fark platformdan yeniden okunur, artık aynı olanlar gönderilmez
      const { match } = await this.load(platform, store);
      const wanted = new Set(keys.map(String));
      const rows = match.rows.filter((r) => wanted.has(r.key) && (kind === 'PRICE' ? r.priceDiff : r.stockDiff));
      if (!rows.length) throw new BadRequestException('Seçilen ürünlerde fark kalmamış. Listeyi yenileyin.');
      const targets = await this.targets(kind, platform, store, rows);
      this.job.total = targets.length;
      this.background(() => this.upload(kind, platform, store, targets));
      return { started: true, count: targets.length };
    } catch (error) {
      this.finish();
      throw error;
    }
  }

  async undoPrices(platformValue: string, storeValue?: string) {
    const platform = this.platform(platformValue);
    const store = normalizeStoreCode(storeValue);
    if (store === 'FLORA') await assertFloraOpen(this.prisma);
    const undo = await this.readUndo(platform, store);
    if (!undo?.items.length) throw new BadRequestException('Geri alınacak fiyat işlemi yok.');
    this.start('UNDO', platform, undo.store, undo.items.length);
    this.background(async () => {
      // Trendrum fiyatı stokla birlikte ister → eski değil, şu anki stok gönderilsin
      const live = new Map((await (await this.integrations.listingAdapter(platform, undo.store)).fetchListings()).map((l) => [keyOf(l), l]));
      const items = undo.items.filter((t) => live.has(keyOf(t))).map((t) => ({ ...t, stock: live.get(keyOf(t))!.stock }));
      this.job.total = items.length;
      await this.upload('PRICE', platform, undo.store, items);
      if (!this.job.failed) await this.prisma.appSetting.delete({ where: { key: undoKey(platform, store) } }).catch(() => undefined);
    });
    return { started: true, count: undo.items.length };
  }

  async openMissing(platformValue: string, storeValue: string | undefined, variantIds: number[], userId: number) {
    const platform = this.platform(platformValue);
    const store = normalizeStoreCode(storeValue);
    if (!this.canOpen(platform, store)) throw new BadRequestException(`${LABEL[platform]} mağazasına buradan ürün açılmaz.`);
    if (!Array.isArray(variantIds) || !variantIds.length) throw new BadRequestException('Ürün seçilmedi.');
    this.start('OPEN', platform, store, variantIds.length);
    try {
      const { match } = await this.load(platform, store);
      const wanted = new Set(variantIds.map(Number));
      const rows = match.missing.filter((m) => wanted.has(m.variantId) && (!m.sharedCode || this.byBarcode(platform)));
      if (!rows.length) throw new BadRequestException(`Seçilen ürünler ${LABEL[platform]} mağazanızda zaten var veya model kodu başka ürünle ortak.`);
      this.job.total = rows.length;
      this.background(async () => {
        for (const row of rows) {
          this.job.step = row.name;
          const error = await this.openOne(platform, row, userId);
          if (error) this.fail(`${row.name}: ${error}`);
          else this.job.ok += 1;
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
      this.fail(`${t.name} (${t.stockCode}): ${reasons.get(listingKey(t.listingId)) ?? reasons.get(listingKey(t.stockCode)) ?? (readError ? `kontrol edilemedi — ${readError}` : `gönderildi ama ${LABEL[platform]} mağazasında henüz değişmedi; ${platform === 'PAZARAMA' ? 'Pazarama 4 saate kadar bekletebilir, sonra' : 'birazdan'} listeyi yenileyip bakın`)}`);
    }
    this.job.done = doneBefore + sent.length;
  }

  private async readUndo(platform: MatchPlatform, store: StoreCode): Promise<Undo | null> {
    const row = await this.prisma.appSetting.findUnique({ where: { key: undoKey(platform, store) } });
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
    this.job = { running: true, kind, platform, store, total, done: 0, ok: 0, failed: 0, step: `${LABEL[platform]} ilanları okunuyor`, errors: [], startedAt: new Date().toISOString(), finishedAt: null, results: [] };
    this.stopAsked = false;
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
