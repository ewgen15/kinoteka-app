// Режим «Гортати»: повноекранний попап поверх бібліотеки (Design/prototype/browse-immersive-demo.html).
// mountBrowse(container, {titles, genres, ctx, onOpen, onClose}) → {destroy()}. Фон — лише кольори, жодних картинок.

import { el, format, icon } from '../ui.js';

const INFO_DELAY_MS = 110;
const CLOSE_FALLBACK_MS = 520; // анімація закриття 460 мс + запас, якщо animationend не прийшов
const LOAD_AHEAD = 10; // скільки мініатюр завантажувати наперед (початково перші 10)
const LOAD_BEHIND = 3;
const UPGRADE_RADIUS = 2; // скільки карток праворуч і ліворуч отримують w780
const WINDOW = 3; // скільки карток праворуч і ліворуч від центру отримують нахил і фон
const REACH = 1.6; // |d| у картках, далі якого нахил і зсув не ростуть

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function mountBrowse(container, { titles = [], genres = [], ctx, onOpen, onClose } = {}) {
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const list = titles;
  let current = -1;
  let slotW = 1; // ширина слота (--sw), картка центру ≈ 0,8 від неї
  let cardW = 1; // ширина картки (--cw)
  let infoTimer = 0;
  let frame = 0;
  let resizeFrame = 0;
  let dragFrom = null;
  let dragStart = 0;
  let dragTimer = 0;
  let closeTimer = 0;
  let closing = false;
  let destroyed = false;
  let paintedLo = 0;
  let paintedHi = -1;

  const fx = el('div', { class: 'browse-fx', 'aria-hidden': 'true' });
  const shade = el('div', { class: 'browse-shade', 'aria-hidden': 'true' });
  const closeButton = el(
    'button',
    { type: 'button', class: 'browse-close', 'aria-label': 'Закрити', onclick: close },
    icon('x', { size: 20 }),
  );
  const count = el('div', { class: 'browse-count caption text-2' });
  const top = el('div', { class: 'browse-top' }, closeButton, count);
  const rail = el('div', { class: 'browse-rail', tabindex: '0', role: 'group', 'aria-label': 'Гортати фільми' });
  const info = el('div', { class: 'browse-info', 'aria-live': 'polite' });
  const open = el('button', { type: 'button', class: 'btn btn-primary browse-open', onclick: openCurrent }, 'Відкрити');
  const empty = el('div', { class: 'browse-empty text-2' }, 'Нічого не знайдено');
  const root = el(
    'div',
    { class: 'browse', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Гортати' },
    fx,
    shade,
    top,
    rail,
    info,
    open,
  );
  container.replaceChildren(root);

  /* ---------- картки й фон ---------- */

  function colorVars(title) {
    const colors = title.backdrop_colors;
    if (Array.isArray(colors) && colors.length >= 3) return colors.slice(0, 3);
    return ['var(--accent-soft)', 'var(--surface-2)', 'var(--surface-1)'];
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

  function renderCards() {
    clearTimeout(infoTimer);
    current = -1;
    info.replaceChildren();
    if (!list.length) {
      fx.replaceChildren();
      rail.replaceChildren(empty);
      count.textContent = '';
      open.hidden = true;
      return;
    }
    open.hidden = false;
    fx.replaceChildren(
      ...list.map((t) => {
        const layer = el('div', { class: 'browse-fx-layer' });
        colorVars(t).forEach((c, k) => layer.style.setProperty(`--c${k + 1}`, c));
        return layer;
      }),
    );
    rail.replaceChildren(
      ...list.map((t) => el('div', { class: 'browse-slot', dataset: { id: t.id } }, el('div', { class: 'browse-card' }, poster(t)))),
    );
    paintedLo = 0;
    paintedHi = -1;
    size();
    go(0, false);
    paint();
  }

  // розмір картки з висоти рейки; ті самі формули, що в демо: картка = min(0,7 × ширина, (висота − 24) / 1,5)
  function size() {
    const cw = Math.max(0, Math.round(Math.min(root.clientWidth * 0.7, (rail.clientHeight - 24) / 1.5)));
    cardW = cw || 1;
    slotW = Math.max(1, Math.round(cw * 0.8));
    rail.style.setProperty('--cw', `${cw}px`);
    rail.style.setProperty('--sw', `${slotW}px`);
  }

  // Малюємо лише картки поруч із центром і без читання розкладки в циклі: слоти однакової ширини,
  // тож відстань d = i - scrollLeft / slotW. Раніше 211 читань offsetLeft за кадр давали «звичайний слайдер».
  function paint() {
    const slots = rail.children;
    const n = list.length;
    if (!n || slots.length !== n) return;
    const pos = rail.scrollLeft / slotW;
    const best = clamp(Math.round(pos), 0, n - 1);
    const lo = Math.max(0, Math.floor(pos) - WINDOW);
    const hi = Math.min(n - 1, Math.ceil(pos) + WINDOW);
    for (let i = paintedLo; i <= paintedHi; i += 1) {
      if (i < lo || i > hi) reset(i);
    }
    for (let i = lo; i <= hi; i += 1) {
      const d = i - pos; // відстань від центру в картках
      const a = Math.abs(d);
      const c = clamp(d, -REACH, REACH);
      const layer = fx.children[i];
      if (layer) layer.style.opacity = Math.max(0, 1 - a).toFixed(3);
      if (calm) continue;
      const slot = slots[i];
      const card = slot.firstChild;
      const near = Math.min(a, 1);
      card.style.transform = `translate(${(-c * cardW * 0.03).toFixed(1)}px, ${(Math.min(a, REACH) * 26).toFixed(1)}px) rotate(${(c * 8).toFixed(2)}deg) scale(${(1 - near * 0.2).toFixed(3)})`;
      card.style.filter = `brightness(${(1 - near * 0.4).toFixed(3)})`;
      card.style.willChange = 'transform'; // GPU-шар лише для вікна ±3, інакше iOS вбиває вкладку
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
    slot.firstChild.style.willChange = '';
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
      const rating = format.ratingValue(t.rating); // без назви джерела: тегам у рядку бракує місця
      info.replaceChildren(
        el(
          'div',
          { class: 'browse-sub caption text-2' },
          t.year ?? '',
          format.originalTitle(t) ? el('span', { class: 'browse-original' }, ` · ${format.originalTitle(t)}`) : null,
        ),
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
    // слоти однакові, а перший центрований при scrollLeft 0, тож позиція i — це i × slotW
    rail.scrollTo({ left: clamp(i, 0, list.length - 1) * slotW, behavior: smooth && !calm ? 'smooth' : 'auto' });
  }

  function openCurrent() {
    const t = list[Math.max(0, current)];
    if (t) onOpen?.(t.id);
  }

  /* ---------- закриття ---------- */

  // Закриття: спершу анімація зсуву вниз, потім onClose (бібліотека повертає сітку).
  function close() {
    if (destroyed || closing) return;
    if (calm) {
      onClose?.();
      return;
    }
    closing = true;
    root.classList.add('is-closing');
    closeTimer = setTimeout(finishClose, CLOSE_FALLBACK_MS);
  }

  function finishClose() {
    clearTimeout(closeTimer);
    if (destroyed || !closing) return;
    closing = false;
    onClose?.();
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

  // Esc закриває; Tab не виводить фокус із попапа (кнопки закриття, рейки, «Відкрити»).
  function onDocumentKey(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'Tab') {
      const items = [closeButton, rail, open].filter((node) => !node.hidden);
      const at = items.indexOf(document.activeElement);
      const last = items.length - 1;
      const next = event.shiftKey ? (at <= 0 ? last : at - 1) : at < 0 || at === last ? 0 : at + 1;
      event.preventDefault();
      items[next].focus();
    }
  }

  // сторінка під попапом не прокручується: колесо горизонтально гортає рейку, решта ігнорується
  function onWheel(event) {
    event.preventDefault();
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) rail.scrollLeft += event.deltaX;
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
  root.addEventListener('wheel', onWheel, { passive: false });
  root.addEventListener('animationend', (event) => {
    if (event.target === root && closing) finishClose();
  });
  document.addEventListener('keydown', onDocumentKey);
  // розмір і малювання — у наступному кадрі, інакше WebKit скаржиться на «ResizeObserver loop»
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
      size();
      paint();
    });
  });
  observer.observe(rail);

  renderCards();
  rail.focus({ preventScroll: true });

  return {
    destroy() {
      destroyed = true;
      observer.disconnect();
      cancelAnimationFrame(frame);
      cancelAnimationFrame(resizeFrame);
      clearTimeout(infoTimer);
      clearTimeout(dragTimer);
      clearTimeout(closeTimer);
      document.removeEventListener('keydown', onDocumentKey);
      rail.removeEventListener('scroll', onScroll);
      rail.removeEventListener('keydown', onKey);
      rail.removeEventListener('pointerdown', onDown);
      rail.removeEventListener('pointermove', onMove);
      rail.removeEventListener('pointerup', onUp);
      rail.removeEventListener('pointercancel', onUp);
      root.removeEventListener('wheel', onWheel);
      root.remove();
    },
  };
}
