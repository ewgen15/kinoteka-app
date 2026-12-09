// Екрани «Налаштування» і «Підключення» (DESIGN-BRIEF §4.6, §7; frontend.md §2–4).
// Тексти атрибуцій — дослівно з брифу §7.

import { ApiError, createApi } from '../api.js';
import { el, format, icon, sheet } from '../ui.js';
import { countCachedPosters, updateApp } from '../sw-register.js';

const APP_VERSION = '0.1';
const APP_VERSION_DATE = '09.12.2026';
const TMDB_LOGO = new URL('../../icons/tmdb-logo.svg', import.meta.url).href;

const TMDB_NOTICE_EN = 'This product uses the TMDB API but is not endorsed or certified by TMDB.';
const TMDB_NOTICE_UK = 'Цей застосунок використовує TMDB API, але не схвалений і не сертифікований TMDB.';
const JUSTWATCH_NOTICE = 'Дані про перегляд: JustWatch';
const IMDB_NOTICE = 'Information courtesy of IMDb (https://www.imdb.com). Used with permission.';

const NO_VALUE = '—';
const NEED_FIELDS = 'Вкажіть адресу сервера і ключ доступу.';
const BAD_ADDRESS = 'Адреса має починатися з https:// або http://';
const UNAUTHORIZED = 'Невірний ключ';
const UNREACHABLE = 'Сервер не відповідає';

let active = null;

export default {
  mount(container, ctx, params = {}) {
    active?.destroy();
    active = createSettingsScreen(container, ctx, params);
  },
  unmount() {
    active?.destroy();
    active = null;
  },
};

function formatSavedAt(ts) {
  if (!ts) return NO_VALUE;
  return new Intl.DateTimeFormat('uk-UA', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(ts));
}

function messageFor(error) {
  if (error?.code === 'unauthorized') return UNAUTHORIZED;
  if (error instanceof ApiError && (error.code === 'network' || error.code === 'timeout')) return UNREACHABLE;
  return error?.message || UNREACHABLE;
}

