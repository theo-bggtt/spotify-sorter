import { AuthError } from './auth.js';
import { createApi, ApiError } from './api.js';
import { createLibrary } from './library.js';
import { createToggler } from './toggle.js';
import * as spotify from './spotify.js';

const POLL_MS = 3000;
const AFTER_ACTION_MS = 400;
const LAUNCH_BATCH = 100; // tracks sent to the player when launching liked songs
const LIKED_MAX = 1000;
const PROGRESS_TICK_MS = 500;
const SEEK_HOLD_MS = 2000; // Spotify can report the old position briefly after a seek
const RESYNC_AFTER_HIDDEN_MS = 30_000; // re-check playlists after this long in the background

const $ = (id) => document.getElementById(id);
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/**
 * Starts the app on the current document. The host supplies:
 * - auth: how to log in and get tokens (browser redirect on the web,
 *   the extension host inside VS Code)
 * - storage: a localStorage-like object for the playlist cache
 */
export function startApp({ auth, storage }) {
const boundFetch = (...args) => fetch(...args);
const api = createApi({ auth, fetch: boundFetch, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) });
const library = createLibrary({ api, storage, spotify });
const toggler = createToggler({
  api,
  library,
  spotify,
  onChange: renderList,
  onError: (err) => {
    if (!handleFatal(err)) toast('Échec, réessaie');
  },
});

const state = {
  playback: null,
  likedUris: null,
  rows: new Map(), // playlistId -> button
  pollTimer: null,
  pollSeq: 0,
  timerGen: 0,
  running: false,
  hiddenAt: null,
  progressMs: 0, // position at the moment `progressAt`
  progressAt: 0,
  seeking: false, // finger is on the seek bar
  seekHoldUntil: 0,
  syncing: false,
};

/* ---------- views ---------- */

function show(view) {
  for (const id of ['view-login', 'view-loading', 'view-main']) $(id).hidden = id !== view;
}

let toastTimer;
function toast(message) {
  const node = $('toast');
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (node.hidden = true), 3500);
}

function showLogin(message) {
  stopPolling();
  $('redirect-uri').textContent = auth.redirectUri();
  $('client-id').value = auth.getClientId() ?? '';
  $('login-error').textContent = message ?? '';
  $('login-error').hidden = !message;
  show('view-login');
}

/** Returns true when the error ended the session and was handled. */
function handleFatal(err) {
  if (err instanceof AuthError) {
    // Already on the login screen (e.g. the user just logged out): keep its message.
    if ($('view-login').hidden) showLogin('Session expirée. Reconnecte-toi.');
    return true;
  }
  return false;
}

function reportError(err, fallback) {
  if (handleFatal(err)) return;
  if (err instanceof ApiError && err.status === 404) {
    toast('Aucun appareil actif. Ouvre Spotify sur ton téléphone.');
  } else if (err instanceof ApiError && err.status === 403) {
    toast('Spotify a refusé cette action.');
  } else if (err instanceof ApiError && err.status === 429) {
    toast('Trop de requêtes. Attends un peu.');
  } else {
    toast(fallback);
  }
}

/* ---------- now playing ---------- */

const currentItem = () => state.playback?.item ?? null;
const currentUri = () => currentItem()?.uri ?? null;
const isSortable = (uri) => typeof uri === 'string' && uri.startsWith('spotify:track:');

function renderNow() {
  const item = currentItem();
  $('now-track').hidden = !item;
  $('empty').hidden = Boolean(item);

  if (item) {
    $('track-title').textContent = item.name ?? '';
    $('track-artists').textContent =
      item.artists?.map((a) => a.name).join(', ') ?? item.show?.name ?? '';
    const images = item.album?.images ?? item.images ?? [];
    // Smallest image that is still sharp at 64 css px on a 3x screen.
    const image = [...images].reverse().find((i) => (i.width ?? 999) >= 160) ?? images[0];
    const cover = $('track-cover');
    if (image?.url) {
      if (cover.src !== image.url) cover.src = image.url;
      cover.hidden = false;
      $('track-cover-fallback').hidden = true;
    } else {
      cover.hidden = true;
      cover.removeAttribute('src');
      $('track-cover-fallback').hidden = false;
    }
  }

  const playing = Boolean(state.playback?.is_playing);
  const button = $('btn-toggle');
  button.classList.toggle('is-playing', playing);
  button.setAttribute('aria-label', playing ? 'Pause' : 'Lecture');
}

