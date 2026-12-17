import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { BambuLeafRoundingMode, Prisma, ProductionCostGroup, StockUsageEventType, TemplateComponentScope } from '../generated/prisma-client';
import * as XLSX from 'xlsx';
import { PrismaService } from '../prisma/prisma.service';
import { PublishingService } from '../publishing/publishing.service';
import { IntegrationsService } from '../integrations/integrations.service';
import { IntegrationPlatform } from '../integrations/adapters/integration-adapter.interface';
import { OrderSyncService } from '../integrations/services/order-sync.service';

type TrendyolCatalogProduct = {
  barcode: string;
  title: string;
  brand: string | null;
  categoryName: string | null;
  description: string | null;
  quantity: number;
  salePrice: number;
  images: Array<{ url?: string } | string>;
  // Trendyol "sil" akışı ürünü veritabanından tamamen kaldırmıyor, arşivliyor
  // (archived=true, onSale=false) - bu yuzden aktif/pasif ayrımı barkodun listede
  // olup olmamasına değil, bu iki alana bakılarak yapılmalı.
  archived: boolean;
  onSale: boolean;
};

const costGroupLabels: Record<ProductionCostGroup, string> = {
  LEAF: 'Yaprak maliyeti',
  TRUNK: 'Gövde maliyeti',
  POT: 'Saksı maliyeti',
  CONSUMABLE: 'Sarf maliyeti',
  LABOR: 'İşçilik maliyeti',
  ELECTRICITY: 'Elektrik/genel gider',
  PACKAGING: 'Paketleme',
  OTHER: 'Diğer giderler',
};

@Injectable()
export class ProductionCostsService {
  private readonly logger = new Logger(ProductionCostsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly publishing: PublishingService,
    private readonly config: ConfigService,
    private readonly integrations: IntegrationsService,
    private readonly orderSync: OrderSyncService,
  ) {}

  // Gunde bir kez Trendyol katalogunu ceker; satici panelinden silinen/pasife
  // alinan urunler burada otomatik PASSIVE olur, canli kalanlarin gorsel/fiyat/
  // stok bilgisi tazelenir - elle script calistirmaya gerek kalmaz.
  @Cron('0 0 */2 * * *') // her 2 saatte bir — Trendyol'da onaylanan ürünler siteye hızlı yansısın
  async scheduledTrendyolSync() {
    try {
      const result = await this.syncWithTrendyol();
      this.logger.log(`Zamanlanmis Trendyol senkronu tamamlandi: ${JSON.stringify(result)}`);
    } catch (error) {
      this.logger.error('Zamanlanmis Trendyol senkronu basarisiz.', error instanceof Error ? error.stack : error);
    }
  }

  async syncWithTrendyol() {
    const dbCreds = await this.orderSync.getTrendyolCreds();
    const apiUrl = 'https://apigw.trendyol.com/integration';
    const supplierId = (dbCreds?.SUPPLIER_ID ?? this.config.get<string>('TRENDYOL_SUPPLIER_ID') ?? '').trim();
    const apiKey = (dbCreds?.API_KEY ?? this.config.get<string>('TRENDYOL_API_KEY') ?? '').trim();
    const apiSecret = (dbCreds?.API_SECRET ?? this.config.get<string>('TRENDYOL_API_SECRET') ?? '').trim();
    this.logger.log(`Trendyol sync: supplierId=${supplierId || '(BOŞ)'}, apiKey=${apiKey ? apiKey.slice(0,4)+'...' : '(BOŞ)'}, dbCreds=${dbCreds ? 'VAR' : 'NULL'}`);
    if (!supplierId || !apiKey || !apiSecret) {
      throw new BadRequestException('Trendyol API bilgileri eksik, senkronizasyon yapılamıyor.');
    }

    const catalog = await this.fetchTrendyolCatalog(apiUrl, supplierId, apiKey, apiSecret);
    if (catalog.length === 0) {
      throw new BadRequestException('Trendyol API 0 ürün döndürdü — senkronizasyon iptal edildi (veri kaybı önlendi).');
    }
    const byBarcode = new Map(catalog.map((item) => [item.barcode, item]));
    const liveBarcodes = new Set(catalog.filter((item) => !item.archived).map((item) => item.barcode));

    let updated = 0;
    let created = 0;
    let passivatedFromArchive = 0;
    let newOnSite = 0; // daha önce sitede görünmeyen, bu senkronla ACTIVE olan ürünler
    for (const item of catalog) {
      const imageUrls = (item.images ?? [])
        .map((image) => (typeof image === 'string' ? image : image?.url))
        .filter((url): url is string => Boolean(url));
      const isLive = !item.archived;
      const data = {
        productName: item.title || item.barcode,
        brand: item.brand ?? null,
        trendyolCategoryName: item.categoryName ?? null,
        productDescription: item.description ?? null,
        stockQuantity: item.quantity ?? 0,
        trendyolSalePrice: item.salePrice ?? 0,
        images: imageUrls.length ? imageUrls : [],
        status: (isLive ? 'ACTIVE' : 'PASSIVE') as 'ACTIVE' | 'PASSIVE',
      };
      const existing = await this.prisma.trendyolProductVariant.findFirst({
        where: { barcode: item.barcode },
        select: { id: true, status: true, productCostDraft: { select: { status: true } } },
      });
      if (existing) {
        await this.prisma.trendyolProductVariant.update({ where: { id: existing.id }, data });
        updated++;
        if (!isLive) passivatedFromArchive++;
        else if (existing.status !== 'ACTIVE') newOnSite++; // önceden PASSIVE idi, şimdi ACTIVE oldu
      } else {
        const newVariant = await this.prisma.trendyolProductVariant.create({ data: { barcode: item.barcode, ...data } });
        created++;
        if (isLive) newOnSite++;
        // Aynı barkodlu stok kartı varsa otomatik maliyet taslağı oluştur
        await this.autoCreateCostDraftFromStockCard(newVariant.id, item.barcode, item.salePrice ?? 0);
      }
    }

    const passivatedMissing = await this.prisma.trendyolProductVariant.updateMany({
      where: { status: 'ACTIVE', storeCode: 'ERHAN', barcode: { notIn: [...byBarcode.keys()] } }, // Flora ürünleri Erhan kataloğunda yok, dokunma
      data: { status: 'PASSIVE' },
    });

    return {
      total: catalog.length,
      updated,
      created,
      passivated: passivatedFromArchive + passivatedMissing.count,
      liveCount: liveBarcodes.size,
      newOnSite, // bu senkronla siteye yeni eklenen ürün sayısı
    };
  }

