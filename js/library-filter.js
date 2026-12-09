// Пошук, фільтри й сортування бібліотеки над знімком (frontend.md §5). Чисті функції, без DOM.

export const SORTS = [
  { id: 'added_desc', label: 'нещодавно додані' },
  { id: 'year_desc', label: 'рік' },
  { id: 'rating_desc', label: 'оцінка IMDb' },
  { id: 'title_asc', label: 'назва А–Я' },
];

/** Типи з чипів: значення фільтра → kind у знімку. */
export const KIND_GROUPS = {
  film: ['film'],
  series: ['series'],
  documentary: ['documentary'],
  anime: ['anime', 'anime_series'],
};

export const emptyFilters = () => ({
  q: '',
  status: 'all', // 'all' | 'to_watch' | 'watched'
  kind: null, // ключ KIND_GROUPS | null
  genres: [], // id жанрів, достатньо одного збігу
  yearFrom: null,
  yearTo: null,
  providers: [], // id платформ, достатньо одного збігу
  imdbMin: null, // 6 | 7 | 8
});

const APOSTROPHES = /[ʼ’‘ʻ`´′]/g;

/**
 * Нижній регістр, без діакритики латиниці, апострофи → '.
 * Кирилицю не розкладаємо: «й» і «ї» — окремі літери, а не «и»/«і» з позначкою.
 */
export function normalize(value) {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/([^Ѐ-ӿ])[̀-ͯ]+/g, '$1')
    .normalize('NFC')
    .replace(APOSTROPHES, "'")
    .trim();
}

export function searchTitles(titles, query) {
  const needle = normalize(query);
  if (!needle) return titles;
  return titles.filter(
    (t) => normalize(t.title_uk).includes(needle) || normalize(t.title_original).includes(needle),
  );
}

const toYear = (value) => {
  const n = Number(value);
  return value === null || value === '' || value === undefined || !Number.isFinite(n) ? null : n;
};

export function matches(title, filters) {
  const f = { ...emptyFilters(), ...filters };
  if (f.status !== 'all' && title.status !== f.status) return false;
  if (f.kind && !(KIND_GROUPS[f.kind] ?? [f.kind]).includes(title.kind)) return false;
  if (f.genres.length && !f.genres.some((id) => title.genre_ids?.includes(id))) return false;
  if (f.providers.length && !f.providers.some((id) => title.provider_ids?.includes(id))) return false;
  const from = toYear(f.yearFrom);
  const to = toYear(f.yearTo);
  if (from !== null || to !== null) {
    if (!title.year) return false;
    if (from !== null && title.year < from) return false;
    if (to !== null && title.year > to) return false;
  }
  if (f.imdbMin) {
    const r = title.rating;
    if (!r || r.source !== 'imdb' || !(r.value >= f.imdbMin)) return false;
  }
  return true;
}

const byAdded = (a, b) => (b.added_at ?? '').localeCompare(a.added_at ?? '');
const collator = new Intl.Collator('uk', { sensitivity: 'base', numeric: true });

const COMPARATORS = {
  added_desc: byAdded,
  // без року — в кінці
  year_desc: (a, b) => (b.year ?? -1) - (a.year ?? -1) || byAdded(a, b),
  // лише IMDb; інші джерела й тайтли без оцінки — після
  rating_desc: (a, b) => imdb(b) - imdb(a) || byAdded(a, b),
  title_asc: (a, b) => collator.compare(a.title_uk, b.title_uk) || byAdded(a, b),
};

function imdb(title) {
  const r = title.rating;
  return r && r.source === 'imdb' && Number.isFinite(r.value) ? r.value : -1;
}

export function sortTitles(titles, sort = 'added_desc') {
  return [...titles].sort(COMPARATORS[sort] ?? COMPARATORS.added_desc);
}

/** Пошук → фільтри → сортування. */
export function applyAll(titles, filters, sort) {
  const f = { ...emptyFilters(), ...filters };
  return sortTitles(searchTitles(titles, f.q).filter((t) => matches(t, f)), sort);
}

/** Скільки значень активно у шторці «Фільтри»: кожен жанр і платформа окремо, рік і оцінка по одному. */
export function sheetFilterCount(filters) {
  const f = { ...emptyFilters(), ...filters };
  return (
    f.genres.length +
    f.providers.length +
    (toYear(f.yearFrom) !== null || toYear(f.yearTo) !== null ? 1 : 0) +
    (f.imdbMin ? 1 : 0)
  );
}

/** Чи активне хоч щось, крім пошуку (статус, тип, шторка). */
export function hasActiveFilters(filters) {
  const f = { ...emptyFilters(), ...filters };
  return f.status !== 'all' || Boolean(f.kind) || sheetFilterCount(f) > 0;
}

const plural = (n, [one, few, many]) => {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
};

/** «215 тайтлів» без звуження, «12 з 215» з пошуком чи фільтром. */
export function counterText(shown, total, narrowed) {
  if (narrowed) return `${shown} з ${total}`;
  return `${total} ${plural(total, ['тайтл', 'тайтли', 'тайтлів'])}`;
}
