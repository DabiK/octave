# HOME du kernel et commandes depuis le REPL

Lot du 8 décembre 2026, sans dépendance nouvelle, appel fournisseur, campagne,
commit, modification Docker ou configuration globale. Le diagnostic HOME est
corrigé ici sans réécrire les anciennes preuves : **le lanceur omettait HOME**
dans son environnement explicite. Ce défaut était déjà présent au gel natif du
7 décembre ; il ne peut donc pas être attribué seulement au modèle. Le bench
prépare un HOME privé et un utilisateur non-root ; le kernel le perdait ensuite.

```text
lanceur/session (HOME effectif ; cwd projet)
    ↓ kernelEnvironment : allowlist ; scratch privé sous HOME
PythonRuntime → .venv du harness → runtime vendor inchangé
    ↓ bootstrap principal ET enfant
bash(command) / environment() ; outil modèle unique python_repl
    ↓ await bash(command) : façade locale → bash vendor → BashResult
shell non interactif (cwd + environnement du kernel)
    ↓ code sortie / sortie fusionnée bornée / durée
variable Python + display (sortie retenue et métadonnées) → traces existantes
                                             (aucune injection modèle)

sortie du kernel → journal des groupes vendor → nettoyage hôte → scratch effacé
```

## Environnement réel

`src/kernel-environment.ts` transmet HOME effectif, ou le HOME système si absent
(USERPROFILE avant le HOME système sous Windows). Aucun `/root` n'est forcé.
Le chemin doit être absolu ; création du HOME si absent puis création d'un
sous-répertoire privé vérifient son existence et son écriture. Un HOME relatif,
non répertoire ou non inscriptible échoue avant le lancement. Il n'y a pas de
repli silencieux hors du HOME privé du bench.

Chaque kernel dispose d'un `.harness-runtime-*` (mode 0700 sous POSIX) sous ce HOME, contenant
tmp, cache, config, data et state. TMPDIR/TMP/TEMP et les quatre chemins XDG
pointent sur ces répertoires ; ils sont retirés après fermeture, y compris si
le kernel plante. Le HOME fourni et le cwd ne sont jamais effacés. Les kernels
enfants conservent le même HOME/cwd initial et ont leur propre scratch.

L'environnement reste une allowlist : PATH, HOME, chemins privés, Python UTF-8,
PYTHONPATH vendor et désactivation des bytecodes, pip non interactif sans
contrôle de version, déclaration réseau et paramètres de containment internes.
Sous Windows, SYSTEMROOT et USERPROFILE sont aussi transmis. Le PATH du lanceur
est conservé (avec une base système si absent) ; la `.venv` du harness n'y est
pas ajoutée. Ni secrets fournisseur, NODE_OPTIONS, PYTHONPATH personnel, variables
arbitraires, préfixes shell vendor ou configuration CLI personnelle ne sont
importés. Le HOME local normal reste celui de l'utilisateur ; l'isolation du
bench dépend bien du HOME privé préparé par son lanceur. Cela ne constitue pas
une sandbox disque ou réseau.

`environment()` est une fonction Python à la demande : interpréteur/version et
prefix du kernel, cwd, HOME, chemins temp/XDG, shell et disponibilité de quelques
commandes sur PATH. Elle n'énumère pas les variables d'environnement, les paquets,
les configs ou les credentials. Aucun inventaire n'est ajouté à chaque tour.
L'interpréteur de `.venv` du harness peut différer de `python` sur PATH ou de
celui du projet cible : utiliser explicitement l'interpréteur du projet pour
ses tests, sans installer des dépendances dans le kernel par erreur.

HARNESS_NETWORK_MODE peut déclarer `unknown` (défaut), `disabled`, `restricted`
ou `enabled` ; une autre valeur est refusée. La valeur est seulement une
déclaration du lanceur, toujours accompagnée de `verified: False`, sans sonde
réseau ni inférence depuis un nom de profil ou la présence de Docker. Les
lanceurs actuels ne passent pas cette déclaration : ils restent `unknown` dans
la surface, même si leur frontière réseau externe est documentée ailleurs.
L'instruction rappelle de n'effectuer aucune installation à la volée dans un
benchmark sans réseau ; le lot ne change pas sa frontière réseau.

## Helper et limites héritées

