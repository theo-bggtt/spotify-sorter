# Tri des likés pour VS Code

Le même outil que la version téléphone, dans un panneau de l'Explorateur : titre Spotify en cours, barre de progression, contrôles, et tes playlists à cocher.

## Installation

1. Télécharge `tri-des-likes-0.1.0.vsix` (dans ce dossier du dépôt).
2. Dans VS Code : vue Extensions, menu `⋯` en haut à droite, **Install from VSIX…**, choisis le fichier.
3. Ouvre l'Explorateur. Le panneau **Tri des likés** apparaît en bas de la colonne. Fais-le glisser par son titre au-dessus d'**Outline**. VS Code retient sa place.

## Connexion (une seule fois)

1. Sur https://developer.spotify.com/dashboard, ouvre ton app, **Edit settings**, et ajoute cette Redirect URI : `http://127.0.0.1:43821/callback`
2. Dans le panneau, colle ton **Client ID** et clique **Se connecter à Spotify**. Ton navigateur s'ouvre, tu acceptes, puis tu reviens à VS Code.

Les jetons sont rangés dans le coffre à secrets de VS Code.

## Limites

- Spotify Premium requis. Le son est joué par l'app Spotify (PC ou téléphone), pas par VS Code.
- Fenêtres distantes (SSH, WSL, conteneurs) non prises en charge : la connexion a besoin d'une adresse locale sur la machine où tourne le navigateur.

## Développement

```
npm install
npm run package   # construit media/, dist/ et le .vsix
```

Tests : `npm test` et `node vscode/tests/webview.check.mjs` depuis la racine du dépôt.
