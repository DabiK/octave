# TUI Octave — conversation et inspection

`npm run chat` ouvre la conversation persistante avec le Principal. Le fournisseur,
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
`PI_MODEL` pour le modèle. Un drapeau de délégation contradictoire est refusé avec
la valeur sauvegardée. `/model` et `/effort` mettent à jour le point de reprise
disponible, même après le dernier tour. `/new` ouvre une autre conversation et
l’ancienne sauvegarde reste disponible.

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

`/help` liste les commandes disponibles. `/vars`, `/model`, `/effort`, `/login`,
`/logout`, `/new`, `/compact` et `/skills` relèvent du chat local.
Utilisez `npm run chat` pour ces commandes ou relancez le moteur pour changer sa
configuration. Les sections sur les variables, la connexion au fournisseur et
les réglages de la session décrivent le chat local.
Si le moteur a été lancé avec `--resume`, la TUI attachée affiche le même bilan
de reprise que le chat.

## Disposition

L’arbre d’agents reste visible à gauche dès 55 colonnes. Le fil montre les messages
publics et cellules de l’agent sélectionné. La saisie en bas envoie toujours au
**Principal**, même lorsqu’on consulte un worker ; son libellé l’indique. Les onglets
d’agents sont sous la saisie. Chaque agent garde son éditeur natif Pi, son brouillon,
son curseur et son inspecteur. Les workers terminés restent consultables.

Le fond est celui du terminal, sans fond vert imposé. L’interface utilise Pi TUI
1.8.0, `TuiAltScreen`, `Editor`, `Markdown` et une composition de panneaux locale.
Le titre indique « OCTAVE · modèle ».
Le plein écran donne des coordonnées stables pour le clic et restaure le terminal
à la fermeture. Le fil défile dans l’application ; ce n’est plus le scrollback du
buffer principal. Dans le chat local, la note `[journal] session=… dossier=…`
indique l’identifiant et le dossier du journal privé, y compris sans `--debug`.

## Saisie et navigation

- Entrée envoie ; Alt+Entrée insère une ligne. ↑ conserve le rappel natif de l’éditeur.
- ↓ depuis la dernière ligne visuelle rejoint les onglets ; ←→ change d’agent ; ↑ revient à la saisie.
- Les flèches naviguent d’abord dans un message sur plusieurs lignes ou dans le menu de complétion ouvert.
- La molette fait défiler le panneau survolé ; au-dessus de la saisie ou des onglets, elle fait défiler le fil. PgUp/PgDn fonctionnent aussi depuis les onglets et l’arbre. Un menu de complétion ouvert garde sa navigation native.
- Cliquer sur un agent ou son onglet change de contexte. Cliquer sur une cellule la déplie/replie ; Ctrl+T le permet aussi.
- `/cells` ou `/cells N` ouvre le code et les sorties. Ctrl+O fonctionne également pendant une réponse.
- `/vars` actualise les variables de l’agent sélectionné au repos. `/vars nom` ouvre un détail exact ou filtre les noms.
- `/chat` ou Échap ferme l’inspecteur sans effacer le brouillon. Tab passe de la saisie à l’inspecteur ; Tab y revient.
- Dans les cellules, ↑↓ choisit la cellule, ←→ son canal, PgUp/PgDn et la molette défilent.
- Dans les variables, ↑↓ et Entrée sélectionnent/ouvrent ; ← remonte ; → lit la page suivante. Les éléments et pages sont aussi cliquables.
- `/agents` donne le focus à l’arbre ; `/agent nom` ou `/agent child:N` ouvre directement un agent.
- `/copy` copie le canal sélectionné avec le presse-papiers macOS. Pi conserve la sélection de texte sur les zones non cliquables.
- Ctrl+C arrête le tour en cours. Deux pressions au repos à moins de deux secondes d’intervalle quittent. Ctrl+D avec une saisie vide, `/quit` et `/exit` terminent aussi la conversation. Après l’arrêt du tour ou une erreur fournisseur, l’invite revient avec l’historique et le Python du principal.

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

- `/login` ou `/login openai` connecte ChatGPT avec le forfait de l'utilisateur, sans clé API. Cliquez sur **Ouvrir (Ctrl+O)** pour lancer le navigateur ou sur **Copier (Ctrl+Y)** pour copier l'URL entière. La TUI attend le retour du navigateur et accepte une URL de retour collée dans la saisie temporaire. `/login openai-codex` propose le flux Codex, par navigateur ou code appareil.
- Échap annule la connexion. La fermeture de l’entrée annule aussi une connexion en attente. La saisie OAuth reste dans l’éditeur temporaire.
- Les identifiants d’Octave sont stockés sous `~/.harness/`, configurable via `HARNESS_AUTH_DIR` (dossier 0700, fichiers 0600). Pi gère les renouvellements avec un verrou entre processus et une sauvegarde par remplacement atomique. Un jeton enregistré prime sur la clé d’environnement du même fournisseur. `/logout` retire la connexion OpenAI ou `/logout openai-codex` celle de Codex.
- `/model` ouvre le sélecteur. Tapez pour filtrer, utilisez ↑↓ et Entrée pour choisir, ou Échap pour fermer. La forme `/model provider/modèle` sélectionne directement un modèle. Le catalogue installé n'atteste pas les droits du compte. Aucun fournisseur n'est choisi automatiquement après connexion : choisir explicitement un modèle OpenAI si le modèle courant est Go.
- `/effort` montre le niveau demandé, effectif et les niveaux pris en charge ; `/effort off|minimal|low|medium|high|xhigh|max` change le réglage. Pi adapte le niveau au modèle. Le bandeau montre le niveau effectif. Le défaut reste `max`.

