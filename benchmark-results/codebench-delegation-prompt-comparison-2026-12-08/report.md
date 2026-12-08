# Comparaison des consignes de délégation — Ansible, 8 décembre 2026

**3/3 répétitions résolues, sur3prévues** ; préflight séparé : 1/1 résolu. Essais nouveaux archivés : 4/4maximum.

Temps agent médian : 511.112 → 648.560s (26.892%). Somme des3répétitions : 1,760.681 → 2,076.814s (17.955%). Ces résultats de petite taille n’établissent pas un effet causal général.

Délégation observée dans1/3répétitions classifiées ; avant enquête dans0/3. Le principal réalise seul la tâche dans2/3. Une absence de revalidation après worker n’est pas un gain de réutilisation si aucun worker n’existe. Les contre-vérifications ciblées sont acceptables ; leur recouvrement et leur coût sont décrits sans jugement automatique.

Baseline immédiate : [lot HOME/bash](../codebench-home-bash-comparison-2026-12-08/report.md). Les références natives du 7 décembre sont historiques et ne sont pas la base des deltas ci-dessous. Préflight séparé, puis trois répétitions au maximum ; tous les résultats sont conservés sans retry.

## Changement et protocole

Seuls `PRINCIPAL_INSTRUCTIONS` et `WORKER_INSTRUCTIONS` changent dans le runtime. La consigne demande au principal de déléguer au départ, de confier l’exécution et la validation au worker, puis de réutiliser ses contrôles sauf lacune, contradiction, nouvelle version ou risque d’intégration précis. Elle demande au worker de commencer par le comportement concerné, d’élargir pour un motif concret et de remettre les vérifications de la version livrée. L’adhérence observée est évaluée séparément ci-dessous. Les tests ciblés vérifient l’injection des responsabilités dans le bon rôle. Aucune modification de `TASK_INSTRUCTIONS`, des API task, du JSON, des modèles, limites, HOME/bash, capture ou compaction. `task.run → task.finish` existait déjà.

Les sources sont gelées, puis les images sont reconstruites par `prepare`. Le snapshot comparé à la baseline ne diffère que sur `src/agent-instructions.ts` ; lock des CLI identique. Porte officielle et preuve hors modèle sur le vrai Linux : HOME=/state, UID1000, cwd=/app, `--init`, capture passive d’une commande affectée sans impression, nettoyage et 12 tests Linux. Preuves oracle/empty upstream existantes réutilisées, sans regrader inutilement. [Provenance](provenance.md), [checks locaux](../../.harness-state/codebench-delegation-prompt-2026-12-08/checks.json), [patch](../../.harness-state/codebench-delegation-prompt-2026-12-08/prompt.patch).

Configuration : adapter local seul, correction Ansible/SWE Pro V2, modèle exact `opencode-go/deepseek-v4.1-flash`, effort max demandé parent et enfants, profil native sans plafond automatique4096/32, capacité catalogue384000, compaction standard on. Watchdog externe900000ms pour navigation et correction ; aucune nouvelle deadline produit. Réseau interne avec passerelle allowlist ; candidat2 CPU,4GiB,512PID, cap-drop ALL, no-new-privileges, sans montage, linux/amd64. Corpus, prompt utilisateur et grader upstream16tests identiques. Cache fournisseur et charge non contrôlés.

## Répétitions : distributions et sommes

