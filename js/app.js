// Оболонка PWA: роутер, нижнє меню, тост, банер, знімок, онлайн/офлайн
// (docs/contracts/frontend.md §1–3).

import { createApi } from './api.js';
import { createSnapshot, store } from './store.js';
import { createBanner, createToaster, el, format, icon } from './ui.js';

const view = document.getElementById('view');
const host = document.getElementById('screen-host');
const tabbar = document.getElementById('tabbar');
const root = document.documentElement;

/* ---------- api, знімок ---------- */

let serverReachable = true;
let apiCache = { signature: null, api: null };

function getApi() {
  const { baseUrl, key } = store.getSettings();
  const signature = JSON.stringify([baseUrl, key]);
  if (apiCache.signature !== signature) {
    apiCache = {
      signature,
      api: createApi({
        baseUrl,
        key,
        onNetwork(ok) {
          if (ok === serverReachable) return;
          serverReachable = ok;
          // сервер знову відповідає, а знімок не оновився — пробуємо ще раз
          if (ok && loadError) queueMicrotask(refresh);
          showShellBanner();
        },
      }),
    };
  }
  return apiCache.api;
}

const snapshot = createSnapshot({ getApi });
const online = () => navigator.onLine && serverReachable;

/* ---------- тост і банер ---------- */

const toaster = createToaster(document.getElementById('toast-host'));
const banner = createBanner(document.getElementById('banner-host'));

let loadError = null; // остання невдача оновлення знімка
let screenBanner = false; // банер поставив екран — оболонка його не перекриває

/** Банер звʼязку, яким керує оболонка. */
function showShellBanner() {
  if (screenBanner) return;
  const route = root.dataset.route;
  if (!route || route === 'connect') return banner.hide();

  const retry = { actionLabel: 'Повторити', onAction: () => refresh() };

  if (loadError?.code === 'unauthorized') {
    return banner.show('error', 'Невірний ключ доступу.', {
      actionLabel: 'Налаштування',
      onAction: () => navigate('#/settings'),
    });
  }
  const hasData = Boolean(snapshot.get());
  if (loadError && !hasData) {
    return banner.show('error', 'Не вдалося завантажити бібліотеку. Перевірте з’єднання із сервером.', retry);
  }
  if (!online()) {
    const text = hasData
      ? `Офлайн. Показую збережене ${format.dateTime(snapshot.savedAt())}`
      : 'Офлайн. Немає з’єднання.';
    return banner.show('offline', text, navigator.onLine ? retry : {});
  }
  if (loadError) return banner.show('error', 'Не вдалося оновити бібліотеку.', retry);
  banner.hide();
}

/** Оновлення за ініціативою оболонки: помилка стає банером, а не винятком. */
async function refresh() {
  if (!store.hasSettings()) return;
  try {
    await snapshot.refresh();
    loadError = null;
  } catch (error) {
    loadError = error;
    if (!error.code) console.error(error);
  }
  showShellBanner();
}

/* ---------- маршрути ---------- */

const TABS = [
  { route: 'library', icon: 'library', label: 'Бібліотека' },
  { route: 'add', icon: 'plus-circle', label: 'Додати' },
  { route: 'settings', icon: 'settings', label: 'Налаштування' },
];
const NO_TABBAR = new Set(['title', 'preview', 'connect']);
const MODULES = {
  library: './screens/library.js',
  title: './screens/details.js',
  preview: './screens/details.js',
  add: './screens/add.js',
  settings: './screens/settings.js',
  connect: './screens/settings.js',
};

