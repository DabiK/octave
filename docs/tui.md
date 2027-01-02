# TUI Octave — conversation et inspection

`octave`, lancé depuis un projet, retrouve la dernière session encore ouverte de ce dossier qu’aucune autre fenêtre
n’affiche, sinon en commence une. Les sessions vivent dans le
[service d’arrière-plan](app-bureau.md#service-darrière-plan), le même que celui de l’app : elles continuent quand
l’écran se ferme, et se retrouvent [d’un côté comme de l’autre](#sessions).

Le reste de cette page vaut aussi pour le chat local, qui garde son moteur dans son propre processus et s’arrête avec
lui. `npm run chatgpt` ouvre une session ChatGPT sans clé API. La première connexion se fait avec `/login openai`. Le lancement général `npm run chat` ouvre la conversation persistante avec le Principal. Le fournisseur,
le modèle et l’effort peuvent être réglés au repos avec les commandes ci-dessous.
`octave --help` présente ces modes. Dans l’écran, **F1** ou `/help` rappelle les touches et les commandes disponibles.
Avec une demande en argument (`octave "demande"`), la réponse va sur la sortie standard et les diagnostics sur la
sortie d’erreur. Si l’entrée ou la sortie est redirigée, `octave` sans demande lit une ligne à la fois en chat local,
sans ouvrir l’écran partagé. Pour écrire à un moteur déjà ouvert, voir [`--attach`](#rejoindre-un-moteur-détaché).

Après fermeture, `npm run chat -- --resume` reprend la sauvegarde valide la plus
récente pour ce dossier. Si une sauvegarde plus récente est écartée, le fil indique
son identifiant court et la raison. Ajoutez un identifiant de session ou un préfixe
unique après `--resume` pour choisir une autre sauvegarde. Le fil s’ouvre sur le
nombre de tours repris, le bilan de la restauration Python et des extraits du
dernier message et de la dernière réponse. Le bilan cite jusqu’à 64 noms non
restaurés et indique combien sont omis. Les noms commençant par `_` ne sont jamais
sauvegardés.

Si la copie Python échoue, la reprise conserve le transcript et l’historique des
cellules et signale que les variables Python n’ont pas été restaurées. Le chat
affiche une note au premier échec de chaque série de sauvegardes. La reprise
rétablit le modèle, l’effort, `--subagents` et `--max-depth`, avec priorité à
`PI_MODEL` dans le lancement général. `npm run chatgpt -- --resume` garde le modèle OpenAI sauvegardé ou utilise Sol et ignore `PI_MODEL`. Un drapeau de délégation contradictoire est refusé avec
la valeur sauvegardée. `/model` et `/effort` mettent à jour le point de reprise
disponible, même après le dernier tour. `/new` ouvre une autre conversation et
l’ancienne sauvegarde reste disponible.

## Sessions

| Commande | Effet |
| :--- | :--- |
| `/sessions` | Liste les sessions récentes et toutes celles qui sont ouvertes, app comprise. Tapez pour filtrer, **Entrée** ouvre. |
| **Tab** dans la liste | Renomme, ferme, archive ou met à la corbeille la session choisie |
| `/new` · `/new ../site` | Nouvelle session dans ce dossier, ou dans un autre |
| `/bots` | Liste les [bots](bots.md#depuis-le-terminal), ouvre leur conversation, répond à leurs demandes |
| `octave --resume ID` | Reprend une session dès le lancement ; sans identifiant, la dernière du dossier |
| `/session` | Identifiant, modèle et dernier état de sauvegarde signalé par le moteur |
| `/exit` · **Ctrl+D** (saisie vide) | Quitte l’écran, la session continue |

La liste distingue les sessions en cours de travail (`running`), ouvertes (`open`) et fermées. Une session fermée
peut avoir un journal sans point de reprise. Dans ce cas, **Entrée** laisse la conversation courante ouverte et
indique comment inspecter le journal : `octave --session UUID` dans le dossier concerné. `octave --sessions` liste
les journaux de ce dossier, pas seulement les sessions reprenables. En cas d’échec de sauvegarde, vérifiez le dernier
tour sauvegardé dans `/session` : la reprise peut être antérieure au dernier échange. Si la première sauvegarde
échoue mais qu’un reçu de demande existe, la commande « Try recovery » permet de tenter une récupération ;
elle ne garantit pas que l’état Python ait été enregistré.

**Archive and Trash**, en bas de la liste, montre les sessions rangées et les restaure. Passer d’une session à l’autre n’interrompt rien : un tour
continue et un message commencé attend votre retour. Si vous partez avant, le terminal le rend sous « Not sent »,
ou « Not confirmed » s’il était parti sans que le moteur le confirme. Une
session créée ici où rien n’a été dit se ferme quand vous la quittez. En sortant, le terminal donne la commande qui
ramène à la session.
Fermer une session la sauvegarde et libère sa mémoire ; un tour en cours s’arrête d’abord avec **Ctrl+C**.

Une session créée ici apparaît d’elle-même dans la barre latérale de l’app, et inversement. Les deux peuvent afficher
la même session en même temps. Un widget se regarde dans l’app : l’écran dit seulement qu’il existe.

Si le service en cours vient d’une autre version d’Octave et garde des sessions, `octave` demande avant de les
sauvegarder et de le remplacer, et dit si un tour serait interrompu. Refuser ne change rien.

## Lire le bilan des tokens

Au retour de l’invite, le fil affiche une ligne par **tour**, y compris après une
interruption.

```text
Turn · 13,046 tokens · ≈ 0.032342 USD · 22.6 s
```

`/context` donne le reste : la place occupée et sa répartition, les limites du compte
connecté et, sous **Used so far**, le cumul de la **session**.

```text
Session · 16,907 tokens · including 3,861 for subagents · ≈ 0.064606 USD
Input 16,318 (uncached 4,542 · cache read 11,776 · written 0) · output 589
```

L’entrée additionne les tokens hors cache (`input` dans le journal), lus en cache
et écrits en cache. La sortie inclut déjà les tokens de raisonnement. Chaque appel
compte son propre contexte, même si plusieurs appels réutilisent le même début de
conversation. La jauge de contexte mesure séparément l’occupation du principal.

Le total inclut le principal, tous ses sous-agents et les appels de synthèse,
même si la synthèse est refusée. La part des sous-agents suit « including ».
En mode attaché, le bilan utilise le journal du moteur, y compris les appels
antérieurs à la connexion. `/new` et `--resume` ouvrent un nouveau journal et
remettent le cumul à zéro.

« partial » indique des compteurs manquants ou incohérents. Le symbole ≈ indique
que Pi a estimé tout ou partie du coût à partir des tarifs des modèles. Ce montant
peut différer de la facture ou du décompte d’un abonnement. En l’absence de tarif
exploitable, le bilan indique « unknown cost » ou donne le coût partiel disponible.

## Rejoindre un moteur détaché

Lancez `npm run serve` dans un terminal, puis `node src/cli.ts --attach` dans un
autre. Le client ouvre la TUI si l’entrée et la sortie sont interactives. Il reprend
les messages du principal, les réponses et remises complètes disponibles en mémoire
du moteur et les délégations sous forme de notes. Le journal fournit les messages
utilisateur et, si une réponse complète manque, son dernier extrait disponible.
La TUI signale les extraits. Les agents et cellules sont observés à partir de
l’attache. `/cells` consulte les cellules reçues en direct. Le code est limité à
4 096 unités UTF-16 et les extraits de sortie reçus à la fin de la cellule partagent
une limite de 4 096 unités UTF-16. Les flux en cours fournissent des compteurs.

Tout client peut envoyer le tour affiché. Si un tour est en cours à l’arrivée,
Ctrl+C demande son interruption. Deux pressions au repos, **Ctrl+D** (saisie vide) ou `/exit` ferment le
client en laissant le moteur tourner. SIGTERM et SIGHUP ferment aussi le client,
restaurent le terminal et donnent respectivement les codes de sortie 143 et 129.
En cas de coupure, la TUI signale la
reconnexion et reprend le journal et les résultats au dernier événement reçu.
Les traces de cellules et le texte en cours perdus pendant la coupure ne sont
pas récupérés. Un message, une consigne ou une réponse que le moteur n’a pas confirmés
reviennent dans la saisie, ou se lisent sous « Not sent » si un autre texte y est commencé.
À la sortie, le terminal restitue les brouillons en entier, y compris dans les vues de workers, même si un panneau masquait le fil.
Au premier envoi, tant que le moteur n’a pas confirmé la demande, un second texte reste dans la saisie : il ne
partira pas automatiquement. Une nouvelle tentative à l’identique après une coupure réutilise l’identifiant de la
demande. Avant de renvoyer une consigne ou une réponse non confirmée, vérifiez le fil.

Avec `octave --attach [dossier-du-journal]` sans terminal interactif, les demandes sont traitées successivement.
Sans dossier explicite, Octave choisit le moteur vivant le plus récent parmi les journaux locaux. Les réponses,
y compris celles rejouées à l’attache, vont sur la sortie standard. Les avis et erreurs vont sur la sortie d’erreur.
Le client attend aussi la confirmation d’une dernière ligne `/answer q1 texte`. `/steer` nécessite le terminal
interactif. Un refus ou un échec en direct donne un code de sortie **1**, même si une ligne suivante réussit ;
un échec ancien simplement relu ne change pas le code de sortie.

Les commandes sont celles du chat local : `/model`, `/effort`, `/advisor`, `/login`,
`/logout`, `/compact`, `/vars`, `/context`, `/lots`, `/branches` et `/session` agissent
sur le moteur. Seule `/skills` reste locale. `/new` et `/sessions` demandent le service : la TUI dit alors de lancer
`octave`. À l’attache, l’en-tête dit si un compte manque ou si l’accès est refusé.
En quittant, le terminal rappelle que la session continue et comment y revenir.
Si le moteur a été lancé avec `--resume`, la TUI attachée affiche le même bilan
de reprise que le chat.

## Travailler sur un serveur

Pour installer Octave sur un serveur et l’y faire démarrer, suivez le [guide du serveur](serveur.md).

Tout passe par le terminal : aucun navigateur ni port ouvert n’est nécessaire sur le
serveur, ni Electron ni page construite non plus. Installez avec `scripts/install.sh --sans-bureau
--sans-chromium`, puis lancez `octave` depuis le projet. Pour y poursuivre une session commencée ici, voyez
[`octave move`](guide.md#déplacer-une-session-sur-un-serveur). Une connexion SSH qui tombe ferme la TUI et laisse les
sessions travailler : relancez `octave`, puis `/sessions`. `octave service` montre ce qui tourne sans ouvrir l’écran.
Après `octave service enable`, le service démarre avec le serveur et rouvre les sessions qui étaient ouvertes. Sans cela,
`octave --resume` reprend la dernière sauvegarde.

- **Se connecter.** `/login` affiche l’adresse à ouvrir sur votre propre appareil, et le
  code à y saisir si le fournisseur en demande un. Pour ChatGPT, la dernière page ne se
  charge pas, car elle vise le serveur : collez son adresse dans la TUI. Une clé API se
  colle dans une boîte qui n’en montre que la longueur, jamais à la suite de `/login`. Dans
  un petit terminal, PgDn fait défiler les étapes.
- **Copier.** `/copy` et **Ctrl+Y** passent par le terminal (OSC 52) et atteignent le
  presse-papiers de votre machine s’il l’autorise.
- **Lire partout.** Chaque état a un signe et un mot. `NO_COLOR=1` retire les couleurs,
  `OCTAVE_ASCII=1` remplace les signes par de l’ASCII. La console Linux et les terminaux
  hors UTF-8 le reçoivent d’office. `OCTAVE_THEME=dark` ou `light` fixe le thème si le
  terminal n’annonce pas son fond.
- **Liaison lente.** Par SSH, l’animation passe à une image par seconde.

## Répondre au principal

Une question du principal s’affiche au-dessus de la saisie avec ses options, et l’en-tête
passe à « needs your answer ». Choisissez avec ↑↓ puis Entrée, ou écrivez votre réponse.
`/answer q1 2` et `/answer q1 Les deux` restent acceptés. La réponse arrive dans le
Python actif sans ouvrir de tour. Elle est exclue de l’historique de saisie et reste dans
le fil sous la question.

Une question n’interrompt pas ce que vous faites. Un message déjà commencé part d’abord
comme un message, puis la saisie sert à répondre. Un panneau actif garde ses touches, et le
fil d’un worker reste affiché si vous y écrivez : « Main asks a question » y signale la
question et Échap y mène. Entrée seule ne choisit une option qu’après un court instant
d’affichage, pour qu’un double appui ne réponde pas à la question suivante.

Une question reste ouverte pendant le travail indépendant. La première réponse est définitive. Une reconnexion au moteur réaffiche les questions encore ouvertes. En fin de tour ou après interruption, elles expirent. Tant qu’elle est ouverte, la saisie y répond. `/steer` envoie une correction générale.

Quand l’agent propose un plugin, la question donne la commande `octave plugins add` à lancer dans un autre terminal. Elle demande votre accord, puis la connexion ou la clé. Répondez ensuite que c’est fait, ou refusez.

Ne fournissez aucun secret. L’agent peut réutiliser la réponse dans une cellule, l’afficher, la sauvegarder dans une variable ou la transmettre au modèle.

## Réorienter le travail en cours

Pendant un tour, écrivez la correction et appuyez sur Entrée. `/steer garde la compatibilité V2` fait de même. La consigne paraît dans le fil avec « read at the next step » jusqu’à sa lecture. Si le moteur la refuse, elle revient dans la saisie. Le destinataire est le principal, même si vous inspectez un worker. La correction est mise en attente pour la prochaine décision, après le lot d’outils en cours. Si le principal attend ses workers (`task.wait`, `task.run` ou `wait_any` avec un worker), l’attente s’interrompt et les workers continuent. En revanche, `bash()`, l’attente d’un processus seul et une attente lancée par une cellule précédente vont à leur terme : la correction attend alors la fin de la cellule. Une correction invalide une remise préparée pendant le même lot. Si le tour est déjà terminé, envoyez un nouveau message. Ctrl+C conserve sa fonction d’interruption.

En entrée redirigée, les lignes sont traitées successivement. Pour réorienter un tour depuis un programme, utilisez la [commande `steer` du moteur](protocole-moteur.md).

Quand le principal a répondu et que ses workers travaillent encore, le tour reste ouvert et l’activité affiche « Waiting for » et leurs noms : continuez la discussion depuis la saisie. Il vous répond sans les arrêter, puis reprend quand l’un d’eux a fini.

## Disposition

L’écran montre d’abord trois choses : l’état, la conversation et la saisie. Le reste
s’ouvre à la demande.

- **En-tête** : le sujet de la session, son état en un signe et un mot (`⣷` running,
  `⠶` ready, `⠿` needs your answer, `⠭` failed, `⠤` closed), puis le dossier et, par
  SSH, le nom du serveur.
- **Fil** : les messages, une ligne par cellule avec trois lignes de sortie au plus, et
  le départ et la fin de chaque worker.
- **Saisie** : elle écrit toujours au **principal**, même depuis le fil d’un worker. Son
  bord indique le modèle, l’effort et l’occupation du contexte. La dernière ligne donne
  les touches utiles à cet instant.
- **Panneau** : `Cells`, `Agents`, `Vars` et `Context`. `Lots` et `Branches` s’ajoutent
  quand vous les ouvrez. Il se place à côté du fil à partir de 100 colonnes et prend sa
  place en dessous, la saisie restant visible.

L’écran reste utilisable à partir de 46 colonnes. Chaque agent garde son brouillon, son
curseur et son panneau. Les workers terminés restent consultables. Le plein écran donne
des coordonnées stables pour le clic et rend le terminal à la fermeture, avec le dernier
écran affiché. `/session` donne l’identifiant et le dossier du journal privé.

## Saisie et navigation

| Touche | Effet |
| :--- | :--- |
| Entrée | Envoyer, ou orienter le tour en cours |
| Alt+Entrée | Ajouter une ligne |
| Tab | Aller au panneau, puis revenir à la saisie |
| Ctrl+G | Aller à une commande, un agent ou une cellule en tapant son nom |
| PgUp / PgDn | Faire défiler le panneau actif, sinon le fil |
| Ctrl+L | Revenir au direct ; ferme le panneau s’il couvre le fil |
| Ctrl+O | Ouvrir la dernière cellule |
| Ctrl+T | Montrer ou cacher son code dans le fil |
| Ctrl+C | Arrêter le tour ; au repos, deux pressions quittent |
| Ctrl+D | Quitter quand la saisie est vide ; dans le chat local, cela ferme aussi le moteur |
| Échap | Fermer le panneau, puis revenir au principal |
| F1 | Ouvrir l’aide sans perdre la saisie |

Un panneau qui s’ouvre reçoit les flèches : ↑↓ choisit, Entrée ouvre, Maj+Tab passe à
l’onglet suivant. Aucune lettre ni aucun chiffre n’y agit : taper écrit toujours dans la
saisie. Dans les cellules, ←→ change de canal et Ctrl+Y copie. Dans une variable ouverte,
← remonte et → lit la page suivante.

En début de texte, ↑ rappelle la saisie précédente et ↓ revient au brouillon. En remontant
dans le fil, la position reste stable pendant les nouvelles réponses et une ligne indique
combien il en reste dessous. La molette fait défiler la zone survolée. Les agents, les
cellules, les variables et les onglets se cliquent aussi.

`/cells N`, `/vars nom` et `/agent nom` ouvrent directement une cellule, une variable ou un
agent. `/vars` pendant le travail montre le dernier instantané et indique qu’il faudra
réessayer après la réponse. Après l’arrêt du tour ou une erreur du fournisseur, l’invite
revient avec l’historique et le Python du principal.

## Équipe et branches

`/lots` montre les tâches partagées et qui les a prises, les messages entre agents et les
événements programmés. `/branches` liste les changements des workers isolés. Entrée ouvre
le diff, puis propose de fusionner, de jeter ou de décider plus tard, choix sur lequel le
curseur attend. Jeter demande un second accord, car ces changements ne se récupèrent pas.

## Connexion, modèle et effort

- `/login` liste les fournisseurs. `/login openai` connecte ChatGPT avec le forfait de l'utilisateur, sans clé API. Cliquez sur **Open (Ctrl+O)** pour lancer le navigateur ou sur **Copy (Ctrl+Y)** pour copier l'URL entière. La TUI attend le retour du navigateur et accepte une URL de retour collée dans la saisie temporaire. `/login openai-codex` propose le flux Codex, par navigateur ou code appareil. `/login github-copilot` affiche un code à recopier sur la page de GitHub. `/login ollama` connecte les [modèles installés avec Ollama](guide.md#modèles-locaux-avec-ollama), sans clé ni page à ouvrir ; s’il est éteint, la raison s’affiche et rien n’est enregistré.
- Échap annule la connexion. La fermeture de l’entrée annule aussi une connexion en attente. La saisie OAuth reste dans l’éditeur temporaire.
- Les identifiants d’Octave sont stockés sous `~/.harness/`, configurable via `HARNESS_AUTH_DIR` (dossier 0700, fichiers 0600). Pi gère les renouvellements avec un verrou entre processus et une sauvegarde par remplacement atomique. Un jeton enregistré prime sur la clé d’environnement du même fournisseur. `/logout` retire la connexion OpenAI, `/logout openai-codex` celle de Codex, `/logout github-copilot` celle de Copilot et `/logout ollama` celle d’Ollama.
- `/model` ouvre le sélecteur. Tapez pour filtrer, utilisez ↑↓ et Entrée pour choisir, ou Échap pour fermer. La forme `/model provider/modèle` sélectionne directement un modèle. Le catalogue installé n'atteste pas les droits du compte. Après une connexion, le sélecteur s’ouvre de lui-même si le modèle courant n’a toujours pas d’accès.
- `/advisor` ouvre le même sélecteur pour le modèle que les agents consultent avec `advise`, avec `off` pour le couper. `/advisor provider/modèle` et `/advisor off` évitent le sélecteur. Le choix vaut pour la session et reste après `/new`.
- `/effort` propose les niveaux que le modèle prend en charge ; `/effort off|minimal|low|medium|high|xhigh|max` change le réglage directement. Pi adapte le niveau au modèle. Le bas de la saisie montre le niveau effectif. Sans choix explicite, le niveau demandé est `medium`.

Ces commandes concernent le Principal, même lorsqu'un worker est sélectionné. Les changements attendent la fin du travail ; ils conservent le même agent, le même historique et le même processus Python. Les prochains workers héritent du modèle et de l'effort courants ; un `thinking=` explicite au spawn choisit un autre niveau. `/new` garde les réglages sélectionnés pour ce lancement, tout en réinitialisant contexte et Python. Pour choisir le modèle au démarrage, réglez `PI_MODEL` dans `.env.local`.

Le chat peut démarrer sans clé pour donner accès à `/login`. Tant que le fournisseur sélectionné n'est pas connecté, un message normal est refusé avant tout appel et revient dans la saisie. `/login` exige un terminal interactif ; les connexions déjà enregistrées sont utilisables en one-shot et en entrée pipée. Les quotas du forfait ChatGPT continuent de s'appliquer.

Au démarrage interactif, Octave vérifie l’accès du principal sans inférence. Pour les clés API, il interroge le fournisseur sélectionné : son catalogue, ou la description de la clé chez OpenRouter et du compte chez Hugging Face. Pour les connexions OpenAI, Codex et GitHub Copilot, Pi contacte le service OAuth si le jeton doit être renouvelé. Le contrôle favorable affiche « ready ». Un refus s’affiche dans l’état du principal et une note indique la clé à corriger ou la commande `/login` à relancer. En cas d’indisponibilité réseau, de réponse non concluante ou de jeton encore valide localement, l’état est « ready (access unverified) ». Pour Ollama, il relit les modèles installés ; s’il est éteint, le message revient dans la saisie et l’accès est revérifié à l’envoi suivant. Le chat reste disponible et les droits du compte sur chaque modèle sont évalués à l’usage.

Le contrôle est relancé après `/new`, la sélection d’un modèle et une connexion
ou déconnexion du fournisseur courant.

## Activité observée

Au-dessus de la saisie, un signe animé et le temps écoulé disent ce que fait l’agent : préparation,
réflexion en cours, réponse en cours, exécution Python, attente des workers, puis état
final ou prêt. Le minuteur du principal compte depuis le début du tour ou depuis
l’attache lorsqu’il est déjà en cours. À partir
de 10 secondes sans événement Pi ni événement de l’hôte, la ligne d’activité affiche
« last signal N s ago » jusqu’au prochain événement ou à la fin du tour.
Les états proviennent des événements hôte et des messages publics ; aucun pourcentage
n’est inventé. Les pensées privées, signatures et payloads fournisseur ne sont pas
rendus ni copiés dans la vue.

Sans `name`, `task.spawn` et `task.run` reprennent quelques mots significatifs de
la mission pour nommer le worker. Le nom comporte jusqu’à 24 caractères, en
minuscules ASCII séparées par des tirets. Le nom de départ est `tache` si la mission
ne fournit aucun mot utilisable. Les suffixes `-2`, `-3` et suivants évitent de
réutiliser les noms déjà attribués dans la session.

## Cellules et captures

Chaque cellule écrite par un agent a un numéro global au lancement et une identité
`génération / agentId / cellId`. Deux `cell-2` de runtimes différents ne sont pas
confondus. Les cellules de l’hôte, comme le démarrage de Python, n’ont pas de numéro et
ne s’affichent pas. Le libellé reprend le premier commentaire sur sa propre ligne, ou la
première ligne d’instruction, avec une ellipse après un mot entier si la place manque.

À la fin de l’exécution, le fil affiche jusqu’à trois lignes sous la cellule : la sortie
de `print()`, puis, nommés, `stderr`, la valeur de la dernière expression et l’erreur. Une
cellule silencieuse conserve son seul en-tête. La durée paraît à partir d’une seconde.

```text
› Cell 1 · Rejouer la coupure                                 1.5 s
  ⡇ essai 0 reprise perdue
  ⡇ essai 1 reprise perdue
  ⡇ essai 2 reprise perdue                         more in /cells 1
```

Cliquez sur **more in /cells 1** pour ouvrir le canal abrégé ou la trace d’erreur.
La mention **cut** indique que la copie elle-même est incomplète.
Le code et les sorties que la TUI locale affiche ou copie passent par le filtre
des secrets connus du journal. Il ne détecte pas toutes les données sensibles.

La copie hôte retient 128 cellules. Le code est conservé jusqu’à 262144 unités UTF-16 ;
les captures de chaque canal jusqu’à 32768, comme dans le runtime, qui garde le début
et la fin du canal. Ces bornes n’augmentent aucun budget modèle. Les omissions sont signalées ;
un code hors limite n’est pas présenté comme complet. Une cellule expirée ne bascule
jamais vers une autre cellule qui aurait repris sa place.

Le panneau sépare `Code`, `Output`, `Result`, `Error` (dont stderr) et `Sent to agent`. Ce dernier est
l’aperçu effectivement produit par `python_repl`, différent de la capture conservée ;
ce n’est pas une copie de tout le contexte envoyé au fournisseur. Les cellules locales
n’ont pas nécessairement de retour outil modèle. Une capture tronquée ne promet aucune
récupération des omissions amont. Ouvrir ou faire défiler ces copies n’exécute rien.

Les workers fermés et anciennes sessions sont signalés comme copies. Les vues d’agents
sont bornées à 128, en évacuant des vues inactives ; les cellules encore retenues d’une
vue évacuée restent accessibles par leur numéro comme archive textuelle.

## Variables et contenu

Une inspection exécute une cellule interne, sans appel fournisseur, sans ajout à la
conversation modèle et sans ligne dans `/cells`. Le runtime doit être utilisable, sans
cellule active ni flux modèle. La lecture attend Python 3 s au plus. Si une tâche de
fond le retient, elle est refusée sans rien interrompre. Elle ne redémarre pas un
kernel mort.

La liste montre les données de l’agent, puis nomme en une fois les outils, fonctions et
objets, que l’inspection ne lit pas. L’inventaire retient au plus 64 noms publics et 20000 caractères JSON de lignes. Les
noms commençant par `_` sont exclus. Primitifs intégrés exacts et tailles des conteneurs
sont décrits. Les listes, tuples et dictionnaires ont un aperçu de trois éléments,
limité à une profondeur et 240 caractères ; les objets personnalisés y restent non
inspectés. Les aperçus ne sont pas des sérialisations complètes.

Le détail ouvre uniquement les types intégrés **exacts** : listes, tuples,
dictionnaires, chaînes, bytes et bytearray. Il lit 25 éléments ou 1000 caractères par
page, avec au plus 8 niveaux et les 10000 premiers indices (11000 caractères pour les
pages de texte). Les bornes et éléments hors limite sont visibles. Les ensembles
restent décrits par leur taille. Aucun `repr`, propriété, métaclasse, égalité ou hash
personnalisé n’est invoqué pour parcourir les données. Les clés personnalisées d’un
dictionnaire sont indiquées non inspectées ; les valeurs sont obtenues par les items
natifs, sans recalculer leur hash.

Chaque page est un nouvel instantané. Une tâche asyncio détachée peut modifier l’état
entre deux lectures ; l’ordre d’un dictionnaire et les chemins par indices ne sont pas
une identité immuable. Il ne s’agit pas d’un gel du kernel, ni d’une vue de ce que le
modèle connaît. L’environnement shell n’est jamais inventorié.

Dans le chat TTY seulement, un worker dont le modèle a terminé bénéficie d’un petit
inventaire local avant fermeture de son Python, par la même cellule interne ; aucun
appel modèle supplémentaire n’est fait.
Un échec de cette inspection ne transforme pas la remise du worker en échec. La
fermeture et l’annulation restent prioritaires. Le callback n’est configuré ni en
one-shot ni par les benchmarks. Une fois fermé, seuls les aperçus et détails déjà
conservés restent disponibles : cliquer ne ressuscite pas le kernel.

## Autres commandes et compatibilité

Dans le chat local, `/new` attend la fermeture de l’ancien contexte puis crée un Python neuf et un autre
journal. Les anciennes vues sont marquées comme archives. `/skills` affiche le
catalogue de la session.
`/settings` ouvre les réglages d’affichage : thème, signes, animation, durées des outils et
cellules. Chaque choix s’applique aussitôt et vaut pour ce lancement. La forme directe est
`/settings theme dark`, `/settings symbols plain` ou `/settings motion off`.

Le bord de la saisie affiche l’occupation du contexte, par exemple « 64% ». Le chat et la TUI
attachée signalent chaque synthèse publiée par son déclencheur et l’occupation avant
et après. Dans le chat local, `/compact garde les chemins` demande une synthèse pour
la prochaine requête. `/compact status` affiche l’occupation, la source de l’estimation, l’état de publication et la dernière consommation de synthèse. Le total du tour inclut les synthèses observées et signale une consommation manquante. En mode attaché, seuls les événements reçus sont comptabilisés.

Le chat et le moteur activent la compaction par défaut. `--compaction off` la désactive.
La carte envoyée au principal à partir du seuil d’invitation lui indique comment
utiliser `await compaction.compact(consigne)`. `OCTAVE_COMPACTION_INVITE` et
`OCTAVE_COMPACTION_NET` règlent les deux seuils. `OCTAVE_CONTEXT_WINDOW` permet
d’essayer une fenêtre plus petite. Un fork ou un checkpoint part de la vue compactée
courante. À la reprise, seul le principal peut relire les sources dans les archives
privées précédentes. Le bilan signale une archive indisponible. Voir le [guide de la
compaction](compaction.md).

Sans terminal interactif, les lignes restent traitées successivement et la sortie
one-shot reste inchangée. Les commandes de navigation, de clic et `/copy` concernent
la TUI. Le seul outil modèle reste `python_repl` ; ni outil de chat worker, ni MCP,
ni nouveau framework agent n’est ajouté.

## Références et validation

[Pi TUI](https://github.com/earendil-works/pi/tree/main/packages/tui) fournit le
plein écran, la souris, l’édition et le Markdown. Le runtime Python embarqué a ses
[notices et sa provenance](../python/rlm/PROVENANCE.md).

Les tests hors réseau utilisent des agents Pi et des processus Python réels avec
un transport contrôlé. Ils couvrent le clavier, les clics, le redimensionnement,
les cellules, les brouillons, les inspections et la fermeture. Les tests de
finitions interceptent aussi les requêtes de vérification d’accès et simulent
l’horloge de l’en-tête. Voir les [tests TUI](../tests/chat-ui.test.ts), les
[tests d’écran](../tests/chat-ecran.test.ts), les
[tests de finitions](../tests/coeur-finitions.test.ts) et l’[inspection des journaux](guide.md#inspecter-une-session).
