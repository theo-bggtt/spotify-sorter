import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHostAuth, createRpcHandler } from '../src/hostAuth.mjs';
import { AuthError } from '../../js/auth.js';
import { res } from '../../tests/helpers.js';

function memoryStore(init = {}) {
  const m = new Map(Object.entries(init));
  return { get: async (k) => m.get(k), set: async (k, v) => void m.set(k, v), delete: async (k) => void m.delete(k), _m: m };
}

const TOKENS = (over = {}) => JSON.stringify({ access_token: 'A', refresh_token: 'R', expires_at: 1_000_000 + 3_600_000, ...over });

function setup({ store = memoryStore(), tokenResponses = [], browser, now = 1_000_000, port = 0, timeoutMs = 2000 } = {}) {
  const tokenCalls = [];
  const fetchFake = async (url, opts) => {
    tokenCalls.push({ url, body: new URLSearchParams(opts.body) });
    const r = tokenResponses.shift();
    if (!r) throw new Error('unexpected token call');
    return typeof r === 'function' ? r() : r;
  };
  const opened = [];
  const openExternal = async (url) => {
    opened.push(new URL(url));
    if (browser) queueMicrotask(() => browser(new URL(url)));
    return true;
  };
  const auth = createHostAuth({ store, fetch: fetchFake, now: () => now, openExternal, http, port, timeoutMs });
  return { auth, store, tokenCalls, opened };
}

// Plays the part of the browser coming back from Spotify.
const comeBack = (params) => async (authorizeUrl) => {
  const back = new URL(authorizeUrl.searchParams.get('redirect_uri'));
  const p = typeof params === 'function' ? params(authorizeUrl) : params;
  for (const [k, v] of Object.entries(p)) back.searchParams.set(k, v);
  await fetch(back).then((r) => r.text());
};

test('getState reports client id, login state and the redirect URI to register', async () => {
  const { auth } = setup({ port: 43821, store: memoryStore({ clientId: 'cid' }) });
  assert.deepEqual(await auth.getState(), { clientId: 'cid', loggedIn: false, redirectUri: 'http://127.0.0.1:43821/callback' });
});

test('login opens the browser, receives the code on loopback and stores tokens', async () => {
  const { auth, store, tokenCalls, opened } = setup({
    tokenResponses: [res(200, { access_token: 'A', refresh_token: 'R', expires_in: 3600 })],
    browser: comeBack((u) => ({ code: 'CODE', state: u.searchParams.get('state') })),
  });
  await auth.login('myclient');
  const q = opened[0].searchParams;
  assert.equal(opened[0].origin + opened[0].pathname, 'https://accounts.spotify.com/authorize');
  assert.equal(q.get('client_id'), 'myclient');
  assert.equal(q.get('code_challenge_method'), 'S256');
  assert.match(q.get('redirect_uri'), /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  assert.ok(q.get('scope').includes('playlist-modify-private'));
  const body = tokenCalls[0].body;
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('code'), 'CODE');
  assert.equal(body.get('redirect_uri'), q.get('redirect_uri'));
  assert.equal(body.get('client_id'), 'myclient');
  assert.ok(body.get('code_verifier').length >= 43);
  assert.deepEqual(JSON.parse(await store.get('tokens')), { access_token: 'A', refresh_token: 'R', expires_at: 1_000_000 + 3_600_000 });
  assert.equal(await store.get('clientId'), 'myclient');
  assert.equal((await auth.getState()).loggedIn, true);
});

test('a callback with the wrong state is refused and does not complete the login', async () => {
  const { auth, tokenCalls } = setup({
    tokenResponses: [res(200, { access_token: 'A', refresh_token: 'R', expires_in: 3600 })],
    browser: async (u) => {
      await comeBack({ code: 'EVIL', state: 'forged' })(u);
      await comeBack({ code: 'GOOD', state: u.searchParams.get('state') })(u);
    },
  });
  await auth.login('myclient');
  assert.equal(tokenCalls.length, 1);
  assert.equal(tokenCalls[0].body.get('code'), 'GOOD');
});

test('a denied login rejects with the Spotify error', async () => {
  const { auth } = setup({ browser: comeBack((u) => ({ error: 'access_denied', state: u.searchParams.get('state') })) });
  await assert.rejects(auth.login('myclient'), /access_denied/);
  assert.equal((await auth.getState()).loggedIn, false);
});

test('login times out when the browser never comes back', async () => {
  const { auth } = setup({ timeoutMs: 50 });
  await assert.rejects(auth.login('myclient'), /timeout/);
});

test('a busy preferred port falls back to a free one', async () => {
  const blocker = http.createServer(() => {});
  await new Promise((r) => blocker.listen(0, '127.0.0.1', r));
  const busy = blocker.address().port;
  try {
    const { auth, opened } = setup({
      port: busy,
      tokenResponses: [res(200, { access_token: 'A', refresh_token: 'R', expires_in: 3600 })],
      browser: comeBack((u) => ({ code: 'C', state: u.searchParams.get('state') })),
    });
    await auth.login('myclient');
    const used = new URL(opened[0].searchParams.get('redirect_uri')).port;
    assert.notEqual(Number(used), busy);
  } finally {
    blocker.close();
  }
});

