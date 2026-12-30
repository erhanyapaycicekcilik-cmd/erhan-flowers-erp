import type { Metadata } from 'next'
import { Header } from '@/components/layout/Header'
import { Footer } from '@/components/layout/Footer'
import { readSiteConfig } from '@/lib/site-config'

export const metadata: Metadata = {
  title: 'Ödeme Koşulları',
  description: 'Erhan Flowers ödeme yöntemleri ve güvenli alışveriş koşulları.',
}

const methods = [
  {
    icon: '💳',
    title: 'Kredi Kartı',
    desc: 'Visa, Mastercard ve American Express ile 3D Secure güvenli ödeme.',
  },
  {
    icon: '🏦',
    title: 'Banka Kartı (Debit)',
    desc: 'Tüm banka kartlarıyla tek çekim ödeme yapabilirsiniz.',
  },
  {
    icon: '🔄',
    title: 'Havale / EFT',
    desc: 'Banka havalesi veya EFT ile ödeme. Ödeme yapıldıktan sonra dekontu WhatsApp\'a iletmeniz yeterlidir; siparişiniz aynı gün işleme alınır.',
  },
  {
    icon: '🚪',
    title: 'Kapıda Ödeme',
    desc: 'Nakit veya banka kartı ile kapıda ödeme seçeneği mevcuttur. Kapıda ödeme için +15 TL hizmet bedeli uygulanır.',
  },
]

const rules = [
  'Tüm ödemeler Türk Lirası (TL) cinsinden gerçekleştirilir.',
  'SSL sertifikası ile şifrelenmiş güvenli ödeme altyapısı kullanılmaktadır.',
  'Kredi kartı bilgileriniz sistemimizde saklanmaz.',
  'Sipariş tutarı, ödeme onaylandıktan sonra kartınızdan tahsil edilir.',
  'Ödeme onaylanamadığında sipariş otomatik iptal edilir; ücret alınmaz.',
  'Fatura, sipariş kargoya verilmeden önce e-posta ile iletilir.',
  'Kurumsal alışverişlerde e-fatura kesilir; fatura bilgilerinizi sipariş notuna ekleyin.',
]

// Taksit ayarı yönetimden değişince sayfa hemen uysun
export const dynamic = 'force-dynamic'

export default function OdemeKosullariPage() {
  const cfg = readSiteConfig()
  const taksit = cfg.tamiAktif && cfg.taksit3Aktif
  const minTutar = Number(cfg.taksit3MinTutar) || 0
  return (
    <>
      <Header />
      <main className="max-w-3xl mx-auto px-4 py-16">
        <h1 className="font-display text-4xl font-light text-gray-900 mb-2">Ödeme Koşulları</h1>
        <p className="text-gray-500 mb-10 text-sm">Son güncelleme: Eylül 2026</p>

        {/* Ödeme yöntemleri */}
        <section className="mb-12">
          <h2 className="text-lg font-semibold text-gray-900 mb-6 pb-2 border-b border-gray-200">
            Kabul Edilen Ödeme Yöntemleri
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {methods.map((m) => (
              <div key={m.title} className="border border-gray-200 rounded-xl p-5">
                <div className="text-2xl mb-2">{m.icon}</div>
                <h3 className="font-semibold text-gray-900 mb-1">{m.title}</h3>
                <p className="text-sm text-gray-600 leading-relaxed">{m.desc}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Kurallar */}
        <section className="mb-12">
          <h2 className="text-lg font-semibold text-gray-900 mb-4 pb-2 border-b border-gray-200">
            Genel Ödeme Kuralları
          </h2>
          <ul className="space-y-2.5">
            {rules.map((rule, i) => (
              <li key={i} className="flex gap-3 text-gray-700 text-sm leading-relaxed">
                <span className="mt-1 flex-shrink-0 w-4 h-4 rounded-full bg-flora-100 text-flora-600 flex items-center justify-center text-[10px] font-bold">✓</span>
                {rule}
              </li>
            ))}
          </ul>
        </section>

        {taksit && (
          <section className="mb-12">
            <h2 className="text-lg font-semibold text-gray-900 mb-4 pb-2 border-b border-gray-200">Peşin Fiyatına 3 Taksit</h2>
            <p className="text-sm text-gray-700 leading-relaxed">
              {minTutar > 0 ? `${new Intl.NumberFormat('tr-TR').format(minTutar)} TL ve üzeri siparişlerde, ` : ''}taksite uygun kredi kartlarıyla vade farkı ödemeden 3 taksit yapabilirsiniz.
              Ödeme sayfasında kart numaranızı yazdığınızda seçenek görünür. Banka kartları ve taksite kapalı kartlarda ödeme tek çekim alınır.
            </p>
          </section>
        )}

        <div className="bg-flora-50 border border-flora-200 rounded-2xl p-6">
          <h3 className="font-semibold text-flora-800 mb-1">🔒 Güvenli Alışveriş</h3>
          <p className="text-sm text-flora-700">
            Tüm ödemeler 256-bit SSL şifrelemesiyle korunmaktadır. Kart bilgileriniz hiçbir şekilde sunucularımızda saklanmaz.
            Sorun yaşarsanız: <a href="tel:+905446546220" className="underline">0544 654 62 20</a>
          </p>
        </div>
      </main>
      <Footer />
    </>
  )
}
