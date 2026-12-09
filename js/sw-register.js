// Реєстрація service worker, persist() і «Оновити застосунок».
// Кеш — лише кеш (iOS ITP може його стерти): застосунок має працювати і без нього.

const THUMBS_CACHE = 'kinoteka-thumbs-v1';

const supported = () => 'serviceWorker' in navigator;

export async function registerServiceWorker() {
  if (!supported()) return null;
  try {
    const registration = await navigator.serviceWorker.register('sw.js');
    requestPersistence();
    return registration;
  } catch (error) {
    console.warn('service worker не зареєстровано', error);
    return null;
  }
}

/** Просимо браузер не чистити сховище; відмова чи відсутність API не помилка. */
export async function requestPersistence() {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}

/** Кількість постерів у кеші; null, якщо service worker не працює. */
export async function countCachedPosters() {
  try {
    if (!supported() || !('caches' in window)) return null;
    if (!(await navigator.serviceWorker.getRegistration())) return null;
    const cache = await caches.open(THUMBS_CACHE);
    return (await cache.keys()).length;
  } catch {
    return null;
  }
}

/** Просить SW оновитися й перезавантажує сторінку (без SW — просто перезавантаження). */
export async function updateApp() {
  try {
    const registration = supported() ? await navigator.serviceWorker.getRegistration() : null;
    if (registration) {
      await registration.update();
      registration.waiting?.postMessage({ type: 'SKIP_WAITING' });
    }
  } catch {
    // оновлення не вдалося — перезавантаження все одно коректне
  }
  location.reload();
}

registerServiceWorker();
