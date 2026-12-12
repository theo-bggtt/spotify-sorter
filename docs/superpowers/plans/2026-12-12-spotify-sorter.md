# Spotify Sorter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A phone-installable web app that shows the playing Spotify track with the user's playlists and adds/removes the track from a playlist in one tap, with playback controls.

**Architecture:** Static site, no backend, no build step. ES modules in the browser; pure logic (PKCE, API client, membership index, toggle) is dependency-injected so it runs under Node's test runner. The Spotify app plays the audio; this app drives it through the Web API.

**Tech Stack:** HTML, CSS, vanilla JS (ES modules), `node --test` (Node 20+), Playwright (pre-installed) for the UI check, GitHub Pages for hosting.

**Spec:** `docs/superpowers/specs/2026-12-12-spotify-sorter-design.md`

## Global Constraints

- API base `https://api.spotify.com/v1`. Auth: `https://accounts.spotify.com/authorize`, token `https://accounts.spotify.com/api/token`, Authorization Code + PKCE (S256), no client secret.
- Playlist item endpoints are `/playlists/{id}/items` only. Never call `/playlists/{id}/tracks` (removed Feb 2026).
- Playlist entries expose the track under `item` (fallback `track`). Playlist count is `playlist.items?.total ?? playlist.tracks?.total ?? 0`.
- Add: `POST /playlists/{id}/items` body `{"uris":[uri]}`. Remove: `DELETE /playlists/{id}/items` body `{"items":[{"uri":uri}]}` (removes every occurrence).
- Scopes: `user-read-playback-state user-modify-playback-state user-read-currently-playing playlist-read-private playlist-read-collaborative playlist-modify-public playlist-modify-private user-library-read`.
- Only show playlists where `owner.id === me.id` or `collaborative === true`.
- Tokens and Client ID live in `localStorage` only. No third-party scripts, no analytics.
- Redirect URI is the app's own URL without query or hash (`location.origin + location.pathname`).
- UI copy in French.
- Client-side state keys in localStorage are prefixed `ss.`.

## Review Focus

1. Nothing playing or no active device: the app shows "Ouvre Spotify et lance un son" and the launch picker, never a blank screen or an uncaught error.
2. Playing item is a local file, an episode, or has no `spotify:track:` URI: playlist rows are disabled with a short reason, no API call on tap.
3. Double tap on the same playlist row while a request is pending: second tap is ignored, no duplicate add.
4. Playlist with more than one page of items (and `null` entries for unavailable tracks): index covers every page and skips nulls.
5. Toggle request fails (network, 403, 429 exhausted): the checkmark rolls back and an error toast appears.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `index.html` | Single page: login view, loading view, main view, launch picker dialog |
| `style.css` | Mobile-first dark styles |
| `manifest.webmanifest`, `icon.svg` | Installability |
| `js/pkce.js` | Pure PKCE helpers |
| `js/auth.js` | Login redirect, callback exchange, token storage and refresh |
| `js/api.js` | Fetch wrapper: bearer header, 401 refresh-retry, 429 wait, pagination |
| `js/spotify.js` | One function per Spotify endpoint used |
| `js/library.js` | Membership index: build from API, cache, has/add/remove |
| `js/toggle.js` | Optimistic toggle with pending guard and rollback |
| `js/app.js` | DOM wiring, polling, controls, picker |
| `tests/*.test.js` | Node tests for pkce, api, library, toggle |
| `tests/ui.check.mjs` | Playwright script with mocked Spotify routes |
| `README.md` | Setup: Spotify dashboard, hosting, install on phone |

---

### Task 1: Scaffold, PKCE and auth

**Files:**
- Create: `package.json` (`"type":"module"`, script `"test":"node --test tests/"`), `js/pkce.js`, `js/auth.js`
- Test: `tests/pkce.test.js`, `tests/auth.test.js`

