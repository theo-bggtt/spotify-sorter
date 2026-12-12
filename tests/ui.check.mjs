// End-to-end UI check with mocked Spotify API. Run: node tests/ui.check.mjs
import http from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

// Playwright is installed globally in this environment, which ESM `import` does not search.
const { chromium } = createRequire(import.meta.url)('playwright');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };

const server = http.createServer(async (req, res) => {
  const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/\/$/, '/index.html');
  const file = path.join(root, rel);
  if (!file.startsWith(root)) return res.writeHead(403).end();
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' }).end(data);
  } catch {
    res.writeHead(404).end('not found');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

const TRACK = 'spotify:track:AAA';
const TRACK2 = 'spotify:track:CCC';
const mock = { player: 'track', failWrites: false, playing: true, track: 'AAA', likedAllSorted: false, externalAdd: false, progress: 30000 };
const requests = [];

const playlists = [
  { id: 'p1', name: 'Chill', uri: 'spotify:playlist:p1', snapshot_id: 's1', owner: { id: 'me' }, collaborative: false, images: [], items: { total: 1 } },
  { id: 'p2', name: 'Sport et course à pied du dimanche matin avec un nom vraiment beaucoup trop long', uri: 'spotify:playlist:p2', snapshot_id: 's2', owner: { id: 'me' }, collaborative: false, images: [], items: { total: 3 } },
  { id: 'p3', name: 'Pas à moi', uri: 'spotify:playlist:p3', snapshot_id: 's3', owner: { id: 'someone' }, collaborative: false, images: [], items: { total: 9 } },
];

function playerState() {
  if (mock.player === 'none') return null;
  const item = mock.player === 'episode'
    ? { type: 'episode', uri: 'spotify:episode:E1', name: 'Un podcast', show: { name: 'Le show' }, images: [] }
    : mock.track === 'CCC' ? { type: 'track', uri: TRACK2, name: 'Titre Suivant', artists: [{ name: 'Autre' }], album: { images: [] } }
    : { type: 'track', uri: TRACK, name: 'Mon Titre', artists: [{ name: 'Artiste Un' }, { name: 'Artiste Deux' }], album: { images: [] } };
  return { is_playing: mock.playing, item: { duration_ms: 200000, ...item }, progress_ms: mock.progress, device: { id: 'd1', name: 'S22' } };
}

async function handle(route) {
  const req = route.request();
  const url = new URL(req.url());
  const p = url.pathname.replace('/v1', '');
  const method = req.method();
  const body = req.postData();
  requests.push({ method, path: p, body, query: url.searchParams });
  const json = (status, data) => route.fulfill({ status, contentType: 'application/json', body: data === undefined ? '' : JSON.stringify(data) });

  if (method === 'GET' && p === '/me') return json(200, { id: 'me' });
  if (method === 'GET' && p === '/me/playlists') {
    const items = playlists.map((pl) => (pl.id === 'p2' && mock.externalAdd ? { ...pl, snapshot_id: 's2-external' } : pl));
    return json(200, { items, next: null });
  }
  if (method === 'GET' && p === '/playlists/p1/items') return json(200, { items: [{ item: { uri: TRACK } }], next: null });
  if (method === 'GET' && p === '/playlists/p2/items') return json(200, { items: mock.externalAdd ? [{ item: { uri: TRACK } }] : [], next: null });
  if (method === 'GET' && p === '/me/tracks') {
    const items = mock.likedAllSorted ? [{ track: { uri: TRACK } }] : [{ track: { uri: TRACK } }, { track: { uri: 'spotify:track:BBB' } }];
    return json(200, { items, next: null });
  }
  if (method === 'GET' && p === '/me/player') { const s = playerState(); return s ? json(200, s) : route.fulfill({ status: 204, body: '' }); }
  if (p.startsWith('/playlists/') && (method === 'POST' || method === 'DELETE')) {
    return mock.failWrites ? json(500, { error: { status: 500, message: 'boom' } }) : json(method === 'POST' ? 201 : 200, { snapshot_id: 'new' });
  }
  if (p === '/me/player/seek') { mock.progress = Number(url.searchParams.get('position_ms')); return route.fulfill({ status: 200, body: '' }); }
  if (p === '/me/player/pause') { mock.playing = false; return route.fulfill({ status: 200, body: '' }); }
  if (p === '/me/player/play') { mock.playing = true; if (mock.player === 'none') mock.player = 'track'; return route.fulfill({ status: 200, body: '' }); }
  if (p === '/me/player/next') { mock.track = 'CCC'; return route.fulfill({ status: 200, body: '' }); }
  if (p === '/me/player/previous') { mock.track = 'AAA'; return route.fulfill({ status: 200, body: '' }); }
  if (p === '/me/player/next' || p === '/me/player/previous') return route.fulfill({ status: 200, body: '' });
  return json(404, { error: { status: 404, message: 'unmocked ' + p } });
}

const browser = await chromium.launch();
const failures = [];
async function step(name, fn) {
  try { await fn(); console.log('ok   ' + name); }
  catch (e) { failures.push(name); console.log('FAIL ' + name + '\n     ' + String(e.message).split('\n').slice(0, 4).join('\n     ')); }
}

const T = 6000;
async function open({ loggedIn = true } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  page.setDefaultTimeout(T);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.route('https://api.spotify.com/**', handle);
  await page.route('https://accounts.spotify.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>spotify-login</title>' }));
  if (loggedIn) {
    await page.addInitScript(() => {
      localStorage.setItem('ss.clientId', 'cid');
      localStorage.setItem('ss.tokens', JSON.stringify({ access_token: 'A', refresh_token: 'R', expires_at: Date.now() + 3600e3 }));
    });
  }
  await page.goto(base);
  return { page, ctx, errors };
}

