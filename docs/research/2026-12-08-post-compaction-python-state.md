# Rappel des noms Python après compaction

Implémentation du 8 décembre 2026. Le modèle reçoit un snapshot borné des noms
publics de **son runtime vivant**, une fois après chaque nouvelle compaction
publiée. Le prompt système et l'outil unique `python_repl` restent inchangés.

```text
lot d'outils complet → synthèse validée → archive + publication atomique
                                                    ↓
                              checkpoint Python libre (sinon indisponible)
                                                    ↓
                             une cellule : clés publiques du vrai namespace
                                                    ↓
vue modèle : système + demande initiale + synthèse + dernière demande protégée
             + [python-state snapshot compact-N] + échanges récents complets
```

La notice suit les demandes protégées ; elle ne coupe aucune paire appel/résultat.
Elle décrit les noms **au moment de la compaction**, pas ceux du tour courant.
Les requêtes normales retransmettent la même notice sans nouvelle inspection.
Le cycle suivant remplace la notice et la synthèse dans la projection ; aucune
notice n'est ajoutée à l'historique Pi source ni à l'entrée du résumeur. Les
archives conservent les observations historiques, comme les autres traces.

## Reprise : état réellement supporté

Il n'existe pas de reprise d'une session terminée ni de restauration du namespace
depuis disque dans le harness actuel. `AgentSession.start()` appelle toujours
`PythonRuntime.start()`, qui lance un nouveau processus. `runTurn()` conserve
uniquement le processus vivant et ses objets entre deux demandes réussies.
`/new` ferme l'ancien et démarre un nouveau runtime. `--session` inspecte un
journal sans lancer Python. `compaction.read_json()` recharge des messages JSON
archivés, pas des variables sauvegardées.

Le runtime vendor expose des commandes `snapshot`/`restore`, mais le pont hôte
du harness ne les utilise pas. Leur présence upstream n'est donc pas une reprise
effective. Ce lot n'ajoute ni restauration, ni snapshot disque, ni hook de reprise,
ni compaction pour les enfants. Seul le principal possède déjà une compaction ;
son callback est lié explicitement à `session.runtime`.

## Inspection et limites

- `python/harness_python_state.py` reprend le principe sûr de l'inspection TUI :
  frame de la cellule appelante et copie du vrai dictionnaire. Il ne consulte
  que ses clés de type `str` exact, exclut les noms commençant par `_`, et trie
  selon l'ordre Python des chaînes. Aucun `repr`, type/description de valeur,
  attribut, propriété, méthode ou itération d'objet utilisateur n'est demandé.
  Les clés non chaînes et les sous-classes de `str` sont ignorées pour éviter
  l'exécution de leurs méthodes lors du filtrage/tri.
- Au plus 64 noms complets et 4096 caractères JSON ASCII (échappement Unicode
  compris), avec le nombre exact de noms publics omis. Les noms trop longs ne
  sont pas coupés : ils sont omis. Les noms privés ignorés ne font pas partie
  de ce compte. La notice complète est bornée à 4608 unités UTF-16 ; la politique
  existante d'expurgation des credentials s'applique aussi à cette notice.
- Le protocole upstream `list_names` est volontairement laissé intact : son
  résultat n'est pas borné, son filtre exclut certains noms publics réservés et
  emploie `isinstance(str)`, insuffisant pour éviter les méthodes de sous-classes.
  Aucune modification vendor ni copie de code Rust n'est nécessaire.
- La cellule d'inspection est refusée si une cellule ou un `host_request` est
  actif, y compris une requête provenant d'une tâche Python détachée. Le compteur
  hôte est libéré en `finally`. L'inspection dispose d'un délai local de 5 s et
  réutilise l'interruption native ; elle ne change pas les délais des modèles,
  les budgets d'appels/sorties, ni la délégation ou `task.finish`.
- La publication précède l'inspection. Une place conservatrice pour la notice
  sérialisée est contrôlée dans l'admission de la nouvelle projection avant la
  publication, sans interroger Python. `compaction_prepared.after` représente
  donc cette borne réservée ; le `model_input` suivant porte la vue effective.