L'audit du vendor a vérifié stdlib uniquement, shell, env/cwd, capture, fin de
commande, annulation et nettoyage avant raccord. `rlm.bash` et `BashResult`
existent déjà ; `python/harness_shell.py` les réutilise sans copier le moteur.
La façade locale est préchargée, avec `environment`, par le bootstrap existant.

```python
r = await bash('git status --short')
print(r.exit_code, r.duration)  # secondes
print(r.output[:1500])
info = environment()           # seulement quand utile
```

Un code non nul est une donnée récupérable ; une autre cellule reste utilisable.
Les erreurs de lancement restent des exceptions Python. stdout et stderr sont
**fusionnés** par le helper vendor. La capture amont retient les premiers
512 Kio et les derniers 1536 Kio (2 Mio au total), avec un marqueur des octets
omis ; elle décode UTF-8 avec remplacement. La sortie complète disponible reste
en Python. L'aperçu/capture du REPL ont leurs limites préexistantes distinctes
(4096/32768 unités UTF-16 par défaut), sans changement de budgets.

Le résultat est fixé à la barrière de fin de la commande de premier plan.
Les sorties tardives de jobs lancés avec `&` ou de traps ne sont pas promises
dans `r.output`. La façade ne propose pas de handle, scheduler ou serveur
persistant ; elle attend une commande de premier plan. Pas de paramètres
`timeout`, `cwd`, `env` ou `persistent`. `cd` vaut pour cette commande ; `os.chdir`
modifie le cwd du kernel et des prochaines commandes. Aucun nouveau plafond de
temps, tokens ou appels n'est introduit.

La dégradation upstream après une seconde dépend du raccord de notifications
`bash.completed`, absent ici : l'await reste donc sans timeout implicite. Aucune
notification de fin, réveil Pi, inbox ou reprise de shell persistant n'est
annoncé. Importer directement l'API vendor reste techniquement possible, mais
ses handles détachés et son mode persistant ne font pas partie de cette façade.

Le shell POSIX est celui configuré explicitement par PRIME_AGENT_BASH_SHELL
(chemin absolu), sinon bash sur PATH ou `/bin/sh`. Sous Windows, le vendor exige
un shell POSIX configuré par ce chemin absolu ; pas d'installation ni recherche
automatique dans les configurations personnelles. Le shell hérite de l'env/cwd
du kernel et ajoute les garde-fous non interactifs vendor (pagers, éditeurs,
couleur, etc.). Les overrides shell inline restent possibles.

