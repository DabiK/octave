# Protocole WebSocket du moteur · v1

Le moteur écoute sur `127.0.0.1`. Connectez-vous à l’adresse `url` d’`engine.json` en ajoutant `?token=…`. Le fichier est privé (`0600`) et contient aussi `pid`, `sessionId` et `startedAt`. Ajoutez `&since=N` pour reprendre après le dernier `seq` reçu. Omettre `since` revient à donner `0`.

L’upgrade exige un jeton valide (HTTP 401 en cas de refus) et un en-tête `Host` égal à `127.0.0.1:<port>` ou `localhost:<port>` (403 sinon). Un client peut omettre `Origin`. S’il l’envoie, il doit correspondre à `http://127.0.0.1:<port>`, `http://localhost:<port>` ou à une origine ajoutée par `--allow-origin` (403 sinon). `since` doit être un entier décimal compris entre 0 et `Number.MAX_SAFE_INTEGER` (400 sinon). Les requêtes HTTP ordinaires reçoivent 404.

## Messages

Par défaut, chaque trame texte contient un objet JSON. Les commandes du client portent un `id` sous forme de chaîne.

Avec `&replay=jsonl`, le serveur peut réunir dans une trame de relecture jusqu’à 64 messages `event` consécutifs, séparés par un saut de ligne (`LF`). Découpez la trame sur `LF` avant de décoder chaque objet JSON. Un ancien moteur ignore cette option et envoie toujours un seul objet. Les autres messages, notamment `result` et `live`, et tout le direct restent individuels.

Pour `send`, générez un UUID en minuscules par demande et conservez-le jusqu’à confirmation. Le moteur enregistre la demande sur disque avant l’accusé positif. L’événement `request_accepted` porte ce même `requestId`. Il peut précéder l’accusé. L’acceptation ne garantit pas l’achèvement.

Un renvoi avec le même UUID et le même texte dans la session ou une reprise de la même lignée retrouve le reçu. Si le tour est actif, le moteur confirme l’acceptation et laisse le tour se terminer. Au repos, il retourne le résultat enregistré ou signale une issue inconnue sans relancer le tour. Un autre texte sous le même identifiant est refusé. Les anciens identifiants locaux sont limités à la connexion courante. `steer` et `answer` restent éphémères.

| Client → moteur | Effet |
| --- | --- |
| `{"type":"send","id":"a","text":"Bonjour"}` | Lance un tour du principal. Une autre demande pendant le tour reçoit « Une demande est déjà en cours. ». |
| `{"type":"steer","id":"s","text":"Conserve le contrat"}` | Ajoute une correction au tour actif du principal. L’accusé confirme la mise en attente. Le journal publie ensuite un `user_message` sous le même `turnId`. Un tour absent ou terminé provoque un refus. Une correction ou une réponse (`answer`) déjà acceptée et renvoyée avec le même UUID est seulement confirmée. |
| `{"type":"answer","id":"r","question":"q1","text":"2"}` | Répond à une question ouverte pendant le tour. Le premier envoi valide gagne. Les autres reçoivent un accusé négatif. |
| `{"type":"background","id":"bg","agentId":"main","cellId":"cell-42"}` | Rend la main au modèle pour cette seule cellule de premier plan. Un clic tardif ou répété est sans effet et reçoit un refus. Le journal v1 publie `cell_backgrounded` avec les identifiants de la cellule. Le `tool_finished` qui suit clôt l’appel Pi. Seuls `cell_finished` ou `cell_error` clôturent alors le calcul, éventuellement après `turn_settled`. |
| `{"type":"interrupt","id":"b"}` | Interrompt le tour en cours et conserve l’historique et Python tant que la session reste utilisable. Au repos, l’interruption est sans effet. |

| Moteur → client | Champs et ordre |
| --- | --- |
| `hello` | `protocol: 1`, `schemaVersion: 1`, `sessionId`, `model`, `activity` (`idle`, `turn` ou `closed`). Premier message de la connexion. |
| `event` | `event` reprend l’objet d’`events.jsonl`. La relecture envoie les événements de `seq > since` dans l’ordre. Le direct suit la relecture. |
| `live` | `seq` vaut le dernier numéro d’événement relu ; si rien n’est relu, il reprend `since`, borné au dernier `seq` du journal (`0` pour un journal vide). Le client garde son dernier `seq` reçu dans une trame `event`. |
| `ack` | `id`, `ok` et, si `ok: false`, `reason`. Une commande invalide qui fournit un `id` est refusée de cette manière. |
| `error` | `reason` si le JSON ou l’identifiant est illisible ou absent. La connexion reste ouverte. |
| `result` | `turnId`, `ok` et `text` (réponse complète masquée) ou `reason` (échec). Si le principal a fait une remise structurée, le succès inclut aussi `task` (`status`, `artifact`, `checks`, `remaining`, avec chaînes masquées). Tous les clients reçoivent le résultat. En cas d’échec, le journal contient d’abord un événement `turn_failed` avec un extrait masqué de la raison. |
| `agent` | `agentId`, `event`. Événement Pi réduit pour la TUI, envoyé en direct après `live`. |
| `user` | Après `live`, `event` contient une notification (`type: "notification", text`), une question (`type: "question", id, text, options`, et `plugin` quand l’agent propose un serveur MCP) ou sa clôture (`type: "answered"` ou `"expired"`, `id`). |
| `trace` | `event`. Trace de session pour la TUI, envoyée en direct après `live`. |
| `closing` | `reason`, puis fermeture du WebSocket à l’arrêt normal du moteur. |

### Aparté éphémère (extension additive)

