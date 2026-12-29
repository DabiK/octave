# TUI Octave — conversation et inspection

`npm run chatgpt` ouvre une session ChatGPT sans clé API. La première connexion se fait avec `/login openai`. Le lancement général `npm run chat` ouvre la conversation persistante avec le Principal. Le fournisseur,
le modèle et l’effort peuvent être réglés au repos avec les commandes ci-dessous.
Le mode one-shot et l’entrée pipée restent disponibles.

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

## Lire le bilan des tokens

Au retour de l’invite, le fil du principal affiche le **tour** puis le cumul de la
**session**, y compris après une interruption. Exemple pour trois appels du modèle
pendant un tour, après un premier tour de 3 861 tokens.

```text
Tour · 13 046 tokens · ≈ 0,032342 USD · 22,6 s
Entrée 12 500 (hors cache 724 · cache lu 11 776 · écrit 0) · sortie 546
Session · 16 907 tokens · ≈ 0,064606 USD
Entrée 16 318 (hors cache 4 542 · cache lu 11 776 · écrit 0) · sortie 589
```

L’entrée additionne les tokens hors cache (`input` dans le journal), lus en cache
et écrits en cache. La sortie inclut déjà les tokens de raisonnement. Chaque appel
compte son propre contexte, même si plusieurs appels réutilisent le même début de
conversation. La jauge de contexte mesure séparément l’occupation du principal.

Le total inclut le principal, tous ses sous-agents et les appels de synthèse,
même si la synthèse est refusée. La part des sous-agents apparaît après « dont ».
En mode attaché, le bilan utilise le journal du moteur, y compris les appels
antérieurs à la connexion. `/new` et `--resume` ouvrent un nouveau journal et
remettent le cumul à zéro.

« Partiel » indique des compteurs manquants ou incohérents. Le symbole ≈ indique
que Pi a estimé tout ou partie du coût à partir des tarifs des modèles. Ce montant
peut différer de la facture ou du décompte d’un abonnement. En l’absence de tarif
exploitable, le bilan indique « coût inconnu » ou donne le coût partiel disponible.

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
Ctrl+C demande son interruption. Deux pressions au repos ou `/exit` ferment le
client en laissant le moteur tourner. SIGTERM et SIGHUP ferment aussi le client,
restaurent le terminal et donnent respectivement les codes de sortie 143 et 129.
En cas de coupure, la TUI signale la
reconnexion et reprend le journal et les résultats au dernier événement reçu.
Les traces de cellules et le texte en cours perdus pendant la coupure ne sont
pas récupérés.

`/help` liste les commandes disponibles. `/vars`, `/model`, `/effort`, `/advisor`,
`/login`, `/logout`, `/new`, `/compact`, `/session` et `/skills` relèvent du chat local.
Utilisez `npm run chat` pour ces commandes ou relancez le moteur pour changer sa
configuration. Les sections sur les variables, la connexion au fournisseur et
les réglages de la session décrivent le chat local.
Si le moteur a été lancé avec `--resume`, la TUI attachée affiche le même bilan
de reprise que le chat.

## Répondre au principal

Pendant un tour, les informations et questions du principal apparaissent directement dans le fil. Dans la TUI locale ou attachée, gardez le numéro indiqué. Par exemple, à « Question q1 · Version ? » avec les options « 1. V2 » et « 2. V3 », saisissez `/answer q1 2` ou `/answer q1 Les deux`. La réponse arrive dans le Python actif sans ouvrir de tour. La commande est exclue de l’historique de saisie.

Une question reste ouverte pendant le travail indépendant. La première réponse est définitive. Une reconnexion au moteur réaffiche les questions encore ouvertes. En fin de tour ou après interruption, elles expirent. La saisie ordinaire reste un brouillon pendant le travail. Utilisez `/steer` pour une correction générale.

Ne fournissez aucun secret. L’agent peut réutiliser la réponse dans une cellule, l’afficher, la sauvegarder dans une variable ou la transmettre au modèle.

## Réorienter le travail en cours

Dans la TUI locale ou attachée, saisissez `/steer` suivi de la correction, par exemple `/steer garde la compatibilité V2`. Le destinataire est le principal, même si vous inspectez un worker. La correction est mise en attente pour la prochaine décision, après le lot d’outils en cours. Si le principal attend ses workers (`task.wait`, `task.run` ou `wait_any` avec un worker), l’attente s’interrompt et les workers continuent. En revanche, `bash()`, l’attente d’un processus seul et une attente lancée par une cellule précédente vont à leur terme : la correction attend alors la fin de la cellule. Une correction invalide une remise préparée pendant le même lot. Si le tour est déjà terminé, envoyez un nouveau message. Ctrl+C conserve sa fonction d’interruption.