**Interfaces:**
- Produces (`js/pkce.js`): `randomVerifier(length = 64): string` (chars `A-Za-z0-9-._~`), `async challengeFor(verifier: string): Promise<string>` (base64url SHA-256, no padding).
- Produces (`js/auth.js`): `createAuth({ storage, fetch, location, now }): Auth` with
  - `getClientId(): string|null`, `setClientId(id: string): void`
  - `async beginLogin(): Promise<void>` stores verifier under `ss.verifier`, assigns `location.href` to the authorize URL (params `client_id, response_type=code, redirect_uri, code_challenge_method=S256, code_challenge, scope`)
  - `async handleCallback(): Promise<boolean>` if `?code=` present, exchanges it, stores tokens, strips the query via `history.replaceState`, returns true; if `?error=` present, throws `Error` with the error value
  - `isLoggedIn(): boolean`
  - `async getAccessToken(): Promise<string>` refreshes when expiry is under 60 s away; throws `AuthError` when no refresh token or refresh rejected
  - `async forceRefresh(): Promise<string>`
  - `logout(): void` removes `ss.tokens` and `ss.verifier`
  - exported `class AuthError extends Error`
- Tokens stored as JSON under `ss.tokens`: `{ access_token, refresh_token, expires_at }` (`expires_at` in ms). Keep the old `refresh_token` when a refresh response omits it.

- [ ] **Step 1: Write failing tests**

`tests/pkce.test.js`:
- `challengeFor('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')` equals `'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'` (RFC 7636 vector).
- `randomVerifier()` has length 64, matches `/^[A-Za-z0-9\-._~]+$/`, two calls differ.

`tests/auth.test.js` (fake `storage` Map-backed, fake `fetch`, fake `now`):
- `beginLogin` sets `location.href` starting with `https://accounts.spotify.com/authorize?` containing `code_challenge_method=S256` and all 8 scopes.
- `getAccessToken` returns stored token without fetching when `expires_at - now > 60000`.
- `getAccessToken` with expiry 30 s away POSTs to the token URL with `grant_type=refresh_token`, `client_id`, `refresh_token`, stores the new token, and keeps the old refresh token when the response has none.
- Refresh response 400 makes `getAccessToken` reject with `AuthError` and clears `ss.tokens`.

- [ ] **Step 2: Run `npm test`**, expect failures for missing modules.
- [ ] **Step 3: Implement `js/pkce.js` and `js/auth.js`** to the interfaces above. Token requests are `application/x-www-form-urlencoded`. Callback exchange params: `grant_type=authorization_code, code, redirect_uri, client_id, code_verifier`.
- [ ] **Step 4: Run `npm test`**, expect all pass.
- [ ] **Step 5: Commit** `feat: PKCE auth`.

### Task 2: API client

**Files:**
- Create: `js/api.js`
- Test: `tests/api.test.js`

**Interfaces:**
- Consumes: `auth.getAccessToken()`, `auth.forceRefresh()`, `AuthError`.
- Produces: `createApi({ auth, fetch, sleep }): Api` with
  - `async request(method: string, path: string, { query, body } = {}): Promise<any|null>` (`path` relative to base, or an absolute `https://api.spotify.com/` URL; returns parsed JSON, or `null` for 204/empty body)
  - `async getAll(path: string, query = {}): Promise<any[]>` follows `next` until null, concatenating `items`
  - exported `class ApiError extends Error` with `status: number`

Behavior pinned: 401 triggers one `forceRefresh` then one retry; 429 waits `Retry-After` seconds (default 1) via `sleep` then retries, at most 3 times; other non-2xx throw `ApiError`; 200 responses with a non-JSON body return `null` (some player endpoints do this).

- [ ] **Step 1: Write failing tests**: bearer header sent; 204 returns null; 200 with empty body returns null; 401 then 200 calls `forceRefresh` once and returns data; two 401s throw `ApiError` status 401; 429 with `Retry-After: 2` calls `sleep(2000)` then succeeds; four 429s throw `ApiError` status 429; `getAll` over two pages returns concatenated items and requests the `next` URL verbatim; 403 throws `ApiError` with status 403.
- [ ] **Step 2: Run `npm test`**, expect failures.
- [ ] **Step 3: Implement `js/api.js`.**
- [ ] **Step 4: Run `npm test`**, expect pass.
- [ ] **Step 5: Commit** `feat: API client`.

### Task 3: Spotify endpoints and membership index

**Files:**
- Create: `js/spotify.js`, `js/library.js`
- Test: `tests/library.test.js`

