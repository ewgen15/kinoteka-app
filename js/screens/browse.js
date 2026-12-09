// Режим «Гортати»: віяло A, фон кольорами палітри (DESIGN-BRIEF §4.8, frontend.md §6, palette.md §4).
// mountBrowse(container, {titles, genres, ctx, onOpen}) → {destroy()}. Фон — лише кольори, жодних картинок.

import { el, format, icon } from '../ui.js';

const MAX_DECKS = 10;
const INFO_DELAY_MS = 110;
const DEAL_MS = 380;
const DEAL_STEP_MS = 60;
const DEAL_MAX = 4;
const LOAD_AHEAD = 10; // скільки мініатюр завантажувати наперед (початково перші 10)
const LOAD_BEHIND = 3;
const UPGRADE_RADIUS = 2; // скільки карток праворуч і ліворуч отримують w780
const WINDOW = 3; // скільки карток праворуч і ліворуч від центру отримують нахил і фон
const REACH = 1.6; // |d| у картках, далі якого нахил і зсув не ростуть

export function mountBrowse(container, { titles = [], genres = [], ctx, onOpen } = {}) {
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const all = titles;
  const decks = buildDecks(all, genres);
  let deck = 'all';
  let list = all;
  let current = -1;
  let infoTimer = 0;
  let frame = 0;
  let resizeFrame = 0;
  let dragFrom = null;
  let dragStart = 0;
  let dragTimer = 0;
  let destroyed = false;
  let paintedLo = 0;
  let paintedHi = -1;

  const root = el('div', { class: 'browse' });
  const fx = el('div', { class: 'browse-fx', 'aria-hidden': 'true' });
  const shade = el('div', { class: 'browse-shade', 'aria-hidden': 'true' });
  const deckRow = el('div', { class: 'browse-decks', role: 'group', 'aria-label': 'Добірки' });
  const rail = el('div', {
    class: 'browse-rail',
    tabindex: '0',
    role: 'group',
    'aria-label': 'Гортати фільми',
  });
  const info = el('div', { class: 'browse-info', 'aria-live': 'polite' });
  const count = el('div', { class: 'browse-count caption text-2' });
  const open = el('button', { type: 'button', class: 'btn btn-primary browse-open', onclick: openCurrent }, 'Відкрити');
  const empty = el('div', { class: 'browse-empty text-2' }, 'Нічого не знайдено');
  const ui = el('div', { class: 'browse-ui' }, deckRow, rail, info, count, open);
  root.append(fx, shade, ui);
  container.replaceChildren(root);

  /* ---------- добірки ---------- */

  function renderDecks() {
    deckRow.replaceChildren(
      ...[{ id: 'all', name: 'Усі' }, ...decks].map((d) =>
        el(
          'button',
          {
            type: 'button',
            class: `chip${d.id === deck ? ' is-on' : ''}`,
            'aria-pressed': String(d.id === deck),
            onclick: () => pickDeck(d.id),
          },
          d.name,
        ),
      ),
    );
  }

  function pickDeck(id) {
    if (id === deck) return;
    deck = id;
    list = id === 'all' ? all : all.filter((t) => (t.genre_ids ?? []).includes(id));
    renderDecks();
    renderCards(0);
    if (!calm) {
      [...rail.children].forEach((slot, i) => {
        slot.animate(
          [
            { opacity: 0, translate: '60px 0' },
            { opacity: 1, translate: '0 0' },
          ],
          { duration: DEAL_MS, delay: Math.min(i, DEAL_MAX) * DEAL_STEP_MS, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' },
        );
      });
    }
  }

  /* ---------- картки й фон ---------- */

  function colorVars(title) {
    const colors = title.backdrop_colors;
    if (Array.isArray(colors) && colors.length >= 3) return colors.slice(0, 3);
    return ['var(--accent-soft)', 'var(--surface-2)', 'var(--surface-1)'];
  }

  function applyVars(node, title) {
    colorVars(title).forEach((c, k) => node.style.setProperty(`--c${k + 1}`, c));
  }

  function poster(title) {
    // Усі картки стартують з мініатюри w342 (вона ще й у кеші service worker), а w780 дотягується лише
    // для карток поруч із поточною: 200 великих постерів одразу — це ~25 МБ і порожні картки.
    const src = title.poster?.w342 ?? title.poster?.w780;
    if (!src) {
      return el(
        'div',
        { class: 'placeholder' },
        icon('film'),
        el('span', { class: 'placeholder-title' }, title.title_uk || title.title_original || ''),
      );
    }
    // src ставимо пізніше (loadNear): спершу лише найближчі картки, решта підвантажується під час гортання.
    const img = el('img', {
      alt: title.title_uk || title.title_original || '',
      crossorigin: 'anonymous',
      draggable: 'false',
      decoding: 'async',
    });
    img.dataset.src = src;
    const big = title.poster?.w780;
    if (big && big !== src) img.dataset.big = big;
    return img;
  }

  /** Підвантажує мініатюри для найближчих карток, а для центральних ±UPGRADE_RADIUS ще й w780. */
  function loadNear(i) {
    const slots = rail.children;
    const from = Math.max(0, i - LOAD_BEHIND);
    const to = Math.min(slots.length - 1, i + LOAD_AHEAD);
    for (let k = from; k <= to; k += 1) {
      const img = slots[k]?.querySelector?.('img');
      if (img?.dataset.src) {
        img.src = ctx.api.imgUrl(img.dataset.src);
        delete img.dataset.src;
      }
      if (Math.abs(k - i) > UPGRADE_RADIUS || !img?.dataset.big || img.dataset.src) continue;
      const url = ctx.api.imgUrl(img.dataset.big);
      delete img.dataset.big;
      const loader = new Image();
      loader.crossOrigin = 'anonymous';
      loader.onload = () => {
        if (!destroyed && img.isConnected) img.src = url;
      };
      loader.src = url;
    }
  }

  function renderCards(start) {
    clearTimeout(infoTimer);
    current = -1;
    root.classList.toggle('is-empty', !list.length);
    if (!list.length) {
      fx.replaceChildren();
      rail.replaceChildren(empty);
      info.replaceChildren();
      count.textContent = '';
      open.hidden = true;
      return;
    }
    open.hidden = false;
    fx.replaceChildren(
      ...list.map((t) => {
        const layer = el('div', { class: 'browse-fx-layer' });
        applyVars(layer, t);
        return layer;
      }),
    );
    rail.replaceChildren(
      ...list.map((t) => {
        const slot = el('div', { class: 'browse-slot', dataset: { id: t.id } }, el('div', { class: 'browse-card' }, poster(t)));
        applyVars(slot, t);
        return slot;
      }),
    );
    paintedLo = 0;
    paintedHi = -1;
    size();
    go(start, false);
    paint();
  }

  function size() {
    const w = Math.min(rail.clientWidth * 0.72, (rail.clientHeight - 36) / 1.5);
    rail.style.setProperty('--w', `${Math.max(0, Math.round(w))}px`);
  }

  // Малюємо лише картки поруч із центром і без читання розкладки в циклі: слоти однакової ширини,
  // тож відстань d = i - scrollLeft / w. Раніше 211 читань offsetLeft за кадр давали «звичайний слайдер».
  function paint() {
    const slots = rail.children;
    const n = list.length;
    if (!n || slots.length !== n) return;
    const w = slots[0].offsetWidth || 1;
    const pos = rail.scrollLeft / w;
    const best = Math.max(0, Math.min(n - 1, Math.round(pos)));
    const lo = Math.max(0, Math.floor(pos) - WINDOW);
    const hi = Math.min(n - 1, Math.ceil(pos) + WINDOW);
    for (let i = paintedLo; i <= paintedHi; i += 1) {
      if (i >= lo && i <= hi) continue;
      reset(i);
    }
    for (let i = lo; i <= hi; i += 1) {
      const d = i - pos; // відстань від центру в картках
      const a = Math.abs(d);
      const c = Math.max(-REACH, Math.min(REACH, d));
      const layer = fx.children[i];
      if (layer) layer.style.opacity = Math.max(0, 1 - a).toFixed(3);
      if (calm) continue;
      const slot = slots[i];
      const card = slot.firstChild;
      const near = Math.min(a, 1);
      card.style.transform = `translate(${-c * w * 0.035}px, ${Math.min(a, REACH) * 18}px) rotate(${c * 6}deg) scale(${1 - near * 0.13})`;
      card.style.filter = `brightness(${1 - near * 0.35})`;
      slot.style.zIndex = String(100 - Math.round(a * 10));
    }
    paintedLo = lo;
    paintedHi = hi;
    if (best !== current) select(best);
  }

  function reset(i) {
    const slot = rail.children[i];
    const layer = fx.children[i];
    if (layer) layer.style.opacity = '0';
    if (!slot || calm) return;
    slot.firstChild.style.transform = '';
    slot.firstChild.style.filter = '';
    slot.style.zIndex = '';
  }

  function select(i) {
    current = i;
    loadNear(i);
    const t = list[i];
    count.textContent = `${i + 1} з ${list.length}`;
    info.classList.add('is-out');
    clearTimeout(infoTimer);
    infoTimer = setTimeout(() => {
      if (destroyed) return;
      const names = (t.genre_ids ?? []).map((id) => genreName(id)).filter(Boolean).slice(0, 2);
      const rating = format.rating(t.rating);
      info.replaceChildren(
        el('div', { class: 'caption text-2' }, t.year ?? ''),
        el('h2', { class: 'title-2 browse-title' }, t.title_uk || t.title_original || ''),
        el(
          'div',
          { class: 'browse-tags' },
          names.map((n) => el('span', { class: 'browse-tag label' }, n)),
          rating ? el('span', { class: 'browse-tag label' }, `★ ${rating}`) : null,
        ),
      );
      info.classList.remove('is-out');
    }, INFO_DELAY_MS);
  }

  function genreName(id) {
    return genres.find((g) => g.id === id)?.name;
  }

  function go(i, smooth = true) {
    const slots = rail.children;
    const slot = slots[Math.max(0, Math.min(list.length - 1, i))];
    if (!slot) return;
    rail.scrollTo({ left: slot.offsetLeft - slots[0].offsetLeft, behavior: smooth && !calm ? 'smooth' : 'auto' });
  }

  function openCurrent() {
    const t = list[Math.max(0, current)];
    if (t) onOpen?.(t.id);
  }

  /* ---------- керування ---------- */

  function onScroll() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(paint);
  }

  function onKey(event) {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      go(current + 1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      go(current - 1);
    }
  }

  // мишка: перетягування; на телефоні працює рідний інерційний скрол
  function onDown(event) {
    if (event.pointerType !== 'mouse') return;
    dragFrom = event.clientX;
    dragStart = rail.scrollLeft;
    clearTimeout(dragTimer);
    rail.classList.add('is-drag');
    rail.setPointerCapture(event.pointerId);
  }
  function onMove(event) {
    if (dragFrom !== null) rail.scrollLeft = dragStart - (event.clientX - dragFrom);
  }
  function onUp() {
    if (dragFrom === null) return;
    dragFrom = null;
    go(current);
    dragTimer = setTimeout(() => rail.classList.remove('is-drag'), 420);
  }

  rail.addEventListener('scroll', onScroll, { passive: true });
  rail.addEventListener('keydown', onKey);
  rail.addEventListener('pointerdown', onDown);
  rail.addEventListener('pointermove', onMove);
  rail.addEventListener('pointerup', onUp);
  rail.addEventListener('pointercancel', onUp);
  // розмір і малювання — у наступному кадрі, інакше WebKit скаржиться на «ResizeObserver loop»
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
      size();
      paint();
    });
  });
  observer.observe(rail);

  renderDecks();
  renderCards(0);
  rail.focus({ preventScroll: true });

  return {
    destroy() {
      destroyed = true;
      observer.disconnect();
      cancelAnimationFrame(frame);
      cancelAnimationFrame(resizeFrame);
      clearTimeout(infoTimer);
      clearTimeout(dragTimer);
      rail.removeEventListener('scroll', onScroll);
      rail.removeEventListener('keydown', onKey);
      rail.removeEventListener('pointerdown', onDown);
      rail.removeEventListener('pointermove', onMove);
      rail.removeEventListener('pointerup', onUp);
      rail.removeEventListener('pointercancel', onUp);
      root.remove();
    },
  };
}

/** «Усі» + жанри поточного списку за спаданням кількості, до 10. */
function buildDecks(titles, genres) {
  const counts = new Map();
  for (const t of titles) for (const id of t.genre_ids ?? []) counts.set(id, (counts.get(id) ?? 0) + 1);
  return genres
    .filter((g) => counts.has(g.id))
    .map((g) => ({ id: g.id, name: g.name, n: counts.get(g.id) }))
    .sort((a, b) => b.n - a.n)
    .slice(0, MAX_DECKS);
}