Une saisie ordinaire pendant le travail reste un brouillon. En entrée redirigée, les lignes sont traitées successivement. Pour réorienter un tour depuis un programme, utilisez la [commande `steer` du moteur](protocole-moteur.md).

Quand le principal a répondu et que ses workers travaillent encore, le tour reste ouvert et l’état affiche « Waiting for workers » : continuez la discussion avec `/steer`. Il vous répond sans les arrêter, puis reprend quand l’un d’eux a fini.

## Disposition

Le fil occupe toute la largeur en solo. Dès qu’une deuxième vue est disponible,
l’arbre d’agents apparaît à gauche à partir de 55 colonnes. Le fil montre les messages
publics et cellules de l’agent sélectionné. La saisie en bas envoie toujours au
**Principal**, même lorsqu’on consulte un worker ; son libellé l’indique. Les onglets
d’agents sont sous la saisie. Chaque agent garde son éditeur natif Pi, son brouillon,
son curseur et son inspecteur. Le fil du principal signale la fin de chaque worker avec son état et la commande
qui ouvre sa vue. Les workers terminés restent consultables.

Le fond est celui du terminal, sans fond vert imposé. L’interface utilise Pi TUI,
`TuiAltScreen`, `Editor`, `Markdown` et une composition de panneaux locale.
Le titre indique « OCTAVE · modèle ».
Le plein écran donne des coordonnées stables pour le clic et restaure le terminal
à la fermeture. Le fil défile dans l’application ; ce n’est plus le scrollback du
buffer principal. Dans le chat local, `/session` affiche l’identifiant et le dossier du journal privé. Avec `--debug` ou en mode ligne, ils apparaissent au démarrage.

## Saisie et navigation

- F1 ou `/help` ouvre l’aide. F1 préserve la saisie.
- Entrée envoie le message. Alt+Entrée insère une ligne.
- En début de texte, ↑ rappelle la saisie précédente. ↓ revient au brouillon depuis l’historique.
- Ctrl+L ferme le panneau et revient au direct dans le fil consulté, sans perdre la saisie. Le même effet est disponible avec Ctrl+Fin si le terminal transmet cette touche. Un nouvel envoi au principal ramène au direct.
- ↓ depuis la dernière ligne visuelle rejoint les onglets ; ←→ change d’agent ; ↑ revient à la saisie.
- Les flèches naviguent d’abord dans un message sur plusieurs lignes ou dans le menu de complétion ouvert.
- La molette fait défiler le panneau survolé. Au-dessus de la saisie ou des onglets, elle fait défiler le fil.
- PgUp/PgDn font défiler le panneau ouvert depuis la saisie, sinon le fil. Dans les onglets et l’arbre ces touches visent le fil. Un menu de complétion ouvert garde sa navigation native.
- En remontant dans le fil, la position reste stable pendant les nouvelles réponses. La barre au-dessus de la saisie indique le nombre de lignes restant à parcourir.
- Cliquer sur un agent ou son onglet change de contexte. Cliquer sur une cellule la déplie/replie ; Ctrl+T le permet aussi.
- `/cells` ou Ctrl+O ouvre la dernière cellule de l’agent, y compris pendant une réponse. `/cells N` ouvre la cellule indiquée. Le panneau s’ouvre sur l’erreur en cas d’échec, sinon sur la valeur renvoyée, puis à défaut sur stdout, stderr ou le code.
- `/vars` actualise les variables de l’agent sélectionné au repos. `/vars nom` ouvre un détail exact ou filtre les noms.
- `/chat` ou Échap ferme l’inspecteur sans effacer le brouillon. Tab passe de la saisie à l’inspecteur ; Tab y revient.
- Dans les cellules, ↑↓ choisit la cellule, ←→ son canal, PgUp/PgDn et la molette défilent.
- Dans les variables, ↑↓ et Entrée sélectionnent/ouvrent ; ← remonte ; → lit la page suivante. Les éléments et pages sont aussi cliquables.
- `/agents` donne le focus à l’arbre ; `/agent nom` ou `/agent child:N` ouvre directement un agent.
- `/copy` copie le canal sélectionné avec le presse-papiers macOS. Pi conserve la sélection de texte sur les zones non cliquables.
- Ctrl+C annule la connexion ou le choix de modèle quand cette interface est ouverte. Pendant un tour, Ctrl+C arrête le tour en cours. Deux pressions au repos à moins de deux secondes d’intervalle quittent. Ctrl+D avec une saisie vide, `/quit` et `/exit` terminent aussi la conversation. Après l’arrêt du tour ou une erreur fournisseur, l’invite revient avec l’historique et le Python du principal.

