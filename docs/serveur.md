# Octave sur un serveur

Octave peut travailler sur un serveur Linux depuis la même app que vos sessions locales. Le moteur, Python et les outils tournent **sur la machine indiquée sous le chat**. Le Mac ne fait pas tourner le travail à distance : vous pouvez le déconnecter et retrouver le tour en cours ou son résultat. Une action qui attend votre réponse reste en attente.

Sur **Windows natif**, utilisez le client OpenSSH de Windows. L’app peut piloter une session sur un serveur Linux sans la déplacer. Les transferts de projets et de sessions nécessitent pour l’instant un client macOS ou Linux : les protections des fichiers et la réconciliation reposent sur les règles POSIX. Octave refuse le déplacement côté Windows avant de fermer la session.

## Depuis l’app

1. Dans **Settings → Servers**, indiquez un alias SSH ou `utilisateur@adresse`, puis **Check server**. Le contrôle ne lance pas d’installation. Il faut un accès SSH déjà utilisable sans question : identité du serveur connue, clé disponible, agent de clés déverrouillé si nécessaire. Préférez un compte dédié non root. N’entrez pas de clé SSH dans Octave.
2. Suivez les étapes proposées. Octave peut installer les outils manquants dans le compte (Git sur les distributions compatibles, Node.js et uv), puis Octave sans interface graphique depuis GitHub, sans `sudo`. Chaque opération demande confirmation. Si l’accès, les paquets système ou les droits manquent, demandez à l’administrateur. Le guide en ligne de commande reste disponible ci-dessous. Pour le pilotage et le retour, utilisez une version compatible des deux côtés (protocole 3) ; mettez à jour puis redémarrez le service si nécessaire.
3. Activez **Enable automatic connections** sur les serveurs à piloter. L’app peut désormais s’y connecter par SSH et y démarrer le service pour afficher vos sessions. Un serveur vérifié mais non activé reste manuel. Désactiver la connexion ou retirer le serveur de l’app ne supprime pas les projets et n’arrête pas le travail là-bas.
4. **Connect provider on …** ouvre les réglages de la machine nommée. Les comptes sont indépendants : l’app ne recopie pas la connexion locale. Une clé que vous saisissez dans les réglages distants va à ce compte distant. Vérifiez la machine avant de la saisir. **Local settings** revient aux réglages de cet ordinateur.
5. **Check** actualise le service, les ressources, les sessions ouvertes, les noyaux d’agents et les événements récents filtrés, sans afficher les messages du journal. Le démarrage au boot (systemd utilisateur), la mise à jour et le redémarrage sont des actions distinctes, à confirmer. La reconnexion automatique de l’app n’active pas le démarrage au boot. Un redémarrage peut rouvrir des sessions et occasionner des appels payants.

**New session** propose d’abord **Local**. Pour travailler sur un serveur, choisissez-le puis donnez un chemin sur cette machine. Les fichiers joints y sont envoyés. Dans la barre latérale, **All**, **Local** et les noms des serveurs ne font que filtrer la liste. Un filtre ne déplace pas le fil, ne modifie pas l’emplacement d’une nouvelle session et n’arrête rien. Ouvrez, interrompez ou reprenez une session comme ici ; **Files** lit le projet sur la machine du chat. **Delete** demande confirmation avant la mise à la corbeille, pas l’effacement du projet.

## Changer de machine

