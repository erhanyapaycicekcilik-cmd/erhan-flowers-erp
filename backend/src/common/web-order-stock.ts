// Site (web) siparişlerinde stok düşümü.
// Sipariş hazırlanınca (READY / kargoya verildi / teslim edildi) her kalem için:
//   1) Product reçetesi (recipe_items) varsa → reçetedeki stok kartları × adet
//   2) yoksa Trendyol varyantının maliyet reçetesi (product_cost_drafts items + pots)
//   3) o da yoksa ürünün kendi stok kartı (barkod / model kodu eşleşmesi) × adet
// Her satır event_key ile tek sefer düşer (WEB_ORDER_STOCK_OUT:<sipariş>:<kalem>:<kart>), tekrar çağrı güvenlidir.
// Stok eksiye düşebilir (sipariş zaten alınmış; dükkan "force" satışı ile aynı davranış).
// İptalde (CANCELLED) bu siparişin düşümleri geri eklenir (WEB_ORDER_STOCK_BACK:<hareket id>).
import { PrismaService } from '../prisma/prisma.service';

export const WEB_ORDER_STOCK_DEDUCT_STATUSES = ['READY', 'SHIPPED', 'DELIVERED'];
const REFERENCE_TYPE = 'WEB_ORDER';

type Line = { stockCardId: number; quantity: number; name: string };

/** Sitedeki ürün kimliği: pozitif = Product, negatif veya "v123" = Trendyol varyantı */
export function parseWebProductId(raw: string): { productId: number | null; variantId: number | null } {
  const value = String(raw ?? '').trim();
  const id = /^v\d+$/i.test(value) ? -Number(value.slice(1)) : Number(value);
  if (!Number.isInteger(id) || id === 0) return { productId: null, variantId: null };
  return id > 0 ? { productId: id, variantId: null } : { productId: null, variantId: -id };
}

async function resolveLines(prisma: PrismaService, rawProductId: string): Promise<{ lines: Line[]; variantId: number | null }> {
  const { productId, variantId: directVariantId } = parseWebProductId(rawProductId);
  let variantId = directVariantId;
  const codes: string[] = [];

  if (productId) {
    const product = await prisma.product.findUnique({
      where: { id: productId },
      select: {
        barcode: true,
        trendyolBarcode: true,
        modelCode: true,
        recipe: { select: { items: { select: { stockCardId: true, quantity: true, stockCard: { select: { name: true } } } } } },
      },
    });
    if (!product) return { lines: [], variantId: null };
    const recipe = (product.recipe?.items ?? []).filter((i) => i.stockCardId && Number(i.quantity) > 0);
    if (recipe.length) {
      return { lines: recipe.map((i) => ({ stockCardId: i.stockCardId, quantity: Number(i.quantity), name: i.stockCard.name })), variantId: null };
    }
    codes.push(...([product.barcode, product.trendyolBarcode, product.modelCode].filter(Boolean) as string[]));
    if (codes.length) {
      const v = await prisma.trendyolProductVariant.findFirst({
        where: { OR: [{ barcode: { in: codes } }, { currentModelCode: { in: codes } }, { proposedModelCode: { in: codes } }] },
        select: { id: true },
      });
      variantId = v?.id ?? null;
    }
  }

  if (variantId) {
    const variant = await prisma.trendyolProductVariant.findUnique({
      where: { id: variantId },
      select: {
        barcode: true,
        currentModelCode: true,
        proposedModelCode: true,
        productCostDraft: {
          select: {
            items: { select: { stockCardId: true, quantity: true, name: true } },
            pots: { select: { stockCardId: true, quantity: true, name: true } },
          },
        },
      },
    });
    if (variant) {
      const draft = variant.productCostDraft;
      const rows = [...(draft?.items ?? []), ...(draft?.pots ?? [])].filter((r) => r.stockCardId && Number(r.quantity) > 0);
      if (rows.length) {
        return { lines: rows.map((r) => ({ stockCardId: Number(r.stockCardId), quantity: Number(r.quantity), name: r.name })), variantId };
      }
      codes.push(...([variant.barcode, variant.currentModelCode, variant.proposedModelCode].filter(Boolean) as string[]));
    }
  }

  // Reçetesi olmayan hazır ürün: kendi stok kartı
  if (codes.length) {
    const card = await prisma.stockCard.findFirst({
      where: { OR: [{ barcode: { in: codes } }, { sku: { in: codes } }, { oldModelCode: { in: codes } }] },
      select: { id: true, name: true },
    });
    if (card) return { lines: [{ stockCardId: card.id, quantity: 1, name: card.name }], variantId };
  }
  return { lines: [], variantId };
}