function decode(part) {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

function parseHash(hash) {
  const [path, search = ''] = hash.replace(/^#\/?/, '').split('?');
  const [name, ...rest] = path.split('/').map(decode);
  const query = new URLSearchParams(search);
  const q = query.get('q');

  if (name === 'library') {
    const wanted = query.get('view') ?? store.get('libraryView');
    const params = { view: wanted === 'browse' ? 'browse' : 'grid' };
    if (q) params.q = q;
    return { name, params };
  }
  if (name === 'title' && rest[0]) return { name, params: { mode: 'title', id: rest[0] } };
  if (name === 'preview' && (rest[0] === 'movie' || rest[0] === 'tv') && /^\d+$/.test(rest[1] ?? '')) {
    return { name, params: { mode: 'preview', media_type: rest[0], tmdb_id: Number(rest[1]) } };
  }
  if (name === 'add') return { name, params: q ? { q } : {} };
  if (name === 'settings') return { name, params: { mode: 'settings' } };
  if (name === 'connect') return { name, params: { mode: 'connect' } };
  return null;
}

// Глибина власної історії: щоб back() не виводив із застосунку.
let depth = 0;

function trackDepth() {
  const known = history.state?.depth;
  if (typeof known === 'number') depth = known;
  else {
    depth += 1;
    history.replaceState({ depth }, '');
  }
}

function navigate(hash, { replace = false } = {}) {
  if (replace) {
    history.replaceState({ depth }, '', hash);
    render();
  } else if (location.hash !== hash) {
    location.hash = hash; // → hashchange
  }
}

function back() {
  if (depth > 0) history.back();
  else navigate('#/library', { replace: true });
}

function setTabBar(visible) {
  tabbar.hidden = !visible;
  root.dataset.tabbar = visible ? 'on' : 'off';
}

const ctx = {
  get api() {
    return getApi();
  },
  store,
  navigate,
  back,
  toast: (text, options) => toaster.show(text, options),
  banner: {
    show(kind, text, options) {
      screenBanner = true;
      banner.show(kind, text, options);
    },
    hide() {
      screenBanner = false;
      showShellBanner(); // офлайн-банер лишається, якщо звʼязку досі немає
    },
  },
  online,
  snapshot: {
    get: snapshot.get,
    savedAt: snapshot.savedAt,
    async refresh() {
      try {
        await snapshot.refresh();
        loadError = null;
      } catch (error) {
        loadError = error;
        throw error;
      } finally {
        showShellBanner();
      }
    },
    subscribe: snapshot.subscribe,
    clear: snapshot.clear,
  },
  setTabBar,
};

function buildTabBar() {
  tabbar.replaceChildren(
    ...TABS.map((tab) =>
      el(
        'a',
        { class: 'tab', href: `#/${tab.route}`, dataset: { tab: tab.route } },
        el('span', { class: 'tab-pill' }, icon(tab.icon)),
        el('span', { class: 'tab-label' }, tab.label),
      ),
    ),
  );
}

function markTab(name) {
  for (const link of tabbar.children) {
    if (link.dataset.tab === name) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

function stub(title, text) {
  return el(
    'div',
    { class: 'empty screen-stub' },
    el('p', { class: 'empty-title' }, title),
    el('p', {}, text),
    el('a', { class: 'btn btn-outline', href: '#/library' }, 'До бібліотеки'),
  );
}

let current = null; // змонтований екран
let sequence = 0;

function unmountCurrent() {
  const screen = current;
  current = null;
  try {
    screen?.unmount?.();
  } catch (error) {
    console.error(error);
  }
}

async function render() {
  let route = parseHash(location.hash);
  const connected = store.hasSettings();
  if (!connected && route?.name !== 'connect') {
    return navigate('#/connect', { replace: true });
  }
  if (!route) return navigate('#/library', { replace: true });

  const token = ++sequence;
  unmountCurrent(); // тост навмисно не чіпаємо: «Додано» + «Відкрити» переживає перехід

  const section = el('section', { class: 'screen', dataset: { route: route.name } });
  host.replaceChildren(section);
  view.scrollTop = 0;
  root.dataset.route = route.name;
  setTabBar(!NO_TABBAR.has(route.name));
  markTab(route.name);
  screenBanner = false;
  showShellBanner();
  if (route.name === 'library') refresh();

  let screen;
  try {
    screen = (await import(MODULES[route.name])).default;
  } catch (error) {
    console.warn(error);
    if (token === sequence) section.append(stub('Екран у роботі', 'Цей розділ ще не готовий.'));
    return;
  }
  if (token !== sequence) return;

  // Екран отримує unmount() і тоді, коли маршрут змінився посеред mount().
  current = screen;
  try {
    await screen.mount(section, ctx, route.params);
  } catch (error) {
    console.error(error);
    if (token === sequence) section.replaceChildren(stub('Не вдалося відкрити екран', 'Спробуйте ще раз.'));
  }
}

/* ---------- старт ---------- */

function start() {
  // theme-color з токена, щоб hex жив лише в tokens.css і manifest
  const theme = getComputedStyle(root).getPropertyValue('--bg').trim();
  if (theme) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme);

  buildTabBar();

  store.onSettingsChange((next, before) => {
    loadError = null;
    serverReachable = true;
    if (next.baseUrl !== before.baseUrl) snapshot.clear();
    // мікрозадача: дати екрану завершити збереження
    queueMicrotask(refresh);
  });

  window.addEventListener('hashchange', () => {
    trackDepth();
    render();
  });
  window.addEventListener('offline', showShellBanner);
  window.addEventListener('online', () => {
    serverReachable = true;
    showShellBanner();
    refresh();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refresh();
  });

  depth = history.state?.depth ?? 0;
  history.replaceState({ depth }, '');

  if (!location.hash) history.replaceState({ depth }, '', '#/library');
  snapshot.load().then(showShellBanner);
  const startsOnLibrary = parseHash(location.hash)?.name === 'library';
  render();
  if (!startsOnLibrary) refresh(); // для бібліотеки це робить render()
}

start();
