// Yeni sürüm hemen devreye girsin (paylaşım hedefi için)
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

/**
 * Telefonda Paylaş → "Erhan Flowers ERP" (manifest share_target): WhatsApp vb.'den gelen video/fotoğraflar
 * önbelleğe yazılır, /paylas sayfası siparişi seçtirip yükler.
 */
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'POST' || url.pathname !== '/paylas-al') return;
  event.respondWith((async () => {
    try {
      const form = await event.request.formData();
      const files = form.getAll('media').filter((f) => f && typeof f !== 'string');
      const cache = await caches.open('erp-share');
      for (const k of await cache.keys()) await cache.delete(k);
      let i = 0;
      for (const f of files) {
        await cache.put(`/__shared/${i}`, new Response(f, {
          headers: { 'Content-Type': f.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(f.name || `paylasim-${i}`) },
        }));
        i += 1;
      }
      const text = [form.get('title'), form.get('text')].filter((x) => typeof x === 'string' && x).join(' ');
      return Response.redirect(`/paylas?n=${i}${text ? `&t=${encodeURIComponent(text.slice(0, 200))}` : ''}`, 303);
    } catch (e) {
      return Response.redirect('/paylas?err=1', 303);
    }
  })());
});

self.addEventListener('push', (event) => {
  if (!event.data) return;
  let data = {};
  try { data = event.data.json(); } catch { data = { title: 'Bildirim', body: event.data.text() }; }

  event.waitUntil(
    self.registration.showNotification(data.title || 'ERP Bildirimi', {
      body: data.body || '',
      icon: data.icon || '/icons/icon-192x192.png',
      badge: data.badge || '/icons/badge-72x72.png',
      data: { url: data.url || '/' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || '/';
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url.includes(self.location.origin) && 'focus' in client) {
          client.navigate(url);
          return client.focus();
        }
      }
      if (clients.openWindow) return clients.openWindow(url);
    })
  );
});