test('getAccessToken returns the stored token when fresh', async () => {
  const { auth, tokenCalls } = setup({ store: memoryStore({ clientId: 'cid', tokens: TOKENS() }) });
  assert.equal(await auth.getAccessToken(), 'A');
  assert.equal(tokenCalls.length, 0);
});

test('getAccessToken refreshes near expiry, keeps the old refresh token, shares concurrent calls', async () => {
  const { auth, store, tokenCalls } = setup({
    store: memoryStore({ clientId: 'cid', tokens: TOKENS({ expires_at: 1_000_000 + 30_000 }) }),
    tokenResponses: [res(200, { access_token: 'B', expires_in: 3600 })],
  });
  assert.deepEqual(await Promise.all([auth.getAccessToken(), auth.getAccessToken()]), ['B', 'B']);
  assert.equal(tokenCalls.length, 1);
  assert.equal(tokenCalls[0].body.get('grant_type'), 'refresh_token');
  assert.equal(tokenCalls[0].body.get('refresh_token'), 'R');
  assert.equal(tokenCalls[0].body.get('client_id'), 'cid');
  assert.equal(JSON.parse(await store.get('tokens')).refresh_token, 'R');
});

test('force refresh ignores a still-valid token', async () => {
  const { auth } = setup({
    store: memoryStore({ clientId: 'cid', tokens: TOKENS() }),
    tokenResponses: [res(200, { access_token: 'B', expires_in: 3600 })],
  });
  assert.equal(await auth.getAccessToken(true), 'B');
});

test('invalid_grant ends the session with AuthError', async () => {
  const { auth, store } = setup({
    store: memoryStore({ clientId: 'cid', tokens: TOKENS({ expires_at: 0 }) }),
    tokenResponses: [res(400, { error: 'invalid_grant' })],
  });
  await assert.rejects(auth.getAccessToken(), AuthError);
  assert.equal(await store.get('tokens'), undefined);
});

test('a token endpoint outage keeps the session', async () => {
  const { auth, store } = setup({
    store: memoryStore({ clientId: 'cid', tokens: TOKENS({ expires_at: 0 }) }),
    tokenResponses: [res(503, 'down')],
  });
  await assert.rejects(auth.getAccessToken(), (e) => !(e instanceof AuthError));
  assert.ok(await store.get('tokens'));
});

test('getAccessToken without a session throws AuthError; logout clears tokens but keeps the client id', async () => {
  const { auth, store } = setup({ store: memoryStore({ clientId: 'cid', tokens: TOKENS() }) });
  await auth.logout();
  assert.equal(await store.get('tokens'), undefined);
  assert.equal(await store.get('clientId'), 'cid');
  await assert.rejects(auth.getAccessToken(), AuthError);
});

test('rpc handler maps methods and classifies errors', async () => {
  const calls = [];
  const auth = {
    getState: async () => ({ clientId: 'c', loggedIn: true, redirectUri: 'u' }),
    login: async (id) => void calls.push(['login', id]),
    logout: async () => void calls.push(['logout']),
    getAccessToken: async (force) => { if (force) throw new AuthError('gone'); return 'TOK'; },
  };
  const handle = createRpcHandler(auth);
  assert.deepEqual(await handle({ id: 1, method: 'getState' }), { id: 1, result: { clientId: 'c', loggedIn: true, redirectUri: 'u' } });
  assert.deepEqual(await handle({ id: 2, method: 'getToken', params: { force: false } }), { id: 2, result: 'TOK' });
  assert.deepEqual(await handle({ id: 3, method: 'getToken', params: { force: true } }), { id: 3, error: { kind: 'auth', message: 'gone' } });
  assert.deepEqual(await handle({ id: 4, method: 'login', params: { clientId: '0123456789abcdef0123456789abcdef' } }), { id: 4, result: null });
  assert.deepEqual(await handle({ id: 5, method: 'logout' }), { id: 5, result: null });
  assert.deepEqual(calls, [['login', '0123456789abcdef0123456789abcdef'], ['logout']]);
  assert.equal((await handle({ id: 6, method: 'nope' })).error.kind, 'error');
  assert.equal(await handle({ nonsense: true }), null);
});

test('rpc login refuses a malformed client id without calling auth', async () => {
  let called = false;
  const handle = createRpcHandler({ login: async () => { called = true; } });
  const reply = await handle({ id: 1, method: 'login', params: { clientId: 'abc' } });
  assert.equal(reply.error.kind, 'error');
  assert.equal(called, false);
});

test('starting a second login cancels the first, and the second can still be cancelled by logout', async () => {
  const { auth } = setup({ timeoutMs: 5000 });
  const first = auth.login('0123456789abcdef0123456789abcdef');
  first.catch(() => {});
  await new Promise((r) => setTimeout(r, 30));
  const second = auth.login('0123456789abcdef0123456789abcdef');
  await assert.rejects(first, /superseded/);
  await new Promise((r) => setTimeout(r, 30));
  await auth.logout();
  await assert.rejects(second, /superseded/);
});