**Interfaces:**
- Consumes: `api.request`, `api.getAll`.
- Produces (`js/spotify.js`), each taking `api` first:
  - `getMe(api)` → `GET /me`
  - `getMyPlaylists(api)` → `getAll('/me/playlists', { limit: 50 })`
  - `getPlaylistUris(api, playlistId): Promise<string[]>` → `getAll('/playlists/{id}/items', { limit: 100, fields: 'next,items(item(uri),track(uri))' })`, maps `(e.item ?? e.track)?.uri`, drops null/undefined
  - `getLikedUris(api, max = 500): Promise<string[]>` → pages `GET /me/tracks?limit=50` until `max`, maps `e.track.uri`
  - `addToPlaylist(api, playlistId, uri)`, `removeFromPlaylist(api, playlistId, uri)` (bodies per Global Constraints)
  - `getPlayback(api)` → `GET /me/player` with query `additional_types=track,episode` (null when nothing active)
  - `play(api, body = undefined)` → `PUT /me/player/play`; `pause(api)` → `PUT /me/player/pause`; `next(api)` → `POST /me/player/next`; `previous(api)` → `POST /me/player/previous`
- Produces (`js/library.js`): `createLibrary({ api, storage, spotify }): Library` with
  - `async load(onProgress: (done: number, total: number) => void): Promise<void>`
  - `playlists: Array<{ id, name, uri, snapshot_id, image: string|null, total: number }>` (editable ones only, API order)
  - `has(playlistId: string, uri: string): boolean`
  - `setMember(playlistId: string, uri: string, member: boolean): void` (updates memory and cache)
  - `unsortedLiked(likedUris: string[]): string[]` (liked URIs present in no playlist)
- Cache: `ss.lib.<playlistId>` = `{ snapshot_id, uris: string[] }`. On `load`, a playlist whose cached `snapshot_id` matches the fresh one is not refetched. Cache entries for playlists no longer present are deleted. A `QuotaExceededError` on write is swallowed (cache is best effort). After `setMember`, the cache entry's `snapshot_id` is set to `null` so the next `load` refetches that playlist.

- [ ] **Step 1: Write failing tests** with a fake `spotify` object: filters out playlists owned by someone else and not collaborative, keeps collaborative ones; `has` true/false after load; unchanged `snapshot_id` skips `getPlaylistUris` on second load (call count); changed `snapshot_id` refetches; `setMember(true/false)` flips `has` and invalidates the cached snapshot; `onProgress` ends at `(n, n)`; `unsortedLiked(['a','b'])` returns `['b']` when `a` is in a playlist; stale cache key removed; storage that throws on `setItem` does not break `load`. Plus one test of the real `getPlaylistUris` against a fake `api.getAll` returning `[{item:{uri:'x'}}, {item:null}, {track:{uri:'y'}}]` → `['x','y']`.
- [ ] **Step 2: Run `npm test`**, expect failures.
- [ ] **Step 3: Implement both files.** Fetch playlists' items with a concurrency of 4.
- [ ] **Step 4: Run `npm test`**, expect pass.
- [ ] **Step 5: Commit** `feat: Spotify endpoints and membership index`.

### Task 4: Toggle logic

**Files:**
- Create: `js/toggle.js`
- Test: `tests/toggle.test.js`

**Interfaces:**
- Consumes: `library.has`, `library.setMember`, `spotify.addToPlaylist`, `spotify.removeFromPlaylist`.
- Produces: `createToggler({ api, library, spotify, onChange, onError })` returning `{ toggle(playlistId, uri): Promise<void>, isPending(playlistId, uri): boolean }`. `onChange()` is called after every state change (optimistic set, settle, rollback); `onError(err, { playlistId, uri, wasMember })` after a rollback.

- [ ] **Step 1: Write failing tests**: toggling a non-member calls `addToPlaylist` once and `has` is true before the promise resolves; toggling a member calls `removeFromPlaylist`; second `toggle` on the same pair while pending makes no API call; a rejected API call restores the previous `has` value and calls `onError`; `uri` not starting with `spotify:track:` makes no API call and leaves state untouched; pending on playlist A does not block playlist B.
- [ ] **Step 2: Run `npm test`**, expect failures.
- [ ] **Step 3: Implement `js/toggle.js`.**
- [ ] **Step 4: Run `npm test`**, expect pass.
- [ ] **Step 5: Commit** `feat: optimistic playlist toggle`.