| Client → moteur | Effet |
| --- | --- |
| `{"type":"btw_open","id":"a","text":"Pourquoi ?"}` | Ouvre ou retrouve l’aparté de cette session. Le champ `text` est facultatif. Sans lui, aucun appel au modèle. |
| `{"type":"btw_send","id":"b","chat":"…","text":"Et ensuite ?"}` | Lance une réponse dans l’aparté indiqué. Un envoi concurrent ou un identifiant périmé est refusé. |
| `{"type":"btw_forward","id":"d","chat":"…","noteId":"…","text":"Vérifie SQLite"}` | Transmet directement le texte au principal. Ajouter `"reply":true` pour demander une réponse, même au repos. Générer un UUID minuscule par envoi et le conserver si l’accusé se perd. Réutiliser cet identifiant dans le même aparté avec le même texte et le même mode retrouve l’envoi. Changer de texte, de mode ou d’aparté avec cet identifiant est refusé. |
| `{"type":"btw_close","id":"c","chat":"…"}` | Arrête et efface l’aparté indiqué sans interrompre le principal. |

Le moteur accuse réception par `ack`. Les trames `btw` portent `chat` (UUID de l’aparté, ou `null` à la fermeture), `busy` et éventuellement `item` avec `role` (`user`, `assistant`, `queued`, `error`) et `text` masqué. Tous les clients de la session voient ces trames. Après `hello`, vider le fil local. Après `live`, le moteur renvoie l’aparté ouvert et ses messages depuis sa mémoire. Aucune de ces trames ne figure dans le journal.

Le Python de l’aparté reçoit `parent` lié par le moteur à la seule session mère. `await parent.status()` indique `session_id`, `activity` et `latest_seq`. `await parent.messages(after=0)` renvoie jusqu’à 20 messages publics avec `seq`, `role` et `text`. Ces numéros sont propres à l’aparté. `await parent.send("…")` met une note en attente pour le prochain appel normal du modèle principal. Le reçu Python contient `queued` et `id`. Répéter le même texte dans le même mode au cours de la même réponse de l’aparté retourne le même reçu. Une note laisse le principal au repos.

Avec `await parent.send("…", reply=True)`, l’aparté demande une réponse dans le fil principal. Si le principal est au repos, le moteur lance un tour marqué `turn_started` avec `origin` égal à `btw`, sans faux `user_message`. Si le principal est occupé, il peut traiter la demande au cours du tour. Une demande arrivée après sa dernière décision lance un tour après la sauvegarde. Le réveil ne se répète pas automatiquement après un échec.

Chaque transmission produit un élément `queued` avec `noteId` dans l’aparté et une trame `btw_delivery` avec `noteId`, `text` masqué et `status` initialement `queued` dans le fil principal. Mettre à jour le même message lorsque `status` passe à `delivered`. Cette confirmation intervient après une réponse normale du modèle principal (`stop` ou `toolUse`) dont le contexte contenait le message. Elle ne garantit pas l’exécution d’une consigne. Une panne ou une interruption avant confirmation conserve les messages pour le prochain appel normal. Les messages remis restent en contexte après les appels d’outils, puis disparaissent à la fin du tour. Le tableau JSON des messages en attente et déjà remis dans ce tour est limité à 32 768 unités UTF-16. Si le fournisseur refuse définitivement le contexte pour sa taille, seuls les messages inclus dans cet appel passent à `overflow` et quittent la file. Les messages arrivés pendant la génération attendent la décision suivante. Une compaction ne les consomme pas.

À la reconnexion, le moteur renvoie les derniers états de transmission à leur position initiale dans le fil, y compris pour les apartés fermés, sans les écrire dans le journal ni la reprise. Ces messages envoyés disparaissent à l’arrêt du moteur. Les questions et réponses privées de l’aparté ne sont jamais insérées dans le fil principal.

### Réglages (extension additive)

Ces commandes et ces trames s’ajoutent à la v1 sans changer `protocol`. Un moteur qui ne les offre pas répond « Réglages indisponibles sur ce moteur. » et un client plus ancien ignore les trames qu’il ne connaît pas.