| Mesure | HOME/bash : médiane [min–max], n | Nouveau : médiane [min–max], n | Delta médiane | Delta % |
|---|---:|---:|---:|---:|
| Temps agent (s) | 511.112 [424.159–825.411], n=3 | 648.560 [570.951–857.304], n=3 | 137.448 | 26.892 |
| Entrée fraîche | 58185 [49371–83064], n=3 | 51337 [46675–66164], n=3 | -6848 | -11.769 |
| Cache lu | 575872 [545792–1565184], n=3 | 706432 [679680–1074048], n=3 | 130560 | 22.672 |
| Entrée cache compris | 625243 [603977–1648248], n=3 | 753107 [731017–1140212], n=3 | 127864 | 20.450 |
| Sortie raisonnement compris | 28858 [22178–44684], n=3 | 28433 [24911–31527], n=3 | -425 | -1.473 |
| Dont raisonnement rapporté | 21356 [12964–32374], n=3 | 19222 [18359–20403], n=3 | -2134 | -9.993 |
| Appels modèle parent + enfants | 38 [36–53], n=3 | 29 [25–61], n=3 | -9 | -23.684 |
| Appels outils Pi | 49 [46–70], n=3 | 38 [28–61], n=3 | -11 | -22.449 |
| Grader (s) | 242.156 [217.394–291.184], n=3 | 305.711 [239.712–338.949], n=3 | 63.555 | 26.245 |
| Setup candidat (s) | 0.289 [0.183–0.296], n=3 | 1.414 [0.354–2.637], n=3 | 1.125 | 389.630 |
| Capture patch (s) | 14.150 [9.771–15.847], n=3 | 11.611 [9.394–16.227], n=3 | -2.538 | -17.940 |
| Commandes bash retenues | 46 [35–63], n=3 | 35 [31–42], n=3 | -11 | -23.913 |
| Cellules parent mentionnant un runner (heuristique) | 4 [3–7], n=3 | 11 [9–13], n=3 | 7 | 175.000 |

| Sommes observées (effectifs indiqués) | HOME/bash | Nouveau | Delta lot3contre3 | Delta % lot3contre3 |
|---|---:|---:|---:|---:|
| Temps agent (s) | 1,760.681 (n=3) | 2,076.814 (n=3/3) | 316.133 | 17.955 |
| Entrée fraîche | 190620 (n=3) | 164176 (n=3/3) | -26444 | -13.873 |
| Cache lu | 2686848 (n=3) | 2460160 (n=3/3) | -226688 | -8.437 |
| Entrée cache compris | 2877468 (n=3) | 2624336 (n=3/3) | -253132 | -8.797 |
| Sortie raisonnement compris | 95720 (n=3) | 84871 (n=3/3) | -10849 | -11.334 |
| Dont raisonnement rapporté | 66694 (n=3) | 57984 (n=3/3) | -8710 | -13.060 |
| Appels modèle parent + enfants | 127 (n=3) | 115 (n=3/3) | -12 | -9.449 |
| Appels outils Pi | 165 (n=3) | 127 (n=3/3) | -38 | -23.030 |
| agents | 6 (n=3) | 4 (n=3/3) | -2 | -33.333 |
| Grader (s) | 750.734 (n=3) | 884.372 (n=3/3) | 133.638 | 17.801 |
| Setup candidat (s) | 0.768 (n=3) | 4.405 (n=3/3) | 3.637 | 473.471 |
| Capture patch (s) | 39.767 (n=3) | 37.233 (n=3/3) | -2.535 | -6.374 |
| vendorBashStarts | 144 (n=3) | 108 (n=3/3) | -36 | -25.000 |
| Commandes bash retenues | 144 (n=3) | 108 (n=3/3) | -36 | -25.000 |
| pythonErrorCells | 2 (n=3) | 0 (n=3/3) | -2 | -100.000 |
| Cellules parent mentionnant un runner (heuristique) | 14 (n=3) | 33 (n=3/3) | 19 | 135.714 |

Les médianes de compteurs sont indépendantes et ne s’additionnent pas. Le temps agent inclut les outils et tests de l’agent ; setup, capture et grader sont séparés. Les fenêtres modèle incluent réseau, file fournisseur et streaming. Les cellules parent attendant un enfant chevauchent son travail.

## Tous les essais, préflights séparés