Ces commandes concernent le Principal, même lorsqu'un worker est sélectionné. Les changements attendent la fin du travail ; ils conservent le même agent, le même historique et le même processus Python. Les prochains workers héritent du modèle et de l'effort courants ; un `thinking='max'` explicite au spawn garde sa signification. `/new` garde les réglages sélectionnés pour ce lancement, tout en réinitialisant contexte et Python. Pour choisir le modèle au démarrage, réglez `PI_MODEL` dans `.env.local`.

Le chat peut démarrer sans clé pour donner accès à `/login`. Un message normal reste bloqué avant tout appel tant que le fournisseur sélectionné n'est pas connecté. `/login` exige un terminal interactif ; les connexions déjà enregistrées sont utilisables en one-shot et en entrée pipée. Les quotas du forfait ChatGPT continuent de s'appliquer.

Au démarrage interactif, Octave vérifie l’accès du principal sans inférence. Pour les clés API, il demande le catalogue OpenAI ou OpenCode Go. Pour les connexions OpenAI et Codex, Pi contacte le service OAuth si le jeton doit être renouvelé. Le contrôle favorable affiche « Prêt ». Un refus s’affiche dans l’état du principal et une note indique la clé à corriger ou la commande `/login` à relancer. En cas d’indisponibilité réseau, de réponse non concluante ou de jeton encore valide localement, l’état est « Prêt (accès non vérifié) ». Le chat reste disponible et les droits du compte sur chaque modèle sont évalués à l’usage.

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
confondus. Le fil affiche les cellules dès leur début ; le code peut être déplié
pendant leur exécution. Le libellé reprend le premier commentaire sur sa propre
ligne, ou la première ligne d’instruction, avec une ellipse après un mot entier
si la place manque. Le bootstrap et les inspections locales restent identifiables.

La copie hôte retient 128 cellules. Le code est conservé jusqu’à 262144 unités UTF-16 ;
les captures de chaque canal jusqu’à 32768, correspondant à la limite runtime partagée
existante. Ces bornes n’augmentent aucun budget modèle. Les omissions sont signalées ;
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

Une inspection exécute une cellule locale identifiable, sans appel fournisseur et
sans ajout à la conversation modèle. Le runtime doit être utilisable, sans cellule
active ni flux modèle. La lecture a un signal d’interruption locale de 5 s ; elle ne
redémarre pas un kernel mort.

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
inventaire local avant fermeture de son Python. Cette cellule occupe une entrée de
capture et apparaît dans l’historique ; aucun appel modèle supplémentaire n’est fait.
Un échec de cette inspection ne transforme pas la remise du worker en échec. La
fermeture et l’annulation restent prioritaires. Le callback n’est configuré ni en
one-shot ni par les benchmarks. Une fois fermé, seuls les aperçus et détails déjà
conservés restent disponibles : cliquer ne ressuscite pas le kernel.

## Autres commandes et compatibilité

`/new` attend la fermeture de l’ancien contexte puis crée un Python neuf et un autre
journal. Les anciennes vues sont marquées comme archives. `/skills` affiche le
catalogue de la session. `/compact` et `/compact status` signalent que la compaction
est indisponible dans la CLI, où le service est désactivé.
`/settings tools off|on` règle les statuts ; `/settings cells expanded|compact` ouvre
l’inspecteur ou revient au fil. Les réglages sont locaux au lancement.

Sans terminal interactif, les lignes restent traitées successivement et la sortie
one-shot reste inchangée. Les commandes de navigation, de clic et `/copy` concernent
la TUI. Le seul outil modèle reste `python_repl` ; ni outil de chat worker, ni MCP,
ni nouveau framework agent n’est ajouté.

## Références et validation

[Pi TUI](https://github.com/earendil-works/pi/tree/main/packages/tui) fournit le
plein écran, la souris, l’édition et le Markdown. Le runtime Python embarqué a ses
[notices et sa provenance](../vendor/prime-agent-runtime/PROVENANCE.md).

Les tests hors réseau utilisent des agents Pi et des processus Python réels avec
un transport contrôlé. Ils couvrent le clavier, les clics, le redimensionnement,
les cellules, les brouillons, les inspections et la fermeture. Les tests de
finitions interceptent aussi les requêtes de vérification d’accès et simulent
l’horloge de l’en-tête. Voir les [tests TUI](../tests/chat-ui.test.ts), les
[tests de finitions](../tests/coeur-finitions.test.ts) et l’[inspection des journaux](../README.md#inspecter-une-session).
