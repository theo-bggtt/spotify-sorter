import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuth, AuthError } from '../js/auth.js';
import { fakeStorage, fakeFetch, res } from './helpers.js';

const SCOPES = ['user-read-playback-state', 'user-modify-playback-state', 'user-read-currently-playing',
  'playlist-read-private', 'playlist-read-collaborative', 'playlist-modify-public',
  'playlist-modify-private', 'user-library-read'];

function setup({ tokens, fetch = fakeFetch(), now = 1_000_000, search = '' } = {}) {
  const storage = fakeStorage({ 'ss.clientId': 'cid' });
  if (tokens) storage.setItem('ss.tokens', JSON.stringify(tokens));
  const location = { origin: 'https://me.example', pathname: '/app/', search, href: 'https://me.example/app/' + search };
  const replaced = [];
  const history = { replaceState: (...a) => replaced.push(a) };
  const auth = createAuth({ storage, fetch, location, now: () => now, history });
  return { auth, storage, fetch, location, replaced };
}

test('beginLogin redirects to authorize with S256 and all scopes', async () => {
  const { auth, location, storage } = setup();
  await auth.beginLogin();
  assert.ok(location.href.startsWith('https://accounts.spotify.com/authorize?'));
  const q = new URL(location.href).searchParams;
  assert.equal(q.get('code_challenge_method'), 'S256');
  assert.equal(q.get('client_id'), 'cid');
  assert.equal(q.get('response_type'), 'code');
  assert.equal(q.get('redirect_uri'), 'https://me.example/app/');
  assert.ok(q.get('code_challenge'));
  assert.deepEqual(q.get('scope').split(' ').sort(), [...SCOPES].sort());
  assert.ok(storage.getItem('ss.verifier'));
});

test('getAccessToken returns the stored token without fetching when fresh', async () => {
  const { auth, fetch } = setup({ tokens: { access_token: 'A', refresh_token: 'R', expires_at: 1_000_000 + 61_000 } });
  assert.equal(await auth.getAccessToken(), 'A');
  assert.equal(fetch.calls.length, 0);
});

test('getAccessToken refreshes near expiry and keeps the old refresh token', async () => {
  const fetch = fakeFetch(res(200, { access_token: 'B', expires_in: 3600 }));
  const { auth, storage } = setup({ fetch, tokens: { access_token: 'A', refresh_token: 'R', expires_at: 1_000_000 + 30_000 } });
  assert.equal(await auth.getAccessToken(), 'B');
  const call = fetch.calls[0];
  assert.equal(call.url, 'https://accounts.spotify.com/api/token');
  assert.equal(call.opts.method, 'POST');
  const body = new URLSearchParams(call.opts.body);
  assert.equal(body.get('grant_type'), 'refresh_token');
  assert.equal(body.get('client_id'), 'cid');
  assert.equal(body.get('refresh_token'), 'R');
  const saved = JSON.parse(storage.getItem('ss.tokens'));
  assert.deepEqual(saved, { access_token: 'B', refresh_token: 'R', expires_at: 1_000_000 + 3_600_000 });
});

test('concurrent refreshes share one request', async () => {
  const fetch = fakeFetch(res(200, { access_token: 'B', expires_in: 3600 }));
  const { auth } = setup({ fetch, tokens: { access_token: 'A', refresh_token: 'R', expires_at: 0 } });
  const [a, b] = await Promise.all([auth.getAccessToken(), auth.getAccessToken()]);
  assert.equal(a, 'B'); assert.equal(b, 'B');
  assert.equal(fetch.calls.length, 1);
});

test('rejected refresh throws AuthError and clears tokens', async () => {
  const fetch = fakeFetch(res(400, { error: 'invalid_grant' }));
  const { auth, storage } = setup({ fetch, tokens: { access_token: 'A', refresh_token: 'R', expires_at: 0 } });
  await assert.rejects(auth.getAccessToken(), AuthError);
  assert.equal(storage.getItem('ss.tokens'), null);
  assert.equal(auth.isLoggedIn(), false);
});

test('getAccessToken without tokens throws AuthError', async () => {
  const { auth } = setup();
  await assert.rejects(auth.getAccessToken(), AuthError);
});

test('handleCallback exchanges the code, stores tokens and strips the query', async () => {
  const fetch = fakeFetch(res(200, { access_token: 'A', refresh_token: 'R', expires_in: 3600 }));
  const { auth, storage, replaced } = setup({ fetch, search: '?code=XYZ' });
  storage.setItem('ss.verifier', 'ver');
  assert.equal(await auth.handleCallback(), true);
  const body = new URLSearchParams(fetch.calls[0].opts.body);
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('code'), 'XYZ');
  assert.equal(body.get('code_verifier'), 'ver');
  assert.equal(body.get('redirect_uri'), 'https://me.example/app/');
  assert.equal(body.get('client_id'), 'cid');
  assert.equal(auth.isLoggedIn(), true);
  assert.equal(storage.getItem('ss.verifier'), null);
  assert.equal(replaced[0][2], '/app/');
});

test('handleCallback returns false without a code and throws on error', async () => {
  assert.equal(await setup().auth.handleCallback(), false);
  await assert.rejects(setup({ search: '?error=access_denied' }).auth.handleCallback(), /access_denied/);
});

test('logout removes tokens', () => {
  const { auth, storage } = setup({ tokens: { access_token: 'A', refresh_token: 'R', expires_at: 9e15 } });
  auth.logout();
  assert.equal(storage.getItem('ss.tokens'), null);
});

test('a token endpoint outage keeps the session and is not an AuthError', async () => {
  const fetch = fakeFetch(res(503, 'unavailable'));
  const { auth, storage } = setup({ fetch, tokens: { access_token: 'A', refresh_token: 'R', expires_at: 0 } });
  await assert.rejects(auth.getAccessToken(), (e) => !(e instanceof AuthError));
  assert.ok(storage.getItem('ss.tokens'));
  assert.equal(auth.isLoggedIn(), true);
});

test('invalid_grant after another tab already refreshed uses that tab\'s tokens', async () => {
  const storageRef = {};
  const fetch = fakeFetch(() => {
    // Another tab rotated the refresh token while our request was in flight.
    storageRef.s.setItem('ss.tokens', JSON.stringify({ access_token: 'OTHER', refresh_token: 'R2', expires_at: 9e15 }));
    return res(400, { error: 'invalid_grant' });
  });
  const { auth, storage } = setup({ fetch, tokens: { access_token: 'A', refresh_token: 'R', expires_at: 0 } });
  storageRef.s = storage;
  assert.equal(await auth.getAccessToken(), 'OTHER');
  assert.equal(auth.isLoggedIn(), true);
});