Le fil reste visible à côté de l’inspecteur sur un terminal large ; sur un terminal
étroit l’inspecteur passe sous le fil. Sous 55 colonnes, l’agent reste indiqué dans
les onglets et `/agents` permet de changer de contexte. Les dimensions sont recalculées
au redimensionnement. Les longues lignes de code sont repliées sur la largeur, pas
coupées horizontalement.

L’envoi d’une nouvelle demande reste verrouillé pendant une requête ou une inspection
Python. Le brouillon reste modifiable. `/cells`, `/chat`, `/agents` et les autres
commandes d’affichage restent utilisables. `/vars` pendant le travail montre le dernier
instantané disponible et indique qu’il faudra réessayer après la réponse.

## Connexion, modèle et effort

- `/login` ou `/login openai` connecte ChatGPT avec le forfait de l'utilisateur, sans clé API. Cliquez sur **Ouvrir (Ctrl+O)** pour lancer le navigateur ou sur **Copier (Ctrl+Y)** pour copier l'URL entière. La TUI attend le retour du navigateur et accepte une URL de retour collée dans la saisie temporaire. `/login openai-codex` propose le flux Codex, par navigateur ou code appareil. `/login github-copilot` affiche un code à recopier sur la page de GitHub.
- Échap annule la connexion. La fermeture de l’entrée annule aussi une connexion en attente. La saisie OAuth reste dans l’éditeur temporaire.
- Les identifiants d’Octave sont stockés sous `~/.harness/`, configurable via `HARNESS_AUTH_DIR` (dossier 0700, fichiers 0600). Pi gère les renouvellements avec un verrou entre processus et une sauvegarde par remplacement atomique. Un jeton enregistré prime sur la clé d’environnement du même fournisseur. `/logout` retire la connexion OpenAI, `/logout openai-codex` celle de Codex et `/logout github-copilot` celle de Copilot.
- `/model` ouvre le sélecteur. Tapez pour filtrer, utilisez ↑↓ et Entrée pour choisir, ou Échap pour fermer. La forme `/model provider/modèle` sélectionne directement un modèle. Le catalogue installé n'atteste pas les droits du compte. Aucun fournisseur n'est choisi automatiquement après connexion : choisir explicitement un modèle OpenAI si le modèle courant est Go.
- `/advisor` ouvre le même sélecteur pour le modèle que les agents consultent avec `advise`, avec `off` pour le couper. `/advisor provider/modèle` et `/advisor off` évitent le sélecteur. Le choix vaut pour la session et reste après `/new`.
- `/effort` montre le niveau demandé, effectif et les niveaux pris en charge ; `/effort off|minimal|low|medium|high|xhigh|max` change le réglage. Pi adapte le niveau au modèle. Le bandeau montre le niveau effectif. Le défaut reste `max`.

Ces commandes concernent le Principal, même lorsqu'un worker est sélectionné. Les changements attendent la fin du travail ; ils conservent le même agent, le même historique et le même processus Python. Les prochains workers héritent du modèle et de l'effort courants ; un `thinking=` explicite au spawn choisit un autre niveau. `/new` garde les réglages sélectionnés pour ce lancement, tout en réinitialisant contexte et Python. Pour choisir le modèle au démarrage, réglez `PI_MODEL` dans `.env.local`.

Le chat peut démarrer sans clé pour donner accès à `/login`. Un message normal reste bloqué avant tout appel tant que le fournisseur sélectionné n'est pas connecté. `/login` exige un terminal interactif ; les connexions déjà enregistrées sont utilisables en one-shot et en entrée pipée. Les quotas du forfait ChatGPT continuent de s'appliquer.

