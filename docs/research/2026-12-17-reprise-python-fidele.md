# Reprise de session : ce que le Python perd et comment le garder

Recherche du 17 décembre 2026. Question posée : comment persister tout l'environnement du REPL Python pour une reprise de session parfaite. Les sections jusqu'à « Ordre proposé » décrivent l'état d'avant la modification ; ce qui a été fait est dans [Suite donnée le 17 décembre](#suite-donnée-le-17-décembre).

## Verdict

Sur macOS, aucune reprise ne peut rendre « parfait » ce qui est vivant (sockets, threads, processus, générateurs suspendus) après la mort du kernel. Aucun outil natif n'y sauvegarde un processus : CRIU et DMTCP sont réservés à Linux (voir la note de recherche du 10 décembre sur l'état des processus, non versionnée). Deux objectifs restent atteignables :

1. **Ne pas tuer le kernel.** C'est la seule voie qui garde l'état vivant à l'identique. `--serve` le fait déjà tant que le moteur tourne.
2. **Une reprise à froid fidèle pour tout ce qui est une donnée, et franche pour le reste.**

Aujourd'hui la reprise à froid échoue de trois façons. La plus grave est **silencieuse** : le kernel annonce `restored: 54, failed: []` alors que des objets reviennent faux. Les méthodes d'une classe définie en cellule lisent et écrivent une copie figée des globales. `isinstance(p, Point)` devient faux. Une même fonction rangée dans une liste devient un autre objet. Les deux autres façons sont connues : des variables sont écartées et signalées, et l'état hors namespace n'est jamais sauvegardé.

L'ordre proposé :

1. Corriger les pertes silencieuses : regrouper les variables liées comme le fait Kishu, **et** rattacher au namespace vivant les méthodes de `__main__` avec une mémoire partagée par groupe. Le prototype local ne valide que le regroupement.
2. Réduire le coût de la sauvegarde, payé après chaque lot d'outils.
3. Sauvegarder le contexte du processus : dossier courant, environnement, `sys.path`, aléa, dossier temporaire.

## Fonctionnement actuel (faits vérifiés dans le dépôt)

