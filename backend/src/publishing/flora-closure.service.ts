import { BadRequestException, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { FLORA_CLOSURE_KEY, FloraClosureState, FloraListing, FloraPlatform, FloraPlatformResult, readFloraClosure } from '../common/flora-closure';
import { FLORA_PLATFORMS, SITE_VISIBLE_STORE_WHERE } from '../common/store';
import { listingKey, listingNumber } from '../integrations/adapters/platform-listing';
import { TrendyolAdapter } from '../integrations/adapters/trendyol.adapter';
import { IntegrationsService } from '../integrations/integrations.service';
import { PrismaService } from '../prisma/prisma.service';

// Flora Yapay Çiçek mağazasını satışa kapatma: dört pazaryerindeki ilanların stoğu 0 yapılır (ilan silinmez).
// Kapalı işareti ilk iş olarak yazılır → ERP ilanları yeniden açamaz. Sonuç, ilan listesi yeniden okunarak doğrulanır.

type Live = FloraListing & { stockLocked: boolean };
type Job = { running: boolean; kind: 'CHECK' | 'CLOSE' | 'REOPEN' | null; steps: Partial<Record<FloraPlatform, string>>; errors: string[]; finishedAt: string | null };

const LABEL: Record<FloraPlatform, string> = { TRENDYOL: 'Trendyol', HEPSIBURADA: 'Hepsiburada', N11: 'n11', TRENDRUM: 'Trendrum' };
const CHUNK = 500;
// Fotoğrafsız Flora bambu paketleri siteden bir kez kaldırıldı (kullanıcı kararı, 31.12.2026); değer = pasife alınan kayıtlar
const BAMBOO_REMOVED_KEY = 'flora_bamboo_site_removed_v1';
const BAMBOO_PREFIX = 'FL-BMB-';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const keyOf = (l: { listingId: string; stockCode: string }) => `${l.listingId}|${l.stockCode}`;
const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

@Injectable()
export class FloraClosureService implements OnApplicationBootstrap {
  private readonly logger = new Logger(FloraClosureService.name);
  private job: Job = { running: false, kind: null, steps: {}, errors: [], finishedAt: null };
  /** İlan listesinin yeniden okunma aralıkları (platformlar asenkron işler) */
  verifyDelays = [8000, 20000, 20000, 30000, 30000, 60000, 60000];

  constructor(
    private readonly prisma: PrismaService,
    private readonly integrations: IntegrationsService,
  ) {}

  async onApplicationBootstrap() {
    try {
      await this.removeBambooFromSite();
    } catch (error) {
      this.logger.error(`Flora bambu paketleri siteden kaldırılamadı: ${text(error)}`);
    }
  }

  /** Bir kez çalışır: FL-BMB ürün kartları pasif olur (silinmez); pazaryerine bir şey göndermez */
  async removeBambooFromSite() {
    if (await this.prisma.appSetting.findUnique({ where: { key: BAMBOO_REMOVED_KEY } })) return;
    const [variants, products] = await Promise.all([
      this.prisma.trendyolProductVariant.findMany({ where: { storeCode: 'FLORA', status: 'ACTIVE', currentModelCode: { startsWith: BAMBOO_PREFIX } }, select: { id: true } }),
      this.prisma.product.findMany({ where: { storeCode: 'FLORA', status: 'ACTIVE', modelCode: { startsWith: BAMBOO_PREFIX } }, select: { id: true } }),
    ]);
    const variantIds = variants.map((v) => v.id);
    const productIds = products.map((p) => p.id);
    await this.prisma.$transaction([
      this.prisma.trendyolProductVariant.updateMany({ where: { id: { in: variantIds } }, data: { status: 'PASSIVE' } }),
      this.prisma.product.updateMany({ where: { id: { in: productIds } }, data: { status: 'PASSIVE' } }),
      this.prisma.appSetting.create({ data: { key: BAMBOO_REMOVED_KEY, value: JSON.stringify({ at: new Date().toISOString(), variantIds, productIds }) } }),
    ]);
    this.logger.log(`Flora bambu paketleri siteden kaldırıldı: ${variantIds.length} ilan, ${productIds.length} ürün kartı`);
  }

  async status() {
    const [state, siteProducts] = await Promise.all([
      readFloraClosure(this.prisma),
      this.prisma.trendyolProductVariant.findMany({
        where: { storeCode: 'FLORA', status: 'ACTIVE', stockQuantity: { gt: 0 }, trendyolSalePrice: { gt: 0 }, AND: [SITE_VISIBLE_STORE_WHERE] },
        select: { id: true, productName: true },
        orderBy: { productName: 'asc' },
      }),
    ]);
    return {
      job: this.job,
      closed: state.closed,
      closedAt: state.closedAt,
      platforms: FLORA_PLATFORMS.map((platform) => ({ platform, label: LABEL[platform], last: state.last[platform] ?? null, saved: state.snapshot[platform]?.length ?? 0 })),
      site: { removedAt: state.site?.at ?? null, products: siteProducts.map((p) => p.productName) },
    };
  }

  /** Sadece okur: dört mağazada kaç ilan satışta */
  check() {
    this.start('CHECK');
    this.background(async () => {
      const state = await readFloraClosure(this.prisma);
      await this.each(async (platform) => { await this.read(platform, state); });
      await this.save(state);
    });
    return { started: true };
  }

  close() {
    this.start('CLOSE');
    this.background(() => this.closeAll());
    return { started: true };
  }

  /** Kapalıyken satışa dönen ilan (ör. yeni onaylanan) kalmasın: her sabah bir kez daha kontrol edilir */
  @Cron('10 6 * * *', { timeZone: 'Europe/Istanbul' })
  async nightly() {
    if (this.job.running || !(await readFloraClosure(this.prisma)).closed) return;
    this.start('CLOSE');
    try {
      await this.closeAll();
    } catch (error) {
      this.job.errors.push(text(error));
    } finally {
      this.finish();
    }
    if (this.job.errors.length) this.logger.warn(`Flora kapalı kontrolü: ${this.job.errors.slice(0, 5).join(' | ')}`);
  }

  private async closeAll() {
    const state = await readFloraClosure(this.prisma);
    state.closed = true;
    state.closedAt ??= new Date().toISOString();
    await this.save(state); // önce kilit
    await this.each(async (platform) => {
      const live = await this.read(platform, state);
      const open = live.filter((l) => l.stock > 0);
      const locked = open.filter((l) => l.stockLocked);
      if (locked.length) this.note(platform, `${locked.length} ilanın stoğunu platformun deposu yönetiyor, platform panelinden kapatın`);
      const targets = open.filter((l) => !l.stockLocked);
      if (!targets.length) return;
      // Eski stoklar gönderimden önce saklanır; daha önce saklanan kaydın üstüne yazılmaz
      const saved = new Map((state.snapshot[platform] ?? []).map((l) => [keyOf(l), l]));
      for (const { stockLocked: _locked, ...l } of targets) if (!saved.has(keyOf(l))) saved.set(keyOf(l), l);
      state.snapshot[platform] = [...saved.values()];
      await this.save(state);
      await this.push(platform, targets.map((l) => ({ ...l, stock: 0 })), state);
    });
    await this.save(state);
  }

  async reopen() {
    const state = await readFloraClosure(this.prisma);
    if (!state.closed) throw new BadRequestException('Flora mağazası zaten açık.');
    this.start('REOPEN');
    this.background(async () => {
      state.closed = false;
      state.closedAt = null;
      await this.save(state);
      await this.each(async (platform) => {
        const saved = state.snapshot[platform] ?? [];
        if (!saved.length) return;
        const live = new Map((await this.read(platform, state)).map((l) => [keyOf(l), l]));
        // Güncel fiyat + kapatmadan önceki stok; bu arada kaldırılan ilan atlanır
        const targets = saved.filter((l) => live.get(keyOf(l))?.stock === 0).map((l) => ({ ...live.get(keyOf(l))!, stock: l.stock }));
        const pending = targets.length ? await this.push(platform, targets, state) : [];
        const left = new Set(pending.map(keyOf));
        state.snapshot[platform] = saved.filter((l) => left.has(keyOf(l)));
      });
      await this.save(state);
    });
    return { started: true };
  }

  /** Flora ürünlerini erhanflowers.com'dan kaldırır (kayıtlar pasif olur, silinmez) */
  async removeFromSite() {
    this.assertIdle();
    const state = await readFloraClosure(this.prisma);
    if (!state.closed) throw new BadRequestException('Önce Flora mağazalarını satışa kapatın.');
    const [variants, products] = await Promise.all([
      this.prisma.trendyolProductVariant.findMany({ where: { storeCode: 'FLORA', status: 'ACTIVE' }, select: { id: true } }),
      this.prisma.product.findMany({ where: { storeCode: 'FLORA', status: 'ACTIVE' }, select: { id: true } }),
    ]);
    const variantIds = variants.map((v) => v.id);
    const productIds = products.map((p) => p.id);
    state.site = {
      at: new Date().toISOString(),
      variantIds: [...new Set([...(state.site?.variantIds ?? []), ...variantIds])],
      productIds: [...new Set([...(state.site?.productIds ?? []), ...productIds])],
    };
    await this.save(state);
    await this.prisma.$transaction([
      this.prisma.trendyolProductVariant.updateMany({ where: { id: { in: variantIds } }, data: { status: 'PASSIVE' } }),
      this.prisma.product.updateMany({ where: { id: { in: productIds } }, data: { status: 'PASSIVE' } }),
    ]);
    return { removed: variantIds.length };
  }

  async restoreToSite() {
    this.assertIdle();
    const state = await readFloraClosure(this.prisma);
    if (!state.site) throw new BadRequestException('Siteden kaldırılmış Flora ürünü yok.');
    await this.prisma.$transaction([
      this.prisma.trendyolProductVariant.updateMany({ where: { id: { in: state.site.variantIds }, storeCode: 'FLORA' }, data: { status: 'ACTIVE' } }),
      this.prisma.product.updateMany({ where: { id: { in: state.site.productIds }, storeCode: 'FLORA' }, data: { status: 'ACTIVE' } }),
    ]);
    const restored = state.site.variantIds.length;
    state.site = null;
    await this.save(state);
    return { restored };
  }

  // ── Pazaryeri ────────────────────────────────────────────────

  /** Dört platform aynı anda; biri okunamazsa diğerleri sürer */
  private async each(work: (platform: FloraPlatform) => Promise<void>) {
    await Promise.all(FLORA_PLATFORMS.map(async (platform) => {
      try {
        await work(platform);
        this.job.steps[platform] = 'Bitti';
      } catch (error) {
        this.job.steps[platform] = 'Hata';
        this.note(platform, text(error));
      }
    }));
  }

  private async read(platform: FloraPlatform, state: FloraClosureState): Promise<Live[]> {
    this.job.steps[platform] = 'İlanlar okunuyor';
    try {
      const live = await this.listings(platform);
      state.last[platform] = this.result(live);
      return live;
    } catch (error) {
      state.last[platform] = { at: new Date().toISOString(), total: 0, open: 0, error: text(error) };
      throw error;
    }
  }

  private result(live: Live[]): FloraPlatformResult {
    return { at: new Date().toISOString(), total: live.length, open: live.filter((l) => l.stock > 0).length, error: null };
  }

  private async listings(platform: FloraPlatform): Promise<Live[]> {
    if (platform !== 'TRENDYOL') return (await this.integrations.listingAdapter(platform, 'FLORA')).fetchListings();
    const products = await (await this.integrations.floraTrendyol()).fetchSellerProducts(100);
    // Trendyol v2 cevabı düz ya da varyantları iç içe gelebilir
    const rows = products.flatMap((p) => (Array.isArray(p.variants) && p.variants.length ? (p.variants as Array<Record<string, unknown>>) : [p]));
    return rows.map((r) => {
      const price = (r.price && typeof r.price === 'object' ? r.price : r) as Record<string, unknown>;
      const quantity = r.quantity ?? (r.stock as Record<string, unknown> | undefined)?.quantity;
      const barcode = String(r.barcode ?? '').trim();
      // Stoğu okunamayan ilan "kapalı" sayılmasın
      if (!barcode || quantity === undefined || quantity === null) throw new Error('Trendyol ilan listesinde barkod veya stok okunamadı; işlem yapılmadı.');
      const salePrice = listingNumber(price.salePrice);
      return { listingId: barcode, stockCode: String(r.stockCode ?? '').trim(), barcode, price: salePrice, listPrice: Math.max(listingNumber(price.listPrice), salePrice), stock: listingNumber(quantity), stockLocked: false };
    });
  }

  /** Stokları gönderir, listeyi yeniden okuyup doğrular; değişmeyenleri döner */
  private async push(platform: FloraPlatform, targets: FloraListing[], state: FloraClosureState): Promise<FloraListing[]> {
    this.job.steps[platform] = `${targets.length} ilanın stoğu gönderiliyor`;
    const uploads: string[] = [];
    let sendError = '';
    for (let i = 0; i < targets.length; i += CHUNK) {
      const chunk = targets.slice(i, i + CHUNK);
      try {
        if (platform === 'TRENDYOL') {
          const priced = chunk.filter((l) => l.price > 0);
          if (!priced.length) continue;
          const res = await (await this.integrations.floraTrendyol()).pushInventoryBatch(priced.map((l) => ({ barcode: l.barcode, quantity: l.stock, salePrice: l.price, listPrice: l.listPrice })));
          if (!res.ok) throw new Error(res.message);
        } else {
          const id = await (await this.integrations.listingAdapter(platform, 'FLORA')).uploadChanges('STOCK', chunk);
          if (id) uploads.push(id);
        }
      } catch (error) {
        sendError = text(error);
        this.note(platform, `${chunk.length} ilan gönderilemedi: ${sendError}`);
      }
    }

    let pending = targets;
    let readError = '';
    for (const delay of this.verifyDelays) {
      this.job.steps[platform] = `Kontrol ediliyor (${targets.length - pending.length} / ${targets.length})`;
      await wait(delay);
      try {
        const live = await this.listings(platform);
        const stock = new Map(live.map((l) => [keyOf(l), l.stock]));
        // Stok 0 yapılan ilanı listeden çıkaran platform olursa ilan zaten satışta değildir
        pending = targets.filter((t) => (stock.get(keyOf(t)) ?? 0) !== t.stock);
        state.last[platform] = this.result(live);
        readError = '';
        if (!pending.length) break;
      } catch (error) {
        readError = text(error);
      }
    }
    if (pending.length) {
      const reasons = new Map<string, string>();
      for (const id of platform === 'TRENDYOL' ? [] : uploads) {
        const adapter = await this.integrations.listingAdapter(platform as Exclude<FloraPlatform, 'TRENDYOL'>, 'FLORA');
        for (const r of await adapter.uploadReasons('STOCK', id).catch(() => [])) for (const code of r.codes) reasons.set(listingKey(code), r.message);
      }
      if (readError) this.note(platform, `sonuç kontrol edilemedi: ${readError}`);
      else {
        this.note(platform, `${pending.length} ilanın stoğu henüz değişmedi; biraz sonra yeniden kontrol edin`);
        for (const t of pending.slice(0, 10)) this.note(platform, `${t.stockCode || t.barcode}: ${reasons.get(listingKey(t.listingId)) ?? reasons.get(listingKey(t.stockCode)) ?? 'neden bildirilmedi'}`);
      }
    }
    return pending;
  }

  // ── İş durumu ────────────────────────────────────────────────

  private async save(state: FloraClosureState) {
    const value = JSON.stringify(state);
    await this.prisma.appSetting.upsert({ where: { key: FLORA_CLOSURE_KEY }, create: { key: FLORA_CLOSURE_KEY, value }, update: { value } });
  }

  private assertIdle() {
    if (this.job.running) throw new BadRequestException('Devam eden bir Flora işlemi var, bitmesini bekleyin.');
  }

  private start(kind: NonNullable<Job['kind']>) {
    this.assertIdle();
    this.job = { running: true, kind, steps: {}, errors: [], finishedAt: null };
  }

  private background(work: () => Promise<void>) {
    setImmediate(() => {
      work()
        .catch((e) => this.job.errors.push(text(e)))
        .finally(() => this.finish());
    });
  }

  private finish() {
    this.job.running = false;
    this.job.finishedAt = new Date().toISOString();
  }

  private note(platform: FloraPlatform, message: string) {
    if (this.job.errors.length < 100) this.job.errors.push(`${LABEL[platform]}: ${message}`);
  }
}
