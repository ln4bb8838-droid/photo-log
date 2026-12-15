// このファイルはビルド時に vite.config.ts が埋め込みを行い dist/sw.js として書き出す。
// 外部へは何も送らない。アプリ自身のファイルをキャッシュしてオフラインで起動できるようにするだけ。
const VERSION = '__VERSION__';
const FILES = __FILES__;
const CACHE = 'photo-log-' + VERSION;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k.startsWith('photo-log-') && k !== CACHE).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => {
      if (hit) return hit;
      return fetch(req).catch(() =>
        req.mode === 'navigate' ? caches.match('./') : Response.error(),
      );
    }),
  );
});
