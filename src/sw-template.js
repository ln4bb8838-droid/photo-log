// このファイルはビルド時に vite.config.ts が埋め込みを行い dist/sw.js として書き出す。
// 外部へは何も送らない。アプリ自身のファイルをキャッシュしてオフラインで起動できるようにするだけ。
const VERSION = '__VERSION__';
const FILES = __FILES__;
const CACHE = 'photo-log-' + VERSION;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // ブラウザの HTTP キャッシュ（GitHub Pages は10分）を通さず、必ずサーバーから新しい版を取る。
      // 通すと、公開直後に古い index.html が新しいキャッシュに入ってしまう
      .then((cache) => cache.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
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

self.addEventListener('message', (event) => {
  if (event.data === 'skipWaiting') self.skipWaiting();
});

/** ページ本体（index.html）はネットワーク優先。つながらない・遅いときだけキャッシュを使う */
async function navigate(req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await Promise.race([
      fetch(req, { cache: 'no-store' }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000)),
    ]);
    if (res.ok) return res;
    throw new Error('status ' + res.status);
  } catch {
    return (await cache.match('./')) || (await cache.match('index.html')) || Response.error();
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    event.respondWith(navigate(req));
    return;
  }
  // それ以外（名前にハッシュが入った JS・CSS、アイコンなど）はキャッシュ優先
  event.respondWith(caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req)));
});