| Client → moteur | Effet |
| --- | --- |
| `{"type":"settings","id":"a"}` | Relance les vérifications locales de la sandbox et renvoie une trame `settings` à ce client, puis l’accusé. |
| `{"type":"configure","id":"b","model":"openai/gpt-4.1","effort":"high"}` | Change le modèle, l’effort ou le seuil du compactage automatique du principal ou l’advisor (`model`, `effort`, `windowChoice`, `compactTarget`, `compactAt`, `advisor` : `provider/id` ou `off`, au moins un). Refusé pendant un tour. L’historique et Python sont conservés. |
| `{"type":"set_default","id":"c","model":"…","effort":"…"}` | Enregistre le modèle, l’effort, l’advisor (`advisor` : `provider/id` ou `off`) ou la fenêtre et le seuil (`windowChoice`, `compactTarget`, ancien `compactAt`) des prochaines sessions dans `preferences.json` du dossier des réglages. Une chaîne vide, ou un seuil à zéro, retire la préférence. `--model`, `PI_MODEL` et une reprise passent avant le modèle préféré ; `--effort` et une reprise, avant l’effort préféré ; une reprise, avant l’advisor préféré. |
| `{"type":"set_default","id":"i","childSandbox":"gondolin"}` | Enregistre `local` ou `gondolin` pour les prochains moteurs. Le profil actif reste inchangé. |
| `{"type":"set_favorite","id":"n","model":"openai/gpt-4.1","favorite":true}` | Ajoute le modèle aux favoris, ou l’en retire avec `false`, dans `favoriteModels` de `preferences.json`. Accepté pendant un tour. Un modèle inconnu du catalogue ne s’ajoute pas, mais se retire. La trame `settings` donne la liste dans `favoriteModels`, dans l’ordre des ajouts ; un moteur qui ne la publie pas ne garde pas de favoris. |
| `{"type":"sandbox_prepare","id":"j"}` | Installe le Python Linux et télécharge si nécessaire l’image Alpine. Une seule préparation par moteur, aucune pendant un test. L’accusé confirme le lancement. Le moteur actualise les réglages à la fin. |
| `{"type":"sandbox_cancel","id":"k"}` | Demande l’annulation de la préparation en cours. |
| `{"type":"sandbox_test","id":"l","profile":"gondolin"}` | Lance un enfant du profil indiqué, comme un vrai enfant de ce moteur, dans un dossier temporaire vide, et exécute une cellule. Un seul test à la fois, aucun pendant une préparation ; un test s’interrompt après 90 s. L’accusé confirme le lancement. Seul le demandeur reçoit `sandbox_testing` puis `sandbox_result`. |
| `{"type":"login","id":"d","provider":"openai"}` | Lance la connexion par navigateur. Les interfaces proposent `openai` (ChatGPT), `github-copilot`, qui envoie un code à recopier (`state: "code"`), et `ollama` ; `ollama` n’ouvre aucune page et aboutit, ou échoue avec sa raison, dès qu’Ollama a répondu ; `openai-codex` reste accepté. L’accusé confirme le lancement ; la suite arrive dans des trames `auth`. Une seule connexion à la fois. |
| `{"type":"login_input","id":"e","text":"…"}` | Répond à une saisie demandée par le fournisseur (trame `auth` d’état `prompt`). |
| `{"type":"login_cancel","id":"f"}` | Annule la connexion en cours. |
| `{"type":"logout","id":"g","provider":"openai"}` | Retire la connexion ou la clé enregistrée de ce fournisseur. Une clé d’environnement reste active. |
| `{"type":"set_key","id":"h","provider":"opencode-go","key":"…"}` | Interroge le fournisseur avec la clé, puis l’enregistre dans le stockage privé d’Octave (`auth.json`, `0600`). Une clé refusée n’est pas enregistrée et ne remplace pas la précédente. Tous les fournisseurs de méthode `key` en acceptent une ; `openai` la refuse. |

| Moteur → client | Champs |
| --- | --- |
| `settings` | `settings` : `model`, `effort` demandé, `advisor`, `originalAdvisor` (celui des sessions sans advisor préféré), `effectiveEffort`, `efforts` pris en charge, `available` et, s’il est faux, `reason` ; `providers` (`id`, `name`, `method` : `oauth`, `key` ou `local`, `connection` : `oauth`, `key`, `local`, `environment` ou `none`) ; `models` (`id`, `name`, `provider`, `connected`, `contextWindow`) ; `defaults` (`model`, `effort`, `advisor`, `windowChoice`, `compactTarget`, `compactAt`, `childSandbox`) ; `sandbox` et `compaction` (voir plus bas) ; `storage` (dossier des réglages). Envoyée à chaque client après `live`, puis à tous après chaque changement, avant l’accusé de la commande qui l’a provoqué. Les commandes longues de la sandbox sont acquittées dès leur lancement : leurs réglages actualisés suivent l’accusé. |
| `sandbox_progress` | `state` (`running`, `done` ou `failed`) et `message` affichable. `canceled: true` accompagne `failed` quand une page a annulé la préparation. Tous les clients reçoivent la progression. Un client qui rejoint le moteur pendant la préparation reçoit la dernière étape. |
| `sandbox_testing` | `request` et `profile` du test en cours. |
| `sandbox_result` | `request` (identifiant de commande), `profile` et `result`, qui contient soit `{ok:true,launchMs,readyMs}` (lancement, puis attente de Python en millisecondes), soit `{ok:false,error}`. |
| `auth` | `provider` et `state` : `url` (`url` à ouvrir), `code` (`url`, `code`), `info` (`message`), `prompt` (`message` et, pour un choix, `options` : `id`, `label` ; le client répond par `login_input` avec l’`id` choisi ou le texte demandé), `done`, `failed` (`reason`). Envoyée à tous les clients pendant une connexion. Un client qui arrive en cours de connexion reçoit de nouveau le lien et la saisie attendue. |

`settings.sandbox` contient `session` (profil fixé au démarrage), `default` (préférence `childSandbox` si enregistrée), `override` (valeur prioritaire de `OCTAVE_CHILD_SANDBOX` si définie) et `checks` (liste de `{id,label,ok,detail?}`). Sans variable ni préférence, le profil est `local`. Les vérifications `platform`, `project`, `guest`, `image`, `vmm` et `uv` ne lancent ni téléchargement ni VM. La préparation traite `guest` et `image`. Un moteur plus ancien peut omettre `sandbox`. Les opérations de diagnostic et de préparation sont indépendantes du tour. Les trames de progression et de résultat restent éphémères et ne sont jamais journalisées.

`configure` et `set_default` acceptent `windowChoice` (jetons ou `"max"`) et `compactTarget` (jetons ou pourcentage entier comme `"90%"`), indépendamment. Zéro rend le défaut pour le champ concerné. Les jetons vont de 10 000 à 10 000 000, les pourcentages de 1 à 100. `compactTarget` et `compactAt` s’excluent. Sans compaction, `configure` refuse les deux champs de seuil.

