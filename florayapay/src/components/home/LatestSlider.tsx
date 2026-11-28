import Link from 'next/link'
import { getProducts } from '@/lib/api/catalog'
import { ProductTile } from '@/components/product/ProductTile'
import { AutoScrollRow } from './AutoScrollRow'

/** Ana sayfa: Son Eklenenler — en yeni ürünler otomatik kayan şeritte */
export async function LatestSlider() {
  const res = await getProducts({ page: 1, limit: 40, sort: 'newest' }).catch(() => null)
  const items = (res?.products ?? []).filter((p) => p.inStock && !p.priceOnRequest).slice(0, 20)
  if (items.length < 4) return null

  return (
    <section className="py-5 md:py-10 bg-[#F4F2EC]" aria-labelledby="latest-slider-heading">
      <div className="max-w-screen-2xl mx-auto px-4">
        <div className="flex items-end justify-between mb-3 md:mb-5">
          <h2 id="latest-slider-heading" className="text-base md:text-2xl font-semibold text-[#0D1510]">
            ✨ Son Eklenenler
          </h2>
          <Link href="/urunler?sirala=newest" className="text-[#5C7A62] font-semibold text-xs md:text-sm hover:underline">
            Tümü →
          </Link>
        </div>
        <AutoScrollRow label="Son eklenen ürünler">
          {items.map((product) => (
            <li key={product.id} className="snap-start flex-shrink-0 w-[160px] sm:w-[190px] lg:w-[210px]">
              <ProductTile product={product} topLabel="YENİ" />
            </li>
          ))}
        </AutoScrollRow>
      </div>
    </section>
  )
}
