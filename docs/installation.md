# Installation

[Présentation](../README.fr.md) · [Guide](guide.md) · [Serveur](serveur.md)

La commande de départ est dans le [README](../README.fr.md#démarrage). Cette page donne le détail.

## Version téléchargée

```sh
curl -fsSL https://github.com/DabiK/octave/releases/latest/download/install.sh | sh
```

```powershell
irm https://github.com/DabiK/octave/releases/latest/download/install.ps1 | iex
```

Le script télécharge l’archive de cette machine depuis la dernière [version publiée](https://github.com/DabiK/octave/releases/latest), compare son empreinte SHA-256 à celle de `SHA256SUMS`, puis la laisse s’installer. Une empreinte différente arrête tout avant la moindre écriture. Ni Git, ni Node, ni uv ne sont nécessaires sous macOS et Linux ; sous Windows, WinGet installe Git pour Windows s’il manque, car l’agent se sert de Git Bash. Python, Chromium et la micro-VM sont préparés sur place.

| Dossier | Contenu |
| --- | --- |
| `~/.local/share/octave-app/app` (Windows : `%LOCALAPPDATA%\Octave\app`) | Octave, ses dépendances, la page et la fenêtre déjà construites. `.venv`, `.harness-state` et `.env.local` y restent d’une version à l’autre. |
| `runtime/node-…-uv-…`, à côté de `app` | Node, npm et uv livrés avec la version. Hors de `app`, parce que Windows bloque le dossier d’un programme en marche. |
| `~/.local/bin/octave` (Windows : `app\.harness-state\bin\octave.cmd`) | La commande. Elle relit le nom du dossier de Node à chaque lancement. |

- **Options.** `… | sh -s -- --skip-chromium`, et de même `--skip-desktop`, `--skip-gondolin` et `--force`. Sous Windows, `-SkipChromium`, `-SkipDesktop`, `-NoPath` et `-NoShortcut`.
- **Autre dossier.** `OCTAVE_INSTALL_DIR` pour Octave, `OCTAVE_BIN_DIR` pour la commande (macOS et Linux). Le script refuse un dépôt Git et tout dossier qu’il n’a pas créé, et ne remplace jamais la commande d’un autre programme.
- **Micro-VM.** Sans QEMU, hors Mac Apple Silicon, elle est laissée de côté au lieu de faire échouer l’installation. Installez QEMU et relancez la commande pour l’ajouter.
- **Mise à jour.** `octave update` et **Settings → Updates** suivent les versions publiées. La nouvelle version se télécharge et se vérifie à côté, puis prend la place de l’ancienne par des renommages. Si un fichier résiste, tout revient à sa place. Relancer la commande d’installation répare une copie abîmée ou une mise à jour coupée. Un élément qui manque (Python, Chromium, micro-VM) se refait avec `octave update`, même sans nouvelle version.
- **Signature.** L’archive n’est pas signée par Apple ni Microsoft. macOS ne contrôle que les apps venues d’un navigateur, pas celles qu’une commande a posées.
- **Linux.** Seule l’architecture x64 est publiée ; sur ARM, installez [depuis les sources](../README.fr.md#installer-depuis-les-sources). Ubuntu, depuis la 23.10, refuse l’isolation des fenêtres Electron aux programmes d’un dossier personnel : l’installation affiche alors la commande `sudo` qui autorise `chrome-sandbox`. Elle reste valable après une mise à jour, sauf si Electron change de version : `octave doctor` la réaffiche alors. Le chemin d’installation ne doit alors contenir aucun espace. Sans cette autorisation, le terminal fonctionne.
- **Essayer sans publier.** `OCTAVE_RELEASE_URL=file:///dossier` remplace GitHub, pour l’installation comme pour la mise à jour.

### Publier une version

`.github/workflows/release.yml` fabrique les archives avec `scripts/build-release.ts` sur Mac (Apple Silicon et Intel), Linux et Windows x64. Sur chaque machine, il installe l’archive sans Node ni npm accessibles, ouvre la fenêtre, passe à une version suivante simulée avec le bouton **Update and restart**, puis revient à la première avec `octave update`. Les deux chemins changent aussi de Node. Il ne publie qu’à partir d’une étiquette, et seulement si les quatre essais réussissent.

```sh
npm version patch -m "chore: publier la version %s"
git push origin main --follow-tags
```

Le lancer à la main (`gh workflow run release.yml`) fabrique et essaie sans rien publier. Si le secret `GOOGLE_CLIENT_JSON` existe dans le dépôt GitHub, son contenu devient `google-client.json` dans l’archive : voir [les plugins Google](plugins-google.md).

## Windows natif, depuis les sources

Windows 11 x64, PowerShell 5.1 ou ultérieur et un disque local NTFS. Ni WSL, ni QEMU, ni VM. Utilisez un terminal **non administrateur** et votre compte habituel. Prévoyez une connexion pour installer les outils, Python, Electron et Chromium. Le script et l’app ne sont pas signés : vérifiez leur provenance. `-ExecutionPolicy Bypass` ne vaut que pour ce processus, ne modifiez pas la politique de votre machine.

1. Sans Git, ouvrez [le script PowerShell](../scripts/install.ps1), enregistrez le fichier brut seul sous `install.ps1`, lisez-le et ouvrez PowerShell dans son dossier. La commande suivante installe `main` dans `%LOCALAPPDATA%\Octave\app`. Vous pouvez ajouter `-InstallDir "C:\chemin avec espaces\Octave"` pour choisir un **nouveau** dossier de votre compte.

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
   ```

   Dans un clone Git existant, exécutez plutôt `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1` à sa racine. L’installation reste alors dans ce clone. N’en déplacez pas l’exécutable seul : Octave utilise le dépôt, son Python et son moteur Node.
2. Si un outil manque, le script lance WinGet. Acceptez les éventuelles demandes d’installation. Sans WinGet, installez [Git for Windows](https://gitforwindows.org/) avec Git Bash, [Node.js](https://nodejs.org/) 24 ou plus récent avec npm, et [uv](https://docs.astral.sh/uv/). Si Node est trop ancien, mettez-le à jour. Rouvrez le terminal et relancez le même script. Pour Git à un emplacement personnalisé, indiquez le chemin absolu de `bin\bash.exe` dans `OCTAVE_GIT_BASH`.
3. Ouvrez **Octave** dans le menu Démarrer et choisissez votre projet. Ou **rouvrez le terminal** dans le projet :

   ```powershell
   octave doctor
   octave --gui
   ```

   Le bilan doit indiquer que les composants requis sont prêts ; `Gondolin VM` est ignoré. `octave` seul ouvre le terminal. Si ce nom désigne déjà GNU Octave, appelez directement `& "$env:LOCALAPPDATA\Octave\app\.harness-state\bin\octave.cmd" doctor` (adaptez le chemin en cas d’installation personnalisée).

**Droits.** L’agent et les sous-agents locaux exécutent Python et Git Bash avec vos droits, sans isolation du système de fichiers ou du réseau. `--subagents off` reste facultatif. Une VM explicitement demandée échoue ; pour revenir volontairement au mode local, choisissez ce profil ou définissez `$env:OCTAVE_CHILD_SANDBOX = 'local'` et redémarrez le service. Pas de filtre `authorize=` en local. La reprise contrôle le propriétaire et les ACL : n’ouvrez pas le dossier privé aux autres utilisateurs. Les dossiers redirigés, jonctions, liens et fichiers à flux NTFS supplémentaires ou chiffrés peuvent empêcher la reprise ou l’édition dans l’app. Préférez un projet local hors synchronisation cloud.

**Entretien.** Fermez les fenêtres et utilisez `octave service stop` avant une réinstallation ou `octave update`, pour libérer les fichiers utilisés. L’app propose aussi **Settings → Updates**. Le script peut être relancé pour réparer l’installation, sans réinitialiser le dépôt. `-SkipDesktop` et `-SkipChromium` permettent d’omettre la fenêtre ou le navigateur ; `-NoPath` et `-NoShortcut` évitent d’ajouter le dossier de la commande au PATH utilisateur ou de créer le raccourci. `octave service enable` inscrit le démarrage à la connexion de cet utilisateur ; `disable` le retire. Dans un clone d’avant la version 0.1.0, le bouton de **Settings → Updates** ferme l’app sans la mettre à jour : lancez une fois `octave update`, après avoir supprimé `.harness-state\octave-update.lock` s’il annonce une mise à jour déjà en cours.

**Essai d’une PR.** Dans [Actions → check](https://github.com/DabiK/octave/actions/workflows/check.yml), choisissez une exécution Windows réussie et décompressez son artefact `octave-windows-x64` dans un dossier neuf. Vérifiez `source.txt` et comparez `(Get-FileHash .\install.ps1).Hash` à `install.ps1.sha256`. C’est un installateur en ligne, pas une app autonome. Lancez-le avec `-InstallDir` dans un dossier de test distinct et `-NoPath -NoShortcut` pour ne pas changer le lancement de votre installation habituelle. Une version de PR épinglée hors de `main` ne se met pas à jour par `octave update` ; repartez d’une installation `main` pour suivre les versions stables.

## Commandes

| Commande | Effet |
| --- | --- |
| `octave` | Terminal, sur la dernière session encore ouverte du dossier, sinon une nouvelle. `/sessions` [liste et ouvre](tui.md#sessions) aussi celles de l’app. Quitter les laisse travailler. |
| `octave --resume [ID]` | Reprend une session, la dernière du dossier par défaut |
| `octave --chat` | Chat dans son propre processus, sans service (comme `npm run chat`) |
| `octave --chat --chatgpt` | Chat avec les seules connexions ChatGPT, sans clé API (comme `npm run chatgpt`) |
| `octave --gui` | [Interface](interface-web.md) dans la [fenêtre Octave](app-bureau.md) ; sa première session travaille dans le dossier courant. |
| `octave move SERVEUR` | Poursuivre une session sur un serveur, [avec son code, sa conversation et ses variables](guide.md#déplacer-une-session-sur-un-serveur) |
| `octave bot` | Agents persistants, avec une mémoire : [les créer, leur parler, les arrêter](bots.md#depuis-le-terminal), ou [leur écrire depuis Telegram](bots.md#écrire-au-bot-depuis-telegram) |
| `octave service` | Sessions restées ouvertes après la fermeture de la fenêtre : [les voir, les arrêter](app-bureau.md#service-darrière-plan), ou les faire [revenir au démarrage d’un serveur](serveur.md) |
| `octave update` | Mise à jour d’Octave. Aussi dans l’app : [**Settings → Updates**](app-bureau.md#mettre-à-jour-depuis-la-fenêtre). |
| `octave doctor` | Bilan : ce qui est prêt et ce qui manque, sans rien installer |
| `octave --help` | Aide ; tout autre argument passe tel quel au moteur (`octave --chat --resume`, `octave --sessions`, `octave "demande"`) |

## Ce que fait `scripts/install.sh`

`scripts/install.sh` installe les dépendances (`npm ci`), puis écrit la commande `octave` dans `~/.local/bin` (`OCTAVE_BIN_DIR=…` pour un autre dossier). Cette commande fige le chemin de Node et celui du dépôt : elle marche depuis n’importe quel dossier, même là où Node n’est pas dans le PATH (Node installé par nvm, par exemple). Si ce dossier manque au PATH, le script donne la ligne à ajouter. Il ne remplace jamais une autre commande `octave`, comme celle de GNU Octave, ni sans `--force` celle d’une autre copie d’Octave encore présente. Relancez-le après avoir déplacé le dépôt ou changé de Node.

Le script prépare ensuite le reste. Il reconstruit toujours la page, et ne refait les autres éléments que s’ils manquent :

- le moteur de VM de Gondolin, une dépendance facultative que npm peut sauter sans erreur : le script le réinstalle alors ;
- Python (`npm run setup:python`) ;
- la page de l’interface web ;
- la [fenêtre de bureau](app-bureau.md) : Electron (`npm --prefix desktop ci`, puis son binaire), et sous macOS l’app « Octave », avec son nom et son icône dans le Dock ;
- la [micro-VM Gondolin](sandbox.md) des sous-agents (`npm run setup:gondolin`) ;
- le Chromium de Playwright, pour les vérifications web et le navigateur des agents (`npm run setup:browser`).

Sur Mac, l’installation standard essaie ensuite la VM dans un dossier temporaire et la choisit pour les sous-agents seulement après un test réussi, si le profil par défaut n’existe pas encore. L’agent principal reste local. En cas d’échec, vérifiez les droits et relancez le test dans **Settings → Subagent sandbox**. Aucun téléchargement de VM au premier démarrage. Un profil existant, `HARNESS_AUTH_DIR`, `OCTAVE_CHILD_SANDBOX`, un fichier `.env.local` ou `OCTAVE_ENV_FILE` empêchent la sélection automatique, tout comme `--skip-gondolin` et `--offline`.

Le script finit par un bilan, le même que `octave doctor` : chaque élément y est **Ready**, ou **Missing** avec la commande à lancer. L’installation échoue si un élément manque. `--skip-gondolin`, `--skip-chromium` et `--skip-desktop` laissent de côté la micro-VM, Chromium ou la fenêtre de bureau. Avec `--skip-desktop`, seule l’interface du terminal est disponible. Ces choix sont retenus pour `octave update` et `octave doctor` ; relancez l’installation sans eux pour les retirer. `--offline` n’écrit que la commande : il refuse ces options et ne change pas les choix retenus. Hors Mac Apple Silicon, installez QEMU vous-même : le bilan donne la commande (Homebrew sur Mac Intel, apt ou dnf sous Linux). Sur une plateforme que Gondolin ne prend pas en charge, la micro-VM n’est qu’un avertissement.

## Ce que fait `octave update`

`octave update` refuse, en disant quoi faire, si le dépôt n’est pas sur `main`, si des fichiers suivis sont modifiés ou si l’avance rapide est impossible. Sinon, il récupère `main` (`git pull --ff-only`), relance `npm ci` et reconstruit la page. Il refait Python si sa recette a changé ou s’il ne répond plus, la fenêtre de bureau si les versions épinglées de `desktop/` ou le code de l’app ont changé, Gondolin si un élément n’est plus prêt, et Chromium si la version de Playwright en attend un autre. Il finit par le même bilan que l’installation et suit les options de saut qu’elle a retenues. `--skip-gondolin`, `--skip-chromium` et `--skip-desktop` en ajoutent pour cette seule mise à jour. Il ne modifie aucun fichier non suivi ou ignoré qui vous appartient, comme `.env.local`. Il ne refait que `node_modules`, `desktop/node_modules`, l’app de `desktop/out`, le `.venv` (en gardant le Python invité de Gondolin) et `gui/dist`, et ne complète que les téléchargements de Gondolin, de Chromium et d’Electron. Fermez Octave avant, car ils sont refaits sous les sessions ouvertes. Les commandes `npm run …` restent disponibles depuis le dépôt.

## Chercher une opération par intention (facultatif)

Discover est facultatif et désactivé par défaut. Lancé dans un terminal, `scripts/install.sh` le propose et garde votre choix quand vous le relancez. Vous pouvez aussi démarrer Ollama en local, puis choisir **Install and enable** dans **Settings → Discover**. Octave télécharge EmbeddingGemma 300M si nécessaire (environ 622 Mo). L’index est fourni avec Octave et les requêtes sont encodées localement. **Disable** retire la fonction et sa consigne des prochaines sessions, y compris les reprises, et conserve le modèle sur disque.

Une fois l’option activée, `print(discover("afficher un formulaire HTML interactif"))` suggère jusqu’à trois opérations avec leur signature, leur aide en anglais et l’indication d’un éventuel `await`. `discover()` liste les familles. Vérifiez les propositions avec `help(obj)`. Une suggestion peut être hors sujet et ne confère aucun droit.

Dans le terminal, utilisez `scripts/install.sh --with-discovery` pour l’activer sans question, ou `npm run setup:discovery` depuis une installation existante. Pour désactiver la fonction, utilisez `npm run disable:discovery`. [Installation et mesures](discovery.md).
