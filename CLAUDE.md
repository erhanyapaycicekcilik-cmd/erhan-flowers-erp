# Erhan Flowers ERP — Claude Bağlam Dosyası

Bu dosya her yeni Claude oturumunda otomatik okunur. Sunucu, deploy ve proje bilgilerini içerir.

## Sunucu Bilgileri

- **Hosting:** Hetzner Cloud (Helsinki DC Park 1)
- **IP:** 77.42.122.169
- **Kullanıcı:** root
- **Proje dizini:** /opt/erp
- **SSH key:** ~/.ssh/github_actions (kullanıcının Windows makinesinde)
- **Hetzner Console:** console.hetzner.cloud → sunucuya tıkla → >_ Console (şifresiz giriş)

## Deploy Komutu

Sunucuda (`/opt/erp` dizininde):

```bash
cd /opt/erp
git pull origin main
docker compose -f docker-compose.prod.yml up -d --build
```

## GitHub Actions Deploy (Otomatik)

PR main'e merge edilince otomatik deploy olur (~3-5 dakika).
Claude her zaman `mcp__github__merge_pull_request` ile merge yapabilir — kullanıcıya GitHub'a gitmesini söyleme.

**Gerekli Secrets** (github.com/erhanyapaycicekcilik-cmd/erhan-flowers-erp/settings/secrets/actions):
- `SSH_HOST` = `77.42.122.169`
- `SSH_PASSWORD` = sunucu root şifresi
- `GH_TOKEN` = GitHub Personal Access Token (repo yetkili)

## Proje Yapısı

```
erhan-flowers-erp/
├── backend/          NestJS API (port 8001)
├── frontend/         Next.js 14 App Router (port 3000) — ERP yönetim paneli
├── florayapay/       Next.js 14 App Router (port 3200) — E-ticaret müşteri sitesi
├── docker-compose.prod.yml   Production deploy
├── docker-compose.yml        Sadece PostgreSQL (local)
├── Caddyfile         Reverse proxy + SSL
└── docs/             Proje dokümanları
```

## Domain & URL'ler

- **ERP Panel:** https://erp.erhanflowers.com (eski: erp.florayapaycicek.com → yönlendiriyor)
- **Backend API:** https://api.erhanflowers.com (eski: api.florayapaycicek.com → yönlendiriyor)
- **E-Ticaret Sitesi (canlı):** https://www.erhanflowers.com (eski: florayapaycicek.com → 301 yönlendiriyor)
- **E-Ticaret Sitesi (lokal geliştirme):** http://localhost:3200

## Florayapay E-Ticaret Sitesi Geliştirme

**Lokal başlatma:**
```powershell
cd "C:\Users\Erhan Flowers\Documents\Codex\2026-06-23\coding-phase-1-erhan-flowers-erp\florayapay"
npm run dev
```
Sonra tarayıcıda: **http://localhost:3200**

**Önemli notlar:**
- `florayapay/` klasörü bağımsız Next.js projesi — ERP backend'e bağlı değil, kendi static/API'si var
- Ürün verileri ERP backend'den değil, florayapay'ın kendi `src/lib/api/catalog.ts`'inden geliyor
- Canlıya almak için: Hetzner konsolunda `docker compose -f docker-compose.prod.yml build florayapay && docker compose -f docker-compose.prod.yml up -d florayapay caddy`
- Container adı: `erhan-flowers-florayapay-prod`

**Bilinen sorunlar (düzeltilecek):**
- Marka adı "Flora Yapay Çiçek" oldu; `public/logo.png` görselinde hâlâ "Erhan Flowers" yazıyor — yeni logo dosyası gerekli

## Container İsimleri

- erhan-flowers-backend-prod
- erhan-flowers-frontend-prod
- erhan-flowers-caddy-prod
- erhan-flowers-postgres-prod

## Platform Entegrasyonları

| Platform | Durum | Notlar |
|---|---|---|
| Trendyol | Aktif | pushPrice: barcode veya modelCode |
| N11 | Aktif | pushPrice: ilan canlı listede stok koduyla bulunur, `price-stock-update` ile fiyat/stok gider; ilan yoksa hata döner |
| Hepsiburada | Aktif | pushPrice: ilan önce HB'nin canlı ilan listesinde bulunur (merchantSku = model kodu, yoksa barkod), fiyat/stok ilanın gerçek `hepsiburadaSku`'suyla gider; ilan yoksa hata döner |
| Amazon (TR) | Kod hazır, API bilgisi bekleniyor | SP-API (`adapters/amazon.adapter.ts`), EU endpoint, pazaryeri `A33AVAJ2PDY3EV`. Bilgiler: MERCHANT_ID=Satıcı ID, API_KEY=LWA Client ID, API_SECRET=LWA Client Secret, TOKEN=Refresh Token. pushPrice/pushProduct = Listings PATCH (SKU = barcode, yoksa modelCode; ilan Amazon'da önceden açılmış olmalı). Siparişler 15dk cron `runAmazonSync` → marketplace_orders + retail_sales |
| Koçtaş (Mirakl) | Kod hazır, API anahtarı bekleniyor | `adapters/koctas.adapter.ts`. API `https://koctas.mirakl.net/api`, başlık `Authorization: <API anahtarı>` (Bearer yok). Bilgiler: API_KEY = Satış Ortağım > Kişisel ayarlar > API anahtarı, SUPPLIER_ID = mağaza (shop) ID, isteğe bağlı. Test A01 `/account`; siparişler OR11 `/orders` → 15dk cron `runKoctasSync` → marketplace_orders (durum = Mirakl `order_state`); fiyat PRI01 `/offers/pricing/imports`, stok STO01 `/offers/stock/imports` (CSV `offer-sku;…`, teklif kodu = barcode ?? modelCode; sadece o alan güncellenir, yeni ilan açmaz). Siparişler Mirakl panelinden **kabul edilmeli** (WAITING_ACCEPTANCE), ERP otomatik kabul etmez |

## Fiyat/Stok Senkronizasyonu

- Ürün kaydedilince → tüm platformlara otomatik yayın (`broadcastPriceStock`)
- Maliyet onaylanınca → tüm platformlara otomatik yayın (`broadcastApprovedCost`)
- Toplu gönderim → `/products/broadcast-all` (ürünler sayfasında buton var)
- Eşleştirme: `barcode` yoksa `modelCode` kullanılır
- Platform bağlantı listesi 5dk TTL cache ile tutulur
- **Site fiyatı = güncel Trendyol fiyatının %25 altı** (`backend/src/common/site-pricing.ts`, `SITE_TRENDYOL_DISCOUNT_PERCENT`). Okuma anında hesaplanır (Trendyol fiyatı her gece 04:00 senkronlanır); Product kaydında dükkan fiyatının altına inmez; WEB- ürünler ERP site fiyatıyla satılır. Sitede sadece Trendyol'da ACTIVE olan ürünler listelenir. Üstü çizili fiyat "Trendyol'da" etiketiyle gösterilir
- **Fiyat koruması** (`backend/src/common/price-guard.ts`, `IntegrationsService.applyPriceGuard`): `pushPrice` / `pushPriceForStore` ile giden fiyat, o mağazanın bilinen platform fiyatının (`trendyol_product_variants` trendyol/n11/hepsiburada_sale_price, `store_code` ile) **%10'dan fazla altındaysa gönderilmez**, mevcut fiyat korunur, stok yine gider; `integration_sync_logs` action `PRICE_GUARD` / `BLOCKED`. Eşik `PRICE_DROP_GUARD_PERCENT` (0 = kapalı). Bilerek indirim: Toplu Zam/İndirim (`allowPriceDrop: true`) veya Katalog Stratejisi yayını (önce ERP fiyatını günceller). Stok kartı güncellemesi artık alış fiyatını (`purchasePrice`) pazaryerine **asla** fiyat olarak göndermez
- Fiyat koruması ve ortak stok `pushPrice`, `pushPriceForStore` **ve `pushProduct`** (Erhan otomatik yayını `broadcastPriceStock` fiyatı pushProduct ile gönderir) için `IntegrationsService.applyListingRules`'ta uygulanır. Kullanıcının elle bastığı yayınlar (`/publishing/send`, Entegrasyon Merkezi toplu gönderim) adapter'ı doğrudan çağırır, kapsam dışı
- **Ortak stok (Erhan + Flora aynı depo)** — `/products/ortak-stok` (OWNER; menü Ürünler → Ortak Stok): `backend/src/common/shared-stock.ts` + `products/shared-stock.service.ts`. Onaylı reçetesi (APPROVED `product_cost_drafts`) olan ilanda adet = reçetedeki **LEAF_TRUNK + POT** kalemleri ve saksı satırlarının (AUTO, stok kartlı) `floor(kart stoğu / miktar)` en küçüğü; sarf/işçilik/paketleme sayılmaz. Güvenlik payı (`buffer`, varsayılan 1): adet ≤ pay ise ilanda 0. Ayar `app_settings.shared_stock_settings` `{mode: OFF|PREVIEW|ON, buffer}` — **varsayılan PREVIEW** (sadece ekranda gösterir, göndermez). ON: her gönderimde adet reçeteden (bilerek 0 gönderilen 0 kalır), 10 dk cron değişen ACTIVE ilanları `variant.stockQuantity`'ye yazıp `broadcastPriceStockPublic` ile kendi mağazasına gönderir. **Toplu kapanma koruması**: bir turda max(20, açık ilanların %25'i)'nden fazla açık ilan 0'a düşecekse hiçbir şey gönderilmez. Son tur `app_settings.shared_stock_last_run`. Uç noktalar `GET|POST /products/shared-stock/settings`, `GET /products/shared-stock/preview?store=&onlyChanged=&q=`, `POST /products/shared-stock/run`
- **15 dakikada bir cron**: `OrderSyncService.syncAllPlatforms()` — tüm platformlarda teslim edilmiş siparişleri otomatik DELIVERED yapar (`markMissingAsDelivered`)

## Katalog Stratejisi (`/katalog-stratejisi`, sadece OWNER)

- Backend: `backend/src/catalog-strategy/` — `GET /catalog-strategy/cleanup/preview?company=ERHAN|FLORA&days=&minSold=`, `POST /catalog-strategy/cleanup/apply` (onay metni `SATISA KAPAT`), `GET /catalog-strategy/bestsellers`, `POST /catalog-strategy/publish`
- Satmayanları kapatma = **silme değil**, stok 0 (Trendyol toplu, N11/HB ERP kaydı olanlar). ERHAN'da kapatılan varyant `PASSIVE` olur; `broadcastPriceStock` ve `broadcastApprovedCost` PASSIVE ürünleri tekrar açmaz
- Satış verisi `marketplace_orders` tablosundan; FLORA siparişleri `external_order_id LIKE 'FLORA\_%'`
- İki mağaza yayını: `PublishingService.sendToStores` (`POST /publishing/send-to-stores`). Varsayılan barkod iki mağazada aynı; FLORA'da model/stok kodu `FL-` ön ekli + %-3 fiyat. FLORA'da contentId/trendyolBarcode gönderilmez (yeni ürün açılır)
- ~~Yeni ürünü iki hesaba birden açma (`TRENDYOL_FLORA`)~~ kaldırıldı → "İki Bağımsız Mağaza" bölümüne bakın
- **Mağaza Vitrini — Trendyol / Hepsiburada / n11** (12.2026, sekme 3): `GET /catalog-strategy/showcase?platform=TRENDYOL|HEPSIBURADA|N11|ALL&company=&days=&limit=&minRating=&minReviews=&theme=&keywords=` — mağazanın ACTIVE + stoklu ilanlarından Çok Satanlar (marketplace_orders), Yüksek Puanlılar (`trendyolRatingAverage` ≥ minRating, ≥ minReviews değerlendirme), En Çok Favorilenenler, tema bölümü (`common/showcase-themes.ts`: YILBASI, SEVGILILER, ANNELER, BAHAR, SALON, ORKIDE veya özel kelimeler). Satışlar seçilen platformdan, puan/favori Trendyol verisi. Üç platformda da mağaza sayfası dekorasyonu için API yok → ekran barkod kopyala / CSV verir, her platformun panelinde elle seçilir
- `IntegrationCenterService.storeCredentials(platform, company)`: ERHAN dışı mağazada .env'e **düşmez**, eksik API bilgisi varsa hata verir (Flora işlemi yanlışlıkla Erhan mağazasına gitmesin)

## İki Bağımsız Mağaza: Erhan Flowers / Flora Yapay Çiçek (11.2026)

