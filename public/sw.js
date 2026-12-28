const CACHE = 'odin-shell-dev';
// Derived from the registration scope so the worker works under a sub-path such as /Odin/.
const BASE = new URL(self.registration.scope).pathname.replace(/\/$/, '');
const PRECACHE = ['/', '/manifest.webmanifest', '/odin-mark.png', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png', '/og.png', '/bullets.json'].map((p) => BASE + p);
// The bullet catalogue is meant to be edited and replaced, so it must not be trapped behind the
// cache-first rule that serves the immutable app shell. Network first, cache as the offline copy.
const NETWORK_FIRST = [BASE + '/bullets.json'];
// Map pieces the shooter has looked at or saved. Kept across app updates.
const MAP_CACHE = 'odin-map-v1';
const MAP_ORIGIN = 'https://basemap.nationalmap.gov';
const MAP_LIMIT = 1500;

function mapTile(request) {
  return caches.open(MAP_CACHE).then((cache) => cache.match(request.url).then((cached) => cached || fetch(request.url, { mode: 'cors' }).then((response) => {
    if (!response.ok) return response;
    return cache.put(request.url, response.clone())
      .then(() => cache.keys())
      .then((keys) => Promise.all(keys.slice(0, Math.max(0, keys.length - MAP_LIMIT)).map((key) => cache.delete(key))))
      .catch(() => undefined)
      .then(() => response);
  }).catch(() => fetch(request))));
}

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE && key !== MAP_CACHE).map((key) => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  if (new URL(event.request.url).origin === MAP_ORIGIN) { event.respondWith(mapTile(event.request)); return; }
  if (new URL(event.request.url).origin !== self.location.origin) return;
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).then((response) => {
      const copy = response.clone(); caches.open(CACHE).then((cache) => cache.put(BASE + '/', copy)); return response;
    }).catch(() => caches.match(BASE + '/')));
    return;
  }
  if (NETWORK_FIRST.includes(new URL(event.request.url).pathname)) {
    event.respondWith(fetch(event.request).then((response) => {
      if (response.ok) { const copy = response.clone(); caches.open(CACHE).then((cache) => cache.put(event.request, copy)); }
      return response;
    }).catch(() => caches.match(event.request)));
    return;
  }
  event.respondWith(caches.match(event.request).then((cached) => cached || fetch(event.request).then((response) => {
    // Copy before the page starts reading the reply, or there is nothing left to save.
    if (response.ok) { const copy = response.clone(); caches.open(CACHE).then((cache) => cache.put(event.request, copy)); }
    return response;
  })));
});
