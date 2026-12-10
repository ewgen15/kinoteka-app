// Налаштування (localStorage) і знімок бібліотеки (IndexedDB). Обидва сховища можуть бути
// недоступні або стерті (iOS) — тоді працюємо з памʼяттю.

const PREFIX = 'kinoteka.';
const DB_NAME = 'kinoteka';
const DB_STORE = 'kv';
const SNAPSHOT_KEY = 'snapshot';
const TITLE_PREFIX = 'title:';

const memory = new Map();
const settingsListeners = new Set();

function readPref(name) {
  try {
    const value = localStorage.getItem(PREFIX + name);
    if (value !== null) return value;
  } catch {
    // приватний режим або заблоковане сховище
  }
  return memory.get(name) ?? null;
}

function writePref(name, value) {
  if (value === null || value === undefined || value === '') memory.delete(name);
  else memory.set(name, String(value));
  try {
    if (memory.has(name)) localStorage.setItem(PREFIX + name, memory.get(name));
    else localStorage.removeItem(PREFIX + name);
  } catch {
    // лишається значення в памʼяті
  }
}

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(DB_STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function idb(mode, action) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, mode);
      const request = action(tx.objectStore(DB_STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export const store = {
  /** Загальні налаштування інтерфейсу: ключ localStorage = 'kinoteka.' + name. */
  get: readPref,
  set: writePref,

  getSettings() {
    return { baseUrl: readPref('baseUrl') || '', key: readPref('key') || '' };
  },

  hasSettings() {
    const { baseUrl, key } = this.getSettings();
    return Boolean(baseUrl && key);
  },

  setSettings({ baseUrl, key }) {
    const before = this.getSettings();
    const next = {
      baseUrl: String(baseUrl ?? before.baseUrl).trim().replace(/\/+$/, ''),
      key: String(key ?? before.key).trim(),
    };
    if (next.baseUrl === before.baseUrl && next.key === before.key) return;
    writePref('baseUrl', next.baseUrl);
    writePref('key', next.key);
    for (const listener of settingsListeners) listener(next, before);
  },

  onSettingsChange(listener) {
    settingsListeners.add(listener);
    return () => settingsListeners.delete(listener);
  },

  /** → {data, etag, savedAt, baseUrl} | null */
  async loadSnapshot() {
    try {
      return (await idb('readonly', (s) => s.get(SNAPSHOT_KEY))) ?? null;
    } catch {
      return null;
    }
  },

  async saveSnapshot(record) {
    try {
      await idb('readwrite', (s) => s.put(record, SNAPSHOT_KEY));
    } catch {
      // знімок — лише кеш
    }
  },

  /** Повні деталі тайтла (для миттєвого відкриття й офлайну) → обʼєкт | null. */
  async loadTitle(id) {
    try {
      return (await idb('readonly', (s) => s.get(TITLE_PREFIX + id))) ?? null;
    } catch {
      return null;
    }
  },

  async saveTitle(id, data) {
    try {
      await idb('readwrite', (s) => s.put(data, TITLE_PREFIX + id));
    } catch {
      // кеш деталей необовʼязковий
    }
  },

  async deleteTitle(id) {
    try {
      await idb('readwrite', (s) => s.delete(TITLE_PREFIX + id));
    } catch {
      // нема чого чистити
    }
  },

  async clearSnapshot() {
    try {
      await idb('readwrite', (s) => s.delete(SNAPSHOT_KEY));
    } catch {
      // нема чого чистити
    }
  },
};

/**
 * Знімок бібліотеки: памʼять + IndexedDB + оновлення з ETag.
 * getApi() викликається на кожне оновлення, щоб брати поточні адресу й ключ.
 */
export function createSnapshot({ storage = store, getApi }) {
  let record = null;
  let generation = 0; // змінюється в clear(): відповіді старого сервера відкидаються
  let running = null;
  let queued = null;
  let loading = null;
  let clearing = Promise.resolve();
  const listeners = new Set();

  const notify = () => {
    for (const fn of [...listeners]) {
      try {
        fn(record?.data ?? null);
      } catch (error) {
        console.error(error);
      }
    }
  };

  function load() {
    loading ??= (async () => {
      const started = generation;
      const saved = await storage.loadSnapshot();
      if (started !== generation || record || !saved) return;
      if (saved.baseUrl !== storage.getSettings().baseUrl) return;
      record = saved;
      notify();
    })();
    return loading;
  }

  async function fetchOnce() {
    await clearing;
    await load();
    const started = generation;
    const { baseUrl } = storage.getSettings();
    const result = await getApi().snapshot(record?.etag ?? undefined);
    if (started !== generation || result.status === 304) return;
    record = { data: result.data, etag: result.etag, savedAt: Date.now(), baseUrl };
    await storage.saveSnapshot(record);
    if (started === generation) notify();
  }

  function refresh() {
    // Запит, що вже летить, міг стартувати до зміни — тож після нього робимо ще один (спільний).
    if (running) {
      queued ??= running
        .catch(() => {})
        .then(() => {
          queued = null;
          return refresh();
        });
      return queued;
    }
    running = fetchOnce().finally(() => {
      running = null;
    });
    return running;
  }

  return {
    get: () => record?.data ?? null,
    /** Час (мс від епохи) останнього отримання даних або null. */
    savedAt: () => record?.savedAt ?? null,
    load,
    refresh,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    clear() {
      generation += 1;
      record = null;
      clearing = storage.clearSnapshot();
      notify();
      return clearing;
    },
  };
}