- Enregistrez vos éditions et attendez la fin du tour, ou interrompez-le. Dans le menu sous le chat, choisissez **Continue on …** ou **Bring back to Local**. Octave ferme la session source ; les commandes d’arrière-plan s’arrêtent. Une machine en mode manuel peut être activée à ce stade pour rouvrir le chat dans l’app.
- Lisez la revue avant d’accepter. Les fichiers non commités font partie du projet. Les fichiers laissés de côté, dont les `.env` non suivis, ne partent pas sans sélection. Certains emplacements privés sont exclus ou bloquent l’envoi. **Ce n’est pas un détecteur de secrets** : vérifiez aussi le code suivi, l’historique Git, les messages, les pièces jointes et les variables Python. Ne restaurez une sauvegarde que depuis une machine de confiance : Python peut exécuter du code à la reprise.
- L’app ouvre le chat à destination. La copie source reste consultable mais non relançable. Les paquets installés, processus et onglets de navigateur ne se déplacent pas. D’un serveur à un autre, les données transitent par un dossier privé de l’ordinateur qui pilote le déplacement ; aucun accès SSH n’est transmis au serveur suivant.
- Au retour sur l’ordinateur du départ, la deuxième revue compare le dossier de travail d’origine, son état au départ et les fichiers reçus. Les modifications locales seules restent. Si les deux côtés ont modifié un même fichier différemment, annulez, choisissez un **worktree** séparé si un commit de départ le permet, ou confirmez explicitement l’écrasement des conflits, suppressions comprises. Dans les deux cas, la copie du projet sur le serveur conserve les commits et l’index Git distants. Seuls les fichiers et la session reviennent. Le worktree séparé part du commit de départ avec les fichiers reçus ; les modifications purement locales restent dans le dossier d’origine. Pour une session née ailleurs ou sans référence locale, indiquez un **nouveau dossier absolu qui n’existe pas**.
- Pendant un transfert, gardez l’ordinateur pilote connecté. La fenêtre peut être réduite : le service poursuit le déplacement et rend la revue à la réouverture. Sans fenêtre pour répondre pendant cinq minutes, la revue expire. En cas de coupure, distinguez l’échec d’ouverture du chat d’un échec de copie. Vérifiez la destination avant de recommencer. Un transfert interrompu se recommence après annulation confirmée, pas à l’octet près. Si l’état final reste incertain ou après l’arrêt brutal du service en pleine publication, ne forcez pas la reprise des deux copies et ne supprimez pas les dossiers de sauvegarde : une vérification manuelle peut être nécessaire.

## Depuis le terminal

### Avant de commencer

- **Système.** Linux avec systemd, comme Ubuntu ou Debian. Sans systemd, tout marche sauf le démarrage automatique.
- **Mémoire.** Au repos, comptez environ 65 Mo pour le service et 190 Mo par session ouverte, plus ce que lancent les agents. Une session reste ouverte jusqu’à ce que vous la fermiez, dans `/sessions` ou avec `octave service stop ID`.
- **Compte.** L’agent principal agit avec tous les droits du compte qui le lance. Donnez à Octave un compte à lui, sans `sudo`, et seulement les accès dont vos projets ont besoin.
- **Réseau.** Octave n’ouvre aucun port vers l’extérieur : le service et ses moteurs n’écoutent que sur `127.0.0.1`. Seul SSH doit être joignable.

## Installer

