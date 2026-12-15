/* Admissions CRM service worker: static assets are cached so the app opens fast and shows a clear
   offline page instead of a browser error. Data is never cached — a stale lead list is worse
   than none, and nothing with personal data is stored by this worker. */
const CACHE = 'crm-static-v1';
const OFFLINE = '/offline.html';
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll([OFFLINE, '/logo-128.png'])).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith('/_next/static/') || url.pathname.match(/\.(png|ico|svg|woff2?)$/)) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); return res; })));
    return;
  }
  if (req.mode === 'navigate') e.respondWith(fetch(req).catch(() => caches.match(OFFLINE)));
});
self.addEventListener('push', (e) => {
  const d = (() => { try { return e.data.json(); } catch { return {}; } })();
  // The text carries no names, numbers or emails — a lock screen is not a safe place for them.
  e.waitUntil(self.registration.showNotification(d.title || 'Admissions CRM', { body: d.body || 'Open the app to see what needs you.', icon: '/logo-128.png', data: { url: d.url || '/notifications' } }));
});
self.addEventListener('notificationclick', (e) => { e.notification.close(); e.waitUntil(clients.openWindow(e.notification.data.url)); });
