import * as vscode from 'vscode';
import http from 'node:http';
import fs from 'node:fs';
import { webcrypto } from 'node:crypto';
import { createHostAuth, createRpcHandler } from './hostAuth.mjs';
import { renderHtml } from './html.mjs';

// Older extension hosts (Node 18) do not expose Web Crypto as a global.
globalThis.crypto ??= webcrypto;

const VIEW_ID = 'triDesLikes.view';
const SECRET_PREFIX = 'triDesLikes.';

export function activate(context) {
  const store = {
    get: (key) => context.secrets.get(SECRET_PREFIX + key),
    set: (key, value) => context.secrets.store(SECRET_PREFIX + key, value),
    delete: (key) => context.secrets.delete(SECRET_PREFIX + key),
  };
  const auth = createHostAuth({
    store,
    fetch: (...args) => fetch(...args),
    now: Date.now,
    openExternal: (url) => vscode.env.openExternal(vscode.Uri.parse(url, true)),
    http,
  });
  const handle = createRpcHandler(auth);

  const provider = {
    resolveWebviewView(view) {
      const mediaRoot = vscode.Uri.joinPath(context.extensionUri, 'media');
      view.webview.options = { enableScripts: true, localResourceRoots: [mediaRoot] };
      view.webview.html = renderHtml({
        cspSource: view.webview.cspSource,
        mediaUri: view.webview.asWebviewUri(mediaRoot).toString(),
        body: fs.readFileSync(vscode.Uri.joinPath(mediaRoot, 'body.html').fsPath, 'utf8'),
      });
      view.webview.onDidReceiveMessage(async (message) => {
        const reply = await handle(message);
        if (reply) view.webview.postMessage(reply);
      });
    },
  };

  context.subscriptions.push(vscode.window.registerWebviewViewProvider(VIEW_ID, provider));
}

export function deactivate() {}
