# Bilgi kartı (infografik) stili: şeftali zemin, gerçek bambu + düz saksı, beyaz taşlar, ölçü okları, yeşil etiketler
import sys, random, math
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont
sys.path.insert(0, __import__('os').path.dirname(__import__('os').path.abspath(__file__)))
import gen3
from gen3 import PX, D, pot_texture

FONT = '/usr/share/fonts/opentype/inter/Inter-Bold.otf'
BG = (250, 221, 200)
GREEN = (24, 74, 40)
LINE = (20, 52, 30)

def compose(color, pot_cm, count, height_cm, seed=5):
    """Şeffaf zeminde saksı+bambu; ölçü noktalarını döndürür (px, ölçek PX)."""
    if gen3._ST is None: gen3._ST = gen3.build_stems()
    ST = gen3._ST
    rnd = random.Random(seed + count * 7 + pot_cm)
    potW, potH = int(pot_cm * PX), int(18 * PX)
    face = Image.fromarray(pot_texture(color)).resize((potW, potH), Image.LANCZOS)
    rim = int(2.6 * PX)
    visible = height_cm - 12
    mx = 700
    top_space = int((height_cm + 70) * PX)
    Wc, Hc = potW + 2 * mx, top_space + potH + rim + 60
    cv = Image.new('RGBA', (Wc, Hc), (0, 0, 0, 0))
    px0 = mx; pyf = top_space + rim
    inner = (24, 24, 24, 255) if color == 'siyah' else (190, 190, 190, 255)
    rimc = (50, 50, 50, 255) if color == 'siyah' else (236, 236, 236, 255)
    d = ImageDraw.Draw(cv)
    d.rectangle([px0, pyf - rim, px0 + potW, pyf], fill=inner)
    rows = 2 if count > 12 else 1
    per = [count - count // 2, count // 2] if rows == 2 else [count]
    order = list(range(10)); rnd.shuffle(order)
    margin = 4.0 * PX
    il, ir = px0 + margin, px0 + potW - margin
    xs_front = []
    j = 0
    stem_tops = []
    for r in range(rows - 1, -1, -1):
        n = per[r]
        sc = 1.0 if r == 0 else 0.97
        base_y = pyf - rim * 0.3
        for i in range(n):
            if rows == 2:
                f = (i + (0.5 if r == 1 else 0)) / (n - 1 + 0.5) if n > 1 else 0.5
            else:
                f = i / (n - 1) if n > 1 else 0.5
            x = il + (ir - il) * f
            if r == 0: xs_front.append(x)
            stx = ST[order[j % 10]]; j += 1
            img = stx['img']
            keep = min(img.size[1], int(stx['top'] + visible * PX))
            img = img.crop((0, 0, img.size[0], keep)); cxb = stx['cxb']
            if j % 3 == 2:
                img = img.transpose(Image.FLIP_LEFT_RIGHT); cxb = img.size[0] - cxb
            if sc != 1.0:
                img = img.resize((int(img.size[0] * sc), int(img.size[1] * sc)), Image.LANCZOS); cxb *= sc
                a = np.array(img).astype(float); a[..., :3] *= 0.88; img = Image.fromarray(a.clip(0, 255).astype(np.uint8))
            cv.alpha_composite(img, (int(x - cxb), int(base_y - img.size[1])))
    # beyaz dekor taşları (bambu tabanlarını örter)
    d = ImageDraw.Draw(cv)
    for _ in range(int(potW * 2.2 / PX * 3)):
        r_ = rnd.uniform(0.55, 1.0) * PX
        cx = rnd.uniform(px0 + r_, px0 + potW - r_); cy = rnd.uniform(pyf - rim * 0.95, pyf - r_ * 0.4)
        g = rnd.randint(228, 250)
        d.ellipse([cx - r_, cy - r_ * 0.72, cx + r_, cy + r_ * 0.72], fill=(g - 22, g - 22, g - 24, 255))
        d.ellipse([cx - r_ * 0.92, cy - r_ * 0.72, cx + r_ * 0.8, cy + r_ * 0.5], fill=(g, g, g - 3, 255))
    # ağız kenarı + ön yüz
    d.rectangle([px0, pyf - rim, px0 + int(0.6 * PX), pyf], fill=rimc)
    d.rectangle([px0 + potW - int(0.6 * PX), pyf - rim, px0 + potW, pyf], fill=rimc)
    cv.paste(face, (px0, pyf))
    if color != 'siyah':
        d.rectangle([px0, pyf, px0 + potW - 1, pyf + potH - 1], outline=(205, 205, 205, 255), width=3)
    a = np.array(cv)[..., 3]
    ys, xs = np.nonzero(a > 10)
    geo = {
        'pot': (px0, pyf - rim, px0 + potW, pyf + potH),
        'top': int(ys.min()), 'bambooTop': int(pyf - rim * 0.3 - visible * PX - 0),
        'xs': xs_front, 'bbox': (int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())),
    }
    return cv, geo

