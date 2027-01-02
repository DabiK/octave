# App de bureau

Octave affiche son [interface](interface-web.md) dans une fenêtre Electron. Les sessions tournent dans un [service d’arrière-plan](#service-darrière-plan) : fermer la fenêtre ne les arrête pas.

## Installer

[La commande d’installation](installation.md#version-téléchargée) apporte la fenêtre déjà construite. Depuis les sources, sous Windows, [le script PowerShell](installation.md#windows-natif-depuis-les-sources) installe `desktop/out/Octave-win32-x64/Octave.exe` et crée un raccourci dans le menu Démarrer. Sous macOS et Linux, `scripts/install.sh` installe la fenêtre avec le reste ([Démarrage](../README.fr.md#démarrage)), et `octave update` la refait quand `desktop/` change. Ensuite, depuis le dossier de travail :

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
| `--port N`, `--resume [id]`, `--resume id --here`, `--compaction on\|off`, `--subagents on\|off`, `--max-depth 1\|2`, `--model fournisseur/modèle`, `--effort niveau` | Transmises au lanceur, comme avec `npm run gui --`. |

Exemple : `node ~/octave/desktop/start.mjs --resume --model openai/gpt-4.1`.

`npm --prefix <dépôt>/desktop start -- [options]` reconstruit d’abord la page, puis ouvre la fenêtre sur le dossier d’où `npm` a été lancé.

La fenêtre s’ouvre une fois le moteur prêt. Tant qu’elle est ouverte, le terminal affiche les messages du lanceur, ceux des moteurs qu’elle a lancés et les erreurs `[error] …`. Le lien à clé n’y est jamais affiché : la fenêtre masque la clé dans ses erreurs et dans les avertissements d’Electron.

Sous macOS, la fenêtre n’a pas de barre de titre : la page l’occupe entière, et les boutons fermer, réduire et agrandir se posent sur la ligne du titre de la session. Le haut de la page déplace la fenêtre, hors de ses commandes. `windowFrame` (`desktop/rules.mjs`) place les boutons, Electron annonce leur zone à la page (`titlebar-area-*`) et `gui/src/window-controls.css` leur laisse la place. En plein écran, dans un navigateur, sous Linux et sous Windows, cette zone est vide et la page ne réserve rien.

### Ouvrir sans projet

Ouverte depuis le Finder ou le Dock, l’app démarre à la racine `/`, sans projet ni terminal. La fenêtre passe alors `--choose-folder` au lanceur :

- un moteur d’attente démarre dans un dossier vide et privé des réglages (`sans-dossier`, dans `~/.harness` ou `HARNESS_AUTH_DIR`). La bienvenue, la connexion et les réglages marchent avant le choix d’un projet ;
- la page demande un dossier : fenêtre du système, chemin saisi ou dossier récent. Ni le dossier d’attente ni sa session n’apparaissent dans les listes ;
- la première session démarre ensuite un moteur dans le dossier choisi. Le moteur d’attente reste dans le service et sert à la prochaine ouverture sans projet. Son journal, sans message, reste dans `sans-dossier/.harness-state/sessions`.

macOS ne donne à cette app que le `PATH` du système. La fenêtre lit donc le dépôt et le Node que `scripts/install.sh` a écrits dans `~/.local/bin/octave`, sans lancer cette commande. Une commande installée ailleurs avec `OCTAVE_BIN_DIR` n’est pas trouvée. Elle ajoute au `PATH` du lanceur le dossier de ce Node, `~/.local/bin`, `/opt/homebrew/bin` et `/usr/local/bin`. Les commandes Bash de l’agent en héritent. Les autres dossiers ajoutés par votre shell n’y sont pas.

Faute de terminal, une boîte du système affiche la raison quand l’app ne peut pas démarrer, que sa page ne se charge pas ou que le lanceur s’arrête en échec, même tué par un signal.

`--resume` ne s’applique pas sans projet : choisissez le dossier, puis ouvrez la session depuis la barre latérale.

### Node et dépôt

Le lanceur, le service et ses moteurs tournent sur le vrai Node, jamais sur le binaire d’Electron. Le processus principal d’Electron n’importe aucun code du dépôt : il lance `<node> <dépôt>/gui/server/launch.ts [options]` dans le dossier de travail.

| Variable | Rôle | Sans elle |
| --- | --- | --- |
| `OCTAVE_NODE` | Node qui lance le lanceur. | `start.mjs` donne le Node qui l’exécute ; ouverte depuis le Finder, la fenêtre prend celui de la commande `octave` installée ; sinon `node` du `PATH`. |
| `OCTAVE_HOME` | Dépôt d’Octave. | `start.mjs` donne son propre dépôt ; lancée autrement, la fenêtre remonte depuis l’app jusqu’au dossier qui contient `desktop/` et `gui/server/launch.ts`, puis, ouverte depuis le Finder, essaie le dépôt de la commande `octave` installée. |
| `OCTAVE_ENV_FILE` | Fichier des clés donné aux moteurs que cette fenêtre lance. | `<dépôt>/.env.local`, jamais celui du projet ouvert. |

La commande `octave` exporte ces trois variables. `start.mjs` résout leurs chemins relatifs depuis le dossier où on le lance, car le lanceur tourne dans le dossier de travail ; un nom nu comme `node` reste cherché dans le `PATH`. La fenêtre transmet tout l’environnement au lanceur sans le modifier, sauf ouverte depuis le Finder. `start.mjs` pose aussi `OCTAVE_DESKTOP_ENTRY`, que la fenêtre retire aussitôt : c’est ainsi qu’elle sait qu’un terminal l’a ouverte. `start.mjs` retire `ELECTRON_RUN_AS_NODE`, qu’un hôte bâti sur Electron peut laisser dans l’environnement et qui ferait tourner l’app comme un simple Node.

### Communication entre la fenêtre et le lanceur

Electron ouvre un canal privé (IPC) avec le lanceur. Quand le moteur est prêt, le lanceur transmet le lien à usage unique sur ce canal. La fenêtre refuse les liens sans port explicite ou hors de `http://127.0.0.1`. Le lanceur exige ce canal au démarrage et se termine si la fenêtre disparaît, sans toucher au service. Le même canal porte la question posée quand le service vient d’une autre version, et les demandes du menu.

## Service d’arrière-plan

Un processus détaché, un seul par personne, possède tous les moteurs et sert leur page. La fenêtre et la commande `octave` le rejoignent, ou le démarrent s’il manque : leurs [sessions sont les mêmes](tui.md#sessions). Un terminal n’a besoin ni d’Electron ni de la page construite. Quand vous fermez la fenêtre ou le terminal, le service, les sessions ouvertes, le tour en cours et les variables Python restent.

### Rouvrir

| Ouverture | Session affichée |
| --- | --- |
| Dans un dossier, sans option (`octave` ou `octave --gui`) | La dernière session ouverte de ce dossier qu’aucune autre fenêtre n’affiche, sinon une nouvelle |
| Sans projet (Finder, Dock) | La dernière session ouverte, tous dossiers confondus, sinon l’accueil |
| Avec des options (`--model`, `--effort`…) | Une nouvelle session |
| Avec `--resume id` | La session, rejointe si elle est encore ouverte, reprise sinon |

Pour une nouvelle session dans la fenêtre rouverte, utilisez **New session**.

Une session garde les clés et les réglages reçus à son lancement. Si `.env.local` ou une variable de clé a changé depuis, une session où aucun message n’a été envoyé est remplacée par une neuve (un échange dans **/btw** seul est perdu). Une session qui a déjà servi, ou une reprise, reste telle quelle et le terminal le dit : créez une session pour utiliser la nouvelle clé.

### Voir et arrêter

Dans la fenêtre, le menu **Octave** (**File** sous Linux) contient **Background Service…**, qui montre l’état, et **Stop Background Service…**, qui demande un accord avant de tout fermer. Dans un terminal :

| Commande | Effet |
| --- | --- |
| `octave service` | État : version, fenêtres et terminaux, sessions avec leur dossier et leur activité |
| `octave service stop` | Sauvegarde et ferme toutes les sessions, puis arrête le service et ferme ses fenêtres |
| `octave service stop ID` | Sauvegarde et ferme une seule session. Les premiers caractères de l’identifiant suffisent. |
| `octave service start` | Démarre le service sans fenêtre |
| `octave service restart` | Arrêt puis démarrage, par exemple après une mise à jour. Les sessions se rouvrent si le service [démarre avec la machine](#démarrer-avec-la-machine-sous-linux). |
| `octave service kill` | Dernier recours si l’arrêt ne finit jamais : tue les moteurs sans attendre leur sauvegarde |

Si un tour est en cours, `stop` et `restart` ne font rien et le disent. `--force` interrompt le tour. Une session fermée ainsi se reprend comme les autres. Après `kill`, elle repart de sa dernière sauvegarde.

Dans la fenêtre, votre accord ne vaut que pour les tours qu’elle vous a montrés. Si un autre tour commence avant votre réponse, elle redemande.

Chaque session ouverte garde un moteur et son Python en mémoire. À partir de huit sessions ouvertes en plus de la première, la page refuse d’en créer une autre et dit comment en fermer. Pour en fermer une seule, choisissez **Close session** dans son menu de la barre latérale, `/sessions` puis **Tab** dans le terminal, ou `octave service stop ID`. Ouvrir une fenêtre dans un dossier reste possible.

### Mettre à jour depuis la fenêtre

À l’ouverture, puis toutes les heures, la fenêtre compare votre copie à la dernière version publiée sur GitHub, ou à `main` pour un clone. Si une nouvelle version existe, une icône de téléchargement apparaît en bas à droite de la barre latérale, même repliée. Une fenêtre de moins de 860 pixels masque la barre et donc l’icône. Un clic vérifie de nouveau, puis demande confirmation. Si une session exécute un tour, Octave le signale et n’installe rien : recommencez quand le tour est fini. Une vérification automatique qui échoue (hors ligne, copie modifiée) ne montre rien, recommence une fois cinq minutes plus tard, puis attend l’heure suivante ; lancez-la depuis les réglages pour lire la raison.

Dans **Settings → Updates**, le numéro de version et les dix premiers caractères du commit identifient la dernière installation réussie. `scripts/install.sh` et `octave update` écrivent ces deux informations dans `.harness-state/octave-version.json` après le bilan, jamais lors d’un simple `octave doctor`. Si ce fichier manque, Octave indique la version de la copie locale et le précise.

**Check for updates** lit la dernière version publiée. Dans un clone, il récupère `main` de `github.com/DabiK/octave` sans modifier les fichiers de travail. Comme pour `octave update`, la copie doit être sur `main`, sans modification suivie, et pouvoir avancer sans fusion. Le bureau exige que `main` suive `origin/main` sur ce dépôt GitHub. Fermez les autres fenêtres et les sessions du terminal, puis choisissez **Update and restart**. Une boîte du système vous demande de confirmer le commit. Le service refuse de s’arrêter si un tour est en cours ou si une autre fenêtre est ouverte.

Une version téléchargée arrive, vérifiée, avant toute fermeture : si le réseau manque, la fenêtre reste ouverte et le dit. Le service sauvegarde ensuite et ferme les sessions. Le lanceur attend la sortie de l’app, applique le commit confirmé avec les étapes de `octave update`, puis rouvre Octave. Les sessions reviennent si le service [démarre avec la machine](#démarrer-avec-la-machine-sous-linux) ; sinon, reprenez-les dans la barre latérale. Si l’installation échoue après la fermeture, lancez `octave update` dans un terminal pour voir le diagnostic et réessayer.

### Après une mise à jour

Un service démarré avant `octave update` garde son ancien code et son ancienne page (si elle était construite à son démarrage), mais ses nouvelles sessions lancent le moteur mis à jour : redémarrez-le dès que ses sessions peuvent se fermer. `octave update` le signale sans l’arrêter. À l’ouverture, la fenêtre compare le code du service à celui du dépôt :

- sans session ni fenêtre ouverte, elle remplace le service sans rien demander ;
- sinon, elle demande : redémarrer (les sessions sont sauvegardées et fermées, puis rouvertes si le service [démarre avec la machine](#démarrer-avec-la-machine-sous-linux)), redémarrer plus tard, ou annuler. Si un tour est en cours, le choix par défaut est de redémarrer plus tard.

La même question se pose si le service vient d’un autre dépôt d’Octave. Une app empaquetée plus ancienne, qui ne sait pas la poser, garde le service en cours et l’écrit au terminal.

### Démarrer à l’ouverture de session

Sous macOS, et seulement si vous le demandez :

```bash
octave service enable
```

```bash
octave service disable
```

La première commande écrit `~/Library/LaunchAgents/local.octave.service.plist` et le charge : le service démarre aussitôt, puis à chaque ouverture de session. La seconde le retire et laisse tourner un service en cours. L’agent lance `octave service start`, qui détache le service puis se termine : launchd ne peut donc ni arrêter ni relancer vos sessions. Les erreurs de démarrage vont dans `~/.harness/service/login.log`. Après un changement de Node ou de dépôt, relancez `octave service enable`.

macOS peut demander l’accès au dossier Documents, Bureau ou Téléchargements pour `node` quand le service est lancé ainsi.

### Démarrer avec la machine sous Linux

Les mêmes commandes, `octave service enable` et `disable`, posent et retirent une unité systemd de votre compte, `~/.config/systemd/user/octave.service`. Le [guide du serveur](serveur.md) en montre l’usage. Contrairement à macOS :

- **systemd tient le service lui-même.** `octave` et la fenêtre le lancent alors par son unité, sauf avec `--port`. Il ne dépend plus de la connexion SSH ou de la session du bureau qui l’a démarré.
- **Les sessions ouvertes reviennent.** Le service note chaque ouverture et chaque fermeture dans `~/.harness/service/open-sessions.json`. À son démarrage, il rouvre celles qui restaient : après un redémarrage, une coupure de courant ou `octave service restart`. Celles que vous fermez, ou que `octave service stop` ferme, n’y sont plus.
- **Il démarre sans que vous ouvriez de session.** `enable` demande pour cela que les programmes du compte tournent sans connexion (`loginctl enable-linger`). Si le système le refuse, rien ne change et la commande à lancer s’affiche. `disable` laisse ce réglage en place.
- **L’arrêt laisse le temps de sauvegarder.** À l’arrêt de la machine, systemd prévient le service seul et lui laisse 110 secondes. Il ne le relance pas de lui-même après une panne : `octave` le fait, et les sessions reviennent, sauf si vous lancez d’abord `octave service stop`.
- **L’unité suit Octave.** Après un changement de Node, de dossier ou de version, le lancement suivant la réécrit. Celle d’une autre copie encore présente, ou d’autres réglages (`HARNESS_AUTH_DIR`), ne change que par `enable`. Mettez vos propres réglages systemd dans `systemctl --user edit octave`, qui garde un fichier à part.

`disable` laisse le fichier de l’unité, sans effet : systemd en a besoin pour arrêter proprement un service encore ouvert.

### Environnement et sécurité

- Le service démarre avec un environnement réduit (compte, langue, affichage, `HARNESS_AUTH_DIR`, `PATH` du système) : ni clé, ni variable d’un projet. Chaque fenêtre lui envoie son environnement et ses options. Ils ne servent qu’aux sessions lancées depuis cette fenêtre et sont oubliés à sa fermeture.
- Le dossier `~/.harness/service` (ou `HARNESS_AUTH_DIR/service`) est privé (0700). `service.json` (0600) contient l’adresse et le jeton du service. `service.log` (0600) contient les démarrages et les arrêts, avec des identifiants et des codes, jamais de jeton ni de texte d’une session.
- La commande et la fenêtre parlent au service par un canal local distinct de la page : `127.0.0.1`, jeton en en-tête, `Host` exact. Toute requête venue d’un navigateur (en-tête `Origin`) y est refusée.
- Sous Linux, `open-sessions.json` (0600) garde le dossier de chaque session ouverte, avec le PATH, la langue et les réglages `OCTAVE_…` et `HARNESS_…` de sa fenêtre. Une variable dont le nom annonce une clé, un jeton ou un mot de passe n’y entre pas, ni aucune autre variable du projet. Une session rouverte lit ses clés dans `/login` ou dans le `.env.local` d’Octave.
- Le service garde la page en mémoire : `octave update` peut la reconstruire sans changer celle des fenêtres ouvertes.
- Une page n’atteint que le moteur pour lequel elle a été ouverte. Si ce moteur s’arrête, elle n’en rejoint pas un autre. Le service oublie les droits remis aux pages d’une fenêtre quand elle se ferme.
- Un moteur mort n’est pas relancé tout seul : reprenez sa session depuis la barre latérale.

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

- `sandbox` et `contextIsolation` actifs, ni `nodeIntegration` ni `<webview>` ; `preload.cjs` ne propose au cadre principal que la lecture de la version, la vérification et la demande de mise à jour. Electron vérifie le cadre et son origine, sans accepter de chemin ni de commande de la page ;
- l’origine reste `http://127.0.0.1:port` : les contrôles Host, Origin et jeton du serveur local ne changent pas ;
- la navigation (`will-navigate`, redirections) reste dans l’origine du lanceur, où la page change de moteur en naviguant. Un cadre ne charge que cette origine ou un cadre vide (`about:blank`, `srcdoc`) : les widgets restent dans leur cadre ;
- un lien `target=_blank` (liens du fil, page de connexion ChatGPT) s’ouvre dans le navigateur du système s’il est en `http` ou `https`, sans identifiants dans l’adresse. La fenêtre refuse tous les autres et n’ouvre jamais de seconde fenêtre ;
- les permissions sont refusées, sauf l’écriture dans le presse-papiers (boutons Copier) et le plein écran (widgets), réservés au cadre principal de la page. Les périphériques et les téléchargements sont refusés.

Les règles sont des fonctions pures, `desktop/rules.mjs`, testées par `tests/app-bureau.test.ts` dans `npm run check`.

## Durée de vie

- Fermer la fenêtre, **Cmd+Q**, **Ctrl+C** dans le terminal, ou un signal (SIGINT, SIGTERM, SIGHUP) au processus de `start.mjs` : l’app et son lanceur quittent. Le service et ses sessions restent, et le terminal le rappelle.
- `start.mjs` lance l’app dans son propre groupe de processus : Ctrl+C n’atteint que lui, et il relaie le signal à l’app. Electron traite le premier signal comme Cmd+Q ; le suivant tue l’app. Le service est détaché du terminal : Ctrl+C ne l’atteint jamais.
- Un Cmd+Q pendant une sortie commencée depuis plus d’une seconde et demie quitte sans attendre un lanceur qui tarde (`[error] The launcher is still closing…`).
- Si le lanceur échoue, la fenêtre se ferme. L’erreur reste dans le terminal qui a lancé l’app ; sans terminal, une boîte du système la montre. Un lanceur tué fait quitter l’app en échec (`[error] Launcher stopped by …`), sans toucher aux sessions.
- Si la page ne se charge pas ou si le premier moteur refuse de démarrer, l’app quitte en échec. Le service qu’elle venait de démarrer s’arrête, sauf si une autre fenêtre l’utilise.
- Un service arrêté proprement attend que chaque moteur ait sauvegardé sa session et fermé son Python. Si un moteur est bloqué, `octave service kill` met fin à cette attente. Un service tué (`kill -9`) ferme l’entrée de ses moteurs, qui s’arrêtent alors d’eux-mêmes proprement (`--stop-with-stdin`) ; la fenêtre le dit et se ferme. Si systemd tient le service, il tue aussi les moteurs : les sessions reprennent à leur dernière sauvegarde.
- Deux fenêtres donnent deux apps et deux lanceurs, reliés au même service.
- Le service s’arrête avec la machine et, sous macOS, à la fermeture de la session du système. Sous Linux, il survit à la déconnexion si `octave service enable` l’a confié à systemd ; sinon, cela dépend du réglage `KillUserProcesses` du système.

## Tests

`tests/app-bureau.test.ts` vérifie le canal machine du lanceur, les règles et les textes de la fenêtre, sans Electron. `tests/service-arriere-plan.test.ts`, `tests/service-fenetres.test.ts`, `tests/service-commande.test.ts`, `tests/service-version.test.ts` et `tests/service-demarrage.test.ts` vérifient le service avec de vrais processus, un modèle simulé et des dossiers jetables ; `launchctl` et systemd y sont toujours simulés. Les tests de `desktop/` vérifient l’icône (jeu `.icns` complet, app empaquetée qui le porte) et lancent la vraie app contre le vrai lanceur et un vrai moteur, sans message au modèle :

```bash
npm --prefix desktop test
```

Il reconstruit la page, puis vérifie qu’une app ouverte comme depuis le Finder, empaquetée hors du dépôt sous macOS, demande un dossier et y lance la première session. Il vérifie que la fenêtre charge le fil et qu’un lien `target=_blank` n’ouvre aucune fenêtre (le navigateur du système est simulé). Une autre origine est un vrai serveur local : la navigation, une redirection et un cadre vers elle n’y envoient aucune requête. Il vérifie aussi que le presse-papiers et les permissions suivent leurs règles, et que la fermeture, Cmd+Q, Ctrl+C, un signal ou une app tuée arrêtent le lanceur sans toucher au service, dont l’arrêt demandé ne laisse rien (PID vérifiés). Il vérifie que l’app rouverte retrouve sa session, que le menu montre et arrête le service, et la question posée après une mise à jour. Les boîtes du système sont remplacées par une ligne au terminal, et `OCTAVE_DESKTOP_ANSWER` y choisit le bouton. Il vérifie enfin les arrêts en échec : lanceur tué, page qui ne se charge pas (port refusé par Chromium, clé absente du terminal), lien refusé, et second Cmd+Q face à un lanceur figé. Le moteur lit le fichier de clés d’`OCTAVE_ENV_FILE`, et l’app empaquetée se construit réseau coupé. Le presse-papiers du système est rendu tel qu’il était. Playwright vient des dépendances de la racine. Comme les autres suites, lancez-le seul sur la machine.

Sous macOS, un essai vérifie dans la vraie fenêtre que la page ne passe pas sous ses boutons, même repliée, étroite ou zoomée. `features/web/fenetre-sans-barre.feature` le vérifie dans Chromium pour une session en cours ou passée, un bot, l’accueil, les réglages, les plugins, l’introduction, le premier lancement, le bandeau de connexion et une page en échec ; la zone des boutons y est simulée.

Les essais tournent fenêtre cachée : `OCTAVE_DESKTOP_HIDDEN=1`, réservée aux essais, crée la fenêtre sans jamais l’afficher ni l’activer, et garde l’app hors du Dock sous macOS. Rien ne s’ouvre sur l’écran de qui travaille pendant les essais. La page tourne comme dans une fenêtre affichée (`backgroundThrottling` coupé : minuteries non ralenties, visibilité `visible`) et elle est dessinée : `webContents.capturePage()` la capture. L’essai vérifie que la fenêtre reste cachée, inactive et hors du Dock jusqu’à sa fermeture. Un autre relève l’app auprès de LaunchServices dès son lancement : elle ne passe jamais au premier plan. Sous macOS, son icône paraît quand même un instant dans le Dock (moins de 0,2 s) : le binaire d’Electron s’y déclare avant que `main.mjs` ne tourne, et seule une clé `LSUIElement` de son `Info.plist` l’éviterait. Un seul essai montre la vraie fenêtre, pour regarder l’icône dans le Dock. Il est ignoré par `npm --prefix desktop test` et se lance à la main :

```bash
npm --prefix desktop run essai:visible
```

`desktop/test/mise-a-jour.test.mjs` clique sur **Update and restart** dans une app installée, puis attend sa réouverture sur le même fil avec la nouvelle version. Il met vraiment à jour l’installation que désigne `OCTAVE_TEST_APP` : à réserver à une copie jetable. La CI le lance sur chaque système avant de publier.

## Limites de la v1

- Ouverte depuis le Finder ou le Dock, l’app n’a pas tout le `PATH` du terminal : un outil installé ailleurs que dans les [dossiers ajoutés](#ouvrir-sans-projet) reste introuvable pour l’agent.
- Pas de signature de développeur ni de notarisation : l’app ne se distribue pas, elle se construit sur la machine qui l’utilise. Déplacée hors du dépôt, elle le retrouve par la commande `octave` installée dans `~/.local/bin` ; sans elle, il lui faut `OCTAVE_HOME`. Recopiez l’app après chaque mise à jour de `desktop/`.
- Sous macOS, le système colore les boutons d’une fenêtre inactive selon son propre thème : si la page a le thème opposé, ils se voient à peine jusqu’à ce que la fenêtre redevienne active.
- Sous macOS, une fenêtre qui garde le [service d’une autre version ou d’un autre dépôt](#après-une-mise-à-jour) affiche la page de ce service : elle reprend la barre de titre du système. Une app plus récente que son dépôt, revenu à une version d’avant cette fenêtre, ne pose pas la question : la page passe sous les boutons et ne déplace pas la fenêtre.
- Une fenêtre par lanceur.
- Une session ouverte garde son moteur et son Python jusqu’à son arrêt demandé, même sans fenêtre.
- `octave --gui` lancé depuis la racine `/` sans `--cwd` s’ouvre aussi sans projet : la page demande un dossier. Le `PATH` et les erreurs restent ceux du terminal.
- L’installation et `octave update` ne regardent que les versions épinglées de `desktop/`, son binaire d’Electron, et le code et la version d’Electron copiés dans l’app. Un verrou changé seul ne refait pas `npm --prefix desktop ci`, et un `package.mjs` ou un `icon/octave.icns` changé seul ne refait pas l’app : lancez alors `npm --prefix desktop run package`.
- `start.mjs` tué sans prévenir (SIGKILL) laisse la fenêtre ouverte, dans son propre groupe de processus.
