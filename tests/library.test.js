import test from 'node:test';
import assert from 'node:assert/strict';
import { createLibrary } from '../js/library.js';
import * as realSpotify from '../js/spotify.js';
import { fakeStorage } from './helpers.js';

const pl = (id, over = {}) => ({
  id, name: 'P' + id, uri: 'spotify:playlist:' + id, snapshot_id: 's' + id,
  owner: { id: 'me' }, collaborative: false, images: [{ url: 'img' + id }], items: { total: 2 }, ...over,
});

function setup({ playlists, uris = {}, storage = fakeStorage() } = {}) {
  const calls = [];
  const spotify = {
    getMe: async () => ({ id: 'me' }),
    getMyPlaylists: async () => playlists,
    getPlaylistUris: async (_api, id) => { calls.push(id); return uris[id] ?? []; },
  };
  const lib = createLibrary({ api: {}, storage, spotify });
  return { lib, calls, storage, spotify };
}

test('keeps owned and collaborative playlists only, in API order', async () => {
  const { lib } = setup({ playlists: [pl('1'), pl('2', { owner: { id: 'other' } }), pl('3', { owner: { id: 'other' }, collaborative: true })] });
  await lib.load(() => {});
  assert.deepEqual(lib.playlists.map((p) => p.id), ['1', '3']);
  assert.deepEqual(lib.playlists[0], { id: '1', name: 'P1', uri: 'spotify:playlist:1', snapshot_id: 's1', image: 'img1', total: 2 });
});

test('tolerates null entries, missing images and the legacy tracks.total', async () => {
  const { lib } = setup({ playlists: [null, pl('1', { images: null, items: undefined, tracks: { total: 7 } })] });
  await lib.load(() => {});
  assert.equal(lib.playlists[0].image, null);
  assert.equal(lib.playlists[0].total, 7);
});

test('has reflects loaded membership', async () => {
  const { lib } = setup({ playlists: [pl('1'), pl('2')], uris: { 1: ['a'], 2: ['b'] } });
  await lib.load(() => {});
  assert.equal(lib.has('1', 'a'), true);
  assert.equal(lib.has('1', 'b'), false);
  assert.equal(lib.has('nope', 'a'), false);
});

test('unchanged snapshot_id is served from cache, changed one is refetched', async () => {
  const storage = fakeStorage();
  const first = setup({ playlists: [pl('1'), pl('2')], uris: { 1: ['a'], 2: ['b'] }, storage });
  await first.lib.load(() => {});
  const second = setup({ playlists: [pl('1'), pl('2', { snapshot_id: 'new' })], uris: { 1: ['zzz'], 2: ['c'] }, storage });
  await second.lib.load(() => {});
  assert.deepEqual(second.calls, ['2']);
  assert.equal(second.lib.has('1', 'a'), true);
  assert.equal(second.lib.has('2', 'c'), true);
  assert.equal(second.lib.has('2', 'b'), false);
});

test('setMember flips has and invalidates the cached snapshot', async () => {
  const storage = fakeStorage();
  const { lib } = setup({ playlists: [pl('1')], uris: { 1: ['a'] }, storage });
  await lib.load(() => {});
  lib.setMember('1', 'b', true);
  lib.setMember('1', 'a', false);
  assert.equal(lib.has('1', 'b'), true);
  assert.equal(lib.has('1', 'a'), false);
  const again = setup({ playlists: [pl('1')], uris: { 1: ['fresh'] }, storage });
  await again.lib.load(() => {});
  assert.deepEqual(again.calls, ['1']);
});

test('onProgress ends at (n, n)', async () => {
  const { lib } = setup({ playlists: [pl('1'), pl('2'), pl('3')] });
  const seen = [];
  await lib.load((d, t) => seen.push([d, t]));
  assert.deepEqual(seen.at(-1), [3, 3]);
  assert.ok(seen.every(([, t]) => t === 3));
});

test('unsortedLiked returns liked URIs present in no playlist', async () => {
  const { lib } = setup({ playlists: [pl('1')], uris: { 1: ['a'] } });
  await lib.load(() => {});
  assert.deepEqual(lib.unsortedLiked(['a', 'b']), ['b']);
});

test('stale cache entries are removed, unrelated keys kept', async () => {
  const storage = fakeStorage({ 'ss.lib.gone': '{}', 'ss.tokens': 'keep' });
  const { lib } = setup({ playlists: [pl('1')], storage });
  await lib.load(() => {});
  assert.equal(storage.getItem('ss.lib.gone'), null);
  assert.equal(storage.getItem('ss.tokens'), 'keep');
});

