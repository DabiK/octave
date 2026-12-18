# App de bureau

L’app de bureau ouvre l’[interface web](interface-web.md) dans une fenêtre « Octave » au lieu d’un onglet du navigateur. La page, le lanceur et le moteur ne changent pas : Electron ne fait que la fenêtre.

## Installer

L’app est un paquet à part, `desktop/`, avec son propre `package.json` et son lockfile : `npm ci` et `npm run check` à la racine ne téléchargent pas Electron.

```bash
npm ci
```

```bash
npm run setup:python
```

```bash
npm --prefix desktop ci
```

```bash
npm run gui:build
```

La dernière commande construit la page dans `gui/dist`. Le lanceur refuse de démarrer sans elle. Reconstruisez-la après une mise à jour de `gui/`.

## Lancer

Depuis le dossier de travail, avec le Node 24 qui fait tourner Octave :

```bash
node <dépôt>/desktop/start.mjs
```

Le point d’entrée accepte les options de `npm run gui --`, et `--cwd dossier` pour travailler ailleurs que dans le dossier courant :

| Option | Effet |
| --- | --- |
| `--cwd dossier` | Dossier de travail de la première session. Par défaut, le dossier courant. |
| `--port N`, `--resume [id]`, `--compaction on\|off`, `--subagents on\|off`, `--max-depth 1\|2`, `--model fournisseur/modèle`, `--effort niveau` | Transmises au lanceur, comme avec `npm run gui --`. |

Exemple : `node ~/octave/desktop/start.mjs --resume --model openai/gpt-4.1`. `--no-open` et `--link-json` sont réservées à la fenêtre, qui les passe toujours au lanceur.

`npm --prefix <dépôt>/desktop start -- [options]` reconstruit d’abord la page, puis ouvre la fenêtre sur le dossier d’où `npm` a été lancé.

La fenêtre s’ouvre une fois le moteur prêt. Le terminal garde les messages du lanceur et du moteur, et les erreurs `[erreur] …`. Le lien à clé n’y est jamais affiché.

### Node et dépôt

Le lanceur et ses moteurs tournent sur le vrai Node, jamais sur le binaire d’Electron. Le processus principal d’Electron n’importe aucun code du dépôt : il lance `<node> <dépôt>/gui/server/launch.ts --no-open --link-json [options]` dans le dossier de travail.

| Variable | Rôle | Sans elle |
| --- | --- | --- |
| `OCTAVE_NODE` | Node qui lance le lanceur. | `start.mjs` donne le Node qui l’exécute ; lancée autrement, la fenêtre prend `node` du `PATH`. |
| `OCTAVE_HOME` | Dépôt d’Octave. | `start.mjs` donne son propre dépôt ; lancée autrement, la fenêtre remonte depuis l’app jusqu’au dossier qui contient `desktop/` et `gui/server/launch.ts`. |

La commande `octave` exporte ces deux variables, et `OCTAVE_ENV_FILE`. La fenêtre transmet tout l’environnement au lanceur sans le lire.

### Canal machine du lanceur

Avec `--link-json`, le lanceur écrit chaque lien sur une ligne JSON de sa sortie standard, `{"link": "http://127.0.0.1:port/…#cle=…"}`, et rien d’autre. Les lignes pour la personne passent par sa sortie d’erreur. Il s’arrête avec ses moteurs quand son entrée standard se ferme : la fenêtre la garde ouverte tant qu’elle vit, même si elle est tuée sans prévenir.

## Empaqueter

En développement, le Dock et la barre des menus de macOS affichent « Electron ». Pour y lire « Octave », construisez l’app localement :

```bash
npm --prefix desktop run package
```

La commande (`desktop/package.mjs`) écrit `desktop/out/Octave-darwin-<arch>/Octave.app` avec `@electron/packager`, sans signature de développeur, sans image disque et sans mise à jour automatique. `start.mjs` ouvre cette app tant qu’elle est à jour : mêmes `main.mjs`, `rules.mjs` et icône, même version d’Electron. Sinon il prévient et ouvre l’Electron de développement. Reconstruisez l’app après chaque mise à jour de `desktop/`.

