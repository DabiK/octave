# Pilote code adapté : deux cas, quatre harnesses

## Récolte des descendants Linux (8 décembre 2026)

Les conteneurs candidats et ceux du gate sont maintenant créés avec `--init`.
La porte vérifie `HostConfig.Init=true`, en plus des frontières existantes.
Ce PID1 collecte les descendants adoptés ; il n’ajoute ni privilège, ni outil
modèle, ni délai global. La reproduction sans init est conservée et les
assertions de disparition des processus restent strictes.

La comparaison HOME/bash utilise une image reconstruite avec le nouveau
runtime et les traces passives des sorties bash retenues. Elle signale init,
la correction du protocole d’annulation et le rappel post-compaction parmi les
changements depuis la baseline ; aucun effet HOME seul n’est isolé.
[Diagnostic et preuves Linux](research/2026-12-08-linux-bash-cancellation.md).
Les commandes, datasets et graders restent identiques. Les images historiques
et leurs résultats ne sont pas modifiés.

## Profil natif explicite (7 décembre 2026)

`check` et `run` acceptent `--profile legacy|native`. Le défaut reste **legacy** :
4096 tokens de sortie/appel et 32 appels par agent local, principal et enfants.
Le profil **native** concerne la politique du runtime local : capacité de sortie
catalogue/fournisseur, aucun `maxModelCalls`, mêmes rôles et raisonnement max
que la CLI ordinaire. Les demandes de synthèse explicites gardent leur propre
budget. Les trois CLI externes gardent leurs budgets natifs dans les deux
profils ; aucune égalité de budget n’est revendiquée.

La campagne native choisit explicitement `--navigation-timeout-ms 900000
--correction-timeout-ms 900000` : **watchdog externe de test de 15 minutes par
essai**, distinct du produit sans deadline globale. Le payload observé précise
la capacité réellement demandée ; elle ne décrit pas le nombre de tokens générés.

Les portes hors modèle portent le profil, son hash et les empreintes des outils,
parseurs, transport et graders. Chaque campagne conserve sa politique, son hash
de configuration et `benchmark-sources.json`. Un préflight d’un autre profil,
configuration ou code est refusé pour les trois répétitions ; les empreintes du
runtime et des outils sont revérifiées avant/après chaque essai. Les archives
historiques sans ces champs restent regradables, identifiées comme legacy.

Après `prepare`, les preuves oracle/empty upstream existantes et `check
--profile native`, lancer **séparément chaque combinaison** cas × adapter :

```sh
env -u OPENCODE_GO_API_KEY -u OPENCODE_API_KEY \
  node --env-file-if-exists=.env.local tools/bench-code/cli.ts run \
  --profile native --cases navigation --adapters local --compaction on \
  --navigation-timeout-ms 900000 --correction-timeout-ms 900000 \
  --environment ENV/environment.json --gate GATE/gate.json --runs 1 \
  --output NEW_PREFLIGHT
# Même commande, --runs 3 --preflight-campaign NEW_PREFLIGHT --output NEW_REPEATS
```

Deux cas × quatre adapters × (un préflight + trois répétitions) = 32 tentatives
planifiées au maximum. Une mauvaise réponse conserve son score. Une panne
technique arrête la combinaison avant toute relance payante ; les combinaisons
indépendantes ne continuent qu’après diagnostic excluant une panne partagée.
Aucun cas de code holdout supplémentaire n’est déjà figé dans le dépôt. Les
résultats legacy servent de référence historique, sans attribution causale.

Le package temporaire de préparation a maintenant un nom npm explicite et
stable (`codebench-cli-environment`), pour ne pas dépendre du nom aléatoire du
répertoire. Les versions restent épinglées ; les logs de build sont conservés
aussi en cas d’échec. La section de commandes historique ci-dessous décrit
l’ancien protocole legacy, pas la campagne native.

## Collecte OpenCode : message final