test('a storage that throws on write does not break load or setMember', async () => {
  const storage = fakeStorage();
  storage.setItem = () => { throw new Error('QuotaExceededError'); };
  const { lib } = setup({ playlists: [pl('1')], uris: { 1: ['a'] }, storage });
  await lib.load(() => {});
  lib.setMember('1', 'b', true);
  assert.equal(lib.has('1', 'a'), true);
  assert.equal(lib.has('1', 'b'), true);
});

test('a playlist whose items are forbidden is dropped, others still load', async () => {
  const { lib, spotify } = setup({ playlists: [pl('1'), pl('2')], uris: { 2: ['b'] } });
  const orig = spotify.getPlaylistUris;
  spotify.getPlaylistUris = async (api, id) => {
    if (id === '1') { const e = new Error('forbidden'); e.status = 403; throw e; }
    return orig(api, id);
  };
  await lib.load(() => {});
  assert.deepEqual(lib.playlists.map((p) => p.id), ['2']);
});

test('getPlaylistUris reads item, falls back to track, skips nulls', async () => {
  const seen = [];
  const api = { getAll: async (path, query) => { seen.push([path, query]); return [{ item: { uri: 'x' } }, { item: null }, null, { track: { uri: 'y' } }]; } };
  assert.deepEqual(await realSpotify.getPlaylistUris(api, 'PID'), ['x', 'y']);
  assert.equal(seen[0][0], '/playlists/PID/items');
  assert.equal(seen[0][1].limit, 100);
});

test('getLikedUris pages /me/tracks up to max', async () => {
  const pages = [
    { items: [{ track: { uri: 'a' } }, { track: { uri: 'b' } }], next: 'https://api.spotify.com/v1/me/tracks?offset=2' },
    { items: [{ track: { uri: 'c' } }, { track: null }], next: 'https://api.spotify.com/v1/me/tracks?offset=4' },
  ];
  const api = { request: async () => pages.shift() };
  assert.deepEqual(await realSpotify.getLikedUris(api, 3), ['a', 'b', 'c']);
});

test('add and remove use the /items bodies', async () => {
  const calls = [];
  const api = { request: async (...a) => void calls.push(a) };
  await realSpotify.addToPlaylist(api, 'P', 'spotify:track:1');
  await realSpotify.removeFromPlaylist(api, 'P', 'spotify:track:1');
  assert.deepEqual(calls, [
    ['POST', '/playlists/P/items', { body: { uris: ['spotify:track:1'] } }],
    ['DELETE', '/playlists/P/items', { body: { items: [{ uri: 'spotify:track:1' }] } }],
  ]);
});

test('getPlaylistUris retries without the fields filter when entries come back empty', async () => {
  const queries = [];
  const api = { getAll: async (_p, query) => { queries.push(query); return query.fields ? [{}, {}] : [{ item: { uri: 'x' } }]; } };
  assert.deepEqual(await realSpotify.getPlaylistUris(api, 'PID'), ['x']);
  assert.equal(queries.length, 2);
  assert.equal(queries[1].fields, undefined);
});

test('an edit made while load is fetching triggers a fresh fetch', async () => {
  const playlists = [pl('1')];
  const { lib, spotify, calls } = setup({ playlists, uris: { 1: ['a'] } });
  await lib.load(() => {});
  playlists[0] = pl('1', { snapshot_id: 'changed' });
  calls.length = 0;
  let first = true;
  spotify.getPlaylistUris = async (_api, id) => {
    calls.push(id);
    if (first) { first = false; lib.setMember('1', 'x', true); return ['stale']; }
    return ['fresh', 'x'];
  };
  await lib.load(() => {});
  assert.equal(calls.length, 2);
  assert.equal(lib.has('1', 'fresh'), true);
  assert.equal(lib.has('1', 'stale'), false);
});

test('refreshPlaylist replaces membership from the server', async () => {
  const { lib, spotify } = setup({ playlists: [pl('1')], uris: { 1: ['a'] } });
  await lib.load(() => {});
  spotify.getPlaylistUris = async () => ['b'];
  await lib.refreshPlaylist('1');
  assert.equal(lib.has('1', 'a'), false);
  assert.equal(lib.has('1', 'b'), true);
});

test('seek sends a whole number of milliseconds', async () => {
  const calls = [];
  const api = { request: async (...a) => void calls.push(a) };
  await realSpotify.seek(api, 61234.7);
  assert.deepEqual(calls, [['PUT', '/me/player/seek', { query: { position_ms: 61235 } }]]);
});