Depuis un compte administrateur, installez Git, [Node.js 24 ou plus récent](https://nodejs.org/en/download) avec npm, et [uv](https://docs.astral.sh/uv/getting-started/installation/). Installez-les pour tout le serveur, ou plus tard depuis le compte d’Octave. Créez ensuite ce compte :

```bash
sudo useradd --create-home --shell /bin/bash octave
```

Autorisez ses programmes à tourner sans connexion ouverte. C’est la seule autre commande qui demande `sudo` :

```bash
sudo loginctl enable-linger octave
```

Ajoutez votre clé SSH publique à `~octave/.ssh/authorized_keys`, puis connectez-vous avec ce compte :

```bash
ssh octave@mon-serveur
```

Installez Octave sans la fenêtre de bureau, ni Chromium, ni la micro-VM des sous-agents :

```bash
git clone https://github.com/DabiK/octave.git
```

```bash
octave/scripts/install.sh --skip-desktop --skip-chromium --skip-gondolin
```

Si le script signale que `~/.local/bin` manque au PATH, ajoutez la ligne qu’il donne. Relancez-le sans `--skip-chromium` ou `--skip-gondolin` si vos agents ont besoin d’un navigateur ou d’une [micro-VM](sandbox.md).

## Démarrer avec le serveur

```bash
octave service enable
```

La commande pose une unité systemd dans `~/.config/systemd/user/octave.service` et lance le service. Elle ne demande aucun droit particulier. S’il manque celui de tourner sans connexion, elle ne change rien et donne la commande à lancer.

Au redémarrage du serveur :

- **Sessions.** Celles qui étaient ouvertes se rouvrent avec leur conversation et leurs variables Python, même après une coupure de courant. Celles que vous aviez fermées restent fermées.
- **Tour en cours.** Il est interrompu et signalé, jamais rejoué. Relancez-le par un message.
- **Bots.** Vos [bots](bots.md) reviennent aussi, avec leurs réveils et leurs hooks. `octave bot create NOM` en crée un, `octave bot` montre ce qu’ils font : [gérer ses bots au terminal](bots.md#depuis-le-terminal). Une session lancée par un bot et que vous n’avez jamais ouverte ne se rouvre pas : le bot apprend qu’elle a été coupée, et décide.
- **Réveils programmés.** Les [échéances](evenements.md) d’une session rouverte reprennent, et celles qui sont passées entre-temps se déclenchent. L’agent appelle alors le modèle sans vous attendre.
- **Commandes en arrière-plan.** Ce qu’un agent avait lancé, un serveur de développement par exemple, ne repart pas.

`octave service` dit si le démarrage automatique est en place et ce qui lui manque. `octave service disable` le retire, sans arrêter le service en cours.

## Se connecter au modèle

Lancez `octave` depuis un projet, puis `/login`. L’adresse s’ouvre sur votre propre appareil. [Détails](tui.md#travailler-sur-un-serveur).

Pour une clé API, collez-la dans la boîte de `/login`, ou écrivez-la dans le fichier `.env.local` du dossier d’Octave (`~/octave/.env.local`). Une clé exportée dans votre shell ne suffit pas : Octave ne l’enregistre pas, et une session rouverte au démarrage ne l’aurait plus.

## Au quotidien

```bash
ssh octave@mon-serveur
```

```bash
cd mon-projet && octave
```

`octave` retrouve la session encore ouverte de ce dossier. **Ctrl+D** quitte l’écran et la laisse travailler, comme une connexion qui tombe. `/sessions` montre toutes les autres, `/new` en crée une.

Pour y poursuivre une session commencée sur votre ordinateur, ouvrez le menu **Local** de l’app ou lancez [`octave move`](guide.md#déplacer-une-session-sur-un-serveur), depuis cet ordinateur.

## Mettre à jour

Quand aucune session ne travaille :

```bash
octave update
```

```bash
octave service restart
```

`restart` sauvegarde les sessions, relance le service avec le nouveau code et les rouvre. Après un changement de Node.js ou un déplacement du dossier d’Octave, relancez d’abord `scripts/install.sh`, puis `octave service restart` : l’unité systemd suit. Une session rouverte garde le PATH de la connexion qui l’a ouverte. Si ses commandes ne trouvent plus Node.js, fermez-la dans `/sessions`, puis ouvrez-la de nouveau.

## Si quelque chose ne va pas

| Ce que vous voyez | Quoi faire |
| --- | --- |
| « This account is not allowed to keep programs running… » | Lancez la commande `sudo` donnée depuis un compte administrateur, puis de nouveau `octave service enable`. |
| « The service running now was started another way… » | Le service tournait déjà avant `enable`. Lancez `octave service restart` une fois. |
| « Start at boot: on, as set up before Octave or Node.js changed » | Lancez `octave service enable`, sans attendre le prochain redémarrage. |
| « Start at boot: on, for another copy of Octave » | Une autre copie d’Octave démarre avec le serveur. Pour que ce soit celle-ci, lancez `octave service enable`. |
| Rien ne tourne après un redémarrage | Lisez `systemctl --user status octave` et `~/.harness/service/service.log`. |
| Une session n’est pas revenue | `/sessions` la montre toujours : ouvrez-la, l’erreur éventuelle s’affiche. `service.log` dit si Octave l’a laissée fermée ou si son moteur s’est arrêté. Elle ne sera pas réessayée au démarrage suivant. |

`~/.harness/service/open-sessions.json` retient les sessions à rouvrir : leur dossier, le PATH, la langue et les réglages `OCTAVE_…` et `HARNESS_…` de la fenêtre qui les a ouvertes. Ce fichier est privé et ne garde aucune variable dont le nom annonce une clé, un jeton ou un mot de passe.