/** Siparişin stoğunu düşer. Düşülen stok kartı id'lerini döndürür (pazaryeri stok yayını için). */
export async function deductWebOrderStock(prisma: PrismaService, webOrderId: number, userId: number | null): Promise<number[]> {
  const order = await prisma.webOrder.findUnique({
    where: { id: webOrderId },
    select: { orderNumber: true, status: true, items: { select: { id: true, productId: true, productName: true, quantity: true } } },
  });
  if (!order || order.status === 'CANCELLED') return [];
  const affected = new Set<number>();
  for (const item of order.items) {
    const qty = Number(item.quantity);
    if (!(qty > 0)) continue;
    const { lines, variantId } = await resolveLines(prisma, item.productId);
    for (const line of lines) {
      const eventKey = `WEB_ORDER_STOCK_OUT:${webOrderId}:${item.id}:${line.stockCardId}`;
      const deductQty = line.quantity * qty;
      const done = await prisma.$transaction(async (tx) => {
        if (await tx.stockMovement.findUnique({ where: { eventKey }, select: { id: true } })) return false;
        await tx.$queryRaw`SELECT id FROM stock_cards WHERE id = ${line.stockCardId} FOR UPDATE`;
        const card = await tx.stockCard.findUnique({ where: { id: line.stockCardId }, select: { stockQuantity: true, unit: true } });
        if (!card) return false;
        const previousStock = Number(card.stockQuantity);
        const nextStock = previousStock - deductQty;
        await tx.stockCard.update({ where: { id: line.stockCardId }, data: { stockQuantity: nextStock, lastMovementAt: new Date() } });
        await tx.stockMovement.create({
          data: {
            stockCardId: line.stockCardId,
            variantId,
            type: 'OUT',
            quantity: deductQty,
            unit: card.unit,
            previousStock,
            nextStock,
            reason: 'Web siparişi',
            note: `Web sipariş ${order.orderNumber} - ${item.productName} (${line.name})`,
            referenceType: REFERENCE_TYPE,
            referenceId: String(webOrderId),
            eventKey,
            createdById: userId ?? undefined,
          },
        });
        return true;
      });
      if (done) affected.add(line.stockCardId);
    }
  }
  return [...affected];
}

/** İptal edilen siparişin düşülmüş stoğunu geri ekler. */
export async function restoreWebOrderStock(prisma: PrismaService, webOrderId: number, userId: number | null): Promise<number[]> {
  const movements = await prisma.stockMovement.findMany({
    where: { referenceType: REFERENCE_TYPE, referenceId: String(webOrderId), type: 'OUT', stockCardId: { not: null } },
    select: { id: true, stockCardId: true, quantity: true, unit: true },
  });
  const affected = new Set<number>();
  for (const m of movements) {
    const stockCardId = m.stockCardId;
    if (!stockCardId) continue;
    const eventKey = `WEB_ORDER_STOCK_BACK:${m.id}`;
    const done = await prisma.$transaction(async (tx) => {
      if (await tx.stockMovement.findUnique({ where: { eventKey }, select: { id: true } })) return false;
      await tx.$queryRaw`SELECT id FROM stock_cards WHERE id = ${stockCardId} FOR UPDATE`;
      const card = await tx.stockCard.findUnique({ where: { id: stockCardId }, select: { stockQuantity: true } });
      if (!card) return false;
      const previousStock = Number(card.stockQuantity);
      const qty = Math.abs(Number(m.quantity));
      const nextStock = previousStock + qty;
      await tx.stockCard.update({ where: { id: stockCardId }, data: { stockQuantity: nextStock, lastMovementAt: new Date() } });
      await tx.stockMovement.create({
        data: {
          stockCardId,
          type: 'IN',
          quantity: qty,
          unit: m.unit,
          previousStock,
          nextStock,
          reason: 'Web siparişi iptal',
          referenceType: REFERENCE_TYPE,
          referenceId: String(webOrderId),
          eventKey,
          createdById: userId ?? undefined,
        },
      });
      return true;
    });
    if (done) affected.add(stockCardId);
  }
  return [...affected];
}
