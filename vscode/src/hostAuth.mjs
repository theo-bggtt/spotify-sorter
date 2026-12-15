// Spotify login for the VS Code extension host.
//
// A webview cannot receive an OAuth redirect, so the extension opens the
// system browser and listens on a loopback address for Spotify to come back
// (Authorization Code + PKCE, no client secret). Tokens live in the store the
// extension passes in (VS Code SecretStorage), never in the webview.

import { randomVerifier, challengeFor } from '../../js/pkce.js';
import { AuthError, AUTHORIZE_URL, TOKEN_URL, SCOPES } from '../../js/auth.js';

const REFRESH_MARGIN_MS = 60_000;
const CALLBACK_PATH = '/callback';
const HOST = '127.0.0.1';

const page = (title, text) =>
  `<!doctype html><html lang="fr"><meta charset="utf-8"><title>${title}</title>` +
  `<body style="font:16px system-ui;background:#0d0e12;color:#f3f2ee;display:grid;place-content:center;min-height:100vh;text-align:center">` +
  `<h1 style="font-size:1.4rem">${title}</h1><p>${text}</p></body></html>`;

export function createHostAuth({ store, fetch, now, openExternal, http, port = 43821, timeoutMs = 300_000 }) {
  let refreshing = null;
  let cancelPendingLogin = null;

  async function readTokens() {
    try {
      return JSON.parse(await store.get('tokens'));
    } catch {
      return null;
    }
  }

  async function saveTokens(data, previousRefresh) {
    const tokens = {
      access_token: data.access_token,
      refresh_token: data.refresh_token ?? previousRefresh,
      expires_at: now() + data.expires_in * 1000,
    };
    await store.set('tokens', JSON.stringify(tokens));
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
    return { ok: response.ok, data };
  }

  // Spotify accepts any port on a loopback redirect in a PKCE request, so if
  // the preferred port is taken we can safely let the OS pick another.
  function listen(server, wanted) {
    return new Promise((resolve, reject) => {
      const onError = (err) => {
        if (err.code === 'EADDRINUSE' && wanted !== 0) {
          server.once('error', reject);
          server.listen(0, HOST, () => resolve(server.address().port));
        } else {
          reject(err);
        }
      };
      server.once('error', onError);
      server.listen(wanted, HOST, () => {
        server.off('error', onError);
        resolve(server.address().port);
      });
    });
  }

  /** Waits for Spotify to redirect the browser back. Resolves with the code. */
  async function waitForCode(buildAuthorizeUrl, state) {
    cancelPendingLogin?.();
    let settle;
    const result = new Promise((resolve, reject) => {
      settle = { resolve, reject };
    });

    const server = http.createServer((req, res) => {
      const url = new URL(req.url, `http://${HOST}`);
      const send = (status, title, text) => {
        res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(page(title, text));
      };
      if (req.method !== 'GET' || url.pathname !== CALLBACK_PATH) return send(404, 'Introuvable', '');
      // Anything on this machine can hit a loopback port: only accept the
      // answer to the request we started.
      if (url.searchParams.get('state') !== state) return send(400, 'Requête refusée', 'Relance la connexion depuis VS Code.');
      const error = url.searchParams.get('error');
      const code = url.searchParams.get('code');
      if (error || !code) {
        send(200, 'Connexion annulée', 'Tu peux fermer cet onglet.');
        return settle.reject(new Error(error || 'missing code'));
      }
      send(200, 'Connexion réussie', 'Tu peux fermer cet onglet et revenir à VS Code.');
      settle.resolve(code);
    });

    const timer = setTimeout(() => settle.reject(new Error('login timeout')), timeoutMs);
    const cancel = () => settle.reject(new Error('login superseded'));
    cancelPendingLogin = cancel;
    const cleanup = () => {
      clearTimeout(timer);
      // A newer login may already have registered its own canceller: leave it.
      if (cancelPendingLogin === cancel) cancelPendingLogin = null;
      server.close();
      server.closeAllConnections?.();
    };

    try {
      const usedPort = await listen(server, port);
      const redirectUri = `http://${HOST}:${usedPort}${CALLBACK_PATH}`;
      await openExternal(await buildAuthorizeUrl(redirectUri));
      return { code: await result, redirectUri };
    } finally {
      result.catch(() => {}); // a late rejection after cleanup must not go unhandled
      cleanup();
    }
  }

  async function login(clientId) {
    await store.set('clientId', clientId);
    const verifier = randomVerifier();
    const state = randomVerifier(32);
    const { code, redirectUri } = await waitForCode(
      async (redirectUri) =>
        `${AUTHORIZE_URL}?${new URLSearchParams({
          client_id: clientId,
          response_type: 'code',
          redirect_uri: redirectUri,
          code_challenge_method: 'S256',
          code_challenge: await challengeFor(verifier),
          scope: SCOPES,
          state,
        })}`,
      state,
    );
    const { ok, data } = await tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: verifier,
    });
    if (!ok || !data?.access_token) throw new Error(data?.error || 'code exchange failed');
    await saveTokens(data);
  }

  function refresh() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      const tokens = await readTokens();
      if (!tokens?.refresh_token) throw new AuthError('not logged in');
      const { ok, data } = await tokenRequest({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: await store.get('clientId'),
      });
      if (ok && data?.access_token) return (await saveTokens(data, tokens.refresh_token)).access_token;
      if (data?.error === 'invalid_grant') {
        // Another VS Code window may have rotated the token meanwhile.
        const latest = await readTokens();
        if (latest?.refresh_token && latest.refresh_token !== tokens.refresh_token) return latest.access_token;
        await store.delete('tokens');
        throw new AuthError('session expired');
      }
      throw new Error('token endpoint unavailable');
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  return {
    async getState() {
      const tokens = await readTokens();
      return {
        clientId: (await store.get('clientId')) ?? null,
        loggedIn: Boolean(tokens?.refresh_token),
        redirectUri: `http://${HOST}:${port}${CALLBACK_PATH}`,
      };
    },
    login,
    async getAccessToken(force = false) {
      const tokens = await readTokens();
      if (!tokens?.refresh_token) throw new AuthError('not logged in');
      if (!force && tokens.access_token && tokens.expires_at - now() > REFRESH_MARGIN_MS) return tokens.access_token;
      return refresh();
    },
    async logout() {
      cancelPendingLogin?.();
      await store.delete('tokens');
    },
  };
}

/** Turns webview messages ({ id, method, params }) into replies. */
export function createRpcHandler(auth) {
  const methods = {
    getState: () => auth.getState(),
    login: async ({ clientId }) => {
      if (typeof clientId !== 'string' || !/^[0-9a-zA-Z]{20,64}$/.test(clientId)) throw new Error('invalid client id');
      await auth.login(clientId);
      return null;
    },
    logout: async () => {
      await auth.logout();
      return null;
    },
    getToken: ({ force } = {}) => auth.getAccessToken(Boolean(force)),
  };

  return async function handle(message) {
    if (!message || typeof message.method !== 'string' || message.id === undefined) return null;
    const method = Object.hasOwn(methods, message.method) ? methods[message.method] : null;
    try {
      if (!method) throw new Error(`unknown method ${message.method}`);
      return { id: message.id, result: await method(message.params ?? {}) };
    } catch (err) {
      return { id: message.id, error: { kind: err instanceof AuthError ? 'auth' : 'error', message: String(err?.message ?? err) } };
    }
  };
}