- **Quand.** Une copie complète du namespace est faite après chaque lot d'appels d'outils, avant l'appel suivant au modèle ([session.ts:278](../../src/session.ts#L278), [repl-tool.ts:239](../../src/repl-tool.ts#L239)). Elle est refaite en fin de tour ([session.ts:584](../../src/session.ts#L584)). La fréquence vient de `OCTAVE_CHECKPOINT_EVERY`, qui vaut 1 par défaut ([cli.ts:135](../../src/cli.ts#L135)). La copie est synchrone et entière, sans incrément.
- **Quoi.** [`harness_fork.snapshot_for_resume`](https://github.com/DabiK/octave/blob/dbe13a9da/python/harness_fork.py#L37) appelle [`_snapshot_state`](https://github.com/DabiK/octave/blob/dbe13a9da/python/rlm/repl.py#L962). Chaque variable publique y est sérialisée **à part**, avec `dill` en `recurse=True`. Une variable est limitée à 16 Mio et l'ensemble à 256 Mio ([repl.py:41](https://github.com/DabiK/octave/blob/dbe13a9da/python/rlm/repl.py#L41)). Les noms qui commencent par `_` sont exclus, comme ceux de [`_ALWAYS_SKIP`](https://github.com/DabiK/octave/blob/dbe13a9da/python/rlm/repl.py#L60). Les noms privés sont ajoutés au manifeste comme « non sauvegardés » ([harness_fork.py:52](https://github.com/DabiK/octave/blob/dbe13a9da/python/harness_fork.py#L52)).
- **Où.** `resume/<génération>/` contient `python/state.bin`, `python/manifest.json`, `transcript.json`, `history.json` (les 64 dernières sorties de cellules) et `integrity.json`. Les pointeurs `current.json` et `previous.json` désignent les générations. `previous.json` ne retient qu'une copie « complète », c'est-à-dire sans aucun nom écarté ([session-resume.ts:274](../../src/session-resume.ts#L274), [:450](../../src/session-resume.ts#L450)).
- **Restauration.** Un kernel neuf exécute [`_restore_state`](https://github.com/DabiK/octave/blob/dbe13a9da/python/rlm/repl.py#L1313). [`_revive_with_live_globals`](https://github.com/DabiK/octave/blob/dbe13a9da/python/rlm/repl.py#L1127) rattache ensuite les fonctions de `__main__` au namespace vivant, puis les façades sont réinstallées. L'avis donné au modèle précise : « Les workers, checkpoints et l'espace partagé de la session précédente sont fermés » ([session.ts:350](../../src/session.ts#L350)).
- **Fermeture du kernel.** Le kernel a son propre dossier (`TMPDIR`, `XDG_CACHE/CONFIG/DATA/STATE_HOME`), supprimé à la fermeture ([kernel-environment.ts:34](../../src/kernel-environment.ts#L34), [:64](../../src/kernel-environment.ts#L64)). Les groupes de processus journalisés sont tués ([kernel-environment.ts:44](../../src/kernel-environment.ts#L44)) et la session Playwright est fermée ([python-runtime.ts:124](../../src/python-runtime.ts#L124)).
- **Moteur détaché.** `--serve` garde le kernel vivant quand un client se ferme ([moteur-detache.test.ts](../../tests/moteur-detache.test.ts)). La reprise depuis le disque ne sert donc qu'après l'arrêt ou la mort de l'hôte.
- **Runtime.** `python/rlm/repl.py` appartient au dépôt depuis le 16 décembre et peut être modifié comme le reste ([PROVENANCE.md](../../python/rlm/PROVENANCE.md)).

## Expérience locale

L'expérience utilise un vrai kernel Octave piloté par `PythonRuntime`, avec CPython 3.14.2 et dill 0.4.1 sous Darwin. Une cellule crée une quarantaine d'objets, `snapshot_for_resume` les sauvegarde, puis le kernel est fermé. Un kernel neuf restaure, et une cellule vérifie chaque objet. Limite : c'est un `PythonRuntime` nu, sans `AgentSession` ni façades.

### Classe A — revient faux, sans aucun signal

Le rapport de restauration annonçait `{"restored": 54, "failed": []}`.

| Objet | Avant la fermeture | Après la reprise |
|---|---|---|
| `alias = shared_list` | `alias is shared_list` vrai | **faux** : deux listes indépendantes |
| `holder = {"child": node}` | `holder["child"] is node` vrai | **faux** |
| `p = Point(3, 4)`, `Point` défini en cellule | `isinstance(p, Point)` vrai | **faux** : `p` porte sa propre copie de la classe |
| `class S` dont les méthodes lisent `limit`, appellent `helper()` et font `global k; k += 1` | méthodes liées au namespace | **liées à une copie figée** : après `limit = 99` et une nouvelle définition de `helper`, `s.get()` rend toujours `10` et `s.call()` l'ancien `helper`. `s.bump()` rend `1` mais `k` reste `0`. `S.get.__globals__ is globals()` est faux |
| `def f(): ...` puis `handlers = [f]` et `reg = {"f": f}` | un seul objet | **trois objets** : `handlers[0] is f`, `reg["f"] is f` et `handlers[0] is reg["f"]` sont faux |
| `fib`, décorée par `@lru_cache` | 31 entrées | cache vide |
| `proc = subprocess.Popen(["sleep", "30"])` | vivant | le processus **survit** à la fermeture, orphelin. L'objet restauré dit `poll() == 0`, c'est-à-dire terminé avec succès, et ne peut plus l'atteindre |
| `ref = weakref.ref(p)` | vivant | `ref()` renvoie `None` |
| `err`, exception attrapée | traceback présent | traceback perdu |
| `fh = open("notes.txt", "w")` | ouvert | stub fermé, choix délibéré ([repl.py:1261](https://github.com/DabiK/octave/blob/dbe13a9da/python/rlm/repl.py#L1261)) |
| `def f(): return len(big)` avec `big` de 10 Mio | — | restaurée et rattachée au namespace, mais `state.bin` pèse 20 Mio : `recurse=True` copie `big` dans l'enregistrement de `f` |

Il y a deux causes.

- **Chaque nom est sérialisé séparément.** Deux noms qui partagent un objet reçoivent deux copies, et une classe définie en cellule est copiée dans chaque instance.
- **`_revive_with_live_globals` est incomplet.** Il est appelé nom par nom avec une mémoire neuve, et reconstruit chaque fonction de `__main__` en un nouvel objet. Il laisse intactes les classes et leurs méthodes, qui gardent les globales désérialisées au lieu du namespace vivant.

### Classe B — écarté et signalé à la reprise

| Objet | Raison inscrite au manifeste |
|---|---|
| générateur avancé | `cannot pickle 'generator' object` |
| `itertools.count` | `cannot pickle 'itertools.count' object` (Python 3.14 ne sérialise plus `itertools`) |
| `socket.socket` | `cannot pickle 'socket' object` |
| `sqlite3.connect(":memory:")` | `cannot pickle 'sqlite3.Connection' object`, la base en mémoire est perdue |
| `threading.Thread` | `cannot pickle '_contextvars.ContextVar' object` |
| `asyncio.Future` | `cannot pickle '_asyncio.Future' object` |
| `bytes` de 20 Mio | dépasse la limite de 16 Mio par variable |
| `f` qui lit une globale de 20 Mio | **`f` est aussi écartée** pour la même limite, à cause de sa globale |
| `_private_var`, `_i` (variable de boucle), `__warningregistry__` | « nom privé » |
| objets `Job`, espace partagé, `user` | lecture du code, non mesurée : leur `__reduce__` refuse la copie ([harness_process.py:16](../../python/harness_process.py#L16), [harness_shared.py:111](../../python/harness_shared.py#L111), [harness_user.py:10](../../python/harness_user.py#L10)) |
| poignées de `task.spawn` / `task.fork` | **non examiné** : `harness_task.py` ne définit aucun `__reduce__`, et les workers sont fermés à la reprise |

**Mesuré :** un seul `warnings.warn(...)` dans une cellule crée `__warningregistry__` dans `__main__`, et une boucle `for _i in ...` crée `_i`. Les deux apparaissent au manifeste comme « nom privé ».

**Lecture du code, non mesuré :** une génération qui écarte un nom n'est pas « complète ». Toutes les générations suivantes sont donc « partielles », et `previous.json` reste sur la dernière copie complète, qui peut être très ancienne. L'avis de reprise renvoie alors vers `--resume <id>@complete` alors que rien d'utile ne manque.

### Classe C — hors du namespace, jamais sauvegardé

| État | Après la reprise |
|---|---|
| `os.chdir("sub")` | dossier de lancement |
| `os.environ["MY_FLAG"] = "1"` | absent |
| `sys.path.append(...)` | absent |
| `json.custom_flag = ...` (attribut posé sur un module importé) | absent |
| graine et état de `random` | perdus : la valeur suivante attendue n'est pas celle obtenue |
| fichier créé par `tempfile.mkdtemp()` | supprimé avec le dossier du kernel |
| processus lancés par `bash()` ou `process`, navigateur Playwright | arrêtés à la fermeture (lecture du code) |
| processus lancés par `subprocess.Popen` | orphelins, toujours vivants, injoignables (mesuré avec `kill -0`) |
| workers, checkpoints de fork, espace partagé | fermés (avis de reprise) |

Ce qui revient correctement : nombres, chaînes, conteneurs, `datetime`, `Decimal`, `Path`, regex compilées, cycles internes à une variable, fonctions, closures, lambdas, dataclasses, `namedtuple`, itérateur de liste à sa position, verrou (recréé neuf ; l'état verrouillé n'a pas été testé), modules importés sous un alias (réimportés). Une fonction qui modifie une globale agit bien sur le namespace vivant.

### Coût de la sauvegarde

Charge mesurée : 10 variables, chacune une liste de N petits dictionnaires Python, plus un `bytes` de N Mo. Ce sont des objets Python purs ; numpy et pandas ne sont pas installés dans `.venv`.

| N par variable | `state.bin` | sauvegarde | restauration |
|---|---|---|---|
| 10 000 | 4,6 Mio | 0,64 s | 0,11 s |
| 40 000 | 18,8 Mio | 2,4 s | 0,42 s |
| 120 000 | 58 Mio | 7,3 s | 1,3 s |

Avec le réglage par défaut, ce coût est payé **après chaque lot d'outils**, sur le chemin critique de l'agent. Sur une liste de 120 000 dictionnaires (4,2 Mio), `dill.dumps` prend 543 ms et `pickle.dumps` (C, protocole 5) prend 15 ms. Le pickler de dill est écrit en Python.

### Prototype : regrouper les variables liées

Le prototype parcourt les références (`gc.get_referents`) depuis chaque nom. Il ne suit ni les modules, ni le namespace lui-même, ni les valeurs atomiques, ni les types venus d'autres modules. Les noms qui atteignent un même objet sont réunis dans un seul pickle.

- Groupes obtenus : `{Point, p}`, `{alias, shared_list}`, `{holder, node}`, `{f, rows}`, `{json}`, `{other, with_sock}`.
- Après rechargement : `alias is shared_list`, `holder["child"] is node` et `isinstance(p, Point)` sont vrais. `rows` n'est stocké qu'une fois.
- `with_sock` contient un socket : son groupe échoue, et le repli variable par variable n'écarte que `with_sock`.
- Le parcours de 120 017 objets prend 82 ms. Le dump `dill` de la même liste en prend 543.

C'est un prototype jouet. Il recharge avec `dill.loads` seul, **sans passer par `_revive_with_live_globals`**. Il ne prouve donc rien sur l'identité des fonctions ni sur les globales des méthodes. Il n'a été essayé ni sur numpy/pandas, ni sur des objets à `__slots__`, ni sur des extensions C, ni sur de très grands graphes.

## Littérature

- **ElasticNotebook** ([arXiv 2309.11083](https://arxiv.org/abs/2309.11083), Li et al.) juge la copie de toutes les variables et le checkpoint système peu fiables et dépendants de la plateforme. Il reconstruit la session en combinant des variables transférées et la réexécution de cellules, guidée par un graphe de dépendances entre variables et cellules.
- **Kishu** ([arXiv 2406.13856](https://arxiv.org/abs/2406.13856), Li et al.) fait des checkpoints incrémentaux au grain de la « co-variable » : il groupe les variables qui partagent des objets pour garder leurs dépendances, et restaure seulement la différence.
- Checkpoint de processus (CRIU, DMTCP, Waypoint, Firecracker) : voir la note de recherche du 10 décembre sur l'état des processus, non versionnée. Ces outils sont réservés à Linux ou exigent une VM.

## Pistes, par classe

### 0. Reprise à chaud : garder le kernel vivant

C'est la seule voie fidèle pour les sockets, threads, processus et générateurs. `--serve` couvre déjà la fermeture d'un client. Pour aller plus loin, il faudrait séparer la durée de vie du kernel de celle de l'hôte : un kernel détaché, rattachable par socket Unix, avec une durée d'inactivité maximale. Trois obstacles :

- le kernel se termine volontairement quand son propriétaire meurt ([repl.py:1811](https://github.com/DabiK/octave/blob/dbe13a9da/python/rlm/repl.py#L1811)) ;
- le protocole passe par stdin et stdout ;
- un redémarrage de la machine perd tout.

La sauvegarde sur disque reste donc nécessaire comme repli. C'est un lot d'architecture à part.

### A. Supprimer les pertes silencieuses (priorité)

1. **Co-variables dans `_snapshot_state` et rattachement complet dans `_restore_state`.**
   - À la sauvegarde, regrouper les noms liés, comme le prototype. Pour chaque groupe qui échoue, se replier variable par variable.
   - À la restauration, utiliser une seule mémoire de rattachement par groupe, voire pour toute la restauration, pour qu'une fonction reste un seul objet.
   - Rattacher aussi les méthodes des classes de `__main__` (fonctions dans `cls.__dict__`, `staticmethod`, `classmethod`, `property`) au namespace vivant.
   - Le format doit changer de version : les lecteurs continuent de lire les fichiers actuels.
2. **Ne plus rendre d'objets trompeurs.** Refuser la copie des objets qui représentent une ressource vivante (`Popen`, `weakref`), comme le fait déjà `Job`. Ils passent alors en classe B, signalés. Pour les objets restaurés mais modifiés (`lru_cache` vidé, traceback perdu, fichier en stub), ajouter une liste « restaurés modifiés » dans l'avis de reprise.
3. **Noms privés.** Le contrat actuel est testé. [reprise-apres-fermeture.test.ts:541](https://github.com/DabiK/octave/blob/dbe13a9da/tests/reprise-apres-fermeture.test.ts#L541) exige que `_secret` soit signalé et que l'avis dise « les noms qui commencent par _ ne sont jamais sauvegardés ». [:776](https://github.com/DabiK/octave/blob/dbe13a9da/tests/reprise-apres-fermeture.test.ts#L776) fixe le comportement de `@complete`. Le nom `_secret` suggère un choix de confidentialité. La voie la plus sûre : continuer de les exclure, sans qu'ils rendent la copie incomplète. `__warningregistry__` et les variables de boucle ne figeraient plus `previous.json`.

### B. Réduire ce qui est écarté

4. **Origine des noms perdus.** À la fin de chaque cellule, noter quelle cellule a lié chaque nom public, en comparant `id()`. Ces données vont dans le dossier privé de reprise, jamais dans `events.jsonl`. L'avis de reprise donne alors, pour chaque nom perdu, la cellule et son code, que le transcript contient déjà. Le modèle décide s'il la relance. C'est l'idée d'ElasticNotebook sans réexécution automatique : le dépôt refuse tout rejeu automatique, car les cellules ont des effets et lancent des tâches payantes.
5. **Recettes déclarées par l'agent (optionnel).** Une façade permettrait de dire comment recréer une ressource, par exemple `db = sqlite3.connect("base.sqlite")`. L'avis de reprise listerait ces recettes ; l'agent les exécute lui-même. À vérifier : `copyreg` est peut-être déjà utilisable pour cela depuis une cellule, puisque le pickler de dill consulte `copyreg.dispatch_table`.
6. **Grandes données.** Avec les co-variables, une globale n'est plus copiée dans chaque fonction qui la lit. Au-delà, on peut écrire les gros tampons à part (pickle protocole 5, tampons hors bande) au lieu d'écarter la variable à 16 Mio.

### C. Contexte du processus

7. **Contexte capturé avec le namespace.** Capturer le dossier courant, les variables d'environnement modifiées depuis le démarrage du kernel, les ajouts à `sys.path` et `random.getstate()`. Les restaurer avant le namespace. Ces valeurs peuvent contenir des secrets : elles restent dans le dossier privé de reprise, comme `state.bin`, et jamais dans le journal.
8. **Dossier temporaire de session.** Rattacher `TMPDIR` et les dossiers `XDG_*` à la session plutôt qu'au kernel, et les rendre au kernel suivant. Il faut alors une règle de nettoyage à la purge de la session.
9. **À vérifier : deux mécanismes du runtime que l'hôte n'utilise pas.**
   - `bash(persistent=True)` rattache les shells vivants au démarrage du kernel ([bash.py:1840](../../python/rlm/bash.py#L1840)). Il exige `RLM_SESSION_ID` et `PRIME_AGENT_CODING_AGENT_DIR`, que `src/` ne définit nulle part, et la fermeture tue de toute façon les groupes journalisés.
   - `_flush_final_snapshot` sauvegarde une dernière fois sur EOF ([repl.py:1485](https://github.com/DabiK/octave/blob/dbe13a9da/python/rlm/repl.py#L1485)). Sa cible n'est connue que par la requête de protocole `snapshot`, alors que l'hôte sauvegarde depuis une cellule.
10. **Attributs posés sur des modules importés :** pas de solution générale. C'est une limite à documenter dans l'avis.

### D. Coût

11. **pickle C pour les groupes de pures données.** Gain : environ 36 fois plus rapide sur la charge mesurée. pickle C n'échoue pas sur une classe de `__main__` : il l'écrit par référence, et l'erreur n'arrive qu'au chargement dans le kernel neuf. Un repli sur erreur ne suffit donc pas. Le choix doit venir du parcours du groupe : dès qu'une fonction ou une classe de `__main__` y apparaît, utiliser dill.
12. **Incrément.** Ne resérialiser que les groupes modifiés depuis la génération précédente (Kishu). Les autres sont repris tels quels.
13. **Hypothèse non testée :** sauvegarder dans un enfant `os.fork()` pendant que le kernel continue, comme le `BGSAVE` de Redis. Le fork d'un processus multithread est risqué sous macOS (même note du 10 décembre).

## Ordre proposé et tests

1. **A1 à A3.** Tests à écrire, qui échoueraient d'après les mesures ci-dessus :
   - « deux noms qui désignent le même objet le désignent encore après reprise » ;
   - « une instance reste instance de sa classe » ;
   - « une méthode lit et modifie les globales vivantes après reprise » ;
   - « une fonction rangée dans une liste reste la même fonction » ;
   - « un `Popen` n'est pas rendu comme terminé avec succès » ;
   - « un avertissement ne rend pas la copie incomplète ».

   A3 modifie un contrat testé : adapter le test 541 au lieu de le contourner.
2. **D11 et D12.** Mesurer avant et après sur la charge ci-dessus.
3. **C7 et C8.** Tests : « le dossier courant, l'environnement et `sys.path` reviennent » ; « un fichier du dossier temporaire survit à la reprise ».
4. **B4, puis B5 si l'usage le demande.**
5. **Reprise à chaud (0)**, lot d'architecture séparé.

## Suite donnée le 17 décembre

A1 est mis en œuvre, sans le regroupement que proposait le prototype.

**Version retenue : un pickle par nom, avec références persistantes.**

- **Ordre :** chaque nom est sérialisé à part, dans l'ordre du namespace, avec `dill` en `recurse=False`.
- **Liens :** un objet déjà sérialisé par un nom précédent est écrit comme une référence persistante vers lui (`persistent_id`). Ce n'est plus une copie, donc les liens tiennent sans regroupement.
- **Table d'identité réduite :** seuls la valeur d'un nom, les objets tenus par plus d'une référence et les cibles de références faibles y entrent. Un objet tenu par son seul parent n'est atteint par aucun autre nom. Le compte d'un objet à parent unique est étalonné à chaque sauvegarde.
- **Objets écrits dans chaque pickle :** atomes, modules, et classes et fonctions que `dill` retrouve par leur nom. Ils ne créent aucune dépendance entre noms.
- **Copies de secours :** un nom peut désigner l'intérieur d'un nom précédent qui pourrait échouer à la relecture, parce qu'il contient plus que des données, des valeurs d'une liste fermée de classes (dates, `Decimal`, chemins…) et des classes ou fonctions de la bibliothèque standard. Le fichier garde alors une copie des seuls objets que ce nom utilise. Si le nom précédent est perdu après la seconde passe, le suivant se relit avec cette copie.
- **Plus de rattachement après coup.** Une fonction de `__main__` est sérialisée avec une référence au namespace, et retrouve le namespace vivant au rechargement. `_revive_with_live_globals` est retiré.
- **Rechargement dans l'ordre.** Chaque nom est lié au namespace dès qu'il est chargé : une fonction de `__reduce__` ou un `__setstate__` trouve les noms précédents. Un nom n'échoue que si un objet qu'il atteint lui-même ne se relit pas.
- **Dossier de lancement :** il entre dans `sys.path` dès la restauration, qui précède le bootstrap. Les modules du projet s'importent donc déjà.
- **Échecs isolés.** Un nom qui ne se sérialise pas est écarté seul. Les noms qui dépassent le budget total sont écartés un à un, et les autres restent.
- **Retirés aussi :** les requêtes de protocole `snapshot`, `restore` et `list_names`, que l'hôte n'envoyait jamais, et la copie finale sur fin de stdin.
- **Ancien format :** une copie Python d'avant ce changement n'est plus relue. La conversation reprend, et la notice nomme toutes les variables comme non restaurées.

**Ce que deux relectures distinctes ont changé.** La première version regroupait les noms liés et sérialisait chaque groupe d'un seul tenant. Elle avait trois défauts :

- un objet partagé par hasard, comme `()`, ou le dict d'un module, liait des noms indépendants ;
- un groupe qui ne se relisait pas emportait tous ses noms ;
- le code exécuté au chargement ne trouvait pas les noms du même groupe.

Les références persistantes ont corrigé ces trois défauts, mais la deuxième relecture en a trouvé de nouveaux :

- **Propriété d'un objet :** un objet appartenait au premier nom qui l'atteignait. Si ce nom ne se relisait pas, les noms suivants qui désignaient cet objet tombaient aussi, même sans lien avec la cause. Les dataclasses partagent ainsi des objets internes de `reprlib` et de `dill` : une dataclass dont le module avait disparu emportait toutes les suivantes. Les copies de secours corrigent ce défaut.
- **Mémoire :** la sauvegarde gardait la mémoire de chaque pickle jusqu'à la fin. Son pic doublait, à 3,7 Gio contre 1,8 Gio sur `main`.

Une troisième relecture a confirmé ces corrections, puis trouvé quatre défauts :

- **Copie prise trop tôt :** la copie de secours était prise dès la première passe. Un nom dont le propriétaire ne se relisait qu'à la seconde passe gardait la copie, en silence. C'est le cas d'un agent qui réutilise un nom : `result = None` en tête, puis un `result` dont le `__setstate__` appelle un module importé plus loin. La copie n'est plus prise qu'à la seconde passe.
- **Seuil fragile :** le seuil du compteur de références était écrit en dur. Le même code, déplacé dans une fonction, charge la variable de boucle par référence empruntée sous 3.14, et chaque compte baisse de un : plus aucun objet intérieur n'était partagé. Le seuil est maintenant étalonné.
- **Référence faible :** `w = weakref.ref(cache['k'])` revenait morte, comme sur `main`.
- **Copies inutiles :** un `datetime` suffisait à rendre un nom « à risque ». Sur 150 000 lignes datées et cinq vues, les copies de secours pesaient 34,5 Mo sur 48,5 Mo.

La quatrième relecture a confirmé ces corrections, puis trouvé un défaut dans la dernière : toute la bibliothèque standard comptait comme sûre. Or une instance de certaines de ses classes se sauvegarde sans se relire, comme une `HTTPError` construite à la main. Son nom ne recevait plus de copie de secours, et des noms sans lien, qui partageaient avec elle la politique du module `email`, tombaient avec elle. Seules les valeurs d'une liste fermée de classes comptent maintenant comme sûres, avec les classes, fonctions et modules de la bibliothèque standard écrits par leur nom. Sur 86 objets de la bibliothèque standard, le balayage du relecteur ne trouve plus de nom voisin perdu.

**Mesures par le vrai chemin du kernel, sur la sonde de la section « Expérience locale » :**

- Identité des alias, `isinstance`, globales vivantes des méthodes, identité d'une fonction rangée dans des conteneurs, méthode liée d'une liste : tous corrects.
- Écartés et signalés : les mêmes noms qu'avant (générateur, `itertools.count`, socket, connexion `sqlite3`, thread, `Future`, variable de plus de 16 Mio).
- Restent faux sans signal : `Popen` (rendu `poll() == 0` alors que le processus vit encore, orphelin), le contenu d'un `lru_cache` (vidé), la trace d'une exception et le fichier ouvert (rendu fermé).

Les mesures ci-dessous ont été prises sur une machine chargée par d'autres processus, avec une charge moyenne de 6 à 8. Le temps écoulé d'un même essai y variait du simple au double. Le temps processeur, moins sensible à cette charge, sert donc de référence ; il varie encore de 10 à 20 % d'un essai à l'autre.

| 18 listes de 200 000 dicts, 157 Mo de pickle | `main` | après |
|---|---|---|
| sauvegarde, temps processeur (création des données comprise) | 26,9 à 32,7 s | 31,1 à 38,7 s |
| sauvegarde, pic de mémoire résidente | 1,80 Gio | 1,80 Gio |
| restauration, temps processeur | 7,5 s | 2,4 à 2,5 s |
| restauration, pic de mémoire résidente | 2,17 Gio | 2,17 Gio |

| 150 000 lignes avec un `datetime`, un index et sept vues | `main` | avant la troisième relecture | après |
|---|---|---|---|
| fichier | 37,9 Mo | 48,5 Mo | 14,0 Mo |
| sauvegarde, temps processeur | 8,2 s | 9,9 s | 2,5 s |
| pic de mémoire résidente | 350 Mo | 455 Mo | 304 Mo |

Sur `main`, chaque vue recopiait les lignes. Ici, elle les désigne.

Le surcoût de la sauvegarde vient de `persistent_id`, que le pickler Python de `dill` appelle pour chaque objet. Désactiver le ramasse-miettes pendant la sauvegarde n'y change rien.

**Limites connues :**

- **Classe qui se rencontre elle-même :** une telle classe ne se recharge pas pendant sa propre sérialisation. C'est le cas de `Base` quand un `__init_subclass__` range ses sous-classes dans une liste de `Base`. `dill` l'écrit alors par son nom, `__main__.Base`, qui n'existe pas encore au chargement. `Base`, ses sous-classes et leurs instances sont signalées non restaurées ; les autres noms reviennent.
- **Hooks de création de classe :** une classe de `__main__` est recréée au chargement, donc son `__init_subclass__` s'exécute de nouveau. S'il écrit dans un objet restauré, son effet y figure deux fois, sans signal : une liste `['Sub']` revient `['Sub', 'Sub']`. Ne pas exécuter ces hooks priverait les bibliothèques qui y enregistrent leurs classes d'un enregistrement que la reprise doit refaire.
- **Dict d'une instance :** `state = obj.__dict__` revient détaché de l'objet. C'est la sémantique de `pickle`, comme sur `main`.
- **Objet classé sûr qui échoue à la relecture :** le classement juge une valeur sur sa classe et le nom de son module, pas sur la façon dont elle se sérialise. La cinquième relecture l'a trompé dans trois cas fabriqués :
  - un réducteur posé par l'utilisateur sur une classe de la liste, qui ne relit pas sa propre sortie, quand cette sortie ne désigne que la bibliothèque standard : `copyreg.pickle(Fraction, lambda f: (Fraction, (f.numerator, 0)))`. Si la sortie appelle une fonction de `__main__`, le nom est classé à risque et ses voisins reviennent ;
  - un `__reduce__` remplacé sur une telle classe, avec le même défaut et la même condition : `uuid.UUID.__reduce__ = lambda self: (uuid.UUID, ("pas-un-uuid",))` ;
  - un module du projet qui porte le nom d'un module standard, placé avant lui dans `sys.path` puis importé avant le module standard. Ses classes et fonctions écrites par leur nom passent pour standard, et la reprise importe le vrai module. Les instances de ses classes, elles, restent à risque.

  Le nom propriétaire n'a alors pas de copie de secours. Un nom suivant qui désigne son intérieur tombe donc avec lui. L'avis de reprise les range tous deux dans « non restaurées », sans leur cause et sans rien qui les relie. Le lien peut ne pas se voir : `re.compile` rend le même motif depuis son cache, donc deux noms qui compilent le même motif le partagent. Un `pat = re.compile("a+")` sans rapport tombe ainsi avec une liste définie avant lui, qui contient ce motif et une `Fraction` au réducteur cassé.
- **Copie de secours :** elle ne rend que les objets qu'un nom suivant désigne. Deux noms qui désignent le même objet d'un nom en échec reçoivent chacun leur copie. Une copie qui ne tient plus dans le budget total est omise : le nom suivant échoue alors avec le précédent, et la notice le nomme sans dire pourquoi.

Les cas corrigés ont chacun leur test dans [reprise-apres-fermeture.test.ts](../../tests/reprise-apres-fermeture.test.ts). Les limites ci-dessus n'ont pas de test : elles ont été constatées par des sondes hors du dépôt.

## Limites de cette note

- Mesures faites sur un `PythonRuntime` nu, pas sur une `AgentSession` complète. Les façades sont jugées sur lecture du code ; les poignées de tâches n'ont pas été examinées.
- Les performances portent sur des objets Python purs ; numpy et pandas n'ont pas été mesurés.
- Le prototype de co-variables est un jouet.
- Les scripts de l'expérience sont restés dans le scratchpad de la session ; ils ne sont pas versionnés.
