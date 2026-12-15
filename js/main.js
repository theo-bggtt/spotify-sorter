// Web entry point: log in by redirecting the browser, keep everything in localStorage.
import { createAuth } from './auth.js';
import { startApp } from './ui.js';

const auth = createAuth({
  storage: localStorage,
  fetch: (...args) => fetch(...args),
  location,
  now: Date.now,
  history,
});

startApp({ auth, storage: localStorage });
