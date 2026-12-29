// The vault is an empty same-origin document. Serve it locally so large trip logs
// never become a Cookie request header on the static host.
self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener('fetch', (event) => {
  if (event.request.url === new URL('index.html', self.registration.scope).href) {
    event.respondWith(
      new Response('<!doctype html><title>Splitlog cookie storage</title>', {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
    );
  }
});