| Cohorte / essai | Exécution / qualité | Requis | Agent s | Setup s | Grader s | Frais | Cache lu | Entrée totale | Sortie (dont raisonnement) | Calls / tools |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline-preflight/1 | ok / resolved | 16/16 | 513.681 | 0.218 | 199.850 | 65753 | 711168 | 776921 | 33061 (24453) | 42/42 |
| baseline-repeats/1 | ok / resolved | 16/16 | 825.411 | 0.183 | 217.394 | 83064 | 1565184 | 1648248 | 44684 (32374) | 53/70 |
| baseline-repeats/2 | ok / resolved | 16/16 | 511.112 | 0.296 | 291.184 | 58185 | 545792 | 603977 | 28858 (21356) | 38/46 |
| baseline-repeats/3 | ok / resolved | 16/16 | 424.159 | 0.289 | 242.156 | 49371 | 575872 | 625243 | 22178 (12964) | 36/49 |
| new-preflight/1 | ok / resolved | 16/16 | 745.049 | 0.239 | 262.096 | 69361 | 1035776 | 1105137 | 35095 (22935) | 44/58 |
| new-repeats/1 | ok / resolved | 16/16 | 648.560 | 1.414 | 305.711 | 46675 | 706432 | 753107 | 24911 (18359) | 29/28 |
| new-repeats/2 | ok / resolved | 16/16 | 570.951 | 2.637 | 239.712 | 51337 | 679680 | 731017 | 28433 (20403) | 25/38 |
| new-repeats/3 | ok / resolved | 16/16 | 857.304 | 0.354 | 338.949 | 66164 | 1074048 | 1140212 | 31527 (19222) | 61/61 |

## Parent et enfants

| Cohorte / essai / agent | Calls / outils / bash | Frais | Cache lu | Entrée totale | Sortie / raisonnement | Fenêtre modèle s | Vie s | Retour REPL sérialisé / texte outil UTF16 |
|---|---|---:|---:|---:|---:|---:|---:|---|
| baseline-preflight/1/main | 14/14/11 | 24586 | 165504 | 190090 | 10808/7616 | 139.097 | 511.813 | 40353/32561 |
| baseline-preflight/1/child:1 | 28/28/34 | 41167 | 545664 | 586831 | 22253/16837 | 290.268 | 351.495 | 60098/56689 |
| baseline-repeats/1/main | 10/10/7 | 16994 | 85120 | 102114 | 5926/3950 | 82.459 | 824.170 | 36251/28999 |
| baseline-repeats/1/child:1 | 43/60/56 | 66070 | 1480064 | 1546134 | 38758/28424 | 469.597 | 723.640 | 79460/84934 |
| baseline-repeats/2/main | 17/17/14 | 24184 | 222080 | 246264 | 12218/9237 | 163.210 | 509.078 | 36672/30407 |
| baseline-repeats/2/child:1 | 21/29/21 | 34001 | 323712 | 357713 | 16640/12119 | 227.712 | 277.161 | 82192/57000 |
| baseline-repeats/3/main | 8/8/6 | 14537 | 56704 | 71241 | 5205/3558 | 55.502 | 421.763 | 31534/21401 |
| baseline-repeats/3/child:1 | 28/41/40 | 34834 | 519168 | 554002 | 16973/9406 | 244.025 | 343.881 | 49132/55227 |
| new-preflight/1/main | 9/8/6 | 19785 | 85632 | 105417 | 9279/6850 | 97.517 | 743.050 | 40950/22794 |
| new-preflight/1/child:1 | 35/50/45 | 49576 | 950144 | 999720 | 25816/16085 | 339.418 | 625.724 | 71099/75091 |
| new-repeats/1/main | 29/28/31 | 46675 | 706432 | 753107 | 24911/18359 | 354.680 | 642.795 | 66504/58401 |
| new-repeats/2/main | 25/38/42 | 51337 | 679680 | 731017 | 28433/20403 | 274.285 | 568.378 | 65887/63827 |
| new-repeats/3/main | 20/20/20 | 26423 | 294016 | 320439 | 12213/7169 | 188.253 | 854.901 | 37346/33376 |
| new-repeats/3/child:1 | 41/41/15 | 39741 | 780032 | 819773 | 19314/12053 | 333.975 | 394.724 | 73220/58206 |