La collecte utilise désormais les parties texte du dernier message assistant, dédupliquées par leur ID. Les messages d'étape antérieurs restent dans les événements et n'entrent plus dans l'artifact de réponse finale. Le pilote du chat du 7 décembre a révélé que leur concaténation pouvait produire un faux `invalid_format`. Le [rejeu hors fournisseur](../benchmark-results/codebench-chat-baseline-2026-12-07/reparsed-opencode/evaluation.json) conserve les hashes des événements/export/résultats originaux et la nouvelle réponse dérivée ; le grader et les métriques sont inchangés. Aucun résultat brut historique n'est réécrit. [Contrôles du correctif général](../.harness-state/bench-parser-final-message-2026-12-07/report.md).

L'outil externe `tools/bench-code/cli.ts` réutilise les processus, parseurs,
profils privés, hashes et agrégations de `tools/bench/`. Il ne modifie aucun
défaut du comparateur documentaire. Aucun outil de benchmark ou grader n'est
ajouté au namespace candidat. Les références et tests cachés restent hors des
images agent. [Audit, provenance et état courant](research/2026-12-07-code-bench-integration.md).

## État et portes

Navigation RepoQA/Black et correction SWE Pro **V2**/Ansible sont figées avant
toute sortie modèle. Le score navigation est une égalité d'AST, différent du
scorer officiel ; la correction utilise le vérificateur V2 upstream inchangé
dans une nouvelle image. Ce pilote ne produit aucun score officiel.

