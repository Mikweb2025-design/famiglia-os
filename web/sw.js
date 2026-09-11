const C = 'famiglia-os-v1';
self.addEventListener('install', (e) => { e.waitUntil(caches.open(C).then(c => c.addAll(['/', '/wall.html']))); });
self.addEventListener('fetch', (e) => {
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).catch(() => caches.match('/'))));
});