### Task 5: UI

**Files:**
- Create: `index.html`, `style.css`, `manifest.webmanifest`, `icon.svg`, `js/app.js`, `tests/ui.check.mjs`

**Interfaces:**
- Consumes: everything above. `app.js` builds the real dependencies (`localStorage`, `fetch.bind(window)`, `location`, `Date.now`).

Behavior:
- **Login view** (no tokens): Client ID input (prefilled from storage), the redirect URI to copy into the Spotify dashboard shown as text with a "Copier" button, "Se connecter à Spotify" button.
- **Loading view**: "Chargement de tes playlists… 3/12" with a progress bar.
- **Main view**: header with cover, title, artists; controls ⏮ ⏯ ⏭ (48 px min targets); scrollable playlist list, each row = cover thumb, name, checkmark when member, spinner when pending; rows are `<button aria-pressed>`; a "Lancer" button opens the picker; a small menu with "Recharger les playlists" and "Se déconnecter".
- **Picker** (`<dialog>`): "Titres likés", "Likés non rangés" (count shown), then each playlist. Playlist → `play(api, { context_uri: playlist.uri })`. Liked → `play(api, { uris })` with the first 100 of `getLikedUris`. Unsorted → first 100 of `library.unsortedLiked(likedUris)`.
- **Polling**: `getPlayback` every 3 s while `document.visibilityState === 'visible'`, immediately on becoming visible and 400 ms after any control action. Re-render the list only when the playing URI or membership changes.
- **States**: no playback → "Ouvre Spotify et lance un son" plus the picker button. `ApiError` 404 on a control (no active device) → toast "Aucun appareil actif. Ouvre Spotify sur ton téléphone." Non-track item → rows disabled, text "Ce titre ne peut pas être rangé". `AuthError` anywhere → back to login view. Toggle error → toast "Échec, réessaie".
- **Design**: dark, single accent color (not Spotify's logo or wordmark, no Spotify branding assets), system font stack, safe-area insets, `prefers-reduced-motion` respected, visible focus styles.

- [ ] **Step 1: Write `tests/ui.check.mjs`**: serves the repo root on `127.0.0.1` with a tiny `node:http` static server, opens it in Chromium at 360x780, seeds `localStorage` with a client id and valid tokens, mocks `https://api.spotify.com/**` via `page.route` (me, 3 playlists of which 1 not owned, items, player state with a track present in playlist 1). Asserts: 2 playlist rows visible; row 1 `aria-pressed="true"`, row 2 `"false"`; tapping row 2 sends `POST /playlists/<id>/items` with `{"uris":[<uri>]}` and flips to `"true"`; tapping row 1 sends `DELETE` with `{"items":[{"uri":<uri>}]}`; tapping ⏭ sends `POST /me/player/next`; with player mock returning 204 the empty-state text shows; with a failing POST (500) the row rolls back and a toast shows; with an episode playing, rows are disabled. Saves a screenshot to `tests/out/main.png` (gitignored). Exits non-zero on any failure.
- [ ] **Step 2: Run `node tests/ui.check.mjs`**, expect failure (no page yet).
- [ ] **Step 3: Implement the files.**
- [ ] **Step 4: Run `node tests/ui.check.mjs` and `npm test`**, expect both pass; look at the screenshot.
- [ ] **Step 5: Commit** `feat: UI`.

### Task 6: README and hosting

**Files:**
- Create: `README.md`, `.gitignore`

- [ ] **Step 1: Write `README.md`** in French: create the app on the Spotify developer dashboard (Web API, redirect URI = the hosted URL shown on the login screen), paste the Client ID in the app, "Ajouter à l'écran d'accueil" in Chrome on Android; known limits (dev mode, only owned/collaborative playlists, Spotify must be open on a device).
- [ ] **Step 2: Publish**: needs a GitHub repository from the user. Push, enable GitHub Pages on the default branch root, confirm the URL loads.
- [ ] **Step 3: Real-account check** (user, on the phone): login, load, toggle one track in and out, controls. This is the first real proof that `/me/player/*` works in Development Mode.
