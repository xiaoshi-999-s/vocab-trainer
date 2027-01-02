/* 词忆 · LexiMem Offline Service Worker (Network-First for App Shell) */
const CACHE_NAME = 'leximem-v4.0.0';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './assets/icon.svg',
  './css/style.css?v=4.0',
  './js/util.js?v=4.0',
  './js/fsrs.js?v=4.0',
  './js/db.js?v=4.0',
  './js/parser.js?v=4.0',
  './js/session.js?v=4.0',
  './js/qr.js?v=4.0',
  './js/sync.js?v=4.0',
  './js/data/sample.js?v=4.0',
  './js/data/textbook.js?v=4.0',
  './js/data/dict-cet.js',
  './js/app.js?v=4.0',
  './vendor/jszip.min.js',
  './vendor/pdf.min.js',
  './vendor/pdf.worker.min.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(req)
      .then((resp) => {
        if (resp && resp.status === 200) {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return resp;
      })
      .catch(() => caches.match(req))
  );
});
