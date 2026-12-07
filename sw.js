const CACHE_NAME = 'caduca2-pwa-v12';

// Imprescindibles: si fallan, la instalación falla y se conserva el SW/caché anterior
const CORE_ASSETS = ['./index.html', './manifest.json'];
// Opcionales: si alguno falta no se rompe nada
const OPTIONAL_ASSETS = [
  './icon.svg',
  './icon-180.png',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './favicon.ico'
];

// Chrome rechaza (ERR_FAILED) responder a una navegación con una respuesta "redirected".
// Se reconstruye como respuesta limpia.
async function clean(res) {
  if (!res || !res.redirected) return res;
  const body = await res.blob();
  return new Response(body, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers
  });
}

function cacheable(res, url) {
  return (
    res &&
    res.status === 200 &&
    !res.redirected &&
    (url.origin === self.location.origin ||
      url.hostname.includes('gstatic.com') ||
      url.hostname.includes('fonts.'))
  );
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      // Imprescindibles (sin atajos de caché HTTP); si fallan, se rechaza la instalación
      await Promise.all(
        CORE_ASSETS.map((u) => cache.add(new Request(u, { cache: 'reload' })))
      );
      // './' es la misma página que index.html
      const idx = await cache.match('./index.html');
      if (idx) await cache.put('./', idx.clone());
      await Promise.all(OPTIONAL_ASSETS.map((u) => cache.add(u).catch(() => {})));
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const current = await caches.open(CACHE_NAME);
      // Solo se borran cachés antiguas si la nueva está completa
      if (await current.match('./index.html')) {
        const keys = await caches.keys();
        await Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)));
      }
      await self.clients.claim();
    })()
  );
});

async function matchApp() {
  return (
    (await caches.match('./index.html', { ignoreSearch: true })) ||
    (await caches.match('./', { ignoreSearch: true })) ||
    (await caches.match('index.html', { ignoreSearch: true }))
  );
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // No interceptar Firestore, Firebase Auth ni API Gemini
  if (
    (url.hostname.includes('googleapis.com') && !url.hostname.includes('fonts.googleapis.com')) ||
    url.hostname.includes('firebaseio.com') ||
    url.hostname.includes('firebaseapp.com')
  ) {
    return;
  }

  // Navegación: OFFLINE-FIRST. Se responde al instante desde caché (nunca se espera a la red,
  // que sin cobertura puede quedarse colgada y acabar en "No se puede acceder a este sitio web")
  // y se actualiza la copia en segundo plano.
  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cached = await matchApp();

        const update = fetch(req)
          .then(async (res) => {
            if (res && res.status === 200 && !res.redirected) {
              const cache = await caches.open(CACHE_NAME);
              await cache.put('./index.html', res.clone());
              await cache.put('./', res.clone());
            }
            return res;
          })
          .catch(() => null);

        if (cached) {
          event.waitUntil(update);
          return clean(cached);
        }

        const res = await update;
        if (res) return clean(res);
        return new Response('Sin conexión y sin copia local de la aplicación.', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      })()
    );
    return;
  }

  // Estáticos: Cache-First instantáneo + actualización silenciosa en segundo plano
  event.respondWith(
    (async () => {
      const cached = await caches.match(req, { ignoreSearch: true });

      const update = fetch(req)
        .then(async (res) => {
          if (cacheable(res, url)) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(req, res.clone());
          }
          return res;
        })
        .catch(() => null);

      if (cached) {
        event.waitUntil(update);
        return cached;
      }

      const res = await update;
      if (res) return res;
      if (req.destination === 'document') {
        const app = await matchApp();
        if (app) return clean(app);
      }
      return new Response('', { status: 504, statusText: 'Offline' });
    })()
  );
});
