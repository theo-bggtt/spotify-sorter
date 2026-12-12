import test from 'node:test';
import assert from 'node:assert/strict';
import { createApi, ApiError } from '../js/api.js';
import { fakeFetch, res } from './helpers.js';

function setup(...responses) {
  const fetch = fakeFetch(...responses);
  const auth = {
    refreshes: 0,
    getAccessToken: async () => 'TOK',
    forceRefresh: async () => { auth.refreshes++; return 'TOK2'; },
  };
  const sleeps = [];
  const api = createApi({ auth, fetch, sleep: async (ms) => void sleeps.push(ms) });
  return { api, fetch, auth, sleeps };
}

test('sends bearer token, query and JSON body to the API base', async () => {
  const { api, fetch } = setup(res(200, { ok: 1 }));
  assert.deepEqual(await api.request('POST', '/x', { query: { a: 1, b: 'c d' }, body: { k: 2 } }), { ok: 1 });
  const c = fetch.calls[0];
  assert.equal(c.url, 'https://api.spotify.com/v1/x?a=1&b=c+d');
  assert.equal(c.opts.method, 'POST');
  assert.equal(c.opts.headers.Authorization, 'Bearer TOK');
  assert.equal(c.opts.headers['Content-Type'], 'application/json');
  assert.equal(c.opts.body, '{"k":2}');
});

test('204 returns null', async () => {
  assert.equal(await setup(res(204)).api.request('GET', '/me/player'), null);
});

test('200 with empty or non-JSON body returns null', async () => {
  assert.equal(await setup(res(200)).api.request('PUT', '/me/player/pause'), null);
  assert.equal(await setup(res(200, 'abc123')).api.request('PUT', '/me/player/pause'), null);
});

test('401 refreshes once then retries with the new token', async () => {
  const { api, auth, fetch } = setup(res(401, {}), res(200, { v: 1 }));
  assert.deepEqual(await api.request('GET', '/me'), { v: 1 });
  assert.equal(auth.refreshes, 1);
  assert.equal(fetch.calls[1].opts.headers.Authorization, 'Bearer TOK2');
});

test('two 401s throw ApiError 401', async () => {
  const { api } = setup(res(401, {}), res(401, {}));
  await assert.rejects(api.request('GET', '/me'), (e) => e instanceof ApiError && e.status === 401);
});

test('429 waits Retry-After seconds then retries', async () => {
  const { api, sleeps } = setup(res(429, {}, { 'Retry-After': '2' }), res(200, { v: 1 }));
  assert.deepEqual(await api.request('GET', '/me'), { v: 1 });
  assert.deepEqual(sleeps, [2000]);
});

test('429 without Retry-After waits 1 s; four 429s throw ApiError 429', async () => {
  const { api, sleeps } = setup(res(429), res(429), res(429), res(429));
  await assert.rejects(api.request('GET', '/me'), (e) => e instanceof ApiError && e.status === 429);
  assert.deepEqual(sleeps, [1000, 1000, 1000]);
});

test('403 throws ApiError with status and API message', async () => {
  const { api } = setup(res(403, { error: { status: 403, message: 'nope' } }));
  await assert.rejects(api.request('GET', '/me'), (e) => e instanceof ApiError && e.status === 403 && /nope/.test(e.message));
});

test('getAll follows next verbatim and concatenates items', async () => {
  const next = 'https://api.spotify.com/v1/me/playlists?offset=50&limit=50';
  const { api, fetch } = setup(res(200, { items: [1, 2], next }), res(200, { items: [3], next: null }));
  assert.deepEqual(await api.getAll('/me/playlists', { limit: 50 }), [1, 2, 3]);
  assert.equal(fetch.calls[0].url, 'https://api.spotify.com/v1/me/playlists?limit=50');
  assert.equal(fetch.calls[1].url, next);
});

test('absolute URLs outside the API host are refused', async () => {
  const { api, fetch } = setup();
  await assert.rejects(api.request('GET', 'https://evil.example/x'));
  assert.equal(fetch.calls.length, 0);
});

test('a long Retry-After fails fast instead of sleeping', async () => {
  const { api, sleeps, fetch } = setup(res(429, {}, { 'Retry-After': '3600' }));
  await assert.rejects(api.request('GET', '/me'), (e) => e instanceof ApiError && e.status === 429);
  assert.deepEqual(sleeps, []);
  assert.equal(fetch.calls.length, 1);
});