/* ---------- seek bar ---------- */

function formatTime(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function paintSeek(positionMs, durationMs) {
  $('time-now').textContent = formatTime(positionMs);
  $('seek').style.setProperty('--p', durationMs > 0 ? `${(positionMs / durationMs) * 100}%` : '0%');
}

// Polls arrive every few seconds; in between we advance the bar ourselves.
function renderProgress() {
  const duration = currentItem()?.duration_ms ?? 0;
  $('seek-row').hidden = !(duration > 0);
  if (!(duration > 0) || state.seeking) return;
  const elapsed = state.playback?.is_playing ? Date.now() - state.progressAt : 0;
  const position = Math.min(duration, Math.max(0, state.progressMs + elapsed));
  const bar = $('seek');
  bar.max = String(duration);
  bar.value = String(position);
  $('time-total').textContent = formatTime(duration);
  paintSeek(position, duration);
}

function setProgress(ms) {
  state.progressMs = ms;
  state.progressAt = Date.now();
}

$('seek').addEventListener('input', () => {
  state.seeking = true;
  paintSeek(Number($('seek').value), Number($('seek').max));
});

$('seek').addEventListener('change', () => {
  const target = Number($('seek').value);
  state.seeking = false;
  state.seekHoldUntil = Date.now() + SEEK_HOLD_MS;
  setProgress(target);
  renderProgress();
  control(() => spotify.seek(api, target));
});

setInterval(() => {
  if (state.running && document.visibilityState === 'visible') renderProgress();
}, PROGRESS_TICK_MS);

/* ---------- playlist list ---------- */

function buildList() {
  const container = $('playlists');
  container.replaceChildren();
  state.rows.clear();
  for (const playlist of library.playlists) {
    const row = el('button', 'pl-row');
    row.type = 'button';
    row.dataset.id = playlist.id;
    row.setAttribute('aria-pressed', 'false');
    if (playlist.image) {
      const img = el('img', 'pl-thumb');
      img.alt = '';
      img.loading = 'lazy';
      img.width = 44;
      img.height = 44;
      img.src = playlist.image;
      row.append(img);
    } else {
      row.append(el('span', 'pl-thumb'));
    }
    row.append(el('span', 'pl-name', playlist.name));
    const mark = el('span', 'pl-state');
    mark.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 5"/></svg>';
    row.append(mark);
    row.addEventListener('click', () => toggler.toggle(playlist.id, currentUri()));
    container.append(row);
    state.rows.set(playlist.id, row);
  }
  renderList();
}

function renderList() {
  const uri = currentUri();
  const sortable = isSortable(uri);
  const note = $('list-note');
  if (library.playlists.length === 0) {
    note.textContent = "Tu n'as aucune playlist modifiable. Crées-en une dans Spotify puis recharge.";
  } else if (!uri) {
    note.textContent = 'Lance un son pour pouvoir le ranger.';
  } else if (!sortable) {
    note.textContent = 'Ce titre ne peut pas être rangé (podcast ou fichier local).';
  }
  note.hidden = library.playlists.length > 0 && sortable;

  for (const [id, row] of state.rows) {
    const member = sortable && library.has(id, uri);
    const pending = sortable && toggler.isPending(id, uri);
    row.disabled = !sortable;
    row.setAttribute('aria-pressed', String(member));
    row.classList.toggle('is-pending', pending);
    if (pending) row.setAttribute('aria-busy', 'true');
    else row.removeAttribute('aria-busy');
  }
}

/* ---------- polling ---------- */

async function tick() {
  const seq = ++state.pollSeq;
  try {
    const playback = await spotify.getPlayback(api);
    if (seq !== state.pollSeq) return; // a newer request superseded this one
    const sameTrack = playback?.item?.uri === currentUri();
    state.playback = playback;
    // Right after a seek, trust where the user put the bar over a poll that
    // may still carry the old position (unless the track itself changed).
    if (!state.seeking && !(sameTrack && Date.now() < state.seekHoldUntil)) {
      setProgress(playback?.progress_ms ?? 0);
    }
    renderNow();
    renderProgress();
    renderList();
  } catch (err) {
    if (seq === state.pollSeq) handleFatal(err);
    // Other errors (offline, 5xx) are transient: keep the last known state.
  }
}

function schedule(delay) {
  clearTimeout(state.pollTimer);
  const gen = ++state.timerGen;
  if (!state.running || document.visibilityState !== 'visible') return;
  state.pollTimer = setTimeout(async () => {
    await tick();
    // If something rescheduled while this poll was in flight (a control
    // action wanting a quick refresh), leave that newer timer alone.
    if (gen === state.timerGen) schedule(POLL_MS);
  }, delay);
}

function startPolling() {
  state.running = true;
  schedule(0);
}

function stopPolling() {
  state.running = false;
  state.pollSeq++;
  clearTimeout(state.pollTimer);
}

// Playlists can be edited in the Spotify app while this one sits in the
// background, and an installed app is rarely restarted. Re-check on return:
// load() only refetches playlists whose snapshot changed, so this is cheap.
async function syncLibrary() {
  if (state.syncing || !state.running) return;
  state.syncing = true;
  try {
    await library.load();
    if (state.running) buildList();
  } catch (err) {
    handleFatal(err); // transient failures: keep what we have, retry next time
  } finally {
    state.syncing = false;
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    state.hiddenAt = Date.now();
  } else {
    const away = state.hiddenAt === null ? 0 : Date.now() - state.hiddenAt;
    state.hiddenAt = null;
    if (away >= RESYNC_AFTER_HIDDEN_MS) syncLibrary();
  }
  schedule(0);
});

