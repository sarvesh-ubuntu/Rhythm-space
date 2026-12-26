const CACHE_NAME = 'rymspace-shell-v28';

const APP_SHELL = [
  './index.html',
  './login.html',
  './editor.html',
  './css/style.css',
  './css/auth.css',
  './css/dashboard.css',
  './js/theme.js',
  './js/engine.js?v=6.13-notation',
  './js/playback.js',
  './js/musicxml.js',
  './js/app.js',
  './js/auth.js',
  './js/sheets-api.js',
  './manifest.json',
  './fonts/Bravura.woff2',
  './icon-192.png',
  './shortcuts.html',
];

self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache =>
      Promise.all(APP_SHELL.map(url => cache.add(url).catch(err => console.warn('[sw] Cache failed:', url, err))))
    )
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  if (event.request.mode === 'navigate') {
    event.respondWith(handleNavigate(event.request));
    return;
  }
  event.respondWith(handleRequest(event.request));
});

async function handleNavigate(req) {
  try {
    return await fetch(req);
  } catch (_) {
    return (await caches.match(req))
      || (await caches.match('./index.html'))
      || new Response('Offline', { status: 503, statusText: 'Service Unavailable', headers: { 'Content-Type': 'text/plain' } });
  }
}

async function handleRequest(req) {
  const cached = await caches.match(req);
  try {
    const res = await fetch(req);
    if (res?.ok) {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(req, res.clone());
    }
    return res;
  } catch (_) {
    return cached || new Response('Offline', { status: 503, statusText: 'Service Unavailable', headers: { 'Content-Type': 'text/plain' } });
  }
}
