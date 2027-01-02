// Offline shell: app files come from the network when online (so updates show up
// right away) and from the cache when offline. Forecast requests are never cached here.
const CACHE = 'powdercast-v20';
const SHELL = ['./', 'index.html', 'css/style.css?v=20', 'js/app.js?v=20', 'js/lfm.js?v=20', 'js/api.js?v=20', 'js/snow.js?v=20', 'js/resorts.js', 'js/obs.js?v=20', 'js/rank.js?v=20', 'js/map.js', 'data/snotel.json',
  'data/resorts.json', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png'];

self.addEventListener('install', (e) => {
  // A new cache name alone can still populate the shell from the HTTP cache.
  const requests = SHELL.map((path) => new Request(path, { cache: 'reload' }));
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(requests)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.endsWith('/data/lfm.json')) return;
  const code = ['document', 'script', 'style'].includes(e.request.destination);
  e.respondWith(fetch(e.request, code ? { cache: 'no-cache' } : {}).then((res) => {
    if (res.ok) {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
    }
    return res;
  }).catch(() => caches.match(e.request)));
});
