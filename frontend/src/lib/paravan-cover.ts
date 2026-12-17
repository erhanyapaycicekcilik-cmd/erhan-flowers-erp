// Bambu paravan ilanları için ölçülü kapak görseli (tarayıcıda çizilir, yapay zekâ kullanılmaz → adet/ölçü her zaman doğru).
// Stil: krem zemin, sarı gövdeli yapraklı bambular, dikdörtgen saksı + beyaz çakıl, koyu yeşil ölçü etiketleri, altta özet şerit.

export type CoverSpec = { count: number; height: number; potLength: number; color: string; colorCode?: string; potHeight?: number; potDepth?: number };

const SIZE = 1200;
const BG = '#FBDAC1';
const GREEN = '#1E5631';
const SPRITE_URL = '/kombinasyon-bambu.png';

let spritePromise: Promise<HTMLImageElement> | null = null;
function sprite() {
  if (!spritePromise) {
    spritePromise = new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => { spritePromise = null; reject(new Error('Bambu görseli yüklenemedi')); };
      img.src = SPRITE_URL;
    });
  }
  return spritePromise;
}

export function isDarkPot(spec: CoverSpec) {
  return spec.colorCode === 'S' || /siyah|antrasit|black|koyu|gri/i.test(spec.color || '');
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function badge(ctx: CanvasRenderingContext2D, text: string | string[], cx: number, cy: number, fontSize = 40) {
  const lines = Array.isArray(text) ? text : [text];
  ctx.font = `bold ${fontSize}px Arial, Helvetica, sans-serif`;
  const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + fontSize * 0.9;
  const lh = fontSize * 1.15;
  const h = lines.length * lh + fontSize * 0.55;
  ctx.fillStyle = GREEN;
  roundRect(ctx, cx - w / 2, cy - h / 2, w, h, 14);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach((l, i) => ctx.fillText(l, cx, cy - ((lines.length - 1) * lh) / 2 + i * lh));
}

function arrowHead(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, size = 16) {
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x - size * Math.cos(angle - 0.45), y - size * Math.sin(angle - 0.45));
  ctx.lineTo(x - size * Math.cos(angle + 0.45), y - size * Math.sin(angle + 0.45));
  ctx.closePath();
  ctx.fill();
}

/** Ölçü çizgisi: iki ucunda ok + uç çizgileri */
function dimension(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, ticks = true) {
  ctx.strokeStyle = '#1b1b1b';
  ctx.fillStyle = '#1b1b1b';
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  const a = Math.atan2(y2 - y1, x2 - x1);
  arrowHead(ctx, x2, y2, a);
  arrowHead(ctx, x1, y1, a + Math.PI);
  if (ticks) {
    const nx = -Math.sin(a) * 22, ny = Math.cos(a) * 22;
    ctx.beginPath();
    ctx.moveTo(x1 - nx, y1 - ny); ctx.lineTo(x1 + nx, y1 + ny);
    ctx.moveTo(x2 - nx, y2 - ny); ctx.lineTo(x2 + nx, y2 + ny);
    ctx.stroke();
  }
}

// Basit tohumlu rastgele (aynı ilan her seferinde aynı görünsün)
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

