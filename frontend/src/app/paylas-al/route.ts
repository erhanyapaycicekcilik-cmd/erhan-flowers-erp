/** Uygulamanın arka plan servisi henüz yüklenmeden paylaşım gelirse: dosya alınamaz, kullanıcıyı bilgilendir */
export async function POST() {
  return new Response(null, { status: 303, headers: { Location: '/paylas?err=sw' } })
}
