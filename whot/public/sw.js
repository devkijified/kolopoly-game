/* Whot by Kolopoly — App Shell Service Worker */
const SW_VERSION = '__WHOT_SW_VERSION__';
const CACHE_PREFIX = 'whot-shell-';
const CACHE_NAME = CACHE_PREFIX + SW_VERSION;

const PRECACHE_URLS = [
  '/',
  '/manifest.webmanifest',
  '/style.css?v=20261224b',
  '/gaps.css?v=20261224b',
  '/voice.css?v=20261224b',
  '/banners.css?v=20261224b',
  '/app.js?v=20261224b',
  '/gaps.js?v=20261224b',
  '/voice.js?v=20261224b',
  '/banners.js?v=20261224b',
  '/icons/icon-192.png',
  '/icons/apple-touch-icon-180.png',
  '/fonts/fredoka-variable.woff2',
  '/fonts/poppins-400.woff2',
  '/fonts/poppins-500.woff2',
  '/fonts/poppins-600.woff2',
];

const PAYMENT_PARAMS = ['reference', 'trxref', 'fund', 'paystack'];

function shouldBypass(url, req) {
  if (!req || req.method !== 'GET') return true;
  if (req.mode === 'websocket') return true;
  if (url.origin !== self.location.origin) return true;
  if (req.headers && req.headers.has('authorization')) return true;

  const p = url.pathname;
  if (p === '/sw.js') return true;
  if (p === '/api' || p.startsWith('/api/')) return true;
  if (p === '/ws' || p.startsWith('/ws/')) return true;
  if (p === '/admin' || p.startsWith('/admin/')) return true;
  if (p === '/admin.js' || p === '/admin-banners.js' || p === '/admin.css') return true;
  if (p === '/install' || p.startsWith('/install/')) return true;
  if (p.startsWith('/pay') || p.startsWith('/callback') || p.startsWith('/webhook')) return true;

  for (let i = 0; i < PAYMENT_PARAMS.length; i++) {
    if (url.searchParams.has(PAYMENT_PARAMS[i])) return true;
  }
  return false;
}

function isStaticAsset(pathname) {
  return (
    pathname.startsWith('/fonts/') ||
    pathname.startsWith('/icons/') ||
    pathname.startsWith('/splash/') ||
    pathname.startsWith('/vendor/') ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/og.jpg' ||
    /\.(css|js|woff2?|png|jpe?g|svg|webmanifest)$/i.test(pathname)
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.allSettled(
      PRECACHE_URLS.map((u) => cache.add(new Request(u, { cache: 'reload' })).catch(() => {}))
    );
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME)
        .map((k) => caches.delete(k))
    );
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  let url;
  try {
    url = new URL(req.url);
  } catch (e) {
    return;
  }

  if (shouldBypass(url, req)) return;

  // Network-first for HTML navigations so merges/deploys land within one reload.
  if (req.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const res = await fetch(req.url, { cache: 'no-store', credentials: 'same-origin' });
        if (res && res.ok && res.type === 'basic') {
          const ct = res.headers.get('content-type') || '';
          if (ct.includes('text/html')) {
            cache.put('/', res.clone()).catch(() => {});
          }
        }
        return res;
      } catch (err) {
        const cached = await cache.match('/');
        if (cached) return cached;
        throw err;
      }
    })());
    return;
  }

  // Stale-while-revalidate for static app-shell assets.
  if (isStaticAsset(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(req);
      const networkPromise = fetch(req).then((res) => {
        if (res && res.ok && res.type === 'basic') {
          cache.put(req, res.clone()).catch(() => {});
        }
        return res;
      }).catch(() => null);

      if (cached) {
        event.waitUntil(networkPromise);
        return cached;
      }
      const fresh = await networkPromise;
      if (fresh) return fresh;
      return fetch(req);
    })());
  }
});

// Web Push: wallet top-up alerts arrive even when the app is closed.
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = { body: event.data ? event.data.text() : '' }; }
  const title = data.title || 'Whot';
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: data.tag || 'whot-wallet',
    data: { url: data.url || '/' }
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin).href;
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      try {
        if (new URL(c.url).origin !== self.location.origin) continue;
        // Go to the table the alert is about, unless a game is open on that screen.
        const here = new URL(c.url).pathname;
        const busy = /^\/r\//.test(here) && here !== new URL(target).pathname;
        if ('navigate' in c && !busy && here !== new URL(target).pathname) {
          try { const n = await c.navigate(target); if (n && 'focus' in n) return await n.focus(); } catch (e) {}
        }
        if ('focus' in c) return await c.focus();
      } catch (e) {}
    }
    if (self.clients.openWindow) return self.clients.openWindow(target);
  })());
});