Au démarrage interactif, Octave vérifie l’accès du principal sans inférence. Pour les clés API, il interroge le fournisseur sélectionné : son catalogue, ou la description de la clé chez OpenRouter. Pour les connexions OpenAI, Codex et GitHub Copilot, Pi contacte le service OAuth si le jeton doit être renouvelé. Le contrôle favorable affiche « Prêt ». Un refus s’affiche dans l’état du principal et une note indique la clé à corriger ou la commande `/login` à relancer. En cas d’indisponibilité réseau, de réponse non concluante ou de jeton encore valide localement, l’état est « Prêt (accès non vérifié) ». Le chat reste disponible et les droits du compte sur chaque modèle sont évalués à l’usage.

Le contrôle est relancé après `/new`, la sélection d’un modèle et une connexion
ou déconnexion du fournisseur courant.

## Activité observée

Un indicateur animé et le temps écoulé accompagnent l’état de l’agent : préparation,
réflexion en cours, réponse en cours, exécution Python, attente des workers, puis état
final ou prêt. Le minuteur du principal compte depuis le début du tour ou depuis
l’attache lorsqu’il est déjà en cours. À partir
de 10 secondes sans événement Pi ni événement de l’hôte, l’en-tête affiche
« dernier signal il y a N s » jusqu’au prochain événement ou à la fin du tour.
Les états proviennent des événements hôte et des messages publics ; aucun pourcentage
n’est inventé. Les pensées privées, signatures et payloads fournisseur ne sont pas
rendus ni copiés dans la vue.

Sans `name`, `task.spawn` et `task.run` reprennent quelques mots significatifs de
la mission pour nommer le worker. Le nom comporte jusqu’à 24 caractères, en
minuscules ASCII séparées par des tirets. Le nom de départ est `tache` si la mission
ne fournit aucun mot utilisable. Les suffixes `-2`, `-3` et suivants évitent de
réutiliser les noms déjà attribués dans la session.

## Cellules et captures

Chaque cellule a un numéro global au lancement et une identité
`génération / agentId / cellId`. Deux `cell-2` de runtimes différents ne sont pas
confondus. Le fil affiche un en-tête par cellule avec son état et sa durée.
Le code peut être déplié pendant l’exécution. Le libellé reprend le premier commentaire sur sa propre
ligne, ou la première ligne d’instruction, avec une ellipse après un mot entier
si la place manque. Les cellules de préparation restent consultables dans `/cells` sans encombrer le fil.

À la fin de l’exécution, le fil affiche jusqu’à trois lignes sous la cellule.
**Sortie** correspond à `print()`, **stderr** aux diagnostics et **Résultat** à la
valeur de la dernière expression. Une exception affiche son type et son message.
Une cellule silencieuse conserve son seul en-tête.

```text
▸ Python #2 · ok · 1 ms · Vérifier les montants
  │ Sortie   5 ventes enregistrées
  │ Résultat 131
```

Cliquez sur **voir le détail** pour ouvrir le canal abrégé ou la trace d’erreur.
La mention **capture tronquée** indique que la copie elle-même est incomplète.
Le code et les sorties que la TUI locale affiche ou copie passent par le filtre
des secrets connus du journal. Il ne détecte pas toutes les données sensibles.

La copie hôte retient 128 cellules. Le code est conservé jusqu’à 262144 unités UTF-16 ;
les captures de chaque canal jusqu’à 32768, comme dans le runtime, qui garde le début
et la fin du canal. Ces bornes n’augmentent aucun budget modèle. Les omissions sont signalées ;
un code hors limite n’est pas présenté comme complet. Une cellule expirée ne bascule
jamais vers une autre cellule qui aurait repris sa place.

L’inspecteur sépare Code, stdout, Résultat, Erreur et Retour outil. Ce dernier est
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

L’inventaire retient au plus 64 noms publics et 20000 caractères JSON de lignes. Les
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

`/new` attend la fermeture de l’ancien contexte puis crée un Python neuf et un autre
journal. Les anciennes vues sont marquées comme archives. `/skills` affiche le
catalogue de la session.
`/settings tools off|on` règle l’affichage des durées et des notifications d’outil.
Les cellules observées restent accessibles. `/settings cells expanded|compact` ouvre
l’inspecteur ou revient au fil. Les réglages sont locaux au lancement.

La barre d’état du principal affiche par exemple « contexte 64 % ». Le chat et la TUI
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
[tests de finitions](../tests/coeur-finitions.test.ts) et l’[inspection des journaux](guide.md#inspecter-une-session).
