// Екран «Додати»: пошук у TMDB, додавання без прев'ю (DESIGN-BRIEF §4.4, frontend.md §3–4).
// Тексти станів — дослівно з брифу.

import { el, format, icon } from '../ui.js';

const DEBOUNCE_MS = 300;
const SKELETON_ROWS = 5;
const RECENT_ROWS = 3;
const TYPES = [
  ['all', 'Усе'],
  ['movie', 'Фільми'],
  ['tv', 'Серіали'],
];
const HINT = 'Введіть назву українською або мовою оригіналу';
const RECENT_TITLE = 'Нещодавно додані';
const SEARCH_ERROR = 'Пошук недоступний. Сервер або TMDB не відповідає.';
const OFFLINE_TEXT = "Пошук і додавання потребують з'єднання. Бібліотеку можна переглядати офлайн.";
const ADD_ERROR = 'Не вдалося додати. Спробуйте ще раз.';

let active = null;

export default {
  mount(container, ctx, params = {}) {
    active?.destroy();
    active = createAddScreen(container, ctx, params);
  },
  unmount() {
    active?.destroy();
    active = null;
  },
};

function createAddScreen(container, ctx, params) {
  let destroyed = false;
  let type = 'all';
  let query = String(params.q ?? '').trim();
  let status = 'idle'; // idle | short | loading | results | empty | error
  let items = [];
  let offline = !ctx.online();
  let bannerShown = false;
  let debounce = 0;
  let seq = 0;
  let controller = null;

  /* ---------- DOM: поле і сегменти живуть довго, тіло перемальовується ---------- */

  const input = el('input', {
    type: 'search',
    placeholder: 'Назва фільму або серіалу',
    'aria-label': 'Назва фільму або серіалу',
    autocomplete: 'off',
    autocorrect: 'off',
    autocapitalize: 'off',
    spellcheck: 'false',
    enterkeyhint: 'search',
    autofocus: true,
    oninput: () => {
      query = input.value.trim();
      scheduleSearch();
    },
    onkeydown: (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        clearTimeout(debounce);
        if (query.length >= 2) runSearch();
      }
    },
  });
  input.value = query;

  const clearButton = el(
    'button',
    {
      type: 'button',
      class: 'btn-icon add-clear',
      'aria-label': 'Очистити',
      onclick: () => {
        input.value = '';
        query = '';
        cancelSearch();
        hideBanner();
        status = 'idle';
        render();
        input.focus();
      },
    },
    icon('x', { size: 20 }),
  );

  const field = el('label', { class: 'field add-field' }, icon('search', { size: 20 }), input, clearButton);

  const segmentButtons = TYPES.map(([value, label]) =>
    el(
      'button',
      {
        type: 'button',
        'aria-pressed': 'false',
        dataset: { type: value },
        onclick: () => setType(value),
      },
      label,
    ),
  );
  const segments = el('div', { class: 'segmented add-segments', role: 'group', 'aria-label': 'Тип' }, segmentButtons);

  const heading = el('h1', { class: 'title-1' }, 'Додати');
  const body = el('div', { class: 'add-body' });
  const wrapper = el('div', { class: 'add-screen' }, heading, field, segments, body);

  container.replaceChildren(wrapper);

  /* ---------- пошук ---------- */

  function cancelSearch() {
    clearTimeout(debounce);
    seq += 1; // відповідь застарілого запиту ігноруємо
    controller?.abort();
    controller = null;
  }

  function scheduleSearch() {
    clearTimeout(debounce);
    if (query.length < 2) {
      cancelSearch();
      hideBanner();
      status = query ? 'short' : 'idle';
      render();
      return;
    }
    debounce = setTimeout(runSearch, DEBOUNCE_MS);
  }

  async function runSearch() {
    if (destroyed || offline) return;
    const q = query;
    if (q.length < 2) return;
    cancelSearch();
    const mine = seq;
    controller = new AbortController();
    status = 'loading';
    render();
    try {
      const data = await ctx.api.searchTmdb(q, type, { signal: controller.signal });
      if (destroyed || mine !== seq) return;
      items = (data.items ?? []).map((hit) => ({ ...hit, adding: false, justAdded: false }));
      status = items.length ? 'results' : 'empty';
      hideBanner();
      render();
    } catch (error) {
      if (destroyed || mine !== seq || error?.name === 'AbortError') return;
      items = [];
      status = 'error';
      showBanner();
      render();
    }
  }

  function setType(value) {
    if (type === value) return;
    type = value;
    if (query.length >= 2) {
      clearTimeout(debounce);
      runSearch();
    } else {
      render();
    }
  }

  function showBanner() {
    bannerShown = true;
    ctx.banner.show('error', SEARCH_ERROR, { actionLabel: 'Повторити', onAction: () => runSearch() });
  }

  function hideBanner() {
    if (!bannerShown) return;
    bannerShown = false;
    ctx.banner.hide();
  }

  /* ---------- додавання ---------- */

  async function add(item) {
    if (item.adding || item.in_library || destroyed) return;
    item.adding = true;
    render();
    try {
      const detail = await ctx.api.addTitle(item.media_type, item.tmdb_id);
      item.adding = false;
      item.in_library = detail.id;
      item.justAdded = true;
      if (!destroyed) render();
      ctx.toast(`Додано: ${item.title_uk}`, {
        actionLabel: 'Відкрити',
        onAction: () => ctx.navigate(`#/title/${detail.id}`),
      });
      ctx.snapshot.refresh().catch(() => {});
    } catch (error) {
      item.adding = false;
      if (error?.code === 'duplicate' && error.details?.title_id) {
        item.in_library = error.details.title_id;
        if (!destroyed) render();
        return;
      }
      if (!destroyed) render();
      ctx.toast(error?.message || ADD_ERROR, { kind: 'danger' });
    }
  }

  /* ---------- розмітка ---------- */

  function placeholderThumb() {
    return el('span', { class: 'result-thumb' }, el('span', { class: 'placeholder' }, icon('film', { size: 20 })));
  }

  function resultRow(item) {
    const inLibrary = Boolean(item.in_library);
    const href = inLibrary
      ? `#/title/${item.in_library}`
      : `#/preview/${item.media_type}/${item.tmdb_id}`;
    const thumb = item.poster_url
      ? el('span', { class: 'result-thumb' }, el('img', { src: item.poster_url, alt: '', loading: 'lazy' }))
      : placeholderThumb();
    const meta = format.yearKind(item);

    const main = el(
      'a',
      { class: 'result-main', href, 'aria-label': item.title_uk },
      thumb,
      el(
        'span',
        { class: 'result-body' },
        el('span', { class: 'result-title' }, item.title_uk),
        item.title_original && item.title_original !== item.title_uk
          ? el('span', { class: 'result-sub result-original' }, item.title_original)
          : null,
        el('span', { class: 'result-sub' }, meta),
        inLibrary && !item.justAdded ? el('span', { class: 'result-status' }, 'У бібліотеці') : null,
      ),
    );

    let action;
    if (item.adding) {
      action = el('button', {
        type: 'button',
        class: 'btn-add is-loading',
        'aria-label': `Додається: ${item.title_uk}`,
        'aria-busy': 'true',
        disabled: true,
      });
    } else if (inLibrary) {
      action = el(
        'button',
        { type: 'button', class: 'btn-add is-done', 'aria-label': `У бібліотеці: ${item.title_uk}`, disabled: true },
        icon('check', { size: 20 }),
      );
    } else {
      action = el(
        'button',
        {
          type: 'button',
          class: 'btn-add',
          'aria-label': `Додати: ${item.title_uk}`,
          onclick: () => add(item),
        },
        icon('plus', { size: 20 }),
      );
    }

    return el('li', { class: item.adding ? 'result-row is-busy' : 'result-row' }, main, action);
  }

  function skeletonRow() {
    return el(
      'li',
      { class: 'result-row is-skeleton', 'aria-hidden': 'true' },
      el('span', { class: 'result-thumb skeleton' }),
      el(
        'span',
        { class: 'result-body' },
        el('span', { class: 'skeleton-line skeleton' }),
        el('span', { class: 'skeleton-line skeleton skeleton-short' }),
      ),
    );
  }

  function list(rows) {
    return el('ul', { class: 'result-list' }, rows);
  }

  function recentItems() {
    const titles = ctx.snapshot.get()?.titles ?? [];
    return [...titles]
      .sort((a, b) => String(b.added_at).localeCompare(String(a.added_at)))
      .slice(0, RECENT_ROWS)
      .map((t) => ({
        media_type: t.media_type,
        tmdb_id: t.tmdb_id,
        title_uk: t.title_uk,
        title_original: t.title_original,
        year: t.year,
        kind: t.kind,
        poster_url: ctx.api.imgUrl(t.poster?.w342) ?? null,
        in_library: t.id,
      }));
  }

  function bodyContent() {
    if (offline) {
      return el(
        'div',
        { class: 'add-state' },
        el('p', { class: 'text-2' }, OFFLINE_TEXT),
        el('a', { class: 'btn btn-outline', href: '#/library' }, 'До бібліотеки'),
      );
    }
    if (status === 'idle') {
      const recent = recentItems();
      return el(
        'div',
        { class: 'add-idle' },
        el('p', { class: 'text-2' }, HINT),
        recent.length
          ? el('h2', { class: 'section-label' }, RECENT_TITLE)
          : null,
        recent.length ? list(recent.map(resultRow)) : null,
      );
    }
    if (status === 'short') return null;
    if (status === 'loading') {
      return list(Array.from({ length: SKELETON_ROWS }, skeletonRow));
    }
    if (status === 'results') return list(items.map(resultRow));
    if (status === 'empty') {
      return el(
        'div',
        { class: 'add-state' },
        icon('search', { size: 24 }),
        el('p', { class: 'text-2' }, `Нічого не знайдено за “${query}”. Спробуйте оригінальну назву або інший рік`),
      );
    }
    return null; // error: текст у банері
  }

  function render() {
    if (destroyed) return;
    input.disabled = offline;
    field.classList.toggle('is-disabled', offline);
    clearButton.hidden = offline || input.value === '';
    for (const button of segmentButtons) {
      const pressed = button.dataset.type === type;
      button.setAttribute('aria-pressed', String(pressed));
      button.classList.toggle('is-on', pressed);
      button.disabled = offline;
    }
    segments.hidden = offline;
    body.replaceChildren(...[bodyContent()].filter(Boolean));
  }

  /* ---------- мережа: офлайн-стан ---------- */

  function setOffline(next) {
    if (offline === next) return;
    offline = next;
    if (offline) {
      cancelSearch();
      hideBanner();
    }
    render();
  }

  const onOffline = () => setOffline(true);
  const onOnline = () => setOffline(!ctx.online());
  window.addEventListener('offline', onOffline);
  window.addEventListener('online', onOnline);

  const unsubscribe = ctx.snapshot.subscribe(() => {
    if (status === 'idle') render();
  });

  /* ---------- старт ---------- */

  render();
  input.focus();
  if (query.length >= 2 && !offline) runSearch();

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelSearch();
      hideBanner();
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      unsubscribe?.();
    },
  };
}