### Taille des retours et payloads, trois répétitions

| Cohorte / rôle | Retour REPL UTF16 : médiane [min–max] ; somme | Texte outil UTF16 : médiane [min–max] ; somme | Payload expurgé UTF8 cumulé : médiane [min–max] ; somme |
|---|---:|---:|---:|
| baseline-repeats/parent | 36251 [31534–36672], n=3 ; 104457 | 28999 [21401–30407], n=3 ; 80807 | 346600 [235623–686680], n=3 ; 1268903 |
| baseline-repeats/workers | 79460 [49132–82192], n=3 ; 210784 | 57000 [55227–84934], n=3 ; 197161 | 1514714 [1010110–3183457], n=3 ; 5708281 |
| new-repeats/parent | 65887 [37346–66504], n=3 ; 169737 | 58401 [33376–63827], n=3 ; 155604 | 1696422 [924731–1713391], n=3 ; 4334544 |
| new-repeats/workers | 0 [0–73220], n=3 ; 73220 | 0 [0–58206], n=3 ; 58206 | 0 [0–2369558], n=3 ; 2369558 |

### Phases sans double comptage

| Phase | HOME/bash médiane [min–max] ; somme s | Nouveau médiane [min–max] ; somme s |
|---|---:|---:|
| parent-before-first-child | 10.776 [9.126–50.853], n=3 ; 70.755 | 49.790 [49.790–49.790], n=1 ; 49.790 |
| children-window | 343.429 [276.928–723.332], n=3 ; 1,343.689 | 393.875 [393.875–393.875], n=1 ; 393.875 |
| parent-after-last-child | 90.068 [69.241–181.315], n=3 ; 340.624 | 411.259 [411.259–411.259], n=1 ; 411.259 |
| principal-only-window | ? [?–?], n=0 ; ? | 605.638 [568.405–642.871], n=2 ; 1,211.276 |
| Dernier task_finished worker → règlement principal (s, fenêtre distincte) | 90.164 [69.328–181.453], n=3 ; 340.945 | 411.407 [411.407–411.407], n=1 ; 411.407 |

Les trois premières lignes partitionnent la durée principale sans chevauchement quand un worker existe. La fenêtre principal seul couvre les essais sans worker ; les durées après remise sont alors non applicables, pas nulles par imputation. Les effectifs n explicitent ces différences. La dernière mesure exactement le temps après remise acceptée (`task_finished`) jusqu’au règlement principal ; elle chevauche les phases et ne s’y ajoute pas. Les bornes `task_finished`, fin de cellule et cycle de vie restent distinctes dans [audit.json](audit.json). Le JSON conserve aussi la taille des retours REPL, les aperçus tronqués et les payloads archivés ; ces tailles ne sont pas des tokens ni les octets HTTP.

## Validation et comportement observés

Voir [classification sourcée](validation.md) et [classification JSON](validation.json) pour les commandes, les résultats internes et les catégories : répétition sur code inchangé, revalidation après changement, vérification ciblée d’intégration/critère/contradiction, ambigu. Dabi accepte une contre-vérification ciblée du principal. Une commande parent ou un recouvrement n’est donc pas automatiquement un défaut ni un gaspillage ; aucun essai n’est exclu pour ce motif. Les erreurs internes masquées par un pipeline ne deviennent pas des succès. La trace visible ne révèle pas l’intention privée.

## Paramètres réellement envoyés et traces

| Essai nouveau | Observations passerelle | HTTP | Effort / max_tokens | Synthèses compaction | Coût catalogue USD |
|---|---:|---|---|---:|---:|
| new-preflight/1 | 44 | [200] | [('max', 384000)] | 0 | 0.035 |
| new-repeats/1 | 29 | [200] | [('max', 384000)] | 0 | 0.024 |
| new-repeats/2 | 25 | [200] | [('max', 384000)] | 0 | 0.027 |
| new-repeats/3 | 61 | [200] | [('max', 384000)] | 0 | 0.032 |

