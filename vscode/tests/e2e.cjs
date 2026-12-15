// Drives the installed .vsix in a real VS Code. Needs an unpacked VS Code and the
// extension installed into its --extensions-dir:
//   VSCODE_DIR=/path/with/VSCode-linux-x64 xvfb-run -a node vscode/tests/e2e.cjs
const { _electron } = require('playwright');
const dir = (process.env.VSCODE_DIR || __dirname);
(async () => {
  const app = await _electron.launch({
    executablePath: dir + '/VSCode-linux-x64/code',
    args: ['--no-sandbox', '--disable-gpu', '--user-data-dir=' + dir + '/ud', '--extensions-dir=' + dir + '/ext',
      '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust', '--disable-telemetry', dir + '/ws'],
    timeout: 60000,
  });
  const win = await app.firstWindow();
  win.setDefaultTimeout(30000);
  await win.setViewportSize({ width: 1100, height: 760 }).catch(() => {});
  await win.locator('.explorer-viewlet, .explorer-folders-view').first().waitFor();
  const header = win.locator('.pane-header', { hasText: /Tri des likés/i }).first();
  await header.waitFor();
  console.log('pane header found');
  const order = await win.locator('.pane-header .title').allTextContents();
  console.log('explorer panes, top to bottom:', JSON.stringify(order));
  if ((await header.getAttribute('aria-expanded')) !== 'true') await header.click();
  // The webview is an iframe inside an iframe: look through every frame.
  let frame = null;
  for (let i = 0; i < 60 && !frame; i++) {
    for (const f of win.frames()) {
      if (await f.locator('#view-login').count().catch(() => 0)) { frame = f; break; }
    }
    if (!frame) await win.waitForTimeout(500);
  }
  if (!frame) throw new Error('panel webview never rendered');
  await frame.locator('#view-login').waitFor({ state: 'visible' });
  console.log('login view visible:', await frame.locator('#view-login').isVisible());
  console.log('redirect uri:', await frame.locator('#redirect-uri').textContent());
  console.log('theme background:', await frame.evaluate(() => getComputedStyle(document.body).backgroundColor), '| body classes:', await frame.evaluate(() => document.body.className));
  console.log('font size:', await frame.evaluate(() => getComputedStyle(document.body).fontSize));
  // Validation path runs real UI code inside the real webview.
  await frame.fill('#client-id', 'nope');
  await frame.click('#btn-login');
  console.log('validation message:', await frame.locator('#login-error').textContent());
  await win.screenshot({ path: require('path').resolve(__dirname, '../../tests/out/vscode-real.png') });
  await app.close();
  console.log('E2E OK');
})().catch((e) => { console.error('E2E FAILED', e.message); process.exit(1); });
