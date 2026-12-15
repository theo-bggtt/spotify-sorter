// Panel entry point. Same UI as the web app; login and tokens are delegated
// to the extension host, and the playlist cache lives in VS Code's webview state.
import { startApp } from './js/ui.js';
import { AuthError } from './js/auth.js';

const vscode = acquireVsCodeApi();

/* ---- request/response messaging with the extension host ---- */
let nextId = 1;
const waiting = new Map();

window.addEventListener('message', (event) => {
  const message = event.data;
  const entry = waiting.get(message?.id);
  if (!entry) return;
  waiting.delete(message.id);
  if (message.error) {
    entry.reject(message.error.kind === 'auth' ? new AuthError(message.error.message) : new Error(message.error.message));
  } else {
    entry.resolve(message.result);
  }
});

function call(method, params) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    vscode.postMessage({ id, method, params });
  });
}

/* ---- localStorage-like cache backed by the webview state ---- */
function stateStorage() {
  const data = { ...(vscode.getState() ?? {}) };
  const save = () => vscode.setState(data);
  return {
    getItem: (key) => (Object.hasOwn(data, key) ? data[key] : null),
    setItem(key, value) {
      data[key] = String(value);
      save();
    },
    removeItem(key) {
      delete data[key];
      save();
    },
    key: (index) => Object.keys(data)[index] ?? null,
    get length() {
      return Object.keys(data).length;
    },
  };
}

/* ---- auth, as the UI expects it ---- */
const host = await call('getState');
let clientId = host.clientId;
let loggedIn = host.loggedIn;

async function token(force) {
  try {
    return await call('getToken', { force });
  } catch (err) {
    if (err instanceof AuthError) loggedIn = false;
    throw err;
  }
}

const auth = {
  redirectUri: () => host.redirectUri,
  getClientId: () => clientId,
  setClientId(id) {
    clientId = id.trim();
  },
  async beginLogin() {
    await call('login', { clientId });
    loggedIn = true;
  },
  handleCallback: async () => false,
  isLoggedIn: () => loggedIn,
  getAccessToken: () => token(false),
  forceRefresh: () => token(true),
  logout() {
    loggedIn = false;
    call('logout').catch(() => {});
  },
};

startApp({ auth, storage: stateStorage() });
