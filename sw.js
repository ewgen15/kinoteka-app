// Service worker: оболонка network-first, кеш мініатюр постерів (frontend.md, PLAN.md «офлайн»).
// Кеш — лише кеш: джерело правди — сервер. /v1/* не чіпаємо (знімок живе в IndexedDB).
// Нова версія оболонки: підняти SHELL_VERSION; старі кеші `kinoteka-shell-*` і `kinoteka-thumbs-*` приберуться при активації.

const SHELL_VERSION = 'v1';
const SHELL_CACHE = `kinoteka-shell-${SHELL_VERSION}`;
const THUMBS_CACHE = 'kinoteka-thumbs-v1';
const THUMBS_LIMIT = 400;
const THUMB_PATH = /^\/img\/w342\/[A-Za-z0-9]+\.(?:jpg|png|svg)$/;

const SHELL_FILES = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/tokens.css',
  'css/base.css',
  'css/shell.css',
  'css/screens/library.css',
  'css/screens/browse.css',
  'css/screens/details.css',
  'css/screens/add.css',
  'css/screens/settings.css',
  'js/app.js',
  'js/api.js',
  'js/store.js',
  'js/ui.js',
  'js/library-filter.js',
  'js/sw-register.js',
  'js/screens/library.js',
  'js/screens/browse.js',
  'js/screens/details.js',
  'js/screens/add.js',
  'js/screens/settings.js',
  'icons/sprite.svg',
];

/** Лише мініатюри w342; w92 і w780 не кешуємо. */
function isThumb(url) {
  return THUMB_PATH.test(url.pathname);
}

/** Видаляє найстаріші записи понад ліміт (Cache.keys() — у порядку вставки). */
async function trimCache(cache, limit) {
  const keys = await cache.keys();
  for (const request of keys.slice(0, Math.max(0, keys.length - limit))) {
    await cache.delete(request);
  }
}

async function thumbResponse(request) {
  const cache = await caches.open(THUMBS_CACHE);
  const hit = await cache.match(request);
  if (hit) {
    // «свіжість» для LRU: перекладаємо запис у кінець черги
    await cache.delete(request);
    await cache.put(request, hit.clone());
    return hit;
  }
  const response = await fetch(request);
  // opaque (status 0) не кешуємо: його розмір невідомий і він не читається
  if (response.ok && response.type !== 'opaque') {
    await cache.put(request, response.clone());
    await trimCache(cache, THUMBS_LIMIT);
  }
  return response;
}

async function shellResponse(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request, { cache: 'no-cache' });
    if (response.ok) await cache.put(request, response.clone());
    return response;
  } catch (error) {
    const hit =
      (await cache.match(request, { ignoreSearch: true })) ||
      (request.mode === 'navigate' ? (await cache.match('index.html')) || (await cache.match('./')) : null);
    if (hit) return hit;
    throw error;
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // best-effort: відсутній файл не має зривати встановлення
      await Promise.all(SHELL_FILES.map((file) => cache.add(file).catch(() => {})));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        const stale =
          (name.startsWith('kinoteka-shell-') && name !== SHELL_CACHE) ||
          (name.startsWith('kinoteka-thumbs-') && name !== THUMBS_CACHE);
        if (stale) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  if (isThumb(url)) {
    event.respondWith(thumbResponse(request));
    return;
  }
  if (url.origin !== self.location.origin) return; // API, TMDB та інше — без втручання
  event.respondWith(shellResponse(request));
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

// Для юніт-тестів (node:vm): чисті функції без обробників.
self.__kinoteka = { isThumb, trimCache, thumbResponse, THUMBS_LIMIT, THUMBS_CACHE, SHELL_CACHE };