### Icône

L’icône est le symbole d’Octave, sans le mot, centré sur un carré clair aux coins arrondis, dans la grille des icônes macOS : 1024 px, dont un carré utile de 824 px. Elle vient de `assets/octave-logo.png`, recadré sur le symbole. Pour la refaire après un changement du logo (macOS, après `npm run setup:browser`) :

```bash
npm --prefix desktop run icon
```

Le script `desktop/icon/make-icon.mjs` dessine `desktop/icon/octave.png` avec le Chromium du dépôt, puis écrit `desktop/icon/octave.icns` avec `sips` et `iconutil`. L’app empaquetée porte le `.icns`. En développement, la fenêtre pose le PNG dans le Dock. Sous Linux et Windows, le PNG sert d’icône de fenêtre.

## Sécurité de la fenêtre

La page affiche des widgets écrits par l’agent. La fenêtre reste donc verrouillée :

- `sandbox` et `contextIsolation` actifs, ni `nodeIntegration`, ni preload, ni `<webview>` ;
- l’origine reste `http://127.0.0.1:port` : les contrôles Host, Origin et jeton du serveur local ne changent pas ;
- la navigation (`will-navigate`, redirections, cadres) reste dans l’origine du lanceur, où la page change de moteur en naviguant. Les widgets restent dans leur cadre ;
- un lien `target=_blank` (liens du fil, page de connexion ChatGPT) s’ouvre dans le navigateur du système s’il est en `http` ou `https`, sans identifiants dans l’adresse. La fenêtre refuse tous les autres et n’ouvre jamais de seconde fenêtre ;
- les permissions sont refusées, sauf l’écriture dans le presse-papiers par le cadre principal de la page (boutons Copier). Les périphériques et les téléchargements sont refusés.

Les règles sont des fonctions pures, `desktop/rules.mjs`, testées par `tests/app-bureau.test.ts` dans `npm run check`.

## Durée de vie

- Fermer la fenêtre, **Cmd+Q**, **Ctrl+C** dans le terminal, ou un signal au processus de `start.mjs` : la fenêtre envoie SIGTERM au lanceur, qui arrête ses moteurs et leurs kernels Python. L’app attend sa sortie, puis quitte avec son code.
- Si le lanceur s’arrête ou échoue, la fenêtre se ferme. L’erreur reste dans le terminal qui a lancé l’app.
- Une app tuée sans prévenir ferme l’entrée standard du lanceur, qui arrête ses moteurs.
- Deux dossiers ouverts en même temps donnent deux apps, chacune avec son lanceur.

## Tests

`tests/app-bureau.test.ts` vérifie le canal machine du lanceur et les règles de la fenêtre, sans Electron. Les tests de `desktop/` vérifient l’icône (jeu `.icns` complet, app empaquetée qui le porte) et lancent la vraie app contre le vrai lanceur et un vrai moteur, sans message au modèle :

```bash
npm --prefix desktop test
```

Il reconstruit la page, puis vérifie que la fenêtre charge le fil et qu’un lien `target=_blank` n’ouvre aucune fenêtre (le navigateur du système est simulé). Il vérifie aussi que la navigation vers une autre origine est bloquée, que le presse-papiers et les permissions suivent leurs règles, et que la fermeture, Cmd+Q, un signal ou une app tuée arrêtent le lanceur et les processus du moteur (PID vérifiés). Comme les autres suites, lancez-le seul sur la machine.

## Limites de la v1

- Pas de lancement depuis le Dock ou le Finder sans projet : l’app attend un dossier de travail et un terminal, et une app ouverte par le Finder n’a pas le `PATH` du terminal.
- Pas de signature de développeur ni de notarisation : l’app ne se distribue pas, elle se construit sur la machine qui l’utilise. Déplacée hors du dépôt, elle a besoin d’`OCTAVE_HOME`.
- Une fenêtre par lanceur.