L'await direct conserve le mécanisme vendor d'annulation : TERM, grâce de 0,5 s,
KILL puis confirmation bornée du groupe (jusqu'à 2 s supplémentaires). Les
délais de transport déjà existants (2 s d'interruption/fermeture hôte) ne sont
pas modifiés. Le journal vendor est maintenant configuré par kernel et appartient
au processus Node. Après la sortie du kernel, l'hôte relit ses dernières entrées
actives et tue les groupes POSIX restants avant d'effacer le scratch. Cela couvre
aussi le fallback de kill du kernel et son crash brutal. Sous Windows, la Job
Object kill-on-close du vendor assure le containment. Aucun processus n'est
recherché globalement, aucun ancien journal n'est repris, aucun prune exécuté.
Le journal vendor est best effort si le disque devient indisponible ; le lot
ne promet pas de containment contre du code qui sort délibérément du groupe ou
supprime son journal. Une erreur de nettoyage hôte est remontée à la fermeture.

Le vendor émet déjà la commande en `display`. La façade émet aussi son résultat
en `application/vnd.harness.command-result+json` : identifiant opaque par
commande, commande bornée à 1000 caractères (troncature signalée), exit_code,
duration, output_chars, channels='merged' et **la chaîne `r.output` déjà retenue
par le vendor**, même pour `r = await bash(...)` sans print. Ces événements
traversent les `runtime_event`/observateurs et expurgateurs existants. Ils ne
figurent pas dans le résultat `python_repl`, l'historique Pi ou les entrées
modèle, sauf si le modèle imprime lui-même la sortie. Aucun appel outil/tour,
réexécution de commande ou inspection d'objet utilisateur n'est ajouté.

La sortie est ainsi durable si la trace passive `LocalTrace` est raccordée
(notamment dans le bench local). Sans trace, le lot ne crée pas de sidecar
automatique ; le journal d'activité `SessionLog` conserve sa politique existante
et ne persiste pas les displays. Le complément n'annonce aucune sortie brute
illimitée ou séparation stdout/stderr : la chaîne archivée conserve le marqueur
vendor des octets omis, la politique tête/queue et `upstream_omitted='unknown'`.
La longueur originale en octets n'est pas inventée.

Un résultat vendor au pire remplit environ 2 Mio de texte ASCII de contrôle,
soit environ 12 Mio après échappement JSON : il tient dans le plafond display
vendor de 16 Mio de caractères JSON, mais dépasse le plafond existant de
2 Mio par événement de `LocalTrace`. Ce cas précis est donc paginé **après
expurgation de la chaîne entière**, en pages de 65536 unités UTF-16. Cela évite
qu'un secret chevauchant deux pages échappe au masquage. Chaque page reste un
runtime_event/display avec le même command_id, commande, code, durée et liens
agent/cell/tool/call ; output_offset/output_next/output_redacted_chars décrivent
la reconstruction du texte expurgé. Les petites sorties restent un événement
unique. output_chars garde sa mesure Python avant expurgation, explicitée dans
output_chars_unit ; les offsets des pages sont en UTF-16 après expurgation.
Les plafonds de trace restent **2 Mio/événement et 64 Mio/trace** ; les omissions
éventuelles restent signalées par trace_omission/footer incomplet. Les autres
types d'événements conservent leur traitement antérieur.

## Vérifications et gel

Snapshot avant patch : `/tmp/harness-shell-env-start/manifest.json` et copies
des seuls chemins existants concernés. Dépôt sans HEAD, sources non suivies :
la revue se fait contre ces copies, sans reset/stash. Les fichiers de rappel
post-compaction (`src/python-state.ts`, `python/harness_python_state.py` et sa
note) sont préservés intégralement, comme les artefacts/rapports historiques.

Baseline ciblée observée : 29 tests passent (runtime, session, python-state et
compaction-python). Après raccord, les 23 tests runtime/session passent. Les
7 nouveaux tests utilisent de vrais kernels et sous-processus : HOME privé
créé et inscriptible, cwd avec espaces, tmp/cache/config cohérents, secret et
variables arbitraires absents, HOME jusque dans bash, HOME invalide et échec de
spawn sans fuite ; résultat non nul récupérable et cellule suivante ; canaux
fusionnés, durée, capture tête/queue de 2,3 Mo et attente dépassant une seconde ;
annulation avec descendant résistant à TERM puis réutilisation ; fermeture et
SIGKILL du kernel sans orphelin et avec scratch supprimé ; bootstrap principal
et enfant avec le vrai Agent Pi, outil unique, deux commandes et métadonnées
dans les traces. Seul le transport modèle est simulé, dans les tests.

Les tests ont d'abord relevé deux erreurs de test (cwd macOS canonicalisé et
assertion au mauvais niveau de contexte Pi), corrigées sans contournement du
comportement produit. Les 7 tests passent ensuite. Les tests shell sont marqués
POSIX : macOS est validé ici ; Linux et Windows ne sont pas exécutés dans ce lot. Aucun résultat de ce
lot ne démontre un gain de score modèle ni ne constitue une campagne Ansible.

Validation finale : typecheck, build et vérification de provenance passent
(10 fichiers vendor identiques au manifeste). Aucun script de lint n'est défini.
La suite complète lancée normalement en parallèle échoue deux fois uniquement
sur la flake préexistante `tests/bench.test.ts:211` : vérification ESRCH immédiate
d'un descendant après SIGKILL, déjà consignée par le lot de compaction précédent.
Chaque lancement compte 182 réussites, 3 ignorés et cet échec. La relance isolée
de `tests/bench.test.ts` passe (12 tests). La suite entière séquentielle passe :
**183 réussis, 3 ignorés, zéro échec sur 186 tests**. Aucun fichier de bench ni
timer n'a été changé pour obtenir ce résultat. Les trois tests ignorés sont les
intégrations Docker déjà conditionnelles ; aucun container n'est lancé ici.

```sh
node --test tests/kernel-environment.test.ts
node --test tests/python-runtime.test.ts tests/session.test.ts
npm run typecheck
npm run build
npm run check:runtime-source
npm test
node --test tests/bench.test.ts
node --test --test-concurrency=1 tests/*.test.ts
```

Artefacts techniques sans credentials réels :

- `/tmp/harness-shell-env-targeted.log` : 7/7 nouveaux tests.
- `/tmp/harness-shell-env-slice.log` : 23/23 runtime/session.
- `/tmp/harness-shell-env-types.log`, `-build.log`, `-provenance.log` : checks.
- `/tmp/harness-shell-env-full.log` et `-full-retry.log` : flake en parallèle.
- `/tmp/harness-shell-env-bench-retry.log` : bench isolé 12/12.
- `/tmp/harness-shell-env-full-serial.log` : suite complète 183/183 + 3 skips.
- `/tmp/harness-shell-env.patch` : diff explicite contre le snapshot initial.
- `/tmp/harness-shell-env-review.md` : synthèse des revues indépendantes.
- `/tmp/harness-shell-env-freeze/manifest.json` : SHA-256 et copies des huit
  fichiers du lot, permettant un gel/reconditionnement séparé pour le bench.

## Standards

Revue indépendante en lecture seule du diff contre le snapshot initial : aucun
finding actionnable. Allowlist, scratch, frontières du raccord et propagation
des erreurs examinés. Le résultat a été confronté aux vrais tests par le parent.

## Spec

Revue indépendante séparée en lecture seule : aucun finding actionnable contre
le périmètre autorisé. Les empreintes des trois fichiers protégés du rappel
post-compaction correspondent toujours au snapshot initial ; les autres raccords
de compaction sont préservés (seule l'importation des deux helpers est ajoutée au
bootstrap commun). Vendor, licences, attributions et manifeste restent intacts.

## Complément : archivage passif de la sortie affectée

Le premier gel conservait seulement les métadonnées bash : une sortie affectée
sans print disparaissait avec le kernel. Le complément autorisé raccorde la
chaîne vendor à la trace passive, comme décrit plus haut. Il ne modifie que
`python/harness_shell.py`, `tools/bench/local-trace.ts`, le nouveau test
`tests/bash-output-trace.test.ts` et cette note. Les six autres fichiers du gel
initial et les fichiers protégés du rappel sont inchangés.

Deux nouveaux tests au seam public vérifient la persistance après fermeture du
kernel d'une sortie affectée sans print, courte et longue (2,3 Mo avant capture
vendor), marqueur d'omission inclus. Les sentinelles sont créées dans un fichier
hors du code/contexte modèle ; elles apparaissent dans le sidecar expurgé,
jamais dans le résultat outil ou les entrées modèle suivantes. Le test vérifie
deux appels modèle simulés exactement, code/durée/commande et liens corrélés,
reconstruction intégrale du texte expurgé à partir des pages, UTF-16/Unicode,
NULs avec fort échappement JSON, secret traversant une frontière de page,
plafonds de frames et sortie vide sous plafond de trace artificiellement petit.
Aucune entrée/résultat de commande n'est réexécuté pour la capture.

