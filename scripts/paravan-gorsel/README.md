# Bambu paravan görselleri

`florayapay/public/paravan/` altındaki 264 görseli üretir (132 kombinasyon × ana görsel + ölçü kartı).

- `bambu.jpg`: gerçek bambu fotoğrafı (10 gövde; `gen3.py` içindeki `BANDS/CENTERS` gövde merkezleri)
- `siyah.png`, `beyaz.png`: 100 cm saksı görselleri (ön yüz perspektifi düzeltilip her boya uyarlanır)
- Çalıştırma: `pip install pillow numpy opencv-python-headless` → `python3 gen4.py ../../florayapay/public/paravan`
- Dosya adı `<saksı><B|S>-<adet>-<boy>.jpg` ve `…-olcu.jpg`; ERP `POST /product-center/matrix/auto-images` bunları model koduna göre ilanlara yazar