- Her ürün tek mağazaya aittir: `products.store_code` + `trendyol_product_variants.store_code` (`ERHAN` varsayılan / `FLORA`), `backend/src/common/store.ts`
- **Flora ürün yükleme ayrı sayfada, aynı ekran:** `/flora/urunler` (menü **Flora** → Flora Ürün Yükleme; Flora Siparişleri = `/orders?magaza=FLORA`). Ürün Merkezi bileşeni `frontend/src/components/product-center/ProductCenterPage.tsx` iki sayfada kullanılır: `/products` = `storeMode="ERHAN"`, `/flora/urunler` = `storeMode="FLORA"`. Stok bileşenleri, reçete, maliyetten fiyat, kurallar birebir aynı; Flora'da Erhan toplu butonları gizli, marka/SEO adı/açıklama/hashtag "Flora Yapay Çiçek" (`currentBrand`; Gemini'ye `brand` gider, `GeminiContentService.enforceBrand` diğer markayı değiştirir). Diğer mağazanın ürünü açılırsa kendi sayfasına yönlenir
- **Flora kodları ayrı:** model kodu kendi serisi `FL-10001…` (`nextFloraModelCode`, Erhan kategori sayacını kullanmaz), yeni barkod 869 + seri no 900000000+ aralığı (`nextEan13Barcode(tx, 'FLORA')`), stok kodu model kodundan. Kayıtlı ürünün mağazası sonradan değişmez
- `/publishing/send`: ürün **kendi mağazasının** hesaplarına gider (`variant.storeCode`). Flora: Trendyol, Hepsiburada, N11, Trendrum (`storeCredentials(…,'FLORA')`, Erhan .env'ine düşmez). Erhan ürününde `TRENDYOL_FLORA` reddedilir (eski "aynı ürünü Flora'ya kopyala" kaldırıldı — hesap kapatma riski). `sendToStores` ve `trendyol-publish` de mağaza dışına göndermez
- Koruma: `IntegrationsService.pushPrice/pushProduct` (Erhan hesapları) Flora ürününü DB'den kontrol edip reddeder (`isFloraPayload`). Flora ürünü kaydı/maliyet onayı → `pushPriceForStore('FLORA')` (sadece fiyat/stok, API bilgisi olmayan platform atlanır)
- Flora ürünleri hariç: `broadcastAll`, görsel yayını, platform Excel'i, toplu zam/indirim (ve haftalık +5 TL), Erhan Trendyol senkronunun PASİF yapması, erhanflowers.com sitesi
- **(Eski, 02.01.2027'de kaldırıldı — sitede artık Flora ürünü yok)** Flora saksısız ağaçları erhanflowers.com'da satılırdı: adında "saksısız" geçen Flora ürünlerine otomatik `catalog_category='Ağaçlar'`, `catalog_sub_category='Saksısız Ağaçlar'` atanır (`ProductCenterService.assignFloraSiteTrees`: açılışta + her Flora kaydında; alt kategorisi dolu olana dokunmaz). Site sorguları `SITE_VISIBLE_STORE_WHERE` (Erhan + Flora/Saksısız Ağaçlar) kullanır; fiyat sitenin normal kuralı (Trendyol fiyatı %25 altı, dükkan fiyatının altına inmez)
- **Google Drive — Flora saksısız fotoğrafları** (`integrations/services/drive-sync.service.ts`, `DriveController`): Drive / **"Flora Saksısız"** / `<model kodu> <ürün adı>` / fotoğraflar. Kapsam: `store_code=FLORA` + `catalog_sub_category='Saksısız Ağaçlar'` + `drive_folder_id` boş; 10 dk cron + `POST /integrations/drive/sync` (OWNER), `GET /integrations/drive/status`. Bağlantı `/integrations/gmail/auth?purpose=drive` (Gmail ile aynı OAuth uygulaması/dönüş adresi, `state=drive`, kapsam `drive.file`) → `/flora/urunler?drive=connected`. Token `app_settings.DRIVE_TOKENS`, ana klasör `DRIVE_FLORA_ROOT_FOLDER`. Flora Ürün Merkezi şeridinde durum + "Google Drive'ı bağla" / "Drive'a şimdi yükle". Dış Drive otomasyonu (`GET /products/drive-sync-pending`) artık sadece ERHAN ürünlerini verir
- **Siparişler** (`/orders`) mağaza sekmesi "Flora Yapay Çiçek": Flora'nın tüm pazaryeri siparişleri tek listede (`/integrations/marketplace-orders?company=FLORA`, `external_order_id LIKE 'FLORA\_%'`), kanal filtreleri Flora (Trendyol/Hepsiburada/N11/Trendrum). Flora HB ve Trendrum siparişleri 15 dk cron'da `runFloraHepsiburadaSync` / `runFloraTrendrumSync`; Flora siparişi sadece Flora ürününün stoğunu düşer. Erhan'ın `markMissingAsDelivered`'ı `FLORA_` siparişlere dokunmaz
- **Erhan çok satanları → Flora saksısız** (`/flora/saksisiz-kopya`, OWNER; menü Flora): `GET /product-center/flora-potless/preview?days=&limit=`, `POST /product-center/flora-potless/create` (`{items:[{sourceVariantId,name?,price?}]}`). Her kaynak için bağımsız yeni Flora ürünü (FL- kod, Flora barkodu, ad `potlessName` → "… Saksısız", `common/potless.ts`). Reçete = kaynak − POT grubu − saksı satırları, TASLAK; fiyat `priceFromRecipe` (maliyet×1,45×1,2 + kargo, ×1,35, …9). **Fotoğraf kopyalanmaz** (saksısız çekim eklenir). Eşleme `app_settings.flora_potless_map` (kaynak variantId → Flora variantId, ikinci kez açılmaz). Ad "saksısız" içerdiği için sitede Saksısız Ağaçlar'a da düşer
- Flora API bilgileri: Entegrasyon Merkezi → Florayapaycicek sekmesi (Trendyol: SUPPLIER_ID+API_KEY+API_SECRET, HB: MERCHANT_ID+şifre, N11: API_KEY+API_SECRET, Trendrum: API_KEY+API_SECRET)

## Flora Mağazası Kapanışı (`/flora/kapat`, OWNER; menü Flora) (31.12.2026)

- **Karar (31.12.2026): Flora Yapay Çiçek ticari faaliyeti bitiyor, sadece Erhan Flowers devam eder.** Yeni Flora özelliği/ürünü önerme. florayapaycicek.com → erhanflowers.com yönlendirmesi kalır
- Backend `publishing/flora-closure.*` + `common/flora-closure.ts`: `GET /flora-closure/status`, `POST …/check` (sadece okur), `…/close`, `…/reopen`, `…/site/remove`, `…/site/restore`. Kapatma = Trendyol, HB, n11, Trendrum'daki **canlı ilan listesindeki** stoklu ilanların stoğu 0 (silme yok), liste yeniden okunarak doğrulanır; eski stoklar `app_settings.flora_closure.snapshot`
- `flora_closure.closed=true` iken: `pushPriceForStore('FLORA')` atlar, `/publishing/send`, yeni Flora ürünü, saksısız kopya, Flora bambu serisi, Flora eşitleme reddedilir; her sabah 06:10 açık kalan/yeni onaylanan ilan tekrar kapatılır. Sipariş/iade/fatura/hakediş senkronları **sürer**
- Site ayrı adım: Flora varyant + ürün kartları PASSIVE. 41 fotoğrafsız Flora bambu paketi (FL-BMB) kullanıcı isteğiyle siteden kaldırıldı (açılışta bir kez, PASSIVE, kayıtlar `app_settings.flora_bamboo_site_removed_v1`); kullanıcı görselli hallerini **Erhan Flowers** olarak yükleyecek. 02.01.2027'den beri **sitede hiç Flora ürünü yok**: `SITE_VISIBLE_STORE_WHERE` sadece ERHAN; liste, arama, ürün sayfası (doğrudan bağlantı) ve sipariş aynı kuralı kullanır (pasif ürünün sayfası eskiden doğrudan bağlantıyla açılıyordu)

## Siparişler Menüsü (tek giriş + sekmeler)

- Menüde Satış → **Siparişler** (`/orders`); sipariş sayfalarının üstünde `components/OrdersTabs.tsx` sekmeleri: Pazaryeri (`/orders`) · **Web & Telefon** (`/web-siparisler`: web_orders + telefon/WhatsApp/Instagram/dükkan retail_sales; tezgâhta COMPLETED dükkan satışları hariç; durumlar web durumlarına eşlenir, retail için `POST /sales/:id/status`) · **Çıktı Merkezi (A5)** (`/sabah-ciktisi`, tek çıktı yeri) · Telefon Siparişi Gir (`/adres-ciktisi`) · İadeler · EFT · Fotoğraf Arşivi. Personel ekranı (`/staff/orders`) ayrı
- Ödeme bekleyen (PENDING) web siparişleri personel ekranına / Çıktı Merkezi'ne düşmez
- **Stok düşümü — telefon/WhatsApp/dükkan ve web siparişleri** (12.2026): sipariş **hazırlanınca** düşer (READY: fotoğraf yüklenince veya durum READY / yola çıktı / teslim). Telefon (`retail_sales`): `SalesService.deductSaleStockOnReady` — maliyet reçetesi olan üründe reçetedeki kartlar, yoksa kalemin stok kartı; `SALE_STOCK_OUT:` / `SALE_RECIPE_STOCK_OUT:` anahtarlarıyla bir kez, sonra "Tamamla" tekrar düşmez; pazaryeri kanalları hariç. Web (`web_orders`): `common/web-order-stock.ts` — Product reçetesi → varyant maliyet reçetesi → kendi stok kartı; `WEB_ORDER_STOCK_OUT:` bir kez, iptalde geri eklenir. Stok eksiye düşebilir. Telefon Siparişi Gir'de ürün aramadan seçilmeli (elle yazılan serbest ürün stok düşmez); "Satış kaydet + fatura" butonu serbest ürün kaydeder
- **Hepsiburada paketlenmiş siparişler** (11.2026): HB `/openorders` etiketi yazdırılan (paketlenen) siparişi listeden çıkarır; sistem bunu "kargoya verildi" sanıp personel ekranından düşürüyordu. `fetchHbPackagedIds` (`adapters/hepsiburada.adapter.ts`, `GET /packages/merchantid/{id}`) paketlenmiş ama kargoya verilmemişleri getirir: ekran senkronu (`HepsiburadaAdapter.packagedIds` → `autoShipped` hariç tutar, yanlışlıkla OUT_FOR_DELIVERY olanı PREPARING'e geri alır) ve 15 dk temizlik (Erhan + Flora `markMissingAsDelivered`) bunları açık sayar; paket listesi alınamazsa o tur "listede yok" kararı verilmez
- **İadeler** (`/iade-takip`, menü Satış → İadeler (tüm platformlar), `backend/src/returns/`): `GET /returns?q=` (ekran açılınca `POST /returns/sync?auto=1` arka planda çeker, son 5 dk'da çekildiyse atlar; q yoksa: Trendyol Erhan/Flora + Hepsiburada Erhan/Flora iade talepleri **Talep Oluşturuldu / Bize Ulaştı** (claims servisi, 30 dk cron) + talepsiz `return_status=WAITING` + **İade Durumunda**: talebi olmayanlar (N11/Trendrum/Pazarama/İdefix'te iade servisi yok + Trendyol/HB teslim edilemeyip dönenler) → `marketplace_orders.status` ~ return/iade/claim/undeliver/refund, `claim_id` ve `return_status` boş, son 45 gün güncellenen / 90 gün içi sipariş; eski açıklama: q varsa tüm marketplace_orders'ta sipariş/paket no, müşteri, kargo kodu, barkod, stok kodu, ürün adı araması), `PATCH /returns/:id/return-status` (WAITING / REJECT_REQUESTED / REJECTED / ACCEPTED / CLOSED / null), `POST /returns/:id/videos` (video/fotoğraf, 500MB; ilk videoda süreç WAITING), `GET /returns/videos/:file/stream?token=&download=1` (indirme adı `iade-<platform>-<siparişNo>-<id>`). Telefonda "Kamerayla Video Çek" (`capture=environment`). **Gönderim kanıtı + ürün görseli** (12.2026): iade kaydında ad/görsel/fiyat eksikse (HB talebi "Hepsiburada ürünü" ₺0) `ReturnsService.fillFromSales` aynı siparişin asıl pazaryeri kaydından, yoksa ERP satışından (`retail_sales.platform_order_number|external_order_id`, kalem görseli `external_image_url` → stok kartı → varyant) doldurur. `GET /returns/preparation-proof?orderId=|q=` personel ekranında hazırlanırken çekilen `retail_sale_proof_photos` (foto/video) — iade detayında otomatik + arama kutusu. **Platform bazlı iade ekranı** (12.2026): "Tümü" yok; her platform kendi sekme sırasıyla — Trendyol: Tüm İadeler · Talep Oluşturulan · Aksiyon Bekleyen · Onaylanan · Reddedilen · İhtilaflı · Analiz · Askıda (8 Trendyol durumu çekilir, son 90 gün, `TRENDYOL_TAB_LABELS`, ham talep `marketplace_orders.claim_payload`) + Kargo İtirazı + İade Durumunda. **Trendyol red/onay ERP'den**: `GET /returns/:id/claim-issue-reasons`, `POST /returns/:id/reject` (`{reasonId, description≤500, videoIds, includeReport}` → `TrendyolAdapter.createClaimIssue`, sadece WaitingInAction kalemleri, dosyalar form-data `files`), `POST /returns/:id/approve` (`approveClaimItems`). Diğer platformlarda panel linki + video indir + "gönderildi" işareti. **Kargo hasar tutanağı**: `POST /returns/:id/damage-report` (`{type: KIRIK|HASARLI|EKSIK|YANLIS|BOS|KOLI, cargoCompany, description, receivedAt, videoIds}`) → pdfkit A4 PDF (`returns/damage-report.ts`, DejaVu font — Dockerfile `fonts-dejavu-core`, logo `backend/templates/logo-erhan-flowers.png`, videodan ffmpeg ile kare) `uploads/return-reports/`, `marketplace_orders.damage_report` jsonb; `GET /returns/reports/:file`, oturumsuz `GET /public/return-reports/:token`. **WhatsApp**: `returns/return-whatsapp.ts`, ayar `app_settings.return_whatsapp_settings` (`GET|POST /returns/whatsapp-settings`, personel dahil tüm girişli kullanıcılar, anahtarlar maskeli; numara varsayılan 905385245453, otomatik gönder): META (Cloud API, PDF media + belge mesajı; 24 saat dışı onaylı şablon: başlık Belge + gövde {{1}}) veya CALLMEBOT (PDF bağlantısı metin). `POST /returns/:id/damage-report/whatsapp` tekrar gönderir; ayarsız yol `GET /returns/:id/damage-report/whatsapp-link` → wa.me (numara + PDF linki), ekranda "WhatsApp'ta Aç". Kargo firması boşsa satış kaydının `cargo_provider`'ı. **Videolar + e-posta**: tutanak `videoIds` saklar; oturumsuz medya `GET /public/return-reports/:token/media/:videoId` (WhatsApp metnine video bağlantıları eklenir, META'da ≤16 MB video ayrıca medya olarak gider). `POST /returns/:id/damage-report/email` → `MailService.sendWithAttachments` (SMTP_*, PDF + ~20 MB'a kadar video ek, fazlası bağlantı; alıcı ayardaki `emails`, boşsa NOTIFY_EMAIL). Tutanak oluşunca `emailAuto` (varsayılan açık) e-posta + WhatsApp yöntemi seçiliyse WhatsApp kendiliğinden gider. Ekranda "📤 Paylaş (PDF + videolar)": dosyalar indirilir → `navigator.share({files})` telefonun paylaş menüsü (bilgisayarda dosyaları indirir). **Hepsiburada tüm talep durumları** (12.2026): 8 HB durumu çekilir (`HB_CLAIM_STATUSES`) ve HB panel sekmesi adıyla `claim_status`'a yazılır: NewRequest → Ürün bekleniyor, AwaitingAction/AwaitingPreApproval → Yanıtlanacak, InDispute → Hepsiburada bekleniyor, Accepted/Rejected/Refunded/Cancelled → `Sonuçlandı · <sonuç>` (son 90 gün). Ekranda Hepsiburada sekmesinde bu 4 bölüm + İade Durumunda; HB'nin Gönderime hazır / Kargoda / Servis sürecinde sekmelerinin API durumu yok. Platform panel linkleri: partner.trendyol.com, merchant.hepsiburada.com, so.n11.com

## Eksikler / İstek Listesi (`/eksikler`, tüm roller) (01.2027)

- Personel eksik malzemeyi yazar (her satır ayrı istek, "Acil" işareti); sistem sahibi durum verir: NEW → ORDERED (sipariş verildi) → DONE (alındı) / REJECTED (gerek yok), cevap notu yazar. Stok kartına/stoğa dokunmaz
- Backend `backend/src/supply-requests/`, tablo `supply_requests`: `GET /supply-requests` (`{open, closed}`), `GET …/summary`, `POST` (`{text, urgent}`), `PATCH /:id` (`{status?, ownerNote?}`, OWNER), `DELETE /:id` (OWNER hepsini; diğerleri sadece kendi NEW isteğini)
- OWNER için tüm sayfalarda üst şerit (`SupplyRequestBanner`, NEW sayısı); personelin telefon alt menüsünde "Eksikler" sekmesi

## Sürat Kargo (`/kargo`, OWNER/MANAGER; Siparişler sekmesi "🚚 Sürat Kargo") (12.2026)

- Kendi siparişlerimiz (telefon/WhatsApp/dükkan `retail_sales` + web `web_orders`) için. Backend `backend/src/cargo/` (`surat-kargo.ts` istemci, `cargo.service.ts`), tablo `cargo_shipments` (provider, source_type RETAIL_SALE|WEB_ORDER, source_id, order_code, status SENT/IN_TRANSIT/DELIVERED/RETURNING/RETURNED/CANCELLED/ERROR, tracking_number/url)
- Sürat REST API (doküman: Sürat'ın "REST API ve SOAP API" paketi): `POST https://api01.suratkargo.com.tr/api/GonderiyiKargoyaGonder` (JSON `{KullaniciAdi,Sifre,Gonderi}`, cevap "Tamam" ya da hata metni), takip `POST /api/KargoTakipHareketDetayi?CariKodu=&Sifre=&WebSiparisKodu=` (`KargonunDurumuSayi`: 1–5,8 yolda · 6–7 teslim · 9–16 iade, 12 iade teslim). Test ortamı api02
- **Sürat tüm gönderileri listeleyen servis vermez** → sadece ERP'den açılan gönderiler takip edilir. Takip anahtarı = bizim `OzelKargoTakipNo` (`<önek>-S-<satış no>` / `<önek>-W-<web sipariş no>`, varsayılan önek EF). Cari kodu başka firmalarla ortak olduğu için bu sayede sadece kendi gönderilerimizi görürüz
- Ayar `app_settings.surat_kargo_settings` (`GET|POST /cargo/surat/settings`, kayıt OWNER; şifreler maskeli): kullanıcı adı = cari kodu, gönderim şifresi, sorgulama (web servis) şifresi (boşsa gönderim şifresi), ortam, varsayılan desi/kg/tür, alıcıya SMS, otomatik durum. **Sanal Şube'de şifre değiştirilmez** (kodu paylaşan firmaların bağlantısı bozulur). `POST /cargo/surat/test`
- Web & Telefon siparişi detayında "🚚 Sürat'a Gönder" (`POST /cargo/surat/shipments` `{sourceType,sourceId,desi,kg,pieces,cargoType, name?,phone?,address?,city?,district?, force?}`; il/ilçe/10 haneli cep zorunlu). `GET /cargo/shipments/by-keys?keys=retail-1,web-2`, `GET /cargo/shipments`, `POST /cargo/surat/track` (`{id?}`), `POST /cargo/shipments/:id/cancel` (sadece takip no yokken, ERP içi)
- Cron `7,22,37,52 * * * *` son 45 günün açık gönderilerini sorgular: takip no gelince retail `OUT_FOR_DELIVERY` (+ `cargo_provider='Sürat Kargo'`, `cargo_tracking_number`), web `SHIPPED`; teslimde `DELIVERED` (SalesService/WebOrdersService.updateStatus → stok kuralları aynen). İade sadece gönderi kaydında görünür, siparişi değiştirmez

## Günlük Ciro (`/reports/ciro`, OWNER/MANAGER)

- `GET /dashboard/revenue?from=&to=` (`DashboardService.revenueLedger`, en fazla 400 gün): gün × kanal ciro, Türkiye saatiyle gün. Kaynaklar çakışmaz: pazaryerleri `marketplace_orders` (status ~ cancel/iptal/return/iade/undeliver/reject/refund hariç; `FLORA_` önekli → `<PLATFORM>_FLORA`), dükkan/telefon/WhatsApp/Instagram `retail_sales` elle girilenler (STORE/PHONE/WHATSAPP/INSTAGRAM/OTHER, sync NULL/MANUAL, CANCELLED/DRAFT hariç), web `web_orders` ödenmiş/onaylı. Tutar = sipariş tutarı (KDV dahil, komisyon/kargo düşülmez). Ekranda hazır aralıklar, kanal dağılımı, gün tablosu, CSV
- **Platformdan canlı** (varsayılan, `source=platform`; `source=erp` sadece ERP): Trendyol + n11 (Erhan ve Flora) siparişleri `IntegrationsService.platformRevenue` ile doğrudan API'den (`TrendyolAdapter.fetchOrdersBetween` 14 günlük parçalar, `HttpMarketplaceOrderAdapter.fetchOrdersBetween` 7 günlük); iptal/iade hariç. Başarılı kanalın ERP satırları platform rakamıyla değiştirilir, hata veren kanal ERP'de kalır (`platformErrors`). Flora `storeAdapter` (Erhan bilgisine düşmez). 10 dk önbellek (`refresh=1` yeniler); en fazla 93 gün / son 6 ay. Hepsiburada ve diğerleri ERP kaydından (tarih aralıklı API yok)
- Not: eski `/reports/gunluk` (dailyReport) retail_sales'in tümünü saydığı için pazaryeri siparişlerini iki kez sayabilir

## Hakedişler (`/reports/hakedis`, OWNER/MANAGER)

- `GET /dashboard/settlements?from=&to=&refresh=1` (en fazla 93 gün, 10 dk önbellek) → `IntegrationsService.platformSettlements`: Trendyol Erhan + Flora (`storeAdapter`) cari hesap ekstresi — `TrendyolAdapter.fetchFinance('settlements'|'otherfinancials', type)` (`${API_URL}/finance/che/sellers/{id}/…`, 15 günlük parçalar). Tipler: Sale (zorunlu), Return, Discount(Cancel), Coupon(Cancel), Provision±; otherfinancials PaymentOrder (yatan ödemeler) + DeductionInvoices (kesinti faturaları)
- Özet `integrations/settlements.ts` `summarizeSettlements` (tutarlar mutlak, yön işlem tipinden): satış, iade, indirim, komisyon, satıcı hakedişi, kesintiler, net, yatan ödemeler, vadesi gelecek (paymentDate ≥ bugün, paymentOrderId yok)
- Hepsiburada / n11 hakediş servisi resmi dokümanda doğrulanamadı → ekranda panel linki; diğer pazaryerleri API aktif olunca

## Boy Serisi (`/products/boy-serisi`, sadece OWNER)

- Bir ürünü farklı boylarda **ayrı ürün / ayrı ilan** olarak kopyalar: `POST /product-center/size-series/preview` ve `POST /product-center/size-series` (`{modelCode,startCm,endCm,stepCm,priceStep,nameFrom,nameTo}`)
- Kaynak adındaki boy (`150 Cm`) → yeni boy; model kodu `<kaynak>-<boy>`, yeni EAN-13 barkod; görsel/açıklama/kategori/stok kopyalanır; fiyat her adımda ±priceStep. `trendyolProductUrl` ve `trendyolBarcode` kopyalanmaz (kaynak ilan ezilmesin). Var olan model kodu tekrar oluşturulmaz
- Sayfa oluşturduktan sonra `/publishing/send` ile Trendyol (Erhan+Flora), N11, HB'ye gönderir
- (12.2026) Boy listesi `sizes: "100,120,…"` (aralık yerine), boy başına `costs: {boy: maliyet}` / `prices: {boy: fiyat}`. Maliyet girilen boyda reçete = tek MANUAL kalem ("Elle girilen maliyet"), fiyat `priceFromRecipe`; girilmeyende kaynak reçete (kalemler + saksılar) TASLAK kopyalanır. Adında boy yoksa (paravan vb.) boy ada eklenir (" 180 Cm"), fiyat farkı ilk boydan. Flora ürünü Flora'da açılır (Flora barkodu)

## Kombinasyon İlan / Bambu Paravan (`/products/kombinasyon`, OWNER)

- `POST /product-center/matrix/preview|create`: saksı boyu × bambu adedi (boya göre liste) × saksı rengi × bambu boyu → her biri ayrı ürün/ilan (model kodu `<şablon>-<saksı><renkKodu>-<adet>-<boy>`, ör. `…-50B-5-100`; yeni barkod, şablonun mağazası). Görsel/açıklama/kategori şablondan; kategori ekrandan seçilebilir (platform ID'leri kategori kaydından)
- Reçete (TASLAK) otomatik: bambu kartı (LEAF_TRUNK) × adet + saksı kartı (POT kalemi) + şablon reçetenin sarf/işçilik/paketleme kalemleri; fiyat `priceFromRecipe`, elle değiştirilebilir. Stok = min(bambu stoğu / adet, saksı stoğu). Var olan model kodu tekrar açılmaz. Kart eşlemesi tarayıcıda saklanır
- **Sabit maliyet listesi** (varsayılan açık, `fixed: {potCosts:{boy:TL}, bambooCosts:{boy:TL}, overhead, defaultStock}`): maliyet = bambu adet fiyatı × adet + saksı maliyeti + genel gider (şablon sarf kalemleri yerine). Reçeteye MANUAL kalemler yazılır (kart fiyatı değişse de maliyet sabit; kart seçildiyse stok için bağlı kalır). Ekranda bambu = ilk boy fiyatı + her 20 cm için artış (boy başına elle değişir). Kart seçilmezse stok = `defaultStock`
- **Bambu yaprağı** (12.2026): her bambu = 1 gövde + boya göre yaprak (`defaultLeavesPerBamboo`: 100 cm = 12, her 20 cm +2 → 120 = 14, 140 = 16 …; ekranda boy başına değişir, `leaves: {boy: adet}`). Yaprak fiyatı sabit listede `fixed.leafCost` (TL/yaprak) veya yaprak stok kartı `leafCardId` (stok da yaprağa göre sınırlanır). Maliyet = (gövde + yaprak×fiyat)×adet + saksı + gider; reçetede ayrı "Bambu yaprağı" kalemi (LEAF_TRUNK, miktar = yaprak×adet). Yaprak fiyatı/kartı yoksa satır uyarı verir. **Açılmış ilanlar**: `POST /product-center/matrix/update-costs` (aynı gövde + `keepPrice`) reçeteyi (TASLAK), Product `costPrice`'ı ve istenirse fiyatları yeniden yazar, pazaryerine göndermez; ekranda "Açılmış ilanların maliyetini güncelle"
- **Site kategorisi** (12.2026): açılan ilanın ERP ürün kartına da `catalogCategory/SubCategory` yazılır (şablondan; şablonda yoksa Erhan'da `Bambu`; sitedeki gerçek kategori adı "Bambu", alt: MDF Separatör / Plastik Separatör / Tekli Bambu). Eskiden sadece varyanta yazılıyordu → beyaz seperatörler Trendyol'da satışta ama sitede kategoride yoktu. `ProductCenterService.assignMatrixSiteCategory` açılışta eksikleri doldurur; ayrıca tek seferlik (`app_settings.matrix_site_reactivate_v1`) Trendyol'da ACTIVE olup ERP ürün kartı pasif kalan kombinasyon seperatörlerinin (24 adet YC-1149-…) kartını aktif yapar (site, Product status ACTIVE ister)
- **Görseller** (ilanlar açıldıktan sonra ekranda "Görseller" bölümü): gruplama Saksı+adet (varsayılan) / +renk / her ilan. Dosyalar grubun ilk ilanına `/production-costs/variants/:id/image` ile yüklenir, sonra `POST /product-center/matrix/images` `{variantIds, images}` gruptaki tüm ilanların `variant.images` + `product.imageUrls`'ünü bu liste yapar (sadece `importSource=MATRIX`; listede olmayan 'Trendyol Varyasyon Görselleri' medya kayıtları silinir, çünkü yayın üçünü birleştirir). Liste boşalırsa şablon görseline döner
- **Ölçülü kapak görseli** (12.2026): ilanlar açılınca ekranda "Ölçülü kapak görseli (ilk görsel)" bölümü → tarayıcıda canvas ile çizilir (`frontend/src/lib/paravan-cover.ts`, bambu çubuğu `frontend/public/kombinasyon-bambu.png`): krem zemin, ilanın bambu adedi kadar bambu, saksı boyu/rengi, ölçü okları (bambu boyu, saksı uzunluğu, 18 cm yükseklik, iç derinlik 15 cm) + alt şerit "<boy> cm Bambu | <saksı> cm <renk> Saksıda <adet> Adet". Yapay zekâ yok → adet/ölçü her zaman doğru. Her ilana ayrı yüklenir (`/production-costs/variants/:id/image`) ve `matrix/images` ile ilk sıraya konur; kapak yolları tarayıcıda `localStorage['kombinasyon-olculu-kapak']`, "Görseller" grup yüklemesi kapağı ilk sırada korur. Kapak yapılınca **şablonun referans görselleri listeden çıkar** (hepsine aynı görsel gitmesin); "Pazaryerlerine gönder" kapağı olmayan/referans görselli ilan varsa önce onlara kapak yapar (`makeCovers`, `rowsNeedingCover`)
- **Yapay zekâ ile paravan görseli** (12.2026): ekranda "Yapay zekâ ile görsel" bölümü → `POST /product-center/matrix/ai-image` `{variantId, note?}` arka planda üretir (Cloudflare 100 sn sınırı), `GET /product-center/matrix/ai-image/status?ids=` yoklanır. Referans = kullanıcının gerçek fotoğrafları `backend/templates/paravan/` (referans-1/2, yakin-cekim, beyaz-saksi); prompt model kodu sonundaki `-<saksı><B|S>-<adet>-<boy>`'dan (bambu adedi, boy, saksı boyu/rengi). OpenAI tanımlıysa o, yoksa Gemini (`GEMINI_API_KEY`). Sonuç `uploads/trendyol-variants/ai-paravan-<id>-<ts>.png`; ilana **otomatik yazılmaz**, "Onayla" → `matrix/images`. İş durumu bellekte (backend yeniden başlarsa kaybolur). **Stil** (12.2026, `style`): NATURAL (varsayılan ekranda) = gerçek mekân uygulama fotoğrafları referans (`dogal-mekan-vitrin/ofis.jpg` + yakın çekim + saksı rengi), vitrin/ofis camı önünde; STUDIO = düz açık zemin (`referans-1`, yakın çekim, `dogal-tugla-duvar.jpg`, saksı rengi). Gerçek ürün fotoğrafları (beyaz dikdörtgen saksı + beyaz çakıl, 5 bambu: `gercek-beyaz-saksi-1/2.jpg`, bambu dokusu `gercek-yakin-cekim.jpg`) her iki stilde ana referans; siyah saksıda renk `referans-2`. İki stilde de prompt "gerçek fotoğraf, CGI değil, doğal doku/yaprak çeşitliliği" ister Eski hazır görseller (`florayapay/public/paravan`, `matrix/auto-images`) kaldırıldı
- Trendyol: 2995/2615 dışındaki kategorilerde zorunlu öznitelikler kategori listesinden doldurulur (`adapters/trendyol-catalog.ts`); marka adı Trendyol marka listesinde aranır (Flora ürünü Erhan markasıyla gitmez). Hepsiburada: ürün kendi `hepsiburadaCategoryId`'sine gider, zorunlu özellikler `adapters/hepsiburada-attributes.ts` ile doldurulur

- **Kategori numarası bulma**: `GET /integrations/platform-categories/search?platform=TRENDYOL|HEPSIBURADA|N11&q=` (OWNER, 12 saat önbellek; Erhan hesaplarıyla): Trendyol `product/product-categories`, HB `get-all-categories?leaf=true`, N11 `/cdn/categories` → yaprak kategoriler yol ile. UI `components/PlatformCategoryFinder.tsx` (Kombinasyon İlan ekranında): "Bunu kullan" → `PATCH /categories/:id`. N11 de artık ürünün `n11CategoryId`'sini .env `CATEGORY_ID`'den önce kullanır

## Bambu Paket Serisi (`/products/bambu-serisi`, OWNER; menü Ürünler)

- Hedef: **sadece Erhan Flowers**; bambu çubuğu **5'li ve 10'lu paket** × 50–250 cm, **10'ar cm** (2 × 21 = 42 ilan, her biri ayrı ilan; Trendyol varyant grubu yok). Eksik paket×boy açılacak, **var olan ilanların fiyatı aynı formülle düzeltilecek**. Plan: 1) önizleme (yapıldı, hiçbir şey göndermez) 2) eksikleri açma: en çok favorili ilanın görselleri + boy başına ölçülü kapak 3) var olanların fiyat düzeltmesi + yayın
- Backend `product-center/bamboo-series.service.ts` + `common/bamboo-series.ts`: `POST /product-center/bamboo-series/preview` (`{days, pricing?}`), `GET|POST …/settings` (`app_settings.bamboo_pack_pricing`), `POST …/market/refresh` (`bamboo_pack_market`), `POST …/cargo/refresh` (`bamboo_pack_cargo`)
- Seriye giren ilan: adında bambu, paravan/duvar/set değil, saksılı değil, **areka/palmiye değil, sadece yaprak / tek dal değil** (gövde + yaprak bambu olmalı) (`classifyBambooName`); ekranda tekli ilanlar fotoğraflı listelenir, "Bambu değil" → `bamboo_pack_pricing.notBamboo` (variantId listesi; seriye/şablona/kolaja girmez, "Seriye girmeyen" listesinden geri alınır); paket adedi addan (`parsePackCount`: "10 Adet", "10'lu", "5 li" → yoksa 1 = tekli, seri dışı). Boy addaki "180 Cm". Diğer paket adetleri / 10'un katı olmayan boylar "seri dışı", dokunulmaz
- Maliyet (12.2026, **paket başına**): malzeme = adet × (gövde 14 ₺ × boy / 200 + yaprak × 1,25 ₺); yaprak = gövdede her 10 cm'de 1 + tepede 2 (100 cm = 12). Malzeme satırda elle yazılabilir (`costs["paket-boy"]`). Paket maliyeti = malzeme + paket başı işçilik + genel gider + masraf (`packs[].packLabor/packOverhead/packExpense`; varsayılan 5'li 10/10/10, 10'lu 20/15/15 ₺) → üstüne kâr % (ekranda ₺ olarak). `costBasis: 'LEAF'` = eski yaprak başı 1+1+1 ₺ (10'lu 180 cm ≈ 2.669 ₺ çıkıyordu, bırakıldı)
- **Fiyat zinciri** (`bambooChannelPrices`; Ürün Merkezi ×1,35 kuralı kullanılmaz): dükkan = maliyet × 1,50 × 1,20 · site = (dükkan ÷ 1,20 + kargo) × 1,20 · e-ticaret = site ÷ 1,20 × 1,25 (komisyon) × 1,20, …9 → pazaryerine giden. Not: erhanflowers.com genel kuralı Trendyol −%25, değiştirilmedi
- **Kargo desiden**: koli = (boy + 5 cm) × paket kesiti (5'li 15×15, 10'lu 20×20) ÷ 3000, yukarı yuvarlı (10'lu 180 cm = 25 desi). Desi → ₺: Trendyol kargo faturalarındaki tüm gönderilerden desi başı medyan (`IntegrationsService.trendyolCargoCosts` → DeductionInvoices kargo faturaları → `TrendyolAdapter.fetchCargoInvoiceItems`), yoksa elle tarife (`cargoTable` desi:₺), yoksa tek tutar
- Fiyat kaynağı `priceSource` (varsayılan COST = zincir; AUTO = piyasa → bizim mevcut → maliyet). Bizim / piyasa referansı **aynı paket adedinden**. Öneri `minMarginPercent` (%20) altına inmez; aynı pakette büyük boy küçükten ucuz olamaz; elle fiyat `prices["paket-boy"]`
- **Mevcut ilanları tespit / elle eşleştirme** (12.2026): adından paket veya boy okunamayan bambu ilanları ekranda "Plana dahil edilmemiş" listesinde, nedeni (`bambooMatchHint`: boy yok / 10'un katı değil / paket adedi yok) ve önerilen satırla. "Plana dahil et" → `assign[variantId] = "paket-boy"` (o satırın var olan ilanı olur, yeni ilan açılmaz, fiyatı düzeltilir); tabloda "plandan çıkar" → `"OUT"`. Ayar `bamboo_pack_pricing.assign`, adı okumanın önüne geçer
- **Bir daha açılmama kuralı**: satırda (paket-boy) Erhan ilanı varsa her durumda açılmaz (fiyatı düzeltilir); planlanan model kodu `<şablon kodu>-<boy>-<paket>` herhangi bir mağazada varsa CODE_TAKEN; satır daha önce bu seriden açıldıysa (`app_settings.bamboo_series_map`, "paket-boy" → variantId) OPENED_BEFORE
- Görsel şablonu (12.2026): **en çok satan tekli bambu ilanı** (paket adedi 1; görseli olan → satış → favori → değerlendirme, `compareBestseller`); ekranda görselleri önizlenir, "Şablon yap" ile başka ilan seçilir (`templateVariantId` ayarı, "Otomatiğe dön"). Yeni model kodu da şablonun kodundan
- **Uygula** (12.2026, ekranda "4. Uygula" A→E): A) `POST /product-center/bamboo-series/open` `{days, keys?}` eksik satırları açar (model kodu `ERH-BMB-<boy>-<paket>`, ad "Yapay Bambu Çubuğu <boy> Cm Islak Doku Yapraklı <paket> Adet", görseller şablondan, `importSource='BAMBOO_SERIES'`, reçete tek MANUAL kalem = satır maliyeti, eşleme `bamboo_series_map`); B) ölçülü kapak tarayıcıda (`frontend/src/lib/bamboo-pack-cover.ts`, kullanıcının örnekleri gibi: şeftali zemin, solda boy oku + "<boy> cm", altta bambu başına "5 cm" bölme + toplam) → `/production-costs/variants/:id/image` (ilk görsel); `GET …/bamboo-series/opened` (`hasCover` = ilk görsel ürün kartı görsellerinde değil); D) `/publishing/send` 2'şerli TY/HB/N11; E) `POST …/bamboo-series/apply-prices` → `BulkPriceService.applyTargets` (indirim izinli, ilerleme `/products/bulk-price/status`, Toplu Zam ekranında "Son işlemi geri al")
- **Kolaj + ortak görseller** (12.2026, ekranda C): `POST …/bamboo-series/images/info` (en çok satan bambu ilanları = kolaj adayları, şablon görselleri, var olan seri ilanları), `POST …/bamboo-series/collage` `{variantIds: 2–4}` → ffmpeg 2×2 1200×1200 beyaz zemin `uploads/trendyol-variants/bambu-kolaj-<ts>.jpg`; `POST …/bamboo-series/images` `{common, includeExisting?, covers?, variantIds?, recordOnly?}`: her ilanda 1. görsel kendi kapağı (kayıtlı kapak, yoksa mevcut ilk görsel), **2. kolaj, sonrası herkeste aynı** (toplam ≤6; 3. ve sonrası ekranda seçilen bambu ilanının görselleri, varsayılan kolajın 1. karesi — şablon değil); `product.imageUrls` = ortak liste, listede olmayan 'Trendyol Varyasyon Görselleri' medya kayıtları silinir. Durum + eski görsel yedeği `app_settings.bamboo_series_images`. Pazaryerine göndermez (D adımı görseli değişen var olan ilanları da gönderir)
- **Flora serisi** (12.2026): ekranın üstünde Mağaza: Erhan Flowers / Flora Yapay Çiçek. Tüm uç noktalar `store: 'FLORA'` (GET `opened?store=FLORA`) alır: önizleme Flora ilanları + Flora satışları (`FLORA_%`), eşleme `bamboo_series_map_flora`, görseller `bamboo_series_images_flora`, şablon `floraTemplateVariantId`; fiyat ayarları ortak. Açılan ilan: kod `FL-BMB-<boy>-<paket>`, Flora barkodu, marka Flora Yapay Çiçek, ad "<5'li|10'lu> Paket Yapay Bambu <boy> Cm Gerçek Dokulu Yapraklı Dekoratif Bambu Dalı", farklı açıklama (iki mağazada da "Kesinlikle 50 cm alanda kullanılması tavsiye edilir." ve "Ürün görseli temsili olarak yapılmıştır." cümleleri var; stok kodu = model kodu). **Erhan görseli kopyalanmaz** (Flora şablonu yoksa görselsiz açılır, kapak B adımında; Flora kapak teması gri-mavi zemin + pembe etiket); kategori/öznitelik Flora serisi ilanı yoksa Erhan serisinden. D adımı Flora hesaplarına aynı anda (TY/HB/N11/Trendrum; Flora'da sadece bambu + bambulu ağaç satılacak). E: `BulkPriceService.applyTargets(…, {flora:true})` → `pushPriceForStore('FLORA')` (geri alma da Flora'yı kapsar); başka hiçbir toplu fiyat Flora'ya dokunmaz
- **Kendi fotoğrafların** (C adımı, 12.2026): `POST …/bamboo-series/images/upload?store=` (multipart `files`, ≤10, JPG/PNG/WEBP) → `uploads/trendyol-variants/bambu-ortak-<store>-*.jpg`, mağazanın görsel kaydında `uploads` (≤20), `POST …/images/upload/remove {store,path}`. Seçilen yüklemeler (≤5) ortak görsel listesi olur (her ilanda kapaktan sonra aynı sıra); `collage {images:[2–4 yüklenen yol]}` ile bunlardan kolaj da yapılabilir. Flora'da fotoğraflı ilan olmadığı için Flora görselleri bu yolla eklenir
- **Kendi kapakların** (B2, 12.2026, tarayıcıda): hazır ölçülü fotoğraflar (kullanıcının "210 cm / 50 cm" yazılı görselleri) seçilir, boy dosya adından okunur (yoksa elle seçilir), paket seçimi (varsayılan 10'lu / 5'li / ikisi) → o boydaki açılmış ilanlara `/production-costs/variants/:id/image` (1. görsel) + `bamboo-series/images {covers}` ile kayıt. Kalan boylar B ile çizilir
- **Gönderim sonucu** (12.2026): D altında "Gönderim sonucunu kontrol et" → `POST …/bamboo-series/send-status {store}`: seri ilanlarının son `LIVE_SEND` kaydı (platform bazında), Trendyol'da batch durumu sorgulanır (tamam / işliyor / reddedildi + neden); "Sadece gitmeyenleri tekrar gönder" (ilan başına sadece gitmediği platformlar; platform onay kutularıyla ör. Trendrum dışarıda bırakılır). Gönderim ilan ilan (tek istekte 2 ilan × 4 platform Cloudflare 100 sn sınırını aşıyordu). Trendyol ürün açma asenkron: "gönderildi" onay değildir
- **Trendyol marka koruması** (12.2026, `TrendyolAdapter.requestProductUpsert`): Erhan dışı markada (Flora) marka Trendyol'da adıyla bulunamazsa hesabın kendi onaylı ilanlarındaki en sık (Erhan dışı) marka (`accountBrandId`) kullanılır; o da yoksa gönderim hata verir. Eskiden Erhan markasına (`defaultBrandId` 1354823) düşüyordu → ilk 4 Flora bambu ilanı (FL-BMB-50/60/70/80-5) Erhan markasıyla açıldı
- **Görselleri sıfırla** (12.2026): `POST …/bamboo-series/images/reset {store, includeExisting?}` seri ilanlarının variant.images + product.imageUrls + 'Trendyol Varyasyon Görselleri' medyasını boşaltır, kayıtlı kapak/ortak liste/kolajı temizler (eski görseller `backup`'ta). Ekranda "Tüm görselleri sil, baştan yükle". Flora'da ilan açılırken şablon (Flora ilanı) görseli kullanılmaz
- **Ocak 2027 tek fiyat listesi** (kullanıcı onayı 02.01.2027; Aralık 2026 kampanya listesinin yerine): ekranda "Fiyatları tabloya doldur" (`PRICE_LIST_2027_01`, 10'lu ve 5'li × 50–250 cm = 42 Trendyol fiyatı) → E) "Sadece elle fiyat yazılan satırlar" (`apply-prices {onlyManual:true}` → sadece `source=MANUAL` satırlar). Her pazaryerinde aynı fiyat, **site = %25 altı** (kullanıcı kararı), **bireysel** (Instagram/WhatsApp/telefon) = site −%20
- **Tek düğme** (02.01.2027, sadece Erhan): "4. Uygula" kutusunun başında **"Hepsini aç ve aynı fiyatla gönder"** (`runAll`): listeyi kaydet + doğrula → eksikleri aç (8'erli) → kapaksızlara ölçülü kapak → satıştakilerin fiyatı → yeni ilanları TY/HB/N11'de sadece gitmemiş platformlara gönder. Tekrar basınca kaldığı yerden devam eder. Trendrum/Pazarama/İdefix'e yeni ilan **açmaz** (oraya Pazaryerleri = Trendyol ekranından açılır); oradaki var olan ilanların fiyatı güncellenir
- Adında kullanım yeri olarak paravan/seperatör geçen **saksısız paketler** (çubuk/dal/ıslak doku + paket adedi; saksı/MDF/duvar yok) seriye girer (`LOOSE_PACK`) — yoksa 10'lu 150 ve 200 cm ilanları yok sayılıp ikinci kez açılırdı
- Örnek mevcut ilan: ERH-BT3036 "Yapay Çiçek 180 Cm Islak Doku Bambu 10 Adet" 1.037,98 ₺ (12.2026) — 25 desi kargoyla malzeme+komisyon+KDV+kargoyu ancak karşılıyor

## Stok Eritme — Nakit Satış (`/stok-eritme`, sadece OWNER; menü Ürün & Stok)

- Salt okunur: fiyat/stok değiştirmez, pazaryerine göndermez. `GET /stock-melt/products?days=&maxSold=&store=&discount=&minProfit=&q=&includePassive=1`, `GET /stock-melt/cards?days=&q=` (`backend/src/products/stock-melt.*`, fiyat hesabı `common/stock-melt.ts`)
- Adet: onaylı reçete kapasitesi → ürünün kendi stok kartı → ilan adedi (ekranda "sayın" uyarısı). **Bağlı para toplamı sadece stok kartlarından** (stok × birim maliyet, KDV hariç); ilanlarda aynı malzeme ortak olduğu için toplanmaz
- Satış: `marketplace_orders` (iptal/iade hariç) + elle girilen `retail_sales` + ödenmiş/onaylı `web_orders`; ortak model kodu eşleşmede kullanılmaz. Süre içinde açılan ilan "satmayan" sayılmaz. WEB- ürünler hariç
- Nakit fiyat = site fiyatı −%20 (ekrandan değişir), tabanı maliyet × (1+KDV) × (1+en az kâr); 10 ₺'ye yukarı yuvarlanır. Maliyeti olmayan üründe fiyat önerilmez. Seçilen ürünlerden Instagram/WhatsApp metni hazırlanır

## Pazaryerleri = Trendyol (`/pazaryeri-esitle`, sadece OWNER; menü Ürün & Stok) (12.2026)

- **Tek fiyat kuralı (kullanıcı kararı, 30.12.2026): ürün her pazaryerinde Trendyol fiyatıyla satılır.** `/publishing/send` Trendrum/Pazarama'ya artık %20 indirimli göndermez; n11/HB ayrı fiyat alanları gönderimde kullanılmaz; fiyat koruması Trendyol fiyatına göre ölçer. Site (−%25) ve bireysel fiyat ayrı kalır
- Hepsiburada, n11, Trendrum, Pazarama ve İdefix'teki canlı ilanları Trendyol fiyatı/stoğuyla karşılaştırır, seçilenleri eşitler, eksikleri açar. Eski adres `/hepsiburada-esitle` yönlenir
- Eski hatalar: HB'ye fiyat `hepsiburadaSku = barkod` ile gidiyordu; n11'e fiyat `product-create` ile gidiyordu ("mevcuttur" cevabı başarılı sayılıyordu) → ikisinde de fiyat değişmiyor, ERP "güncellendi" yazıyordu. Artık `pushPrice` ilanı canlı listede bulur (`fetchListings`, 10 dk önbellek; `IntegrationsService.listingCodes` ürünün tüm kodlarını verir, ortak model kodu kullanılmaz), ilan yoksa hata döner. Ürün kaydında (`broadcastPriceStock`) HB/N11/Trendrum'a fiyat/stok ayrıca gider
- Uçlar: HB `price-uploads` / `stock-uploads`; n11 liste `GET /ms/product-query`, güncelleme `POST /ms/product/tasks/price-stock-update` (stockCode; satış + liste fiyatı birlikte), sonuç `task-details/page-query`; Trendrum liste `GET /products` (**doküman yok, gerçek hesapla doğrulanmadı**; alanlar bulunamazsa hata gelen alan adlarını yazar), güncelleme `POST /products/bulk-update` (fiyat + stok birlikte). Ortak arayüz `adapters/platform-listing.ts` (`ListingAdapter`)
- Backend `publishing/platform-match.*` + `common/platform-match.ts`: `GET /platform-match/compare?platform=&store=`, `POST …/prices|stocks {platform, store, keys}`, `POST …/open {platform, store, variantIds}`, `POST …/undo-prices {platform}`, `GET …/status`. Fiyat hedefi `trendyolSalePrice` (Erhan 2 saatte bir senkron), stok hedefi ilan adedi (Trendyol'da kapalıysa 0). Liste eksik gelirse işlem durur
- Pazarama: liste `GET product/products/approved?Size=100&Cursor=`, güncelleme `product/updatePrice-v2` / `updateStock-v2` `{items:[{code: barkod,…}]}`, sonuç `listing-state/batch-id/{dataId}/lake-projections` (4 saate kadar gecikebilir; %70+ indirim onaya düşer). İki güncelleme arası 10 sn şart → tekil `pushPrice` kuyrukta birikip toplu gider. İdefix: liste `GET inventory/list?page&limit`, güncelleme `inventory-upload {items:[…]}`, sonuç `inventory-result/{batchRequestId}`. Bu uçlar kod aramasından/doküman özetinden alındı, gerçek hesapla doğrulanmadı
- **Tüm ilanlar tüm pazaryerlerinde, aynı fiyat** (kullanıcı kararı, 02.01.2027; sadece Erhan): "Hepsini karşılaştır" → **"Tüm ilanları aç ve fiyatları eşitle"** (`POST /platform-match/everything`, arka plan; `POST …/stop`). Sırayla HB, n11, Trendrum (Erhan için artık açık), Pazarama, İdefix: fiyatı farklılar Trendyol fiyatına, eksikler yeni ilan. Tekrar basınca sadece kalanlar: ilanı/platformda kaydı olan ve son 7 günde gönderilen ürün yeniden açılmaz. Ortak model kodlu ürün HB/n11/Trendrum'da açılmaz; HB/n11 kategori numarası olmayan ve bitki olmayan ürün (paravan, saksı) açılmaz. Arka arkaya 8 hatada o platform durur. Sonuç pazaryeri başına, nedenler sayılarıyla
- **Pazarama / İdefix ürün açma** (`adapters/listing-create.ts` ortak kategori + özellik eşleştirme, `createProducts` / `createState`): önce **tek deneme ürünü**, platform kabul edince 50'şerli paket (`app_settings.market_open_trial_<platform>`); red `publishing_logs`'u FAILED yapar. Kategori ürün adından bulunur, doldurulamayan zorunlu özellik uydurulmaz, hata yazılır. İdefix uçları resmi dokümandan (developer.idefix.com: `pim/pool/{satıcı}/create`, `batch-result`, `pool/list`, `category-attribute`, `brand/by-name`); Pazarama alanları ikinci elden (resmi PDF okunamadı): `category/getCategoryTree`, `getCategoryWithAttributes?Id=`, `brand/getBrands`, `product/create {products}`, `getProductBatchResult?BatchRequestId=`. İkisi de gerçek hesapla denenmedi
- Amazon, Koçtaş, PTT AVM, Teklikle'de ürün açma yok: API bilgisi / doküman bekleniyor (PTT AVM dokümanı otomatik okuyucuya kapalı; Teklikle'nin API dokümanı bulunamadı)
- Flora'da Pazarama/İdefix yok
- `POST …/prices-all {store}` tüm pazaryerlerini sırayla eşitler (biri okunamazsa diğerleri sürer); `POST …/auto {enabled}` → `app_settings.platform_match_auto`, her gece 05:40 (varsayılan **kapalı**, %30'dan büyük düşüş gönderilmez). Platform fiyatlarının ortancası Trendyol'un 10 katından farklıysa (kuruş/TL) hiçbir şey gönderilmez
- Sonuç, ilan listesi yeniden okunarak doğrulanır; değişmeyenler nedeniyle listelenir. Eski fiyatlar `app_settings.<platform>_match_undo` (Flora: `_flora` ekli)

## Toplu Zam / İndirim (`/products/toplu-zam`, sadece OWNER)

- Backend `backend/src/products/bulk-price.service.ts`: `POST /products/bulk-price/preview|apply` (`{mode:'PERCENT'|'AMOUNT', value, search?, minPrice?, maxPrice?, roundTo9?, variantIds?}`), `GET /products/bulk-price/status`, `POST /products/bulk-price/undo`
- Kapsam: ACTIVE `trendyol_product_variants` (WEB- hariç). Mevcut fiyat = `trendyolSalePrice` (yoksa draft `marketplaceSalePrice`). Uygulayınca `trendyolSalePrice` + draft `marketplaceSalePrice` + Product `marketPrice/listPrice` güncellenir, bağlı pazaryerlerine `pushPrice` (fiyat+stok) arka planda 10'arlı gider. Flora mağazası etkilenmez
- Eski fiyatlar `app_settings.bulk_price_last` → "Son işlemi geri al"
- Haftalık Pazar +5 TL cron'u (`ProductsService.weeklyPriceIncrease`, `WEEKLY_PRICE_INCREASE`, 0 = kapalı) bu servisi kullanır

## Platform Eşitleme / Yayınlama Merkezi (`/publishing`, sadece OWNER; menü Ürünler → Platform Eşitleme)

- Hedef: her ürün Trendyol, Hepsiburada, N11, Trendrum, Pazarama, İdefix ve sitede. `GET /publishing/products` (en fazla 3000) her ürün için `channels` (platform → son `LIVE_SEND` kaydı: `publishing_logs.request_payload->>'platform'`, SUCCESS/FAILED), `trendyolLive` (Trendyol senkronundan ilan bağlantısı + ACTIVE = gerçek satışta), `site` (`siteStatus`: Trendyol'da ACTIVE, fiyat, stok, `catalog_category`, Flora sadece saksısız ağaç; nedenleri) döndürür. HB/N11/Trendrum/Pazarama/İdefix için platformdaki gerçek durum bilinmez, sadece ERP'nin gönderim kaydı
- `/publishing/send` platformları: TRENDYOL, HEPSIBURADA, N11, TRENDRUM, PAZARAMA, IDEFIX (+TICIMAX). Pazarama/İdefix'te ilanı olan ürünün fiyat/stoğu güncellenir, olmayan yeni ürün olarak açılır (02.01.2027). Flora ürünleri sadece `FLORA_PLATFORMS`
- Ekran: satırda platform kutucukları (Satışta / Gönderildi / Hata / Gönderilmedi / Geçerli değil) + SİTE; "Sadece eksik platformu olanlar" (varsayılan); **Seçilileri Eksik Platformlara Gönder** (ürün başına sadece gönderilmemiş/hatalı platformlar). Açıklama: Gemini ile (`POST /publishing/products/:id/description/generate`, Gemini cevap vermezse Ürün Merkezi'nin şablon açıklaması, `source: LOCAL`), `PUT …/description`. Model kodu: `POST …/model-code/generate` (kategori kod planı, `ModelCodesService`) veya `PUT …/model-code`; okuma sırası proposed → current → Ürün Merkezi kaydı → `supplierStockCode`

## e-Dönüşüm / Fatura (`/e-donusum`, sadece OWNER)

- Backend: `backend/src/e-invoices/` — `GET/PUT /e-invoices/settings`, `POST /e-invoices/settings/test`, `GET /e-invoices/pending?days=`, `POST /e-invoices/issue` (`{items:[{sourceType,sourceId}]}` veya `{all:true}`), `GET /e-invoices`, `POST /e-invoices/:id/retry`, `GET /e-invoices/draft/:sourceType/:id`
- **Ayrı fatura bilgisi** (12.2026): Telefon Siparişi Gir (`/adres-ciktisi`) → "Fatura Bilgileri" kartı: farklı fatura adresi (+il/ilçe) ve/veya şirket (ünvan, VKN/TC, vergi dairesi). `POST /sales` gövdesinde `invoice` → `retail_sales.invoice_info` (jsonb, `SalesService.invoiceInfo`); `EInvoicesService.buildDraft` RETAIL_SALE'de bunu teslimat adresi / müşteri kartının önünde kullanır
- Bekleyenler (`listPending`): kendi kanallarımızın satışları DRAFT/CANCELLED hariç **her durumda** listelenir (tutar > 0); teslim edilmemişler `notDelivered: true` → ekranda uyarı, tek tek kesilebilir, "Hepsini Faturala" ve otomatik kesim bunları atlar
- Kapsam: sadece dükkan/telefon/WhatsApp/Instagram satışları (`retail_sales`) + web siparişleri (`web_orders`). Pazaryeri siparişleri hariç
- **Pazaryeri faturası** (ayarlarda `marketplacePlatforms`, ör. N11/IDEFIX) (12.2026): fatura tutarı **hesaplanmaz, pazaryerinin bildirdiği satıcı fatura tutarı** kullanılır (`platformInvoiceAmount`): N11 `lines[].sellerInvoiceAmount` (Mağaza Fatura Tutarı), İdefix `discountedTotalPrice` / `items[].discountedPrice`, Trendyol paket `totalPrice`, HB `items[].totalPrice`; diğer platformlar tanımsız. Tutar yoksa, ürün liste fiyatından yüksekse ya da yarısından azsa **fatura kesilmez** (ERROR, ekranda neden + "Gelen tutarlar: alan=değer…" — siparişte gelen tutar alanları, yeni platform eklerken doğru alanı bulmak için). **Pazarama**: sipariş senkronu (`runPazaramaSync`) GET boş dönerse POST `/order/getOrdersForApi` `{pageSize,pageNumber,startDate,endDate}` (14 günlük parçalar) dener; tutarlar `{value}` nesnesi de olabilir (`orderAmount` önce), eskiden 0 kaydedilen siparişin tutarı düzeltilir. Tanı: Pazarama sekmesi boşken "Pazarama siparişlerini şimdi çek + neden gelmiyor?" → `POST /integrations/pazarama/diagnose` (giriş, GET/POST HTTP sonuçları, çekilen adet, örnek alan adları, DB sayıları). Bekleyenler sorgusu tarihi boş siparişte `createdAt`'e bakar. **Pazarama fatura tutarı** (24.12.2026, kullanıcı kararı) = panelin **"Sipariş Toplam Tutarı"** = Ara Toplam (`orderAmount`) − Pazarama indirimleri (müşterinin ödediği; örnek 371786783: 136,50 − 2,73 − 9,89 = 123,88; 526427188: 1.307,64 → 1.206,49). Kaynak: ödenen toplam alanı (`totalPrice`/`paidAmount`/…) ve/veya `orderAmount − discountAmount` (sipariş ya da satır toplamı); ikisi varsa 0,02 TL içinde tutmalı, indirim bilgisi hiç yoksa kesilmez. Açıklamaya "Pazarama indirimi … TL". KDV oranı paneldeki KDV tutarından (ara toplam üzerinden) doğrulanır. 22.12'deki ilk kural (ara toplam) yanlıştı Pazarama siparişleri **90 gün** geriye çekilir (diğer platformlar 30; 30 günde kasım siparişleri faturaya düşmüyordu), mevcut siparişin `rawPayload`'ı her senkronda güncellenir. Pazarama girişi 400 invalid_token = API şifresi eski (panelde "Yeni API Key Üret", 22.12.2027'de süresi dolar). Ürün satırları bu tutara oransal oturtulur, açıklamaya "Mağaza indirimi … TL" ve N11'de zorunlu "İşbu fatura tutarı n11 … devredilmiştir"; N11'e yüklenen tutar = fatura tutarı. Eski olay: N11 293187296422 3.570 yerine 3.928 kesildi. **KDV oranı** pazaryeri ilanındakiyle aynı (`platformLineVat`): sipariş satırında oran varsa o, yoksa ERP'nin ilanı açtığı oran (`PLATFORM_LISTING_VAT`: N11 = %10, `n11.adapter.ts` `vatRate: 10`), o da yoksa ayardaki oran. Olay: N11 266414346425 %10 yerine %20 KDV ile kesildi (18.12.2026). Fatura tutarı = N11 "Mağaza Fatura Tutarı" (n11 Para Puan n11'in, düşülmez)
- **Platform sekmeleri** (12.2026): ekranda her pazaryeri ayrı sekme (N11, İdefix, HB, Trendyol… ayarda seçilenler + bekleyeni olanlar) + Dükkan & Telefon + Web Sitesi; bekleyenler ve kesilenler sadece seçili sekmenin. `GET /e-invoices?group=OWN|WEB|<PLATFORM>`; "Hepsini Faturala" sadece o sekmenin teslim edilmiş siparişlerini `items` ile gönderir
- Ayarlar `app_settings` tablosunda `einvoice_settings` anahtarında (şifre GET'te maskelenir); kayıtlar `e_invoices` tablosu
- Sağlayıcı: `providers/trendyol-efaturam.provider.ts` — Trendyol e-Faturam Bireysel Entegrasyon API (doküman: developers.trendyolefaturam.com/docs). Giriş: portal e-postası + şifre → `x-access-token` (JWT, companyId/userId içinden okunur). Test: `https://stage-apigateway.trendyolefaturam.com`, canlı: `https://apigateway.trendyolecozum.com`. Tutarlar **kuruş**. Fiyatlar KDV dahil kabul edilir
- **IP whitelist:** e-Faturam portalı → Entegrasyon → IP Adresi (en fazla 3, virgülle). Sunucu IP'si `77.42.122.169` ekli olmalı, yoksa Cloudflare 403. İstekler IPv4 ile atılır
- **e-Fatura** (12.2026): alıcının VKN/TCKN'si GİB e-Fatura listesindeyse (`eInvoiceAlias`, `GET /api/invoice/taxpayers/:taxId` → INBOX etiketi) otomatik **e-Fatura** kesilir: `POST /api/invoice/documents/outgoing-einvoice` (gövde e-Arşiv ile aynı, `invoiceInfo.invoiceType='TEMELFATURA'`, `targetAlias` = PK etiketi, seri `eInvoiceSeries`, internet satışı bilgisi gönderilmez → nota yazılır), durum `…/outgoing-einvoice/status/:uuid`. Kayıt `invoiceType` = sağlayıcının kestiği tür. Uç nokta adları resmi dokümandan değil açık kaynak istemciden (centerium/trendyol-efaturam-php) — ilk kesimde portaldan kontrol edin. e-Fatura API'den iptal edilmez (iade faturası). Müşteri kartında e-Fatura işaretli ama GİB listesinde yoksa hata verir
- Web siparişleri internet satışı: ayarlarda web sitesi + kargo firması adı/VKN zorunlu
- Her kayıt için ETTN (UUID) bir kez üretilir (`providerRef`) → tekrar denemede çift fatura olmaz (409'da durum sorgulanır)
- **Mükerrer fatura koruması** (22.12.2026, çift KDV olmasın): kesim kaydı atomik sahiplenilir (yoksa `create`, varsa okunan `status`+`updatedAt` ile `updateMany`; çakışan cron/elle/çift tık denemesi atlanır); canlıda ISSUED kayıt ayar TEST'e alınsa da kesilmiş sayılır; "Kaydı Sil" (`DELETE /e-invoices/:id/cancel`) canlı faturada e-Faturam durumunu sorgular (`documentStatus`), sadece 305 iptal / 29-405 hatalı / belge yok ise siler, silinenlerin izi `app_settings.einvoice_deleted_log`. **Kesmeden önce portala sorulur**: siparişin önceki ETTN'leri (mevcut kayıt + silinenler günlüğü) e-Faturam'da geçerliyse yeni fatura gönderilmez, mevcut fatura bağlanır (e-Faturam'da giden fatura arama servisi bilinmiyor → portaldan elle kesilmiş fatura görülemez)
- **İade → fatura iptali**: 30 dk cron `cancelReturnedInvoices` canlı ISSUED faturalardan siparişi iade/iptal olanları (pazaryeri status ~ cancel/iptal/return/iade/refund/undeliver, dükkan/telefon/web CANCELLED) bulur: e-Arşiv → `provider.cancel` (POST `/earchive/cancel {invoiceUuid, companyId}`, olmazsa PUT) + portalda 305 doğrulaması → CANCELLED (tekrar kesilmez); iptal olmazsa ISSUED kalır + uyarı; e-Fatura iptal edilemez → "iade faturası kesilmeli" uyarısı. Elle: `POST /e-invoices/:id/void` (ekranda "İade → İptal Et"). Kısmi iade otomatik ayrılmaz
- TEST ortamında kesilenler `provider = TRENDYOL_EFATURAM_TEST`: satışı "faturalandı" yapmaz, canlıda tekrar listelenir. Otomatik kesim sadece CANLI'da
- 15 dk cron (`autoIssue`): aktif + otomatik açık + CANLI ise son 7 günün faturasızlarını keser (3 hatalı denemeden sonra durur)

## Borçlar & Faturalar (`/borclar`, sadece OWNER)

- Sekmeler: **Tüm Borçlar** (özet + 45 günlük ödeme takvimi, `GET /suppliers/overview?days=`), Tedarikçiler (cari), **Taksitli Borçlar**, Faturalar (`BillsPanel`, `/faturalar` da aynı bileşeni kullanır)
- Taksitli borç: `backend/src/suppliers/installment-debts.*` — `installment_debts` + `debt_installments`. Toplam/taksit sayısı/ilk vade → eşit aylık taksit (kuruş farkı son taksitte, ay sonu taşmasında ayın son günü). `POST /installment-debts/installments/:id/pay` ödendi/geri al, `PUT .../installments/:id` tutar/vade düzelt. Cari bakiyeden bağımsızdır (aynı borcu iki yere girme)
- Fatura hesapları (`bill_accounts`): tür (Kira/Su/Elektrik/Doğalgaz/Telefon/İnternet/Kredi Kartı/Diğer), kurum, **abone/tesisat no**, opsiyonel gönderen e-posta. Her ay otomatik listelenir; aylık kayıt `bill_payments` (tutar, fatura no, son ödeme tarihi, kaynak MANUAL/EMAIL). `PUT /bill-accounts/:id/month` elle giriş
- **Gmail'den otomatik fatura**: her sabah 08:20 (`BillAccountsService.scanEmails`, elle `POST /bill-accounts/scan-email`) Gmail'de abone numarasını içeren son 45 günün e-postalarını okur, `bill-email-parser.ts` ile tutar/son ödeme/fatura no çıkarır. Elle girilmiş veya ödenmiş aya dokunmaz. Gmail bağlantısı mevcut `GMAIL_CLIENT_ID/SECRET/REDIRECT_URI` OAuth'unu kullanır (`/integrations/gmail/auth`)
- Abone no alanına virgülle birden fazla numara girilebilir (ör. CK: hesap no + sözleşme no)
- **SMS'ten fatura (Android)**: telefondaki SMS Forwarder/MacroDroid → `POST /bill-accounts/sms-webhook?token=…` (JSON `{from,text}`; oturumsuz, token `app_settings.bill_sms_token`, `GET /bill-accounts/sms-settings` OWNER). SMS'teki numara hesapla eşleşir, aynı ayrıştırıcı kullanılır, son 30 SMS `bill_sms_log`'da. Kaynak `SMS`. ASAT su SMS'i gönderen `2728`, CK Akdeniz `252533649`
- **Tüm SMS'ler** gelebilir: hesapla eşleşmeyen ve fatura olmayan (banka/kod/kargo — `isBillLikeSms`) SMS hiç kaydedilmez. Eşleşmeyen fatura SMS'i/e-postası → günlükte `suggestion` (abone no + tür/kurum tahmini) → UI'da "Hesap olarak ekle"
- Takip edilen kurumlar: **Vodafone** (cep), **ASAT** (su), **CK Akdeniz** (elektrik), **Türk Telekom** (internet). E-posta keşfi: `scanEmails` sonunda `discoverUnknownBillEmails` (son 10 gün, sadece bu 4 kurumun alan adları, abone no + tutar şart). Hat numarası (5XXXXXXXXX) SMS/e-postada boşluklu/0 ile yazılsa da eşleşir; işlenen id'ler `bill_email_seen`
- **Uyarılar**: `GET /suppliers/alerts?days=3` → OWNER için tüm sayfalarda üst şerit (`PaymentAlertBanner`); her sabah 09:10 gecikmiş/3 gün içindekiler için `NOTIFY_EMAIL`'e e-posta (`SuppliersService.dailyReminderEmail`, test: `POST /suppliers/alerts/send-test`). Push kullanılmaz (abonelikler kullanıcıya bağlı değil, personele gider)
- **Birden fazla Gmail**: `/integrations/gmail/auth?purpose=bills` (OAuth `state=bills`) → hesap `app_settings.BILL_GMAIL_ACCOUNTS` (e-posta → token). Sipariş hesabı (`GMAIL_TOKENS`, 'primary') de taranır. Mesaj ref: primary'de id, diğerlerinde `email|id`. `DELETE /bill-accounts/mailboxes/:email`. Bağlanacaklar: erhanyapaycicekcilik@, florayapaycicek@, cheferhansevim@gmail.com (Google OAuth uygulaması test modundaysa bu hesaplar Test kullanıcısı olarak eklenmeli)
- Vodafone hatları 5446546220 / 5449176220, Türk Telekom internet hesap no 7037200938 (bayraklar `seed_vodafone_v1`, `seed_turktelekom_v1`, `seed_turktelekom_bills_v1`)
- **Personel maaşları** (Borçlar → Personel Maaşları sekmesi, `SalariesPanel`; backend `suppliers/salaries.*`, OWNER): `employees.net_salary` (Personel Özlük'te girilir) − o ay `salary_advances` = ödenecek; `salary_payments` (employee/yıl/ay, paid_at). Maaş günü `app_settings.salary_payday` (varsayılan 1). **Günlük ücret = net / 30**; ay içinde işe giren/çıkan (`hire_date`/`termination_date`) o ay `workedDaysInMonth` gün × günlük ücret alır (tam ay = 30 gün = tam maaş). Ekranda bu ay "bugüne kadar hak edilen − avans = alacağı" ve **Çıkış / Gün Hesabı** (seçilen son güne kadar hak ediş − avans − ödenen; tazminat dahil değil). `GET /salaries?year&month`, `PUT /salaries/payday`, `POST /salaries/pay|unpay|advances`, `DELETE /salaries/advances/:id`. Ödenmemiş maaşlar `overview` (kind SALARY, `salaryUnpaid`), uyarı şeridi ve sabah e-postasına girer; 17.11.2026 öncesi vadeler sayılmaz. `/suppliers/overview|alerts` artık OWNER
- **Banka Borçları** (Borçlar → Banka Borçları sekmesi, `BankDebtsPanel`; backend `backend/src/bank-debts/`, OWNER): `bank_debt_accounts` (tür CREDIT_CARD/LOAN/OVERDRAFT/OTHER, banka, kartın son 4 hanesi / kredi no, limit, güncel borç, hesap kesim günü, son ödeme günü, kredi aylık taksit + bitiş) + `bank_statements` (ay = son ödeme tarihinin ayı; hesap kesim, son ödeme, dönem borcu, asgari, ödendi). `GET/POST /bank-debts`, `PUT/DELETE /bank-debts/:id`, `POST /bank-debts/:id/statements` (aynı ay varsa günceller), `PUT|DELETE /bank-debts/statements/:id`, `POST /bank-debts/statements/:id/pay` (ödendi/geri al), `GET /bank-debts/sms-log`. Ödenmemiş ekstreler + ekstresi girilmemiş ayların beklenen son ödeme günü (`unpaidForOverview`, kredi = aylık taksit) `overview` (kind BANK, `bankUnpaid`), uyarı şeridi ve sabah e-postasına girer
- Bankaların bireysel/işletme kart borcu için açık API'si yok (açık bankacılık lisanslı kuruluş ister) → veri **elle** veya **banka SMS'i** ile gelir: fatura SMS adresi (`/bill-accounts/sms-webhook`) önce `BankDebtsService.receiveSms`'i dener (`bank-sms-parser.ts`): ekstre/taksit SMS'i → o ayın ekstresi (elle girilmiş/ödenmiş aya dokunmaz), "kullanılabilir limit" → güncel borç = limit − kullanılabilir. Eşleşme son 4 hane / kredi no; yoksa o bankada tek hesap. Son 30 kayıt `app_settings.bank_sms_log`
- Tek seferlik kayıtlar: CK elektrik (Dükkan 1 4577106676 / Dükkan 2 8145873522 / Ev), ASAT su (Dükkan 1 1002112893 / Dükkan 2 1002112894 / Ev), ilk faturalar — bayraklar `seed_ck_electric_v1`, `seed_asat_water_v1`, `seed_initial_bills_v1`

## Sadece Sitede Satılan Ürünler (`WEB-` model kodu)

- Model kodu `WEB-` ile başlayan ürünler **sadece www.erhanflowers.com'da** satılır (`backend/src/common/site-only.ts`)
- Pazaryerlerine gönderilmez (`broadcastPriceStock`, `broadcastAll`, görsel yayını, platform Excel'i atlar) ve Trendyol ürün senkronu bunları PASİF yapmaz
- Bostann saksıları: `backend/src/site-only-catalog/` — backend açılışında eksikse eklenir (var olan kayda dokunmaz). 14 seri = 14 ürün grubu (`/urun-grubu/bostann-…-serisi-saksi`), her boyut×renk ayrı ürün (`WEB-BST-LUMEN140-BEJ`). Görseller `florayapay/public/bostann/`
- `WEB-BST-` ürünleri sitede düz listede gizli, sadece grup sayfasında (Boy + Renk seçimi) ve aramada görünür
- Kapatmak için: `SITE_ONLY_CATALOG_SEED=false` (yeni ekleme yapmaz) + ERP'den ürünleri/grupları pasif yap
- Fiber saksılar (`fiber-pots.data.ts`, `WEB-SRN-FBR…`): 69 ürün, Saksılar → Fiber Saksılar, site fiyatı 0 = **"Fiyat için iletişime geçin"** (API `priceOnRequest`, sepete eklenmez, WhatsApp'tan fiyat sor). ERP'den site fiyatı girilince normal satışa açılır. Görseller `florayapay/public/fiber-saksi/`
- Kaktüs & sazlıklar (`cactus-reeds.data.ts`, `WEB-CNP-…`): 57 ürün, ayrı üst kategori **Kaktüs ve Sazlıklar** (alt: Kaktüsler 34 / Sazlıklar 23; menüde "Kaktüs & Sazlık"), fiyatsız ("Fiyat için iletişime geçin"). Görseller `florayapay/public/kaktus-sazlik/` (arka plan silinip beyaz zemin, %12 kenar boşluğu — ERP Photoroom standardı)
- Metal saksılar (`metal-pots.data.ts`, `WEB-OVV-…`): OOVV listesinden 86 ürün (metal saksı/vazo/şamdan/aranjman), Saksılar → Metal Saksılar (şamdan ve vazolar ayrı üst kategori **Vazo ve Şamdanlar**: Vazolar / Şamdan ve Mumluklar; menüde "Vazo & Şamdan"), **normal satış**, site fiyatı = listedeki fiyat × 3. Renk/boy farkı açıklamada not. Görseller `florayapay/public/metal-saksi/` (her fotoğraftan tek ürün kırpıldı, beyaz zemin)
- Dekoratif plastik saksılar (`decor-pots.data.ts`, `WEB-DKS-<kod>-<RENK>`): tedarikçi fiyat listesi 09.09.2026'dan 40 seri = 40 ürün grubu (`/urun-grubu/<seri>-dekoratif`), 241 boy×renk ürünü. Site fiyatı = liste × 1,45 + 300 TL kargo (…9'a yuvarlı), liste fiyatı 200 TL altı alınmadı. Sitede Boy + Renk seçilir, seçilen rengin 4 görseli gösterilir (renkler katalog fotoğrafından renklendirildi). Saksılar → **Plastik Saksılar** sekmesi (grup sekmesi `GROUP_SUBCATEGORY_TABS`), Silindir vazo → Vazo ve Şamdanlar. `WEB-DKS-` de `WEB-BST-` gibi düz listede gizli (`GROUP_ONLY_MODEL_PREFIXES`). Görseller `florayapay/public/dekoratif-saksi/`. Genel grup kaydı: `SiteOnlyCatalogService.seedGroups`
- Kayıt servisi görselleri sadece hâlâ `www.erhanflowers.com/bostann|fiber-saksi|kaktus-sazlik|metal-saksi|dekoratif-saksi/` altındaysa günceller; elle değiştirilen görsele dokunmaz
- **WEB- ürünleri pazaryerine KESİNLİKLE gönderilmez** (sadece bu ürünler, diğerleri etkilenmez): ek olarak `IntegrationsService.pushPrice/pushProduct` WEB- kodlu yükü reddeder, Entegrasyon Merkezi `syncAllFromTrendyol` (Pazarama/İdefix/N11/HB/Trendrum toplu gönderim) WEB- ürünlerini almaz
- Web siparişinde fiyatı 0 olan kalem varsa sipariş reddedilir (`WebOrdersService.create`)

## Site Sipariş Akışı — Koruma Kuralları (11.2026 olayı)

- `POST /public/orders` = **sitenin sepet/ödeme siparişleri** (`backend/src/web-orders/web-orders.controller.ts`, + `/:orderNumber/payable`, `/payment-confirmed`). Başka controller bu adrese bağlanmamalı. `/hizli-siparis` formu `POST /public/quick-orders` (`backend/src/public-orders/`). 22–27.11.2026 arasında hızlı sipariş formu `public/orders`'a bağlıydı → site siparişleri "Ad soyad zorunludur" ile reddedildi
- NestJS aynı yöntem+adrese iki uç noktayı uyarmadan kabul eder (ilk kaydedilen kazanır). `node scripts/check-duplicate-routes.js` çakışmayı bulur; deploy'un ilk adımı bu, çakışma varsa deploy durur
- Deploy workflow'u `concurrency: production-deploy` ile **aynı anda tek** çalışır (29.11.2026: iki merge 1 dk arayla → iki deploy aynı anda `up --force-recreate` → Docker ad çakışması, site 521). Yine de PR'ları arka arkaya birleştirme; birini bitir, sonra diğeri. Yarım kalırsa: Actions'ta başarısız deploy'u "Re-run failed jobs" ile tek başına tekrar çalıştırmak düzeltti
- Deploy sonrası `scripts/smoke-test.sh` (workflow'daki `smoke-test` işi): site ana sayfa/sepet/sipariş, ürün API'si, `POST /public/orders` boş istekte 400 (ve "Ad soyad" değil), Tami testi. Başarısızsa iş kırmızı + GitHub e-postası
- Site güvenlik başlıkları (`florayapay/next.config.js`) `/api/payment/...` adreslerine uygulanmaz (3D Secure formu engelleniyordu). Kart seçeneği (`tamiAktif`) her zaman sunucu `.env`'indeki 5 `TAMI_*` değerinden hesaplanır; `/api/payment/tami/test` `force-dynamic`

## Güvenlik, Stok Düşümü ve Yedek Kuralları (01.2027)

- **Oturum türleri**: personel anahtarı `typ:'staff'`, site üyesi anahtarı `typ:'customer'` (`auth/auth.guard.ts`). ERP üye anahtarını, üye hesabı da personel anahtarını reddeder (id'ler çakışabilir; eskiden 1 numaralı site üyesi ERP'ye sistem sahibi yetkisiyle girebiliyordu). `JWT_SECRET` canlıda tanımlı değilse geçici rastgele anahtar kullanılır (her yeniden başlatmada herkes tekrar giriş yapar)
- **Site yönetim paneli** (`florayapay/src/lib/admin-session.ts`, `require-admin.ts`): her yönetim server action'ının **ilk satırı `await requireAdmin()`** olmalı (middleware action'ları korumaz). Çerezde şifre yok, imzalı 7 günlük anahtar. Şifre = `.env` `FLORAYAPAY_ADMIN_PASSWORD`; boşsa veya eski varsayılan şifreyse ERP sistem sahibi (owner@) şifresiyle girilir. IP başına 15 dk'da 8 hatalı deneme
- **Pazaryeri siparişinde stok TEK yerde düşer**: `IntegrationsService.importExternalOrder` → `deductStockForOrderLine` (SKU bileşeni → yoksa kalemin kartı/ürünü + reçete). `order-sync.service` ve HB webhook'u sadece `marketplace_orders` kaydı tutar; oraya stok düşümü **eklemeyin** (eskiden aynı sipariş iki kez düşüyordu). İstisna: Flora HB/Trendrum (`deductFloraProductStock`). Koçtaş ve Amazon siparişleri stok düşmüyor
- **Trendrum / Pazarama / İdefix (Erhan) stok düşümü** (02.01.2027): siparişleri sadece `marketplace_orders`'ta tutulur; her senkronda `IntegrationsService.applyMarketplaceOrderStock` (aynı eşleştirme/reçete kuralları, hareket `MARKETPLACE_ORDER` / `MP<id>`) satırı bir kez düşer, iptal/iade/tedarik edilemeyen satırı (kısmi iptal dahil; İdefix `shipment_split` eski sevkiyat) bir kez geri ekler. Satır/durum okuma `integrations/marketplace-order-lines.ts`. **Geriye dönük düşüm yok**: başlangıç `app_settings.marketplace_order_stock_start` (ilk senkronda yazılır, silmeyin). Ürünü bulunamayan satır `integration_sync_logs` action `ORDER_STOCK`'a yazılır, SKU eşleştirilince sonraki senkronda düşer. Testler sahte API cevabıyla yapıldı, gerçek siparişle doğrulanmadı
- **Pazarama durum kodları** (eskiden yanlıştı: 5 = iptal, 3 = kargoda): 3 alındı, 12 hazırlanıyor, 5 kargoda, 11 teslim, 14 teslim edilemedi, 13 tedarik edilemedi, 6 iptal, 18 iptal süreci; 7–10 iade (ikinci el kaynak). Durum satırların `orderItemStatus`'undan okunur; liste her zaman POST ile de çekilir
- **Trendrum siparişleri** artık Bearer girişle (`TrendrumAdapter.fetchRawOrders`) durum durum çekilir; eski senkron Basic + `status=OPEN` kullanıyordu. Listede olmayan açık sipariş tek tek sorulur. Flora Trendrum senkronu eski yöntemde bırakıldı
- **İptal/iade**: platform siparişi iptal/iade'ye geçince `restoreOrderStockTx` düşülen her hareketi bir kez geri ekler (`ORDER_STOCK_BACK:<hareket anahtarı>`); iptal olarak ilk kez gelen sipariş hiç düşmez. HB açık sipariş listesi iptalleri göstermediği için HB iptali ve İadeler ekranında onaylanan iadeler otomatik geri eklenmez
- **Veritabanı yedeği**: `db-backup` konteyneri (`scripts/db-backup.sh`) her gece ~03:00 → sunucuda `/opt/erp/backups/erp-*.dump` (14 gün, ayın 1'i 6 ay). Hemen almak: `docker exec erhan-flowers-db-backup-prod sh /db-backup.sh once`. Sadece veritabanı; `backend_uploads` ve `/data` görselleri dahil değil, yedek aynı sunucuda durur
- **`prisma db push` KULLANMAYIN**: şemada olmayan tabloları (employees, salary_*, marketplace_sku_components …) siler. Şema değişikliği = migration
- Next.js 15: sayfalarda `params` / `searchParams` Promise'tir (`await`, istemci sayfasında `use()`)

## Veritabanı

- **PostgreSQL 16** Docker container'da (`erhan-flowers-postgres-prod`)
- Veritabanı adı: `erhan_flowers_panel`
- DB kullanıcı: `erhanflowers`
- Migration: deploy sırasında `prisma migrate deploy` otomatik çalışır

## Giriş Bilgileri

- Email: owner@erhanflowers.com
- Şifre sıfırlama:
```bash
docker exec erhan-flowers-backend-prod node -e "const b=require('bcryptjs');const{PrismaClient:P}=require('@prisma/client');const p=new P();b.hash('YENI_SIFRE',10).then(h=>p.user.upsert({where:{email:'owner@erhanflowers.com'},update:{passwordHash:h},create:{email:'owner@erhanflowers.com',passwordHash:h,role:'OWNER',name:'Erhan'}})).then(u=>{console.log('OK',u.email);p.\$disconnect()})"
```

## Hetzner Konsol Sorunları

- Alt çizgi `_` → tire `-` olarak yazılıyor olabilir
- Boru `|` karakteri çalışmayabilir
- Çözüm: inline node -e ile JavaScript çalıştır

## SSH Bağlantısı (PowerShell'den)

```powershell
ssh -i "C:\Users\Erhan Flowers\.ssh\github_actions" root@77.42.122.169
```

## Önemli Dosyalar

| Dosya | Açıklama |
|---|---|
| `backend/src/products/products.service.ts` | broadcastPriceStock, broadcastAll |
| `backend/src/integrations/adapters/trendyol.adapter.ts` | Trendyol pushPrice |
| `backend/src/integrations/adapters/n11.adapter.ts` | N11 pushPrice |
| `backend/src/integrations/adapters/hepsiburada.adapter.ts` | HB pushPrice |
| `backend/src/production-costs/production-costs.service.ts` | Maliyet onay + broadcast |
| `backend/src/integrations/services/order-sync.service.ts` | 15dk cron, markMissingAsDelivered |
| `backend/src/sales/sales.service.ts` | createSale, completeSale (force), searchProducts, proof photos |
| `backend/src/sales/sales.controller.ts` | /sales endpoint'leri |
| `backend/src/stock-cards/stock-cards.service.ts` | mergeStockCards |
| `frontend/src/app/hizli-satis/page.tsx` | Hızlı dükkan satışı |
| `frontend/src/app/staff/orders/page.tsx` | Personel sipariş ekranı (PWA) |
| `frontend/src/app/staff/photo-archive/page.tsx` | Fotoğraf arşivi |
| `frontend/src/app/stock-cards/merge/page.tsx` | Stok kartı birleştirme |
| `frontend/src/app/products/page.tsx` | Ürünler sayfası + toplu gönderim butonu |
| `frontend/src/app/integrations/sku-mapping/page.tsx` | SKU eşleştirme |
| `frontend/src/components/AdminShell.tsx` | Nav menüsü, route izinleri |
| `frontend/public/manifest.json` | PWA manifest (start_url: /staff/orders) |

## Kritik Teknik Notlar

### Sales (Satış) Sistemi
- `createSale` zorunlu alan: **`clientRequestId`** — her çağrıda unique string gönderilmeli (idempotency için)
- `completeSale(id, userId, { force: true })` — stok yetersiz olsa da tamamlar, negatife gidebilir
- Hızlı satış akışı: `POST /sales` → `POST /sales/:id/complete` (force: true) → stok anında düşer
- `searchProducts()` fiyat önceliği: `productCostDraft.salePrice` → `trendyolSalePrice` → `stockCard.salePrice` → `stockCard.purchasePrice` → 0

### Proof Photos (Kanıt Fotoğrafları)
- Depolama: `uploads/proof-photos/` klasörü, 90 gün saklama
- Çoklu yükleme: `POST /sales/:id/proof-photos` (FilesInterceptor, max 10 dosya, field adı: `files`)
- Arşiv arama: `GET /sales/proof-photos/archive?customerName=&saleNumber=&dateFrom=&dateTo=`
- Fotoğraf çekilince sipariş READY statüsüne geçer → personel ekranında "Kargo Bekleniyor" bölümüne taşınır
- **Büyük video parça parça** (11.2026): api.erhanflowers.com Cloudflare arkasında, ücretsiz planda **100 MB istek sınırı** → telefon videoları tek istekte reddediliyordu. Personel ekranı toplam > 80 MB ise 40 MB'lık parçalar: `POST /sales/proof-chunks/part` (multipart `uploadId`, `index`, `chunk`; `uploads/tmp-chunks/<uploadId>/`) → `POST /sales/proof-chunks/assemble` (`{uploadId,total,filename,orderId,web,photoType}`) birleştirip `saveProofPhotoAndMarkReady` / `saveWebOrderProofAndMarkReady`'ye verir. 1 günden eski yarım parçalar temizlenir. **Adlar bilerek `proof-upload/complete` değil**: aynı controller'da önce tanımlı `POST :id/complete` onu yutardı (`check-duplicate-routes.js` artık bu gölgelemeyi de yakalar)

### Telefondan Paylaş → ERP (12.2026)
- PWA `share_target` (`frontend/public/manifest.json`, action `POST /paylas-al`, dosya alanı `media`): Android'de WhatsApp grubundaki videoya basılı tut → Paylaş → "Erhan Flowers ERP". `public/sw.js` POST'u yakalar, dosyaları `caches('erp-share')`'e yazar → `/paylas` sayfası (STAFF/MANAGER izinli). SW yokken gelen POST'u `app/paylas-al/route.ts` `/paylas?err=sw`'ye yönlendirir. iPhone share_target desteklemez → sayfada "Video seç"
- Hedef: **Sipariş hazırlık videosu** (`GET /sales/share-search?q=` son 120 gün satış + web siparişi; yükleme `…/proof-photos?keepStatus=1` / chunk `assemble {keepStatus:true}` → durum değişmez, stok düşmez) veya **İade paketi videosu** (`/returns?q=` → `POST /returns/:id/videos`)
- Manifest değişikliği telefona yansısın diye uygulama kaldırılıp yeniden "Ana ekrana ekle" yapılmalı (Chrome WebAPK'yı geç günceller)

### Stok Kartı Birleştirme
- `POST /stock-cards/merge` — `{ sourceId, targetId }` — kaynak silinir, stok toplanır
- UI: `/stock-cards/merge`

### Personel Ekranı (PWA)
- URL: `/staff/orders`
- Telefona eklenebilir (PWA) — manifest.json'da start_url: /staff/orders
- Fotoğraf yüklenince sipariş otomatik READY olur, "Hazır — Kargo Bekleniyor" bölümüne geçer
- Bölümler: Aktif siparişler (CONFIRMED/PREPARING/IN_PRODUCTION) + Kargo Bekleniyor (READY)

### Git / Branch Stratejisi
- Geliştirme branch'i: `claude/product-cost-sync-vi8xzb` (veya yeni oturumda yeni branch)
- Her özellik için ayrı branch açılabilir, aynı anda paralel geliştirme yapılabilir
- PR oluşturduktan sonra `mcp__github__merge_pull_request` ile squash merge yap
- Branch reset gerekirse: `git checkout -B <branch> origin/main && git push --force-with-lease`

## Bugün Yapılanlar (18 Eylül 2026)

- [x] **Otomatik teslimat işaretleme**: Tüm platformlar (Trendyol, N11, HB) için 15dk cron'a `markMissingAsDelivered` eklendi
- [x] **Personel ekranı**: READY siparişler ayrı "Hazır — Kargo Bekleniyor" bölümüne taşındı
- [x] **PWA**: manifest.json start_url → /staff/orders, telefona yüklenebilir
- [x] **Fotoğraf arşivi**: 90 gün saklama, müşteri adı/tarih arama sayfası (`/staff/photo-archive`)
- [x] **Çoklu fotoğraf yükleme**: Aynı anda 2+ fotoğraf
- [x] **Hızlı satış URL düzeltmesi**: `/sales/products` → `/sales/products/search`
- [x] **Hızlı satış fiyat 0 sorunu**: `purchasePrice` fallback eklendi
- [x] **Hızlı satış clientRequestId**: Zorunlu alan eksikti, eklendi
- [x] **Anında stok düşümü**: Satış sonrası `/complete` çağrısı, `force: true` ile stok yetersizse de geçiyor
- [x] **Manuel adet girişi**: Hızlı satışta adet kutusuna doğrudan sayı yazılabiliyor
- [x] **Stok kartı birleştirme**: `POST /stock-cards/merge` + `/stock-cards/merge` UI sayfası

## Yapılacaklar / Açık Konular

- [ ] `/stock-cards/merge` sayfası 404 veriyor — deploy tamamlanınca tekrar dene (ya da `docker compose up -d --build frontend`)
- [ ] İki adet bambu yaprak stok kartını birleştir: `/stock-cards/merge` sayfasından yap
- [ ] Stok kartlarına satış fiyatı (`salePrice`) gir — şu an `purchasePrice` kullanılıyor fallback olarak
- [ ] EFT IBAN: gerçek IBAN sunucu `.env` dosyasına manuel eklenecek
- [ ] Push notification: personel siparişi hazır işaretleyince bildirim (henüz yapılmadı)
- [ ] SKU Mapping: Her platformdan Excel indir → SKU Mapping sayfasına yükle → "Tüm Ürünleri Platformlara Gönder"

## Teknoloji Stack

- **Backend:** NestJS, Prisma ORM, PostgreSQL
- **Frontend:** Next.js 14 (App Router), TailwindCSS
- **Deploy:** Docker Compose, Caddy (reverse proxy + SSL)
- **Hosting:** Hetzner Cloud