Checks du complément : **15/15 ciblés**, types/build/provenance verts ; suite
complète séquentielle **185 réussis, 3 ignorés, zéro échec sur 188 tests**.
Les tests existants d'annulation, fermeture, crash et nettoyage passent encore.
Pas de nouvelle relance parallèle : la flake préexistante reste documentée
ci-dessus, sans changement de son code ou de ses délais.

Artefacts du complément, distincts du premier gel conservé :

- `/tmp/harness-shell-output-start/manifest.json` : snapshot avant complément.
- `/tmp/harness-shell-output.patch` : diff incrémental.
- `/tmp/harness-shell-output-combined.patch` : diff consolidé du lot entier.
- `/tmp/harness-shell-output-freeze/manifest.json` : nouveau gel des dix fichiers.
- `/tmp/harness-shell-output-targeted-final.log` : 15/15 ciblés.
- `/tmp/harness-shell-output-full.log` : suite complète 185 + 3 skips.
- `/tmp/harness-shell-output-types.log`, `-build.log`, `-provenance.log` : checks.
- `/tmp/harness-shell-output-review.md` : revues ciblées indépendantes Standards
  et Spec, chacune sans finding actionnable, évaluées avec les tests réels.

Lot livré, ownership rendu au parent et écritures arrêtées après ce nouveau gel.
Les trois futurs essais Ansible relèvent du chat de benchmark distinct ; aucune
campagne, requête fournisseur ou opération Docker n'a été lancée depuis ce lot.