export async function drawParavanCover(spec: CoverSpec): Promise<HTMLCanvasElement> {
  const img = await sprite();
  const canvas = document.createElement('canvas');
  canvas.width = SIZE; canvas.height = SIZE;
  const ctx = canvas.getContext('2d')!;
  const potH = spec.potHeight ?? 18, potD = spec.potDepth ?? 15;
  const dark = isDarkPot(spec);
  const rand = rng(spec.count * 7919 + spec.height * 31 + spec.potLength);

  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, SIZE, SIZE);

  // Ölçek: saksı genişliği ve bambu boyu boyla birlikte büyür (görsel okunur kalsın diye sınırlı)
  const potW = Math.max(500, Math.min(700, 400 + spec.potLength * 2.4));
  const potPx = 150;
  const bambooPx = Math.max(450, Math.min(700, 260 + spec.height * 2.2));
  const cx = 620;
  const potX = cx - potW / 2, potTop = 790, potBottom = potTop + potPx;
  const poleTop = potTop - bambooPx;

  // Bambular (saksı içi boşluk bırakılarak eşit aralık)
  const inner = potW - 50;
  const step = inner / spec.count;
  const poleW = Math.max(60, Math.min(170, step * 1.3));
  const poleH = bambooPx + 14;
  for (let i = 0; i < spec.count; i += 1) {
    const x = potX + 25 + step * (i + 0.5);
    ctx.drawImage(img, x - poleW / 2, poleTop, poleW, poleH);
  }

  // Saksı
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.18)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 10;
  ctx.fillStyle = dark ? '#2c2c2c' : '#f7f5f3';
  ctx.fillRect(potX, potTop, potW, potPx);
  ctx.restore();
  ctx.strokeStyle = dark ? '#1a1a1a' : '#d9d3cf';
  ctx.lineWidth = 2;
  ctx.strokeRect(potX, potTop, potW, potPx);
  if (dark) { // granit benekleri
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    for (let i = 0; i < potW * 1.2; i += 1) ctx.fillRect(potX + rand() * potW, potTop + 8 + rand() * (potPx - 10), 1.6, 1.6);
  } else {
    const g = ctx.createLinearGradient(potX, potTop, potX, potBottom);
    g.addColorStop(0, 'rgba(255,255,255,0.6)'); g.addColorStop(1, 'rgba(0,0,0,0.025)');
    ctx.fillStyle = g; ctx.fillRect(potX, potTop, potW, potPx);
  }
  // Ağız kenarı + beyaz çakıl
  ctx.fillStyle = dark ? '#3a3a3a' : '#ece7e3';
  ctx.fillRect(potX, potTop - 4, potW, 12);
  for (let row = 0; row < 3; row += 1) {
    for (let x = potX + 12; x < potX + potW - 10; x += 13 + rand() * 6) {
      const y = potTop - 6 + row * 6 + rand() * 4;
      const rx = 6 + rand() * 3, ry = 4.5 + rand() * 2;
      ctx.fillStyle = `hsl(30, 20%, ${90 + rand() * 8}%)`;
      ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.12)'; ctx.lineWidth = 1; ctx.stroke();
    }
  }

  // Ölçüler
  const leftX = potX - 70;
  dimension(ctx, leftX, poleTop, leftX, potTop + 8);
  badge(ctx, `${spec.height} cm`, leftX, (poleTop + potTop) / 2, 44);

  const rightX = potX + potW + 50;
  dimension(ctx, rightX, potTop, rightX, potBottom);
  badge(ctx, `${potH} cm`, rightX + 62, (potTop + potBottom) / 2, 36);

  const bottomY = potBottom + 36;
  dimension(ctx, potX, bottomY, potX + potW, bottomY);
  badge(ctx, `${spec.potLength} cm`, cx, bottomY + 52, 42);

  // İç derinlik (sağ üst, saksı ağzına çapraz ok)
  const dX = Math.min(SIZE - 105, potX + potW + 95), dY = potTop - 120;
  ctx.fillStyle = '#1b1b1b'; ctx.strokeStyle = '#1b1b1b'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(dX - 70, dY + 38); ctx.lineTo(potX + potW - 14, potTop - 4); ctx.stroke();
  arrowHead(ctx, potX + potW - 14, potTop - 4, Math.atan2(potTop - 4 - (dY + 38), potX + potW - 14 - (dX - 70)));
  badge(ctx, ['İç Derinlik', `${potD} cm`], dX, dY, 30);

  // Alt şerit
  const colorName = (spec.color || '').trim();
  const banner = `${spec.height} cm Bambu | ${spec.potLength} cm${colorName ? ` ${colorName}` : ''} Saksıda ${spec.count} Adet`;
  let fs = 46;
  ctx.font = `bold ${fs}px Arial, Helvetica, sans-serif`;
  while (ctx.measureText(banner).width > SIZE - 180 && fs > 30) { fs -= 2; ctx.font = `bold ${fs}px Arial, Helvetica, sans-serif`; }
  const bw = ctx.measureText(banner).width + 90;
  ctx.fillStyle = GREEN;
  roundRect(ctx, SIZE / 2 - bw / 2, 1100, bw, 74, 37);
  ctx.fill();
  ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(banner, SIZE / 2, 1138);

  return canvas;
}

export function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Görsel oluşturulamadı'))), 'image/jpeg', 0.92));
}
