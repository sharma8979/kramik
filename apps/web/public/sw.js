// Keeps the look of the app and one offline page, and shows messages that arrive while Kramik is closed.
// Answers from the API are never stored here: a turn, a price or a PIN always comes from the server.

// The build number is filled in by copy-standalone.mjs. During development nothing is kept.
const BUILD = '__BUILD__';
const KEEPS = !BUILD.startsWith('__');
const CACHE = `kramik-${BUILD}`;
const OFFLINE = '/offline';
const FILES = [
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
];

/** The offline page, in the language chosen now, with every file it needs. */
async function keepOfflinePage() {
  const page = await fetch(OFFLINE, { cache: 'reload' });
  if (!page.ok || page.redirected) throw new Error('The offline page did not load');
  const html = await page.clone().text();
  const assets = [...new Set(html.match(/\/_next\/static\/[^"'\\\s<>)]+/g))];
  const cache = await caches.open(CACHE);
  await cache.addAll([...assets, ...FILES]);
  await cache.put(OFFLINE, page);
}
/** Files under this address never change: a new version gets a new name. */
async function fromCache(request) {
  const known = await caches.match(request);
  if (known) return known;
  const res = await fetch(request);
  if (res.ok) {
    const cache = await caches.open(CACHE);
    await cache.put(request, res.clone());
  }
  return res;
}
/** Pages always come from the server. Without a connection the offline page says so, and can go back. */
async function pageOrOffline(request, url) {
  try {
    return await fetch(request);
  } catch {
    const offline = await caches.match(OFFLINE);
    if (!offline) return Response.error();
    if (url.pathname === OFFLINE) return offline;
    return Response.redirect(`${OFFLINE}?from=${encodeURIComponent(url.pathname + url.search)}`);
  }
}

self.addEventListener('install', (e) => {
  // Pages are not stored, so a new version can take over at once. Open pages then offer to reload.
  self.skipWaiting();
  if (KEEPS) e.waitUntil(keepOfflinePage());
});
self.addEventListener('activate', (e) =>
  e.waitUntil(
    (async () => {
      // A page still open from the version before may need its files.
      const old = (await caches.keys()).filter((k) => k.startsWith('kramik-') && k !== CACHE);
      await Promise.all((KEEPS ? old.slice(0, -1) : old).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener('fetch', (e) => {
  if (!KEEPS || e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (url.pathname.startsWith('/_next/static/')) e.respondWith(fromCache(e.request));
  else if (e.request.mode === 'navigate') e.respondWith(pageOrOffline(e.request, url));
  else if (FILES.includes(url.pathname)) e.respondWith(fromCache(e.request));
});
self.addEventListener('message', (e) => {
  if (e.data === 'build') e.ports[0]?.postMessage(BUILD);
  if (e.data === 'language' && KEEPS) e.waitUntil(keepOfflinePage().catch(() => undefined));
});

self.addEventListener('push', (e) => {
  let m = {};
  try {
    m = e.data ? e.data.json() : {};
  } catch {
    // Not one of ours; show the plain title below.
  }
  e.waitUntil(
    self.registration.showNotification(m.title || 'Kramik', {
      body: m.body || '',
      icon: '/icon-192.png',
      tag: m.url || 'kramik',
      renotify: true,
      data: { url: typeof m.url === 'string' && m.url.startsWith('/') ? m.url : '/notifications' },
    }),
  );
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/notifications', self.location.origin).href;
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((all) => {
      const open = all.find((c) => c.url === url);
      return open ? open.focus() : self.clients.openWindow(url);
    }),
  );
});
