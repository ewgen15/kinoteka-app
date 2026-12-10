// Спільні примітиви інтерфейсу: іконки, DOM, тост, банер, шторка, форматування.
// Дані потрапляють у DOM лише як текст (без innerHTML).

// Спрайт вставляється в документ один раз: зовнішні <use href="файл#id"> WebKit перезапитує,
// і без мережі іконки (зокрема в офлайн-банері) зникають.
const SPRITE_URL = new URL('../icons/sprite.svg', import.meta.url);
let sprite = null;

export function loadSprite() {
  sprite ??= fetch(SPRITE_URL)
    .then(async (response) => {
      if (!response.ok) throw new Error(`sprite ${response.status}`);
      const doc = new DOMParser().parseFromString(await response.text(), 'image/svg+xml');
      document.body.prepend(document.importNode(doc.documentElement, true));
    })
    .catch((error) => {
      sprite = null; // наступна іконка спробує ще раз
      console.warn(error);
    });
  return sprite;
}

/** <svg class="icon"> з Lucide-спрайта. size: 24 (за замовч.) або 20. */
export function icon(name, { size = 24, label } = {}) {
  loadSprite();
  const template = document.createElement('template');
  template.innerHTML = '<svg class="icon" focusable="false"><use></use></svg>';
  const svg = template.content.firstElementChild;
  if (size === 20) svg.classList.add('icon-sm');
  if (label) {
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', label);
  } else {
    svg.setAttribute('aria-hidden', 'true');
  }
  svg.firstElementChild.setAttribute('href', `#i-${name}`);
  return svg;
}

/**
 * el('button', {class: 'btn', onclick: fn, 'aria-label': 'Назад'}, 'текст', node, [nodes])
 * on* — слухачі; dataset/style — обʼєкти; false/null/undefined пропускаються.
 */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (name.startsWith('on') && typeof value === 'function') node.addEventListener(name.slice(2), value);
    else if (name === 'class') node.className = value;
    else if (name === 'dataset') Object.assign(node.dataset, value);
    else if (name === 'style' && typeof value === 'object') {
      for (const [prop, v] of Object.entries(value)) node.style.setProperty(prop, v);
    } else node.setAttribute(name, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : String(child));
  }
  return node;
}

/** Один тост за раз. З дією — 5 с, без — 4 с. kind: undefined | 'danger'. */
export function createToaster(host) {
  let current = null;
  let timer = 0;

  function hide() {
    clearTimeout(timer);
    current?.remove();
    current = null;
  }

  function show(text, { actionLabel, onAction, timeout, kind } = {}) {
    hide();
    const action = actionLabel
      ? el(
          'button',
          {
            type: 'button',
            class: 'toast-action',
            onclick: () => {
              hide();
              onAction?.();
            },
          },
          actionLabel,
        )
      : null;
    current = el(
      'div',
      { class: kind === 'danger' ? 'toast is-danger' : 'toast' },
      el('span', { class: 'toast-text' }, text),
      action,
    );
    host.append(current);
    timer = setTimeout(hide, timeout ?? (actionLabel ? 5000 : 4000));
  }

  return { show, hide };
}

/** Банер над вмістом екрана. kind: 'offline' | 'error'. */
export function createBanner(host) {
  function hide() {
    host.replaceChildren();
    host.hidden = true;
  }

  function show(kind, text, { actionLabel, onAction } = {}) {
    const banner = el(
      'div',
      { class: `banner banner-${kind}`, role: kind === 'error' ? 'alert' : 'status' },
      icon(kind === 'offline' ? 'wifi-off' : 'triangle-alert', { size: 20 }),
      el('span', { class: 'banner-text' }, text),
      actionLabel
        ? el('button', { type: 'button', class: 'banner-action', onclick: () => onAction?.() }, actionLabel)
        : null,
    );
    host.replaceChildren(banner);
    host.hidden = false;
  }

  hide();
  return { show, hide };
}

/**
 * Нижня шторка поверх застосунку.
 * sheet({title, content, footer, action, onClose}) → {el, close()}
 * content/footer/action — Node або масив; закривається дотиком по тлу, Escape і зміною маршруту.
 */
export function sheet({ title, content, footer, action, onClose } = {}) {
  const returnFocus = document.activeElement;
  let closed = false;

  const panel = el(
    'div',
    { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1' },
    el('div', { class: 'sheet-head' }, el('h2', { class: 'title-2' }, title), action),
    el('div', { class: 'sheet-body' }, content),
    footer ? el('div', { class: 'sheet-foot' }, footer) : null,
  );
  const backdrop = el('div', { class: 'sheet-backdrop' }, panel);

  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('hashchange', close);
    backdrop.remove();
    returnFocus?.focus?.();
    onClose?.();
  }
  function onKey(event) {
    if (event.key === 'Escape') close();
  }

  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });
  document.addEventListener('keydown', onKey);
  window.addEventListener('hashchange', close);
  document.body.append(backdrop);
  panel.focus();
  return { el: panel, close };
}

/* ---------- форматування ---------- */

const KINDS = {
  film: 'Фільм',
  series: 'Серіал',
  documentary: 'Документальний',
  anime: 'Аніме',
  anime_series: 'Аніме-серіал',
};

const RATING_SOURCES = { imdb: 'IMDb', tmdb: 'TMDB', rt_critics: 'RT', rt_audience: 'RT глядачі' };

export const format = {
  kind: (kind) => KINDS[kind] ?? '',

  /** «2023 · Фільм» */
  yearKind: (title) => [title.year, KINDS[title.kind]].filter(Boolean).join(' · '),

  /** plural(3, ['сезон', 'сезони', 'сезонів']) → 'сезони' */
  plural(n, [one, few, many]) {
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
    return many;
  },

  /** 180 → «3 год 0 хв», 45 → «45 хв» */
  duration(minutes) {
    if (!minutes) return '';
    const h = Math.floor(minutes / 60);
    return h ? `${h} год ${minutes % 60} хв` : `${minutes} хв`;
  },

  seasons(n) {
    return n ? `${n} ${format.plural(n, ['сезон', 'сезони', 'сезонів'])}` : '';
  },

  ratingSource: (source) => RATING_SOURCES[source] ?? source,

  // оригінальна назва, якщо вона відрізняється від української; інакше ''
  originalTitle(title) {
    const original = title.title_original;
    return original && original !== title.title_uk ? original : '';
  },

  /** Значення без джерела: «8,3»; для шкали 100 — «93%». */
  ratingValue(rating) {
    if (!rating || rating.value === null || rating.value === undefined) return '';
    if (rating.scale === 100) return `${Math.round(rating.value)}%`;
    return Number(rating.value).toFixed(1).replace('.', ',');
  },

  /** «IMDb 8,3», «RT 93%» */
  rating(rating) {
    const value = format.ratingValue(rating);
    return value ? `${format.ratingSource(rating.source)} ${value}` : '';
  },

  /** «12.03.2025» */
  date(value) {
    if (!value) return '';
    return new Intl.DateTimeFormat('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(value));
  },

  /** «дд.мм, гг:хх» */
  dateTime(value) {
    if (!value) return '';
    const d = new Date(value);
    const two = (n) => String(n).padStart(2, '0');
    return `${two(d.getDate())}.${two(d.getMonth() + 1)}, ${two(d.getHours())}:${two(d.getMinutes())}`;
  },
};
