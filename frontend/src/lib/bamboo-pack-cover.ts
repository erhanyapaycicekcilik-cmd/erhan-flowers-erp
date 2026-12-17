// Bambu paket ilanları için ölçülü kapak görseli (tarayıcıda çizilir, yapay zekâ yok → adet/boy her zaman doğru).
// Stil kullanıcının örnek görselleri: her boy için bir kapak, boy oku + bambu başına 5 cm genişlik ölçüsü.

const SIZE = 1200;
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

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// Tema: Erhan = şeftali zemin + yeşil etiket; Flora = açık gri-mavi zemin + pembe etiket (iki mağazanın kapağı aynı olmasın)
export type BambooCoverTheme = 'ERHAN' | 'FLORA';
const THEMES: Record<BambooCoverTheme, { bg: [string, string]; floor: [string, string]; badge: string }> = {
  ERHAN: { bg: ['#F9E3D3', '#F3D2BE'], floor: ['#E7C9A6', '#D9B48C'], badge: GREEN },
  FLORA: { bg: ['#EEF2F5', '#DCE4EA'], floor: ['#CFC6BC', '#B9AEA2'], badge: '#B83268' },
};
let badgeColor = GREEN;

function badge(ctx: CanvasRenderingContext2D, text: string, cx: number, cy: number, fontSize = 44) {
  ctx.font = `bold ${fontSize}px Arial, Helvetica, sans-serif`;
  const w = ctx.measureText(text).width + fontSize * 0.9;
  const h = fontSize * 1.6;
  ctx.fillStyle = badgeColor;
  roundRect(ctx, cx - w / 2, cy - h / 2, w, h, 14);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, cx, cy);
}

/**
 * Paket kapağı (kullanıcının örnek görselleri gibi): şeftali zemin + ahşap zemin şeridi, `pack` adet bambu yan yana,
 * solda boy oku (üstte "<boy> cm" etiketi), altta her bambu için "5 cm" bölmeli genişlik ölçüsü ve toplam etiketi.
 */
export async function drawBambooPackCover(spec: { size: number; pack: number; gapCm?: number; theme?: BambooCoverTheme }): Promise<HTMLCanvasElement> {
  const img = await sprite();
  const theme = THEMES[spec.theme ?? 'ERHAN'];
  badgeColor = theme.badge;
  const gapCm = spec.gapCm ?? 5;
  const canvas = document.createElement('canvas');
  canvas.width = SIZE; canvas.height = SIZE;
  const ctx = canvas.getContext('2d')!;
  const bg = ctx.createLinearGradient(0, 0, 0, 1060);
  bg.addColorStop(0, theme.bg[0]); bg.addColorStop(1, theme.bg[1]);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, SIZE, SIZE);
  // Ahşap zemin
  const floorTop = 1060;
  const fl = ctx.createLinearGradient(0, floorTop, 0, SIZE);
  fl.addColorStop(0, theme.floor[0]); fl.addColorStop(1, theme.floor[1]);
  ctx.fillStyle = fl;
  ctx.fillRect(0, floorTop, SIZE, SIZE - floorTop);

  // Bambu boyu: 200 cm ve üstü tam yükseklik, kısa boylar orantılı ama okunur
  const fullTop = 110;
  const fullH = floorTop - fullTop;
  const ratio = Math.min(1, 0.36 + 0.64 * Math.max(0, spec.size - 50) / 150);
  const poleH = fullH * ratio;
  const top = floorTop - poleH;
  // Her bambu 72 px (≈ 5 cm); 10'lu tüm genişliği kaplar, 5'li ortada daha dar
  const step = 72;
  const center = 605;
  const left = center - (step * spec.pack) / 2, right = center + (step * spec.pack) / 2;
  const poleW = 150;
  for (let i = 0; i < spec.pack; i += 1) {
    const x = left + step * (i + 0.5);
    // Görselin kenarlarındaki soluk şeridi kırp
    const sx = img.width * 0.14, sw = img.width * 0.72;
    ctx.drawImage(img, sx, 0, sw, img.height, x - poleW / 2, top, poleW, poleH);
  }

  // Boy oku (solda)
  const ax = 155;
  ctx.strokeStyle = '#1b1b1b'; ctx.fillStyle = '#1b1b1b'; ctx.lineWidth = 5;
  ctx.beginPath(); ctx.moveTo(ax, top); ctx.lineTo(ax, floorTop); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(ax - 18, top); ctx.lineTo(ax + 18, top); ctx.moveTo(ax - 18, floorTop); ctx.lineTo(ax + 18, floorTop); ctx.stroke();
  badge(ctx, `${spec.size} cm`, ax, Math.max(48, top - 48), 44);

  // Genişlik ölçüsü (altta, her bambu bir bölme)
  const dy = 1082;
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(left, dy); ctx.lineTo(right, dy);
  for (let i = 0; i <= spec.pack; i += 1) {
    const x = left + step * i;
    ctx.moveTo(x, dy - 12); ctx.lineTo(x, dy + 12);
  }
  ctx.stroke();
  const lf = spec.pack > 7 ? 24 : 28;
  ctx.font = `bold ${lf}px Arial, Helvetica, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#1b1b1b';
  for (let i = 0; i < spec.pack; i += 1) ctx.fillText(`${gapCm} cm`, left + step * (i + 0.5), dy + 30);
  badge(ctx, `${spec.pack * gapCm} cm`, center, 1165, 36);
  return canvas;
}

export function bambooCoverBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Görsel oluşturulamadı'))), 'image/jpeg', 0.92));
}
