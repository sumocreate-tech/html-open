// なんでもビューア Service Worker
// 1) 選んだファイルを ./vfs/<セッションID>/... というURLで配信する（HTMLの中のCSS・画像・JSが相対パスで読める）
// 2) アプリ本体と表示用ライブラリをキャッシュして、オフラインでも開けるようにする

const VFS_CACHE = 'vfs-files';
const APP_CACHE = 'nandemo-app-v1';
const CDN_HOSTS = ['cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'cdn.sheetjs.com'];
const VFS_PREFIX = new URL('./vfs/', self.registration.scope).pathname;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('nandemo-app-') && k !== APP_CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

// ページ側と同じルールでパスを正規化（日本語・空白・記号の表記ゆれを吸収）
function canonical(rest) {
  return rest.split('/').map(seg => {
    let d = seg;
    try { d = decodeURIComponent(seg); } catch (_) {}
    return encodeURIComponent(d);
  }).join('/');
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);

  if (url.origin === location.origin && url.pathname.startsWith(VFS_PREFIX)) {
    e.respondWith(serveVfs(url, req));
    return;
  }
  if (req.method !== 'GET') return;
  if (url.origin === location.origin) {
    e.respondWith(networkFirst(req));
  } else if (CDN_HOSTS.includes(url.hostname)) {
    e.respondWith(cacheFirst(req));
  }
});

async function serveVfs(url, req) {
  const cache = await caches.open(VFS_CACHE);
  const base = location.origin + VFS_PREFIX + canonical(url.pathname.slice(VFS_PREFIX.length));
  let res = await cache.match(base, { ignoreSearch: true });
  if (!res && base.endsWith('/')) res = await cache.match(base + 'index.html');
  if (!res && !base.endsWith('/')) res = await cache.match(base + '/index.html');
  if (!res) {
    return new Response('<!DOCTYPE html><meta charset="utf-8"><body style="font-family:sans-serif;padding:2em;color:#666">ファイルが見つかりません：' +
      decodeURIComponent(url.pathname.slice(VFS_PREFIX.length)).replace(/[<>&]/g, '') + '</body>',
      { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }

  // 動画・音声用に Range リクエストへ対応（Safariは必須）
  const range = req.headers.get('Range');
  if (range) {
    const blob = await res.blob();
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    const size = blob.size;
    let start = m && m[1] ? parseInt(m[1], 10) : 0;
    let end = m && m[2] ? parseInt(m[2], 10) : size - 1;
    if (m && !m[1] && m[2]) { start = Math.max(0, size - parseInt(m[2], 10)); end = size - 1; }
    end = Math.min(end, size - 1);
    if (start > end || start >= size) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    }
    return new Response(blob.slice(start, end + 1), {
      status: 206,
      headers: {
        'Content-Type': res.headers.get('Content-Type') || 'application/octet-stream',
        'Content-Range': `bytes ${start}-${end}/${size}`,
        'Content-Length': String(end - start + 1),
        'Accept-Ranges': 'bytes',
      },
    });
  }
  return res;
}

async function networkFirst(req) {
  const cache = await caches.open(APP_CACHE);
  try {
    const res = await fetch(req);
    if (res && res.ok) cache.put(req, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    throw err;
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(APP_CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone());
  return res;
}
