// Shows messages that arrive while Kramik is closed. It stores nothing: turns and PINs always come from the server.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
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
      icon: '/icon.svg',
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
