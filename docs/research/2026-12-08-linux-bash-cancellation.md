# Annulation bash Linux : protocole et collecte des descendants

Correctif du 8 décembre 2026 après le gel HOME/bash. Les premières preuves du
bench sont conservées intactes dans
`.harness-state/codebench-home-bash-2026-12-08/offline-proof/` ; les deux gels
précédents `/tmp/harness-shell-env-freeze/` et `/tmp/harness-shell-output-freeze/`
ne sont pas modifiés. Ce lot ne lance aucun modèle, campagne, build Docker,
installation, restart, prune, commit ou push.

**Le transport est corrigé ; la configuration candidate du bench doit aussi
avoir un PID 1 qui récolte les enfants, par exemple `docker create --init`.**
Cette précondition est démontrée sur la même image, pas masquée dans les tests.
Le patch de raccord du bench est préparé séparément et n'est pas appliqué dans
les fichiers détenus par le chat benchmark.

## Reproduction avant théorie

Image exacte reçue :
`sha256:361b12d06a85ae6819f29fbd116aca5d7e3e67054437be044ec48df9b7a91e4c`,
Linux/amd64, UID 1000, HOME=/state, cwd=/app, réseau none, aucun mount,
cap-drop ALL, no-new-privileges, pids-limit 512, CPU 2 et mémoire 4 Gio.
Le manifeste d'environnement parent a pour SHA-256
`6272075176de2b2ddcf114a5bb17aeda014bca4e2dd2b99042282b3ff9e1aaa7`.

Le premier conteneur propre reproduit les tests publics originaux : **7 passent,
2 échouent**. L'interruption tue le kernel après environ 2,22 s ; la fermeture
renvoie transport-error au lieu de l'erreur de cellule. Aucun source produit
dans l'image n'est modifié ; seuls les fichiers de test sont copiés.

Une sonde du protocole vendor direct, sans le délai d'interruption TypeScript,
mesure ensuite les deux chemins, avec la même commande résistant à TERM :

| Chemin original | Observation mesurée |
| --- | --- |
| interrupt, puis attente du `done` | KeyboardInterrupt + done:error à 2548 ms ; kernel vivant |
| interrupt + shutdown/EOF immédiats | done:shutdown à 1014 ms, processus fermé vers 1038 ms, aucun done de la cellule |
| processus descendants après annulation | sleep état Z, PPID=1, PGID de la commande |
| PID 1 du conteneur | tail, sans récolte des descendants adoptés |

Le vendor attend jusqu'à 0,5 s de grâce TERM puis jusqu'à 2 s de confirmation
après KILL. Sa sonde de groupe utilise killpg(..., 0), qui reste positive tant
qu'un zombie appartient au groupe. Le délai hôte de 2 s coupait donc une
interruption normale de 2,5 s. Par ailleurs, envoyer immédiatement shutdown/EOF
démarrait la fenêtre de teardown vendor (0,5 + 0,5 s) avant la fin du nettoyage
de la cellule. Ces deux conflits sont distincts.

Le contrôle à une seule variable ajoute `--init` à un second conteneur, avec
**l'ancien source inchangé** : les mêmes neuf tests publics passent. La simple
surcharge d'émulation n'explique donc pas les deux échecs reproduits. Le PID 1
non collecteur et les fenêtres du protocole sont observés directement ; aucune
mesure générale de performance n'est inférée de ce contrôle.

## Correctif du transport

`src/python-runtime.ts` conserve le moteur vendor et le protocole existants :

```text
interruption → interrupt ciblé → nettoyage Python/vendor → error + done
                       délai technique de secours : 4 s

fermeture → interrupt ciblé → attendre le règlement de la cellule
                            → shutdown + EOF → fermeture du processus
                                    délai technique de secours : 2 s
```

La grâce d'interruption de 4 s laisse passer les 2,5 s prévus par le vendor,
plus une marge de transport/ordonnancement de 1,5 s. Elle ne s'arme qu'après
une interruption, jamais au démarrage d'une tâche ou d'un appel modèle. La
fermeture attend le règlement de la cellule avant d'envoyer shutdown/EOF ;
l'interruption et son délai sont partagés par cellule entre AbortSignal et
close, sans deuxième signal ni remise à zéro du délai pendant son finally. Un kernel
qui ne répond pas à l'interruption est toujours tué au terme de cette grâce.
La phase shutdown garde son délai de secours de 2 s. Aucun budget global ou
délai de tâche/modèle n'est changé.

Trois nouveaux tests au seam public utilisent un vrai finally asynchrone de
2,6 s, sans horloge simulée ou monkeypatch. Ils échouent sur l'ancien source,
y compris sur macOS : perte du kernel après interruption et nettoyage tronqué
par fermeture. Avec le correctif, ils vérifient la fin réelle du nettoyage,
KeyboardInterrupt, `done` cellule avant `done` shutdown et réutilisation du même
kernel pour calculer 42 après interruption. Le troisième attend l'entrée dans
le finally après abort avant d'appeler close : le nettoyage doit finir malgré
cet enchaînement. Les assertions originales ESRCH
sur bash et ses descendants sont conservées intégralement.

## Précondition du conteneur, sans contournement

