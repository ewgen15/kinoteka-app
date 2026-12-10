// Екран «Бібліотека»: сітка зі знімка, пошук, фільтри, сортування, перемикач «Сітка · Гортати»
// (DESIGN-BRIEF §4.1–4.2, frontend.md §3, §5, §6). Тексти станів — дослівно з брифу.

import {
  SORTS,
  applyAll,
  counterText,
  emptyFilters,
  hasActiveFilters,
  sheetFilterCount,
} from '../library-filter.js';
import { el, format, icon, sheet } from '../ui.js';

const SKELETONS = 9;
const GRID_BEHIND_POPUP = 18; // під попапом «Гортати» сітка потрібна лише для анімації: решту постерів не вантажимо
const STATUSES = [
  ['all', 'Усі'],
  ['to_watch', 'У списку'],
  ['watched', 'Переглянуто'],
];
const KINDS = [
  ['film', 'Фільми'],
  ['series', 'Серіали'],
  ['documentary', 'Документальні'],
  ['anime', 'Аніме'],
];
const IMDB_STEPS = [6, 7, 8];

// Вибір живе, поки відкрита вкладка: повернення з Деталей не скидає фільтри.
const session = { filters: emptyFilters(), sort: 'added_desc' };

let active = null;

export default {
  mount(container, ctx, params = {}) {
    active?.destroy();
    active = createLibrary(container, ctx, params);
  },
  unmount() {
    active?.destroy();
    active = null;
  },
};