def label(d, center, text, font, pad=(26, 14)):
    w = d.textlength(text, font=font); h = font.size
    x0, y0 = center[0] - w / 2 - pad[0], center[1] - h / 2 - pad[1]
    d.rounded_rectangle([x0, y0, x0 + w + 2 * pad[0], y0 + h + 2 * pad[1] + 4], radius=int(h * 0.55), fill=GREEN)
    d.text((center[0], center[1] + 2), text, font=font, fill='white', anchor='mm')

def arrow_v(d, x, y0, y1, w):
    d.line([(x, y0), (x, y1)], fill=LINE, width=w)
    for y, s in ((y0, 1), (y1, -1)):
        d.line([(x - 22, y), (x + 22, y)], fill=LINE, width=w)
        d.polygon([(x, y), (x - 12, y + 24 * s), (x + 12, y + 24 * s)], fill=LINE)

def arrow_h(d, y, x0, x1, w):
    d.line([(x0, y), (x1, y)], fill=LINE, width=w)
    for x, s in ((x0, 1), (x1, -1)):
        d.line([(x, y - 22), (x, y + 22)], fill=LINE, width=w)
        d.polygon([(x, y), (x + 24 * s, y - 12), (x + 24 * s, y + 12)], fill=LINE)

def infographic(color, pot_cm, count, height_cm, out, size=1500, white=False):
    cv, g = compose(color, pot_cm, count, height_cm)
    renk = 'Siyah' if color == 'siyah' else 'Beyaz'
    S = size
    bg = Image.new('RGB', (S, S), (255, 255, 255) if white else BG)
    # yerleşim: sol 17% ölçü, alt 20% başlık
    area = (int(S * 0.17), int(S * 0.04), int(S * 0.85), int(S * 0.70)) if not white else (int(S * 0.06), int(S * 0.05), int(S * 0.94), int(S * 0.95))
    x0b, y0b, x1b, y1b = g['bbox']
    potL, potT, potR, potB = g['pot']
    # ölçeklemede saksı + bambu tepe (yaprak dahil) sığsın
    cw, ch = x1b - x0b, potB - y0b
    sc = min((area[2] - area[0]) / cw, (area[3] - area[1]) / ch)
    img = cv.crop((x0b, y0b, x1b, potB)).resize((int(cw * sc), int(ch * sc)), Image.LANCZOS)
    ox = int((area[0] + area[2]) / 2 - img.size[0] / 2); oy = int(area[3] - img.size[1])
    # zemin gölgesi
    T = lambda x, y: (ox + (x - x0b) * sc, oy + (y - y0b) * sc)
    pl, pt = T(potL, potT); pr, pb = T(potR, potB)
    sh = Image.new('L', (S, S), 0); ImageDraw.Draw(sh).ellipse([pl - 20, pb - 14, pr + 20, pb + 22], fill=120)
    sh = sh.filter(ImageFilter.GaussianBlur(14))
    bg.paste((150, 120, 100) if not white else (170, 170, 170), (0, 0), sh)
    bg.paste(img, (ox, oy), img)
    if white:
        bg.save(out, quality=82, optimize=True, progressive=True); return
    d = ImageDraw.Draw(bg)
    f1 = ImageFont.truetype(FONT, int(S * 0.034)); f2 = ImageFont.truetype(FONT, int(S * 0.028)); f3 = ImageFont.truetype(FONT, int(S * 0.04))
    lw = max(3, S // 300)
    # bambu boyu (sol)
    _, btop = T(0, g['bambooTop']); _, ptop = T(0, potT)
    ax = pl - S * 0.07
    arrow_v(d, ax, btop, ptop, lw)
    label(d, (ax, (btop + ptop) / 2), f'{height_cm} cm', f1)
    # saksı yüksekliği (sağ)
    ax2 = pr + S * 0.045
    arrow_v(d, ax2, pt, pb, lw)
    label(d, (ax2 + S * 0.065, (pt + pb) / 2), '18 cm', f2)
    # saksı boyu (alt)
    ay = pb + S * 0.035
    arrow_h(d, ay, pl, pr, lw)
    label(d, ((pl + pr) / 2 - 0, ay + S * 0.045), f'{pot_cm} cm', f1)
    # aralık (tek sıra)
    xs = g['xs']
    if False:
        a1, _ = T(xs[0], 0); a2, _ = T(xs[1], 0)
        gap = round((xs[1] - xs[0]) / PX)
        yy = pb - S * 0.012
        arrow_h(d, yy, a1, a2, max(2, lw - 1))
        label(d, ((a1 + a2) / 2, pb + S * 0.035 + S * 0.075), f'aralık ~{gap} cm', f2, pad=(16, 10))
    # iç derinlik
    label(d, (ax2 + S * 0.065, pt - S * 0.055), 'Derinlik 15 cm', f2, pad=(18, 12))
    # alt başlık
    title = f'{height_cm} cm Bambu | {pot_cm} cm {renk} Saksıda {count} Adet'
    label(d, (S / 2, S * 0.915), title, f3, pad=(40, 22))
    bg.save(out, quality=82, optimize=True, progressive=True)

def batch(outdir):
    import os
    os.makedirs(outdir, exist_ok=True)
    pots = {50: [5, 10], 70: [5, 7, 10], 100: [10, 15, 20], 120: [12, 18, 24]}
    n = 0
    for pot, counts in pots.items():
        for c in counts:
            for code, color in (('B', 'beyaz'), ('S', 'siyah')):
                for h in (100, 120, 140, 160, 180, 200):
                    base = f'{outdir}/{pot}{code}-{c}-{h}'
                    infographic(color, pot, c, h, base + '.jpg', size=1200, white=True)
                    infographic(color, pot, c, h, base + '-olcu.jpg', size=1200)
                    n += 1
    print('üretildi', n)

if __name__ == '__main__' and len(sys.argv) > 1:
    batch(sys.argv[1]); sys.exit(0)
if __name__ == '__main__':
    cases = [('beyaz', 50, 5, 160), ('siyah', 70, 7, 140), ('beyaz', 100, 15, 180), ('siyah', 120, 24, 200)]
    fs = []
    for c, p, n, h in cases:
        f = D + f'kart-{p}cm-{c}-{n}adet-{h}cm.jpg'; infographic(c, p, n, h, f); fs.append(f)
        infographic(c, p, n, h, D + f'beyaz-{p}cm-{c}-{n}adet-{h}cm.jpg', white=True)
    ims = [Image.open(f).resize((600, 600)) for f in fs]
    k = Image.new('RGB', (1200, 1200), 'white')
    for i, im in enumerate(ims): k.paste(im, ((i % 2) * 600, (i // 2) * 600))
    k.save(D + 'kontakt3.jpg'); print('ok')
