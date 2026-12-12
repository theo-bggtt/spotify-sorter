const BASE = 'https://api.spotify.com/v1';
const API_ORIGIN = 'https://api.spotify.com/';
const MAX_429_RETRIES = 3;
const MAX_RETRY_AFTER_S = 5; // beyond this, fail and let the UI say so rather than hang

export class ApiError extends Error {
  constructor(status, message) {
    super(message || `Spotify API error ${status}`);
    this.name = 'ApiError';
    this.status = status;
  }
}

function buildUrl(path, query) {
  let url;
  if (path.startsWith('https://')) {
    if (!path.startsWith(API_ORIGIN)) throw new Error('refusing non-Spotify URL');
    url = new URL(path);
  } else {
    url = new URL(BASE + path);
  }
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined && v !== null) url.searchParams.set(k, v);
  }
  return url.toString();
}

async function parseBody(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function createApi({ auth, fetch, sleep }) {
  async function request(method, path, { query, body } = {}) {
    const url = buildUrl(path, query);
    let token = await auth.getAccessToken();
    let refreshed = false;
    let throttled = 0;

    for (;;) {
      const headers = { Authorization: `Bearer ${token}` };
      const opts = { method, headers };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(body);
      }
      const response = await fetch(url, opts);

      if (response.status === 401 && !refreshed) {
        refreshed = true;
        token = await auth.forceRefresh();
        continue;
      }
      const retryAfter = Number(response.headers.get('Retry-After')) || 1;
      if (response.status === 429 && throttled < MAX_429_RETRIES && retryAfter <= MAX_RETRY_AFTER_S) {
        throttled++;
        await sleep(retryAfter * 1000);
        continue;
      }
      const data = await parseBody(response);
      if (!response.ok) throw new ApiError(response.status, data?.error?.message);
      return data;
    }
  }

  async function getAll(path, query = {}) {
    const items = [];
    let page = await request('GET', path, { query });
    for (;;) {
      items.push(...(page?.items ?? []));
      if (!page?.next) return items;
      page = await request('GET', page.next);
    }
  }

  return { request, getAll };
}