const row = (page, id) => page.locator(`#playlists .pl-row[data-id="${id}"]`);
const last = (method, p) => requests.filter((r) => r.method === method && r.path === p).at(-1);
await mkdir(path.join(root, 'tests/out'), { recursive: true });

await step('login view shows when logged out and starts the PKCE redirect', async () => {
  const { page, ctx } = await open({ loggedIn: false });
  await page.locator('#view-login').waitFor({ state: 'visible' });
  assert.ok((await page.locator('#redirect-uri').textContent()).includes(base));
  await page.screenshot({ path: path.join(root, 'tests/out/login.png') });
  await page.fill('#client-id', '0123456789abcdef0123456789abcdef');
  await page.click('#btn-login');
  await page.waitForURL(/accounts\.spotify\.com\/authorize/);
  const q = new URL(page.url()).searchParams;
  assert.equal(q.get('client_id'), '0123456789abcdef0123456789abcdef');
  assert.equal(q.get('redirect_uri'), base);
  await ctx.close();
});

await step('main view: track, editable playlists and membership', async () => {
  const { page, ctx, errors } = await open();
  await page.locator('#view-main').waitFor({ state: 'visible' });
  await row(page, 'p1').waitFor();
  assert.equal(await page.locator('#playlists .pl-row').count(), 2);
  assert.equal(await page.locator('#track-title').textContent(), 'Mon Titre');
  assert.equal(await page.locator('#track-artists').textContent(), 'Artiste Un, Artiste Deux');
  assert.equal(await row(page, 'p1').getAttribute('aria-pressed'), 'true');
  assert.equal(await row(page, 'p2').getAttribute('aria-pressed'), 'false');
  await page.screenshot({ path: path.join(root, 'tests/out/main.png') });
  // Nothing may be wider than the screen, or the phone shows the page zoomed/scrollable sideways.
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);

  await row(page, 'p2').tap();
  await page.waitForFunction(() => document.querySelector('.pl-row[data-id="p2"]').getAttribute('aria-pressed') === 'true');
  await page.waitForTimeout(150);
  assert.deepEqual(JSON.parse(last('POST', '/playlists/p2/items').body), { uris: [TRACK] });

  await row(page, 'p1').tap();
  await page.waitForFunction(() => document.querySelector('.pl-row[data-id="p1"]').getAttribute('aria-pressed') === 'false');
  await page.waitForTimeout(150);
  assert.deepEqual(JSON.parse(last('DELETE', '/playlists/p1/items').body), { items: [{ uri: TRACK }] });

  await page.locator('#btn-next').tap();
  await page.waitForTimeout(150);
  assert.ok(last('POST', '/me/player/next'));
  // The new track must show up well before the next regular 3 s poll.
  await page.locator('#track-title', { hasText: 'Titre Suivant' }).waitFor({ timeout: 1500 });
  assert.equal(await row(page, 'p2').getAttribute('aria-pressed'), 'false');
  await page.locator('#btn-prev').tap();
  await page.waitForTimeout(150);
  assert.ok(last('POST', '/me/player/previous'));
  await page.locator('#btn-toggle').tap();
  await page.waitForTimeout(150);
  assert.ok(last('PUT', '/me/player/pause'));
  await page.waitForFunction(() => document.querySelector('#btn-toggle').getAttribute('aria-label') === 'Lecture', null, { timeout: 3000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

await step('seek bar shows progress and seeks when moved', async () => {
  mock.player = 'track'; mock.track = 'AAA'; mock.playing = false; mock.progress = 30000;
  const { page, ctx, errors } = await open();
  await row(page, 'p1').waitFor();
  const bar = page.locator('#seek');
  await bar.waitFor({ state: 'visible' });
  assert.equal(await bar.getAttribute('max'), '200000');
  assert.equal(await bar.inputValue(), '30000');
  assert.equal(await page.locator('#time-now').textContent(), '0:30');
  assert.equal(await page.locator('#time-total').textContent(), '3:20');
  await bar.evaluate((el) => {
    el.value = '125000';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  assert.equal(await page.locator('#time-now').textContent(), '2:05');
  await page.waitForTimeout(200);
  assert.equal(last('PUT', '/me/player/seek').query.get('position_ms'), '125000');
  await page.waitForTimeout(900); // after the follow-up poll the bar must stay where it was put
  assert.equal(await bar.inputValue(), '125000');
  await page.screenshot({ path: path.join(root, 'tests/out/seek.png') });
  assert.deepEqual(errors, []);
  mock.playing = true; mock.progress = 30000;
  await ctx.close();
});

await step('seek bar advances on its own while playing', async () => {
  mock.player = 'track'; mock.track = 'AAA'; mock.playing = true; mock.progress = 30000;
  const { page, ctx } = await open();
  await page.locator('#seek').waitFor({ state: 'visible' });
  await page.waitForFunction(() => Number(document.querySelector('#seek').value) >= 31000, null, { timeout: 2500 });
  await ctx.close();
});

await step('failed write rolls back and shows a toast', async () => {
  mock.failWrites = true; mock.playing = true;
  const { page, ctx } = await open();
  await row(page, 'p2').waitFor();
  const before = await row(page, 'p2').getAttribute('aria-pressed');
  await row(page, 'p2').tap();
  await page.locator('#toast:not([hidden])').waitFor();
  assert.match(await page.locator('#toast').textContent(), /Échec/);
  assert.equal(await row(page, 'p2').getAttribute('aria-pressed'), before);
  mock.failWrites = false;
  await ctx.close();
});

await step('episode playing disables the rows', async () => {
  mock.player = 'episode';
  const { page, ctx } = await open();
  await row(page, 'p1').waitFor();
  assert.equal(await row(page, 'p1').isDisabled(), true);
  assert.match(await page.locator('#list-note').textContent(), /ne peut pas être rangé/);
  await ctx.close();
});

await step('nothing playing shows the empty state, picker starts a playlist', async () => {
  mock.player = 'none';
  const { page, ctx, errors } = await open();
  await page.locator('#empty').waitFor({ state: 'visible' });
  assert.match(await page.locator('#empty').textContent(), /Ouvre Spotify et lance un son/);
  await page.screenshot({ path: path.join(root, 'tests/out/empty.png') });
  await page.locator('#btn-launch').tap();
  await page.locator('#picker[open]').waitFor();
  await page.locator('#picker [data-launch="unsorted"] .count', { hasText: /^1$/ }).waitFor();
  await page.screenshot({ path: path.join(root, 'tests/out/picker.png') });
  assert.ok(await page.evaluate(() => document.querySelector('#picker').scrollWidth <= 360));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);
  await page.locator('#picker [data-launch="playlist"][data-id="p2"]').tap();
  await page.waitForTimeout(200);
  assert.deepEqual(JSON.parse(last('PUT', '/me/player/play').body), { context_uri: 'spotify:playlist:p2' });
  await page.locator('#track-title').waitFor({ state: 'visible' });
  await page.locator('#btn-launch').tap();
  await page.locator('#picker [data-launch="unsorted"]').tap();
  await page.waitForTimeout(200);
  assert.deepEqual(JSON.parse(last('PUT', '/me/player/play').body), { uris: ['spotify:track:BBB'] });
  assert.deepEqual(errors, []);
  await ctx.close();
});

await step('a toast raised from the picker is visible, not hidden under it', async () => {
  mock.player = 'track'; mock.track = 'AAA'; mock.likedAllSorted = true;
  const { page, ctx } = await open();
  await row(page, 'p1').waitFor();
  await page.locator('#btn-launch').tap();
  await page.locator('#picker [data-launch="unsorted"] .count', { hasText: /^0$/ }).waitFor();
  await page.locator('#picker [data-launch="unsorted"]').tap();
  await page.locator('#toast:not([hidden])').waitFor();
  assert.match(await page.locator('#toast').textContent(), /déjà rangés/);
  const onTop = await page.evaluate(() => {
    const r = document.querySelector('#toast').getBoundingClientRect();
    return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.id;
  });
  assert.equal(onTop, 'toast');
  mock.likedAllSorted = false;
  await ctx.close();
});

await step('coming back to the app picks up a playlist edited in Spotify meanwhile', async () => {
  mock.player = 'track'; mock.track = 'AAA'; mock.externalAdd = false;
  const { page, ctx } = await open();
  await row(page, 'p2').waitFor();
  assert.equal(await row(page, 'p2').getAttribute('aria-pressed'), 'false');
  mock.externalAdd = true; // the track was added to p2 from the Spotify app
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    const realNow = Date.now.bind(Date);
    Date.now = () => realNow() + 120000; // pretend the app stayed in the background for 2 minutes
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForFunction(() => document.querySelector('.pl-row[data-id="p2"]')?.getAttribute('aria-pressed') === 'true');
  mock.externalAdd = false;
  await ctx.close();
});

await browser.close();
server.close();
if (failures.length) { console.log(`\n${failures.length} failed`); process.exit(1); }
console.log('\nall UI checks passed');
