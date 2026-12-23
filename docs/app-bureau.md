# App de bureau

Octave affiche son [interface](interface-web.md) dans une fenêtre Electron. La fenêtre lance le serveur local et le moteur dans le dossier du projet.

## Installer

`scripts/install.sh` installe la fenêtre avec le reste ([Démarrage](../README.fr.md#démarrage)), et `octave update` la refait quand `desktop/` change. Ensuite, depuis le dossier de travail :

```bash
octave --gui
```

`octave --gui` vérifie la disponibilité de la fenêtre, prépare la page puis lance `desktop/start.mjs`. Sans Electron ou sans affichage graphique sous Linux, la commande s’arrête et indique comment continuer. Une installation avec `--sans-bureau` conserve le terminal seul. Pour réactiver la fenêtre, relancez `scripts/install.sh` sans cette option.

Dans le bilan de `octave doctor`, la ligne « Fenêtre de bureau (Electron) » dit si les dépendances de `desktop/` ont leurs versions épinglées et le binaire d’Electron. Quand elles sont prêtes, sous macOS, la ligne « App Octave (nom et icône dans le Dock) » dit si l’app empaquetée est à jour. Avec `--sans-bureau`, seule la première paraît, « Sauté ».

L’app est un paquet à part, `desktop/`, avec son propre `package.json` et son lockfile : `npm ci` et `npm run check` à la racine ne téléchargent pas Electron. `npm --prefix desktop ci` pose le paquet `electron` sans son binaire ; Electron le télécharge à son premier `require`, ou par `node desktop/node_modules/electron/install.js`, que l’installation lance aussitôt. `desktop/state.mjs` dit, sans charger Electron, si le binaire est là, si les dépendances ont les versions épinglées et si l’app empaquetée est à jour.

À la main, depuis le dépôt :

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
node desktop/node_modules/electron/install.js
```

```bash
npm run gui:build
```

La dernière commande construit la page dans `gui/dist`. Le lanceur refuse de démarrer sans elle. Reconstruisez-la après une mise à jour de `gui/`.

## Lancer

Depuis la racine du dépôt, `npm run gui` reconstruit la page et ouvre directement la fenêtre Electron. Si Electron manque, installez-le comme indiqué ci-dessus.

```bash
npm run gui
npm run gui -- --cwd /chemin/vers/projet --resume
```

Depuis le dossier de travail, avec le Node 24 qui fait tourner Octave :

```bash
node <dépôt>/desktop/start.mjs
```

Le point d’entrée et `npm run gui --` acceptent les mêmes options.

| Option | Effet |
| --- | --- |
| `--cwd dossier` | Dossier de travail de la première session. Par défaut, le dossier courant, sauf la racine `/` (app ouverte par le Finder) : la page [demande alors un dossier](#ouvrir-sans-projet). |
| `--port N`, `--resume [id]`, `--compaction on\|off`, `--subagents on\|off`, `--max-depth 1\|2`, `--model fournisseur/modèle`, `--effort niveau` | Transmises au lanceur, comme avec `npm run gui --`. |

Exemple : `node ~/octave/desktop/start.mjs --resume --model openai/gpt-4.1`.

`npm --prefix <dépôt>/desktop start -- [options]` reconstruit d’abord la page, puis ouvre la fenêtre sur le dossier d’où `npm` a été lancé.

La fenêtre s’ouvre une fois le moteur prêt. Le terminal garde les messages du lanceur et du moteur, et les erreurs `[erreur] …`. Le lien à clé n’y est jamais affiché : la fenêtre masque la clé dans ses erreurs et dans les avertissements d’Electron.

### Ouvrir sans projet

Ouverte depuis le Finder ou le Dock, l’app démarre à la racine `/`, sans projet ni terminal. La fenêtre passe alors `--choose-folder` au lanceur :

- un moteur d’attente démarre dans un dossier vide et privé des réglages (`sans-dossier`, dans `~/.harness` ou `HARNESS_AUTH_DIR`). La bienvenue, la connexion et les réglages marchent avant le choix d’un projet ;
- la page demande un dossier : fenêtre du système, chemin saisi ou dossier récent. Ni le dossier d’attente ni sa session n’apparaissent dans les listes ;
- la première session démarre ensuite un moteur dans le dossier choisi. Le moteur d’attente s’arrête avec l’app. Son journal, sans message, reste dans `sans-dossier/.harness-state/sessions`.

macOS ne donne à cette app que le `PATH` du système. La fenêtre lit donc le dépôt et le Node que `scripts/install.sh` a écrits dans `~/.local/bin/octave`, sans lancer cette commande. Une commande installée ailleurs avec `OCTAVE_BIN_DIR` n’est pas trouvée. Elle ajoute au `PATH` du lanceur le dossier de ce Node, `~/.local/bin`, `/opt/homebrew/bin` et `/usr/local/bin`. Les commandes Bash de l’agent en héritent. Les autres dossiers ajoutés par votre shell n’y sont pas.

Faute de terminal, une boîte du système affiche la raison quand l’app ne peut pas démarrer, que sa page ne se charge pas ou que le lanceur s’arrête en échec, même tué par un signal.

`--resume` ne s’applique pas sans projet : choisissez le dossier, puis ouvrez la session depuis la barre latérale.

### Node et dépôt

Le lanceur et ses moteurs tournent sur le vrai Node, jamais sur le binaire d’Electron. Le processus principal d’Electron n’importe aucun code du dépôt : il lance `<node> <dépôt>/gui/server/launch.ts [options]` dans le dossier de travail.

| Variable | Rôle | Sans elle |
| --- | --- | --- |
| `OCTAVE_NODE` | Node qui lance le lanceur. | `start.mjs` donne le Node qui l’exécute ; ouverte depuis le Finder, la fenêtre prend celui de la commande `octave` installée ; sinon `node` du `PATH`. |
| `OCTAVE_HOME` | Dépôt d’Octave. | `start.mjs` donne son propre dépôt ; lancée autrement, la fenêtre remonte depuis l’app jusqu’au dossier qui contient `desktop/` et `gui/server/launch.ts`, puis, ouverte depuis le Finder, essaie le dépôt de la commande `octave` installée. |
| `OCTAVE_ENV_FILE` | Fichier des clés que le lanceur donne à ses moteurs. | `start.mjs` donne `<dépôt>/.env.local`, jamais celui du projet ouvert. Le lanceur seul lit le `.env.local` de son dossier si la variable est absente. |

La commande `octave` exporte ces trois variables. `start.mjs` résout leurs chemins relatifs depuis le dossier où on le lance, car le lanceur tourne dans le dossier de travail ; un nom nu comme `node` reste cherché dans le `PATH`. La fenêtre transmet tout l’environnement au lanceur sans le modifier, sauf ouverte depuis le Finder. `start.mjs` pose aussi `OCTAVE_DESKTOP_ENTRY`, que la fenêtre retire aussitôt : c’est ainsi qu’elle sait qu’un terminal l’a ouverte. `start.mjs` retire `ELECTRON_RUN_AS_NODE`, qu’un hôte bâti sur Electron peut laisser dans l’environnement et qui ferait tourner l’app comme un simple Node.

### Communication entre la fenêtre et le lanceur

Electron ouvre un canal privé (IPC) avec le lanceur. Quand le moteur est prêt, le lanceur transmet le lien à usage unique sur ce canal. La fenêtre refuse les liens sans port explicite ou hors de `http://127.0.0.1`. Le lanceur exige ce canal au démarrage et arrête ses moteurs si la fenêtre disparaît.

## Empaqueter

En développement, le Dock et la barre des menus de macOS affichent « Electron ». Pour y lire « Octave », construisez l’app localement :

```bash
npm --prefix desktop run package
```

La commande (`desktop/package.mjs`) écrit `desktop/out/Octave-darwin-<arch>/Octave.app` avec `@electron/packager`, sans signature de développeur, sans image disque et sans mise à jour automatique. `start.mjs` ouvre cette app tant qu’elle est à jour : mêmes `main.mjs`, `rules.mjs` et icône, même version d’Electron. Sinon il prévient et ouvre l’Electron de développement. Reconstruisez l’app après chaque mise à jour de `desktop/`. L’empaquetage reprend Electron dans le cache où son binaire a été téléchargé, avec les sommes de contrôle du paquet installé : il ne télécharge rien. L’installation et `octave update` refont l’app quand elle manque ou qu’elle est périmée.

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
- la navigation (`will-navigate`, redirections) reste dans l’origine du lanceur, où la page change de moteur en naviguant. Un cadre ne charge que cette origine ou un cadre vide (`about:blank`, `srcdoc`) : les widgets restent dans leur cadre ;
- un lien `target=_blank` (liens du fil, page de connexion ChatGPT) s’ouvre dans le navigateur du système s’il est en `http` ou `https`, sans identifiants dans l’adresse. La fenêtre refuse tous les autres et n’ouvre jamais de seconde fenêtre ;
- les permissions sont refusées, sauf l’écriture dans le presse-papiers par le cadre principal de la page (boutons Copier). Les périphériques et les téléchargements sont refusés.

Les règles sont des fonctions pures, `desktop/rules.mjs`, testées par `tests/app-bureau.test.ts` dans `npm run check`.

## Durée de vie

- Fermer la fenêtre, **Cmd+Q**, **Ctrl+C** dans le terminal, ou un signal (SIGINT, SIGTERM, SIGHUP) au processus de `start.mjs` : la fenêtre envoie SIGTERM au lanceur, qui arrête ses moteurs et leurs kernels Python. L’app attend sa sortie, puis quitte avec son code.
- `start.mjs` lance l’app dans son propre groupe de processus : Ctrl+C n’atteint que lui, et il relaie le signal à l’app. Electron traite le premier signal comme Cmd+Q ; le suivant tue l’app.
- Un Cmd+Q pendant un arrêt commencé depuis plus d’une seconde et demie (fenêtre fermée, premier Cmd+Q, signal ou échec) quitte sans attendre un lanceur qui tarde (`[erreur] Le lanceur ne s’est pas encore arrêté…`). Le lanceur arrête alors ses moteurs à la fermeture du canal IPC, comme quand l’app meurt d’un second signal.
- Si le lanceur s’arrête ou échoue, la fenêtre se ferme. L’erreur reste dans le terminal qui a lancé l’app ; sans terminal, une boîte du système la montre. Un lanceur tué par un signal que la fenêtre n’a pas envoyé fait quitter l’app en échec (`[erreur] Lanceur arrêté par …`).
- Si la page du lanceur ne se charge pas, la fenêtre arrête le lanceur et quitte en échec : `[erreur] Page du lanceur injoignable (ERR_…)`.
- Une app tuée sans prévenir ferme le canal IPC du lanceur, qui arrête ses moteurs.
- Deux dossiers ouverts en même temps donnent deux apps, chacune avec son lanceur.

## Tests

`tests/app-bureau.test.ts` vérifie le canal machine du lanceur et les règles de la fenêtre, sans Electron. Les tests de `desktop/` vérifient l’icône (jeu `.icns` complet, app empaquetée qui le porte) et lancent la vraie app contre le vrai lanceur et un vrai moteur, sans message au modèle :

```bash
npm --prefix desktop test
```

Il reconstruit la page, puis vérifie qu’une app ouverte comme depuis le Finder, empaquetée hors du dépôt sous macOS, demande un dossier et y lance la première session. Il vérifie que la fenêtre charge le fil et qu’un lien `target=_blank` n’ouvre aucune fenêtre (le navigateur du système est simulé). Une autre origine est un vrai serveur local : la navigation, une redirection et un cadre vers elle n’y envoient aucune requête. Il vérifie aussi que le presse-papiers et les permissions suivent leurs règles, et que la fermeture, Cmd+Q, Ctrl+C, un signal ou une app tuée arrêtent le lanceur et les processus du moteur (PID vérifiés). Il vérifie enfin les arrêts en échec : lanceur tué, page qui ne se charge pas (port refusé par Chromium, clé absente du terminal), lien refusé, et second Cmd+Q face à un lanceur figé. Le moteur lit le fichier de clés d’`OCTAVE_ENV_FILE`, et l’app empaquetée se construit réseau coupé. Le presse-papiers du système est rendu tel qu’il était. Playwright vient des dépendances de la racine. Comme les autres suites, lancez-le seul sur la machine.

Les essais tournent fenêtre cachée : `OCTAVE_DESKTOP_HIDDEN=1`, réservée aux essais, crée la fenêtre sans jamais l’afficher ni l’activer, et garde l’app hors du Dock sous macOS. Rien ne s’ouvre sur l’écran de qui travaille pendant les essais. La page tourne comme dans une fenêtre affichée (`backgroundThrottling` coupé : minuteries non ralenties, visibilité `visible`) et elle est dessinée : `webContents.capturePage()` la capture. L’essai vérifie que la fenêtre reste cachée, inactive et hors du Dock jusqu’à sa fermeture. Un autre relève l’app auprès de LaunchServices dès son lancement : elle ne passe jamais au premier plan. Sous macOS, son icône paraît quand même un instant dans le Dock (moins de 0,2 s) : le binaire d’Electron s’y déclare avant que `main.mjs` ne tourne, et seule une clé `LSUIElement` de son `Info.plist` l’éviterait. Un seul essai montre la vraie fenêtre, pour regarder l’icône dans le Dock. Il est ignoré par `npm --prefix desktop test` et se lance à la main :

```bash
npm --prefix desktop run essai:visible
```

## Limites de la v1

- Ouverte depuis le Finder ou le Dock, l’app n’a pas tout le `PATH` du terminal : un outil installé ailleurs que dans les [dossiers ajoutés](#ouvrir-sans-projet) reste introuvable pour l’agent.
- Pas de signature de développeur ni de notarisation : l’app ne se distribue pas, elle se construit sur la machine qui l’utilise. Déplacée hors du dépôt, elle le retrouve par la commande `octave` installée dans `~/.local/bin` ; sans elle, il lui faut `OCTAVE_HOME`. Recopiez l’app après chaque mise à jour de `desktop/`.
- Une fenêtre par lanceur.
- `octave --gui` lancé depuis la racine `/` sans `--cwd` s’ouvre aussi sans projet : la page demande un dossier. Le `PATH` et les erreurs restent ceux du terminal.
- L’installation et `octave update` ne regardent que les versions épinglées de `desktop/`, son binaire d’Electron, et le code et la version d’Electron copiés dans l’app. Un verrou changé seul ne refait pas `npm --prefix desktop ci`, et un `package.mjs` ou un `icon/octave.icns` changé seul ne refait pas l’app : lancez alors `npm --prefix desktop run package`.
- `start.mjs` tué sans prévenir (SIGKILL) laisse la fenêtre ouverte, dans son propre groupe de processus : la fermer arrête le lanceur et ses moteurs.
