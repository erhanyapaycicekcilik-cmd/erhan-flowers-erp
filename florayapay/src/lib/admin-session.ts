// Site yönetim paneli oturumu. SADECE sunucu tarafında kullanın (middleware / server action / route handler).
// Çerezde şifre değil, süreli ve imzalı bir anahtar durur. Web Crypto: hem middleware (edge) hem Node'da çalışır.
export const ADMIN_COOKIE = 'admin_auth'
export const ADMIN_SESSION_SECONDS = 60 * 60 * 24 * 7

// Eskiden kodda yazan varsayılan şifre; herkes bilebileceği için canlıda hiçbir zaman kabul edilmez
const LEAKED_DEFAULT = 'erhan2024'

/** Panel şifresi (FLORAYAPAY_ADMIN_PASSWORD). Tanımlı değilse '' döner → giriş ERP sistem sahibi şifresiyle yapılır. */
export function adminPassword(): string {
  const value = (process.env.ADMIN_PASSWORD || '').trim()
  return value === LEAKED_DEFAULT && process.env.NODE_ENV === 'production' ? '' : value
}

function signingKey(): string {
  const secret = (process.env.REVALIDATE_SECRET || process.env.SITE_INTERNAL_KEY || process.env.TAMI_SECRET_KEY || '').trim()
  const password = adminPassword()
  if (!secret && !password) return process.env.NODE_ENV === 'production' ? '' : 'yerel-gelistirme'
  // Şifre değişince eski oturumlar geçersiz olur
  return `admin-session|${secret}|${password}`
}

async function sign(value: string, key: string): Promise<string> {
  const enc = new TextEncoder()
  const cryptoKey = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const mac = await crypto.subtle.sign('HMAC', cryptoKey, enc.encode(value))
  return Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, '0')).join('')
}

export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export async function createAdminSession(): Promise<string | null> {
  const key = signingKey()
  if (!key) return null
  const expires = String(Date.now() + ADMIN_SESSION_SECONDS * 1000)
  return `${expires}.${await sign(expires, key)}`
}

export async function isValidAdminSession(cookie?: string | null): Promise<boolean> {
  const key = signingKey()
  if (!key || !cookie) return false
  const [expires, mac] = cookie.split('.')
  if (!/^\d+$/.test(expires || '') || !mac || Number(expires) < Date.now()) return false
  return safeEqual(mac, await sign(expires, key))
}
