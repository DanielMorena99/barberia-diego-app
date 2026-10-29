// Diego Barber Service Worker v5.0 - Auto-refresh & Cache Purge
const SW_VERSION = '5.0';

self.addEventListener('install', (event) => {
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
            .then(() => self.clients.claim())
            .then(() => self.clients.matchAll({ type: 'window' }))
            .then((windowClients) => {
                windowClients.forEach((client) => {
                    try {
                        if (client.url && 'navigate' in client) {
                            client.navigate(client.url);
                        }
                    } catch (e) { }
                });
            })
    );
});

// Requisito mínimo de PWA sin cachear respuestas para tener siempre horarios en tiempo real
self.addEventListener('fetch', (event) => {
    // Red directa sin caché
});
