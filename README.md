# Tri des likés

Petite web app perso pour ranger tes titres Spotify : le son en cours s'affiche avec la liste de tes playlists, un tap ajoute ou retire le titre. Contrôles de lecture inclus.

Le son est joué par l'app Spotify. Cette app la pilote à distance. Il faut **Spotify Premium**.

## Mise en route (une seule fois)

1. Ouvre l'app (son adresse GitHub Pages) dans Chrome sur ton téléphone. L'écran d'accueil affiche l'adresse exacte à déclarer chez Spotify.
2. Va sur https://developer.spotify.com/dashboard, connecte-toi, **Create app**.
   - Nom et description : ce que tu veux.
   - **Redirect URIs** : colle l'adresse affichée par l'app (bouton "Copier").
   - API utilisée : **Web API**.
3. Dans les réglages de ton app Spotify, copie le **Client ID** et colle-le dans l'app, puis "Se connecter à Spotify".
4. Menu de Chrome (⋮) puis **Ajouter à l'écran d'accueil** pour l'installer.

## Utilisation

- Lance un son dans Spotify, ou "Lancer une playlist" dans l'app.
- "Likés non rangés" joue tes titres likés qui ne sont dans aucune de tes playlists, par paquets de 100. Relance-le quand le paquet est fini.
- Fais glisser la barre de progression pour avancer ou reculer dans le titre.
- Tape une playlist pour ajouter le titre en cours, retape pour le retirer.

## Dans VS Code

Le même outil existe en panneau pour l'Explorateur de VS Code. Voir [vscode/README.md](vscode/README.md).

## Limites connues

- Mode développement Spotify : usage perso, ton compte doit être Premium.
- Seules les playlists que tu possèdes (ou collaboratives) sont affichées, les autres ne sont pas modifiables.
- Si rien ne joue depuis un moment, Spotify n'a plus d'appareil actif : ouvre Spotify et lance un son.
- Les likés sont lus jusqu'aux 1000 plus récents.
- Retirer un titre retire toutes ses occurrences dans la playlist.

## Confidentialité

Aucun serveur. Le Client ID et les jetons restent dans le stockage local du navigateur de ton téléphone. L'app ne parle qu'à `api.spotify.com` et `accounts.spotify.com` (imposé par une Content Security Policy).

## Développement

```
npm test                  # logique (Node 20+)
node tests/ui.check.mjs   # interface, avec API Spotify simulée (Playwright requis)
```

Pour tester en local : sers le dossier sur `http://127.0.0.1:<port>/` (pas `localhost`, Spotify le refuse) et déclare cette adresse comme Redirect URI.