Oracle 16/16 et empty 15/16 vérifiés ; les preuves sont dans
`benchmark-results/codebench-offline-proof-frozen-2026-12-07/`. Gate final 10/10
vert sur le snapshot runtime avec entrée de synthèse dédupliquée et bornée,
sans appel fournisseur. Le parent a signalé la réussite de la troisième
validation live compaction et lance lui-même le preflight réel ; aucun doublon
n’est lancé depuis le chat d’intégration.
Les chemins ci-dessous sont ceux de la construction vérifiée ; changer le même
préfixe partout pour une reconstruction (aucun dossier existant n'est écrasé).
Le premier gate était
rouge : Bubblewrap Codex ne peut créer son namespace dans ce Docker. Le parent
a explicitement autorisé la frontière Docker seule : l'adaptateur conteneur
passe `--sandbox danger-full-access` à Codex, sans toucher au profil hôte
documentaire `read-only`. Le gate vérifie lecture/édition/exécution sous cette
option et les contraintes externes (réseau interne, aucun montage, cap-drop ALL,
no-new-privileges, aucun privileged/seccomp unconfined). Aucun gate n'est modifié
à la main. Les images v3 précèdent la migration compaction, donc sont périmées. Le loader
refuse un runtime dont les fichiers diffèrent du snapshot de construction.

## Import et construction (aucun modèle)

```sh
python3 tools/bench-code/import-cases.py
node tools/bench-code/cli.ts prepare \
  --output benchmark-results/codebench-environment-session-headers-v2-2026-12-07
```

L'import télécharge une archive RepoQA de 10,75 Mo et dix fichiers d'une seule
tâche V2, pas 642 images. Tous les octets sont comparés avant toute écriture ;
un artefact existant différent est refusé. Les licences sont dans la notice.
Le build utilise une image SWE unique amd64, Node 24.12.0 épinglé par digest,
Codex 0.173.0, OpenCode 2.1.2 et Claude 2.1.332 par versions npm et lockfile.
Seuls les postinstall natifs OpenCode/Claude sont exécutés dans le build.
Aucun `.env`, auth ou home du poste n'entre dans le contexte Docker. Les images
agent/navigation ne contiennent ni manifeste/gold, ni verifier ; la navigation
ne conserve pas le code Ansible. Le runtime local est une copie figée, avec
Python 3.11.13 de l'image, et conserve Pi 1.8.0 / les 10 fichiers upstream.
Le runtime gelé utilise une synthèse à 4096 tokens et 60 s au maximum, avec le
raisonnement max et le plafond global 4096 conservés ; aucun seuil n'est abaissé.

```sh
# Facultatif pour refaire les preuves déjà obtenues : environ 7 min au total.
node tools/bench-code/cli.ts oracle \
  --output benchmark-results/codebench-oracle-final-2026-12-07

# Avec les images finales reconstruites après livraison du cœur standard.
node tools/bench-code/cli.ts check \
  --environment benchmark-results/codebench-environment-session-headers-v2-2026-12-07/environment.json \
  --proofs benchmark-results/codebench-offline-proof-frozen-2026-12-07 \
  --output benchmark-results/codebench-gate-session-headers-2026-12-07
```

`check` n'accepte aucune requête fournisseur : clés factices, demandes de modèle
refusées, test de réseau sortant, versions et commandes REPL/sandbox. Il vérifie
les hashes des preuves oracle/empty et produit `ready=false` sur tout échec.
La compaction reste au seuil natif ; aucun compactage n'est provoqué par le
pilote. `--compaction on` active la compaction standard du principal local,
pas une mémoire épisodique ni une persistance héritée. Il faut nommer ce bras
« local avec compaction standard », même si le seuil n'est jamais atteint.

## Preflight réel puis trois répétitions (parent uniquement, après GEL)

```sh
env -u OPENCODE_GO_API_KEY -u OPENCODE_API_KEY \
  node --env-file-if-exists=.env.local tools/bench-code/cli.ts run \
  --environment benchmark-results/codebench-environment-session-headers-v2-2026-12-07/environment.json \
  --gate benchmark-results/codebench-gate-session-headers-2026-12-07/gate.json \
  --adapters codex,opencode,claude,local --runs 1 --compaction on \
  --navigation-timeout-ms 180000 --correction-timeout-ms 900000 \
  --output benchmark-results/codebench-preflight-2026-12-07

env -u OPENCODE_GO_API_KEY -u OPENCODE_API_KEY \
  node --env-file-if-exists=.env.local tools/bench-code/cli.ts run \
  --environment benchmark-results/codebench-environment-session-headers-v2-2026-12-07/environment.json \
  --gate benchmark-results/codebench-gate-session-headers-2026-12-07/gate.json \
  --preflight-campaign benchmark-results/codebench-preflight-2026-12-07 \
  --adapters codex,opencode,claude,local --runs 3 --compaction on \
  --navigation-timeout-ms 180000 --correction-timeout-ms 900000 \
  --output benchmark-results/codebench-pilot-2026-12-07
```

Le preflight est **8 vrais essais** ; la campagne est **24 nouveaux essais**.
Trois répétitions exigent un preflight technique complet avec mêmes images et
même option de compaction ; une qualité incorrecte seule n'est pas une panne.
Les quatre CLI demandent max avec leur syntaxe native (`-c`, `#max`, `--effort`,
politique Pi), sans fallback silencieux. Le preflight réel doit vérifier la
variante Go et les outils d'édition/exécution : leur aide seule ne le prouve pas.
La passerelle enregistre effort et budget présents dans les requêtes autorisées,
pas une application serveur attestée. Budgets/API/prompts/outils restent natifs ;
local a 4096 tokens de sortie/appel et 32 appels/agent, synthèses comprises.

Au plafond demandé : environ 72 min de temps agent + 12–16 min de re-grading
pour le preflight ; 216 min agent + 37–48 min grader pour trois répétitions,
plus capture/export/démarrages et build. Ce sont des budgets maxima, pas des
prévisions de vitesse. Aucun retry de modèle ni sélection best-of n'est ajouté.

## Artéfacts et re-scoring

```sh
node tools/bench-code/cli.ts score \
  --campaign benchmark-results/codebench-pilot-2026-12-07 \
  --output benchmark-results/codebench-pilot-rescore-2026-12-07
```

Le re-scoring ne lance aucun agent : Python parse seulement le code de réponse ;
Docker rejoue seulement les patches dans des images upstream neuves. Les
réponses, patches, corpus, prompts, environnement et manifeste sont vérifiés par
SHA-256. Un nouveau dossier est obligatoire, aucun résultat brut n'est modifié.

Chaque tentative garde `execution.status`, métriques natives, réponse et hash,
patch/hash ou erreur de capture, grade indépendant et preuves du vérificateur.
`overheadMs` sépare préparation du conteneur, capture et nettoyage ; collecte
OpenCode et re-grading ont leurs propres durées, hors temps agent.
Un timeout peut laisser un patch résolu : les deux faits restent visibles. Une
erreur de capture, transport ou grader ne devient pas un score faux. Les usages
des enfants locaux et des synthèses sont agrégés ; un usage de synthèse absent
rend les totaux inconnus et conserve les compteurs partiels. `compactionUsage`
sépare synthèses, publication préparée/refusée, contexte envoyé contenant une
synthèse et tentatives de relecture ; ces compteurs ne mesurent pas la fidélité
du rappel. Aucun gain mémoire n'est inféré d'un drapeau on avec zéro opération.
Un bras local off supplémentaire exige l'arbitrage du parent.

Les vrais credentials vont seulement dans l'environnement éphémère de la
passerelle, jamais dans l'image, un fichier ou les argv. Ils existent dans les
métadonnées de ce conteneur tant qu'il vit ; le runner n'archive aucune inspection
de configuration et supprime ses seuls conteneurs/réseaux en fin de campagne.
Le grader est sans réseau. Les agents n'ont ni home hôte, ni socket Docker.
Les artefacts texte sont expurgés avant disque ; si cela changerait un patch,
il est refusé au lieu de grader des sémantiques altérées. Les caches fournisseur
ne sont pas garantis froids. Deux cas et trois répétitions ne permettent aucune
conclusion statistique générale ni score global de performance.

## Correctif du transport après le premier preflight

Le dossier `codebench-preflight-2026-12-07` reste intact : erreur technique,
pas une mesure de qualité exploitable ni une autorisation de lancer trois
répétitions. La relance doit utiliser un nouveau dossier, par exemple
`codebench-preflight-session-headers-2026-12-07`, puis fournir ce même chemin
à `--preflight-campaign` pour trois répétitions seulement si la technique passe.

Le proxy transmet maintenant les en-têtes natifs de session et d'identité, les
métadonnées protocole/trace/cache autorisées, et les en-têtes de réponse utiles.
Auth entrante/cookies/Host/réécriture d'origine restent exclus ; seule la clé
configurée de la passerelle va à Go. Aucun ID n'est fabriqué. La variante exacte
Anthropic `/anthropic/v1/messages?beta=true`, réellement émise par Claude Code,
est admise ; les autres queries/routes/origines restent refusées. Les rejets
sont observés par catégories finies, sans URL libre, body, headers ou valeurs
de session dans les logs de passerelle.

OpenCode 2.1.2 fusionne les settings du modèle après ceux du provider : son
URL catalogue écrasait notre override provider. Le pilote override désormais
seulement `providers.opencode-go.models[ID].settings.baseURL`, sans toucher à
l'ID, `#max`, aux capacités, au prompt, aux outils ni aux métriques.

La capture native hors fournisseur des quatre clients est dans
`benchmark-results/codebench-native-transport-headers-final-2026-12-07/`. Les
requêtes vont uniquement à un faux amont dans un réseau Docker interne sans
egress, qui renvoie une erreur contrôlée ; ce sont des fixtures de test, aucune
réponse modèle ni score. Elles prouvent route/modèle exacts, effort max et
session/identité/métadonnées conservées pour les quatre binaires/runtime réels.
La passerelle seule a été reconstruite : images agent/navigation et runtime
restent identiques. `prepare-gateway --environment PREVIOUS --output NEW` permet
ce rebuild borné avec provenance et vérification du snapshot runtime.
