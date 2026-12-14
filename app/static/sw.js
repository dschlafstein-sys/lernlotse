// Lernlotse – Offline-Hülle. Die App-Dateien werden zwischengespeichert,
// die Daten selbst kommen vom Server (und aus dem lokalen Zwischenspeicher der App).
const CACHE = 'lernlotse-v10';
const SHELL = ['/', '/static/app.css?v=10', '/static/i18n-es.js?v=10', '/static/app.js?v=10', '/static/pse.json', '/manifest.webmanifest',
  '/static/icons/icon-192.png', '/static/icons/icon-512.png', '/static/icons/apple-touch-icon.png', '/static/icons/favicon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  // erst Netz, dann Zwischenspeicher – so kommen Updates sofort an
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const cp = r.clone(); caches.open(CACHE).then(c => c.put(e.request, cp)); }
    return r;
  }).catch(() => caches.match(e.request).then(r => r || caches.match('/'))));
});
