import { randomVerifier, challengeFor } from './pkce.js';

export const AUTHORIZE_URL = 'https://accounts.spotify.com/authorize';
export const TOKEN_URL = 'https://accounts.spotify.com/api/token';
export const SCOPES = [
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'playlist-read-private',
  'playlist-read-collaborative',
  'playlist-modify-public',
  'playlist-modify-private',
  'user-library-read',
].join(' ');

const K_CLIENT = 'ss.clientId';
const K_TOKENS = 'ss.tokens';
const K_VERIFIER = 'ss.verifier';
const REFRESH_MARGIN_MS = 60_000;

export class AuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuthError';
  }
}

export function createAuth({ storage, fetch, location, now, history }) {
  let refreshing = null;

  const redirectUri = () => location.origin + location.pathname;

  function readTokens() {
    try {
      return JSON.parse(storage.getItem(K_TOKENS));
    } catch {
      return null;
    }
  }

  function saveTokens(data, previousRefresh) {
    const tokens = {
      access_token: data.access_token,
      refresh_token: data.refresh_token ?? previousRefresh,
      expires_at: now() + data.expires_in * 1000,
    };
    storage.setItem(K_TOKENS, JSON.stringify(tokens));
    return tokens;
  }

  async function tokenRequest(params) {
    const response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
    });
    let data = null;
    try {
      data = await response.json();
    } catch {
      // Non-JSON error page.
    }
    return { ok: response.ok, status: response.status, data };
  }

  function forceRefresh() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      const tokens = readTokens();
      if (!tokens?.refresh_token) throw new AuthError('not logged in');
      const { ok, data } = await tokenRequest({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: storage.getItem(K_CLIENT),
      });
      if (ok && data?.access_token) return saveTokens(data, tokens.refresh_token).access_token;

      if (data?.error === 'invalid_grant') {
        // Another tab (browser + installed app share storage) may have rotated
        // the refresh token while we were waiting. If so, use its result.
        const latest = readTokens();
        if (latest?.refresh_token && latest.refresh_token !== tokens.refresh_token) {
          return latest.access_token;
        }
        storage.removeItem(K_TOKENS);
        throw new AuthError('session expired');
      }
      // Outage or rate limit on Spotify's side: keep the session, fail this call.
      throw new Error('token endpoint unavailable');
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  return {
    redirectUri,
    getClientId: () => storage.getItem(K_CLIENT),
    setClientId: (id) => storage.setItem(K_CLIENT, id.trim()),

    async beginLogin() {
      const verifier = randomVerifier();
      storage.setItem(K_VERIFIER, verifier);
      const params = new URLSearchParams({
        client_id: storage.getItem(K_CLIENT),
        response_type: 'code',
        redirect_uri: redirectUri(),
        code_challenge_method: 'S256',
        code_challenge: await challengeFor(verifier),
        scope: SCOPES,
      });
      location.href = `${AUTHORIZE_URL}?${params}`;
    },

    async handleCallback() {
      const query = new URLSearchParams(location.search);
      const error = query.get('error');
      const code = query.get('code');
      if (!error && !code) return false;
      history.replaceState(null, '', location.pathname);
      if (error) throw new Error(error);
      const verifier = storage.getItem(K_VERIFIER);
      storage.removeItem(K_VERIFIER);
      const { data } = await tokenRequest({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri(),
        client_id: storage.getItem(K_CLIENT),
        code_verifier: verifier,
      });
      if (!data?.access_token) throw new AuthError('code exchange failed');
      saveTokens(data);
      return true;
    },

    isLoggedIn: () => Boolean(readTokens()?.refresh_token),

    async getAccessToken() {
      const tokens = readTokens();
      if (!tokens?.refresh_token) throw new AuthError('not logged in');
      if (tokens.access_token && tokens.expires_at - now() > REFRESH_MARGIN_MS) {
        return tokens.access_token;
      }
      return forceRefresh();
    },

    forceRefresh,

    logout() {
      storage.removeItem(K_TOKENS);
      storage.removeItem(K_VERIFIER);
    },
  };
}