function createSettingsScreen(container, ctx, params) {
  const connectMode = params.mode === 'connect';
  const saved = ctx.store.getSettings();
  let destroyed = false;
  let checking = false;

  /* ---------- поля ---------- */

  // type=text: браузерна валідація type=url блокувала б submit раніше за наш текст помилки
  const addressInput = el('input', {
    type: 'text',
    inputmode: 'url',
    placeholder: 'https://',
    'aria-label': 'Адреса сервера',
    autocomplete: 'off',
    autocorrect: 'off',
    autocapitalize: 'off',
    spellcheck: 'false',
    name: 'server-address',
  });
  addressInput.value = saved.baseUrl;

  const keyInput = el('input', {
    type: 'password',
    placeholder: 'Ключ доступу',
    'aria-label': 'Ключ доступу',
    autocomplete: 'off',
    autocorrect: 'off',
    autocapitalize: 'off',
    spellcheck: 'false',
    name: 'access-key',
  });
  keyInput.value = saved.key;

  const revealButton = el(
    'button',
    {
      type: 'button',
      class: 'field-reveal',
      'aria-pressed': 'false',
      onclick: () => {
        const shown = keyInput.type === 'text';
        keyInput.type = shown ? 'password' : 'text';
        revealButton.textContent = shown ? 'Показати' : 'Сховати';
        revealButton.setAttribute('aria-pressed', String(!shown));
      },
    },
    'Показати',
  );

  const status = el('p', { class: 'form-status', role: 'status', 'aria-live': 'polite' });

  const submitLabel = connectMode ? 'Підключити' : 'Перевірити з’єднання';
  const submitButton = el(
    'button',
    {
      type: 'submit',
      class: connectMode ? 'btn btn-primary connect-submit' : 'btn btn-outline btn-block',
    },
    submitLabel,
  );

  /* ---------- перевірка і збереження ---------- */

  function setStatus(kind, text) {
    status.className = kind ? `form-status is-${kind}` : 'form-status';
    status.replaceChildren(...(kind ? [icon(kind === 'success' ? 'check' : 'triangle-alert', { size: 20 })] : []), text);
  }

  function setBusy(busy) {
    submitButton.disabled = busy;
    submitButton.textContent = busy ? 'Перевіряю…' : submitLabel;
  }

  async function check() {
    if (checking || destroyed) return;
    const baseUrl = addressInput.value.trim().replace(/\/+$/, '');
    const key = keyInput.value.trim();
    if (!baseUrl || !key) return setStatus('danger', NEED_FIELDS);
    if (!/^https?:\/\//i.test(baseUrl)) return setStatus('danger', BAD_ADDRESS);

    checking = true;
    setBusy(true);
    setStatus(null, 'Перевіряю з’єднання…');
    // перевіряємо введені значення, а не збережені: ctx.api бере їх зі сховища
    const probe = createApi({ baseUrl, key });
    try {
      await probe.ping();
      if (destroyed) return;
      ctx.store.setSettings({ baseUrl, key });
      if (connectMode) {
        ctx.navigate('#/library');
        return;
      }
      setStatus('success', 'З’єднано');
    } catch (error) {
      if (destroyed) return;
      setStatus('danger', messageFor(error));
    } finally {
      checking = false;
      if (!destroyed) setBusy(false);
    }
  }

  /* ---------- дані на телефоні ---------- */

  const savedValue = el('span', { class: 'srow-value' });
  const cacheCount = el('span', { class: 'srow-value' }, NO_VALUE); // без service worker лишається «—»

  function renderSavedAt() {
    savedValue.textContent = formatSavedAt(ctx.snapshot.savedAt());
  }

  function renderCacheCount() {
    countCachedPosters().then((count) => {
      if (!destroyed) cacheCount.textContent = count === null ? NO_VALUE : String(count);
    });
  }

  function confirmClearCache() {
    const dialog = sheet({
      title: 'Очистити кеш?',
      content: el(
        'p',
        { class: 'text-2' },
        'Бібліотеку буде видалено з телефона. Для перегляду знову знадобиться з’єднання із сервером.',
      ),
      footer: [
        el('button', { type: 'button', class: 'btn btn-outline', onclick: () => dialog.close() }, 'Скасувати'),
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn-destructive',
            onclick: async () => {
              dialog.close();
              await ctx.snapshot.clear();
              if (!destroyed) renderSavedAt();
              ctx.toast('Кеш очищено');
            },
          },
          'Очистити',
        ),
      ],
    });
  }

  /* ---------- розмітка ---------- */

  const sectionLabel = (text) => el('h2', { class: 'section-label' }, text);

  // Рядок списку (висота ≥52). Поле — окремим блоком під назвою.
  const row = (label, value, extra) =>
    el(
      'div',
      { class: 'srow' },
      el('span', { class: 'srow-label' }, label, extra ? el('small', { class: 'srow-sub' }, extra) : null),
      value,
    );

  const actionRow = (label, onclick, { destructive = false } = {}) =>
    el(
      'button',
      {
        type: 'button',
        class: destructive ? 'srow srow-action is-destructive' : 'srow srow-action',
        onclick,
      },
      el('span', { class: 'srow-label' }, label),
    );

  const logoSlot = el('div', { class: 'tmdb-logo' });
  const logo = el('img', {
    src: TMDB_LOGO,
    alt: 'TMDB',
    onerror: () => {
      // файлу ще немає: місце лишається, зламаний значок не показуємо
      logoSlot.classList.add('is-missing');
      logo.remove();
    },
  });
  logoSlot.append(logo);

  const connection = el(
    'div',
    { class: 'settings-group field-group' },
    el('div', { class: 'field-block' }, sectionLabel('Адреса сервера'), el('div', { class: 'field' }, addressInput)),
    el(
      'div',
      { class: 'field-block' },
      sectionLabel('Ключ доступу'),
      el('div', { class: 'field' }, keyInput, revealButton),
    ),
  );

  const submit = (event) => {
    event.preventDefault();
    check();
  };

  const dataSection = el(
    'div',
    { class: 'settings-group' },
    row('Останнє оновлення бібліотеки', savedValue),
    row('Постерів у кеші', cacheCount),
    actionRow('Очистити кеш', confirmClearCache, { destructive: true }),
  );

  const appSection = el(
    'div',
    { class: 'settings-group' },
    row('Версія', el('span', { class: 'srow-value' }, `${APP_VERSION} · ${APP_VERSION_DATE}`)),
    actionRow('Оновити застосунок', () => updateApp()),
  );

  const sourcesSection = el(
    'div',
    { class: 'settings-group sources' },
    logoSlot,
    el('p', { class: 'attr' }, el('b', {}, TMDB_NOTICE_EN)),
    el('p', { class: 'attr text-2' }, TMDB_NOTICE_UK),
    el('p', { class: 'attr caption text-2' }, JUSTWATCH_NOTICE),
    el('p', { class: 'attr caption text-2' }, IMDB_NOTICE),
  );

  const form = connectMode
    ? el(
        'form',
        { class: 'screen-form connect-form', onsubmit: submit },
        el('h1', { class: 'title-1' }, 'Підключення'),
        el('p', { class: 'text-2 connect-hint' }, 'Вкажіть адресу сервера і ключ, щоб побачити бібліотеку.'),
        connection,
        status,
        el('div', { class: 'connect-foot' }, submitButton),
      )
    : el(
        'form',
        { class: 'screen-form', onsubmit: submit },
        el('h1', { class: 'title-1' }, 'Налаштування'),
        sectionLabel('З’єднання'),
        connection,
        el('div', { class: 'connect-actions' }, submitButton, status),
        sectionLabel('Дані на телефоні'),
        dataSection,
        sectionLabel('Застосунок'),
        appSection,
        sectionLabel('Джерела даних'),
        sourcesSection,
      );

  container.replaceChildren(form);
  renderSavedAt();
  renderCacheCount();

  const unsubscribe = ctx.snapshot.subscribe(() => renderSavedAt());

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      unsubscribe?.();
    },
  };
}
