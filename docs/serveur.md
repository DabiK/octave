# Octave sur un serveur

Octave tourne sur un serveur Linux sans écran : tout se fait depuis le terminal, par SSH. Vos sessions continuent quand vous fermez la connexion, et reviennent d’elles-mêmes quand le serveur redémarre.

L’app vous guide aussi pas à pas : dans **Settings → Servers**, elle lit l’état du serveur, dit ce qui manque et ouvre chaque commande dans votre terminal.

## Avant de commencer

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
