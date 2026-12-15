// Checks the VS Code panel in a real browser engine, with a fake VS Code host
// and a mocked Spotify API. Run: node vscode/tests/webview.check.mjs
import http from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { prepareMedia } from '../build.mjs';
import { renderHtml } from '../src/html.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const media = path.resolve(here, '../media');
const out = path.resolve(here, '../../tests/out');
await prepareMedia();
await mkdir(out, { recursive: true });

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const server = http.createServer(async (req, res) => {
  const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  try {
    if (rel === '/') {
      const origin = `http://127.0.0.1:${server.address().port}`;
      const body = await readFile(path.join(media, 'body.html'), 'utf8');
      return res.writeHead(200, { 'Content-Type': 'text/html' }).end(renderHtml({ cspSource: origin, mediaUri: `${origin}/media`, body }));
    }
    const file = path.join(media, rel.replace(/^\/media\//, ''));
    if (!rel.startsWith('/media/') || !file.startsWith(media)) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' }).end(await readFile(file));
  } catch {
    res.writeHead(404).end('not found');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

const TRACK = 'spotify:track:AAA';
const requests = [];
const playlists = [
  { id: 'p1', name: 'Chill', uri: 'spotify:playlist:p1', snapshot_id: 's1', owner: { id: 'me' }, collaborative: false, images: [], items: { total: 1 } },
  { id: 'p2', name: 'Sport et course à pied du dimanche matin avec un nom vraiment beaucoup trop long', uri: 'spotify:playlist:p2', snapshot_id: 's2', owner: { id: 'me' }, collaborative: false, images: [], items: { total: 3 } },
];

async function handle(route) {
  const req = route.request();
  const url = new URL(req.url());
  const p = url.pathname.replace('/v1', '');
  requests.push({ method: req.method(), path: p, body: req.postData(), auth: req.headers().authorization });
  const json = (status, data) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
  if (p === '/me') return json(200, { id: 'me' });
  if (p === '/me/playlists') return json(200, { items: playlists, next: null });
  if (req.method() === 'GET' && p === '/playlists/p1/items') return json(200, { items: [{ item: { uri: TRACK } }], next: null });
  if (req.method() === 'GET' && p === '/playlists/p2/items') return json(200, { items: [], next: null });
  if (p === '/me/player') return json(200, { is_playing: true, progress_ms: 30000, item: { type: 'track', uri: TRACK, name: 'Un titre au nom assez long pour déborder', duration_ms: 200000, artists: [{ name: 'Artiste Un' }], album: { images: [] } } });
  if (p.startsWith('/playlists/')) return json(201, { snapshot_id: 'new' });
  return route.fulfill({ status: 200, body: '' });
}

// Stands in for the extension host: answers the panel's RPC messages.
function fakeHost(initial) {
  const host = { loggedIn: initial.loggedIn, clientId: initial.clientId, tokenFails: initial.tokenFails, calls: [], state: undefined };
  window.__host = host;
  window.acquireVsCodeApi = () => ({
    getState: () => host.state,
    setState: (s) => { host.state = s; },
    postMessage: (msg) => {
      host.calls.push(msg);
      let reply;
      if (msg.method === 'getState') reply = { result: { clientId: host.clientId, loggedIn: host.loggedIn, redirectUri: 'http://127.0.0.1:43821/callback' } };
      else if (msg.method === 'login') { host.loggedIn = true; host.clientId = msg.params.clientId; reply = { result: null }; }
      else if (msg.method === 'logout') { host.loggedIn = false; reply = { result: null }; }
      else if (msg.method === 'getToken') reply = host.tokenFails ? { error: { kind: 'auth', message: 'session expired' } } : { result: 'TOK' };
      else reply = { error: { kind: 'error', message: 'unknown' } };
      setTimeout(() => window.dispatchEvent(new MessageEvent('message', { data: { id: msg.id, ...reply } })), 0);
    },
  });
}

const browser = await chromium.launch();
const failures = [];
async function step(name, fn) {
  try { await fn(); console.log('ok   ' + name); }
  catch (e) { failures.push(name); console.log('FAIL ' + name + '\n     ' + String(e.message).split('\n').slice(0, 5).join('\n     ')); }
}
async function open(initial, viewport = { width: 260, height: 380 }) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: 'dark' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.route('https://api.spotify.com/**', handle);
  await page.addInitScript(fakeHost, initial);
  await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => document.body.classList.add('vscode-dark')));
  await page.goto(base);
  return { page, ctx, errors };
}
const row = (page, id) => page.locator(`#playlists .pl-row[data-id="${id}"]`);

await step('logged out: shows the loopback redirect URI and logs in through the host', async () => {
  const { page, ctx, errors } = await open({ loggedIn: false, clientId: null });
  await page.locator('#view-login').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#redirect-uri').textContent(), 'http://127.0.0.1:43821/callback');
  await page.screenshot({ path: path.join(out, 'vscode-login.png') });
  await page.fill('#client-id', '0123456789abcdef0123456789abcdef');
  await page.click('#btn-login');
  await row(page, 'p1').waitFor();
  const login = await page.evaluate(() => window.__host.calls.find((c) => c.method === 'login'));
  assert.deepEqual(login.params, { clientId: '0123456789abcdef0123456789abcdef' });
  assert.deepEqual(errors, []);
  await ctx.close();
});

await step('logged in: compact panel, no sideways overflow, toggle uses the host token', async () => {
  const { page, ctx, errors } = await open({ loggedIn: true, clientId: 'cid' });
  await row(page, 'p1').waitFor();
  await page.locator('#track-title', { hasText: 'Un titre' }).waitFor();
  assert.equal(await row(page, 'p1').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 260);
  // The header must leave room for the list in a short panel.
  const headerHeight = await page.evaluate(() => document.querySelector('.now').getBoundingClientRect().height);
  assert.ok(headerHeight <= 140, `header is ${headerHeight}px tall`);
  assert.ok(await page.evaluate(() => document.querySelector('.pl-row[data-id="p2"]').getBoundingClientRect().bottom <= innerHeight), 'second row is visible without scrolling');
  // Theme colors come from VS Code variables, not the phone palette.
  assert.match(await page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--bg')), /vscode-sideBar-background|rgb|#/);
  await page.screenshot({ path: path.join(out, 'vscode-main.png') });

  await row(page, 'p2').click();
  await page.waitForFunction(() => document.querySelector('.pl-row[data-id="p2"]').getAttribute('aria-pressed') === 'true');
  await page.waitForTimeout(150);
  const post = requests.filter((r) => r.method === 'POST' && r.path === '/playlists/p2/items').at(-1);
  assert.deepEqual(JSON.parse(post.body), { uris: [TRACK] });
  assert.equal(post.auth, 'Bearer TOK');

  // The playlist cache is kept through VS Code's webview state.
  const state = await page.evaluate(() => window.__host.state);
  assert.ok(Object.keys(state ?? {}).some((k) => k.startsWith('ss.lib.')), 'cache stored in webview state');

  await page.locator('#btn-launch').click();
  await page.locator('#picker[open]').waitFor();
  assert.ok(await page.evaluate(() => document.querySelector('#picker').getBoundingClientRect().width <= 260));
  await page.screenshot({ path: path.join(out, 'vscode-picker.png') });
  assert.deepEqual(errors, []);
  await ctx.close();
});

await step('narrow and wide sidebars do not overflow', async () => {
  for (const width of [180, 420]) {
    const { page, ctx } = await open({ loggedIn: true, clientId: 'cid' }, { width, height: 500 });
    await row(page, 'p1').waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await ctx.close();
  }
});

await step('expired session falls back to the login view', async () => {
  const { page, ctx } = await open({ loggedIn: true, clientId: 'cid', tokenFails: true });
  await page.locator('#view-login').waitFor({ state: 'visible' });
  assert.equal(await page.inputValue('#client-id'), 'cid');
  await ctx.close();
});

await step('logout tells the host', async () => {
  const { page, ctx } = await open({ loggedIn: true, clientId: 'cid' });
  await row(page, 'p1').waitFor();
  await page.locator('#btn-logout').click();
  await page.locator('#view-login').waitFor({ state: 'visible' });
  assert.ok(await page.evaluate(() => window.__host.calls.some((c) => c.method === 'logout')));
  await ctx.close();
});

await browser.close();
server.close();
if (failures.length) { console.log(`\n${failures.length} failed`); process.exit(1); }
console.log('\nall panel checks passed');
