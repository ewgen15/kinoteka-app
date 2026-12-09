// Клієнт REST API v1 (docs/contracts/frontend.md §4, api-rest.md).
// Без залежностей від DOM, щоб тестуватися в Node з фейковим fetch.

export const TIMEOUT_MS = 15000;

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'internal', details = {} } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

// Коди з api-rest.md §2 на випадок, коли тіло помилки не в нашому форматі (проксі, Funnel).
const STATUS_CODES = {
  400: 'bad_request',
  401: 'unauthorized',
  404: 'not_found',
  409: 'duplicate',
  422: 'validation',
  429: 'rate_limited',
  502: 'upstream_unavailable',
};

const NETWORK_TEXT = 'Сервер не відповідає. Перевірте з’єднання.';
const TIMEOUT_TEXT = 'Сервер не відповів вчасно. Спробуйте ще раз.';
const BAD_ANSWER_TEXT = 'Сервер відповів неочікувано. Перевірте адресу сервера.';

async function toApiError(response) {
  let error = null;
  try {
    error = (await response.json())?.error ?? null;
  } catch {
    // тіло не JSON
  }
  return new ApiError(error?.message || `Помилка сервера (${response.status}).`, {
    status: response.status,
    code: error?.code || STATUS_CODES[response.status] || 'internal',
    details: error?.details || {},
  });
}

/**
 * onNetwork(ok) — необовʼязковий: чи дійшов останній запит до сервера (для ctx.online()).
 * Скасування викликачем (signal) кидає звичайний AbortError, а не ApiError.
 */
export function createApi({ baseUrl, key, fetchImpl = globalThis.fetch, timeoutMs = TIMEOUT_MS, onNetwork }) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');

  async function request(path, { method = 'GET', body, headers = {}, signal, accept304 = false } = {}) {
    const allHeaders = { ...headers };
    if (path.startsWith('/v1/')) allHeaders['x-api-key'] = key;
    if (body !== undefined) allHeaders['content-type'] = 'application/json';

    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });

    const failure = () => {
      if (signal?.aborted && !timedOut) return new DOMException('Aborted', 'AbortError');
      onNetwork?.(false);
      return timedOut
        ? new ApiError(TIMEOUT_TEXT, { code: 'timeout' })
        : new ApiError(NETWORK_TEXT, { code: 'network' });
    };

    try {
      let response;
      try {
        response = await fetchImpl(base + path, {
          method,
          headers: allHeaders,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: controller.signal,
          // свіжість знімка контролюємо самі через ETag, HTTP-кеш браузера не потрібен
          cache: 'no-store',
        });
      } catch {
        throw failure();
      }
      onNetwork?.(true);

      const etag = response.headers.get('etag');
      if (accept304 && response.status === 304) return { status: 304, etag, data: null };
      if (!response.ok) throw await toApiError(response);
      if (response.status === 204) return { status: 204, etag, data: null };

      let text;
      try {
        text = await response.text();
      } catch {
        throw failure();
      }
      try {
        return { status: response.status, etag, data: JSON.parse(text) };
      } catch {
        throw new ApiError(BAD_ANSWER_TEXT, { status: response.status, code: 'internal' });
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  const data = async (path, options) => (await request(path, options)).data;
  const enc = encodeURIComponent;

  return {
    ping: () => data('/v1/ping'),

    async snapshot(etag) {
      const result = await request('/v1/library/snapshot', {
        headers: etag ? { 'if-none-match': etag } : {},
        accept304: true,
      });
      if (result.status === 304) return { status: 304, etag: result.etag || etag, data: null };
      return { status: 200, etag: result.etag, data: result.data };
    },

    getTitle: (id) => data(`/v1/titles/${enc(id)}`),

    setStatus: (id, status) => data(`/v1/titles/${enc(id)}`, { method: 'PATCH', body: { status } }),

    deleteTitle: (id) => data(`/v1/titles/${enc(id)}`, { method: 'DELETE' }),

    searchTmdb(q, type = 'all', { signal } = {}) {
      const query = new URLSearchParams({ q, type });
      return data(`/v1/tmdb/search?${query}`, { signal });
    },

    preview: (mediaType, tmdbId) => data(`/v1/tmdb/${enc(mediaType)}/${enc(tmdbId)}/preview`),

    addTitle: (mediaType, tmdbId, status = 'to_watch') =>
      data('/v1/titles', { method: 'POST', body: { media_type: mediaType, tmdb_id: Number(tmdbId), status } }),

    imgUrl(relative) {
      if (!relative) return null;
      return relative.startsWith('/img/') ? base + relative : relative;
    },
  };
}
