// Екрани «Деталі» (#/title/<id>) і «Превʼю» (#/preview/<тип>/<tmdb_id>): DESIGN-BRIEF §4.3, §4.5.
// Дані потрапляють у DOM лише як текст; кольорів тут немає (лише класи з css).

import { el, format, icon, sheet } from '../ui.js';

const LONG_TITLE = 40;
const MORE_LINES = 5;
const DONE_MS = 1000;
const OFFLINE_NOTE = "Потрібне з'єднання";
const STATUS_ERROR = 'Не вдалося зберегти. Спробуйте ще раз.';
const ADD_ERROR = 'Не вдалося додати. Спробуйте ще раз.';
const DELETE_ERROR = 'Не вдалося видалити. Спробуйте ще раз.';
const LOAD_ERROR = 'Не вдалося завантажити деталі. Спробуйте ще раз.';
const VIA = {
  app: 'через застосунок',
  skill: 'через скіл',
  migration: 'перенесено з Notion',
};

let active = null;

export default {
  mount(container, ctx, params) {
    active?.destroy();
    active = createDetails(container, ctx, params);
    return active.start();
  },
  unmount() {
    active?.destroy();
    active = null;
  },
};

function createDetails(container, ctx, params) {
  const isPreview = params.mode === 'preview';
  let destroyed = false;
  let data = null; // картка зі знімка (поки йде запит) або повний обʼєкт
  let full = false; // true, коли data — повні Деталі/Превʼю
  let status = null; // 'to_watch' | 'watched' (Деталі)
  let busy = false;
  let loadFailed = null; // помилка завантаження, коли показувати нічого
  let segment = 'to_watch'; // Превʼю: «У список» | «Вже переглянуто»
  let phase = 'idle'; // Превʼю: idle | adding | done | duplicate
  let duplicateId = null;
  let viewer = null;
  let bannerShown = false;
  const timers = new Set();
  const cleanups = [];

  /* ---------- каркас: частини перемальовуються окремо ---------- */

  const heroEl = el('div', { class: 'details-hero' });
  const headEl = el('div', { class: 'details-head' });
  const metricsEl = el('div', { class: 'details-metrics' });
  const actionEl = el('div', { class: 'details-action' });
  const restEl = el('div', { class: 'details-rest' });
  const root = el(
    'div',
    { class: 'details', dataset: { mode: isPreview ? 'preview' : 'title' } },
    heroEl,
    el('div', { class: 'details-body' }, headEl, metricsEl, actionEl, restEl),
  );
  container.replaceChildren(root);

  // replaceChildren перетворює null на текст «null», тому порожнє відсіюємо
  const fill = (node, ...children) => node.replaceChildren(...children.flat().filter(Boolean));

  const later = (fn, ms) => {
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, ms);
    timers.add(id);
  };
  const listen = (target, name, fn) => {
    target.addEventListener(name, fn);
    cleanups.push(() => target.removeEventListener(name, fn));
  };

  /* ---------- допоміжне ---------- */

  const online = () => ctx.online();
  const titleText = () => data?.title_uk || data?.title_original || '';

  function image(src, alt = '') {
    const img = el('img', { src, alt, crossorigin: 'anonymous', decoding: 'async', draggable: 'false' });
    return img;
  }

  function placeholder(name) {
    return el('div', { class: 'placeholder' }, icon('film'), name ? el('span', { class: 'placeholder-title' }, name) : null);
  }

  /* ---------- обкладинка ---------- */

  // обкладинка — кадр без тексту (обрізається по вертикалі); постер лише коли кадрів нема.
  // Кадр з обкладинки не повторюється в рядку кадрів.
  function heroStill() {
    return data?.stills?.find((s) => s?.w780)?.w780 || null;
  }

  function heroSource() {
    return ctx.api.imgUrl(heroStill() || data?.poster?.w780 || data?.poster?.w342 || null);
  }

  function renderHero() {
    const src = heroSource();
    const nav = el(
      'div',
      { class: 'details-nav' },
      el('button', { type: 'button', class: 'btn btn-icon details-back', 'aria-label': 'Назад', onclick: () => ctx.back() }, icon('chevron-left')),
      !isPreview && full
        ? el('button', { type: 'button', class: 'btn btn-icon details-more', 'aria-label': 'Меню', onclick: openMenu }, icon('ellipsis'))
        : null,
    );
    let media;
    // поки вантажаться повні дані, обкладинка ще не відома (у знімку лише постер): не показуємо
    // «стару» картинку, яка потім змінюється на кадр, а лише темне тло, і кадр з'являється плавно
    const waiting = !full && !loadFailed;
    if (waiting) {
      media = el('div', { class: 'details-cover is-waiting' });
      heroEl.classList.remove('is-empty');
    } else if (src) {
      media = image(src);
      media.classList.add('details-cover');
      const reveal = () => media.classList.add('is-ready');
      media.addEventListener('load', reveal, { once: true });
      if (media.complete) reveal();
      media.addEventListener('error', () => {
        media.replaceWith(el('div', { class: 'details-cover is-empty' }, icon('film')));
        heroEl.classList.add('is-empty');
      });
    } else {
      media = el('div', { class: 'details-cover is-empty' }, icon('film'));
    }
    if (!waiting) heroEl.classList.toggle('is-empty', !src);
    fill(heroEl, media, el('div', { class: 'details-scrim' }), nav);
  }

  /* ---------- заголовок ---------- */

  function metaLine() {
    const parts = [data.year, format.kind(data.kind)];
    if (full) parts.push(data.kind === 'series' || data.kind === 'anime_series' || data.seasons ? format.seasons(data.seasons) : format.duration(data.runtime_min));
    return parts.filter(Boolean).join(' · ');
  }

  function renderHead() {
    if (!data) {
      fill(headEl);
      return;
    }
    const name = titleText();
    const original = data.title_original && data.title_original !== data.title_uk ? data.title_original : '';
    fill(headEl,
      el('h1', { class: name.length > LONG_TITLE ? 'details-title title-1' : 'details-title display' }, name),
      original ? el('p', { class: 'details-original text-2' }, original) : null,
      el('p', { class: 'details-meta caption text-2' }, metaLine()),
    );
  }

  /* ---------- оцінки ---------- */

  function renderMetrics() {
    if (loadFailed) return fill(metricsEl);
    if (!full) {
      fill(metricsEl, el('div', { class: 'skeleton details-sk-chip' }), el('div', { class: 'skeleton details-sk-chip' }));
      return;
    }
    const list = (data.ratings?.length ? data.ratings : data.rating ? [data.rating] : []).filter(
      (r) => format.ratingValue(r),
    );
    if (!list.length) {
      fill(metricsEl, el('p', { class: 'caption text-3 details-no-ratings' }, 'Оцінок поки немає'));
      return;
    }
    fill(metricsEl,
      ...list.map((r) =>
        el(
          'span',
          { class: r.archived ? 'metric is-archive' : 'metric' },
          el('span', { class: 'metric-src' }, format.ratingSource(r.source)),
          el('span', { class: 'metric-val' }, format.ratingValue(r) + (r.archived ? ' · з архіву' : '')),
        ),
      ),
    );
  }

  /* ---------- головна дія ---------- */

  function offlineNote() {
    return online() ? null : el('p', { class: 'caption text-3 details-offline-note' }, OFFLINE_NOTE);
  }

  function renderAction() {
    if (loadFailed) {
      fill(actionEl);
      return;
    }
    if (!full) {
      fill(actionEl, el('div', { class: 'skeleton details-sk-btn' }));
      return;
    }
    if (isPreview) return renderPreviewAction();

    const watched = status === 'watched';
    const button = el(
      'button',
      {
        type: 'button',
        class: watched ? 'btn btn-outline details-status' : 'btn btn-primary details-status',
        disabled: busy || !online(),
        onclick: () => changeStatus(watched ? 'to_watch' : 'watched'),
      },
      watched ? '✓ Переглянуто · повернути в список' : 'Позначити переглянутим',
    );
    fill(actionEl, button, trailerLink(), offlineNote());
  }

  // трейлер: українською, а коли її нема — англійською (з позначкою)
  function trailerLink() {
    const trailer = data?.trailer;
    if (!trailer?.url) return null;
    const uk = trailer.lang === 'uk';
    return el(
      'a',
      {
        class: 'btn btn-outline details-trailer',
        href: trailer.url,
        target: '_blank',
        rel: 'noopener noreferrer',
        'aria-label': uk ? 'Дивитись трейлер українською' : 'Дивитись трейлер англійською',
      },
      el('span', { class: 'details-trailer-flag', 'aria-hidden': 'true' }, uk ? '🇺🇦' : '🇬🇧'),
      'Дивитись трейлер',
    );
  }

  function renderPreviewAction() {
    if (phase === 'duplicate') {
      fill(actionEl,
        el(
          'button',
          { type: 'button', class: 'btn btn-outline details-open', onclick: () => ctx.navigate('#/title/' + duplicateId) },
          '✓ Уже в бібліотеці · Відкрити',
        ),
      );
      return;
    }
    const adding = phase === 'adding';
    const done = phase === 'done';
    const button = el(
      'button',
      {
        type: 'button',
        class: done ? 'btn btn-primary is-done details-add' : adding ? 'btn btn-primary is-loading details-add' : 'btn btn-primary details-add',
        disabled: adding || done || !online(),
        onclick: addToLibrary,
      },
      done ? '✓ Додано' : adding ? '' : 'Додати в бібліотеку',
    );
    const options = [
      ['to_watch', 'У список'],
      ['watched', 'Вже переглянуто'],
    ];
    const segments = el(
      'div',
      { class: 'segmented details-segments', role: 'group', 'aria-label': 'Статус після додавання' },
      options.map(([value, label]) =>
        el(
          'button',
          {
            type: 'button',
            'aria-pressed': String(segment === value),
            disabled: adding || done,
            onclick: () => {
              segment = value;
              renderAction();
            },
          },
          label,
        ),
      ),
    );
    fill(actionEl, button, trailerLink(), offlineNote(), segments);
  }

  /* ---------- решта: кадри, опис, жанри, платформи ---------- */

  function renderRest() {
    if (loadFailed) {
      fill(restEl,
        el(
          'div',
          { class: 'empty details-error' },
          icon('triangle-alert'),
          el('p', { class: 'empty-title' }, loadFailed.code === 'not_found' ? 'Не знайдено' : 'Не вдалося завантажити'),
          el('p', {}, loadFailed.code === 'not_found' ? 'Такого запису немає.' : LOAD_ERROR),
          loadFailed.code === 'not_found'
            ? el('button', { type: 'button', class: 'btn btn-outline', onclick: () => ctx.back() }, 'Назад')
            : el('button', { type: 'button', class: 'btn btn-outline', onclick: () => start() }, 'Повторити'),
        ),
      );
      return;
    }
    if (!full) {
      fill(restEl,
        el('div', { class: 'skeleton details-sk-frame' }),
        el('div', { class: 'skeleton details-sk-line' }),
        el('div', { class: 'skeleton details-sk-line' }),
        el('div', { class: 'skeleton details-sk-line is-short' }),
      );
      return;
    }
    fill(restEl, stillsBlock(), overviewBlock(), genresBlock(), providersBlock(), addedBlock());
    measureOverview();
  }

  function stillsBlock() {
    const used = heroStill();
    const stills = (data.stills || []).map((s) => s?.w780).filter((src) => src && src !== used);
    if (!stills.length) return null;
    return el(
      'div',
      { class: 'details-stills', role: 'list' },
      stills.map((src) => {
        const url = ctx.api.imgUrl(src);
        const frame = el('button', { type: 'button', class: 'details-still', role: 'listitem', 'aria-label': 'Відкрити кадр', onclick: () => openViewer(url) });
        const img = image(url);
        img.addEventListener('error', () => fill(frame, el('div', { class: 'placeholder' }, icon('film'))));
        frame.append(img);
        return frame;
      }),
    );
  }

  let overviewText = null;
  let moreButton = null;

  function overviewBlock() {
    overviewText = null;
    moreButton = null;
    if (!data.overview_uk) return null;
    overviewText = el('p', { class: 'details-overview body is-clamped' }, data.overview_uk);
    moreButton = el(
      'button',
      {
        type: 'button',
        class: 'details-more-btn label',
        hidden: true,
        onclick: () => {
          const open = overviewText.classList.toggle('is-clamped') === false;
          moreButton.textContent = open ? 'Менше' : 'Більше';
        },
      },
      'Більше',
    );
    return el('div', { class: 'details-overview-wrap' }, overviewText, moreButton);
  }

  function measureOverview() {
    const check = () => {
      if (destroyed || !overviewText?.isConnected || !overviewText.classList.contains('is-clamped')) return;
      moreButton.hidden = overviewText.scrollHeight <= overviewText.clientHeight + 1;
    };
    requestAnimationFrame(check);
    document.fonts?.ready.then(check);
  }

  function genresBlock() {
    if (!data.genres?.length) return null;
    return el('div', { class: 'details-genres' }, data.genres.map((g) => el('span', { class: 'chip details-chip' }, g.name)));
  }

  function providersBlock() {
    const p = data.providers || {};
    const flat = p.flatrate || [];
    const seen = new Set();
    const paid = [...(p.rent || []), ...(p.buy || [])].filter((x) => !seen.has(x.id) && seen.add(x.id));
    let body;
    if (flat.length) {
      body = el(
        'div',
        { class: 'details-providers' },
        flat.map((x) =>
          el(
            'div',
            { class: 'details-provider' },
            x.logo ? imageLogo(x) : el('div', { class: 'details-logo' }),
            el('span', { class: 'caption text-2' }, x.name),
          ),
        ),
      );
    } else {
      body = el('p', { class: 'body text-2' }, paid.length ? 'Немає в підписках в Україні' : 'Даних про перегляд в Україні немає');
    }
    return el(
      'div',
      { class: 'details-where' },
      el('h2', { class: 'section-label' }, 'Де дивитись в Україні'),
      body,
      paid.length ? el('p', { class: 'caption text-2' }, 'Оренда або купівля: ' + paid.map((x) => x.name).join(', ')) : null,
      el('p', { class: 'caption text-3' }, 'Дані про перегляд: JustWatch'),
    );
  }

  function imageLogo(x) {
    const logo = el('div', { class: 'details-logo' });
    const img = image(ctx.api.imgUrl(x.logo), x.name);
    img.addEventListener('error', () => img.remove());
    logo.append(img);
    return logo;
  }

  function addedBlock() {
    if (isPreview || !data.added_at) return null;
    const via = VIA[data.added_via];
    return el('p', { class: 'caption text-3 details-added' }, ['Додано ' + format.date(data.added_at), via].filter(Boolean).join(' · '));
  }

  /* ---------- кадр на весь екран ---------- */

  function openViewer(url) {
    closeViewer();
    const close = () => closeViewer();
    viewer = el(
      'div',
      { class: 'details-viewer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Кадр', onclick: close },
      image(url),
      el('button', { type: 'button', class: 'btn btn-icon details-viewer-close', 'aria-label': 'Закрити', onclick: close }, icon('x')),
    );
    document.body.append(viewer);
    viewer.querySelector('button').focus();
  }

  function closeViewer() {
    viewer?.remove();
    viewer = null;
  }

  /* ---------- зміна статусу (Деталі) ---------- */

  async function changeStatus(next, { undo = false } = {}) {
    if (busy) return;
    const prev = status;
    status = next;
    busy = true;
    renderAction();
    try {
      const result = await ctx.api.setStatus(data.id, next);
      if (destroyed) return;
      data = { ...data, ...result };
      status = result.status;
      busy = false;
      renderAction();
      ctx.snapshot.refresh().catch(() => {});
      if (undo) return;
      if (next === 'watched') {
        ctx.toast('Позначено переглянутим', {
          actionLabel: 'Скасувати',
          onAction: () => {
            if (!destroyed) changeStatus('to_watch', { undo: true });
          },
        });
      } else {
        ctx.toast('Повернуто в список');
      }
    } catch {
      status = prev;
      busy = false;
      if (!destroyed) renderAction();
      ctx.toast(STATUS_ERROR, { kind: 'danger' });
    }
  }

  /* ---------- меню «⋯» і видалення ---------- */

  function openMenu() {
    const menu = sheet({
      title: titleText(),
      content: el(
        'button',
        {
          type: 'button',
          class: 'btn details-menu-item',
          onclick: () => {
            menu.close();
            confirmDelete();
          },
        },
        icon('trash-2'),
        'Видалити з бібліотеки',
      ),
    });
  }

  function confirmDelete() {
    const dialog = sheet({
      title: 'Видалити з бібліотеки?',
      content: el('p', { class: 'body text-2' }, `«${titleText()}» зникне з вашої бібліотеки.`),
      footer: [
        el('button', { type: 'button', class: 'btn details-danger', onclick: () => remove(dialog) }, 'Видалити'),
        el('button', { type: 'button', class: 'btn btn-outline', onclick: () => dialog.close() }, 'Скасувати'),
      ],
    });
  }

  async function remove(dialog) {
    if (!online()) {
      dialog.close();
      ctx.toast(OFFLINE_NOTE, { kind: 'danger' });
      return;
    }
    try {
      await ctx.api.deleteTitle(data.id);
    } catch {
      dialog.close();
      ctx.toast(DELETE_ERROR, { kind: 'danger' });
      return;
    }
    dialog.close();
    ctx.snapshot.refresh().catch(() => {});
    ctx.toast('Видалено з бібліотеки');
    if (!destroyed) ctx.navigate('#/library', { replace: true });
  }

  /* ---------- додавання (Превʼю) ---------- */

  function setDuplicate(id) {
    duplicateId = id;
    phase = 'duplicate';
    renderAction();
  }

  async function addToLibrary() {
    if (phase !== 'idle') return;
    phase = 'adding';
    renderAction();
    try {
      const created = await ctx.api.addTitle(params.media_type, params.tmdb_id, segment);
      if (destroyed) return;
      phase = 'done';
      renderAction();
      const refreshed = ctx.snapshot.refresh().catch(() => {});
      later(async () => {
        await refreshed;
        ctx.toast(`Додано: ${titleText()}`, {
          actionLabel: 'Відкрити',
          onAction: () => ctx.navigate('#/title/' + created.id),
        });
        ctx.back();
      }, DONE_MS);
    } catch (error) {
      if (destroyed) return;
      if (error.code === 'duplicate' || error.status === 409) {
        ctx.snapshot.refresh().catch(() => {});
        const id = error.details?.title_id;
        if (id) return setDuplicate(id);
      }
      phase = 'idle';
      renderAction();
      ctx.toast(ADD_ERROR, { kind: 'danger' });
    }
  }

  /* ---------- завантаження ---------- */

  function renderAll() {
    renderHero();
    renderHead();
    renderMetrics();
    renderAction();
    renderRest();
  }

  function hideBanner() {
    if (bannerShown) ctx.banner.hide();
    bannerShown = false;
  }

  async function start() {
    hideBanner();
    loadFailed = null;
    full = false;
    if (!isPreview) {
      const card = ctx.snapshot.get()?.titles?.find((t) => t.id === params.id) ?? null;
      // повні деталі з минулого відкриття: сторінка зʼявляється одразу (і офлайн), потім оновлюється з сервера
      const cached = await ctx.store.loadTitle(params.id);
      if (destroyed) return;
      data = cached ?? card;
      full = Boolean(cached);
      status = card?.status ?? cached?.status ?? null;
    }
    renderAll();
    try {
      const result = isPreview ? await ctx.api.preview(params.media_type, params.tmdb_id) : await ctx.api.getTitle(params.id);
      if (destroyed) return;
      data = result;
      full = true;
      status = result.status;
      if (!isPreview) ctx.store.saveTitle(params.id, result);
      if (isPreview && result.duplicate_of) {
        duplicateId = result.duplicate_of;
        phase = 'duplicate';
      }
    } catch (error) {
      if (destroyed) return;
      if (!isPreview && data && error.code !== 'not_found') {
        // лишаємо картку зі знімка й пропонуємо повторити
        ctx.banner.show('error', LOAD_ERROR, { actionLabel: 'Повторити', onAction: () => start() });
        bannerShown = true;
        return;
      }
      if (error.code === 'not_found' && !isPreview) ctx.store.deleteTitle(params.id);
      loadFailed = error;
    }
    renderAll();
  }

  /* ---------- звʼязок ---------- */

  const refreshAction = () => {
    if (!destroyed) renderAction();
  };
  listen(window, 'online', refreshAction);
  listen(window, 'offline', refreshAction);

  return {
    start,
    destroy() {
      destroyed = true;
      closeViewer();
      hideBanner();
      for (const id of timers) clearTimeout(id);
      timers.clear();
      for (const fn of cleanups) fn();
      cleanups.length = 0;
    },
  };
}
