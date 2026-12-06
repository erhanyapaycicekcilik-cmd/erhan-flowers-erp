# Önden görünüm: gerçek bambu fotoğrafından gövdeler + saksı ön yüzü (perspektif düzeltilmiş doku)
import sys, random
import numpy as np, cv2
from PIL import Image, ImageDraw, ImageFilter
D = __import__('os').path.dirname(__import__('os').path.abspath(__file__)) + '/'
PX = 13.0  # px/cm (bambu fotoğrafının ölçeği)
BANDS = [1800, 2400, 3000, 3600, 3950]
CENTERS = [
    [355, 532, 757, 934, 1089, 1244, 1407, 1550, 1686, 1846],
    [386, 565, 770, 939, 1076, 1243, 1398, 1542, 1683, 1862],
    [437, 598, 787, 919, 1080, 1258, 1390, 1530, 1681, 1850],
    [454, 645, 792, 908, 1075, 1257, 1398, 1527, 1676, 1852],
    [480, 658, 804, 917, 1067, 1268, 1387, 1523, 1684, 1831],
]

def build_stems():
    im = cv2.imread(D + 'bambu.jpg')
    hsv = cv2.cvtColor(im, cv2.COLOR_BGR2HSV)
    S = hsv[..., 1].astype(int); Hh = hsv[..., 0].astype(int)
    fg = ((S > 55)).astype(np.uint8)
    fg = cv2.morphologyEx(fg, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    H, W = fg.shape
    ys = np.arange(H)
    cx = np.array([np.interp(ys, BANDS, [c[k] for c in CENTERS]) for k in range(10)])
    # gövde şeridi: merkez ±26 px içinde sarı tonlu pikseller
    stemband = np.zeros((10, H, W), bool)
    xs = np.arange(W)
    yellow = (Hh >= 14) & (Hh <= 34) & (S > 55)
    for k in range(10):
        band = (np.abs(xs[None, :] - cx[k][:, None]) <= 30) & yellow
        # satır satır en sol-en sağ sarı piksel arası doldurulur (gövdedeki parlak lekeler boşluk kalmasın)
        rowsum = band.sum(1)
        lft = np.where(rowsum > 0, band.argmax(1), 0)
        rgt = np.where(rowsum > 0, W - 1 - band[:, ::-1].argmax(1), -1)
        fill = (xs[None, :] >= lft[:, None]) & (xs[None, :] <= rgt[:, None]) & (rowsum[:, None] > 0) & ((rgt - lft)[:, None] < 60)
        stemband[k] = band | fill
    anystem = stemband.any(0)
    leaves = (fg.astype(bool) & ~cv2.dilate(anystem.astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool)).astype(np.uint8)
    n, lab, st, cen = cv2.connectedComponentsWithStats(leaves, 8)
    # her yaprak parçası en yakın gövdeye (merkez satırındaki x'e göre)
    owner_comp = np.zeros(n, int)
    for i in range(1, n):
        y = int(min(H - 1, max(0, cen[i][1]))); x = cen[i][0]
        owner_comp[i] = int(np.argmin(np.abs(cx[:, y] - x)))
    owner_comp[0] = -1
    own = owner_comp[lab]
    rgb = cv2.cvtColor(im, cv2.COLOR_BGR2RGB)
    alpha_soft = cv2.GaussianBlur((fg * 255).astype(np.uint8), (3, 3), 0)
    out = []
    for k in range(10):
        lm = ((own == k) & leaves.astype(bool))
        lm = cv2.dilate(lm.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
        a = np.where(lm, alpha_soft, 0).astype(np.uint8)
        a = np.maximum(a, np.where(stemband[k], 255, 0).astype(np.uint8))
        col = np.round(cx[k]).astype(int)
        tops = [y for y in range(1000, 2200) if yellow[y, max(0, col[y] - 8):col[y] + 9].sum() > 8]
        top = tops[0] if tops else 1350
        yy, xx = np.nonzero(a)
        x0, x1, y0 = xx.min(), xx.max() + 1, yy.min()
        spr = Image.fromarray(np.dstack([rgb, a])[y0:, x0:x1])
        out.append({'img': spr, 'cxb': float(cx[k][-1] - x0), 'top': top - y0})
    return out

def pot_texture(color):
    img = cv2.imread(D + ('siyah.png' if color == 'siyah' else 'beyaz.png'))
    if color == 'siyah':
        src = np.float32([(4, 395), (803, 887), (803, 1226), (22, 588)])
    else:
        src = np.float32([(6, 395), (810, 880), (810, 1228), (24, 588)])
    w, h = 1300, 234
    dst = np.float32([(0, 0), (w, 0), (w, h), (0, h)])
    M = cv2.getPerspectiveTransform(src, dst)
    face = cv2.warpPerspective(img, M, (w, h), flags=cv2.INTER_CUBIC)
    face = face[6:-6, 8:-8]
    return cv2.cvtColor(face, cv2.COLOR_BGR2RGB)

_ST = None
def render(color, pot_cm, count, height_cm, out, size=(1200, 1800), seed=5):
    global _ST
    if _ST is None: _ST = build_stems()
    rnd = random.Random(seed + count)
    potW, potH = int(pot_cm * PX), int(18 * PX)
    face = Image.fromarray(pot_texture(color)).resize((potW, potH), Image.LANCZOS)
    rim = int(2.2 * PX)
    visible = height_cm - 12  # saksı içinde kalan kısım
    margin_x = 900
    top_space = int((height_cm + 70) * PX)
    Wc, Hc = potW + 2 * margin_x, top_space + potH + rim + 200
    canvas = Image.new('RGBA', (Wc, Hc), (255, 255, 255, 255))
    d = ImageDraw.Draw(canvas)
    px0 = margin_x; py_face = top_space + rim  # ön yüz üstü
    # üst yüz (ağız): dış kenar + iç koyu
    if color == 'siyah':
        rimc, inner = (52, 52, 52), (18, 18, 18)
    else:
        rimc, inner = (238, 238, 238), (205, 205, 205)
    skew = int(1.2 * PX)
    d.polygon([(px0 + skew, py_face - rim), (px0 + potW - skew, py_face - rim), (px0 + potW, py_face), (px0, py_face)], fill=rimc)
    t = int(0.7 * PX)
    d.polygon([(px0 + skew + t, py_face - rim + t // 2), (px0 + potW - skew - t, py_face - rim + t // 2), (px0 + potW - t, py_face - t // 2), (px0 + t, py_face - t // 2)], fill=inner)
    # bambular
    rows = 2 if count > 12 else 1
    per = [count - count // 2, count // 2] if rows == 2 else [count]
    order = list(range(10)); rnd.shuffle(order)
    j = 0
    inner_l, inner_r = px0 + 3.5 * PX, px0 + potW - 3.5 * PX
    for r in (range(rows - 1, -1, -1)):
        n = per[r]
        sc = 1.0 if r == 0 else 0.97
        base_y = py_face - (rim * (0.35 if r == 0 else 0.7))
        for i in range(n):
            f = (i + (0.5 if r == 1 else 0)) / (n - 1 + (0.5 if rows == 2 else 0)) if n > 1 else 0.5
            x = inner_l + (inner_r - inner_l) * f
            stx = _ST[order[j % 10]]; j += 1
            img = stx['img']
            keep = min(img.size[1], int(stx['top'] + visible * PX))
            img = img.crop((0, 0, img.size[0], keep))
            cxb = stx['cxb']
            if j % 3 == 2:
                img = img.transpose(Image.FLIP_LEFT_RIGHT); cxb = img.size[0] - cxb
            if sc != 1.0:
                img = img.resize((int(img.size[0] * sc), int(img.size[1] * sc)), Image.LANCZOS); cxb *= sc
                arr = np.array(img).astype(float); arr[..., :3] *= 0.9; img = Image.fromarray(arr.clip(0, 255).astype(np.uint8))
            canvas.alpha_composite(img, (int(x - cxb), int(base_y - img.size[1])))
    # ön yüz bambuların önünde
    d = ImageDraw.Draw(canvas)
    d.polygon([(px0, py_face), (px0 + skew, py_face - rim), (px0 + skew + t, py_face - rim + t // 2), (px0 + t, py_face - t // 2)], fill=rimc)
    d.polygon([(px0 + potW, py_face), (px0 + potW - skew, py_face - rim), (px0 + potW - skew - t, py_face - rim + t // 2), (px0 + potW - t, py_face - t // 2)], fill=rimc)
    d.rectangle([px0, py_face - t // 2, px0 + potW, py_face], fill=rimc)
    canvas.paste(face, (px0, py_face))
    if color != 'siyah':
        ImageDraw.Draw(canvas).rectangle([px0, py_face - rim, px0 + potW - 1, py_face + potH - 1], outline=(200, 200, 200), width=3)
        ImageDraw.Draw(canvas).line([(px0, py_face), (px0 + potW, py_face)], fill=(215, 215, 215), width=3)
    # zemin gölgesi
    sh = Image.new('L', (Wc, Hc), 0); ds = ImageDraw.Draw(sh)
    ds.ellipse([px0 - 30, py_face + potH - 18, px0 + potW + 30, py_face + potH + 30], fill=110)
    sh = sh.filter(ImageFilter.GaussianBlur(18))
    shadow = Image.new('RGBA', (Wc, Hc), (0, 0, 0, 0)); shadow.putalpha(sh)
    base = Image.new('RGBA', (Wc, Hc), (255, 255, 255, 255)); base.alpha_composite(shadow); base.alpha_composite(Image.fromarray(np.where(np.array(canvas)[..., :3].sum(-1, keepdims=True) >= 762, 0, 255).astype(np.uint8).repeat(4, -1) * 0 + np.dstack([np.array(canvas)[..., :3], np.where(np.array(canvas)[..., :3].min(-1) >= 254, 0, 255).astype(np.uint8)])))
    a = np.array(base.convert('L'))
    ys, xs = np.nonzero(a < 245)
    box = (max(0, xs.min() - 30), max(0, ys.min() - 30), min(Wc, xs.max() + 30), min(Hc, ys.max() + 30))
    crop = base.crop(box).convert('RGB')
    cw, ch = crop.size; tw, th = size; m = 0.05
    s = min(tw * (1 - 2 * m) / cw, th * (1 - 2 * m) / ch)
    crop = crop.resize((int(cw * s), int(ch * s)), Image.LANCZOS)
    bg = Image.new('RGB', size, 'white')
    bg.paste(crop, ((tw - crop.size[0]) // 2, th - int(th * m) - crop.size[1]))
    bg.save(out, quality=92)

if __name__ == '__main__':
    cases = [('beyaz', 50, 5, 160), ('siyah', 70, 7, 140), ('beyaz', 100, 15, 180), ('siyah', 120, 24, 200)]
    fs = []
    for c, p, n, h in cases:
        f = D + f'paravan-{p}cm-{c}-{n}adet-{h}cm.jpg'; render(c, p, n, h, f); fs.append(f)
    ims = [Image.open(f).resize((600, 900)) for f in fs]
    k = Image.new('RGB', (2400, 900), 'white')
    for i, im in enumerate(ims): k.paste(im, (i * 600, 0))
    k.save(D + 'kontakt2.jpg')
    print('ok')
