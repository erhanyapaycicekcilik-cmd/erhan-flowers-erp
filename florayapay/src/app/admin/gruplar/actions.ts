'use server'
import { adminSecret } from '@/lib/admin-secret'
import { requireAdmin } from '@/lib/require-admin'

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8101'
const secret = () => adminSecret()

export async function createGroup(data: {
  name: string; description?: string; mainImage?: string; category?: string; subCategory?: string
}) {
  await requireAdmin()
  const res = await fetch(`${API_URL}/public/catalog/groups/admin/create?secret=${secret()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    cache: 'no-store',
  })
  if (!res.ok) return { error: `Hata (${res.status})` }
  return { ok: true, data: await res.json() }
}

export async function updateGroup(id: number, data: {
  name?: string; description?: string | null; mainImage?: string | null; videoUrl?: string | null;
  category?: string | null; subCategory?: string | null; isActive?: boolean
}) {
  await requireAdmin()
  const res = await fetch(`${API_URL}/public/catalog/groups/admin/${id}?secret=${secret()}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    cache: 'no-store',
  })
  if (!res.ok) return { error: `Hata (${res.status})` }
  return { ok: true }
}

export async function deleteGroup(id: number) {
  await requireAdmin()
  const res = await fetch(`${API_URL}/public/catalog/groups/admin/${id}?secret=${secret()}`, {
    method: 'DELETE',
    cache: 'no-store',
  })
  if (!res.ok) return { error: `Hata (${res.status})` }
  return { ok: true }
}

export async function addVariant(groupId: number, data: {
  sizeLabel?: string | null; potLabel?: string | null; potImage?: string | null;
  productId?: number | null; trendyolVariantId?: number | null; priceOverride?: number | null; sortOrder?: number
}) {
  await requireAdmin()
  const res = await fetch(`${API_URL}/public/catalog/groups/admin/${groupId}/variants?secret=${secret()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    cache: 'no-store',
  })
  if (!res.ok) return { error: `Hata (${res.status})` }
  return { ok: true, data: await res.json() }
}

export async function updateVariant(variantId: number, data: {
  sizeLabel?: string | null; potLabel?: string | null; priceOverride?: number | null; isActive?: boolean; sortOrder?: number
}) {
  await requireAdmin()
  const res = await fetch(`${API_URL}/public/catalog/groups/admin/variants/${variantId}?secret=${secret()}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    cache: 'no-store',
  })
  if (!res.ok) return { error: `Hata (${res.status})` }
  return { ok: true }
}

export async function deleteVariant(variantId: number) {
  await requireAdmin()
  const res = await fetch(`${API_URL}/public/catalog/groups/admin/variants/${variantId}?secret=${secret()}`, {
    method: 'DELETE',
    cache: 'no-store',
  })
  if (!res.ok) return { error: `Hata (${res.status})` }
  return { ok: true }
}

export async function searchProducts(q: string) {
  await requireAdmin()
  const res = await fetch(
    `${API_URL}/public/catalog/groups/admin/search/products?q=${encodeURIComponent(q)}&secret=${secret()}`,
    { cache: 'no-store' }
  )
  if (!res.ok) return { products: [], variants: [] }
  return res.json()
}

/** Grup detayını yönetim için getir — anahtar sunucuda kalır */
export async function getGroupAdmin(id: number) {
  await requireAdmin()
  const res = await fetch(`${API_URL}/public/catalog/groups/admin/${id}?secret=${encodeURIComponent(secret())}`, { cache: 'no-store' })
  return res.ok ? res.json() : null
}
