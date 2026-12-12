# Spotify Sorter : design (court)

Date : 2026-12-12. Statut : approuvé par l'utilisateur.

## Intention

Les titres likés s'entassent dans "Titres likés". L'utilisateur veut les ranger dans ses playlists pendant qu'il écoute, en un tap par playlist, sans quitter l'écran.

## Objectifs

- Lancer une playlist (dont "Titres likés") depuis l'app.
- Afficher le titre en cours (pochette, titre, artiste).
- Afficher la liste des playlists modifiables, avec un état coché si le titre en cours y est déjà.
- Un tap sur une playlist ajoute ou retire le titre en cours.
- Contrôles : précédent, play/pause, suivant.
- La vue se met à jour seule quand le titre change.

## Non-objectifs

- Publication pour d'autres utilisateurs (mode développement Spotify, usage perso).
- Lecture audio dans l'app elle-même : le son reste joué par l'app Spotify, pilotée à distance.
- Création, renommage, suppression de playlists.

## Anti-objectifs

- Doublons dans une playlist après plusieurs taps.
- Un état coché faux (dit "dedans" alors que non, ou l'inverse).
- Identifiants ou tokens qui quittent le téléphone.

## Contraintes (vérifiées le 2026-12-12)

- Spotify Premium requis en mode développement, un Client ID créé par l'utilisateur sur le dashboard développeur.
- Endpoints playlists : famille `/playlists/{id}/items` (les anciens `/tracks` sont supprimés depuis février 2026).
- `GET /playlists/{id}/items` seulement pour les playlists possédées ou collaboratives : on n'affiche que celles-là.
- Pas d'endpoint "ce titre est-il dans la playlist" : l'app charge le contenu des playlists au démarrage et garde un index en mémoire (et en cache local), mis à jour à chaque ajout/retrait.
- À confirmer par un test réel en premier : les endpoints de contrôle de lecture (`/me/player/*`) fonctionnent en mode développement.

## Approches

1. **Web app installable (PWA), statique, sans serveur** : retenue. Auth PKCE côté navigateur, hébergement GitHub Pages, s'installe sur l'écran d'accueil du S22. Rien à compiler, mise à jour instantanée.
2. App Android native (Kotlin) : écartée. APK à compiler et installer à la main, aucun gain fonctionnel pour ce besoin.
3. Web app avec backend : écartée. Un serveur à héberger et des tokens stockés ailleurs que sur le téléphone, sans bénéfice.

Choix de construction (les miens, pas ceux de l'utilisateur) : HTML/CSS/JS sans framework ni étape de build, modules ES, tests de la logique avec le test runner de Node.

## Comportement

- **Connexion** : écran avec champ Client ID (saisi une fois, gardé en localStorage), puis flux Authorization Code + PKCE. Rafraîchissement automatique du token.
- **Démarrage** : charge les playlists de l'utilisateur, filtre possédées/collaboratives, charge leurs items, construit l'index `playlistId -> Set(uri)`. Barre de progression pendant le chargement. Cache local réutilisé si le `snapshot_id` de la playlist n'a pas changé.
- **Lecture** : interroge le titre en cours toutes les quelques secondes et après chaque action. Si rien ne joue, propose de lancer une playlist.
- **Lancer une playlist** : sélecteur avec "Titres likés" et les playlists ; démarre la lecture sur l'appareil actif.
- **Tap playlist** : mise à jour optimiste de la coche, appel API, retour en arrière et message si l'appel échoue. Ajout seulement si absent, retrait de toutes les occurrences.
- **Erreurs** : aucun appareil actif (message clair : ouvrir Spotify), token expiré (rafraîchir puis réessayer), 429 (attendre `Retry-After`).

## Laissé au constructeur

Détails visuels, intervalle de polling, format du cache, découpage en fichiers.
