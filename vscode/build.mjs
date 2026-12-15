// Assembles the extension: copies the shared web app into media/ and bundles
// the extension host code into dist/extension.cjs.
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const media = path.join(here, 'media');

export async function prepareMedia() {
  await rm(media, { recursive: true, force: true });
  await mkdir(path.join(media, 'js'), { recursive: true });
  for (const file of ['ui.js', 'api.js', 'auth.js', 'pkce.js', 'library.js', 'toggle.js', 'spotify.js']) {
    await cp(path.join(root, 'js', file), path.join(media, 'js', file));
  }
  await cp(path.join(root, 'style.css'), path.join(media, 'style.css'));
  await cp(path.join(root, 'icon.svg'), path.join(media, 'icon.svg'));
  await cp(path.join(root, 'icon-192.png'), path.join(media, 'icon.png'));
  await cp(path.join(here, 'webview', 'webview.js'), path.join(media, 'webview.js'));
  await cp(path.join(here, 'webview', 'vscode.css'), path.join(media, 'vscode.css'));

  // The panel shares its markup with the web page: take everything inside
  // <body> except the web entry script.
  const html = await readFile(path.join(root, 'index.html'), 'utf8');
  const match = html.match(/<body>([\s\S]*?)<script type="module"[^>]*><\/script>\s*<\/body>/);
  if (!match) throw new Error('could not extract <body> from index.html');
  await writeFile(path.join(media, 'body.html'), match[1].trim() + '\n');
}

export async function bundle() {
  const { build } = await import('esbuild');
  await build({
    entryPoints: [path.join(here, 'src', 'extension.mjs')],
    outfile: path.join(here, 'dist', 'extension.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    external: ['vscode'],
    logLevel: 'warning',
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await prepareMedia();
  await bundle();
  console.log('built media/ and dist/extension.cjs');
}