  private async fetchTrendyolCatalog(apiUrl: string, supplierId: string, apiKey: string, apiSecret: string): Promise<TrendyolCatalogProduct[]> {
    const auth = Buffer.from(`${apiKey}:${apiSecret}`).toString('base64');
    const headers = { Authorization: `Basic ${auth}`, 'User-Agent': this.config.get<string>('TRENDYOL_INTEGRATION_REFERENCE_CODE')?.trim() || 'erp' };

    const size = 200;
    let page = 0;
    let totalPages = 1;
    const items: TrendyolCatalogProduct[] = [];
    while (page < totalPages) {
      const response = await fetch(`${apiUrl}/product/sellers/${supplierId}/products?page=${page}&size=${size}`, { headers });
      if (!response.ok) {
        this.logger.warn(`Trendyol katalog senkronu: HTTP ${response.status} (sayfa ${page})`);
        break;
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const body = await response.json() as { totalPages?: number; totalElements?: number; content?: any[] };
      totalPages = body.totalPages ?? 1;
      for (const item of body.content ?? []) {
        items.push({
          barcode: item.barcode,
          title: item.title,
          brand: item.brand ?? null,
          categoryName: item.categoryName ?? null,
          description: item.description ?? null,
          quantity: Number(item.quantity ?? 0),
          salePrice: Number(item.salePrice ?? 0),
          images: item.images ?? [],
          archived: Boolean(item.archived),
          onSale: item.onSale !== false,
        });
      }
      page++;
    }
    return items;
  }

  async listFamilies() {
    const families = await this.prisma.productionFamily.findMany({
      include: {
        master: true,
        category: true,
        variants: true,
        sizeOptions: { orderBy: { sortOrder: 'asc' } },
        potOptions: { orderBy: { sortOrder: 'asc' } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return families.map((family) => ({
      ...family,
      trendyolProductCount: family.variants.length,
    }));
  }

  async getFamily(id: number) {
    const family = await this.prisma.productionFamily.findUnique({
      where: { id },
      include: {
        master: true,
        category: true,
        variants: true,
        sizeOptions: { orderBy: { sortOrder: 'asc' } },
        potOptions: { orderBy: { sortOrder: 'asc' } },
      },
    });

    if (!family) throw new NotFoundException('Ürün ailesi bulunamadı.');

    return {
      ...family,
      trendyolProductCount: family.variants.length,
    };
  }

  async listFamilyMasters() {
    const masters = await this.prisma.productFamilyMaster.findMany({
      where: { status: 'ACTIVE' },
      include: {
        families: {
          select: { id: true, familyName: true },
          orderBy: { id: 'asc' },
          take: 1,
        },
      },
      orderBy: [{ sortOrder: 'asc' }, { categoryName: 'asc' }, { name: 'asc' }],
    });

    return masters.map((master) => ({
      id: master.id,
      name: master.name,
      categoryName: master.categoryName,
      familyCode: master.familyCode,
      description: master.description,
      defaultKeywords: master.defaultKeywords,
      defaultSizeOptions: master.defaultSizeOptions,
      defaultPotOptions: master.defaultPotOptions,
      isAdded: master.families.length > 0,
      familyId: master.families[0]?.id ?? null,
      familyName: master.families[0]?.familyName ?? null,
    }));
  }

  async addFamilyFromMaster(masterId: number) {
    const master = await this.prisma.productFamilyMaster.findUnique({
      where: { id: masterId },
      include: { families: { orderBy: { id: 'asc' }, take: 1 } },
    });
    if (!master) throw new NotFoundException('Ana ürün ailesi bulunamadı.');

    const existingByMaster = master.families[0];
    if (existingByMaster) {
      return {
        alreadyAdded: true,
        family: await this.getFamily(existingByMaster.id),
      };
    }

    const existingFamily = master.familyCode
      ? await this.prisma.productionFamily.findFirst({
          where: { OR: [{ familyCode: master.familyCode }, { familyName: master.name }] },
        })
      : await this.prisma.productionFamily.findUnique({ where: { familyName: master.name } });
    if (existingFamily) {
      await this.prisma.productionFamily.update({
        where: { id: existingFamily.id },
        data: { masterId: master.id },
      });

      return {
        alreadyAdded: true,
        family: await this.getFamily(existingFamily.id),
      };
    }

    const family = await this.prisma.productionFamily.create({
      data: {
        masterId: master.id,
        familyName: master.name,
        familyCode: master.familyCode,
        description: master.description,
        keywords: master.defaultKeywords.length > 0 ? master.defaultKeywords : [master.name],
        autoMatchingEnabled: false,
        status: 'ACTIVE',
      },
    });

    await this.replaceFamilyOptions(family.id, master.defaultSizeOptions, master.defaultPotOptions);
    await this.ensureDefaultTemplate(family.id, master.name);
    await this.refreshFamilySuggestions(family.id);

    return {
      alreadyAdded: false,
      family: await this.getFamily(family.id),
    };
  }

  async bulkAddFamiliesFromMasters(masterIds: number[]) {
    const cleanIds = Array.from(new Set(masterIds.map(Number).filter((value) => Number.isFinite(value))));
    if (cleanIds.length === 0) throw new BadRequestException('Seçili aile bulunamadı.');

    const results = [];
    for (const masterId of cleanIds) {
      results.push(await this.addFamilyFromMaster(masterId));
    }

    return {
      addedCount: results.filter((result) => !result.alreadyAdded).length,
      alreadyAddedCount: results.filter((result) => result.alreadyAdded).length,
      families: results.map((result) => result.family),
    };
  }

  async getFamilyVariants(id: number) {
    await this.ensureFamily(id);

    return this.prisma.trendyolProductVariant.findMany({
      where: { familyId: id },
      include: {
        family: true,
        sizeOption: true,
        potOption: true,
        template: true,
      },
      orderBy: { productName: 'asc' },
    });
  }

  async getFamilyMatchCandidates(id: number) {
    const family = await this.ensureFamily(id);
    const variants = await this.prisma.trendyolProductVariant.findMany({
      where: {
        OR: [
          { familyId: null },
          { familyId: id },
        ],
      },
      orderBy: { productName: 'asc' },
    });

    const keywords = family.keywords.map((keyword) => this.normalize(keyword)).filter(Boolean);

    return variants
      .map((variant) => {
        const normalizedName = this.normalize(variant.productName);
        const matchedKeyword = keywords.find((keyword) => normalizedName.includes(keyword));
        const suggestedByFamily = variant.suggestedFamilyName === family.familyName;
        const isLinked = variant.familyId === family.id;
        const isSuggested = Boolean(matchedKeyword || suggestedByFamily);

        return {
          ...variant,
          isLinked,
          isSuggested,
          matchedKeyword: matchedKeyword ?? null,
        };
      })
      .filter((variant) => variant.isLinked || variant.isSuggested || family.autoMatchingEnabled)
      .sort((a, b) => Number(b.isLinked) - Number(a.isLinked) || Number(b.isSuggested) - Number(a.isSuggested));
  }

  async listTemplates() {
    const families = await this.prisma.productionFamily.findMany({
      where: { status: 'ACTIVE' },
      orderBy: { familyName: 'asc' },
    });
    for (const family of families) {
      await this.ensureDefaultTemplate(family.id, family.familyName);
    }

    return this.prisma.productionRecipeTemplate.findMany({
      distinct: ['familyId'],
      include: {
        family: true,
        components: {
          include: { stockCard: true },
          orderBy: { id: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getBambuCostRule() {
    const family = await this.ensureBambuFamily();
    const rule = await this.ensureBambuRule(family.id);
    return this.serializeBambuRule(rule);
  }

  async updateBambuCostRule(payload: unknown) {
    const family = await this.ensureBambuFamily();
    await this.ensureBambuRule(family.id);
    const body = (payload ?? {}) as Record<string, unknown>;

    const rule = await this.prisma.bambuCostRule.update({
      where: { familyId: family.id },
      data: {
        leafStockCardId: this.optionalNumber(body.leafStockCardId) ?? null,
        trunkStockCardId: this.optionalNumber(body.trunkStockCardId) ?? null,
        leavesPerStep: this.optionalNumber(body.leavesPerStep) ?? 1,
        leafStepCm: this.optionalNumber(body.leafStepCm) ?? 10,
        roundingMode: this.roundingMode(body.roundingMode),
        trunkLengthCm: this.optionalNumber(body.trunkLengthCm) ?? 220,
        siliconeAmount: this.optionalNumber(body.siliconeAmount) ?? this.optionalNumber(body.siliconeGr) ?? 1,
        laborAmount: 0,
        overheadAmount: this.optionalNumber(body.generalExpenseAmount) ?? this.optionalNumber(body.overheadAmount) ?? 0,
        electricityAmount: 0,
        packagingAmount: this.optionalNumber(body.packagingAmount) ?? 0,
      },
      include: this.bambuRuleInclude(),
    });

    return this.serializeBambuRule(rule);
  }

  async updateBambuException(payload: unknown) {
    const family = await this.ensureBambuFamily();
    const rule = await this.ensureBambuRule(family.id);
    const body = (payload ?? {}) as Record<string, unknown>;
    const sizeCm = this.optionalNumber(body.sizeCm);
    if (!sizeCm) throw new BadRequestException('Boy bilgisi zorunludur.');

    await this.prisma.bambuCostException.upsert({
      where: { ruleId_sizeCm: { ruleId: rule.id, sizeCm } },
      update: {
        leafCount: this.nullableNumber(body.leafCount),
        siliconeAmount: null,
        laborAmount: null,
        overheadAmount: null,
      },
      create: {
        ruleId: rule.id,
        sizeCm,
        leafCount: this.nullableNumber(body.leafCount),
        siliconeAmount: null,
        laborAmount: null,
        overheadAmount: null,
      },
    });

    return this.getBambuCostRule();
  }

  async deductBambuStock(payload: unknown, userId: number) {
    const body = (payload ?? {}) as Record<string, unknown>;
    const eventKey = this.text(body.eventKey);
    if (!eventKey) throw new BadRequestException('İşlem anahtarı zorunludur.');
    const existing = await this.prisma.stockUsageLog.findFirst({ where: { eventKey: { startsWith: `${eventKey}:` } } });
    if (existing) throw new BadRequestException('Bu üretim/sipariş için stok daha önce düşülmüş.');

    const sizeCm = this.optionalNumber(body.sizeCm);
    if (!sizeCm) throw new BadRequestException('Ürün boyu zorunludur.');
    const variantId = this.optionalNumber(body.variantId);
    const eventType = this.stockUsageEventType(body.eventType);
    const rule = await this.ensureBambuRule((await this.ensureBambuFamily()).id);
    const calculated = this.calculateBambuCost(rule, sizeCm);
    if (calculated.warnings.length > 0) throw new BadRequestException(calculated.warnings.join(' '));

    const usages = [
      { stockCardId: rule.leafStockCardId, quantity: calculated.leafCount, unit: 'adet' },
      { stockCardId: rule.trunkStockCardId, quantity: sizeCm, unit: 'cm' },
    ].filter((item): item is { stockCardId: number; quantity: number; unit: string } => Boolean(item.stockCardId) && item.quantity > 0);

    const logs = [];
    for (const usage of usages) {
      const stockCard = await this.prisma.stockCard.findUnique({ where: { id: usage.stockCardId } });
      if (!stockCard) continue;
      const previousStock = Number(stockCard.stockQuantity);
      const nextStock = previousStock - usage.quantity;
      const updated = await this.prisma.stockCard.update({
        where: { id: usage.stockCardId },
        data: { stockQuantity: nextStock },
      });
      logs.push(await this.prisma.stockUsageLog.create({
        data: {
          stockCardId: usage.stockCardId,
          variantId,
          eventType,
          eventKey: `${eventKey}:${usage.stockCardId}`,
          quantity: usage.quantity,
          unit: usage.unit,
          previousStock,
          nextStock: Number(updated.stockQuantity),
          userId,
        },
      }));
    }

    return { ok: true, deductedCount: logs.length, logs };
  }

  async listVariants() {
    const [variants, orderCounts] = await Promise.all([
      this.prisma.trendyolProductVariant.findMany({
        where: { status: 'ACTIVE', stockQuantity: { gt: 0 } },
        include: {
          family: true,
          sizeOption: true,
          potOption: true,
          template: true,
          productCostDraft: {
            include: {
              items: { include: { stockCard: true } },
              pots: { include: { stockCard: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.marketplaceOrderItem.groupBy({
        by: ['barcode'],
        _sum: { quantity: true },
        where: { barcode: { not: null } },
      }),
    ]);

    const orderCountMap = new Map(orderCounts.map((row) => [row.barcode, row._sum.quantity ?? 0]));

    return variants.map((variant) => ({
      ...variant,
      lastCalculatedCost: variant.productCostDraft ? this.serializeCostDraft(variant.productCostDraft).totalCost : 0,
      productCostStatus: this.variantCostStatus(variant),
      orderCount: orderCountMap.get(variant.barcode) ?? 0,
    }));
  }

  private variantWithProductSpecs(v: any) {
    const p = v.product;
    return {
      ...v,
      productCenterId: p?.id ?? null,
      productHeight: p?.productHeight ?? null,
      potType: p?.potType ?? null,
      potSize: p?.potSize ?? null,
      stemCount: p?.stemCount ?? null,
      branchCount: p?.branchCount ?? null,
      leavesPerBranch: p?.leavesPerBranch ?? null,
      leafCount: p?.leafCount ?? null,
    };
  }

  async getVariantDetail(id: number) {
    const includeOpts = {
      family: true,
      sizeOption: true,
      potOption: true,
      product: true,
      productCostDraft: {
        include: {
          items: { include: { stockCard: true }, orderBy: { id: 'asc' } },
          pots: { include: { stockCard: true }, orderBy: { id: 'asc' } },
        },
      },
    } as const;

    const variant = await this.prisma.trendyolProductVariant.findUnique({ where: { id }, include: includeOpts });
    if (!variant) throw new NotFoundException('Ürün bulunamadı.');

    if (variant.productCostDraft?.status === 'DRAFT') {
      await this.ensureDraftDefaultExpenses(variant, variant.productCostDraft.id);
      const refreshed = await this.prisma.trendyolProductVariant.findUnique({ where: { id }, include: includeOpts });
      if (refreshed) {
        const neighbors = await this.variantNeighbors(id);
        return {
          variant: this.variantWithProductSpecs(refreshed),
          hasSavedCostDraft: Boolean(refreshed.productCostDraft),
          costDraft: refreshed.productCostDraft ? this.serializeCostDraft(refreshed.productCostDraft) : await this.defaultCostDraft(refreshed),
          progress: await this.costProgress(),
          ...neighbors,
        };
      }
    }

    const neighbors = await this.variantNeighbors(id);
    return {
      variant: this.variantWithProductSpecs(variant),
      hasSavedCostDraft: Boolean(variant.productCostDraft),
      costDraft: variant.productCostDraft ? this.serializeCostDraft(variant.productCostDraft) : await this.defaultCostDraft(variant),
      progress: await this.costProgress(),
      ...neighbors,
    };
  }

  async getCostProgress() {
    return this.costProgress();
  }

  async listDefaultExpenses() {
    await this.ensureDefaultExpenses();
    const expenses = await this.prisma.defaultProductExpense.findMany({
      orderBy: { id: 'asc' },
    });
    return expenses.map((item) => this.serializeDefaultExpense(item));
  }

  async updateDefaultExpense(id: number, payload: unknown, userId: number) {
    const body = (payload ?? {}) as Record<string, unknown>;
    const existing = await this.prisma.defaultProductExpense.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Varsayılan gider bulunamadı.');
    const newAmount = this.optionalNumber(body.defaultAmount) ?? Number(existing.defaultAmount);
    const scope = this.text(body.changeScope) ?? 'future_only';
    const shouldUpdateDrafts = scope === 'drafts' || scope === 'all_existing';

    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.defaultProductExpense.update({
        where: { id },
        data: {
          name: this.text(body.name) ?? existing.name,
          defaultAmount: newAmount,
          applyCategories: this.stringList(body.applyCategories),
          excludeCategories: this.stringList(body.excludeCategories),
          isActive: this.optionalBoolean(body.isActive) ?? existing.isActive,
          validFrom: this.text(body.validFrom) ? new Date(String(body.validFrom)) : existing.validFrom,
          description: this.text(body.description),
          status: body.status === 'PASSIVE' ? 'PASSIVE' : existing.status,
        },
      });

      let affectedDraftCount = 0;
      if (shouldUpdateDrafts) {
        const result = await tx.productCostItem.updateMany({
          where: {
            defaultExpenseKey: existing.expenseKey,
            isDefaultExpense: true,
            draft: scope === 'drafts' ? { status: 'DRAFT' } : undefined,
          },
          data: {
            name: saved.name,
            manualUnitCost: saved.defaultAmount,
            defaultAmount: saved.defaultAmount,
            isActive: saved.isActive,
          },
        });
        affectedDraftCount = result.count;
      }

      await tx.defaultProductExpenseHistory.create({
        data: {
          expenseId: existing.id,
          oldAmount: existing.defaultAmount,
          newAmount,
          changedByUserId: userId,
          affectedDraftCount,
          changeScope: scope,
          reason: this.text(body.reason),
        },
      });

      return saved;
    });

    return this.serializeDefaultExpense(updated);
  }

  async createDefaultExpense(payload: unknown) {
    const body = (payload ?? {}) as Record<string, unknown>;
    const name = this.text(body.name);
    if (!name) throw new BadRequestException('Gider adı zorunludur.');
    const expenseKey = this.text(body.expenseKey) ?? this.normalizeHeader(name);
    const created = await this.prisma.defaultProductExpense.create({
      data: {
        expenseKey,
        name,
        defaultAmount: this.optionalNumber(body.defaultAmount) ?? 0,
        applyCategories: this.stringList(body.applyCategories),
        excludeCategories: this.stringList(body.excludeCategories),
        isActive: this.optionalBoolean(body.isActive) ?? true,
        validFrom: this.text(body.validFrom) ? new Date(String(body.validFrom)) : new Date(),
        description: this.text(body.description),
        status: 'ACTIVE',
      },
    });
    return this.serializeDefaultExpense(created);
  }

  async saveVariantCostDraft(variantId: number, payload: unknown, approve = false, userRole = 'STAFF', userId = 1) {
    const variant = await this.prisma.trendyolProductVariant.findUnique({ where: { id: variantId } });
    if (!variant) throw new NotFoundException('Ürün bulunamadı.');
    const body = (payload ?? {}) as Record<string, any>;
    const items = Array.isArray(body.items) ? body.items : [];
    const pots = Array.isArray(body.pots) ? body.pots : [];
    const catalogCategory: string | null = typeof body.catalogCategory === 'string' && body.catalogCategory.trim() ? body.catalogCategory.trim() : null;
    const catalogSubCategory: string | null = typeof body.catalogSubCategory === 'string' && body.catalogSubCategory.trim() ? body.catalogSubCategory.trim() : null;
    const salePrice = this.optionalNumber(body.salePrice) ?? Number(variant.trendyolSalePrice);
    const profitMarginPercent = this.optionalNumber(body.profitMarginPercent) ?? 45;
    const commissionPercent = this.optionalNumber(body.commissionPercent) ?? Number(variant.commissionPercent);
    const vatPercent = this.optionalNumber(body.vatPercent) ?? 20;
    const shippingCost = this.optionalNumber(body.shippingCost) ?? 0;
    const desi = this.optionalNumber(body.desi) ?? 0;
    const marketplaceMarkupPercent = this.optionalNumber(body.marketplaceMarkupPercent) ?? 25;
    const campaignBufferPercent = this.optionalNumber(body.campaignBufferPercent) ?? 0;
    const marketplaceSalePrice = this.optionalNumber(body.marketplaceSalePrice) ?? 0;
    const stockCostMap = await this.buildStockCostMap([...items, ...pots]);
    const totalCost = this.round(
      items.reduce((sum: number, item: any) => sum + this.itemTotal(item, stockCostMap), 0) +
      pots.reduce((sum: number, item: any) => sum + this.itemTotal(item, stockCostMap), 0),
    );
    const vatIncludedCost = totalCost * (1 + vatPercent / 100);
    const minimumSalePrice = this.round(vatIncludedCost * (1 + profitMarginPercent / 100));
    if ((profitMarginPercent < 45 || salePrice < minimumSalePrice) && userRole !== 'OWNER') {
      throw new BadRequestException('Erhan Flowers minimum kâr oranı %45’tir.');
    }

    const draft = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.productCostDraft.upsert({
        where: { variantId },
        update: {
          salePrice,
          profitMarginPercent,
          commissionPercent,
          vatPercent,
          shippingCost,
          desi,
          marketplaceMarkupPercent,
          campaignBufferPercent,
          marketplaceSalePrice,
          totalCost,
          status: approve ? 'APPROVED' : 'DRAFT',
          approvedAt: approve ? new Date() : null,
        },
        create: {
          variantId,
          salePrice,
          profitMarginPercent,
          commissionPercent,
          vatPercent,
          shippingCost,
          desi,
          marketplaceMarkupPercent,
          campaignBufferPercent,
          marketplaceSalePrice,
          totalCost,
          status: approve ? 'APPROVED' : 'DRAFT',
          approvedAt: approve ? new Date() : null,
        },
      });

      await tx.productCostItem.deleteMany({ where: { draftId: saved.id } });
      await tx.productPotItem.deleteMany({ where: { draftId: saved.id } });

      if (items.length > 0) {
        await tx.productCostItem.createMany({
          data: items.map((item: any) => ({
            draftId: saved.id,
            stockCardId: this.optionalNumber(item.stockCardId) ?? null,
            name: this.text(item.name) ?? 'Malzeme',
            group: this.costItemGroup(item.group),
            quantity: this.optionalNumber(item.quantity) ?? 0,
            unit: this.text(item.unit) ?? 'adet',
            source: item.source === 'MANUAL' || item.manual ? 'MANUAL' : 'AUTO',
            manualUnitCost: this.optionalNumber(item.manualUnitCost ?? item.unitCost) ?? 0,
            isActive: item.isActive !== false,
            isDefaultExpense: Boolean(item.isDefaultExpense),
            defaultExpenseKey: this.text(item.defaultExpenseKey),
            defaultAmount: this.optionalNumber(item.defaultAmount),
          })),
        });
      }

      if (pots.length > 0) {
        await tx.productPotItem.createMany({
          data: pots.map((item: any) => ({
            draftId: saved.id,
            stockCardId: this.optionalNumber(item.stockCardId) ?? null,
            name: this.text(item.name) ?? 'Saksı',
            potType: this.text(item.potType),
            color: this.text(item.color),
            width: this.optionalNumber(item.width) ?? 0,
            length: this.optionalNumber(item.length) ?? 0,
            height: this.optionalNumber(item.height) ?? 0,
            diameter: this.optionalNumber(item.diameter) ?? 0,
            quantity: this.optionalNumber(item.quantity) ?? 1,
            source: item.source === 'MANUAL' || item.manual ? 'MANUAL' : 'AUTO',
            manualUnitCost: this.optionalNumber(item.manualUnitCost ?? item.unitCost) ?? 0,
          })),
        });
      }

      await tx.trendyolProductVariant.update({
        where: { id: variantId },
        data: {
          costStatus: approve ? 'Tamamlandı' : 'Taslak',
          ...(catalogCategory ? { catalogCategory, catalogSubCategory: catalogSubCategory ?? undefined } : {}),
        },
      });

      await tx.trendyolProductVariant.update({
        where: { id: variantId },
        data: { trendyolSalePrice: salePrice, commissionPercent },
      });

      if (approve) {
        const productId = (variant as any).productId as number | null | undefined;
        const identityFilters = [
          { barcode: variant.barcode },
          { modelCode: variant.currentModelCode ?? variant.proposedModelCode ?? undefined },
        ].filter((item) => Object.values(item).some(Boolean));
        const product = productId
          ? await tx.product.findUnique({ where: { id: productId } })
          : identityFilters.length
            ? await tx.product.findFirst({ where: { OR: identityFilters }, orderBy: { id: 'asc' } })
            : null;

        if (product) {
          // sitePrice = pazaryeri komisyonu düşülmüş fiyat (kendi sitemiz için)
          const commissionRate = Math.max(0, Math.min(Number(commissionPercent ?? 20), 100));
          const sitePriceCalc = Math.round(salePrice * (1 - commissionRate / 100));
          await tx.product.update({
            where: { id: product.id },
            data: {
              costPrice: totalCost,
              sitePrice: sitePriceCalc > 0 ? sitePriceCalc : salePrice,
              shopPrice: sitePriceCalc > 0 ? sitePriceCalc : salePrice,
              marketPrice: salePrice,
              listPrice: salePrice,
              stockQuantity: variant.stockQuantity,
            },
          });
          // Maliyet onaylanınca tüm platformlara fiyat/stok yayını
          // marketplaceSalePrice = dükkan fiyatı + komisyon + KDV + kargo (hesaplanmış platform fiyatı)
          const platformPrice = marketplaceSalePrice > 0 ? marketplaceSalePrice : salePrice;
          this.broadcastApprovedCost({
            barcode: product.barcode,
            trendyolBarcode: product.trendyolBarcode,
            modelCode: product.modelCode,
            salePrice: platformPrice,
            listPrice: platformPrice,
            stockQuantity: Number(variant.stockQuantity ?? 0),
          }).catch((err) => this.logger.warn(`Maliyet onay yayın hatası: ${String(err)}`));
        }
      }

      return tx.productCostDraft.findUnique({
        where: { id: saved.id },
        include: {
          items: { include: { stockCard: true }, orderBy: { id: 'asc' } },
          pots: { include: { stockCard: true }, orderBy: { id: 'asc' } },
        },
      });
    });

    return { ok: true, costDraft: this.serializeCostDraft(draft) };
  }

  async pushFullProductUpdate(variantId: number): Promise<{ results: Array<{ platform: string; ok: boolean; message: string }> }> {
    const variant = await this.prisma.trendyolProductVariant.findUnique({
      where: { id: variantId },
      include: { product: true, shopCategory: true, productCostDraft: true },
    });
    if (!variant) throw new NotFoundException('Ürün bulunamadı.');

    // Stok kodu: proposedModelCode > currentModelCode > barcode
    const stockCode = variant.proposedModelCode || variant.currentModelCode || variant.barcode;
    const salePrice = variant.productCostDraft
      ? Number(variant.productCostDraft.salePrice ?? variant.trendyolSalePrice)
      : Number(variant.trendyolSalePrice);
    const listPrice = salePrice > 0 ? Math.ceil(salePrice * 1.1) : salePrice;

    const images: string[] = Array.isArray(variant.images) ? (variant.images as string[]) : [];

    const payload = {
      barcode: variant.barcode,
      trendyolBarcode: variant.product?.trendyolBarcode ?? null,
      modelCode: stockCode,
      productName: variant.seoManualProductName || variant.seoProductName || variant.productName,
      description: variant.seoLongDescription || variant.productDescription || '',
      salePrice,
      listPrice,
      stockQuantity: variant.stockQuantity,
      images,
      vatRate: 20,
      desi: 1,
      brandId: 0,
      categoryId: 0,
    };

    // Flora ürünü: Erhan hesaplarına gitmez; Flora hesaplarında fiyat/stok güncellenir
    if (variant.storeCode === 'FLORA') {
      const results = await this.integrations.pushPriceForStore('FLORA', payload);
      return { results: results.map((r) => ({ platform: `${r.platform} (Flora)`, ok: r.ok, message: r.message })) };
    }

    const connections = await this.prisma.$queryRaw<Array<{ platform: string }>>`
      SELECT platform FROM integration_connections
      WHERE status = 'CONNECTED' AND platform IN ('TRENDYOL', 'N11', 'HEPSIBURADA')
    `.catch(() => [] as Array<{ platform: string }>);

    const results: Array<{ platform: string; ok: boolean; message: string }> = [];
    await Promise.allSettled(
      connections.map(async ({ platform }) => {
        const r = await this.integrations.pushProduct(platform, payload).catch((err) => ({
          ok: false as const,
          status: 'FAILED' as const,
          message: String(err),
        }));
        results.push({ platform, ok: r.ok, message: r.message ?? '' });
        if (!r.ok) this.logger.warn(`${platform} tam güncelleme başarısız: ${r.message}`);
        else this.logger.log(`${platform} tam güncelleme tamam: ${stockCode}`);
      }),
    );
    return { results };
  }

  private async broadcastApprovedCost(product: { barcode?: string | null; modelCode?: string | null; trendyolBarcode?: string | null; salePrice: number; listPrice: number; stockQuantity: number }): Promise<void> {
    if (!product.barcode && !product.modelCode && !product.trendyolBarcode) return;
    if (!product.salePrice) return;
    // Katalog stratejisi ekranından satışa kapatılan ürün maliyet onayıyla tekrar açılmasın.
    // Sadece daha önce Trendyol'da onaylanmış (trendyolSalePrice > 0) PASSIVE ürünler korunur;
    // hiç fiyat gelmemiş yeni ürünler (trendyolSalePrice = 0/null) bu kontrolden geçer.
    if (product.barcode) {
      const closed = await this.prisma.trendyolProductVariant.findFirst({
        where: { barcode: product.barcode, status: 'PASSIVE', trendyolSalePrice: { gt: 0 } },
        select: { id: true },
      });
      if (closed) return;
    }
    const payload = {
      trendyolBarcode: product.trendyolBarcode ?? null,
      barcode: product.barcode ?? product.modelCode ?? '',
      modelCode: product.modelCode ?? product.barcode ?? '',
      salePrice: product.salePrice,
      listPrice: product.listPrice,
      stockQuantity: product.stockQuantity,
    };
    // Flora ürünü → sadece Flora'nın kendi hesapları
    if (await this.integrations.isFloraPayload(payload)) {
      const results = await this.integrations.pushPriceForStore('FLORA', payload);
      for (const r of results) if (!r.ok && !r.skipped) this.logger.warn(`FLORA ${r.platform} maliyet yayını başarısız: ${r.message}`);
      return;
    }
    const connections = await this.prisma.$queryRaw<Array<{ platform: string }>>`
      SELECT platform FROM integration_connections
      WHERE status = 'CONNECTED' AND platform IN ('TRENDYOL', 'N11', 'HEPSIBURADA')
    `.catch(() => [] as Array<{ platform: string }>);
    const results = await Promise.allSettled(
      connections.map(({ platform }) =>
        this.integrations.pushPrice(platform, payload).then((r) => {
          if (!r.ok) this.logger.warn(`${platform} maliyet yayını başarısız: ${r.message}`);
          else this.logger.log(`${platform} maliyet yayını tamam: ${payload.barcode || payload.modelCode}`);
          return r;
        }),
      ),
    );
    // Trendyol'a başarıyla gönderildiyse variant'ı ACTIVE işaretle → site hemen görebilsin
    const trendyolOk = results.some(
      (r) => r.status === 'fulfilled' && (r.value as { ok?: boolean })?.ok,
    );
    if (trendyolOk && (product.barcode || product.modelCode)) {
      const barcode = product.barcode ?? product.modelCode ?? '';
      await this.prisma.trendyolProductVariant.updateMany({
        where: { barcode, status: { not: 'PASSIVE' } },
        data: { status: 'ACTIVE' },
      }).catch(() => {/* sessiz — kritik değil */});
    }
  }

  async startVariantCostDraftFromTemplate(variantId: number, userRole = 'STAFF', userId = 1) {
    const variant = await this.prisma.trendyolProductVariant.findUnique({
      where: { id: variantId },
      include: {
        sizeOption: true,
        potOption: true,
        template: {
          include: {
            components: { include: { stockCard: true }, orderBy: { id: 'asc' } },
          },
        },
      },
    });
    if (!variant) throw new NotFoundException('Urun bulunamadi.');
    if (!variant.template) throw new BadRequestException('Bu urune recete sablonu bagli degil.');

    const sizeLabel = this.normalize(variant.sizeOption?.sizeLabel ?? variant.detectedSize ?? '');
    const potName = this.normalize(variant.potOption?.potName ?? variant.detectedPot ?? '');
    const components = variant.template.components.filter((component) => {
      if (component.scope === 'SIZE_VARIANT' && this.normalize(component.sizeLabel ?? '') !== sizeLabel) return false;
      if (component.scope === 'POT_VARIANT' && this.normalize(component.potName ?? '') !== potName) return false;
      return true;
    });

    const items = components
      .filter((component) => component.costGroup !== 'POT')
      .map((component) => ({
        name: component.componentName,
        group: this.costGroupToItemGroup(component.costGroup),
        quantity: Number(component.quantity ?? 0),
        unit: component.unit,
        source: component.stockCardId ? 'AUTO' : 'MANUAL',
        stockCardId: component.stockCardId,
        manualUnitCost: Number(component.manualAmount ?? 0),
      }));
    const pots = components
      .filter((component) => component.costGroup === 'POT')
      .map((component) => ({
        name: component.componentName,
        potType: component.potName,
        quantity: Number(component.quantity ?? 1),
        source: component.stockCardId ? 'AUTO' : 'MANUAL',
        stockCardId: component.stockCardId,
        manualUnitCost: Number(component.manualAmount ?? 0),
      }));

    return this.saveVariantCostDraft(variantId, {
      salePrice: Number(variant.trendyolSalePrice ?? 0),
      commissionPercent: Number(variant.template.defaultCommissionPercent ?? variant.commissionPercent ?? 21),
      vatPercent: Number(variant.template.vatPercent ?? 20),
      items,
      pots,
    }, false, userRole, userId);
  }

  async copyVariantCostDraft(targetVariantId: number, payload: unknown, userRole = 'STAFF', userId = 1) {
    const body = (payload ?? {}) as Record<string, unknown>;
    const sourceVariantId = this.optionalNumber(body.sourceVariantId);
    if (!sourceVariantId) throw new BadRequestException('Kaynak ürün seçilmelidir.');
    if (sourceVariantId === targetVariantId) throw new BadRequestException('Aynı üründen reçete kopyalanamaz.');

    const source = await this.prisma.trendyolProductVariant.findUnique({
      where: { id: sourceVariantId },
      include: {
        productCostDraft: {
          include: {
            items: { include: { stockCard: true }, orderBy: { id: 'asc' } },
            pots: { include: { stockCard: true }, orderBy: { id: 'asc' } },
          },
        },
      },
    });
    if (!source?.productCostDraft) throw new BadRequestException('Kaynak ürünün kopyalanacak reçetesi yok.');

    const target = await this.prisma.trendyolProductVariant.findUnique({
      where: { id: targetVariantId },
      include: { family: true },
    });
    if (!target) throw new NotFoundException('Hedef ürün bulunamadı.');

    const copyMaterials = this.optionalBoolean(body.copyMaterials) ?? true;
    const copyExpenses = this.optionalBoolean(body.copyExpenses) ?? true;
    const copyShippingAndDesi = this.optionalBoolean(body.copyShippingAndDesi) ?? true;
    const copyPriceRates = this.optionalBoolean(body.copyPriceRates) ?? true;
    const sourceDraft = this.serializeCostDraft(source.productCostDraft);
    const materialItems = sourceDraft.items.filter((item: any) => !(item.source === 'MANUAL' && (item.isDefaultExpense || ['LABOR', 'OTHER', 'PACKAGING'].includes(item.group))));
    const expenseItems = sourceDraft.items.filter((item: any) => item.source === 'MANUAL' && (item.isDefaultExpense || ['LABOR', 'OTHER', 'PACKAGING'].includes(item.group)));
    const defaultExpenses = await this.defaultExpenseItemsForVariant(target);
    const items = [
      ...(copyMaterials ? materialItems : []),
      ...(copyExpenses ? expenseItems : defaultExpenses),
    ].map((item: any) => ({
      name: item.name,
      group: item.group,
      quantity: item.quantity,
      unit: item.unit,
      source: item.source,
      stockCardId: item.stockCardId,
      manualUnitCost: item.manualUnitCost,
      automaticUnitCost: item.automaticUnitCost,
      isActive: item.isActive,
      isDefaultExpense: item.isDefaultExpense,
      defaultExpenseKey: item.defaultExpenseKey,
      defaultAmount: item.defaultAmount,
    }));
    const pots = copyMaterials ? sourceDraft.pots.map((pot: any) => ({
      name: pot.name,
      potType: pot.potType,
      color: pot.color,
      width: pot.width,
      length: pot.length,
      height: pot.height,
      diameter: pot.diameter,
      quantity: pot.quantity,
      source: pot.source,
      stockCardId: pot.stockCardId,
      manualUnitCost: pot.manualUnitCost,
      automaticUnitCost: pot.automaticUnitCost,
    })) : [];

    const result = await this.saveVariantCostDraft(targetVariantId, {
      salePrice: Number(sourceDraft.salePrice ?? 0),
      profitMarginPercent: copyPriceRates ? sourceDraft.profitMarginPercent : 45,
      commissionPercent: copyPriceRates ? sourceDraft.commissionPercent : Number(target.commissionPercent ?? 21),
      vatPercent: copyPriceRates ? sourceDraft.vatPercent : 20,
      shippingCost: copyShippingAndDesi ? sourceDraft.shippingCost : 0,
      desi: copyShippingAndDesi ? sourceDraft.desi : 0,
      marketplaceMarkupPercent: copyPriceRates ? sourceDraft.marketplaceMarkupPercent : 25,
      campaignBufferPercent: copyPriceRates ? sourceDraft.campaignBufferPercent : 0,
      items,
      pots,
    }, false, userRole, userId);

    const sizeWarning = this.normalize(source.detectedSize ?? '') !== this.normalize(target.detectedSize ?? '');
    return {
      ...result,
      status: 'Taslak',
      sizeWarning,
      warning: sizeWarning ? 'Kaynak ürün ile hedef ürünün boyu farklıdır. Malzeme miktarlarını kontrol edin.' : null,
    };
  }

  async previewTrendyolImport(file: Express.Multer.File | undefined) {
    if (!file) throw new BadRequestException('Excel dosyası yüklenmedi.');
    const rows = this.parseTrendyolRows(file.buffer);
    return this.buildTrendyolImportPreview(rows, file.originalname);
  }

  async applyTrendyolImport(file: Express.Multer.File | undefined) {
    if (!file) throw new BadRequestException('Excel dosyası yüklenmedi.');
    const rows = this.parseTrendyolRows(file.buffer);
    const preview = await this.buildTrendyolImportPreview(rows, file.originalname);

    let added = 0;
    let updated = 0;
    for (const row of preview.rows.filter((item: any) => item.status === 'YENI_URUN' || item.status === 'GUNCELLENECEK')) {
      const data = row.data;
      const existing = row.status === 'GUNCELLENECEK';
      await this.prisma.trendyolProductVariant.upsert({
        where: { barcode: data.barcode },
        update: {
          productName: data.productName,
          currentModelCode: data.oldModelCode,
          supplierStockCode: data.supplierStockCode,
          brand: data.brand,
          trendyolCategoryName: data.categoryName,
          productColor: data.color,
          productDescription: data.description,
          stockQuantity: data.stockQuantity,
          trendyolProductUrl: data.productUrl,
          images: data.images,
          trendyolSalePrice: data.salePrice,
          commissionPercent: data.commissionPercent,
          detectedSize: data.detectedSize,
          detectedPot: data.detectedPot,
          importSource: file.originalname,
          importedAt: new Date(),
        },
        create: {
          barcode: data.barcode,
          productName: data.productName,
          currentModelCode: data.oldModelCode,
          supplierStockCode: data.supplierStockCode,
          brand: data.brand,
          trendyolCategoryName: data.categoryName,
          productColor: data.color,
          productDescription: data.description,
          stockQuantity: data.stockQuantity,
          trendyolProductUrl: data.productUrl,
          images: data.images,
          trendyolSalePrice: data.salePrice,
          commissionPercent: data.commissionPercent,
          detectedSize: data.detectedSize,
          detectedPot: data.detectedPot,
          recipeStatus: 'Eşleştirme Bekliyor',
          costStatus: 'Bekliyor',
          importSource: file.originalname,
          importedAt: new Date(),
        },
      });
      if (existing) updated += 1;
      else added += 1;
    }

    return { ok: true, totalRows: preview.totalRows, added, updated, errorRows: preview.errorRows, skippedRows: preview.skippedRows };
  }

  async saveVariantSeo(id: number, data: { seoProductName?: string; seoLongDescription?: string; seoKeywords?: string }) {
    await this.prisma.trendyolProductVariant.update({
      where: { id },
      data: {
        ...(data.seoProductName !== undefined && { seoProductName: data.seoProductName }),
        ...(data.seoLongDescription !== undefined && { seoLongDescription: data.seoLongDescription }),
        ...(data.seoKeywords !== undefined && { seoKeywords: data.seoKeywords ? data.seoKeywords.split(',').map((k) => k.trim()).filter(Boolean) : [] }),
      },
    });
    return { ok: true };
  }

  async assignVariantToFamily(variantId: number, payload: { familyId?: number; masterId?: number }) {
    const variant = await this.prisma.trendyolProductVariant.findUnique({ where: { id: variantId } });
    if (!variant) throw new NotFoundException('Trendyol varyasyonu bulunamadı.');

    let familyId = this.optionalNumber(payload.familyId);
    if (!familyId && payload.masterId) {
      const result = await this.addFamilyFromMaster(Number(payload.masterId));
      familyId = result.family.id;
    }
    if (!familyId) throw new BadRequestException('Ürün ailesi seçilmelidir.');

    const family = await this.ensureFamily(familyId);
    const [defaultTemplate, sizes, pots] = await Promise.all([
      this.ensureDefaultTemplate(family.id, family.familyName),
      this.prisma.productionSizeOption.findMany({ where: { familyId: family.id } }),
      this.prisma.productionPotOption.findMany({ where: { familyId: family.id } }),
    ]);

    const sizeOption = sizes.find((size) => size.sizeLabel === variant.detectedSize);
    const potOption = pots.find((pot) => this.normalize(pot.potName) === this.normalize(variant.detectedPot ?? ''));

    const updated = await this.prisma.trendyolProductVariant.update({
      where: { id: variant.id },
      data: {
        familyId: family.id,
        sizeOptionId: sizeOption?.id ?? null,
        potOptionId: potOption?.id ?? null,
        templateId: defaultTemplate.id,
        suggestedFamilyName: family.familyName,
        recipeStatus: 'Aileye Bağlandı',
        costStatus: 'Hesaplanabilir',
      },
      include: {
        family: true,
        sizeOption: true,
        potOption: true,
        template: true,
      },
    });

    return {
      ok: true,
      variant: updated,
    };
  }

  async uploadVariantImage(variantId: number, file: Express.Multer.File | undefined) {
    if (!file) throw new BadRequestException('Görsel yüklenemedi.');
    if (!file.mimetype.startsWith('image/')) throw new BadRequestException('Sadece görsel dosyası yüklenebilir.');

    const variant = await this.prisma.trendyolProductVariant.findUnique({ where: { id: variantId } });
    if (!variant) throw new NotFoundException('Trendyol varyasyonu bulunamadı.');

    const filePath = `/uploads/trendyol-variants/${file.filename}`;
    const currentImages = Array.isArray(variant.images)
      ? variant.images.filter((image): image is string => typeof image === 'string' && image.trim().length > 0)
      : [];
    const images = [filePath, ...currentImages.filter((image) => image !== filePath)];

    const updated = await this.prisma.trendyolProductVariant.update({
      where: { id: variant.id },
      data: { images },
    });

    const product = variant.barcode
      ? await this.prisma.product.findUnique({ where: { barcode: variant.barcode } }).catch(() => null)
      : null;
    if (product) {
      await this.prisma.mediaFile.create({
        data: {
          productId: product.id,
          fileName: file.originalname,
          filePath,
          folderName: 'Trendyol Varyasyon Görselleri',
          fileType: file.mimetype,
        },
      });
    }

    return {
      ok: true,
      imagePath: filePath,
      variant: updated,
    };
  }

  async deleteVariantImage(variantId: number, imagePath: string) {
    const variant = await this.prisma.trendyolProductVariant.findUnique({ where: { id: variantId } });
    if (!variant) throw new NotFoundException('Trendyol varyasyonu bulunamadı.');
    const currentImages = Array.isArray(variant.images)
      ? variant.images.filter((image): image is string => typeof image === 'string' && image.trim().length > 0)
      : [];
    const images = currentImages.filter((image) => image !== imagePath);
    const updated = await this.prisma.trendyolProductVariant.update({ where: { id: variant.id }, data: { images } });
    return { ok: true, variant: updated };
  }

  async setVariantCoverImage(variantId: number, imagePath: string) {
    const variant = await this.prisma.trendyolProductVariant.findUnique({ where: { id: variantId } });
    if (!variant) throw new NotFoundException('Trendyol varyasyonu bulunamadı.');
    const currentImages = Array.isArray(variant.images)
      ? variant.images.filter((image): image is string => typeof image === 'string' && image.trim().length > 0)
      : [];
    if (!currentImages.includes(imagePath)) throw new BadRequestException('Görsel bu üründe bulunamadı.');
    const images = [imagePath, ...currentImages.filter((image) => image !== imagePath)];
    const updated = await this.prisma.trendyolProductVariant.update({ where: { id: variant.id }, data: { images } });
    return { ok: true, variant: updated };
  }

  // Fiyat ve güncel görselleri aynı anda Trendyol'a gönderir: önce hesaplanan
  // pazaryeri fiyatını varyasyona yazar, sonra tam ürün gönderimini (görseller
  // dahil) tetikler. Trendyol'da görselleri tek başına güncelleyen ayrı bir uç
  // nokta yok; görsel değişikliği yalnızca tam ürün gönderimiyle yansır.
  async pushImagesAndPriceToTrendyol(variantId: number, salePrice: number, userId: number) {
    if (!Number.isFinite(salePrice) || salePrice <= 0) {
      throw new BadRequestException('Geçerli bir Trendyol satış fiyatı gereklidir.');
    }
    await this.prisma.trendyolProductVariant.update({
      where: { id: variantId },
      data: { trendyolSalePrice: salePrice },
    });
    return this.publishing.send([variantId], userId, { allowIncomplete: true, platforms: ['TRENDYOL'] as IntegrationPlatform[] });
  }

  async pushDescriptionToTrendyol(variantId: number, userId: number) {
    const variant = await this.prisma.trendyolProductVariant.findUnique({ where: { id: variantId }, select: { trendyolProductUrl: true } });
    if (!variant) throw new NotFoundException('Ürün bulunamadı.');
    const contentIdMatch = String(variant.trendyolProductUrl ?? '').match(/-p-(\d+)/);
    if (!contentIdMatch) {
      return { ok: false, message: 'Bu ürünün Trendyol URL\'si kayıtlı değil. Sol panelden Trendyol\'da aç linkini girin, ardından tekrar deneyin.' };
    }
    const results = await this.publishing.send([variantId], userId, { allowIncomplete: true, platforms: ['TRENDYOL'] as IntegrationPlatform[] });
    const trendyol = (results.results as any[])?.find((r) => r.platform === 'TRENDYOL');
    return { ok: trendyol?.ok ?? false, message: trendyol?.successMessage ?? trendyol?.errorMessage ?? 'Gönderildi.' };
  }

  async pushImagesAndPriceToAllPlatforms(variantId: number, salePrice: number, userId: number, seo?: { seoLongDescription?: string; seoProductName?: string; seoKeywords?: string }) {
    if (!Number.isFinite(salePrice) || salePrice <= 0) {
      throw new BadRequestException('Geçerli bir satış fiyatı gereklidir.');
    }
    const updateData: any = { trendyolSalePrice: salePrice, n11SalePrice: salePrice, hepsiburadaSalePrice: salePrice };
    if (seo?.seoLongDescription) updateData.seoLongDescription = seo.seoLongDescription;
    if (seo?.seoProductName) updateData.seoProductName = seo.seoProductName;
    if (seo?.seoKeywords) updateData.seoKeywords = seo.seoKeywords.split(',').map((k: string) => k.trim()).filter(Boolean);
    await this.prisma.trendyolProductVariant.update({ where: { id: variantId }, data: updateData });
    return this.publishing.send([variantId], userId, { allowIncomplete: true, platforms: ['TRENDYOL', 'N11', 'HEPSIBURADA'] as IntegrationPlatform[] });
  }

  async activateVariant(variantId: number) {
    await this.prisma.trendyolProductVariant.update({
      where: { id: variantId },
      data: { status: 'ACTIVE' },
    });
    return { ok: true };
  }

  async updateVariantName(variantId: number, productName: string) {
    const updated = await this.prisma.trendyolProductVariant.update({
      where: { id: variantId },
      data: { productName },
    });
    return { ok: true, productName: updated.productName };
  }

  async updateVariantCodes(variantId: number, data: { modelCode?: string; proposedModelCode?: string; stockCode?: string; trendyolProductUrl?: string }) {
    const updateData: Record<string, string> = {};
    if (data.modelCode !== undefined) updateData.currentModelCode = data.modelCode;
    if (data.proposedModelCode !== undefined) updateData.proposedModelCode = data.proposedModelCode;
    else if (data.modelCode !== undefined) updateData.proposedModelCode = data.modelCode;
    if (data.stockCode !== undefined) updateData.supplierStockCode = data.stockCode;
    if (data.trendyolProductUrl !== undefined) updateData.trendyolProductUrl = data.trendyolProductUrl;
    await this.prisma.trendyolProductVariant.update({ where: { id: variantId }, data: updateData });
    return { ok: true };
  }

  async autoAssignModelCodes() {
    // Model kodu olmayan tüm varyantları bul
    const variants = await this.prisma.trendyolProductVariant.findMany({
      where: {
        AND: [
          { OR: [{ currentModelCode: null }, { currentModelCode: '' }] },
          { status: 'ACTIVE' },
        ],
      },
      select: { id: true, shopCategoryId: true, shopCategory: { select: { categoryId: true, category: { select: { id: true, codePrefix: true, startCode: true, currentCode: true } } } } },
    });

    let assigned = 0;
    const errors: string[] = [];

    for (const variant of variants) {
      const category = variant.shopCategory?.category;
      if (!category) { errors.push(`Varyant ${variant.id}: site kategorisi veya ERP kategori bağlantısı yok`); continue; }

      try {
        await this.prisma.$transaction(async (tx) => {
          const cat = await tx.category.findUnique({ where: { id: category.id } });
          if (!cat) throw new Error('Kategori bulunamadı');
          let nextCode = Math.max(cat.currentCode + 1, cat.startCode);
          let modelCode = `${cat.codePrefix}-${nextCode}`;
          // Benzersizlik kontrolü
          while (await tx.trendyolProductVariant.findFirst({ where: { OR: [{ currentModelCode: modelCode }, { proposedModelCode: modelCode }] } })) {
            nextCode++;
            modelCode = `${cat.codePrefix}-${nextCode}`;
          }
          await tx.category.update({ where: { id: cat.id }, data: { currentCode: nextCode } });
          await tx.trendyolProductVariant.update({ where: { id: variant.id }, data: { currentModelCode: modelCode, proposedModelCode: modelCode, supplierStockCode: modelCode } });
        });
        assigned++;
      } catch (e) {
        errors.push(`Varyant ${variant.id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    return { assigned, skipped: errors.length, errors };
  }

  async listOverheads() {
    const templates = await this.prisma.productionRecipeTemplate.findMany({
      include: {
        family: true,
        components: {
          where: { costGroup: { in: ['LABOR', 'ELECTRICITY', 'PACKAGING', 'OTHER'] } },
          include: { stockCard: true },
          orderBy: { id: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return templates;
  }

  listHistory() {
    return this.prisma.productionCostHistory.findMany({
      include: {
        variant: {
          include: { family: true, sizeOption: true, potOption: true },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  async calculateVariantCost(id: number) {
    const variant = await this.prisma.trendyolProductVariant.findUnique({
      where: { id },
      include: {
        family: true,
        sizeOption: true,
        potOption: { include: { stockCard: true } },
        template: {
          include: {
            components: {
              include: { stockCard: true },
            },
          },
        },
      },
    });

    if (!variant) throw new NotFoundException('Trendyol varyasyonu bulunamadı.');
    if (!variant.template) throw new BadRequestException('Bu varyasyona reçete şablonu bağlanmamış.');

    const breakdown = this.calculateBreakdown(variant);
    const salePrice = Number(variant.trendyolSalePrice);
    const commission = this.round(salePrice * (Number(variant.commissionPercent) / 100));
    const vatPercent = Number(variant.template.vatPercent);
    const vatAmount = this.round(salePrice * (vatPercent / (100 + vatPercent)));
    const estimatedNetProfit = this.round(salePrice - commission - vatAmount - breakdown.totalProductionCost);
    const profitRate = salePrice > 0 ? this.round((estimatedNetProfit / salePrice) * 100) : 0;

    const result = {
      variant,
      breakdown,
      trendyolCommission: commission,
      vatAmount,
      estimatedNetProfit,
      profitRate,
    };

    await this.prisma.productionCostHistory.create({
      data: {
        variantId: variant.id,
        totalProductionCost: breakdown.totalProductionCost,
        trendyolCommission: commission,
        vatAmount,
        estimatedNetProfit,
        profitRate,
      },
    });

    return result;
  }

  async createFamily(payload: unknown) {
    const data = this.normalizeFamilyPayload(payload);
    const familyName = data.familyName;
    if (!familyName) throw new BadRequestException('Aile adı zorunludur.');

    const family = await this.prisma.productionFamily.create({
      data: {
        familyName,
        masterId: data.masterId,
        familyCode: data.familyCode,
        categoryId: data.categoryId,
        mainModelCode: data.mainModelCode,
        description: data.description,
        keywords: data.keywords,
        autoMatchingEnabled: data.autoMatchingEnabled,
        status: data.status,
      },
    });

    await this.replaceFamilyOptions(family.id, data.sizeOptions, data.potOptions);
    await this.ensureDefaultTemplate(family.id, familyName);
    await this.refreshFamilySuggestions(family.id);

    return this.getFamily(family.id);
  }

  async updateFamily(id: number, payload: unknown) {
    await this.ensureFamily(id);
    const data = this.normalizeFamilyPayload(payload);

    await this.prisma.productionFamily.update({
      where: { id },
      data: {
        familyName: data.familyName,
        masterId: data.masterId,
        familyCode: data.familyCode,
        categoryId: data.categoryId,
        mainModelCode: data.mainModelCode,
        description: data.description,
        keywords: data.keywords,
        autoMatchingEnabled: data.autoMatchingEnabled,
        status: data.status,
      },
    });

    await this.replaceFamilyOptions(id, data.sizeOptions, data.potOptions);
    await this.refreshFamilySuggestions(id);

    return this.getFamily(id);
  }

  async passiveFamily(id: number) {
    await this.ensureFamily(id);
    return this.prisma.productionFamily.update({
      where: { id },
      data: { status: 'PASSIVE' },
    });
  }

  async deleteFamily(id: number) {
    const family = await this.ensureFamily(id);
    if (family.familyName === 'Yapay Ficus Ağacı') {
      throw new BadRequestException('Mevcut Ficus ailesi silinemez. Pasife alınabilir.');
    }

    const linkedCount = await this.prisma.trendyolProductVariant.count({ where: { familyId: id } });
    if (linkedCount > 0) {
      throw new BadRequestException('Bağlı ürünleri olan aile silinemez. Önce ürünleri başka aileye taşıyın veya aileyi pasife alın.');
    }

    await this.prisma.productionFamily.delete({ where: { id } });
    return { ok: true };
  }

  async matchProductsToFamily(id: number, variantIds: number[]) {
    const family = await this.ensureFamily(id);
    const cleanIds = variantIds.map(Number).filter((value) => Number.isFinite(value));
    if (cleanIds.length === 0) throw new BadRequestException('Seçili ürün bulunamadı.');

    const [defaultTemplate, sizes, pots] = await Promise.all([
      this.prisma.productionRecipeTemplate.findFirst({ where: { familyId: id, status: 'ACTIVE' }, orderBy: { id: 'asc' } }),
      this.prisma.productionSizeOption.findMany({ where: { familyId: id } }),
      this.prisma.productionPotOption.findMany({ where: { familyId: id } }),
    ]);

    const variants = await this.prisma.trendyolProductVariant.findMany({ where: { id: { in: cleanIds } } });

    await this.prisma.$transaction(
      variants.map((variant) => {
        const sizeOption = sizes.find((size) => size.sizeLabel === variant.detectedSize);
        const potOption = pots.find((pot) => this.normalize(pot.potName) === this.normalize(variant.detectedPot ?? ''));

        return this.prisma.trendyolProductVariant.update({
          where: { id: variant.id },
          data: {
            familyId: family.id,
            sizeOptionId: sizeOption?.id ?? null,
            potOptionId: potOption?.id ?? null,
            templateId: defaultTemplate?.id ?? null,
            recipeStatus: defaultTemplate ? 'Şablona Bağlandı' : 'Aileye Bağlandı',
            costStatus: defaultTemplate ? 'Hesaplanabilir' : 'Reçete Bekliyor',
          },
        });
      }),
    );

    return {
      matchedCount: variants.length,
      familyId: family.id,
      familyName: family.familyName,
    };
  }

  async updateMatchDetails(
    familyId: number,
    payload: { variantIds?: number[]; detectedSize?: string; detectedPot?: string; stockCardId?: number },
  ) {
    await this.ensureFamily(familyId);
    const cleanIds = Array.from(new Set((payload.variantIds ?? []).map(Number).filter((value) => Number.isFinite(value))));
    if (cleanIds.length === 0) throw new BadRequestException('Seçili ürün bulunamadı.');

    const detectedSize = this.text(payload.detectedSize);
    const detectedPot = this.text(payload.detectedPot);
    const stockCardId = this.optionalNumber(payload.stockCardId);

    let sizeOptionId: number | null | undefined;
    if (detectedSize) {
      const sizeOption = await this.prisma.productionSizeOption.upsert({
        where: { familyId_sizeLabel: { familyId, sizeLabel: detectedSize } },
        update: {},
        create: { familyId, sizeLabel: detectedSize, sortOrder: 999 },
      });
      sizeOptionId = sizeOption.id;
    }

    let potOptionId: number | null | undefined;
    if (detectedPot) {
      if (stockCardId) {
        const stockCard = await this.prisma.stockCard.findUnique({ where: { id: stockCardId } });
        if (!stockCard) throw new NotFoundException('Saksı stok kartı bulunamadı.');
      }

      const existingPot = await this.prisma.productionPotOption.findFirst({
        where: { familyId, potName: detectedPot },
      });
      const potOption = existingPot
        ? await this.prisma.productionPotOption.update({
            where: { id: existingPot.id },
            data: { stockCardId: stockCardId ?? existingPot.stockCardId },
          })
        : await this.prisma.productionPotOption.create({
            data: { familyId, potName: detectedPot, stockCardId, sortOrder: 999 },
          });
      potOptionId = potOption.id;
    }

    await this.prisma.trendyolProductVariant.updateMany({
      where: { id: { in: cleanIds } },
      data: {
        ...(detectedSize ? { detectedSize, sizeOptionId } : {}),
        ...(detectedPot ? { detectedPot, potOptionId } : {}),
        recipeStatus: 'Aday - Onay Bekliyor',
        costStatus: 'Bekliyor',
      },
    });

    return {
      updatedCount: cleanIds.length,
      detectedSize,
      detectedPot,
    };
  }

  async createTemplate(payload: unknown) {
    const body = (payload ?? {}) as Record<string, unknown>;
    const familyId = this.optionalNumber(body.familyId);
    const templateName = this.text(body.templateName);
    if (!familyId || !templateName) throw new BadRequestException('Aile ve şablon adı zorunludur.');

    const family = await this.ensureFamily(familyId);
    const existing = await this.prisma.productionRecipeTemplate.findFirst({
      where: { familyId },
      include: {
        family: true,
        components: {
          include: { stockCard: true },
          orderBy: { id: 'asc' },
        },
      },
      orderBy: { id: 'asc' },
    });
    if (existing) return existing;

    return this.prisma.productionRecipeTemplate.create({
      data: {
        familyId,
        templateName: `${family.familyName} Ana Reçetesi`,
        description: this.text(body.description),
        vatPercent: this.optionalNumber(body.vatPercent) ?? 20,
        defaultCommissionPercent: this.optionalNumber(body.defaultCommissionPercent) ?? 20,
      },
    });
  }

  async updateTemplateComponents(templateId: number, payload: unknown) {
    const template = await this.prisma.productionRecipeTemplate.findUnique({
      where: { id: templateId },
      include: { components: true },
    });
    if (!template) throw new NotFoundException('Reçete bulunamadı.');

    const body = (payload ?? {}) as Record<string, unknown>;
    const components = Array.isArray(body.components) ? body.components : [];
    const updates = components
      .map((item) => item as Record<string, unknown>)
      .map((item) => ({
        id: this.optionalNumber(item.id),
        quantity: this.optionalNumber(item.quantity),
        unit: this.text(item.unit),
        stockCardId: this.optionalNumber(item.stockCardId),
      }))
      .filter((item) => item.id && template.components.some((component) => component.id === item.id));

    const stockCardIds = Array.from(new Set(updates.map((item) => item.stockCardId).filter((id): id is number => Boolean(id))));
    if (stockCardIds.length > 0) {
      const count = await this.prisma.stockCard.count({ where: { id: { in: stockCardIds } } });
      if (count !== stockCardIds.length) throw new BadRequestException('Seçilen stok kartlarından biri bulunamadı.');
    }

    await this.prisma.$transaction(
      updates.map((item) =>
        this.prisma.productionTemplateComponent.update({
          where: { id: item.id! },
          data: {
            quantity: item.quantity ?? 0,
            unit: item.unit ?? 'adet',
            stockCardId: item.stockCardId ?? null,
            manualAmount: null,
          },
        }),
      ),
    );

    return this.prisma.productionRecipeTemplate.findUnique({
      where: { id: templateId },
      include: {
        family: true,
        components: {
          include: { stockCard: true },
          orderBy: { id: 'asc' },
        },
      },
    });
  }

  async recalculateMarketplacePrices() {
    const drafts = await this.prisma.productCostDraft.findMany({
      select: { id: true, salePrice: true, vatPercent: true, marketplaceMarkupPercent: true, campaignBufferPercent: true, shippingCost: true },
    });

    let updated = 0;
    for (const draft of drafts) {
      const salePrice = Number(draft.salePrice);
      const vatPercent = Number(draft.vatPercent);
      const markupPercent = Number(draft.marketplaceMarkupPercent);
      const campaignPercent = Number(draft.campaignBufferPercent);
      const shippingCost = Number(draft.shippingCost);

      if (!salePrice) continue;

      // shopSalePrice already includes VAT — get base before VAT
      const basePrice = salePrice / (1 + vatPercent / 100);
      const commissionAmount = basePrice * (markupPercent / 100);
      const campaignAmount = (basePrice + commissionAmount) * (campaignPercent / 100);
      const marketplaceBeforeVat = basePrice + commissionAmount + campaignAmount + shippingCost;
      const marketplaceSalePrice = this.round(marketplaceBeforeVat * (1 + vatPercent / 100));

      await this.prisma.productCostDraft.update({
        where: { id: draft.id },
        data: { marketplaceSalePrice },
      });
      updated++;
    }

    return { updated, total: drafts.length };
  }

  async createVariant(payload: unknown) {
    const body = (payload ?? {}) as Record<string, unknown>;
    const barcode = this.text(body.barcode);
    const productName = this.text(body.productName);
    const familyId = this.optionalNumber(body.familyId);
    if (!barcode || !productName || !familyId) throw new BadRequestException('Barkod, ürün adı ve aile zorunludur.');

    return this.prisma.trendyolProductVariant.create({
      data: {
        barcode,
        productName,
        familyId,
        currentModelCode: this.text(body.currentModelCode),
        sizeOptionId: this.optionalNumber(body.sizeOptionId),
        potOptionId: this.optionalNumber(body.potOptionId),
        templateId: this.optionalNumber(body.templateId),
        trendyolSalePrice: this.optionalNumber(body.trendyolSalePrice) ?? 0,
        commissionPercent: this.optionalNumber(body.commissionPercent) ?? 20,
      },
    });
  }

  private calculateBreakdown(variant: {
    sizeOption: { sizeLabel: string } | null;
    potOption: ({ potName: string; stockCard: { purchasePrice: Prisma.Decimal; packageContent: Prisma.Decimal; automaticUnitCost: Prisma.Decimal } | null }) | null;
    template: {
      components: Array<{
        stockCard: { purchasePrice: Prisma.Decimal; packageContent: Prisma.Decimal; automaticUnitCost: Prisma.Decimal } | null;
        componentName: string;
        costGroup: ProductionCostGroup;
        scope: TemplateComponentScope;
        sizeLabel: string | null;
        potName: string | null;
        quantity: Prisma.Decimal;
        manualAmount: Prisma.Decimal | null;
      }>;
    } | null;
  }) {
    const totals: Record<ProductionCostGroup, number> = {
      LEAF: 0,
      TRUNK: 0,
      POT: 0,
      CONSUMABLE: 0,
      LABOR: 0,
      ELECTRICITY: 0,
      PACKAGING: 0,
      OTHER: 0,
    };
    const warnings: string[] = [];

    for (const component of variant.template?.components ?? []) {
      if (component.scope === 'SIZE_VARIANT' && component.sizeLabel !== variant.sizeOption?.sizeLabel) continue;
      if (component.scope === 'POT_VARIANT' && component.potName !== variant.potOption?.potName) continue;

      const nonStockGroups: ProductionCostGroup[] = ['LABOR', 'ELECTRICITY', 'OTHER'];
      const isNonStockCost = nonStockGroups.includes(component.costGroup);
      let lineTotal = 0;

      if (isNonStockCost && !component.stockCard) {
        lineTotal = Number(component.manualAmount ?? 0) * Number(component.quantity || 1);
      } else {
        const unitPrice = component.stockCard ? this.stockUnitCost(component.stockCard) : 0;
        if (!component.stockCard) {
          warnings.push(`${component.componentName}: Stok kartı seçilmemiş`);
        }
        if (component.stockCard && this.hasMissingStockCost(component.stockCard)) {
          warnings.push(`${component.componentName}: Stok kartında maliyet bilgisi eksik`);
        }
        lineTotal = unitPrice * Number(component.quantity);
      }
      totals[component.costGroup] += lineTotal;
    }

    if (variant.potOption?.stockCard) {
      if (this.hasMissingStockCost(variant.potOption.stockCard)) {
        warnings.push(`${variant.potOption.potName}: Stok kartında maliyet bilgisi eksik`);
      }
      totals.POT += this.stockUnitCost(variant.potOption.stockCard);
    }

    const totalProductionCost = Object.values(totals).reduce((sum, value) => sum + value, 0);

    return {
      leafCost: this.round(totals.LEAF),
      trunkCost: this.round(totals.TRUNK),
      potCost: this.round(totals.POT),
      consumableCost: this.round(totals.CONSUMABLE),
      laborCost: this.round(totals.LABOR),
      electricityCost: this.round(totals.ELECTRICITY),
      packagingCost: this.round(totals.PACKAGING),
      otherCost: this.round(totals.OTHER),
      totalProductionCost: this.round(totalProductionCost),
      warnings: Array.from(new Set(warnings)),
      labels: costGroupLabels,
    };
  }

  private async variantNeighbors(id: number) {
    const ids = await this.prisma.trendyolProductVariant.findMany({
      where: { OR: [{ status: 'ACTIVE' }, { id }] },
      orderBy: { createdAt: 'desc' },
      select: { id: true, productCostDraft: { select: { status: true } } },
    });
    const index = ids.findIndex((item) => item.id === id);
    const nextIncomplete = ids.slice(index + 1).find((item) => item.productCostDraft?.status !== 'APPROVED')
      ?? ids.slice(0, Math.max(index, 0)).find((item) => item.productCostDraft?.status !== 'APPROVED');
    return {
      previousProductId: index > 0 ? ids[index - 1].id : null,
      nextProductId: index >= 0 && index < ids.length - 1 ? ids[index + 1].id : null,
      nextIncompleteProductId: nextIncomplete?.id ?? null,
    };
  }

  private async costProgress() {
    const [total, completed] = await Promise.all([
      this.prisma.trendyolProductVariant.count({ where: { status: 'ACTIVE' } }),
      this.prisma.trendyolProductVariant.count({ where: { status: 'ACTIVE', productCostDraft: { status: { in: ['APPROVED', 'DRAFT'] } } } }),
    ]);
    return { total, completed };
  }

  async restoreApprovedCosts(userId: number) {
    // 1) costStatus='Tamamlandı' olanların draft'larını APPROVED yap
    const byStatus = await this.prisma.trendyolProductVariant.findMany({
      where: { costStatus: 'Tamamlandı' },
      include: { productCostDraft: { select: { id: true, status: true } } },
    });

    let draftRestored = 0;
    let alreadyOk = 0;
    let noDraft = 0;

    for (const variant of byStatus) {
      if (!variant.productCostDraft) { noDraft++; continue; }
      if (variant.productCostDraft.status === 'APPROVED') { alreadyOk++; continue; }
      await this.prisma.productCostDraft.update({ where: { id: variant.productCostDraft.id }, data: { status: 'APPROVED' } });
      await this.prisma.trendyolProductVariant.update({ where: { id: variant.id }, data: { costStatus: 'Tamamlandı' } });
      draftRestored++;
    }

    // 2) Draft'ı APPROVED ama costStatus yanlış/eksik olanları da düzelt
    const byDraft = await this.prisma.trendyolProductVariant.findMany({
      where: { costStatus: { not: 'Tamamlandı' }, productCostDraft: { status: 'APPROVED' } },
      select: { id: true },
    });
    const statusFixed = byDraft.length;
    if (byDraft.length > 0) {
      await this.prisma.trendyolProductVariant.updateMany({
        where: { id: { in: byDraft.map((v) => v.id) } },
        data: { costStatus: 'Tamamlandı' },
      });
    }

    // 3) salePrice>0 ve totalCost>0 olan TÜM DRAFT kayıtları APPROVED yap (costStatus şartı yok)
    const staleDrafts = await this.prisma.productCostDraft.findMany({
      where: { status: 'DRAFT', salePrice: { gt: 0 }, totalCost: { gt: 0 } },
      select: { id: true, variantId: true },
    });
    let staleDraftFixed = 0;
    for (const d of staleDrafts) {
      await this.prisma.productCostDraft.update({ where: { id: d.id }, data: { status: 'APPROVED' } });
      await this.prisma.trendyolProductVariant.update({ where: { id: d.variantId }, data: { costStatus: 'Tamamlandı' } });
      staleDraftFixed++;
    }

    // 4) Tekrar: APPROVED draft'ı olan ama costStatus hâlâ yanlış olanları toplu düzelt
    const stillWrong = await this.prisma.trendyolProductVariant.findMany({
      where: { costStatus: { not: 'Tamamlandı' }, productCostDraft: { status: 'APPROVED' } },
      select: { id: true },
    });
    if (stillWrong.length > 0) {
      await this.prisma.trendyolProductVariant.updateMany({
        where: { id: { in: stillWrong.map((v) => v.id) } },
        data: { costStatus: 'Tamamlandı' },
      });
    }

    this.logger.log(`restoreApprovedCosts: draft=${draftRestored} statusFixed=${statusFixed} staleDraft=${staleDraftFixed} step4=${stillWrong.length} noDraft=${noDraft}`);
    return { ok: true, draftRestored: draftRestored + staleDraftFixed, statusFixed: statusFixed + stillWrong.length, alreadyOk, noDraft, total: byStatus.length + byDraft.length + staleDrafts.length };
  }

  async autoFillMissingCosts() {
    const variants = await this.prisma.trendyolProductVariant.findMany({
      where: { productCostDraft: null, costStatus: { not: 'Tamamlandı' } },
      select: { id: true, barcode: true, trendyolSalePrice: true },
    });
    let filled = 0;
    for (const v of variants) {
      if (!v.barcode) continue;
      await this.autoCreateCostDraftFromStockCard(v.id, v.barcode, Number(v.trendyolSalePrice ?? 0));
      filled++;
    }
    return { ok: true, checked: variants.length, filled };
  }

  private async autoCreateCostDraftFromStockCard(variantId: number, barcode: string, trendyolSalePrice: number) {
    const stockCard = await this.prisma.stockCard.findFirst({
      where: {
        OR: [{ barcode }, { model: barcode }],
        status: 'ACTIVE',
      },
      select: { id: true, purchasePrice: true, salePrice: true, name: true },
    });
    if (!stockCard) return;
    const cost = Number(stockCard.purchasePrice ?? stockCard.salePrice ?? 0);
    if (cost <= 0) return;
    const salePrice = trendyolSalePrice > 0 ? trendyolSalePrice : Number(stockCard.salePrice ?? 0);
    if (salePrice <= 0) return;

    await this.prisma.productCostDraft.create({
      data: {
        variantId,
        status: 'APPROVED',
        totalCost: cost,
        salePrice,
        commissionPercent: 21,
        profitMarginPercent: 0,
        vatPercent: 20,
        shippingCost: 0,
        desi: 0,
        marketplaceMarkupPercent: 0,
        campaignBufferPercent: 0,
      },
    });
    await this.prisma.trendyolProductVariant.update({
      where: { id: variantId },
      data: { costStatus: 'Tamamlandı' },
    });
    this.logger.log(`Otomatik maliyet taslağı oluşturuldu: variantId=${variantId} barcode=${barcode} maliyet=${cost} satış=${salePrice}`);
  }

  private variantCostStatus(variant: { productCostDraft?: { status: string } | null; costStatus?: string | null }) {
    if (variant.productCostDraft?.status === 'APPROVED') return 'Tamamlandı';
    // costStatus='Tamamlandı' ise draft kaybolsa veya senkron bozulsa da Tamamlandı göster
    if (variant.costStatus === 'Tamamlandı') return 'Tamamlandı';
    if (!variant.productCostDraft) return 'Maliyet Girilmedi';
    if (variant.costStatus === 'Kontrol Edilecek') return 'Kontrol Edilecek';
    return 'Taslak';
  }

  private async defaultCostDraft(variant: any) {
    const defaultExpenses = await this.defaultExpenseItemsForVariant(variant);
    return {
      id: null,
      salePrice: Number(variant.trendyolSalePrice ?? 0),
      commissionPercent: Number(variant.commissionPercent ?? 21),
      profitMarginPercent: 45,
      vatPercent: 20,
      shippingCost: 0,
      desi: 0,
      marketplaceMarkupPercent: 25,
      campaignBufferPercent: 0,
      totalCost: 0,
      status: 'DRAFT',
      items: [
        { id: null, name: 'Yaprak', group: 'LEAF_TRUNK', quantity: 0, unit: 'adet', source: 'AUTO', stockCardId: null, manualUnitCost: 0, automaticUnitCost: 0, totalCost: 0 },
        { id: null, name: 'G\u00f6vde', group: 'LEAF_TRUNK', quantity: 1, unit: 'adet', source: 'AUTO', stockCardId: null, manualUnitCost: 0, automaticUnitCost: 0, totalCost: 0 },
        ...defaultExpenses,
      ],
      pots: [],
    };
  }

  private serializeCostDraft(draft: any) {
    return {
      id: draft?.id ?? null,
      salePrice: Number(draft?.salePrice ?? 0),
      profitMarginPercent: Number(draft?.profitMarginPercent ?? 45),
      commissionPercent: Number(draft?.commissionPercent ?? 21),
      vatPercent: Number(draft?.vatPercent ?? 20),
      shippingCost: Number(draft?.shippingCost ?? 0),
      desi: Number(draft?.desi ?? 0),
      marketplaceMarkupPercent: Number(draft?.marketplaceMarkupPercent ?? 25),
      campaignBufferPercent: Number(draft?.campaignBufferPercent ?? 0),
      totalCost: this.round(
        (draft?.items ?? []).reduce((sum: number, item: any) => sum + this.serializeCostItem(item).totalCost, 0) +
        (draft?.pots ?? []).reduce((sum: number, item: any) => sum + this.serializePotItem(item).totalCost, 0),
      ),
      status: draft?.status ?? 'DRAFT',
      items: (draft?.items ?? []).map((item: any) => this.serializeCostItem(item)),
      pots: (draft?.pots ?? []).map((item: any) => this.serializePotItem(item)),
    };
  }

  private serializeCostItem(item: any) {
    const automaticUnitCost = item.stockCard ? this.stockUnitCost(item.stockCard) : 0;
    const unitCost = item.source === 'MANUAL' ? Number(item.manualUnitCost ?? 0) : automaticUnitCost;
    const quantity = Number(item.quantity ?? 0);
    const isActive = item.isActive !== false;
    return {
      id: item.id,
      name: item.name,
      group: item.group,
      quantity,
      unit: item.unit,
      source: item.source,
      stockCardId: item.stockCardId,
      stockCard: item.stockCard,
      manualUnitCost: Number(item.manualUnitCost ?? 0),
      automaticUnitCost,
      isActive,
      isDefaultExpense: Boolean(item.isDefaultExpense),
      defaultExpenseKey: item.defaultExpenseKey ?? null,
      defaultAmount: item.defaultAmount === null || item.defaultAmount === undefined ? null : Number(item.defaultAmount),
      totalCost: isActive ? this.round(quantity * unitCost) : 0,
    };
  }

  private serializePotItem(item: any) {
    const automaticUnitCost = item.stockCard ? this.stockUnitCost(item.stockCard) : 0;
    const unitCost = item.source === 'MANUAL' ? Number(item.manualUnitCost ?? 0) : automaticUnitCost;
    const quantity = Number(item.quantity ?? 0);
    return {
      id: item.id,
      name: item.name,
      potType: item.potType,
      color: item.color,
      width: Number(item.width ?? 0),
      length: Number(item.length ?? 0),
      height: Number(item.height ?? 0),
      diameter: Number(item.diameter ?? 0),
      quantity,
      source: item.source,
      stockCardId: item.stockCardId,
      stockCard: item.stockCard,
      manualUnitCost: Number(item.manualUnitCost ?? 0),
      automaticUnitCost,
      totalCost: this.round(quantity * unitCost),
    };
  }

  /** Reçete satırlarının toplam maliyeti (stok kartı güncel maliyetiyle; saveVariantCostDraft ile aynı hesap). */
  async costOf(rows: any[]) {
    const map = await this.buildStockCostMap(rows);
    return this.round(rows.reduce((sum, item) => sum + this.itemTotal(item, map), 0));
  }

  private itemTotal(item: any, stockCostMap?: Map<number, number>) {
    const quantity = this.optionalNumber(item.quantity) ?? 0;
    if (item.isActive === false) return 0;
    const stockCardId = this.optionalNumber(item.stockCardId);
    const unitCost = item.source === 'MANUAL' || item.manual
      ? this.optionalNumber(item.manualUnitCost ?? item.unitCost) ?? 0
      : stockCardId && stockCostMap?.has(stockCardId)
        ? stockCostMap.get(stockCardId) ?? 0
        : this.optionalNumber(item.automaticUnitCost ?? item.unitCost) ?? 0;
    return quantity * unitCost;
  }

  private async buildStockCostMap(rows: any[]) {
    const ids = Array.from(new Set(rows.map((item) => this.optionalNumber(item.stockCardId)).filter(Boolean) as number[]));
    if (ids.length === 0) return new Map<number, number>();
    const stockCards = await this.prisma.stockCard.findMany({ where: { id: { in: ids } } });
    return new Map(stockCards.map((stockCard) => [stockCard.id, this.stockUnitCost(stockCard)]));
  }

  private async ensureDefaultExpenses() {
    const seeds = [
      {
        expenseKey: 'genel-kira',
        name: 'Genel Gider + Kira',
        defaultAmount: 100,
        description: 'Her \u00fcr\u00fcn i\u00e7in genel gider ve kira pay\u0131.',
      },
      {
        expenseKey: 'sarf-toplam',
        name: 'Al\u00e7\u0131 + Strafor + Paketleme + Karton + Silikon',
        defaultAmount: 100,
        description: '\u00dcr\u00fcn ba\u015f\u0131na toplu sarf ve paketleme gideri.',
      },
      {
        expenseKey: 'elektrik-su-iscilik',
        name: 'Elektrik + Su + \u0130\u015f\u00e7ilik',
        defaultAmount: 100,
        description: '\u00dcr\u00fcn ba\u015f\u0131na elektrik, su ve i\u015f\u00e7ilik gideri.',
      },
    ];
    const activeKeys = seeds.map((seed) => seed.expenseKey);

    await this.prisma.defaultProductExpense.updateMany({
      where: { expenseKey: { notIn: activeKeys } },
      data: { status: 'PASSIVE', isActive: false },
    });

    for (const seed of seeds) {
      await this.prisma.defaultProductExpense.upsert({
        where: { expenseKey: seed.expenseKey },
        update: {
          name: seed.name,
          defaultAmount: seed.defaultAmount,
          applyCategories: [],
          excludeCategories: [],
          isActive: true,
          description: seed.description,
          status: 'ACTIVE',
        },
        create: {
          expenseKey: seed.expenseKey,
          name: seed.name,
          defaultAmount: seed.defaultAmount,
          applyCategories: [],
          excludeCategories: [],
          isActive: true,
          validFrom: new Date(),
          description: seed.description,
          status: 'ACTIVE',
        },
      });
    }
  }

  private async defaultExpenseItemsForVariant(variant: any) {
    await this.ensureDefaultExpenses();
    const defaults = await this.prisma.defaultProductExpense.findMany({
      where: { status: 'ACTIVE' },
      orderBy: { id: 'asc' },
    });
    const categoryText = this.normalize(`${variant.trendyolCategoryName ?? ''} ${variant.family?.familyName ?? ''} ${variant.productName ?? ''}`);
    const noFoam = this.normalize(`${variant.productDescription ?? ''}`).includes('strafor kullanilmaz');

    return defaults.map((expense) => {
      const excluded = expense.excludeCategories.some((category) => categoryText.includes(this.normalize(category)));
      const appliedByCategory = expense.applyCategories.length === 0 || expense.applyCategories.some((category) => categoryText.includes(this.normalize(category)));
      const isFoamBlocked = false;
      const isActive = Boolean(expense.isActive) && appliedByCategory && !excluded && !isFoamBlocked;
      const amount = Number(expense.defaultAmount);
      return {
        id: null,
        name: expense.name,
        group: expense.expenseKey === 'elektrik-su-iscilik' ? 'LABOR' : 'OTHER',
        quantity: 1,
        unit: 'TL',
        source: 'MANUAL',
        stockCardId: null,
        manualUnitCost: amount,
        automaticUnitCost: 0,
        isActive,
        isDefaultExpense: true,
        defaultExpenseKey: expense.expenseKey,
        defaultAmount: amount,
        totalCost: isActive ? amount : 0,
      };
    });
  }

  private async ensureDraftDefaultExpenses(variant: any, draftId: number) {
    const defaultItems = await this.defaultExpenseItemsForVariant(variant);
    const existing = await this.prisma.productCostItem.findMany({
      where: { draftId, isDefaultExpense: true },
      select: { defaultExpenseKey: true },
    });
    const existingKeys = new Set(existing.map((item) => item.defaultExpenseKey).filter(Boolean));
    const missing = defaultItems.filter((item) => item.defaultExpenseKey && !existingKeys.has(item.defaultExpenseKey));
    if (missing.length === 0) return;

    await this.prisma.productCostItem.createMany({
      data: missing.map((item) => ({
        draftId,
        stockCardId: null,
        name: item.name,
        group: item.group as any,
        quantity: 1,
        unit: 'TL',
        source: 'MANUAL',
        manualUnitCost: item.manualUnitCost,
        isActive: item.isActive,
        isDefaultExpense: true,
        defaultExpenseKey: item.defaultExpenseKey,
        defaultAmount: item.defaultAmount,
      })),
    });
  }

  private serializeDefaultExpense(item: any) {
    return {
      id: item.id,
      expenseKey: item.expenseKey,
      name: item.name,
      defaultAmount: Number(item.defaultAmount ?? 0),
      applyCategories: item.applyCategories ?? [],
      excludeCategories: item.excludeCategories ?? [],
      isActive: Boolean(item.isActive),
      validFrom: item.validFrom,
      description: item.description,
      status: item.status,
    };
  }

  private async deductApprovedCostStock(tx: Prisma.TransactionClient, variantId: number, userId: number, items: any[], pots: any[]) {
    const rows = [...items, ...pots]
      .filter((item) => !(item.source === 'MANUAL' || item.manual))
      .map((item) => ({
        stockCardId: this.optionalNumber(item.stockCardId),
        quantity: this.optionalNumber(item.quantity) ?? 0,
        unit: this.text(item.unit) ?? 'adet',
      }))
      .filter((item): item is { stockCardId: number; quantity: number; unit: string } => Boolean(item.stockCardId) && item.quantity > 0);

    for (const row of rows) {
      const eventKey = `product-cost-approved:${variantId}:${row.stockCardId}`;
      const existing = await tx.stockUsageLog.findUnique({ where: { eventKey } });
      if (existing) continue;
      const stockCard = await tx.stockCard.findUnique({ where: { id: row.stockCardId } });
      if (!stockCard) continue;
      const previousStock = Number(stockCard.stockQuantity);
      const nextStock = previousStock - row.quantity;
      if (nextStock < 0) {
        throw new BadRequestException(`${stockCard.name} stok miktarı yetersiz.`);
      }
      const updated = await tx.stockCard.update({
        where: { id: row.stockCardId },
        data: { stockQuantity: nextStock, lastMovementAt: new Date() },
      });
      await tx.stockUsageLog.create({
        data: {
          stockCardId: row.stockCardId,
          variantId,
          eventType: 'PRODUCTION_COMPLETED',
          eventKey,
          quantity: row.quantity,
          unit: row.unit,
          previousStock,
          nextStock: Number(updated.stockQuantity),
          userId,
        },
      });
    }
  }

  private costItemGroup(value: unknown) {
    const allowed = ['LEAF_TRUNK', 'POT', 'CONSUMABLE', 'LABOR', 'PACKAGING', 'OTHER'];
    return allowed.includes(String(value)) ? String(value) as any : 'OTHER';
  }

  private costGroupToItemGroup(value: ProductionCostGroup) {
    if (value === 'POT') return 'POT';
    if (value === 'LABOR') return 'LABOR';
    if (value === 'PACKAGING') return 'PACKAGING';
    if (value === 'CONSUMABLE' || value === 'ELECTRICITY') return 'CONSUMABLE';
    if (value === 'OTHER') return 'OTHER';
    return 'LEAF_TRUNK';
  }

  private parseTrendyolRows(buffer: Buffer) {
    const workbook = XLSX.read(buffer, { type: 'buffer' });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    return XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
  }

  private async buildTrendyolImportPreview(rows: Record<string, unknown>[], source: string) {
    const parsed = rows.map((row, index) => this.normalizeTrendyolRow(row, index + 2, source));
    const barcodes = parsed.map((item) => item.data.barcode).filter(Boolean);
    const existing = new Set(
      (
        await this.prisma.trendyolProductVariant.findMany({
          where: { barcode: { in: barcodes } },
          select: { barcode: true },
        })
      ).map((item) => item.barcode),
    );

    const seen = new Set<string>();
    const previewRows = parsed.map((item) => {
      if (item.errors.length > 0) return { ...item, status: 'HATALI' };
      if (seen.has(item.data.barcode)) return { ...item, status: 'ATLANACAK', errors: ['Aynı Excel içinde barkod tekrar ediyor.'] };
      seen.add(item.data.barcode);
      return { ...item, status: existing.has(item.data.barcode) ? 'GUNCELLENECEK' : 'YENI_URUN' };
    });

    return {
      totalRows: rows.length,
      newRows: previewRows.filter((item) => item.status === 'YENI_URUN').length,
      updateRows: previewRows.filter((item) => item.status === 'GUNCELLENECEK').length,
      skippedRows: previewRows.filter((item) => item.status === 'ATLANACAK').length,
      errorRows: previewRows.filter((item) => item.status === 'HATALI').length,
      rows: previewRows,
    };
  }

  private normalizeTrendyolRow(row: Record<string, unknown>, rowNumber: number, source: string) {
    const get = (...names: string[]) => {
      const entries = Object.entries(row);
      for (const name of names) {
        const found = entries.find(([key]) => this.normalizeHeader(key) === this.normalizeHeader(name));
        if (found) return String(found[1] ?? '').trim();
      }
      return '';
    };
    const productName = get('Ürün Adı', 'Ürün İsmi', 'Başlık', 'Product Name');
    const barcode = get('Barkod', 'Barcode');
    const oldModelCode = get('Model Kodu', 'Model Kod', 'Stok Kodu', 'Ürün Kodu');
    const supplierStockCode = get('Tedarikçi Stok Kodu', 'Tedarikçi Kodu', 'Stok Kodu');
    const images = [get('Görseller', 'Görsel Linkleri', 'Görsel', 'Image', 'Images')]
      .flatMap((value) => value.split(/[,\n;]/).map((item) => item.trim()).filter(Boolean));
    const data = {
      rowNumber,
      source,
      barcode,
      productName,
      oldModelCode,
      supplierStockCode,
      brand: get('Marka', 'Brand'),
      categoryName: get('Trendyol Kategori Adı', 'Kategori', 'Kategori Adı'),
      color: get('Ürün Rengi', 'Renk', 'Color'),
      salePrice: this.optionalNumber(get('Satış Fiyatı', 'Fiyat', 'Piyasa Satış Fiyatı')) ?? 0,
      commissionPercent: this.optionalNumber(get('Komisyon Oranı', 'Komisyon')) ?? 21,
      stockQuantity: Math.round(this.optionalNumber(get('Stok Adedi', 'Stok', 'Miktar')) ?? 0),
      productUrl: get('Trendyol Ürün Linki', 'Ürün Linki', 'Link', 'URL'),
      description: get('Açıklama', 'Ürün Açıklaması', 'Description'),
      images,
      detectedSize: this.detectSize(productName),
      detectedPot: this.detectPot(productName),
    };
    const errors = [];
    if (!barcode) errors.push('Barkod eksik.');
    if (!productName) errors.push('Ürün adı eksik.');
    return { rowNumber, data, errors };
  }

  private normalizeHeader(value: string) {
    return this.normalize(value).replace(/[^a-z0-9]/g, '');
  }

  private detectSize(productName: string) {
    const match = productName.match(/(\d{2,3})\s*cm/i);
    return match ? `${match[1]} cm` : null;
  }

  private detectPot(productName: string) {
    const normalized = this.normalize(productName);
    const pots = [
      'siyah gold', 'siyah gumus', 'beyaz gold', 'beyaz gumus',
      'siyah lilyum', 'beyaz lilyum', 'metal', 'beyaz plastik',
      'siyah plastik', 'beyaz vega', 'siyah vega', 'beyaz kure',
      'siyah kure', 'nergiz', 'luna', 'plastik',
    ];
    const found = pots.find((pot) => normalized.includes(pot));
    if (!found) return null;
    return found
      .split(' ')
      .map((part) => part.charAt(0).toLocaleUpperCase('tr-TR') + part.slice(1))
      .join(' ');
  }

  private stockUnitCost(stockCard: { purchasePrice: Prisma.Decimal; packageContent: Prisma.Decimal; automaticUnitCost: Prisma.Decimal; manualUnitCostEnabled?: boolean; manualUnitCost?: Prisma.Decimal }) {
    if (stockCard.manualUnitCostEnabled) return Number(stockCard.manualUnitCost ?? 0);
    const stored = Number(stockCard.automaticUnitCost);
    if (stored > 0) return stored;

    const packageContent = Number(stockCard.packageContent);
    if (Number(stockCard.purchasePrice) > 0 && packageContent > 0) {
      return Number(stockCard.purchasePrice) / packageContent;
    }

    return 0;
  }

  private hasMissingStockCost(stockCard: { purchasePrice: Prisma.Decimal; packageContent: Prisma.Decimal }) {
    return Number(stockCard.purchasePrice) <= 0 || Number(stockCard.packageContent) <= 0;
  }

  // ---- Tekli Bambu Fiyat Tablosu ----
  // 50-250 cm arası 5'er cm'lik standart boylar otomatik (doğrusal) hesaplanır,
  // ama her satır elle eklenip/düzenlenip bu otomatik değeri geçersiz kılabilir.
  async listBambuStemPrices() {
    await this.ensureBambuStemPriceSeed();
    return this.prisma.bambuStemPrice.findMany({ orderBy: { sizeCm: 'asc' } });
  }

  async upsertBambuStemPrice(sizeCm: number, pricePerStem: number) {
    if (!Number.isFinite(sizeCm) || sizeCm <= 0) throw new BadRequestException('Geçerli bir boy (cm) girilmelidir.');
    if (!Number.isFinite(pricePerStem) || pricePerStem < 0) throw new BadRequestException('Geçerli bir fiyat girilmelidir.');
    return this.prisma.bambuStemPrice.upsert({
      where: { sizeCm: Math.round(sizeCm) },
      update: { pricePerStem, isManual: true },
      create: { sizeCm: Math.round(sizeCm), pricePerStem, isManual: true },
    });
  }

  async deleteBambuStemPrice(id: number) {
    await this.prisma.bambuStemPrice.delete({ where: { id } });
    return { ok: true };
  }

  // Tam boy eşleşmesi yoksa (örn. özel ölçü) en yakın iki satır arasında
  // doğrusal ara değer hesaplar; tablo tamamen boşsa 0 döner.
  async calculateBambuStemPrice(sizeCm: number, quantity: number) {
    const rows = await this.listBambuStemPrices();
    if (!rows.length) return { unitPrice: 0, totalPrice: 0, interpolated: false };
    const exact = rows.find((row) => row.sizeCm === Math.round(sizeCm));
    if (exact) {
      const unitPrice = Number(exact.pricePerStem);
      return { unitPrice, totalPrice: unitPrice * quantity, interpolated: false };
    }
    const below = [...rows].filter((row) => row.sizeCm < sizeCm).pop();
    const above = rows.find((row) => row.sizeCm > sizeCm);
    let unitPrice: number;
    if (below && above) {
      const ratio = (sizeCm - below.sizeCm) / (above.sizeCm - below.sizeCm);
      unitPrice = Number(below.pricePerStem) + ratio * (Number(above.pricePerStem) - Number(below.pricePerStem));
    } else {
      unitPrice = Number((below ?? above)!.pricePerStem);
    }
    return { unitPrice: Math.round(unitPrice * 100) / 100, totalPrice: Math.round(unitPrice * quantity * 100) / 100, interpolated: true };
  }

  private async ensureBambuStemPriceSeed() {
    const count = await this.prisma.bambuStemPrice.count();
    if (count > 0) return;
    const rows: Array<{ sizeCm: number; pricePerStem: number }> = [];
    for (let sizeCm = 50; sizeCm <= 250; sizeCm += 5) {
      const pricePerStem = 30 + 0.8 * (sizeCm - 50);
      rows.push({ sizeCm, pricePerStem: Math.round(pricePerStem * 100) / 100 });
    }
    await this.prisma.bambuStemPrice.createMany({ data: rows, skipDuplicates: true });
  }

  private async ensureBambuFamily() {
    const existing = await this.prisma.productionFamily.findFirst({
      where: {
        OR: [
          { familyName: { contains: 'Bambu', mode: 'insensitive' } },
          { familyCode: { contains: 'BAMBU', mode: 'insensitive' } },
        ],
      },
      orderBy: { id: 'asc' },
    });
    if (existing) return existing;

    const master = await this.prisma.productFamilyMaster.findFirst({
      where: { name: { contains: 'Bambu', mode: 'insensitive' } },
      orderBy: { id: 'asc' },
    });
    if (master) {
      const result = await this.addFamilyFromMaster(master.id);
      return result.family;
    }

    return this.prisma.productionFamily.create({
      data: {
        familyName: 'Bambu Tekli',
        familyCode: 'BAMBU_TEKLI',
        keywords: ['bambu', 'bambu tekli'],
        autoMatchingEnabled: false,
        status: 'ACTIVE',
      },
    });
  }

  private async ensureBambuRule(familyId: number) {
    return this.prisma.bambuCostRule.upsert({
      where: { familyId },
      update: {},
      create: {
        familyId,
        leavesPerStep: 1,
        leafStepCm: 10,
        roundingMode: 'NEAREST',
        trunkLengthCm: 220,
        siliconeAmount: 1,
        laborAmount: 0,
        overheadAmount: 15,
        electricityAmount: 0,
        packagingAmount: 0,
      },
      include: this.bambuRuleInclude(),
    });
  }

  private bambuRuleInclude() {
    return {
      family: true,
      leafStockCard: true,
      trunkStockCard: true,
      exceptions: { orderBy: { sizeCm: 'asc' as const } },
    };
  }

  private serializeBambuRule(rule: any) {
    const previewSizes = [50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200];
    return {
      id: rule.id,
      familyId: rule.familyId,
      familyName: rule.family.familyName,
      leafStockCardId: rule.leafStockCardId,
      trunkStockCardId: rule.trunkStockCardId,
      leavesPerStep: Number(rule.leavesPerStep),
      leafStepCm: Number(rule.leafStepCm),
      roundingMode: rule.roundingMode,
      trunkLengthCm: Number(rule.trunkLengthCm),
      siliconeAmount: Number(rule.siliconeAmount),
      laborAmount: 0,
      overheadAmount: Number(rule.laborAmount) + Number(rule.overheadAmount) + Number(rule.electricityAmount),
      electricityAmount: 0,
      packagingAmount: Number(rule.packagingAmount),
      stockCards: {
        leaf: rule.leafStockCard ? this.serializeBambuStockCard(rule.leafStockCard) : null,
        trunk: rule.trunkStockCard ? this.serializeBambuStockCard(rule.trunkStockCard) : null,
      },
      exceptions: rule.exceptions.map((item: any) => ({
        id: item.id,
        sizeCm: item.sizeCm,
        leafCount: item.leafCount === null ? null : Number(item.leafCount),
        siliconeAmount: item.siliconeAmount === null ? null : Number(item.siliconeAmount),
        laborAmount: item.laborAmount === null ? null : Number(item.laborAmount),
        overheadAmount: item.overheadAmount === null ? null : Number(item.overheadAmount),
      })),
      preview: previewSizes.map((sizeCm) => this.calculateBambuCost(rule, sizeCm)),
    };
  }

  private serializeBambuStockCard(stockCard: any) {
    return {
      id: stockCard.id,
      name: stockCard.name,
      sku: stockCard.sku,
      unit: stockCard.unit,
      purchasePrice: Number(stockCard.purchasePrice),
      packageContent: Number(stockCard.packageContent),
      automaticUnitCost: Number(stockCard.automaticUnitCost),
      stockQuantity: Number(stockCard.stockQuantity),
    };
  }

  private calculateBambuCost(rule: any, sizeCm: number) {
    const exception = rule.exceptions.find((item: any) => item.sizeCm === sizeCm);
    const leafCount = exception?.leafCount !== null && exception?.leafCount !== undefined
      ? Number(exception.leafCount)
      : this.calculateBambuLeafCount(sizeCm, Number(rule.leafStepCm), Number(rule.leavesPerStep), rule.roundingMode);
    const leafUnitCost = rule.leafStockCard ? this.stockUnitCost(rule.leafStockCard) : 0;
    const trunkLengthCm = Number(rule.trunkLengthCm);
    const trunkFullPieces = sizeCm > 0 ? Math.floor(trunkLengthCm / sizeCm) : 0;
    const warnings: string[] = [];

    if (!rule.leafStockCard) warnings.push('Yaprak stok kartı seçilmemiş.');
    if (!rule.trunkStockCard) warnings.push('Gövde stok kartı seçilmemiş.');
    if (rule.leafStockCard && this.hasMissingStockCost(rule.leafStockCard)) warnings.push('Yaprak stok kartında maliyet bilgisi eksik.');
    if (rule.trunkStockCard && this.hasMissingStockCost(rule.trunkStockCard)) warnings.push('Gövde stok kartında maliyet bilgisi eksik.');
    if (trunkFullPieces <= 0) warnings.push('Ürün boyu çubuk uzunluğundan büyük. Gövde maliyeti hesaplanamaz.');

    const trunkCost = rule.trunkStockCard && trunkFullPieces > 0 ? Number(rule.trunkStockCard.purchasePrice) / trunkFullPieces : 0;
    const leafCost = leafCount * leafUnitCost;
    const siliconeCost = Number(rule.siliconeAmount);
    const packagingCost = Number(rule.packagingAmount);
    const laborCost = 0;
    const overheadCost = exception
      ? Number(exception.laborAmount ?? 0) + Number(exception.overheadAmount ?? 0)
      : Number(rule.laborAmount) + Number(rule.overheadAmount) + Number(rule.electricityAmount);
    const electricityCost = 0;
    const totalCost = leafCost + trunkCost + siliconeCost + laborCost + overheadCost + electricityCost + packagingCost;

    return {
      sizeCm,
      leafCount: this.round(leafCount),
      trunkFullPieces,
      leafCost: this.round(leafCost),
      trunkCost: this.round(trunkCost),
      siliconeCost: this.round(siliconeCost),
      laborAmount: this.round(laborCost),
      overheadAmount: this.round(overheadCost),
      electricityAmount: this.round(electricityCost),
      packagingCost: this.round(packagingCost),
      totalCost: this.round(totalCost),
      hasException: Boolean(exception),
      siliconeAmount: this.round(siliconeCost),
      warnings,
    };
  }

  private calculateBambuLeafCount(sizeCm: number, leafStepCm: number, leavesPerStep: number, roundingMode: BambuLeafRoundingMode) {
    const raw = leafStepCm > 0 ? (sizeCm / leafStepCm) * leavesPerStep : 0;
    if (roundingMode === 'DOWN') return Math.floor(raw);
    if (roundingMode === 'UP') return Math.ceil(raw);
    return Math.round(raw);
  }

  private roundingMode(value: unknown): BambuLeafRoundingMode {
    const allowed: BambuLeafRoundingMode[] = ['DOWN', 'UP', 'NEAREST'];
    return allowed.includes(value as BambuLeafRoundingMode) ? (value as BambuLeafRoundingMode) : 'NEAREST';
  }

  private stockUsageEventType(value: unknown): StockUsageEventType {
    const allowed: StockUsageEventType[] = ['PRODUCTION_COMPLETED', 'ORDER_SHIPPED'];
    return allowed.includes(value as StockUsageEventType) ? (value as StockUsageEventType) : 'PRODUCTION_COMPLETED';
  }

  private nullableNumber(value: unknown) {
    if (value === undefined || value === null || value === '') return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  private text(value: unknown) {
    if (value === undefined || value === null) return undefined;
    const text = String(value).trim();
    return text || undefined;
  }

  private optionalNumber(value: unknown) {
    if (value === undefined || value === null || value === '') return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }

  private optionalBoolean(value: unknown) {
    if (value === undefined || value === null || value === '') return undefined;
    return value === true || value === 'true' || value === '1' || value === 1;
  }

  private round(value: number) {
    return Math.round(value * 100) / 100;
  }

  private async ensureFamily(id: number) {
    if (!Number.isFinite(id)) throw new BadRequestException('Geçerli ürün ailesi seçilmelidir.');
    const family = await this.prisma.productionFamily.findUnique({ where: { id } });
    if (!family) throw new NotFoundException('Ürün ailesi bulunamadı.');
    return family;
  }

  private normalizeFamilyPayload(payload: unknown) {
    const body = (payload ?? {}) as Record<string, unknown>;
    return {
      familyName: this.text(body.familyName ?? body.family_name),
      masterId: this.optionalNumber(body.masterId),
      familyCode: this.text(body.familyCode ?? body.family_code),
      categoryId: this.optionalNumber(body.categoryId),
      mainModelCode: this.text(body.mainModelCode ?? body.main_model_code),
      description: this.text(body.description),
      status: body.status === 'PASSIVE' ? ('PASSIVE' as const) : ('ACTIVE' as const),
      keywords: this.stringList(body.keywords),
      sizeOptions: this.stringList(body.sizeOptions),
      potOptions: this.stringList(body.potOptions),
      autoMatchingEnabled: Boolean(body.autoMatchingEnabled),
    };
  }

  private stringList(value: unknown) {
    if (Array.isArray(value)) {
      return value.map((item) => String(item).trim()).filter(Boolean);
    }

    if (typeof value === 'string') {
      return value
        .split(/\r?\n|,/)
        .map((item) => item.trim())
        .filter(Boolean);
    }

    return [];
  }

  private async replaceFamilyOptions(familyId: number, sizeOptions: string[], potOptions: string[]) {
    const linkedSizeIds = new Set(
      (
        await this.prisma.trendyolProductVariant.findMany({
          where: { familyId, sizeOptionId: { not: null } },
          select: { sizeOptionId: true },
        })
      )
        .map((item) => item.sizeOptionId)
        .filter(Boolean) as number[],
    );
    const linkedPotIds = new Set(
      (
        await this.prisma.trendyolProductVariant.findMany({
          where: { familyId, potOptionId: { not: null } },
          select: { potOptionId: true },
        })
      )
        .map((item) => item.potOptionId)
        .filter(Boolean) as number[],
    );

    const existingSizes = await this.prisma.productionSizeOption.findMany({ where: { familyId } });
    const existingPots = await this.prisma.productionPotOption.findMany({ where: { familyId } });

    for (const [index, sizeLabel] of sizeOptions.entries()) {
      await this.prisma.productionSizeOption.upsert({
        where: { familyId_sizeLabel: { familyId, sizeLabel } },
        update: { sortOrder: index + 1 },
        create: { familyId, sizeLabel, sortOrder: index + 1 },
      });
    }

    for (const size of existingSizes) {
      if (!sizeOptions.includes(size.sizeLabel) && !linkedSizeIds.has(size.id)) {
        await this.prisma.productionSizeOption.delete({ where: { id: size.id } });
      }
    }

    for (const [index, potName] of potOptions.entries()) {
      await this.prisma.productionPotOption.upsert({
        where: { familyId_potName: { familyId, potName } },
        update: { sortOrder: index + 1 },
        create: { familyId, potName, sortOrder: index + 1 },
      });
    }

    for (const pot of existingPots) {
      if (!potOptions.includes(pot.potName) && !linkedPotIds.has(pot.id)) {
        await this.prisma.productionPotOption.delete({ where: { id: pot.id } });
      }
    }
  }

  private async refreshFamilySuggestions(familyId: number) {
    const family = await this.ensureFamily(familyId);
    const keywords = family.keywords.map((keyword) => this.normalize(keyword)).filter(Boolean);

    if (keywords.length === 0) return;

    const variants = await this.prisma.trendyolProductVariant.findMany({
      where: { familyId: null },
      select: { id: true, productName: true },
    });

    const suggestedIds = variants
      .filter((variant) => keywords.some((keyword) => this.normalize(variant.productName).includes(keyword)))
      .map((variant) => variant.id);

    if (suggestedIds.length === 0) return;

    await this.prisma.trendyolProductVariant.updateMany({
      where: { id: { in: suggestedIds }, familyId: null },
      data: {
        suggestedFamilyName: family.familyName,
        recipeStatus: 'Aday - Onay Bekliyor',
        costStatus: 'Bekliyor',
      },
    });
  }

  private async ensureDefaultTemplate(familyId: number, familyName: string) {
    const existing = await this.prisma.productionRecipeTemplate.findFirst({
      where: { familyId },
      orderBy: { id: 'asc' },
    });
    if (existing) return existing;

    const template = await this.prisma.productionRecipeTemplate.create({
      data: {
        familyId,
        templateName: `${familyName} Ana Reçetesi`,
        description: 'Ana maliyet kalemleri hazırlandı. Stok kartı eşleştirmeleri ve miktarlar kullanıcı tarafından girilecek.',
        vatPercent: 20,
        defaultCommissionPercent: 20,
        status: 'ACTIVE',
      },
    });

    const components = [
      { componentName: 'Yaprak', costGroup: 'LEAF' as const, scope: 'COMMON' as const, unit: 'adet' },
      { componentName: 'Gövde', costGroup: 'TRUNK' as const, scope: 'COMMON' as const, unit: 'adet' },
      { componentName: 'Saksı', costGroup: 'POT' as const, scope: 'POT_VARIANT' as const, unit: 'adet' },
      { componentName: 'Silikon', costGroup: 'CONSUMABLE' as const, scope: 'COMMON' as const, unit: 'gr' },
      { componentName: 'İşçilik', costGroup: 'LABOR' as const, scope: 'COMMON' as const, unit: 'iş' },
      { componentName: 'Elektrik', costGroup: 'ELECTRICITY' as const, scope: 'COMMON' as const, unit: 'pay' },
      { componentName: 'Paketleme', costGroup: 'PACKAGING' as const, scope: 'COMMON' as const, unit: 'adet' },
      { componentName: 'Diğer Gider', costGroup: 'OTHER' as const, scope: 'COMMON' as const, unit: 'pay' },
    ];

    await this.prisma.productionTemplateComponent.createMany({
      data: components.map((component) => ({
        templateId: template.id,
        componentName: component.componentName,
        costGroup: component.costGroup,
        scope: component.scope,
        quantity: 0,
        unit: component.unit,
      })),
    });

    return template;
  }

  private normalize(value: string) {
    return value
      .toLocaleLowerCase('tr-TR')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/ı/g, 'i')
      .replace(/ğ/g, 'g')
      .replace(/ü/g, 'u')
      .replace(/ş/g, 's')
      .replace(/ö/g, 'o')
      .replace(/ç/g, 'c');
  }


  async updateVariantStockQuantity(variantId: number, stockQuantity: number) {
    await this.prisma.trendyolProductVariant.update({
      where: { id: variantId },
      data: { stockQuantity: Math.max(0, Math.round(stockQuantity)) },
    });
    return { ok: true };
  }

  async syncVariantImagesFromTrendyol(variantId: number) {
    const variant = await this.prisma.trendyolProductVariant.findUnique({ where: { id: variantId }, select: { barcode: true } });
    if (!variant) throw new BadRequestException('Urun bulunamadi.');

    const apiUrl = this.config.get<string>('TRENDYOL_API_URL')?.trim().replace(/\/+$/g, '');
    const supplierId = this.config.get<string>('TRENDYOL_SUPPLIER_ID')?.trim();
    const apiKey = this.config.get<string>('TRENDYOL_API_KEY')?.trim();
    const apiSecret = this.config.get<string>('TRENDYOL_API_SECRET')?.trim();
    if (!apiUrl || !supplierId || !apiKey || !apiSecret) {
      throw new BadRequestException('Trendyol API bilgileri eksik.');
    }

    const auth = Buffer.from(`${apiKey}:${apiSecret}`).toString('base64');
    const userAgent = this.config.get<string>('TRENDYOL_INTEGRATION_REFERENCE_CODE')?.trim() || 'erp';
    const headers = { Authorization: `Basic ${auth}`, 'User-Agent': userAgent };
    const url = `${apiUrl}/sapigw/suppliers/${supplierId}/products?barcode=${encodeURIComponent(variant.barcode)}&size=1`;
    const resp = await fetch(url, { headers });
    if (!resp.ok) throw new BadRequestException(`Trendyol API hatasi: ${resp.status}`);
    const data = await resp.json() as { content?: Array<{ images?: Array<{ url?: string } | string> }> };
    const trendyolProduct = data.content?.[0];
    if (!trendyolProduct) return { ok: false, message: "Trendyol'da bu barkod bulunamadi." };

    const imageUrls = (trendyolProduct.images ?? [])
      .map((img: any) => (typeof img === 'string' ? img : img?.url))
      .filter((u: any): u is string => Boolean(u));

    if (imageUrls.length === 0) return { ok: false, message: "Trendyol'da gorsel bulunamadi." };

    const updated = await this.prisma.trendyolProductVariant.update({
      where: { id: variantId },
      data: { images: imageUrls },
      select: { images: true },
    });
    return { ok: true, images: updated.images, count: imageUrls.length };
  }

  async getRecipeReport() {
    const variants = await this.prisma.trendyolProductVariant.findMany({
      select: {
        id: true, barcode: true, productName: true, currentModelCode: true, proposedModelCode: true,
        stockQuantity: true, trendyolSalePrice: true, status: true,
        productCostDraft: {
          select: {
            status: true, totalCost: true, salePrice: true,
            items: {
              select: {
                name: true, group: true, quantity: true, unit: true, source: true,
                manualUnitCost: true, isActive: true,
                stockCard: { select: { id: true, name: true, unit: true } },
              },
            },
            pots: {
              select: {
                name: true, color: true, quantity: true,
                manualUnitCost: true,
                stockCard: { select: { id: true, name: true } },
              },
            },
          },
        },
      },
      orderBy: { productName: 'asc' },
    });

    return variants.map((v) => {
      const draft = v.productCostDraft;
      const items = draft?.items ?? [];
      const potItems = draft?.pots ?? [];
      const materials = items.filter((i: typeof items[number]) => !['LABOR', 'OTHER', 'PACKAGING'].includes(i.group) || i.source === 'AUTO');
      const expenses = items.filter((i: typeof items[number]) => ['LABOR', 'OTHER', 'PACKAGING'].includes(i.group) && i.source === 'MANUAL');
      const potColor = potItems.map((p: typeof potItems[number]) => p.color).filter(Boolean).join(', ') || '-';
      const stockLinks = [
        ...materials.filter((m: typeof materials[number]) => m.stockCard).map((m: typeof materials[number]) => m.stockCard!.name),
        ...potItems.filter((p: typeof potItems[number]) => p.stockCard).map((p: typeof potItems[number]) => p.stockCard!.name),
      ];
      return {
        id: v.id, barcode: v.barcode, productName: v.productName,
        modelCode: v.proposedModelCode || v.currentModelCode || '',
        stockQuantity: v.stockQuantity, trendyolSalePrice: Number(v.trendyolSalePrice ?? 0),
        status: v.status, costStatus: draft?.status ?? 'YOK',
        totalCost: Number(draft?.totalCost ?? 0), salePrice: Number(draft?.salePrice ?? 0),
        potColor, stockLinks: stockLinks.join(' | '),
        materials: materials.map((m: typeof materials[number]) => `${m.name}x${m.quantity}${m.unit}`).join(' | '),
        pots: potItems.map((p: typeof potItems[number]) => `${p.name}${p.color ? ' ' + p.color : ''}x${p.quantity}`).join(' | '),
        expenses: expenses.map((e: typeof expenses[number]) => `${e.name} ${Number(e.manualUnitCost).toFixed(2)}TL`).join(' | '),
      };
    });
  }

  // ── Maliyet tablosundan toplu aktarım ──────────────────────────────────────
  async upsertDraftByBarcode(input: {
    barcode: string;
    totalCost?: number;
    salePrice?: number;
    components?: { name: string; stockCardId?: number | null; quantity: number; unit: string; unitCost: number }[];
  }): Promise<{ ok: boolean; variantId?: number; error?: string }> {
    const variant = await this.prisma.trendyolProductVariant.findFirst({
      where: { barcode: input.barcode },
      select: { id: true },
    });
    if (!variant) return { ok: false, error: 'Ürün bulunamadı: ' + input.barcode };

    let draft = await this.prisma.productCostDraft.findUnique({ where: { variantId: variant.id } });
    if (!draft) {
      draft = await this.prisma.productCostDraft.create({
        data: { variantId: variant.id, salePrice: input.salePrice ?? 0, totalCost: input.totalCost ?? 0 },
      });
    } else {
      await this.prisma.productCostDraft.update({
        where: { id: draft.id },
        data: {
          ...(input.salePrice != null && { salePrice: input.salePrice }),
          ...(input.totalCost != null && { totalCost: input.totalCost }),
        },
      });
    }

    if (input.components?.length) {
      await this.prisma.productCostItem.deleteMany({
        where: { draftId: draft.id, isDefaultExpense: false },
      });
      await this.prisma.productCostItem.createMany({
        data: input.components.map(c => ({
          draftId: draft!.id,
          name: c.name,
          stockCardId: c.stockCardId ?? null,
          quantity: c.quantity,
          unit: c.unit,
          manualUnitCost: c.unitCost,
          group: 'OTHER' as any,
          source: (c.stockCardId ? 'AUTO' : 'MANUAL') as any,
        })),
      });
    }

    return { ok: true, variantId: variant.id };
  }

  async bulkUpsertDraftByBarcode(
    items: { barcode: string; totalCost?: number; salePrice?: number; components?: { name: string; stockCardId?: number | null; quantity: number; unit: string; unitCost: number }[] }[],
  ): Promise<{ sent: number; errors: { barcode: string; error: string }[] }> {
    let sent = 0;
    const errors: { barcode: string; error: string }[] = [];
    for (const item of items) {
      const result = await this.upsertDraftByBarcode(item);
      if (result.ok) sent++;
      else errors.push({ barcode: item.barcode, error: result.error ?? 'Bilinmeyen hata' });
    }
    return { sent, errors };
  }
}