- Un échec ou une indisponibilité donne une notice explicite d'indisponibilité,
  jamais une liste vide fabriquée. Aucun retry de listing n'est effectué pour
  cette publication. Une vraie annulation remonte à l'appelant ; après publication,
  le pointeur et la synthèse publiés restent valides avec le constat d'indisponibilité.
  Une compaction refusée ne lance aucune inspection ni nouveau rappel.
- Aucune variable n'est supprimée ou sérialisée. La cellule consomme un identifiant
  et un emplacement de sortie retenue comme les inspections locales existantes ;
  elle n'apparaît pas comme un nouvel appel d'outil modèle. Les tâches Python
  détachées peuvent modifier le namespace entre cellules : le snapshot décrit
  l'instant d'inspection à cette frontière, sans verrou global des objets.

Le concept événementiel vient de l'[audit Unharnessed](2026-12-08-unharnessed-variable-inventory.md)
(révision `ea68b19f9e4187877a9ff776c0245e27231947ec`). Le raccord utilise les
briques locales existantes ; aucun code upstream nouveau n'est copié, aucune
licence/provenance existante n'est modifiée. Le pruning 16 MiB n'est pas importé.

## Validation et traces

Baseline prise avant modification : copie des chemins existants et SHA-256 dans
`/tmp/harness-python-notice-start/manifest.json`, avec fichiers de départ sous ce
même dossier. Le dépôt n'a pas de HEAD et les sources sont non suivies ; la revue
emploie le diff explicite `/tmp/harness-python-notice.patch` contre cette copie.

La baseline ciblée passe (22 tests). La première suite complète compte 166 tests
réussis, 3 ignorés et un échec préexistant dans `tests/bench.test.ts:211`
(vérification ESRCH après fermeture d'un groupe de descendants) ; sa relance
isolée passe (12 tests). Aucun fichier de bench n'est modifié.

Les nouveaux tests emploient de vrais processus Python. Le transport modèle est
contrôlé **uniquement dans les tests**, avec le vrai Agent Pi et son hook de
compaction. Ils vérifient : noms réels, identité des objets, absence de valeurs,
clés hostiles, limites nombre/texte et Unicode, séparation des runtimes,
publication avant listing, trois cycles Pi, tours sans listing, remplacement
de la notice, demandes/préfixe/paires intacts, archives exactes, échec de synthèse
ou publication sans probe, erreur réelle du helper, refus pendant cellule et
requête hôte détachée, annulations avant/après publication et pendant une vraie
cellule d'inspection.

```sh
node --test tests/python-state.test.ts tests/compaction-state.test.ts tests/compaction-session.test.ts tests/compaction.test.ts tests/python-runtime.test.ts tests/chat-python.test.ts
npm run typecheck
npm run build
npm run check:runtime-source
npm test
```

Traces locales : `/tmp/harness-python-notice-baseline.log`,
`/tmp/harness-python-notice-baseline-target.log`,
`/tmp/harness-python-notice-baseline-bench-retry.log`,
`/tmp/harness-python-notice-targeted.log` (30/30) et
`/tmp/harness-python-notice-full.log` (176 réussis, 3 ignorés, zéro échec sur
179 tests). Typecheck, build et vérification de provenance passent ; les dix
fichiers upstream contrôlés sont identiques au manifeste SHA-256. Aucun script
de lint n'est défini dans ce dépôt.

Revue indépendante en lecture seule du diff contre le snapshot initial, selon
le skill `code-review`, sur deux axes séparés : Standards et Spec. Les deux
revues ne relèvent aucun finding actionnable ; leur conclusion a été évaluée
avec les tests et l'inspection du raccord. Le contrôle final confirme aussi que
`python/harness_tui.py` et `tests/compaction.test.ts` sont inchangés.

Aucun appel fournisseur réel, smoke live, replay benchmark, commit ou push
n'est effectué dans ce lot. La validation est exclusivement hors ligne ; elle
ne démontre pas de gain de qualité modèle. Le lot est livré et les écritures
sur ces chemins sont rendues au parent.
