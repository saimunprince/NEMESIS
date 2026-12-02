// Jarvis phone page: shows the notifications the PC sends ("Hear from Jarvis").
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data ? event.data.text() : '' }; }
  const title = String(data.title || 'Jarvis').slice(0, 60);
  const body = String(data.body || '').slice(0, 300);
  event.waitUntil(self.registration.showNotification(title, { body, icon: './logo.png', badge: './emblem.png', tag: 'jarvis-' + (data.at || Date.now()) }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (open.length) return open[0].focus();
    return self.clients.openWindow('./');
  })());
});