function createLibrary(container, ctx, params) {
  let destroyed = false;
  let filters = { ...emptyFilters(), ...session.filters, genres: [...session.filters.genres], providers: [...session.filters.providers] };
  if (params.q) filters.q = String(params.q);
  let sort = session.sort;
  let view = params.view === 'browse' ? 'browse' : 'grid';
  let loadError = false;
  let browse = null; // {destroy()} змонтованого «Гортати»
  let browseKey = null; // id титулів, з якими змонтовано «Гортати» (або монтується)
  let browseToken = 0; // відсікає відповідь динамічного імпорту, що запізнилась

  const data = () => ctx.snapshot.get();

  /* ---------- шапка: живе довго ---------- */

  const counter = el('span', { class: 'caption text-2 library-counter', 'aria-live': 'polite' });

  const input = el('input', {
    type: 'search',
    placeholder: 'Пошук у бібліотеці',
    'aria-label': 'Пошук у бібліотеці',
    autocomplete: 'off',
    autocorrect: 'off',
    autocapitalize: 'off',
    spellcheck: 'false',
    enterkeyhint: 'search',
    oninput: () => {
      filters.q = input.value;
      update();
    },
  });
  input.value = filters.q;
  const clear = el(
    'button',
    {
      type: 'button',
      class: 'btn-icon library-clear',
      'aria-label': 'Очистити пошук',
      onclick: () => {
        input.value = '';
        filters.q = '';
        update();
        input.focus();
      },
    },
    icon('x', { size: 20 }),
  );
  const field = el('label', { class: 'field library-field' }, icon('search', { size: 20 }), input, clear);

  const statusChips = STATUSES.map(([value, label]) =>
    el('button', { type: 'button', class: 'chip', dataset: { status: value }, onclick: () => setFilter({ status: value }) }, label),
  );
  const kindChips = KINDS.map(([value, label]) =>
    el(
      'button',
      {
        type: 'button',
        class: 'chip',
        dataset: { kind: value },
        onclick: () => setFilter({ kind: filters.kind === value ? null : value }),
      },
      label,
    ),
  );
  const filtersLabel = el('span', {}, 'Фільтри');
  const filtersChip = el(
    'button',
    { type: 'button', class: 'chip', dataset: { role: 'filters' }, onclick: openFilters },
    icon('sliders-horizontal', { size: 20 }),
    filtersLabel,
  );
  const chipRow = el(
    'div',
    { class: 'library-chips', role: 'group', 'aria-label': 'Фільтри' },
    statusChips,
    el('span', { class: 'library-chips-sep', 'aria-hidden': 'true' }),
    kindChips,
    el('span', { class: 'library-chips-sep', 'aria-hidden': 'true' }),
    filtersChip,
  );

  const sortLabel = el('span', { class: 'library-sort-text' });
  const sortButton = el(
    'button',
    { type: 'button', class: 'library-sort caption text-2', onclick: openSort, 'aria-haspopup': 'dialog' },
    sortLabel,
    icon('chevron-down', { size: 20 }),
  );
  const viewButtons = [
    ['grid', 'Сітка', 'layout-grid'],
    ['browse', 'Гортати', 'gallery-horizontal'],
  ].map(([value, label, name]) =>
    el(
      'button',
      { type: 'button', dataset: { view: value }, onclick: () => setView(value) },
      icon(name, { size: 20 }),
      label,
    ),
  );
  const viewSwitch = el('div', { class: 'segmented library-view', role: 'group', 'aria-label': 'Вигляд' }, viewButtons);

  // сітка (або стан) міняється в content; browseHost лишається на місці, тож попап не перемонтовується
  const content = el('div', { class: 'library-content' });
  const browseHost = el('div', { class: 'library-browse' });
  const body = el('div', { class: 'library-body' }, content, browseHost);

  const root = el(
    'div',
    { class: 'library' },
    el('div', { class: 'library-head' }, el('h1', { class: 'title-1' }, 'Бібліотека'), counter),
    field,
    chipRow,
    el('div', { class: 'library-sortrow' }, sortButton, viewSwitch),
    body,
  );
  container.replaceChildren(root);

  /* ---------- дані й перемальовування ---------- */

  function setFilter(patch) {
    filters = { ...filters, ...patch };
    update();
  }

  function setView(next) {
    if (next === view) return;
    view = next;
    ctx.store.set('libraryView', view);
    // без navigate(): hashchange перемонтував би екран і скинув пошук
    history.replaceState(history.state, '', `#/library?view=${view}`);
    update();
  }

  function derived() {
    const snap = data();
    const all = snap?.titles ?? [];
    return { snap, all, shown: applyAll(all, filters, sort) };
  }

  function update() {
    if (destroyed) return;
    session.filters = filters;
    session.sort = sort;
    const { snap, all, shown } = derived();
    const loading = !snap && !loadError;
    const narrowed = Boolean(filters.q.trim()) || hasActiveFilters(filters);

    counter.textContent = snap ? counterText(shown.length, all.length, narrowed) : '';
    clear.hidden = !filters.q;

    for (const chip of statusChips) setChip(chip, filters.status === chip.dataset.status, loading);
    for (const chip of kindChips) setChip(chip, filters.kind === chip.dataset.kind, loading);
    const count = sheetFilterCount(filters);
    setChip(filtersChip, count > 0, loading);
    filtersChip.classList.toggle('is-outline', count === 0);
    filtersLabel.textContent = count ? `Фільтри · ${count}` : 'Фільтри';
    sortLabel.replaceChildren(
      el('span', { class: 'library-sort-prefix' }, 'Сортування: '),
      SORTS.find((s) => s.id === sort).label,
    );
    sortButton.setAttribute('aria-label', `Сортування: ${SORTS.find((s) => s.id === sort).label}`);
    sortButton.disabled = loading;
    for (const button of viewButtons) {
      const on = button.dataset.view === view;
      button.classList.toggle('is-on', on);
      button.setAttribute('aria-pressed', String(on));
    }

    renderBody({ snap, all, shown, loading });
  }

  function setChip(chip, on, loading) {
    chip.classList.toggle('is-on', on);
    chip.setAttribute('aria-pressed', String(on));
    chip.disabled = loading;
    chip.classList.toggle('is-disabled', loading);
  }

  function stopBrowse() {
    browseToken += 1; // усе, що ще імпортується, уже не монтуємо
    browse?.destroy();
    browse = null;
    browseKey = null;
    browseHost.replaceChildren();
  }

  function renderBody({ snap, all, shown, loading }) {
    const browsing = view === 'browse' && Boolean(snap) && all.length > 0 && shown.length > 0 && !loading;
    if (!browsing) stopBrowse();

    if (loading) return content.replaceChildren(skeletons());
    if (!snap) return content.replaceChildren(emptyLibrary({ canAdd: false }));
    if (all.length === 0) return content.replaceChildren(emptyLibrary({ canAdd: true }));
    if (shown.length === 0) return content.replaceChildren(notFound());

    // сітка лишається під попапом «Гортати»
    content.replaceChildren(grid(browsing ? shown.slice(0, GRID_BEHIND_POPUP) : shown));
    if (browsing) mountBrowseOnce(shown, snap.genres ?? []);
  }

  function mountBrowseOnce(titles, genres) {
    const key = titles.map((t) => t.id).join(',');
    if (key === browseKey) return; // змінився знімок, а список той самий: попап не чіпаємо
    stopBrowse();
    browseKey = key;
    mountBrowseInto(titles, genres);
  }

  async function mountBrowseInto(titles, genres) {
    const token = browseToken;
    try {
      const module = await import('./browse.js');
      if (destroyed || token !== browseToken) return;
      browse = module.mountBrowse(browseHost, {
        titles,
        genres,
        ctx,
        onOpen: (id) => ctx.navigate(`#/title/${id}`),
        onClose: () => setView('grid'),
      });
    } catch (error) {
      console.warn(error);
      if (destroyed || token !== browseToken) return;
      browseHost.replaceChildren(
        el(
          'div',
          { class: 'empty library-stub' },
          el('p', { class: 'empty-title' }, 'Режим «Гортати» у роботі'),
          el('p', {}, 'Цей вигляд ще не готовий. Поки що є сітка.'),
          el('button', { type: 'button', class: 'btn btn-outline', onclick: () => setView('grid') }, 'До сітки'),
        ),
      );
    }
  }

  /* ---------- стани ---------- */

  function skeletons() {
    return el(
      'div',
      { class: 'library-grid', 'aria-busy': 'true', 'aria-label': 'Завантаження' },
      Array.from({ length: SKELETONS }, () =>
        el(
          'div',
          { class: 'library-skeleton', 'aria-hidden': 'true' },
          el('div', { class: 'skeleton library-skeleton-poster' }),
          el('div', { class: 'skeleton library-skeleton-line' }),
          el('div', { class: 'skeleton library-skeleton-line is-short' }),
        ),
      ),
    );
  }

  function emptyLibrary({ canAdd }) {
    return el(
      'div',
      { class: 'empty library-empty' },
      icon('film'),
      el('p', { class: 'empty-title' }, 'Тут поки порожньо'),
      el('p', {}, 'Знайдіть фільм або серіал і натисніть +'),
      canAdd
        ? el('a', { class: 'btn btn-primary', href: '#/add' }, 'Знайти фільм')
        : null,
    );
  }

  function notFound() {
    const q = filters.q.trim();
    return el(
      'div',
      { class: 'empty library-empty' },
      icon('search'),
      el('p', { class: 'empty-title' }, q ? `Нічого не знайдено за “${q}”` : 'Нічого не знайдено'),
      el(
        'div',
        { class: 'library-empty-actions' },
        hasActiveFilters(filters)
          ? el('button', { type: 'button', class: 'btn btn-outline', onclick: resetFilters }, 'Скинути фільтри')
          : null,
        q
          ? el('a', { class: 'btn btn-primary', href: `#/add?q=${encodeURIComponent(q)}` }, 'Шукати в TMDB')
          : null,
      ),
    );
  }

  function resetFilters() {
    filters = { ...emptyFilters(), q: filters.q };
    update();
  }

  /* ---------- сітка ---------- */

  function placeholder(title) {
    const name = title.kind === 'series' || title.kind === 'anime_series' ? 'tv' : 'film';
    return el(
      'span',
      { class: 'placeholder' },
      icon(name),
      el('span', { class: 'placeholder-title' }, title.title_uk),
    );
  }

  function poster(title) {
    const url = title.poster?.w342;
    if (!url) return placeholder(title);
    const img = el('img', {
      src: ctx.api.imgUrl(url),
      alt: '',
      loading: 'lazy',
      decoding: 'async',
      crossorigin: 'anonymous',
    });
    // нема в кеші (офлайн) → заглушка
    img.addEventListener('error', () => img.replaceWith(placeholder(title)), { once: true });
    return img;
  }

  function card(title) {
    const seen = title.status === 'watched';
    const showRating = sort === 'rating_desc' && title.rating;
    return el(
      'a',
      { class: 'poster-card', href: `#/title/${title.id}`, dataset: { id: title.id } },
      el(
        'span',
        { class: 'poster' },
        poster(title),
        seen ? el('span', { class: 'poster-seen', role: 'img', 'aria-label': 'Переглянуто' }, icon('check', { size: 20 })) : null,
        showRating ? el('span', { class: 'poster-rating' }, format.ratingValue(title.rating)) : null,
      ),
      el('span', { class: 'poster-title' }, title.title_uk),
      format.originalTitle(title) ? el('span', { class: 'poster-original' }, format.originalTitle(title)) : null,
      el(
        'span',
        { class: 'poster-meta' },
        format.yearKind(title),
        title.match_state === 'needs_match' ? el('span', { class: 'library-unmatched' }, 'Не зіставлено') : null,
      ),
    );
  }

  function grid(titles) {
    return el('div', { class: 'library-grid' }, titles.map(card));
  }

  /* ---------- сортування ---------- */

  function openSort() {
    const rows = SORTS.map((option) =>
      el(
        'button',
        {
          type: 'button',
          class: 'library-option',
          role: 'radio',
          'aria-checked': String(option.id === sort),
          onclick: () => {
            sort = option.id;
            panel.close();
            update();
          },
        },
        el('span', {}, option.label[0].toUpperCase() + option.label.slice(1)),
        option.id === sort ? icon('check', { size: 20 }) : null,
      ),
    );
    const panel = sheet({
      title: 'Сортування',
      content: el('div', { class: 'library-options', role: 'radiogroup', 'aria-label': 'Сортування' }, rows),
    });
  }

  /* ---------- шторка «Фільтри» ---------- */

  function openFilters() {
    const snap = data();
    if (!snap) return;
    let draft = { ...filters, genres: [...filters.genres], providers: [...filters.providers] };

    const genreChips = (snap.genres ?? []).map((g) =>
      chipToggle(`${g.name} (${g.count})`, () => draft.genres.includes(g.id), () => toggle(draft.genres, g.id), { id: g.id }),
    );
    const providerChips = (snap.providers ?? []).map((p) =>
      chipToggle(
        p.name,
        () => draft.providers.includes(p.id),
        () => toggle(draft.providers, p.id),
        { id: p.id },
        p.logo ? el('img', { class: 'library-logo', src: ctx.api.imgUrl(p.logo), alt: '', crossorigin: 'anonymous' }) : null,
      ),
    );
    const imdbChips = IMDB_STEPS.map((n) =>
      chipToggle(`≥${n}`, () => draft.imdbMin === n, () => (draft.imdbMin = draft.imdbMin === n ? null : n), { imdb: n }),
    );
    const yearField = (key, label) => {
      const inputEl = el('input', {
        type: 'text',
        inputmode: 'numeric',
        pattern: '[0-9]*',
        maxlength: '4',
        placeholder: label,
        'aria-label': `Рік ${label}`,
        dataset: { year: key },
        oninput: () => {
          inputEl.value = inputEl.value.replace(/\D/g, '');
          draft[key] = inputEl.value ? Number(inputEl.value) : null;
          refresh();
        },
      });
      inputEl.value = draft[key] ?? '';
      return el('label', { class: 'field library-year' }, inputEl);
    };
    const yearFrom = yearField('yearFrom', 'від');
    const yearTo = yearField('yearTo', 'до');

    const showButton = el('button', {
      type: 'button',
      class: 'btn btn-primary',
      dataset: { role: 'show' },
      onclick: () => {
        filters = draft;
        panel.close();
        update();
      },
    });
    const resetButton = el(
      'button',
      {
        type: 'button',
        class: 'library-reset',
        onclick: () => {
          draft = { ...draft, genres: [], providers: [], yearFrom: null, yearTo: null, imdbMin: null };
          for (const field of [yearFrom, yearTo]) field.firstElementChild.value = '';
          refresh();
        },
      },
      'Скинути',
    );

    const offlineNote = ctx.online() ? null : el('p', { class: 'caption text-2' }, 'за збереженими даними');
    const section = (title, ...children) =>
      el('section', { class: 'library-section' }, el('h3', { class: 'section-label' }, title), ...children);

    const content = el(
      'div',
      { class: 'library-filters' },
      genreChips.length ? section('Жанр', el('div', { class: 'library-chipwrap' }, genreChips.map((c) => c.node))) : null,
      section('Рік', el('div', { class: 'library-years' }, yearFrom, yearTo)),
      providerChips.length
        ? section('Де дивитись в Україні', el('div', { class: 'library-chipwrap' }, providerChips.map((c) => c.node)), offlineNote)
        : null,
      section('Оцінка IMDb', el('div', { class: 'library-chipwrap' }, imdbChips.map((c) => c.node))),
    );

    const panel = sheet({ title: 'Фільтри', content, footer: showButton, action: resetButton });
    const allChips = [...genreChips, ...providerChips, ...imdbChips];
    content.addEventListener('flip', () => refresh());

    function refresh() {
      for (const chip of allChips) chip.sync();
      const n = applyAll(data()?.titles ?? [], draft, sort).length;
      showButton.textContent = `Показати ${n}`;
      showButton.disabled = n === 0;
      resetButton.disabled = sheetFilterCount(draft) === 0;
    }
    refresh();
  }

  function toggle(list, id) {
    const at = list.indexOf(id);
    if (at >= 0) list.splice(at, 1);
    else list.push(id);
  }

  /** Чип-перемикач шторки: node + sync() після зміни чернетки. */
  function chipToggle(label, isOn, flip, data, lead) {
    const node = el(
      'button',
      { type: 'button', class: 'chip', dataset: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)])) },
      lead,
      label,
    );
    const sync = () => {
      node.classList.toggle('is-on', isOn());
      node.setAttribute('aria-pressed', String(isOn()));
    };
    node.addEventListener('click', () => {
      flip();
      node.dispatchEvent(new CustomEvent('flip', { bubbles: true }));
    });
    return { node, sync };
  }

  /* ---------- життєвий цикл ---------- */

  const unsubscribe = ctx.snapshot.subscribe(() => {
    loadError = false;
    update();
  });

  update();
  if (!data()) {
    // знімка ще нема: чекаємо або показуємо помилку (банер веде оболонка)
    ctx.snapshot.refresh().catch(() => {
      if (destroyed || data()) return;
      loadError = true;
      update();
    });
  }

  return {
    destroy() {
      destroyed = true;
      unsubscribe();
      stopBrowse();
    },
  };
}
