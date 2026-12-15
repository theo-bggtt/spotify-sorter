/**
 * Builds the panel's HTML. `body` is the markup shared with the web app;
 * scripts and styles are loaded from the extension's media folder only.
 */
export function renderHtml({ cspSource, mediaUri, body }) {
  const csp = [
    "default-src 'none'",
    `img-src ${cspSource} https: data:`,
    `script-src ${cspSource}`,
    `style-src ${cspSource}`,
    'connect-src https://api.spotify.com',
  ].join('; ');
  return `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Tri des likés</title>
  <link rel="stylesheet" href="${mediaUri}/style.css">
  <link rel="stylesheet" href="${mediaUri}/vscode.css">
</head>
<body class="in-vscode">
${body.replaceAll('src="icon.svg"', `src="${mediaUri}/icon.svg"`)}
  <script type="module" src="${mediaUri}/webview.js"></script>
</body>
</html>`;
}
