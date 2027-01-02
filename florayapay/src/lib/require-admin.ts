import { cookies } from 'next/headers'
import { ADMIN_COOKIE, isValidAdminSession } from './admin-session'

export async function isAdmin(): Promise<boolean> {
  const jar = await cookies()
  return isValidAdminSession(jar.get(ADMIN_COOKIE)?.value)
}

/**
 * Her yönetim server action'ının İLK satırı olmalı. Middleware sadece /admin sayfa adreslerini korur;
 * server action'lar /admin/login dahil herhangi bir adrese gönderilen istekle de çağrılabilir.
 */
export async function requireAdmin(): Promise<void> {
  if (!(await isAdmin())) throw new Error('Yetkisiz: yönetim oturumu gerekli')
}