Sans init collecteur, le source corrigé conserve bien le kernel après
interruption (KeyboardInterrupt puis cellule 42), et la fermeture rapporte
l'erreur de cellule. Les deux tests bash échouent encore **sur ESRCH**, parce
que les descendants sont morts mais restent des zombies appartenant à PID 1.
La preuve procfs les distingue de processus exécutables ; waitpid depuis le
processus non parent renvoie ECHILD. Un SIGKILL du kernel laisse également ses
descendants morts adoptés par ce PID 1. Le lot ne prétend pas pouvoir récolter
les enfants d'un autre processus.

Avec `--init`, interruption, fermeture et crash brutal ne laissent **aucun PID
descendant, aucun zombie et aucun scratch** dans les sondes ; les tests
originaux stricts passent. Le flag utilise le mécanisme Docker existant, sans
dépendance ajoutée au projet. La documentation primaire Docker confirme la
responsabilité de récolte de l'init :
[Run multiple processes in a container](https://docs.docker.com/engine/containers/multi-service_container/),
consultée via ctx7 (`/docker/docs`).

Raccord proposé, non appliqué :
`/tmp/harness-linux-cancel-proof/require-init.patch` ajoute uniquement `--init`
aux créations candidates de `tools/bench-code/campaign.ts` et `preflight.ts`.
Le nouveau preflight hors réseau du chat benchmark doit utiliser le même flag.
Les graders, réseaux, ressources, timers, budgets et corpus ne sont pas changés.
La campagne doit intégrer cette précondition, reconditionner officiellement le
nouveau source et refaire sa preuve avant tout appel payant. L'image initiale
ne contient pas le correctif livré ici ; elle n'a pas été modifiée ni rebuildée.

## Validation et limites

Pour tester le nouveau source sans modifier l'image figée, un snapshot de source
est copié sous `/state/candidate` dans des conteneurs de preuve distincts. Les
dépendances installées, Python et vendor proviennent de l'image exacte, par
liens explicites ; aucun téléchargement ni remplacement de source sous
`/opt/harness` n'est effectué. La sonde de récupération utilise cwd=/app.

- Linux/amd64 UID1000, réseau none, avec init : **26/26 tests ciblés**
  (runtime, lifecycle, HOME/bash, trace passive et rappel Python).
- macOS : **19/19 ciblés**, puis suite complète séquentielle **188 réussis,
  3 ignorés, zéro échec sur 191 tests**.
- Types, build et provenance passent ; les dix fichiers vendor contrôlés sont
  identiques au manifeste. Les captures passives et le rappel post-compaction
  sont conservés sans changement.
- Sans init : échecs ESRCH conservés et explicités, aucune prétention de
  nettoyage complet. Windows n'est pas testé dans ce lot.

Une première validation du snapshot Linux a oublié deux fichiers de fixture
(`tools/bench/local-trace.ts` et `process.ts`) ; elle échoue à l'import du test
de trace, sans défaut produit. La validation complète suivante, avec ces sources
inchangés copiés au bon emplacement, passe 25/25. Ce premier log est conservé.
La revue indépendante a ensuite identifié un deuxième interrupt possible entre
AbortSignal et close. Son cas combiné est reproduit en rouge, puis corrigé par
la déduplication et le partage du délai sur PendingCell. Les deux revues scoped
(Standards et Spec) confirment ce finding P2 résolu, sans nouveau finding ; le
gel final inclut le troisième test et la validation Linux finale de 26 tests.

Artefacts distincts sous `/tmp/harness-linux-cancel-proof/` :

- `baseline-linux.log`, `baseline-macos-lifecycle.log`,
  `baseline-macos-interrupt-close.log` : reproductions rouges.
- `raw-interrupt.json`, `raw-close-now.json` : mesures du protocole original.
- `processes-after-baseline.json`, `not-child-proof.json`, `containers.json`,
  `containers-final.json` :
  états de processus et configurations expurgées des conteneurs de preuve.
- `init-linux.log` : ancien source, seule variable init, neuf tests verts.
- `linux-corrected-no-init.log`, `recovery-no-init.json` : limites sans init.
- `linux-corrected-init-final.log`, `recovery-init.json` : première version
  corrigée, 25 tests verts, cellule 42 et aucun descendant/scratch.
- `linux-final-init.log`, `recovery-final-init.json`,
  `recovery-final-no-init.json` : version finale, 26 tests verts avec init,
  récupération, fermeture et crash vérifiés ; limite sans init conservée.
- `macos-targeted-final.log`, `macos-full-final.log`, `types-final.log`,
  `build-final.log`, `provenance-final.log` : vérifications finales.
- `tested-source-final-sha256.json`, `summary-final.json` : sources exactes
  éprouvées et synthèse des preuves, sans credentials.

Snapshot avant patch : `/tmp/harness-linux-cancel-start/manifest.json`.
Diff du présent correctif : `/tmp/harness-linux-cancel.patch` ; diff consolidé
HOME/bash/trace/lifecycle : `/tmp/harness-linux-cancel-combined.patch`.
Gel consolidé de douze fichiers : `/tmp/harness-linux-cancel-freeze/manifest.json`.
Revue : `/tmp/harness-linux-cancel-review.md`. Les preuves parents et anciens
gels sont immuables ; les seuls conteneurs supprimés sont les six créés pour ce
lot. Ownership du source rendu au parent après le gel, écritures arrêtées.