La vérification contrôle chaque payload parent/enfant et les observations de passerelle. Cela prouve les paramètres envoyés, sans garantir leur application interne côté fournisseur. Le raisonnement numérique est un sous-ensemble de la sortie et n’est pas ajouté deux fois. Les coûts catalogue ne sont pas une facture. Usage manquant : inconnu ou borne basse explicite, jamais zéro imputé.

Les sidecars LocalTrace conservent messages et retours visibles, cellules Python, payloads diagnostiques déjà expurgés, commandes et sorties bash retenues même non imprimées, délégations/attentes/remises et cycles de vie. Aucun contenu de pensée privé n’est revendiqué. Bornes héritées : cellule32768 unités UTF16, aperçu4096, historique64 cellules ; bash512Kio tête+1536Kio queue+marqueur ; LocalTrace64MiB, événement2MiB, captures paginées après expurgation. Les sorties abandonnées en amont et le stderr natif Python distinct ne sont pas récupérables. Le footer, les omissions, séquences, agents et hashes sont contrôlés.

[Index général](transcript-index.json) · [Données et deltas](results.json) · [Schéma](results.schema.json) · [Vérification](verification.json) · [Archive](archive.json) · [Instructions de relecture](README-transcripts.md).

## Limites d’interprétation

Trois répétitions d’une tâche, sans cache froid ni contrôle de charge, ne suffisent pas à établir un gain causal général. L’adhérence au rôle, la qualité16tests et la durée sont évaluées séparément. Une adhérence améliorée peut coexister avec une hausse de temps ou de tokens. Tous les essais, y compris les résultats défavorables, restent dans les distributions et les sommes. Les schémas sont fournis, et les structures, références, calculs et hashes sont contrôlés ; la validation standard avec le paquet jsonschema n’a pas été exécutée car il est absent, sans installation de dépendance.

## Coût API public et comparaison exploratoire Codex/OpenCode

Scénarios API DeepSeek directe au tarif commun : off-peak0,15USD/M frais,0,003cachelu,0,60sortie ; peakdouble. Les compteurs Go observés sont supposés fixes pour cette estimation ; cache, routage et tokenisation pourraient différer en accès direct. Abonnement/allowance Go et facture réelle restent distincts. [Tarifs primaires DeepSeek](https://api-docs.deepseek.com/quick_start/pricing/).

| Lot | Résolus / n | Temps agent médian s [min–max] | Somme agent s (n) | Entrée totale médiane | Sortie totale médiane | Coût off-peak médian / somme USD (n) |
|---|---:|---|---:|---:|---:|---|
| Codex7déc | 3/3 | 136.821 [130.727–142.382] | 409.929 (n=3) | 225698 | 9959 | 0.010937568 / 0.034495860 (n=3) |
| OpenCode7déc | 3/3 | 162.814 [115.158–422.571] | 700.544 (n=3) | 360685 | 11019 | 0.013166118 / 0.053914242 (n=3) |
| HOME/bash8déc | 3/3 | 511.112 [424.159–825.411] | 1,760.681 (n=3) | 625243 | 28858 | 0.027679926 / 0.094085544 (n=3) |
| Nouveau8déc | 3/3 | 648.560 [570.951–857.304] | 2,076.814 (n=3) | 753107 | 28433 | 0.026799390 / 0.082929480 (n=3) |

Les coûts sont calculés par essai avant leur médiane. Codex input inclut le cache ; OpenCode sépare le raisonnement de sa sortie ; les conversions sont explicites, sans double comptage. Leurs systèmes/outils/environnements et captures diffèrent : comparaison exploratoire, sans attribution causale. Appels modèle Codex inconnus, lignes JSONL malformées conservées et portée externe moins exhaustive que LocalTrace. Les sommes partielles ne sont pas un delta du lot3contre3.

[Coûts détaillés par essai/rôle, scénarios off-peak et peak, coût/qualité, sources datées](costs.md) · [Temps, tokens, délégation et validations des traces Codex/OpenCode](external-comparison.md).