`settings.budget` (session) et `settings.defaultBudget` (prochaines sessions) indiquent le modèle, les choix, `defaultWindow`, `maxWindow` si connu, `window` effective, `enabled`, `net` en pourcentage, `automatic`, `compactAt` effectif et `limit` en jetons. `source`, `windowReason` et `compactReason` précisent si nécessaire l’origine et les plafonnements. Voir [la politique de contexte](compaction.md#sources-et-réserves).

Pour la compatibilité, `compactAt` est un nombre entier de jetons, 10 000 au moins ; zéro rend le seuil d’origine. Il abaisse le filet du compactage automatique sans réduire la fenêtre : la jauge garde la fenêtre du modèle, et l’invitation faite à l’agent suit dans la même proportion. Un seuil plus haut que celui d’origine (85 % de la fenêtre par défaut) est sans effet. Une session sans compaction refuse `configure` avec `compactAt`. `settings.compaction` porte `enabled`, `window` et, quand la compaction est active, `compactAt` (seuil en vigueur), `automatic` (seuil d’origine) et `chosen` (choix de la session, absent sans choix). Un moteur plus ancien ne publie pas ce champ et refuse `compactAt` seul par « Commande inconnue ou invalide. ».

Quand `settings.available` est faux, le moteur refuse les nouvelles demandes avec `settings.reason`. La consultation des reçus reste possible au repos. Une clé ou un jeton n’apparaît jamais dans une trame ni dans le journal : la clé reçue par `set_key` est ajoutée au masque dès son enregistrement. Après une reconnexion, l’issue d’une connexion par navigateur se lit dans la trame `settings` suivante.

Les trames `user` sont éphémères et sans numéro de journal. À chaque connexion, le moteur renvoie les questions encore ouvertes après `live`. Les notifications passées ne sont pas rejouées. Un client peut répondre par un numéro d’option à partir de 1 ou un texte libre. Toutes les interfaces reçoivent la clôture avec l’identifiant. La valeur de la réponse est réservée au Python du principal. Tout contenu que l’agent affiche ou réutilise ensuite suit les règles habituelles du REPL.

`plugin` contient `server`, un `mcp.json` d’un seul serveur, et `reason`, la raison de l’agent si elle existe. Le moteur a refusé toute proposition contenant une clé en clair : `server` ne porte que des références comme `${API_KEY}`, laissées lisibles pour que la personne les remplisse. Seules les valeurs secrètes connues du moteur y sont masquées. Un client qui ignore `plugin` affiche `text` et `options` comme une question ordinaire ; `text` donne déjà l’adresse, les réglages et la raison. Répondre n’ajoute rien : l’ajout passe par le service local, à la demande de la personne.

Le client ignore les types de trame qu’il ne connaît pas. `event`, `live`, `ack` et `result` ont une forme stable dans la v1. `agent` et `trace` sont une extension additive à la v1. Leur contenu suit les besoins de la TUI et peut évoluer.

- `agent` relaie `agent_start`, `message_start`, `message_update`, `message_end`, `tool_execution_start` et `tool_execution_end`. Les messages d’assistant portent le rôle, les blocs texte, `usage` et `stopReason`. Les événements d’outil portent `toolName` et, à la fin, `isError`. Par agent, le moteur émet au plus un `message_update` toutes les 100 ms avec le dernier état du texte. `message_end` part immédiatement et remplace la mise à jour en attente.
- `trace` relaie l’observation de la session, dont les cellules, les délégations et les états des agents. Le contexte modèle et le payload fournisseur sont retirés. Parmi les requêtes hôte, seules `task.run`, `task.wait`, `task.collect`, `rlm.collect` et `rlm.wait` sont relayées, avec le seul nom de l’opération dans `event.data.type`.
- Les flux `stdout`, `stderr`, `result` et `display` transmettent des métadonnées. Le moteur émet au plus une trame de flux par agent toutes les 100 ms, avec les compteurs `receivedChars` (en unités UTF-16) et `fragments` cumulés par cellule et canal depuis le dernier envoi. `display` transmet les types MIME et compte ses fragments avec `receivedChars` à zéro. Si plusieurs couples cellule et canal sont concernés, les compteurs figurent dans `event.streams` de l’événement runtime.
- Le code de `cell_start` et de `repl_start` est limité à 4 096 unités UTF-16, mention de troncature comprise. Les extraits de sortie de `cell_end` et des autres traces d’exécution qui portent du texte sont aussi bornés à 4 096 unités UTF-16 pour les champs de sortie sélectionnés. Un champ abrégé garde son début et sa fin, avec une marque qui compte les unités de la capture non transmises ; `result.lost` compte, par canal, celles déjà perdues à la capture ; `error.traceback` arrive en un seul texte. Au-delà de 64 Kio en JSON UTF-8, le contenu de la trame `trace` est réduit à `{ type, agentId, cellId?, omitted: true, bytes }`, où `bytes` indique la taille avant cette réduction. La TUI ignore les traces ainsi réduites.

Les chaînes transmises dans ces deux trames passent par le masque du journal. Les copies retirent les fonctions et références aux objets du processus, réduisent les erreurs à leur message et coupent les cycles. Les sorties Python ainsi copiées sont réservées aux clients locaux authentifiés. Les trames `agent` et `trace` restent en mémoire le temps de l’envoi et sont perdues pendant une coupure. Le journal, les `result`, les `btw_delivery`, les `step_title` et les `cell_image` sont relus. Pendant le direct, un client dont la file dépasse 1 Mio, sans compter la relecture qu’il n’a pas fini de lire, peut être fermé avec le code 1008 (« Client trop lent. »).

`step_title` porte `agentId`, `seq` et `title` : le nom qu’un modèle a donné à son étape, c’est-à-dire la dernière ligne entièrement en gras de sa réflexion lisible (120 caractères au plus), et le numéro du journal à la fin de son message. Une fois le message fini, le moteur ne garde en mémoire que ce titre, jusqu’à son arrêt ; ni la réflexion ni le titre n’entrent au journal. La réflexion est masquée avant la lecture du titre, comme en direct. Si un arrêt ou un nouvel essai termine le message sans sa réflexion, le dernier titre reçu du modèle reste. Un `title` nul marque un message qui a réfléchi sans nommer son étape : ses cellules ne se rangent pas sous la précédente. La trame n’existe qu’en relecture, pour un message dont le client n’a pas forcément vu la fin : elle arrive après l’événement qui précédait le début de ce message, ou en tête de la relecture s’il avait commencé avant `since`. Un client qui a déjà traité, pour cet agent, un `message_end` ou un `step_title` à ce `seq` ou au-delà l’ignore. Avec `open: true`, le message est encore en cours : `seq` est alors son début, et `title` manque tant qu’il n’a rien donné à lire ; la suite arrive dans les trames `agent`. En direct, le titre se lit dans la trame `agent`.

`cell_image` porte `agentId`, `cellId`, `id`, `name`, `mimeType` et `data` : l’aperçu d’une image que cette cellule vient de joindre par `repl.image`. `mimeType` vaut `image/png` ou `image/jpeg`, et `data` contient les pixels en base64, réduits à 1 024 pixels par côté et moins de 128 Kio. `name` est le nom du fichier sans son dossier, masqué comme le journal ; les pixels ne peuvent pas l’être. L’aperçu est préparé après la réponse à Python : la trame peut suivre la fin de la cellule, et manque si la réduction échoue ou si trop d’images plus récentes attendent la leur. Le moteur garde les derniers aperçus en mémoire (4 Mio de base64 au plus) et les relit à leur place : après l’événement qui était le dernier au moment où ils ont été publiés, si son `seq` est supérieur ou égal à `since`. Ils n’entrent ni au journal, ni dans les trames `trace`. `id` croît avec les images du moteur ; un client ignore celui qu’il a déjà reçu.

Lorsqu’un message utilisateur interrompt `repl.wait`, seule la cellule qui attend émet `cell_finished` avec `status: "wait_interrupted"`. L’appel se termine avec `isError: false`, sans événement `python_error`. La cellule cible conserve son identifiant et son résultat reste récupérable.

Le journal borne ses extraits à 4 096 caractères. `python_activity` compte les fragments reçus sur `stdout`, `stderr` et `result` par agent, cellule et canal. Le premier fragment est inscrit immédiatement. Ensuite, le journal cumule les unités UTF-16 dans `receivedChars` et le nombre de fragments dans `fragments` pendant une fenêtre, puis écrit un seul événement. La fenêtre vaut un quart du temps écoulé depuis le premier fragment du flux, entre 100 ms et 10 s : un lecteur additionne les événements sans supposer leur rythme (voir [le journal de session](session-logs.md)). Le cumul est écrit en fin de fenêtre ou avant un marqueur de fin de la cellule (`cell_finished`, `cell_error`, `python_error`), la fin de l’agent (`agent_settled`) ou la fermeture du journal. Les fragments émis ultérieurement par une tâche Python détachée gardent l’attribution de leur cellule d’origine. `python_error` porte le type de l’exception dans `errorType`, masqué et borné à 120 caractères ; son texte et sa trace restent omis. `agent_settled` d’un worker en échec porte un extrait masqué de sa raison dans `error`.

Échecs du fournisseur (ajouts lisibles par un lecteur de `schemaVersion` 1) : le journal ne recopie jamais le message du fournisseur. Il garde une catégorie dans `category` (`rate_limit`, `server`, `network`, `timeout`, `auth`, `quota`, `invalid_request`, `context_overflow`, `unknown`) et, quand une réponse HTTP en portait un, son statut dans `httpStatus`. Un lecteur doit accepter une catégorie qu’il ne connaît pas.

| Événement | Champs ajoutés |
| --- | --- |
| `resume_checkpoint`, `resume_saved` | Publication intermédiaire ou de fin de tour. `turns`, `generation`, `state` (`complete` ou `partial`), compteurs et noms ignorés. |
| `resume_save_failed` | Une copie Python manquante porte `transcriptSaved: true`. Une publication en échec porte `state: "failed"` et le dernier tour durable. |
| `model_attempt` | Début effectif d’une tentative du transport. `provider`, `callId`, `purpose`, `rank` à partir de 1. |
| `model_retry` | Un nouvel essai est prévu pour l’appel `callId` (`purpose` : `agent` ou `compaction`) : `attempt` (rang, à partir de 1), `maxRetries`, `delayMs` (attente avant l’essai), `category`, `httpStatus?`. Aucun `model_started` ne suit : l’essai reste sous le même appel. |
| `assistant_message` en erreur | `error` dit la catégorie en clair (« Échec du fournisseur après 3 nouveaux essais : limite de débit (429). »), avec `category`, `httpStatus?` et `retries?` (nouveaux essais faits). Une erreur née hors de l’appel au fournisseur garde l’ancien texte, sans catégorie. |
| `agent_settled` d’un worker en échec | `category` et `httpStatus?` quand l’échec vient du fournisseur ; `error` le dit en clair et précise que le Python du worker est fermé. `phase` : étape en cours au moment de l’échec (`authorize`, `kernel`, `bootstrap`, `restore`, `resources`, `agent`, `shutdown`). `cause`, sauf échec du fournisseur : `name`, `code?` et `stack` (douze premiers cadres, sans la ligne du message) ; `message` seulement aux étapes `authorize` et `kernel`, où il vient de l’hôte, jamais plus tard, où il pourrait recopier une sortie Python ou une réponse du fournisseur ; pour un Python qui ne dit pas ready, `stage`, `elapsedMs` et `stderrChars`, la taille de stderr sans son contenu. Message et pile sont des extraits masqués. |
| `decision_finished` | Un appel `decide` terminé, pour le principal, un worker ou une branche (`agentId`) : `model` (`provider/id`), `questions` (nombre), `stateChars` (longueur du JSON de l’état), `durationMs`, `status` (`done` ou `error`), `usage?` (compteurs et `cost.total`), `cellId?` (cellule appelante), `error?` (extrait masqué d’une phrase fixe : le message du fournisseur reste réservé au Python de l’agent). Jamais l’état, les instructions, les critères ni les réponses. Un refus avant l’appel (forme, modèle de chat) n’en produit pas. |
| `kernel_started` | Python d’un worker prêt : `sandbox`, le profil des enfants (`local`, `gondolin`…), `launchMs` (création du processus ou de la VM) et `readyMs` (attente de ready, démarrage de la VM Gondolin compris), en millisecondes. Une VM Gondolin a 30 s pour dire ready, un Python local 5 s. |

La trame `trace` relaie `model_retry` avec les mêmes champs, le statut sous `status`.

Les trames `result`, avec leur éventuel champ `task`, restent en mémoire pendant la vie du moteur. À la relecture, chaque résultat suit immédiatement l’événement qui était le dernier au moment où il a été produit. Il est rejoué si cet événement a un `seq` supérieur ou égal à `since`. Le client dédoublonne les `result` par `turnId`.

Pour arrêter le moteur, envoyez SIGINT (Ctrl+C dans son terminal) ou SIGTERM (`kill` du `pid` d’`engine.json`). Le moteur termine le journal, ferme la session et supprime le fichier de connexion. Il quitte avec le code 130 ou 143 respectivement. Fermer son terminal l’arrête de même, avec le code 129. Un moteur dont les deux sorties vont dans un fichier, comme avec `nohup`, continue.

### Variables Python (extension additive)

Un moteur qui offre l’inspection accepte trois commandes de plus. Une lecture exécute une cellule interne dans le Python de l’agent : elle n’est ni numérotée, ni tracée, ni inscrite au journal, et n’appelle pas le modèle. Pendant un tour, `variables` et `variable` sont refusées (« Inspection disponible au repos, après la réponse. ») ; `watch_variables` les remplace pour la liste.

- `{ type: "variables", id, agentId }` répond `{ type: "variables", request, agentId, snapshot }` : `snapshot` porte `variables` (au plus 64 `{ name, type, preview }`, noms en `_` exclus, aperçus bornés sans exécuter de code utilisateur), `omitted`, `closed` et `at`. Un worker fermé garde l’instantané pris à sa fermeture, avec `closed: true`.
- `{ type: "variable", id, agentId, name, path, offset }` répond `{ type: "variable", request, agentId, value }` : texte par tranches de 1 000 caractères, ou listes, tuples et dictionnaires par tranches de 25 éléments (`children`, `next`, `total`, `omitted`). `path` descend dans les éléments, huit niveaux au plus.

- `{ type: "watch_variables", id, agentId, on }` abonne (`on: true`) ou désabonne (`on: false`) le client aux variables d’un agent, principal ou worker, puis répond par un accusé. L’abonnement se prend à tout moment, y compris avant que le worker existe, et tombe avec la connexion. Tant qu’un client est abonné, le moteur lit les variables de cet agent à la fin de chacune de ses cellules, avant de rendre le résultat de l’outil à l’agent, et pousse à chaque abonné `{ type: "variables", request, agentId, snapshot, live: true }`, où `request` est l’`id` de son abonnement. Cette trame n’a pas d’accusé.

La réponse ne part qu’au client qui a posé la question, suivie de son accusé ; une trame `live` ne part qu’aux abonnés. Toutes passent par le masque du journal, et aucune n’y est inscrite. Un moteur sans inspection refuse ces commandes par accusé ; un moteur plus ancien refuse `watch_variables` comme une commande inconnue.

L’instantané en direct ne change rien pour l’agent : ni la numérotation des cellules, ni leurs sorties, ni `_`. Sans abonné, aucune cellule interne ne s’ajoute au tour. Il y a au plus un instantané par cellule ; s’il échoue, rien n’est poussé et le tour continue. La cellule suivante attend la fin de la lecture : moins d’une milliseconde en pratique, car elle est bornée à 64 noms et n’exécute aucun code de l’agent. Une lecture attend le Python 3 s au plus. Si une tâche de fond de l’agent le retient plus longtemps, elle est abandonnée sans rien interrompre : la commande est refusée, l’instantané en direct n’est pas poussé et le tour continue. Seul un arrêt interrompt une lecture attendue.

### Coordination de l’équipe (extension additive)

`{ type: "coordination", id }` répond au seul client demandeur `{ type: "coordination", request, coordination }`, masqué, puis l’accusé. La lecture porte sur l’état JavaScript de la session : elle n’exécute pas de Python et reste possible pendant un tour.

- `lots` : tableaux de lots, avec pour chaque lot `id`, `version`, `owner`, `state` (`available` ou `reserved`) et, s’il existe, un titre court tiré de `title` ou `titre` (120 caractères au plus). Aucune autre donnée de lot.
- `spaces` : noms et versions des espaces partagés classiques, sans leurs valeurs.
- `access` : droits délégués à chaque worker (`read`, `append`, `write`). Le principal écrit partout.
- `messages`, `progress` : messages `team` et progressions du tour en cours. La lecture ne marque rien comme lu.
- `reminders` : rappels en attente par agent, comme `reminder.list`.

Messages, progressions et rappels vivent le temps d’un tour.

### Échéances et événements (extension additive)

| Client → moteur | Effet |
| --- | --- |
| `{ type: "schedules", id }` | Répond au seul client demandeur `{ type: "schedules", request, schedules, events, eventCount }`, masqué, puis l’accusé. |
| `{ type: "schedule_cancel", id, schedule }` | Annule l’échéance `schedule` et son occurrence en attente, sans accord de l’agent. Refus si elle n’existe plus. |

Les deux commandes n’exécutent pas de Python et restent possibles pendant un tour. `schedules` contient `{ id, text, next, createdAt, ifActive, ifIdle }` avec `at`, ou `cron` et `tz`. `events` contient les 50 plus anciens événements en attente : `{ id, source, at, text, ifActive, ifIdle }`. `eventCount` donne leur nombre total. Un texte est coupé après 1 000 caractères et finit alors par `…`. Une session sans enregistrement ou fermée répond par un refus.

Au repos, un événement ouvre un tour ordinaire, avec son `result`. Si ce tour échoue avant toute réponse du modèle, l’événement revient dans `events` et ouvre plus tard un autre tour, avec un autre `turnId`. Pendant l’appel, il n’est pas dans `events`, mais `schedule_cancel` empêche encore un nouvel essai. Dans le journal, `turn_started` porte `origin` égal à `event`. `event_wake` suit, avec `events` (`eventId`, `source`) et `count`, sans `user_message` ni texte. [Règles et contrat de fichiers](evenements.md).

### Contexte du principal (extension additive)

`{ type: "context", id }` répond au seul client demandeur `{ type: "context", request, context }`, puis l’accusé. Comme la coordination, la lecture porte sur l’état JavaScript de la session : elle n’exécute pas de Python et reste possible pendant un tour. Un moteur qui ne l’offre pas refuse par accusé. La trame ne porte que des compteurs, jamais un texte de l’invite, d’un message ou d’une sortie.

- `tokens`, `window`, `percent`, `source` : la jauge, comme dans l’événement `context_gauge`. `source` vaut `usage` quand le total vient de l’usage du fournisseur au dernier appel, complété par l’estimation des messages ajoutés depuis ; `estimate` sinon. Sans compaction, le total est la somme des portions et la fenêtre celle du modèle.
- `parts` : une entrée par portion, dans cet ordre : `system` (invite), `tools` (définitions d’outils), `user`, `assistant` (texte), `thinking` (raisonnement), `tool_calls`, `tool_results`, `summary` (synthèse de compaction et son état Python). Chacune a `tokens` et `count` (messages, blocs ou outils). Les `tokens` sont estimés : unités UTF-16 du JSON ÷ 4, sans tokenizer, comme la compaction. Leur somme peut différer du total mesuré ; le client les ramène au total s’il veut une répartition cohérente.
- `compaction` : `enabled` et, quand elle est active, `compactAt` (seuil en vigueur) et `compacted` (messages que la synthèse remplace).

La mesure porte sur ce qui est renvoyé au modèle : la projection de compaction, pas l’historique entier. Ce que l’hôte ajoute à chaque appel (environnement, avis, images jointes) n’y figure pas.

### Demande de compaction (extension additive)

`{ type: "compact", id, instructions? }` demande une synthèse du contexte du principal au nom de l’utilisateur, avec une consigne facultative de 2 000 caractères au plus. La demande ne change que l’état JavaScript de la session : elle est acceptée au repos comme pendant un tour, et la synthèse a lieu au prochain appel du principal, comme `await compaction.compact(...)`. L’accusé positif dit seulement que la demande est enregistrée ; une nouvelle demande remplace celle qui attend. L’issue arrive par le journal : `compaction_finished` ou `compaction_refused`, avec `trigger: "user"`. Le moteur refuse par accusé une session fermée, une session lancée avec `--compaction off` (« Compaction désactivée pour cette session. ») et une consigne trop longue ; un moteur sans cette capacité répond « Compaction indisponible sur ce moteur. », un moteur plus ancien la refuse comme une commande inconnue. La consigne n’entre ni dans le journal ni dans une trame ; seule l’archive privée de compaction la garde, masquée.

### Filtre global des workers

La commande `set_worker_filter` transporte `id`, la liste `allow` ou `null`, le booléen `crossProvider` et `expected`. Ce dernier contient les valeurs de `allow` et `crossProvider` au début de la modification. Le moteur compare ces valeurs sous verrou avant de remplacer le fichier personnel. Une divergence entraîne un refus et une nouvelle publication des réglages.

### Analytique du fournisseur (extension additive)

`{ type: "provider_usage", id }` répond au seul client demandeur `{ type: "provider_usage", request, usage }`, masqué, puis l’accusé. La lecture porte sur la mémoire du moteur, n’appelle pas le modèle, n’exécute pas de Python et reste possible pendant un tour. Elle ajoute un seul appel réseau : quand un accès `opencode-go` est configuré, le moteur interroge le point d’usage d’OpenCode Go (`GET https://opencode.ai/inference/go/v1/usage`, en-tête `Authorization: Bearer` avec la clé qu’il détient, délai de 3 secondes, sans redirection), au plus une fois toutes les 60 secondes pour tous les clients, échec compris ; entre deux, la lecture gardée est resservie. Le routage automatique des workers peut aussi déclencher cette lecture pour OpenCode Go, avec le même cache. Aucun point d’usage n’est appelé pour `openai`. Le résultat arrive dans `usage.providers[].quota` : `{ source: "usage-endpoint", at, windows, reason? }`, où `windows` porte les fenêtres `go:rolling` (« 5 heures »), `go:weekly` (« Semaine ») et `go:monthly` (« Mois ») avec `usedPercent`, `resetsAt` et `exhausted: true` quand le fournisseur dit la limite atteinte. Un échec ne refuse pas la commande : `windows` est vide et `reason` porte une phrase fixe (« Quotas indisponibles : clé refusée » pour 401, « hors abonnement » pour 403, « réponse <statut> » pour un autre statut, « réponse illisible », « fournisseur injoignable »). La clé n’entre dans aucune trame ; rien de la réponse du fournisseur n’est recopié hors des champs validés. La trame part quand la lecture est finie, au client encore connecté. Un moteur qui ne l’offre pas refuse par accusé (« Analytique du fournisseur indisponible sur ce moteur. ») ; un moteur plus ancien la refuse comme une commande inconnue. Rien n’entre dans le journal.

`usage.providers` a une entrée par fournisseur dont le moteur a reçu une réponse ou terminé un appel depuis son lancement : `id`, `models` et, si une réponse portait des en-têtes de limite, `limits`.

- `planLimit` (facultatif, `openai`) : `plan-or-app` ou `workspace` après un refus explicite du plan ChatGPT ou de l’espace de travail, même en fin de flux. Le prochain appel réussi ou le changement de connexion l’efface. Aucun message d’erreur, pourcentage ni délai n’est déduit de ce signal.
- `limits` : `at` (heure de la réponse), `status` (son statut HTTP, refus compris), `windows` et `other`. Une fenêtre en pourcentage omise lors d’une mise à jour partielle conserve sa propre date dans `observedAt`. Une réponse sans fenêtre reconnue garde les fenêtres précédentes, leur `at` et leur `status`, et ne remplace que `other`.
- `windows` : une entrée par fenêtre reconnue, avec `id`, `label`, `unit` (`requests`, `tokens` ou `percent`) et, seulement s’ils sont annoncés et lisibles, `limit`, `remaining`, `usedPercent`, `windowMinutes`, `resetsAt` (heure ISO). Deux familles sont reconnues :
  - `x-ratelimit-limit-*`, `x-ratelimit-remaining-*`, `x-ratelimit-reset-*` pour `requests`, `tokens` et `project-tokens` ([limites de débit d’OpenAI](https://developers.openai.com/api/docs/guides/rate-limits)). Le délai de remise à zéro (`1s`, `6m0s`) est ajouté à l’heure de la réponse.
  - `x-<famille>-primary-*` et `x-<famille>-secondary-*`, suffixes `used-percent`, `window-minutes`, `reset-at` (secondes Unix), et `x-<famille>-limit-name`, tels que les lit le client Codex d’OpenAI (`codex-rs/codex-api/src/rate_limits.rs`). Le libellé vient de `window-minutes` ; sans lui, la fenêtre s’appelle « Fenêtre principale » ou « Fenêtre secondaire ».
- `other` : au plus 16 en-têtes de limite non rangés (`name` en minuscules, 64 caractères au plus ; `value`, 80 caractères au plus), triés par nom. Y entrent les noms qui parlent d’une limite (`ratelimit`, `rate-limit`, `quota`, `retry-after`, `credits`, `allowance`…) et les en-têtes reconnus dont la valeur est illisible. Tout autre en-tête est jeté à la réception. Un nom d’autorisation, de cookie, de clé, de session, d’identifiant de requête, de compte, d’organisation ou de personne n’est jamais gardé, même s’il parle d’une limite.
- `models` : par modèle, `model`, `calls` et les jetons `input` (hors cache), `output`, `cacheRead`, `cacheWrite`, tirés de l’usage que le fournisseur rend à la fin de chaque appel. Le principal, les sous-agents et la compaction y sont comptés. Un usage absent ou illisible compte l’appel sans jeton.

### Branches isolées (extension additive)

Un worker lancé avec `workspace="isolated"` travaille dans une copie Git temporaire. Pendant le tour, trois commandes la rendent visible aux clients :

- `{ type: "branches", id }` répond `{ type: "branches", request, branches }` : pour chaque branche encore ouverte, `id`, `name`, `running` et `status` (statut de la remise quand elle est faite).
- `{ type: "branch_diff", id, agentId }` répond `{ type: "branch_diff", request, agentId, patch, truncated }` : le diff Git de la branche avec son point de départ, masqué puis coupé à 256 Kio (`truncated`). Possible pendant que la branche travaille.
- `{ type: "branch_settle", id, agentId, action }` intègre (`merge`) ou abandonne (`discard`) une branche terminée, avec les mêmes contrôles que `task.merge` et `task.discard` : refus pendant que la branche travaille, après l’arrêt du tour, ou pour un worker gardé pour une relance ; attente de la fermeture de son Python. Un conflit refuse l’intégration et garde la branche. L’agent qui demande ensuite la même opération apprend que la branche a été réglée depuis l’interface.

Les réponses ne partent qu’au client demandeur, masquées. Le journal inscrit `branch_settled` (`action`, `source: "interface"`), jamais le diff. Les branches disparaissent à la fin du tour.

## Exemple abrégé

```text
moteur → client  {"type":"hello","protocol":1,"schemaVersion":1,"sessionId":"abc","model":"openai/gpt-4.1-mini","activity":"idle"}
moteur → client  … événements relus …
moteur → client  {"type":"live","seq":5}
client → moteur  {"type":"send","id":"a","text":"Bonjour"}
moteur → client  {"type":"ack","id":"a","ok":true}
moteur → client  … événements du tour abc:1 jusqu’à turn_settled …
moteur → client  {"type":"result","turnId":"abc:1","ok":true,"text":"Bonjour !"}
```