/* ---------- controls ---------- */

async function control(action, optimistic) {
  try {
    state.pollSeq++; // ignore any in-flight poll that predates this action
    if (optimistic) {
      optimistic();
      renderNow();
    }
    await action();
  } catch (err) {
    reportError(err, 'Commande refusée par Spotify.');
  }
  schedule(AFTER_ACTION_MS);
}

$('btn-prev').addEventListener('click', () => control(() => spotify.previous(api)));
$('btn-next').addEventListener('click', () => control(() => spotify.next(api)));
$('btn-toggle').addEventListener('click', () => {
  const playing = Boolean(state.playback?.is_playing);
  control(
    () => (playing ? spotify.pause(api) : spotify.play(api)),
    () => {
      // Freeze or restart the local clock at the position currently shown.
      setProgress(Number($('seek').value));
      if (state.playback) state.playback = { ...state.playback, is_playing: !playing };
    },
  );
});

/* ---------- launch picker ---------- */

function pickButton(label, count, dataset, special = false) {
  const button = el('button', special ? 'pick pick-special' : 'pick');
  button.type = 'button';
  Object.assign(button.dataset, dataset);
  button.append(el('span', '', label), el('span', 'count', count));
  return button;
}

function renderPicker() {
  const list = $('picker-list');
  const liked = state.likedUris;
  const capped = liked && liked.length >= LIKED_MAX ? '+' : '';
  const unsorted = liked ? library.unsortedLiked(liked) : null;
  list.replaceChildren(
    pickButton('Likés non rangés', unsorted ? `${unsorted.length}${capped}` : '…', { launch: 'unsorted' }, true),
    pickButton('Titres likés', liked ? `${liked.length}${capped}` : '…', { launch: 'liked' }, true),
    el('div', 'pick-sep'),
    ...library.playlists.map((p) => pickButton(p.name, String(p.total), { launch: 'playlist', id: p.id })),
  );
}

async function ensureLiked() {
  if (!state.likedUris) state.likedUris = await spotify.getLikedUris(api, LIKED_MAX);
  return state.likedUris;
}

$('btn-launch').addEventListener('click', async () => {
  renderPicker();
  $('picker').showModal();
  try {
    await ensureLiked();
    renderPicker();
  } catch (err) {
    closePicker();
    reportError(err, 'Impossible de charger tes titres likés.');
  }
});

