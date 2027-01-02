// Trendrum / Pazarama / İdefix siparişlerinde durum ve satır okuma (stok düşümü için).
// Bu üç platformun siparişi sadece marketplace_orders'ta tutulur; stok IntegrationsService.applyMarketplaceOrderStock'ta düşer.
type Raw = Record<string, unknown>;

export type MarketplaceStockLine = {
  /** Satır kimliği (platform satır no, yoksa sıra) — stok hareketi anahtarında kullanılır */
  key: string;
  productName: string;
  sku?: string;
  barcode?: string;
  quantity: number;
  /** İptal / iade / tedarik edilemedi: düşülmez, düşüldüyse geri eklenir */
  closed: boolean;
};

const text = (...values: unknown[]): string | undefined => {
  for (const v of values) {
    if (v === undefined || v === null || typeof v === 'object') continue;
    const s = String(v).trim();
    if (s) return s;
  }
  return undefined;
};
const obj = (v: unknown): Raw => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : {});

export function orderLines(order: Raw): Raw[] {
  for (const k of ['items', 'orderLines', 'lines', 'orderItems', 'products']) {
    if (Array.isArray(order[k]) && (order[k] as unknown[]).length) return (order[k] as unknown[]).map(obj);
  }
  return [];
}

/** Ürün satıcıya dönen / hiç çıkmayan durumlar. Teslim edilemedi (undelivered) burada değil: paket henüz dönmemiştir. */
const CLOSED = /cancel|iptal|unsuppl|tedarik edilemedi|returned|refunded|iade edildi|split/i;
export const isClosedStatus = (status: unknown): boolean => CLOSED.test(String(status ?? ''));

/**
 * Pazarama durum kodları (isortagim.pazarama.com → Siparişe ait durum güncelleme):
 * 3 alındı, 12 hazırlanıyor, 5 kargoya verildi, 11 teslim edildi, 14 teslim edilemedi, 13 tedarik edilemedi, 6 iptal, 18 iptal süreci başladı.
 * İade kodları (7 başladı, 8 onaylandı, 9 reddedildi, 10 iade edildi) ikinci kaynaktan; 16/19 mağazada / teslimat noktasında.
 * (Eskiden 5 = iptal, 3 = kargoda sayılıyordu.)
 */
const PAZARAMA_STATUS: Record<string, string> = {
  '1': 'CONFIRMED', '2': 'PREPARING', '3': 'CONFIRMED', '12': 'PREPARING', '18': 'PREPARING',
  '5': 'OUT_FOR_DELIVERY', '16': 'OUT_FOR_DELIVERY', '19': 'OUT_FOR_DELIVERY',
  '11': 'DELIVERED', '7': 'DELIVERED', '9': 'DELIVERED', '14': 'UNDELIVERED',
  '6': 'CANCELLED', '13': 'CANCELLED', '8': 'RETURNED', '10': 'RETURNED',
};
const PROGRESS = ['CONFIRMED', 'PREPARING', 'OUT_FOR_DELIVERY', 'UNDELIVERED', 'DELIVERED'];

/** Siparişin durumu satırlardan okunur (kısmi iptalde açık satırların en gerisi); satırda yoksa sipariş kodu. Bilinmeyen kod → null. */
export function pazaramaStatus(order: Raw): string | null {
  const ofLines = orderLines(order).map((l) => PAZARAMA_STATUS[text(l.orderItemStatus) ?? '']).filter(Boolean);
  if (ofLines.length) {
    const open = ofLines.filter((s) => !isClosedStatus(s));
    if (open.length) return PROGRESS.find((s) => open.includes(s)) ?? null;
    return ofLines.includes('RETURNED') ? 'RETURNED' : 'CANCELLED';
  }
  return PAZARAMA_STATUS[text(order.orderStatus, order.status) ?? ''] ?? null;
}

const TRENDRUM_STATUS: Record<string, string> = {
  new: 'CONFIRMED', open: 'CONFIRMED', approved: 'CONFIRMED', confirmed: 'CONFIRMED', preparing: 'PREPARING',
  shipped: 'OUT_FOR_DELIVERY', delivered: 'DELIVERED', cancelled: 'CANCELLED', canceled: 'CANCELLED', returned: 'RETURNED',
};
export function trendrumStatus(order: Raw): string | null {
  const raw = text(order.status, obj(order.status).name, obj(order.status).code);
  return raw ? TRENDRUM_STATUS[raw.toLowerCase()] ?? raw : null;
}

/** Siparişin satırları: kimlik, stok kodu, barkod, adet, kapalı mı. `orderStatus` = bizim kaydettiğimiz durum. */
export function stockLines(platform: string, order: Raw, orderStatus: string | null): MarketplaceStockLine[] {
  const orderClosed = isClosedStatus(orderStatus);
  const seen = new Set<string>();
  return orderLines(order).map((line, index) => {
    const product = obj(line.product);
    let sku: string | undefined;
    let barcode: string | undefined;
    let lineStatus: string | undefined;
    if (platform === 'PAZARAMA') {
      // Ürün bilgisi satırın içindeki product nesnesinde gelir: code = barkod, stockCode = stok kodu
      barcode = text(line.barcode, product.barcode, product.code, line.productCode);
      sku = text(line.stockCode, product.stockCode, line.sku, product.sku, barcode);
      lineStatus = PAZARAMA_STATUS[text(line.orderItemStatus) ?? ''];
    } else if (platform === 'IDEFIX') {
      barcode = text(line.barcode);
      sku = text(line.merchantSku, line.stockCode, line.sku, line.productSellerCode);
      lineStatus = text(line.itemStatus);
    } else {
      barcode = text(line.barcode, product.barcode);
      sku = text(line.stock_code, line.stockCode, line.sku, product.stock_code, product.stockCode, product.sku, line.modelCode, line.model_code);
      lineStatus = text(line.status);
    }
    let key = (text(line.orderItemId, line.id, line._id, line.lineId) ?? `s${index + 1}`).replace(/[^A-Za-z0-9_-]/g, '');
    if (!key || seen.has(key)) key = `${key}s${index + 1}`;
    seen.add(key);
    const quantity = Number(line.totalQuantity ?? line.quantity ?? line.qty ?? line.count ?? 1);
    return {
      key,
      productName: text(line.productName, line.name, line.title, product.name, product.title) ?? 'Bilinmeyen Ürün',
      sku,
      barcode,
      quantity: Number.isFinite(quantity) && quantity > 0 ? quantity : 0,
      closed: orderClosed || isClosedStatus(lineStatus),
    };
  });
}

/**
 * Geriye dönük düşüm yok: kayıt da sipariş tarihi de başlangıçtan (sistemin devreye girdiği an) sonra olmalı.
 * Sipariş tarihi bazen saatsiz gelir → aynı gün kabul. Tarihi hiç gelmeyen siparişte ilk saatteki toplu geçmiş kaydı sayılmaz.
 */
export function isStockEligible(order: { orderDate: Date | null; createdAt: Date }, start: Date): boolean {
  if (order.createdAt < start) return false;
  const day = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
  if (order.orderDate && !Number.isNaN(order.orderDate.getTime())) return day(order.orderDate) >= day(start);
  return order.createdAt.getTime() >= start.getTime() + 60 * 60 * 1000;
}