// The modal dialog sits above everything, toasts included, so every path
// that wants to tell the user something closes it first.
const closePicker = () => $('picker').open && $('picker').close();

$('picker-close').addEventListener('click', closePicker);
$('picker').addEventListener('click', (event) => {
  if (event.target === $('picker')) closePicker(); // tap on the backdrop
});

$('picker-list').addEventListener('click', async (event) => {
  const button = event.target.closest('.pick');
  if (!button) return;
  const { launch, id } = button.dataset;
  try {
    let body;
    if (launch === 'playlist') {
      body = { context_uri: library.playlists.find((p) => p.id === id).uri };
    } else {
      const liked = await ensureLiked();
      const uris = (launch === 'unsorted' ? library.unsortedLiked(liked) : liked).slice(0, LAUNCH_BATCH);
      if (uris.length === 0) {
        closePicker();
        return toast(launch === 'unsorted' ? 'Tous tes likés sont déjà rangés.' : "Tu n'as aucun titre liké.");
      }
      body = { uris };
    }
    closePicker();
    state.pollSeq++;
    await spotify.play(api, body);
  } catch (err) {
    closePicker();
    reportError(err, 'Lecture impossible.');
  }
  schedule(AFTER_ACTION_MS);
});

/* ---------- login, loading, footer ---------- */

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const id = $('client-id').value.trim();
  if (!/^[0-9a-zA-Z]{20,64}$/.test(id)) {
    $('login-error').textContent = 'Ce Client ID ne ressemble pas à un identifiant Spotify.';
    $('login-error').hidden = false;
    return;
  }
  auth.setClientId(id);
  const button = $('btn-login');
  const label = button.textContent;
  button.disabled = true;
  button.textContent = 'En attente de Spotify…';
  $('login-error').hidden = true;
  try {
    // On the web this navigates away. In VS Code it resolves once the
    // browser round-trip is done, and we carry on from here.
    await auth.beginLogin();
    if (auth.isLoggedIn()) await loadLibrary();
  } catch (err) {
    showLogin(
      err?.message === 'access_denied'
        ? 'Connexion annulée.'
        : 'La connexion a échoué. Vérifie le Client ID et la Redirect URI.',
    );
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
});

$('btn-copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(auth.redirectUri());
    toast('Adresse copiée');
  } catch {
    toast('Copie impossible. Sélectionne le texte à la main.');
  }
});

$('btn-logout').addEventListener('click', () => {
  auth.logout();
  showLogin();
});

$('btn-reload').addEventListener('click', () => loadLibrary());

async function loadLibrary() {
  stopPolling();
  state.likedUris = null;
  $('loading-text').textContent = 'Chargement de tes playlists…';
  $('loading-bar').value = 0;
  show('view-loading');
  try {
    await library.load((done, total) => {
      $('loading-text').textContent = `Chargement de tes playlists… ${done}/${total}`;
      $('loading-bar').max = Math.max(total, 1);
      $('loading-bar').value = done;
    });
  } catch (err) {
    if (handleFatal(err)) return;
    $('loading-text').textContent =
      err instanceof ApiError && err.status === 403
        ? "Spotify refuse l'accès. Vérifie que ton compte est Premium et ajouté à ton app."
        : 'Chargement impossible. Vérifie ta connexion.';
    const retry = el('button', 'btn-quiet', 'Réessayer');
    retry.type = 'button';
    retry.addEventListener('click', () => {
      retry.remove();
      loadLibrary();
    });
    $('loading-text').after(retry);
    return;
  }
  buildList();
  renderNow();
  show('view-main');
  startPolling();
}

async function boot() {
  try {
    await auth.handleCallback();
  } catch (err) {
    // A stray ?error= link must not kick out someone who is already logged in.
    if (!auth.isLoggedIn()) {
      return showLogin(
        err.message === 'access_denied'
          ? 'Connexion annulée.'
          : 'La connexion a échoué. Vérifie le Client ID et la Redirect URI.',
      );
    }
  }
  if (!auth.isLoggedIn()) return showLogin();
  await loadLibrary();
}

boot();
}
